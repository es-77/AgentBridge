#!/usr/bin/env node
// AgentBridge remote access: lets a phone (any browser, no Claude login) follow and drive your agent sessions.
// Two kinds of session:
// - live sessions: any Claude Code session with the AgentBridge hooks, started the usual way (VS Code, terminal).
//   The phone reads its transcript. A phone message reaches it through its hooks (hook.js): the Stop hook waits for
//   the phone when the session finishes a turn while remote access is on, and the PostToolUse hook hands messages
//   over mid-task. A session that is idle with no hook waiting is woken here instead: `claude -p --resume <id>` in
//   its folder continues the same conversation in the background, with permission prompts sent to the phone.
// - terminal sessions: started with `bridge run <agent>`, mirrored live, and typed into directly.
//
//   phone ──wss──> cloudflared quick tunnel ──> REMOTE_PORT (127.0.0.1)   the page + /ws
//   web chat (Claude.ai, ChatGPT, Gemini) ──https──> the same port        /mcp + its sign-in (web-chat.js), own switch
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
import { REMOTE_PORT, REMOTE_ADMIN_PORT, REMOTE_FILE, REMOTE_APP_URL, EXTENSION_IDS, PROJECT_DIR, SERVICE_VERSION, getToken } from '../config.js';
import { agentKey, agentName } from '../agent.js';
import { TUNNEL_API, nameExists } from './cloud.js';
import { autostartOn, setAutostart } from './autostart.js';
import { WebChat } from './web-chat.js';
import { MODES } from './review.js';
import { sharedFolder } from './files.js';
import { pickFolder } from './pick-folder.js';
import { findTranscript, safeTranscript, readTranscript } from './transcript.js';

const require = createRequire(import.meta.url);
const webpush = require('web-push');
const WEB_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'web');
const AGENT_ICONS = path.join(PROJECT_DIR, 'extension', 'icons', 'agents');
const TUNNEL_MODE = ['off', 'cloudflare', 'localhost.run'].includes(process.env.BRIDGE_REMOTE_TUNNEL) ? process.env.BRIDGE_REMOTE_TUNNEL : 'auto';
const TUNNEL = TUNNEL_MODE !== 'off';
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
// The web connector: its own switch, a fixed public address if the user has one, and who may use it.
state.web = { enabled: false, url: '', full: false, folders: [], autoEdit: [], editMode: 'ask', clients: [], connections: [], ...state.web };
delete state.web.writable; // before v0.20 one yes covered every change in a folder; now each change is shown
// The keys this computer signs its notifications with (VAPID). The phone subscribes with the public one; the private
// one never leaves .remote.json (mode 600).
if (!state.vapid?.publicKey || !state.vapid?.privateKey) state.vapid = webpush.generateVAPIDKeys();
if (process.env.BRIDGE_REMOTE_ENABLE === '1') state.enabled = true; // started from the popup's switch, via the hub
function save() {
  const { enabled, secret, devices, quick, vapid, lastHost, web } = state;
  // The live sessions too (id, folder, transcript), so a restarted service still lists them and can wake them.
  const live = [...sessions.values()]
    .filter((x) => x.kind === 'live' && !x.endedAt && Date.now() - (x.active || x.startedAt) < 3 * 24 * 3600 * 1000)
    .map(({ sid, agent, cwd, transcript, active, mode }) => ({ sid, agent, cwd, transcript, active, mode: mode || '' }));
  fs.writeFileSync(REMOTE_FILE, JSON.stringify({ enabled, web, secret, devices, quick: quick || null, vapid, lastHost: lastHost || '', live: live.length ? live : state.live || [] }, null, 2) + '\n', { mode: 0o600 });
}
let saveTimer = null;
const saveSoon = () => { if (!saveTimer) saveTimer = setTimeout(() => { saveTimer = null; save(); }, 3000); };

// ---------------------------------------------------------------- sessions (one per `bridge run`)
const sessions = new Map(); // id -> { id, agent, cmd, cwd, cols, rows, status, startedAt, endedAt, buf, chat, wrapper }
const phones = new Set(); // authenticated phone sockets
const pending = new Map(); // pairing id -> { id, name, code, ip, ws, at }
save();

function publicSession(s) {
  const last = [...s.chat].reverse().find((c) => c.role === 'agent');
  const live = s.kind === 'live';
  return {
    id: s.id, kind: live ? 'live' : 'terminal', agent: s.agent, agentName: agentName(s.agent),
    title: live ? liveTitle(s) : s.title, folder: path.basename(s.cwd || ''),
    chrome: live && browserNames.get(s.sid)?.name !== liveTitle(s) ? browserNames.get(s.sid)?.name || '' : '',
    logo: /^[a-z]+$/.test(s.agent) && fs.existsSync(path.join(AGENT_ICONS, `${s.agent}.svg`)),
    status: live && s.hold ? 'waiting' : s.status, cols: s.cols, rows: s.rows, startedAt: s.startedAt, endedAt: s.endedAt || null,
    last: last ? last.text.slice(0, 140) : '', active: s.active || s.startedAt,
    ...(live ? {
      queued: s.queue.length, released: s.released, woken: !!s.runner,
      // waiting: straight in · working: after its next step · idle: woken in the background (Claude Code only)
      reachable: !!s.hold || s.status === 'working' || s.status === 'asking' || canWake(s),
    } : {}),
  };
}
const sessionList = () => [...sessions.values()].sort((a, b) => (b.active || b.startedAt) - (a.active || a.startedAt)).map(publicSession);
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

