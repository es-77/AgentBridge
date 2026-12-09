#!/usr/bin/env node
// Chrome Bridge remote access: lets a phone (any browser, no Claude login) watch and drive the agent sessions that
// were started with `bridge run <agent>`.
//
//   phone ──wss──> cloudflared quick tunnel ──> REMOTE_PORT (127.0.0.1)   the page + /ws, nothing else
//   bridge run / hook.js / popup ──────────────> REMOTE_ADMIN_PORT (127.0.0.1, never tunnelled)
//
// Security, because the link controls a terminal on this machine:
// - remote access is off until it's turned on (popup or `bridge remote on`); only then does the tunnel start;
// - the link carries a secret in its #fragment (never sent in a request line, so never in tunnel logs);
// - every new phone must be approved on this machine (popup), with a matching code on both screens;
// - approved phones get a device token (only its hash is stored); revoke any time; "new link" rotates the secret;
// - repeated bad secrets from one address are locked out; the admin port refuses anything that came through Cloudflare.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import QRCode from 'qrcode';
import { REMOTE_PORT, REMOTE_ADMIN_PORT, REMOTE_FILE, EXTENSION_IDS, PROJECT_DIR, getToken } from '../config.js';
import { agentKey, agentName } from '../agent.js';

const require = createRequire(import.meta.url);
const WEB_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'web');
const AGENT_ICONS = path.join(PROJECT_DIR, 'extension', 'icons', 'agents');
const TUNNEL = process.env.BRIDGE_REMOTE_TUNNEL !== 'off';
const TOKEN = getToken();
const BUFFER_BYTES = 256 * 1024; // terminal output kept per session, replayed to a phone that opens it
const CHAT_ITEMS = 200;
const log = (...a) => { if (process.env.BRIDGE_REMOTE_DEBUG) console.error('[remote]', ...a); };

// ---------------------------------------------------------------- state (.remote.json, mode 600)
const hash = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const rnd = (n = 24) => crypto.randomBytes(n).toString('base64url');
function load() {
  try { return JSON.parse(fs.readFileSync(REMOTE_FILE, 'utf8')); } catch { return {}; }
}
const state = { enabled: false, secret: rnd(), devices: [], ...load() };
function save() {
  const { enabled, secret, devices } = state;
  fs.writeFileSync(REMOTE_FILE, JSON.stringify({ enabled, secret, devices }, null, 2) + '\n', { mode: 0o600 });
}
save();

// ---------------------------------------------------------------- sessions (one per `bridge run`)
const sessions = new Map(); // id -> { id, agent, cmd, cwd, cols, rows, status, startedAt, endedAt, buf, chat, wrapper }
const phones = new Set(); // authenticated phone sockets
const pending = new Map(); // pairing id -> { id, name, code, ip, ws, at }

function publicSession(s) {
  const last = [...s.chat].reverse().find((c) => c.role === 'agent');
  return {
    id: s.id, agent: s.agent, agentName: agentName(s.agent), title: s.title, folder: path.basename(s.cwd || ''),
    logo: /^[a-z]+$/.test(s.agent) && fs.existsSync(path.join(AGENT_ICONS, `${s.agent}.svg`)),
    status: s.status, cols: s.cols, rows: s.rows, startedAt: s.startedAt, endedAt: s.endedAt || null,
    last: last ? last.text.slice(0, 140) : '',
  };
}
const sessionList = () => [...sessions.values()].sort((a, b) => b.startedAt - a.startedAt).map(publicSession);
const send = (ws, msg) => { if (ws.readyState === 1) ws.send(JSON.stringify(msg)); };
const toPhones = (msg, filter = () => true) => { for (const p of phones) if (filter(p)) send(p, msg); };
const pushSessions = () => toPhones({ type: 'sessions', list: sessionList() });

function appendOut(s, data) {
  s.buf += data;
  if (s.buf.length > BUFFER_BYTES) s.buf = s.buf.slice(-BUFFER_BYTES);
  toPhones({ type: 'out', id: s.id, data }, (p) => p.open === s.id);
}
function addChat(s, item) {
  s.chat.push(item);
  if (s.chat.length > CHAT_ITEMS) s.chat.splice(0, s.chat.length - CHAT_ITEMS);
  toPhones({ type: 'chat-add', id: s.id, item });
  pushSessions();
}
// Finished sessions stay listed for 30 minutes so a phone can still read how they ended.
setInterval(() => {
  for (const s of sessions.values()) if (s.endedAt && Date.now() - s.endedAt > 30 * 60 * 1000) sessions.delete(s.id);
}, 60 * 1000).unref();

