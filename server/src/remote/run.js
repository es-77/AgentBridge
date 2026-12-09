// `bridge run <agent> [args]`: start a coding agent inside a terminal that Chrome Bridge owns. You use it in your
// own terminal exactly as before; the same screen is mirrored to the remote service, and a phone you approved can
// type into it. The agent's hooks see BRIDGE_PTY, so their prompts and replies also show up as chat on the phone.
// If the remote service can't be reached, the agent still runs normally.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import pty from 'node-pty';
import WebSocket from 'ws';
import { REMOTE_ADMIN_PORT, getToken } from '../config.js';
import { agentKey } from '../agent.js';

const DAEMON = path.join(path.dirname(fileURLToPath(import.meta.url)), 'daemon.js');
const ADMIN = `http://127.0.0.1:${REMOTE_ADMIN_PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function admin(method, route, body) {
  const res = await fetch(ADMIN + route, {
    method, headers: { 'content-type': 'application/json', 'x-bridge-token': getToken() },
    body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(3000),
  });
  if (!res.ok) throw new Error(`${route}: ${res.status} ${(await res.json().catch(() => ({}))).error || ''}`.trim());
  return res.json();
}

// Start the remote service in the background if it isn't running (it stays local-only until remote access is on).
export async function ensureDaemon() {
  try { return await admin('GET', '/status'); } catch {}
  const child = spawn(process.execPath, [DAEMON], { detached: true, stdio: 'ignore', env: process.env });
  child.unref();
  for (let i = 0; i < 40; i++) {
    await sleep(100);
    try { return await admin('GET', '/status'); } catch {}
  }
  throw new Error('the remote service did not start');
}

function onPath(cmd) {
  if (cmd.includes('/')) return fs.existsSync(cmd);
  return (process.env.PATH || '').split(path.delimiter).some((d) => d && fs.existsSync(path.join(d, cmd)));
}

export async function run(cmd, args) {
  if (!cmd) { console.error('Usage: bridge run <agent> [args...]   e.g. bridge run claude'); process.exit(2); }
  if (!onPath(cmd)) { console.error(`bridge: command not found: ${cmd}`); process.exit(127); }
  await ensureDaemon().catch((e) => console.error(`bridge: remote access unavailable (${e.message}); running locally only.`));

  const id = crypto.randomBytes(6).toString('base64url');
  const tty = !!(process.stdin.isTTY && process.stdout.isTTY);
  const p = pty.spawn(cmd, args, {
    name: 'xterm-256color', cols: process.stdout.columns || 100, rows: process.stdout.rows || 30,
    cwd: process.cwd(), env: { ...process.env, BRIDGE_PTY: id },
  });
  let ws = null;
  let exited = false;
  let replay = '';
  let bracketed = false; // the app asked for bracketed paste (ESC[?2004h), so multi-line text can be pasted safely
  const out = (m) => { if (ws?.readyState === 1) ws.send(JSON.stringify(m)); };

  p.onData((d) => {
    process.stdout.write(d);
    if (d.includes('\x1b[?2004h')) bracketed = true;
    if (d.includes('\x1b[?2004l')) bracketed = false;
    replay = (replay + d).slice(-256 * 1024);
    out({ type: 'out', data: d });
  });
  if (tty) process.stdin.setRawMode(true);
  process.stdin.on('data', (d) => p.write(d.toString('utf8')));
  process.stdin.resume();
  process.stdout.on('resize', () => {
    p.resize(process.stdout.columns, process.stdout.rows);
    out({ type: 'resize', cols: p.cols, rows: p.rows });
  });

  // Text from the phone's message box: typed (or pasted, if it has several lines), then Enter a moment later so
  // the agent's input box has taken it in.
  const sendText = (text) => {
    const t = String(text).replace(/\r\n?/g, '\n');
    if (t) p.write(t.includes('\n') && bracketed ? `\x1b[200~${t}\x1b[201~` : t.replace(/\n/g, ' '));
    setTimeout(() => { if (!exited) p.write('\r'); }, t ? 150 : 0);
  };

  const connect = () => {
    const sock = new WebSocket(`ws://127.0.0.1:${REMOTE_ADMIN_PORT}/wrapper`, { headers: { 'x-bridge-token': getToken() } });
    sock.on('open', () => {
      ws = sock;
      out({ type: 'register', id, cmd, agent: agentKey(path.basename(cmd)), cwd: process.cwd(), cols: p.cols, rows: p.rows, replay });
    });
    sock.on('message', (raw) => {
      let m;
      try { m = JSON.parse(raw); } catch { return; }
      if (m.type === 'input' && typeof m.data === 'string') p.write(m.data);
      else if (m.type === 'send') sendText(m.text);
    });
    sock.on('close', () => { if (ws === sock) ws = null; if (!exited) setTimeout(connect, 2000); });
    sock.on('error', () => {});
  };
  connect();

  const finish = (code) => {
    if (exited) return;
    exited = true;
    out({ type: 'exit', code });
    if (tty) process.stdin.setRawMode(false);
    setTimeout(() => process.exit(code ?? 0), 150);
  };
  p.onExit(({ exitCode }) => finish(exitCode));
  for (const sig of ['SIGTERM', 'SIGHUP']) process.on(sig, () => { try { p.kill(); } catch {} finish(143); });
}