// ---------------------------------------------------------------- live sessions (hooks + transcript)
const HOLD_POLL_MS = 25 * 1000; // one /hold request waits this long; the hook asks again until its own limit
const browserNames = new Map(); // agent session id -> name of its tab group in Chrome ("instagram.com")
// Modes a woken run takes over from its session. Bypass is left out on purpose: a run from the phone never skips
// every check, even if the session on the computer does; it falls back to asking on the phone.
const PHONE_MODES = new Set(['auto', 'acceptEdits', 'plan', 'dontAsk']);
function runMode(s) {
  const m = s.mode || s.tMode || '';
  return PHONE_MODES.has(m) ? m : '';
}
const liveId = (sid) => `s-${String(sid).replace(/[^\w-]/g, '').slice(0, 64)}`;
function liveSession(sid, agent = 'claude') {
  const id = liveId(sid);
  let s = sessions.get(id);
  if (!s) {
    s = { id, kind: 'live', sid: String(sid), agent, chat: [], sent: [], queue: [], buf: '', cwd: '', transcript: '', aiTitle: '',
      status: 'idle', startedAt: Date.now(), active: 0, hold: null, released: false, runner: null, asks: new Map(), notes: [] };
    sessions.set(id, s);
    saveSoon();
  }
  return s;
}
// The sessions this service knew before it was restarted: listed again, idle, and wakeable.
for (const x of Array.isArray(state.live) ? state.live : []) {
  if (!x?.sid || sessions.has(liveId(x.sid))) continue;
  const s = liveSession(x.sid, agentKey(x.agent || 'claude'));
  s.cwd = String(x.cwd || '');
  s.transcript = safeTranscript(x.transcript) || '';
  s.active = Number(x.active) || 0;
  s.mode = PHONE_MODES.has(x.mode) ? x.mode : '';
  refreshChat(s);
}
const note = (s, text) => { s.notes.push({ role: 'system', text, at: Date.now() }); s.notes = s.notes.slice(-20); };
// The same title VS Code shows on the session's tab (and /resume lists), so the phone and the computer agree. The
// agent shows as the logo next to it. The Chrome tab group's name, when the session has one, goes underneath.
function liveTitle(s) {
  return s.aiTitle || browserNames.get(s.sid)?.name || path.basename(s.cwd || '') || `${agentName(s.agent)} session`;
}
// The chat: the transcript, plus messages sent from the phone that it doesn't show yet.
function refreshChat(s) {
  if (s.agent === 'claude') {
    if (!s.transcript) s.transcript = findTranscript(s.sid);
    if (s.transcript) {
      const r = readTranscript(s.transcript);
      s.aiTitle = r.title || s.aiTitle;
      s.cwd = s.cwd || r.cwd;
      s.tMode = r.mode || s.tMode || '';
      s.chat = r.items;
    }
  }
  const shown = (t) => s.chat.some((i) => i.role === 'you' && i.text.includes(t));
  s.sent = s.sent.filter((m) => !m.delivered || !shown(m.text)).slice(-50);
  const asks = [...(s.asks?.values() || [])].map(({ id, text, at }) => ({ role: 'ask', text, at, ask: id }));
  const merged = [...s.chat, ...(s.notes || []), ...asks,
    ...s.sent.map(({ text, at, delivered }) => ({ role: 'you', text, at, note: delivered ? '' : 'queued' }))];
  merged.sort((a, b) => a.at - b.at);
  return merged;
}
function pushChat(s) {
  const items = refreshChat(s);
  toPhones({ type: 'chat', id: s.id, items }, (p) => p.open === s.id);
  pushSessions();
}
// ---------------------------------------------------------------- waking an idle session
// Claude Code has no way to type into an open session from outside, and an idle session with no hook waiting runs
// nothing. So a phone message for it starts `claude -p --resume <session id>` in the session's folder: the same
// conversation (same id, same transcript, full context) continues in the background, its reply shows on the phone,
// and its permission prompts come to the phone (remote_permission, an MCP tool that only such a run has). The open
// VS Code panel or terminal shows these turns after /resume.
// Claude Code names a server's tools after its entry. Entries made before the project became AgentBridge say chrome-bridge.
function mcpName() {
  try {
    const { mcpServers = {} } = JSON.parse(fs.readFileSync(path.join(process.env.CLAUDE_CONFIG_DIR || os.homedir(), '.claude.json'), 'utf8'));
    return !mcpServers.agentbridge && mcpServers['chrome-bridge'] ? 'chrome-bridge' : 'agentbridge';
  } catch { return 'agentbridge'; }
}
function claudeBin() {
  if (process.env.BRIDGE_CLAUDE) return fs.existsSync(process.env.BRIDGE_CLAUDE) ? process.env.BRIDGE_CLAUDE : '';
  return findBin('claude', [path.join(os.homedir(), '.local', 'bin'), path.join(os.homedir(), '.claude', 'local')]);
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const WAKE = process.env.BRIDGE_REMOTE_WAKE !== 'off';
function canWake(s) {
  return WAKE && s.kind === 'live' && s.agent === 'claude' && UUID.test(s.sid) && !s.hold && !s.runner
    && s.status !== 'working' && s.status !== 'asking' && !s.endedAt;
}
// Idle as far as this service knows, but not confirmed by a hook (it was just restarted) and its transcript moved in
// the last 2 minutes: it may still be working on the computer, and a second run on the same conversation would
// collide with it. Its own hooks take the message instead (after its next tool call, or when it finishes).
function maybeBusy(s) {
  if (s.idleConfirmed) return false;
  try { return Date.now() - fs.statSync(s.transcript).mtimeMs < 2 * 60 * 1000; } catch { return false; }
}
function wake(s) {
  if (!state.enabled || !s.queue.length || !canWake(s)) return;
  if (maybeBusy(s)) {
    // Try again once that window has passed, in case it was idle after all.
    clearTimeout(s.wakeLater);
    s.wakeLater = setTimeout(() => wake(s), 2 * 60 * 1000 + 1000);
    s.wakeLater.unref?.();
    return pushChat(s);
  }
  const bin = claudeBin();
  if (!bin) {
    note(s, 'Couldn\'t wake this session: the claude command wasn\'t found. Your message goes in the next time it runs.');
    return pushChat(s);
  }
  refreshChat(s);
  const cwd = s.cwd && fs.existsSync(s.cwd) ? s.cwd : os.homedir();
  const text = s.queue.map((m) => m.text).join('\n\n');
  for (const m of s.queue) m.delivered = true;
  s.queue = [];
  s.phoneTurn = true;
  // A clean environment: none of the Claude Code session this service was started from (it would refuse to run
  // "inside" it), and BRIDGE_REMOTE_RUN, which gives this run's AgentBridge server the remote_permission tool and
  // lets its PostToolUse hook take phone messages mid-task.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDECODE|CLAUDE_CODE_|BRIDGE_PTY|BRIDGE_REMOTE_RUN)/.test(k)));
  env.BRIDGE_REMOTE_RUN = s.sid;
  const args = ['-p', '--resume', s.sid, '--output-format', 'stream-json', '--verbose', '--permission-prompt-tool', `mcp__${mcpName()}__remote_permission`];
  // The same permission mode as the session on the computer (auto mode stays auto), so a task from the phone isn't
  // asked about at every step. Whatever that mode would still ask about comes to the phone.
  const mode = runMode(s);
  if (mode) args.push('--permission-mode', mode);
  log('wake', s.sid, cwd, mode || 'default mode');
  let p;
  try { p = spawnBin(bin, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] }); } catch (e) {
    note(s, `Couldn't wake this session: ${e.message}`);
    return pushChat(s);
  }
  s.runner = p;
  s.released = false;
  s.status = 'working';
  s.active = Date.now();
  p.stdin.end(text);
  let errText = '';
  let result = null;
  let refresh = null;
  const soon = () => { if (!refresh) refresh = setTimeout(() => { refresh = null; pushChat(s); }, 400); };
  let line = '';
  p.stdout.on('data', (d) => {
    line += d;
    let i;
    while ((i = line.indexOf('\n')) >= 0) {
      const one = line.slice(0, i);
      line = line.slice(i + 1);
      try { const e = JSON.parse(one); if (e.type === 'result') result = e; } catch {}
      soon(); // the transcript has grown: show it
    }
  });
  p.stderr.on('data', (d) => { errText = (errText + d).slice(-2000); });
  p.on('error', (e) => { errText = e.message; });
  p.on('close', (code) => {
    clearTimeout(refresh);
    s.runner = null;
    s.idleConfirmed = true;
    if (s.status === 'working' || s.status === 'asking') s.status = 'idle';
    for (const a of s.asks.values()) answerAsk(s, a, false, 'The run ended');
    if (result?.is_error || (code && !result)) {
      const why = (result?.result || errText || `exit code ${code}`).toString().trim().split('\n').slice(-3).join(' ').slice(0, 400);
      note(s, `The background run stopped with an error: ${why}`);
      s.phoneTurn = false;
      notify({ kind: 'error', title: liveTitle(s), body: `Stopped with an error: ${why}`.slice(0, 180), url: `?s=${encodeURIComponent(s.id)}`, tag: `reply-${s.sid.slice(0, 8)}` });
    } else if (!s.queue.length) turnDone(s);
    log('wake done', s.sid, code);
    pushChat(s);
    if (s.queue.length) wake(s); // sent while it ran, after its last tool call
  });
  pushChat(s);
}
// A permission prompt from a woken run, answered on the phone.
function describeAsk(tool, input = {}) {
  const t = String(tool || 'a tool');
  const v = input.command || input.file_path || input.url || input.path || input.pattern || input.query || '';
  if (v) return `Allow ${t}: ${String(v).slice(0, 600)}`;
  const raw = JSON.stringify(input);
  return `Allow ${t}${raw && raw !== '{}' ? `: ${raw.slice(0, 600)}` : '?'}`;
}
function answerAsk(s, a, allow, message = '') {
  if (a.done) return;
  a.done = true;
  clearTimeout(a.timer);
  s.asks.delete(a.id);
  if (!s.asks.size && s.status === 'asking') s.status = s.runner ? 'working' : 'idle';
  json(a.res, 200, { allow: !!allow, message }, a.req);
  note(s, `${allow ? 'Allowed' : 'Denied'}: ${a.text.replace(/^Allow /, '')}${message && !allow ? ` (${message})` : ''}`);
  pushChat(s);
}