// ---------------------------------------------------------------- tunnel (cloudflared quick tunnel)
const tunnel = { url: '', status: 'off', error: '', proc: null, retry: 0 };
function startTunnel() {
  if (!TUNNEL || tunnel.proc || !state.enabled) return;
  // Quick tunnels refuse to start when ~/.cloudflared/config.yml exists (the user may run named tunnels), so the
  // child gets an empty home of its own. The user's cloudflared config is never read or changed.
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chrome-bridge-cf-'));
  tunnel.status = 'starting'; tunnel.error = ''; tunnel.url = '';
  let proc;
  try {
    proc = spawn(process.env.BRIDGE_CLOUDFLARED || 'cloudflared', ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${REMOTE_PORT}`],
      { env: { ...process.env, HOME: home }, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) { tunnel.status = 'error'; tunnel.error = e.message; return; }
  tunnel.proc = proc;
  const onLine = (chunk) => {
    const m = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(String(chunk));
    if (m && !tunnel.url) { tunnel.url = m[0]; tunnel.status = 'on'; tunnel.retry = 0; log('tunnel', tunnel.url); }
  };
  proc.stdout.on('data', onLine);
  proc.stderr.on('data', onLine);
  proc.on('error', (e) => {
    tunnel.status = 'error';
    tunnel.error = e.code === 'ENOENT' ? 'cloudflared is not installed. On a Mac: brew install cloudflared' : e.message;
  });
  proc.on('exit', () => {
    fs.rmSync(home, { recursive: true, force: true });
    tunnel.proc = null; tunnel.url = '';
    if (tunnel.status !== 'error') tunnel.status = 'off';
    // A dropped tunnel comes back with a new address; the popup shows the new link.
    if (state.enabled && tunnel.status !== 'error' && tunnel.retry < 5) setTimeout(startTunnel, 2000 * 2 ** tunnel.retry++);
  });
}
function stopTunnel() {
  const p = tunnel.proc;
  tunnel.proc = null; tunnel.url = ''; tunnel.status = 'off';
  if (p) p.kill();
}
const link = () => (tunnel.url ? `${tunnel.url}/#k=${state.secret}` : '');

// ---------------------------------------------------------------- phone side (REMOTE_PORT)
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
const VENDOR = {
  '/vendor/xterm.js': require.resolve('@xterm/xterm/lib/xterm.js'),
  '/vendor/xterm.css': require.resolve('@xterm/xterm/css/xterm.css'),
};
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
const fails = new Map(); // ip -> { n, until }
const clientIp = (req) => String(req.headers['cf-connecting-ip'] || req.socket.remoteAddress || '');
const locked = (ip) => (fails.get(ip)?.until || 0) > Date.now();
function failed(ip) {
  const f = fails.get(ip) || { n: 0, until: 0 };
  f.n++;
  if (f.n >= 8) { f.until = Date.now() + 15 * 60 * 1000; f.n = 0; }
  fails.set(ip, f);
}

const phoneHttp = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  let file = url.pathname === '/' ? path.join(WEB_DIR, 'index.html') : VENDOR[url.pathname];
  const logo = /^\/agents\/([a-z]+)\.svg$/.exec(url.pathname); // the extension's agent logos
  if (logo) file = path.join(AGENT_ICONS, `${logo[1]}.svg`);
  if (!file && /^\/[a-z0-9-]+\.(js|css|svg)$/.test(url.pathname)) file = path.join(WEB_DIR, url.pathname.slice(1));
  if (!file || !fs.existsSync(file) || req.method !== 'GET') { res.writeHead(404); return res.end(); }
  res.writeHead(200, {
    'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'content-security-policy': CSP,
    'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store',
  });
  fs.createReadStream(file).pipe(res);
});
const phoneWss = new WebSocketServer({ server: phoneHttp, path: '/ws', maxPayload: 256 * 1024 });
phoneWss.on('connection', (ws, req) => {
  const ip = clientIp(req);
  ws.authed = false;
  const kill = setTimeout(() => { if (!ws.authed && !ws.pairing) ws.close(4401, 'no hello'); }, 10000);
  ws.on('message', (raw) => {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (!ws.authed) return hello(ws, m, ip, kill);
    if (m.type === 'open' && sessions.has(m.id)) {
      const s = sessions.get(m.id);
      ws.open = s.id;
      send(ws, { type: 'screen', id: s.id, data: s.buf, cols: s.cols, rows: s.rows });
      send(ws, { type: 'chat', id: s.id, items: s.chat });
    } else if (m.type === 'close') {
      ws.open = null;
    } else if ((m.type === 'input' || m.type === 'send') && sessions.get(m.id)?.wrapper) {
      const data = String(m.type === 'send' ? m.text : m.data).slice(0, 20000);
      send(sessions.get(m.id).wrapper, m.type === 'send' ? { type: 'send', text: data } : { type: 'input', data });
    }
  });
  ws.on('close', () => { phones.delete(ws); for (const [id, p] of pending) if (p.ws === ws) pending.delete(id); });
});

function hello(ws, m, ip, kill) {
  if (m.type !== 'hello' || !state.enabled) return ws.close(4403, 'remote access is off');
  if (locked(ip)) return ws.close(4429, 'too many attempts');
  if (typeof m.k !== 'string' || !crypto.timingSafeEqual(Buffer.from(hash(m.k)), Buffer.from(hash(state.secret)))) {
    failed(ip);
    return ws.close(4401, 'bad link');
  }
  const dev = state.devices.find((d) => d.id === m.device?.id);
  if (dev && typeof m.device?.token === 'string' && hash(m.device.token) === dev.tokenHash) {
    dev.lastSeen = Date.now(); save();
    return ready(ws, kill);
  }
  if (pending.size >= 5) return ws.close(4429, 'too many pairing requests');
  const id = rnd(9);
  const code = String(crypto.randomInt(1000, 10000));
  const name = String(m.device?.name || 'Phone').replace(/[^\w .·()/-]/g, '').slice(0, 40) || 'Phone';
  pending.set(id, { id, name, code, ip, ws, deviceId: String(m.device?.id || rnd(9)).slice(0, 40), at: Date.now() });
  ws.pairing = id;
  send(ws, { type: 'pairing', code });
  setTimeout(() => { if (pending.delete(id)) ws.close(4408, 'not approved in time'); }, 3 * 60 * 1000).unref();
}
function ready(ws, kill) {
  clearTimeout(kill);
  ws.authed = true;
  phones.add(ws);
  send(ws, { type: 'ready' });
  send(ws, { type: 'sessions', list: sessionList() });
}

// ---------------------------------------------------------------- admin side (REMOTE_ADMIN_PORT, this machine only)
const EXT_ORIGINS = EXTENSION_IDS.map((id) => `chrome-extension://${id}`);
function adminOk(req) {
  // Defence in depth: anything that came through Cloudflare carries these headers. The admin port is never tunnelled.
  if (req.headers['cf-ray'] || req.headers['cf-connecting-ip']) return false;
  const tok = req.headers['x-bridge-token'];
  if (typeof tok === 'string' && tok.length === TOKEN.length && crypto.timingSafeEqual(Buffer.from(tok), Buffer.from(TOKEN))) return true;
  return EXT_ORIGINS.includes(req.headers.origin);
}
const json = (res, code, body, req) => {
  const origin = EXT_ORIGINS.includes(req?.headers.origin) ? req.headers.origin : '';
  res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', ...(origin ? { 'access-control-allow-origin': origin, vary: 'origin' } : {}) });
  res.end(JSON.stringify(body));
};
const readBody = (req) => new Promise((resolve) => {
  let b = '';
  req.on('data', (d) => { b += d; if (b.length > 64 * 1024) req.destroy(); });
  req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch { resolve({}); } });
});