// A session waits for the phone (its Stop hook holds) only while a phone has that session open. Otherwise the
// computer would be blocked: VS Code shows the hook as Claude still busy and queues what you type until Esc. A
// session nobody is looking at finishes normally, and a phone message later wakes it in the background instead.
// Just after this service starts, phones are still reconnecting, so a waiting hook is kept for a moment.
const STARTED = Date.now();
// Off by default (his choice, 2026-12-10: "i dont want to stuck anything"): a finished session never waits, so the
// computer is never blocked; a phone message for an idle session wakes it in the background right away instead.
// BRIDGE_REMOTE_HOLD=on brings back waiting while a phone has the session open (the reply then shows in VS Code).
const HOLD_ON = process.env.BRIDGE_REMOTE_HOLD === 'on';
const phoneOpen = (s) => HOLD_ON && [...phones].some((p) => p.open === s.id);
const watched = (s) => phoneOpen(s) || (HOLD_ON && Date.now() - STARTED < 15 * 1000);
setTimeout(() => { for (const s of sessions.values()) if (s.kind === 'live') unwatch(s.id); }, 15 * 1000 + 500).unref();
// A phone stopped looking at a session (opened another, went back to the list, closed the page or went to sleep):
// if no other phone has it open, its waiting hook lets go, so the computer is free again.
let stopping = false; // shutting down: phones are disconnected, but waiting hooks keep waiting for the next start
function unwatch(id) {
  if (stopping) return;
  const s = id && sessions.get(id);
  if (!s || s.kind !== 'live' || !s.hold || [...phones].some((p) => p.open === id)) return;
  endHold(s, { release: true });
  if (s.status !== 'working') s.status = 'idle';
  pushSessions();
}