async function status() {
  const l = link();
  return {
    running: true, enabled: state.enabled, tunnel: { status: TUNNEL ? tunnel.status : 'disabled', url: tunnel.url, error: tunnel.error },
    link: l, qr: l ? await QRCode.toString(l, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }) : '',
    sessions: sessionList(),
    pending: [...pending.values()].map(({ id, name, code, at }) => ({ id, name, code, at })),
    devices: state.devices.map(({ id, name, approvedAt, lastSeen }) => ({ id, name, approvedAt, lastSeen })),
  };
}

const adminHttp = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (req.method === 'OPTIONS') {
    const origin = EXT_ORIGINS.includes(req.headers.origin) ? req.headers.origin : '';
    res.writeHead(204, origin ? { 'access-control-allow-origin': origin, 'access-control-allow-methods': 'GET, POST', 'access-control-allow-headers': 'content-type' } : {});
    return res.end();
  }
  if (!adminOk(req)) return json(res, 403, { error: 'forbidden' }, req);
  const body = req.method === 'POST' ? await readBody(req) : {};
  switch (`${req.method} ${url.pathname}`) {
    // POST too: Chrome sends the extension's Origin on an extension page's POST, not on its GET.
    case 'GET /status': case 'POST /status': return json(res, 200, await status(), req);
    case 'POST /enable': {
      state.enabled = !!body.on; save();
      if (state.enabled) startTunnel(); else { stopTunnel(); for (const p of phones) p.close(4403, 'remote access is off'); }
      return json(res, 200, await status(), req);
    }
    case 'POST /approve': case 'POST /deny': {
      const p = pending.get(body.id);
      if (!p) return json(res, 404, { error: 'no such request' }, req);
      pending.delete(p.id);
      p.ws.pairing = null;
      if (url.pathname === '/deny') { p.ws.close(4403, 'denied on the computer'); return json(res, 200, await status(), req); }
      const token = rnd(32);
      state.devices = state.devices.filter((d) => d.id !== p.deviceId);
      state.devices.push({ id: p.deviceId, name: p.name, tokenHash: hash(token), approvedAt: Date.now(), lastSeen: Date.now() });
      save();
      send(p.ws, { type: 'paired', token });
      ready(p.ws);
      return json(res, 200, await status(), req);
    }
    case 'POST /revoke': {
      state.devices = state.devices.filter((d) => d.id !== body.id); save();
      return json(res, 200, await status(), req);
    }
    case 'POST /rotate': {
      state.secret = rnd(); save();
      for (const p of phones) p.close(4401, 'new link');
      return json(res, 200, await status(), req);
    }
    case 'POST /hook': {
      const s = sessions.get(body.pty);
      if (!s) return json(res, 404, { error: 'no such session' }, req);
      const text = String(body.text || '').slice(0, 4000);
      if (body.event === 'prompt') { s.status = 'working'; if (text) addChat(s, { role: 'you', text, at: Date.now() }); else pushSessions(); }
      else if (body.state === 'asking') { s.status = 'asking'; addChat(s, { role: 'ask', text: text || 'Asking for permission', at: Date.now() }); }
      else if (body.state === 'idle') { s.status = 'idle'; if (text) addChat(s, { role: 'agent', text, at: Date.now() }); else pushSessions(); }
      return json(res, 200, { ok: true }, req);
    }
    case 'POST /stop': {
      json(res, 200, { ok: true }, req);
      return shutdown();
    }
    default: return json(res, 404, { error: 'not found' }, req);
  }
});