// ---------------------------------------------------------------- notifications (Web Push)
// Sent from this computer straight to the phone's push service (Apple, Google, Mozilla, Microsoft), signed with this
// computer's VAPID key and encrypted for that phone only. A phone that has the app open and on screen gets none.
const PUSH_HOSTS = /(^|\.)(push\.apple\.com|googleapis\.com|mozilla\.com|notify\.windows\.com|push\.services\.mozilla\.com)$/;
function pushOk(sub) {
  try {
    const u = new URL(sub.endpoint);
    return u.protocol === 'https:' && PUSH_HOSTS.test(u.hostname) && typeof sub.keys?.p256dh === 'string' && typeof sub.keys?.auth === 'string';
  } catch { return false; }
}
// Who the notifications say they are from (VAPID "subject"): the phone app's address, never a person's email.
webpush.setVapidDetails(REMOTE_APP_URL.startsWith('https:') ? REMOTE_APP_URL : 'https://github.com/es-77/AgentBridge', state.vapid.publicKey, state.vapid.privateKey);
function notify(payload, { allTurnsOnly = false } = {}) {
  if (!state.enabled) return;
  const body = JSON.stringify(payload);
  for (const dev of state.devices) {
    if (!dev.push || (allTurnsOnly && !dev.allTurns)) continue;
    const onScreen = [...phones].some((p) => p.deviceId === dev.id && p.visible);
    if (onScreen && payload.kind !== 'address') continue;
    if (process.env.BRIDGE_REMOTE_PUSH_LOG) { // tests: record instead of sending
      fs.appendFileSync(process.env.BRIDGE_REMOTE_PUSH_LOG, JSON.stringify({ device: dev.id, ...payload }) + '\n');
      continue;
    }
    webpush.sendNotification(dev.push, body, { TTL: 6 * 3600, urgency: payload.kind === 'ask' ? 'high' : 'normal', topic: payload.tag?.replace(/[^\w-]/g, '').slice(0, 32) || undefined })
      .catch((e) => {
        log('push failed', dev.id, e.statusCode, e.body || e.message);
        if (e.statusCode === 404 || e.statusCode === 410) { delete dev.push; save(); } // the phone unsubscribed
      });
  }
}
const lastReply = (s) => [...refreshChat(s)].reverse().find((i) => i.role === 'agent')?.text || '';
const plainText = (t) => String(t || '').replace(/```[\s\S]*?```/g, ' ').replace(/[*_`#>]/g, '').replace(/\s+/g, ' ').trim();
// A session finished a turn: tell the phone if the turn answered a message from it (or if it wants every turn).
function turnDone(s) {
  const fromPhone = s.phoneTurn;
  s.phoneTurn = false;
  const text = plainText(lastReply(s)).slice(0, 180) || 'Finished.';
  notify({ kind: 'reply', title: liveTitle(s), body: text, url: `?s=${encodeURIComponent(s.id)}`, tag: `reply-${s.sid.slice(0, 8)}` },
    { allTurnsOnly: !fromPhone });
}

function endHold(s, payload) {
  const h = s.hold;
  if (!h) return;
  s.hold = null;
  h.done = true;
  clearTimeout(h.timer);
  log('hold answered', s.sid, Object.keys(payload)[0], `${Date.now() - h.at} ms`);
  json(h.res, 200, payload, h.req);
}
// Give the queued phone messages to the session's waiting Stop hook; Claude takes them as its next instruction.
function deliver(s, h) {
  s.phoneTurn = true;
  const text = s.queue.map((m) => m.text).join('\n\n');
  for (const m of s.queue) m.delivered = true;
  s.queue = [];
  s.status = 'working';
  s.active = Date.now();
  if (h) { s.hold = h; endHold(s, { message: text }); }
  pushChat(s);
}
function releaseAll() {
  for (const s of sessions.values()) if (s.kind === 'live') endHold(s, { release: true });
  pushSessions();
}
// Names from the extension, and the sessions it knows about (so they show even before their next hook event).
function takeBrowserSessions(list) {
  if (!Array.isArray(list)) return;
  for (const x of list.slice(0, 50)) {
    const sid = String(x?.sessionId || '');
    if (!sid) continue;
    browserNames.set(sid, { name: String(x.name || '').slice(0, 60) });
    const agent = agentKey(x.agent || '');
    if (agent === 'claude' && !sessions.has(liveId(sid)) && findTranscript(sid)) {
      const s = liveSession(sid, 'claude');
      s.status = ['working', 'asking'].includes(x.state) ? x.state : 'idle';
      s.active = Number(x.last) || 0;
      refreshChat(s);
    }
  }
}
// Live sessions with no hook event for 12 hours are dropped from the list (their transcript stays on disk).
setInterval(() => {
  for (const s of sessions.values()) if (s.kind === 'live' && !s.hold && Date.now() - (s.active || s.startedAt) > 12 * 3600 * 1000) sessions.delete(s.id);
}, 10 * 60 * 1000).unref();

// ---------------------------------------------------------------- tunnel (free, no account)
// 1. Cloudflare Quick Tunnel: we ask Cloudflare for a free trycloudflare.com address ourselves, waiting up to 90 s
//    (cloudflared's own request gives up at 15 s, and Cloudflare is often slower), then run cloudflared with it. The
//    address is kept in the state file and reused after a restart while Cloudflare still accepts it.
// 2. localhost.run over ssh (built into macOS and Linux): the fallback when cloudflared is missing or Cloudflare fails
//    twice in a row. Its free addresses change now and then.
// Each runs with an empty temporary home: the user's ~/.cloudflared and ~/.ssh are never read or changed.
const tunnel = { url: '', status: 'off', error: '', provider: '', proc: null, retry: 0, busy: false };
let tunnelGen = 0; // bumped by every stop, so steps of an older attempt give up
let cfFails = 0;
let cfMissing = false;
// Where programs live beyond PATH (services started from an editor often get a short PATH): Homebrew and the usual
// Linux places, and on Windows cloudflared's installer folder, winget's links, npm's global folder and OpenSSH.
const WIN = process.platform === 'win32';
const penv = process.env;
const BIN_DIRS = WIN
  ? [penv.ProgramFiles && path.join(penv.ProgramFiles, 'cloudflared'), penv['ProgramFiles(x86)'] && path.join(penv['ProgramFiles(x86)'], 'cloudflared'),
    penv.LOCALAPPDATA && path.join(penv.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links'), penv.APPDATA && path.join(penv.APPDATA, 'npm'),
    penv.SystemRoot && path.join(penv.SystemRoot, 'System32', 'OpenSSH'), path.join(os.homedir(), '.local', 'bin')].filter(Boolean)
  : ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/snap/bin', path.join(os.homedir(), '.local', 'bin')];
// Windows programs end in .exe (or .cmd for npm-installed ones); elsewhere the bare name.
const EXTS = WIN ? ['.exe', '.cmd', '.bat', ''] : [''];
function findBin(name, extraDirs = []) {
  if (name.includes('/') || name.includes('\\')) return fs.existsSync(name) ? name : '';
  for (const d of [...(penv.PATH || '').split(path.delimiter), ...extraDirs, ...BIN_DIRS]) {
    for (const ext of EXTS) {
      const f = d && path.join(d, name + ext);
      if (f && fs.existsSync(f) && fs.statSync(f).isFile()) return f;
    }
  }
  return '';
}
// Start a program found by findBin. A .cmd/.bat needs a shell on Windows (Node refuses otherwise); the arguments
// passed here are always our own (ids, flags), never text from the phone, which goes in on stdin.
// A .js/.mjs file (BRIDGE_CLAUDE pointing at a script, as the tests do) runs with this Node.
function spawnBin(bin, args, opts) {
  if (/\.m?js$/i.test(bin)) return spawn(process.execPath, [bin, ...args], opts);
  return spawn(bin, args, { ...opts, shell: WIN && /\.(cmd|bat)$/i.test(bin) });
}
// An empty home for the tunnel programs, so the user's own ~/.cloudflared and ~/.ssh are never read.
const tempHome = (home) => ({ ...penv, HOME: home, ...(WIN ? { USERPROFILE: home } : {}) });
const nextProvider = () => (TUNNEL_MODE !== 'auto' ? TUNNEL_MODE : cfMissing || cfFails >= 2 ? 'localhost.run' : 'cloudflare');

// The phone always uses our tunnel; the web connector only while it has no fixed address of its own.
const wantTunnel = () => state.enabled || (state.web.enabled && !state.web.url);
function syncTunnel() { if (wantTunnel()) startTunnel(); else stopTunnel(); }
async function startTunnel() {
  if (!TUNNEL || tunnel.proc || tunnel.busy || !wantTunnel()) return;
  const gen = ++tunnelGen;
  tunnel.busy = true;
  tunnel.status = 'starting';
  tunnel.url = '';
  tunnel.provider = nextProvider();
  try {
    if (tunnel.provider === 'localhost.run') startLocalhostRun(gen);
    else await startCloudflare(gen);
  } catch (e) {
    tunnelFailed(gen, e.message, e.missing);
  } finally { tunnel.busy = false; }
}

function tunnelFailed(gen, why, missing = false) {
  if (gen !== tunnelGen) return;
  tunnel.proc = null;
  tunnel.url = '';
  if (tunnel.provider === 'cloudflare') { cfFails++; if (missing) cfMissing = true; } else cfFails = 0;
  if (!wantTunnel()) { tunnel.status = 'off'; return; }
  if (missing && TUNNEL_MODE !== 'auto') { tunnel.status = 'error'; tunnel.error = why; return; }
  tunnel.status = 'starting';
  const next = nextProvider();
  const wait = next !== tunnel.provider ? 1000 : Math.min(60000, 2000 * 2 ** tunnel.retry++);
  tunnel.error = `${why}; ${next !== tunnel.provider ? `trying ${next}` : 'trying again'} in ${Math.max(1, Math.round(wait / 1000))} s`;
  log('tunnel', tunnel.provider, tunnel.error);
  setTimeout(startTunnel, wait).unref?.();
}
function tunnelUp(gen, url) {
  if (gen !== tunnelGen || tunnel.url === url) return;
  tunnel.url = url;
  tunnel.status = 'on';
  tunnel.retry = 0;
  tunnel.error = '';
  if (tunnel.provider === 'cloudflare') cfFails = 0;
  log('tunnel', tunnel.provider, url);
  // A new address: tell every phone that has notifications on, inside the (encrypted) notification itself, so the
  // installed app switches to it by itself. Nothing to do the first time, or when the address is the same as before.
  const host = tunnelHost();
  if (host && host !== state.lastHost) {
    const had = state.lastHost;
    state.lastHost = host;
    if (had) state.web.movedAt = Date.now(); // chat apps still have the old address
    save();
    if (had) notify({ kind: 'address', host, title: 'AgentBridge reconnected', body: 'Your computer has a new address. The app has switched to it.', tag: 'address' });
  }
}
// Run a tunnel program; lines go to onLine; when it ends, the attempt has failed (a stop bumps the generation first).
function runTunnel(gen, bin, args, onLine, home) {
  const proc = spawnBin(bin, args, { env: tempHome(home), stdio: ['ignore', 'pipe', 'pipe'] });
  tunnel.proc = proc;
  let last = '';
  const read = (chunk) => { for (const l of String(chunk).split('\n')) if (l.trim()) { last = l.trim(); onLine(l); } };
  proc.stdout.on('data', read);
  proc.stderr.on('data', read);
  let ended = false;
  const end = (why) => {
    if (ended) return;
    ended = true;
    fs.rmSync(home, { recursive: true, force: true });
    if (tunnel.proc === proc) tunnelFailed(gen, why);
  };
  proc.on('error', (e) => end(e.message));
  proc.on('exit', () => end(`${tunnel.provider} stopped${last ? `: ${last.replace(/^\S+Z\s+\w+\s+/, '').slice(0, 120)}` : ''}`));
  return proc;
}

async function startCloudflare(gen) {
  const bin = findBin(process.env.BRIDGE_CLOUDFLARED || 'cloudflared');
  if (!bin) throw Object.assign(new Error('cloudflared is not installed (brew install cloudflared)'), { missing: true });
  let q = state.quick;
  if (!q) {
    tunnel.error = 'Asking Cloudflare for a free address (it can take a minute)';
    let res;
    try {
      res = await fetch(TUNNEL_API, {
        method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'cloudflared/agentbridge' }, signal: AbortSignal.timeout(90000),
      });
    } catch (e) { throw new Error(/abort|timeout/i.test(e.name + e.message) ? 'Cloudflare did not answer in 90 s' : `Cloudflare: ${e.message}`); }
    if (!res.ok) throw new Error(`Cloudflare answered ${res.status}`);
    const j = await res.json().catch(() => ({}));
    const t = j.result || j;
    if (!t.id || !t.secret || !/^[a-z0-9-]+\.trycloudflare\.com$/.test(String(t.hostname))) throw new Error('Cloudflare gave no address');
    if (gen !== tunnelGen) return;
    q = { id: t.id, secret: t.secret, account: t.account_tag, hostname: t.hostname };
    state.quick = q;
    save();
  }
  tunnel.error = 'Connecting to Cloudflare';
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentbridge-cf-'));
  const cred = path.join(home, 'tunnel.json');
  fs.writeFileSync(cred, JSON.stringify({ AccountTag: q.account, TunnelSecret: q.secret, TunnelID: q.id }), { mode: 0o600 });
  let registered = false;
  const proc = runTunnel(gen, bin, ['tunnel', '--no-autoupdate', '--credentials-file', cred, 'run', '--url', `http://127.0.0.1:${REMOTE_PORT}`, q.id], (line) => {
    if (/Registered tunnel connection/.test(line)) { registered = true; tunnelUp(gen, `https://${q.hostname}`); }
  }, home);
  // Not connected within 40 s: the saved address is probably gone; drop it and ask for a new one next time.
  setTimeout(() => {
    if (!registered && tunnel.proc === proc) { state.quick = null; save(); proc.kill(); }
  }, 40000).unref();
  proc.on('exit', () => { if (!registered && state.quick?.id === q.id) { state.quick = null; save(); } });
}

function startLocalhostRun(gen) {
  const ssh = findBin('ssh');
  if (!ssh) throw new Error('ssh is not installed');
  tunnel.error = 'Connecting to localhost.run';
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentbridge-lhr-'));
  runTunnel(gen, ssh, [
    '-F', os.devNull, '-T', '-o', 'BatchMode=yes', '-o', 'ExitOnForwardFailure=yes', '-o', 'ServerAliveInterval=30',
    '-o', 'ServerAliveCountMax=3', '-o', 'StrictHostKeyChecking=accept-new', '-o', `UserKnownHostsFile=${path.join(home, 'known_hosts')}`,
    '-o', 'PubkeyAuthentication=no', '-o', 'IdentitiesOnly=yes', // never offers the user's own ssh keys
    '-R', `80:127.0.0.1:${REMOTE_PORT}`, 'nokey@localhost.run',
  ], (line) => {
    const m = /https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.lhr\.life/.exec(line); // e.g. https://6ea76adcec5f66.app.lhr.life // its address can change while it runs: follow it
    if (m) tunnelUp(gen, m[0]);
  }, home);
}

function stopTunnel() {
  tunnelGen++;
  const p = tunnel.proc;
  Object.assign(tunnel, { proc: null, url: '', status: 'off', error: '', provider: '', retry: 0 });
  cfFails = 0;
  if (p) p.kill();
}
// Cloudflare drops a free address after a while (often when the computer slept), and cloudflared goes on as if nothing
// happened. So look at the address from outside: gone from the internet means a new one is needed; there but not
// reaching us means connecting again. Being offline changes nothing.
const CHECK_MS = Number(process.env.BRIDGE_TUNNEL_CHECK_MS) || 30 * 1000;
const seen = { url: '', ok: false, since: 0, bad: 0, busy: false };
async function watchTunnel() {
  if (tunnel.provider !== 'cloudflare' || tunnel.status !== 'on' || seen.busy) return;
  const { url } = tunnel;
  if (seen.url !== url) Object.assign(seen, { url, ok: false, since: Date.now(), bad: 0 });
  seen.busy = true;
  const exists = await nameExists(new URL(url).hostname);
  let cut = false;
  if (exists) cut = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(8000) }).then((r) => r.status >= 520, () => false);
  seen.busy = false;
  if (tunnel.url !== url || exists === null) return;
  if (exists && !cut) { seen.ok = true; seen.bad = 0; return; }
  if (!seen.ok && Date.now() - seen.since < 8 * CHECK_MS) return; // a new address takes a while to show up
  if (++seen.bad < 3) return;
  log('tunnel address', exists ? 'does not reach this computer; reconnecting' : 'is gone; getting a new one');
  if (!exists) { state.quick = null; save(); }
  seen.url = '';
  stopTunnel();
  syncTunnel();
}
setInterval(watchTunnel, CHECK_MS).unref();
// The link the popup shows and the QR holds. With the phone app (REMOTE_APP_URL): the app's fixed address, with this
// computer's tunnel address and the secret in the #fragment (a fragment never reaches GitHub or any server).
// Without it: the page the tunnel itself serves.
const tunnelHost = () => { try { return new URL(tunnel.url).host; } catch { return ''; } };
// While that site isn't there (a fork that hasn't switched GitHub Pages on), the tunnel's own page is used instead.
let appMissing = false;
async function checkApp() {
  if (!REMOTE_APP_URL || !state.enabled) return;
  try { appMissing = (await fetch(REMOTE_APP_URL, { method: 'HEAD', signal: AbortSignal.timeout(8000) })).status === 404; } catch {} // offline: no change
}
setInterval(checkApp, 60 * 1000).unref();
const link = () => (!tunnel.url || !state.enabled ? '' : REMOTE_APP_URL && !appMissing ? `${REMOTE_APP_URL}#h=${tunnelHost()}&k=${state.secret}` : `${tunnel.url}/#k=${state.secret}`);