// `bridge run` wrappers connect here with the local token.
const wrapperWss = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024 });
adminHttp.on('upgrade', (req, socket, head) => {
  if (new URL(req.url, 'http://x').pathname !== '/wrapper' || !adminOk(req) || req.headers.origin) return socket.destroy();
  wrapperWss.handleUpgrade(req, socket, head, (ws) => wrapperWss.emit('connection', ws));
});
wrapperWss.on('connection', (ws) => {
  let s = null;
  ws.on('message', (raw) => {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (m.type === 'register') {
      const id = String(m.id).slice(0, 40);
      const agent = agentKey(m.agent || path.basename(String(m.cmd || '')));
      s = sessions.get(id) || { id, chat: [], buf: '', startedAt: Date.now() };
      Object.assign(s, {
        agent, cmd: String(m.cmd || '').slice(0, 200), cwd: String(m.cwd || ''), cols: m.cols || 80, rows: m.rows || 24,
        title: `${agentName(agent)} · ${path.basename(String(m.cwd || '')) || 'session'}`, status: s.status || 'idle', wrapper: ws, endedAt: null,
      });
      if (typeof m.replay === 'string' && !s.buf) s.buf = m.replay.slice(-BUFFER_BYTES);
      sessions.set(id, s);
      pushSessions();
    } else if (!s) {
      return;
    } else if (m.type === 'out') {
      appendOut(s, String(m.data));
    } else if (m.type === 'resize') {
      s.cols = m.cols; s.rows = m.rows;
      toPhones({ type: 'resize', id: s.id, cols: s.cols, rows: s.rows }, (p) => p.open === s.id);
    } else if (m.type === 'exit') {
      s.status = 'ended'; s.endedAt = Date.now(); s.wrapper = null;
      addChat(s, { role: 'system', text: `Session ended (exit code ${m.code ?? '?'})`, at: Date.now() });
    }
  });
  ws.on('close', () => {
    if (s && s.wrapper === ws && !s.endedAt) { s.status = 'ended'; s.endedAt = Date.now(); s.wrapper = null; pushSessions(); }
  });
});

// ---------------------------------------------------------------- start / stop
function shutdown() {
  stopTunnel();
  for (const p of phones) p.close(1001, 'stopping');
  setTimeout(() => process.exit(0), 100);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

adminHttp.on('error', (e) => {
  if (e.code === 'EADDRINUSE') { log('already running'); process.exit(0); } // one remote service per machine
  throw e;
});
phoneHttp.on('error', (e) => { console.error(`[remote] phone port ${REMOTE_PORT}: ${e.message}`); process.exit(1); });
adminHttp.listen(REMOTE_ADMIN_PORT, '127.0.0.1', () => {
  phoneHttp.listen(REMOTE_PORT, '127.0.0.1', () => {
    log(`phone side 127.0.0.1:${REMOTE_PORT}, admin 127.0.0.1:${REMOTE_ADMIN_PORT}, state ${REMOTE_FILE}`);
    if (process.send) process.send('ready');
    startTunnel();
  });
});