// ---------------------------------------------------------------- phone side (REMOTE_PORT)
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const VENDOR = {
  '/vendor/xterm.js': require.resolve('@xterm/xterm/lib/xterm.js'), // the phone app's build copies these too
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

const webBase = () => state.web.url || tunnel.url;
const webChat = new WebChat({ reviewFile: `${REMOTE_FILE}.review`, web: state.web, save, base: webBase, log });
// A fixed address the user's own tunnel serves (a Cloudflare named tunnel, Tailscale Funnel, ngrok): https, no path.
function fixedUrl(s) {
  let u;
  try { u = new URL(String(s).trim()); } catch { return ''; }
  const local = u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname); // trying it on this computer
  return (u.protocol === 'https:' || local) && !u.username && !u.search && !u.hash && /^\/(mcp\/?)?$/.test(u.pathname) ? u.origin : '';
}

const phoneHttp = http.createServer(async (req, res) => {
  let url;
  try { url = new URL(req.url, 'http://x'); } catch { res.writeHead(400); return res.end(); }
  try {
    if (await webChat.handle(req, res, url, clientIp(req))) return;
  } catch (e) {
    log('web connector', e.message);
    if (!res.headersSent) res.writeHead(400);
    return res.end();
  }
  let file = url.pathname === '/' ? path.join(WEB_DIR, 'index.html') : VENDOR[url.pathname];
  const logo = /^\/agents\/([a-z]+)\.svg$/.exec(url.pathname); // the extension's agent logos
  if (logo) file = path.join(AGENT_ICONS, `${logo[1]}.svg`);
  if (!file && /^\/[a-z0-9-]+\.(js|css|svg|png|webmanifest)$/.test(url.pathname)) file = path.join(WEB_DIR, url.pathname.slice(1));
  if (!file || !fs.existsSync(file) || req.method !== 'GET') { res.writeHead(404); return res.end(); }
  // The agents' logos are also shown by the phone app on its own address (GitHub Pages).
  res.writeHead(200, {
    'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'content-security-policy': CSP,
    ...(logo ? { 'cross-origin-resource-policy': 'cross-origin' } : {}),
    'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store',
  });
  fs.createReadStream(file).pipe(res);
});
// Only this tunnel's own page and the phone app may open the socket (the secret and the device token are still needed).
const APP_ORIGIN = REMOTE_APP_URL ? new URL(REMOTE_APP_URL).origin : '';
const phoneWss = new WebSocketServer({
  server: phoneHttp, path: '/ws', maxPayload: 256 * 1024,
  verifyClient: ({ req }) => {
    const origin = req.headers.origin;
    if (!origin || origin === APP_ORIGIN) return true;
    try { return new URL(origin).host === req.headers.host; } catch { return false; }
  },
});
phoneWss.on('connection', (ws, req) => {
  const ip = clientIp(req);
  ws.authed = false;
  const kill = setTimeout(() => { if (!ws.authed && !ws.pairing) ws.close(4401, 'no hello'); }, 10000);
  ws.on('message', (raw) => {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (!ws.authed) return hello(ws, m, ip, kill);
    const live = sessions.get(m.id)?.kind === 'live' ? sessions.get(m.id) : null;
    if (m.type === 'open' && sessions.has(m.id)) {
      const s = sessions.get(m.id);
      const before = ws.open;
      ws.open = s.id;
      if (before !== s.id) unwatch(before);
      if (live) return send(ws, { type: 'chat', id: s.id, items: refreshChat(s) });
      send(ws, { type: 'screen', id: s.id, data: s.buf, cols: s.cols, rows: s.rows });
      send(ws, { type: 'chat', id: s.id, items: s.chat });
    } else if (live && m.type === 'send') {
      const text = String(m.text || '').trim().slice(0, 20000);
      if (!text) return;
      const item = { text, at: Date.now(), delivered: false };
      live.sent.push(item);
      live.queue.push(item);
      live.released = false; // writing to it takes it back for the phone
      if (live.hold) deliver(live, live.hold);
      else if (canWake(live)) wake(live);
      else pushChat(live);
    } else if (live && m.type === 'permission') {
      const a = live.asks.get(String(m.ask || ''));
      if (a) answerAsk(live, a, m.allow === true, m.allow === true ? '' : 'denied from the phone');
    } else if (live && m.type === 'release') {
      live.released = true;
      endHold(live, { release: true });
      if (live.status !== 'working') live.status = 'idle';
      pushSessions();
    } else if (live && m.type === 'control') {
      live.released = false;
      pushSessions();
    } else if (m.type === 'push') {
      // This phone's notification subscription (its browser's push service address and keys), or null to stop.
      const dev = state.devices.find((d) => d.id === ws.deviceId);
      if (!dev) return;
      if (m.sub === null) delete dev.push;
      else if (pushOk(m.sub)) dev.push = { endpoint: m.sub.endpoint, keys: { p256dh: m.sub.keys.p256dh, auth: m.sub.keys.auth } };
      if (typeof m.allTurns === 'boolean') dev.allTurns = m.allTurns;
      save();
      send(ws, { type: 'push-state', on: !!dev.push, allTurns: !!dev.allTurns });
    } else if (m.type === 'visible') {
      ws.visible = m.on === true;
    } else if (m.type === 'close') {
      const before = ws.open;
      ws.open = null;
      unwatch(before);
    } else if ((m.type === 'input' || m.type === 'send') && sessions.get(m.id)?.wrapper) {
      const data = String(m.type === 'send' ? m.text : m.data).slice(0, 20000);
      send(sessions.get(m.id).wrapper, m.type === 'send' ? { type: 'send', text: data } : { type: 'input', data });
    }
  });
  ws.on('close', () => { phones.delete(ws); unwatch(ws.open); for (const [id, p] of pending) if (p.ws === ws) pending.delete(id); });
});

const cleanName = (n) => String(n || '').replace(/[^\w .·()/-]/g, '').slice(0, 40);
const online = (id) => [...phones].some((p) => p.deviceId === id);
function hello(ws, m, ip, kill) {
  if (m.type !== 'hello' || !state.enabled) return ws.close(4403, 'remote access is off');
  if (locked(ip)) return ws.close(4429, 'too many attempts');
  if (typeof m.k !== 'string' || !crypto.timingSafeEqual(Buffer.from(hash(m.k)), Buffer.from(hash(state.secret)))) {
    failed(ip);
    return ws.close(4401, 'bad link');
  }
  const dev = state.devices.find((d) => d.id === m.device?.id);
  if (dev && typeof m.device?.token === 'string' && hash(m.device.token) === dev.tokenHash) {
    dev.lastSeen = Date.now();
    const name = cleanName(m.device?.name);
    if (name) dev.name = name; // e.g. an older app that said "Safari" for the Home Screen app
    save();
    ws.deviceId = dev.id;
    return ready(ws, kill);
  }
  if (pending.size >= 5) return ws.close(4429, 'too many pairing requests');
  const id = rnd(9);
  const code = String(crypto.randomInt(1000, 10000));
  const name = cleanName(m.device?.name) || 'Phone';
  pending.set(id, { id, name, code, ip, ws, deviceId: String(m.device?.id || rnd(9)).slice(0, 40), at: Date.now() });
  ws.pairing = id;
  send(ws, { type: 'pairing', code });
  setTimeout(() => { if (pending.delete(id)) ws.close(4408, 'not approved in time'); }, 3 * 60 * 1000).unref();
}
function ready(ws, kill) {
  clearTimeout(kill);
  ws.authed = true;
  ws.visible = true;
  phones.add(ws);
  const dev = state.devices.find((d) => d.id === ws.deviceId);
  send(ws, { type: 'ready', vapidKey: state.vapid.publicKey, push: !!dev?.push, allTurns: !!dev?.allTurns });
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
    running: true, version: SERVICE_VERSION, dir: PROJECT_DIR, autostart: autostartOn(), enabled: state.enabled, tunnel: { status: TUNNEL ? tunnel.status : 'disabled', url: tunnel.url, error: tunnel.error, provider: tunnel.provider },
    link: l, qr: l ? await QRCode.toString(l, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }) : '',
    sessions: sessionList(),
    pending: [...pending.values()].map(({ id, name, code, at }) => ({ id, name, code, at })),
    devices: state.devices.map(({ id, name, approvedAt, lastSeen, push }) => ({ id, name, approvedAt, lastSeen, notifications: !!push, online: online(id) })),
    app: REMOTE_APP_URL,
    web: { enabled: state.web.enabled, address: state.web.url, full: state.web.full, folders: state.web.folders, autoEdit: state.web.autoEdit, asks: webChat.folderAsks(), ...webChat.review.list(), url: state.web.enabled && webBase() ? `${webBase()}/mcp` : '', ready: webChat.ready(), moved: !state.web.url && state.web.connections.length > 0 && !state.web.connections.some((c) => c.approvedAt > (state.web.movedAt || 0)), ...webChat.oauth.list() },
  };
}

const said = (body) => String(body.message || '').trim().slice(0, 2000); // the user's words for the chat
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
    case 'GET /status': case 'POST /status':
      if (body.browserSessions) takeBrowserSessions(body.browserSessions);
      return json(res, 200, await status(), req);
    case 'POST /browser-sessions':
      takeBrowserSessions(body.list);
      pushSessions();
      return json(res, 200, { ok: true }, req);
    case 'POST /enable': {
      state.enabled = !!body.on; save();
      syncTunnel();
      checkApp();
      if (!state.enabled) { releaseAll(); for (const p of phones) p.close(4403, 'remote access is off'); }
      return json(res, 200, await status(), req);
    }
    case 'POST /autostart':
      try { setAutostart(body.on === true); } catch (e) { return json(res, 500, { error: e.message }, req); }
      return json(res, 200, await status(), req);
    case 'POST /web/enable':
      state.web.enabled = !!body.on; save();
      syncTunnel();
      if (state.web.enabled) webChat.start(); else await webChat.stop();
      return json(res, 200, await status(), req);
    case 'POST /web/url': {
      const address = body.url ? fixedUrl(body.url) : '';
      if (body.url && !address) return json(res, 400, { error: 'give an https address without a path, e.g. https://bridge.example.com' }, req);
      state.web.url = address; save();
      syncTunnel();
      return json(res, 200, await status(), req);
    }
    case 'POST /web/full':
      state.web.full = body.on === true; save();
      return json(res, 200, await status(), req);
    case 'POST /web/folders': {
      let folders = state.web.folders.filter((f) => f !== body.remove);
      if (body.add) {
        try { folders = [...new Set([...folders, sharedFolder(body.add)])]; } catch (e) { return json(res, 400, { error: e.message }, req); }
      }
      // auto: { folder, on } accepts every change in a shared folder without asking, or stops that. A folder that is no longer shared loses it too.
      let autoEdit = state.web.autoEdit.filter((f) => folders.includes(f));
      if (body.auto) {
        if (!folders.includes(body.auto.folder)) return json(res, 400, { error: 'share the folder first' }, req);
        autoEdit = autoEdit.filter((f) => f !== body.auto.folder);
        if (body.auto.on === true) autoEdit.push(body.auto.folder);
      }
      state.web.folders = folders; state.web.autoEdit = autoEdit; save();
      return json(res, 200, await status(), req);
    }
    case 'POST /web/folders/pick': // the system's own picker; the popup closes when it opens, so the folder is added here
      try {
        const picked = await pickFolder();
        if (picked) { const f = sharedFolder(picked); state.web.folders = [...new Set([...state.web.folders, f])]; save(); }
      } catch (e) { return json(res, 400, { error: e.message }, req); }
      return json(res, 200, await status(), req);
    case 'POST /web/change': case 'POST /web/undo': {
      const ids = Array.isArray(body.ids) ? body.ids.map(String).slice(0, 100) : null;
      const undo = url.pathname === '/web/undo';
      const bad = ids ? (undo ? webChat.review.undoAll(ids) : await webChat.review.decideAll(ids, body.accept === true)) : undo ? webChat.review.undo(body.id) : webChat.review.decide(body.id, body.accept === true, body.always === true, said(body));
      return bad ? json(res, 409, { error: bad }, req) : json(res, 200, await status(), req);
    }
    case 'POST /web/review': { // changes already made: accept, reject (put back), or with neither only a comment
      const items = Array.isArray(body.items) ? body.items.slice(0, 200) : [];
      const accept = typeof body.accept === 'boolean' ? body.accept : undefined;
      if (!items.length || (accept === undefined && !said(body))) return json(res, 400, { error: 'nothing to do' }, req);
      const bad = webChat.review.review(items, accept, said(body));
      return bad ? json(res, 409, { error: bad }, req) : json(res, 200, await status(), req);
    }
    case 'POST /web/mode': // what happens to a web chat's file changes: ask | later | auto
      if (!MODES.includes(body.mode)) return json(res, 400, { error: 'no such mode' }, req);
      await webChat.review.setMode(body.mode);
      return json(res, 200, await status(), req);
    case 'POST /web/share': // the answer to a web chat's request to read a folder
      if (!webChat.answerFolder(body.id, body.allow === true, (f) => { state.web.folders = [...new Set([...state.web.folders, f])]; save(); })) return json(res, 404, { error: 'no such request' }, req);
      return json(res, 200, await status(), req);
    case 'POST /web/approve': case 'POST /web/deny':
      if (!webChat.oauth.answer(body.id, url.pathname === '/web/approve')) return json(res, 404, { error: 'no such request' }, req);
      return json(res, 200, await status(), req);
    case 'POST /web/remove':
      webChat.oauth.remove(body.id);
      return json(res, 200, await status(), req);
    case 'POST /approve': case 'POST /deny': {
      const p = pending.get(body.id);
      if (!p) return json(res, 404, { error: 'no such request' }, req);
      pending.delete(p.id);
      p.ws.pairing = null;
      if (url.pathname === '/deny') { p.ws.close(4403, 'denied on the computer'); return json(res, 200, await status(), req); }
      const token = rnd(32);
      // The same phone pairing again (the Home Screen app added again, the link opened in a new browser) replaces its
      // old entry instead of piling up: entries with the same name that aren't connected right now go.
      state.devices = state.devices.filter((d) => d.id !== p.deviceId && !(d.name === p.name && !online(d.id)));
      state.devices.push({ id: p.deviceId, name: p.name, tokenHash: hash(token), approvedAt: Date.now(), lastSeen: Date.now() });
      save();
      send(p.ws, { type: 'paired', token });
      p.ws.deviceId = p.deviceId;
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
    case 'POST /hold': {
      // A live session's Stop hook waits here for the phone. Answers: { message } | { release } | { wait } (ask again).
      let s = sessions.get(liveId(body.session));
      // A hook that kept waiting through a restart of this service: know its session again.
      if (!s && state.enabled && UUID.test(String(body.session || '')) && safeTranscript(body.transcript)) {
        s = liveSession(body.session, agentKey(body.agent || 'claude'));
        s.transcript = safeTranscript(body.transcript);
        if (body.cwd) s.cwd = String(body.cwd).slice(0, 500);
        s.active = Date.now();
      }
      // Messages already waiting go in right away; otherwise wait only while a phone has this session open.
      if (!s || !state.enabled || s.released || (!s.queue.length && !watched(s))) return json(res, 200, { release: true }, req);
      const h = { res, req, done: false, timer: null, at: Date.now() };
      if (s.queue.length) return deliver(s, h);
      if (s.hold) endHold(s, { wait: true }); // an older request from the same hook
      s.hold = h;
      s.status = 'idle';
      s.idleConfirmed = true;
      h.timer = setTimeout(() => endHold(s, { wait: true }), HOLD_POLL_MS);
      // The hook was stopped (Esc on the computer, or its time limit): the session is no longer waiting for the phone.
      res.on('close', () => {
        if (h.done) {
          setTimeout(() => { if (!s.hold) pushSessions(); }, 3000).unref();
          return;
        }
        h.done = true;
        clearTimeout(h.timer);
        log('hold dropped by the hook', s.sid, `${Date.now() - h.at} ms`);
        if (s.hold === h) { s.hold = null; pushSessions(); }
      });
      pushSessions();
      return;
    }
    case 'POST /permission': {
      // remote_permission (index.js) in a woken run: show the prompt on the phone and wait for Allow or Deny.
      const s = sessions.get(liveId(body.session));
      if (!s || !state.enabled) return json(res, 200, { allow: false, message: 'Remote access is off' }, req);
      const a = { id: rnd(6), text: describeAsk(body.tool, body.input), at: Date.now(), res, req, done: false, timer: null };
      a.timer = setTimeout(() => answerAsk(s, a, false, 'no answer from the phone in 15 minutes'), 15 * 60 * 1000);
      res.on('close', () => { if (!a.done) { a.done = true; clearTimeout(a.timer); s.asks.delete(a.id); pushChat(s); } });
      s.asks.set(a.id, a);
      s.status = 'asking';
      s.active = Date.now();
      pushChat(s);
      notify({ kind: 'ask', title: `${liveTitle(s)} needs your OK`, body: a.text, url: `?s=${encodeURIComponent(s.id)}`, tag: `ask-${a.id}` });
      return;
    }
    case 'POST /take': {
      // A live session's after-tool hook: hand over phone messages that arrived while it works.
      const s = sessions.get(liveId(body.session));
      // A tool call just ran, so the session is working (this service may have been restarted and not know it).
      if (s && s.status !== 'working' && !s.hold) { s.status = 'working'; s.idleConfirmed = false; s.active = Date.now(); pushSessions(); }
      if (!s || !state.enabled || !s.queue.length) return json(res, 200, {}, req);
      const text = s.queue.map((m) => m.text).join('\n\n');
      for (const m of s.queue) m.delivered = true;
      s.queue = [];
      s.phoneTurn = true;
      s.active = Date.now();
      json(res, 200, { message: text }, req);
      return pushChat(s);
    }
    case 'POST /hook': {
      if (body.session) {
        // Any Claude Code session with the hooks (hook.js), started the usual way.
        const s = liveSession(body.session, agentKey(body.agent || 'claude'));
        if (body.transcript) s.transcript = safeTranscript(body.transcript) || s.transcript;
        if (body.cwd) s.cwd = String(body.cwd).slice(0, 500);
        if (body.mode) s.mode = String(body.mode).slice(0, 40);
        s.active = Date.now();
        saveSoon();
        if (body.event === 'prompt') { s.status = 'working'; s.idleConfirmed = false; }
        else if (body.state === 'asking') s.status = 'asking';
        else if (body.state === 'idle') {
          s.status = 'idle';
          s.idleConfirmed = true;
          if (body.event === 'stop' && !s.runner && !s.queue.length) setTimeout(() => turnDone(s), 300); // after the transcript has the reply
        }
        pushChat(s);
        return json(res, 200, { hold: !!body.hold && state.enabled && !s.released && (phoneOpen(s) || s.queue.length > 0) }, req);
      }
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
  if (stopping) return;
  stopping = true;
  // Stop answering at once: a switch pressed now must reach the next service, not this one.
  adminHttp.close();
  phoneHttp.close();
  clearTimeout(saveTimer);
  try { save(); } catch {} // the live sessions, so the next start still knows them
  for (const s of sessions.values()) s.runner?.kill(); // a woken run would otherwise outlive this service unseen
  stopTunnel();
  for (const p of phones) p.close(1001, 'stopping');
  Promise.race([webChat.stop(), new Promise((r) => setTimeout(r, 3000))]).finally(() => setTimeout(() => process.exit(0), 100));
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
    syncTunnel();
    checkApp();
    if (state.web.enabled) webChat.start();
  });
});
