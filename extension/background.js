// AgentBridge service worker.
// Connects to the local agentbridge MCP hub over ws://127.0.0.1:<port> as soon as Chrome starts (no login:
// the hub trusts this extension by its fixed ID), runs the tool calls it receives in tabs inside each Claude
// session's own tab group, and sends the results back.

import { DEFAULTS, SERVER_KEYS } from './settings.js';
const BLOCKED_SCHEMES = /^(chrome|chrome-extension|chrome-untrusted|devtools|edge|brave|javascript|view-source):/i;
const MAX_SIDE = 1568;

let ws = null;
let platform = 'mac';
chrome.runtime.getPlatformInfo().then((p) => (platform = p.os));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- settings, status, activity log

// Settings are read on every call, so keep them in memory and drop the copy when the popup changes them.
let settingsCache = null;
const getSettings = async () => (settingsCache ??= await chrome.storage.local.get(DEFAULTS));

// Every Chrome running the extension gets a friendly name on first run, so the user can tell Claude which one
// to use ("use Jade Otter"). They can rename it in the popup.
const NAME_A = ['Amber', 'Coral', 'Jade', 'Ruby', 'Indigo', 'Sage', 'Cobalt', 'Saffron', 'Teal', 'Scarlet', 'Olive', 'Silver', 'Copper', 'Violet', 'Mint', 'Golden'];
const NAME_B = ['Falcon', 'Otter', 'Fox', 'Lynx', 'Heron', 'Panda', 'Koala', 'Tiger', 'Owl', 'Whale', 'Raven', 'Bison', 'Gecko', 'Crane', 'Puma', 'Seal'];
async function ensureName() {
  const { browserName } = await chrome.storage.local.get('browserName');
  if (browserName) return browserName;
  const pick = (a) => a[crypto.getRandomValues(new Uint32Array(1))[0] % a.length];
  const name = `${pick(NAME_A)} ${pick(NAME_B)}`;
  await chrome.storage.local.set({ browserName: name });
  return name;
}

async function getBrowserId() {
  let { browserId } = await chrome.storage.local.get('browserId');
  if (!browserId) {
    browserId = crypto.randomUUID();
    await chrome.storage.local.set({ browserId });
  }
  return browserId;
}

async function setStatus(state, detail = '') {
  await chrome.storage.session.set({ status: { state, detail, at: Date.now() } });
  const { paused } = await getSettings();
  const badge = paused ? { text: '||', color: '#6b7280' } : state === 'connected' ? { text: '', color: '#16a34a' } : { text: '!', color: '#d97706' };
  chrome.action.setBadgeText({ text: badge.text });
  chrome.action.setBadgeBackgroundColor({ color: badge.color });
}

// Never awaited by tool calls; writes are chained so concurrent calls don't drop entries.
let logChain = Promise.resolve();
function logActivity(entry) {
  const at = Date.now();
  logChain = logChain.then(async () => {
    const { activity = [] } = await chrome.storage.session.get('activity');
    activity.unshift({ at, ...entry });
    await chrome.storage.session.set({ activity: activity.slice(0, 200) });
  }).catch(() => {});
  return logChain;
}

// ---------------------------------------------------------------- connection to the hub

let probing = false;
let retryTimer = null;
async function connect() {
  if (probing || (ws && (ws.readyState === WebSocket.CONNECTING || ws.readyState === WebSocket.OPEN))) return;
  const s = await getSettings();
  // Check that a hub is listening before opening the WebSocket: a WebSocket to a closed port is logged on the
  // chrome://extensions Errors page every retry, a failed fetch is not. The hub answers plain HTTP with 426.
  probing = true;
  const up = await fetch(`http://127.0.0.1:${s.port}/`, { cache: 'no-store' }).then(() => true, () => false);
  probing = false;
  if (!up) {
    setStatus('disconnected', 'waiting for a coding agent (no agentbridge server running)');
    clearTimeout(retryTimer);
    retryTimer = setTimeout(connect, 3000);
    return;
  }
  if (ws && (ws.readyState === WebSocket.CONNECTING || ws.readyState === WebSocket.OPEN)) return;
  let sock;
  try {
    sock = new WebSocket(`ws://127.0.0.1:${s.port}`);
  } catch (e) {
    return setStatus('disconnected', e.message);
  }
  ws = sock;
  setStatus('connecting');
  sock.onopen = async () => {
    sock.send(JSON.stringify({
      type: 'hello', role: 'extension', browserId: await getBrowserId(),
      name: s.browserName || `Chrome on ${platform}`, platform, version: chrome.runtime.getManifest().version,
    }));
  };
  sock.onmessage = (ev) => onHubMessage(sock, ev.data);
  sock.onclose = (ev) => {
    if (ws === sock) ws = null;
    setStatus('disconnected', ev.reason || 'waiting for a coding agent (no agentbridge server running)');
    setTimeout(connect, 3000);
  };
  sock.onerror = () => {};
}

function send(sock, msg) {
  if (sock.readyState === WebSocket.OPEN) sock.send(JSON.stringify(msg));
}

async function onHubMessage(sock, raw) {
  let msg;
  try { msg = JSON.parse(raw); } catch { return; }
  if (msg.type === 'welcome') { sendConfig(); return setStatus('connected', `hub on port ${(await getSettings()).port}`); }
  if (msg.type === 'error') return setStatus('error', msg.error);
  if (msg.type === 'sessions') return chrome.storage.session.set({ sessions: msg.sessions, using: msg.using || [] });
  if (msg.type === 'session-status') {
    const prev = hookState.get(msg.sessionId)?.state;
    hookState.set(msg.sessionId, { state: msg.state, at: Date.now() });
    sessionAlert(msg.sessionId, prev, msg.state, msg.message).catch(() => {});
    return paintStatus();
  }
  if (msg.type === 'call') {
    try {
      const result = await handleCall(msg);
      send(sock, { type: 'result', id: msg.id, ok: true, result });
    } catch (e) {
      send(sock, { type: 'result', id: msg.id, ok: false, error: String(e?.message || e) });
    }
  }
}

// Keep the service worker alive (Chrome 116+ extends its lifetime while a WebSocket has traffic).
setInterval(() => { if (ws) send(ws, { type: 'ping' }); }, 20000);
chrome.alarms.create('reconnect', { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener((a) => { if (a.name === 'reconnect') connect(); });
chrome.runtime.onStartup.addListener(() => ensureName().then(connect));
chrome.runtime.onInstalled.addListener(() => ensureName().then(connect));
// The MCP server enforces uploads, screenshots and wait times, so it gets those settings from here.
async function sendConfig() {
  if (!ws) return;
  const s = await getSettings();
  send(ws, { type: 'config', config: Object.fromEntries(SERVER_KEYS.map((k) => [k, s[k]])) });
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  settingsCache = null;
  if (SERVER_KEYS.some((k) => changes[k])) sendConfig();
  if (changes.groupColor || changes.groupPrefix) restyleGroups();
  if (changes.statusIcons || changes.idleAfterSec) paintStatus();
  if (changes.stoppedSessions) { stoppedCache = changes.stoppedSessions.newValue || {}; paintStatus(); }
  if (changes.port || changes.browserName) { try { ws?.close(); } catch {} ws = null; connect(); }
  if (changes.paused) chrome.storage.session.get('status').then(({ status }) => setStatus(status?.state || 'disconnected', status?.detail));
});
chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (m?.type === 'user-done' && sender.tab) { reply({ ok: finishWait(sender.tab.id, 'done') }); return; }
  // From the popup's session list. Only the extension's own pages may send these, never a content script.
  const ownPage = sender.id === chrome.runtime.id && String(sender.url || '').startsWith(chrome.runtime.getURL(''));
  if (m?.type === 'show-session' && ownPage) { showSession(m.sessionId).then(reply, (e) => reply({ error: e.message })); return true; }
  if (m?.type === 'stop-session' && ownPage) { stopSession(m.sessionId, m.stop !== false).then(() => reply(true)); return true; }
  if (m?.type === 'reconnect') { try { ws?.close(); } catch {} ws = null; connect().then(() => reply(true)); return true; }
  // The popup's Remote access or Connect web switch while the remote service isn't running: the hub starts it (no command needed).
  if (m?.type === 'remote-start' && ownPage) {
    const ok = ws?.readyState === WebSocket.OPEN;
    if (ok) ws.send(JSON.stringify({ type: m.what === 'web' ? 'web-start' : 'remote-start' }));
    reply({ ok, error: ok ? '' : 'AgentBridge is not connected to an agent session yet.' });
  }
});
ensureName().then(connect);

// ---------------------------------------------------------------- tab groups (one per Claude session)

// sessionId -> groupId, and sessionId -> { label, name, host } for the group's title. Kept in memory and
// mirrored to storage.local, so a restarted service worker or a reloaded/updated extension still knows each
// session's group (group ids last until Chrome quits; entries for groups that are gone are pruned).
let groupsCache = null;
let namesCache = null;
async function loadGroups() {
  if (!groupsCache) {
    const s = await chrome.storage.local.get({ groups: {}, groupNames: {} });
    groupsCache = s.groups;
    namesCache = s.groupNames;
  }
  return groupsCache;
}
const saveGroups = () => chrome.storage.local.set({ groups: groupsCache, groupNames: namesCache }).catch(() => {});
async function getGroups() { return loadGroups(); }

// Which coding agent a session is (Claude, Cursor, Codex, Gemini, ...), as its MCP server reported it.
const agentOf = (sessionId) => namesCache?.[sessionId]?.agent || 'AI agent';

// The chip shows the task name the agent gave, else the site it is on, else the project folder.
function sessionName(sessionId) {
  const n = namesCache?.[sessionId] || {};
  return n.name || n.host || n.label || sessionId.slice(0, 4);
}

async function noteSession(sessionId, patch) {
  await loadGroups();
  const n = (namesCache[sessionId] ||= {});
  let changed = false;
  for (const [k, v] of Object.entries(patch)) if (v && n[k] !== v) { n[k] = v; changed = true; }
  if (!changed) return;
  saveGroups();
  const gid = groupsCache[sessionId];
  if (gid != null) await titleGroup(sessionId, gid).catch(() => {});
}

async function titleGroup(sessionId, gid) {
  if ([...waits.values()].some((w) => w.gid === gid)) return; // a wait_for_user owns the chip until it ends
  const s = await getSettings();
  const base = `${s.groupPrefix || agentOf(sessionId)} · ${sessionName(sessionId)}`.slice(0, 40);
  // Two sessions on the same task or site would get identical chips; number the later one.
  const others = new Set((await chrome.tabGroups.query({})).filter((g) => g.id !== gid).map((g) => bareTitle(g.title)));
  let title = base;
  for (let i = 2; others.has(title); i++) title = `${base} ${i}`;
  const pw = pageWaits.get(sessionId);
  if (pw) {
    // wait_for: the seconds left and what it waits for, first, because Chrome cuts long chip names short.
    const left = Math.max(0, Math.ceil((pw.until - Date.now()) / 1000));
    title = `⏳ ${left}s ${pw.what} · ${title}`;
  } else if (s.statusIcons) {
    const st = sessionState(sessionId, s);
    title = `${st === 'working' ? SPIN[frame % SPIN.length] : ICONS[st] || IDLE} ${title}`;
  }
  const g = await chrome.tabGroups.get(gid);
  if (g.title !== title) await chrome.tabGroups.update(gid, { title });
}

// ---------------------------------------------------------------- live status on each group chip
// Exact when the Claude Code hooks are installed (server/scripts/hooks.mjs): they report when a turn starts
// (working), ends (idle) and when Claude Code is asking the user for permission (asking). Without them it is a
// guess: working while a call runs or one finished less than idleAfterSec ago. A spinner turns every 0.7 s while
// working; 💤 idle; 🔔 asking in Claude Code; ⏸ stopped from the popup; 🟠 Claude needs you (wait_for_user).
const SPIN = ['◐', '◓', '◑', '◒'];
const IDLE = '💤';
const ICONS = { idle: IDLE, asking: '🔔', stopped: '⏸' };
const bareTitle = (t = '') => t.replace(/^⏳ \d+s .*? · /u, '').replace(/^(?:[◐◓◑◒]|💤|🔔|⏸) /u, '');
// sessionId -> { what, until } while a wait_for runs (shown on the chip, counting down).
const pageWaits = new Map();
const busy = new Map(); // sessionId -> { inflight, last }
const hookState = new Map(); // sessionId -> { state: 'working' | 'idle' | 'asking', at }
let stoppedCache = null; // sessionId -> true, for sessions the user stopped in the popup
const loadStopped = async () => (stoppedCache ??= (await chrome.storage.local.get({ stoppedSessions: {} })).stoppedSessions);
let frame = 0;
let spinTimer = null;

function sessionState(sessionId, s) {
  if (stoppedCache?.[sessionId]) return 'stopped';
  if ([...waits.values()].some((w) => w.sessionId === sessionId)) return 'waiting';
  const b = busy.get(sessionId);
  if (b && b.inflight > 0) return 'working';
  const h = hookState.get(sessionId);
  if (h) return h.state;
  if (b && Date.now() - b.last < s.idleAfterSec * 1000) return 'working';
  return 'idle';
}

function touch(sessionId, delta) {
  const b = busy.get(sessionId) || { inflight: 0, last: 0 };
  b.inflight = Math.max(0, b.inflight + delta);
  b.last = Date.now();
  busy.set(sessionId, b);
  // A browser call means Claude is running, so a permission question it was waiting on has been answered.
  const h = hookState.get(sessionId);
  if (h && h.state !== 'working') hookState.set(sessionId, { state: 'working', at: Date.now() });
  paintStatus();
}

// The popup's session list: one row per session with a group in this Chrome.
let lastPublished = '';
async function publishSessions(s) {
  const list = Object.entries(groupsCache).map(([sid, gid]) => ({
    sessionId: sid, gid, name: sessionName(sid), state: sessionState(sid, s), last: busy.get(sid)?.last || namesCache[sid]?.last || 0,
    agent: agentOf(sid),
    hooked: hookState.has(sid), // with the hooks, idle means the agent finished and is waiting for your reply
  }));
  const rank = (x) => ({ waiting: 0, asking: 1, idle: x.hooked ? 2 : 4, working: 3, stopped: 5 })[x.state] ?? 4;
  list.sort((a, b) => rank(a) - rank(b) || b.last - a.last);
  const json = JSON.stringify(list);
  if (json !== lastPublished) { lastPublished = json; await chrome.storage.session.set({ liveSessions: list }); pushRemoteNames(list); }
}

// Give the local remote service (hub port + 2) the sessions' names, so the phone lists them as this popup does.
// It is often not running; a failed fetch is silent.
async function pushRemoteNames(list) {
  const { port } = await getSettings();
  fetch(`http://127.0.0.1:${port + 2}/browser-sessions`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ list: list.map(({ sessionId, agent, name, state, last }) => ({ sessionId, agent, name, state, last })) }),
  }).catch(() => {});
}

async function showSession(sessionId) {
  const gid = await groupFor(sessionId);
  if (gid == null) throw new Error('This session has no tabs open.');
  const [t] = await chrome.tabs.query({ groupId: gid });
  if (!t) throw new Error('This session has no tabs open.');
  await chrome.tabGroups.update(gid, { collapsed: false }).catch(() => {});
  await chrome.tabs.update(t.id, { active: true });
  await chrome.windows.update(t.windowId, { focused: true });
  return true;
}

async function stopSession(sessionId, stop) {
  const st = { ...(await loadStopped()) };
  if (stop) st[sessionId] = true; else delete st[sessionId];
  stoppedCache = st;
  await chrome.storage.local.set({ stoppedSessions: st });
  if (stop) for (const [tabId, w] of [...waits]) if (w.sessionId === sessionId) finishWait(tabId, 'stopped');
  paintStatus();
}

// Repaint every session's chip. Runs one at a time; a request that arrives mid-paint runs once more after it.
let painting = null;
let paintAgain = false;
function paintStatus() {
  if (painting) { paintAgain = true; return painting; }
  painting = (async () => {
    do {
      paintAgain = false;
      await loadGroups();
      await loadStopped();
      const s = await getSettings();
      let working = false;
      for (const [sid, gid] of Object.entries(groupsCache)) {
        if (!(await chrome.tabGroups.get(gid).catch(() => null))) { delete groupsCache[sid]; delete namesCache[sid]; saveGroups(); continue; }
        if ((s.statusIcons && sessionState(sid, s) === 'working') || pageWaits.has(sid)) working = true; // ticks the countdown too
        await titleGroup(sid, gid).catch(() => {});
      }
      await publishSessions(s).catch(() => {});
      if (working && !spinTimer) spinTimer = setInterval(() => { frame++; paintStatus(); }, 700);
      if (!working && spinTimer) { clearInterval(spinTimer); spinTimer = null; }
    } while (paintAgain);
  })().finally(() => { painting = null; });
  return painting;
}

async function groupFor(sessionId) {
  const gid = (await getGroups())[sessionId];
  if (gid == null) return null;
  try { await chrome.tabGroups.get(gid); return gid; } catch { return null; }
}

async function createGroup(sessionId) {
  // Open the session's group as a new tab in the window the user is using (like Claude in Chrome);
  // only when there is no normal window at all is a new one created.
  let win = null;
  try { win = await chrome.windows.getLastFocused({ windowTypes: ['normal'] }); } catch {}
  let tabId;
  let windowId;
  if (win && win.id != null) {
    // Opened in the background: Claude never switches the user's tab or window.
    const tab = await chrome.tabs.create({ windowId: win.id, url: 'about:blank', active: false });
    tabId = tab.id;
    windowId = win.id;
  } else {
    const w = await chrome.windows.create({ url: 'about:blank', focused: false, width: 1280, height: 860 });
    tabId = w.tabs[0].id;
    windowId = w.id;
  }
  const gid = await chrome.tabs.group({ tabIds: [tabId], createProperties: { windowId } });
  await chrome.tabGroups.update(gid, { color: (await getSettings()).groupColor, collapsed: false });
  await loadGroups();
  groupsCache[sessionId] = gid;
  saveGroups();
  await titleGroup(sessionId, gid).catch(() => {});
  await ensureAttached(tabId).catch(() => {});
  return gid;
}

// ---------------------------------------------------------------- "Claude needs you" (wait_for_user)
// The session's tab stays in the background; its group chip blinks, the tab title flashes and the page shows a
// banner with a Done button. The tool call waits until the user presses Done, closes the tab, or time runs out.
const waits = new Map(); // tabId -> { sessionId, gid, prevTitle, message, flash, resolve, timer, pulse }
const flagFor = (sessionId) => `🟠 ${agentOf(sessionId)} needs you`.slice(0, 40);
const isFlag = (t = '') => /^🟠 .* needs you$/u.test(t);

// Groups showing "Claude needs you", with the title to put back, kept in session storage so a restarted service
// worker can undo a chip and banner whose wait it no longer knows about.
async function markAttention(gid, prevTitle) {
  const { attention = {} } = await chrome.storage.session.get('attention');
  if (prevTitle == null) delete attention[gid]; else attention[gid] = prevTitle;
  await chrome.storage.session.set({ attention });
}

async function restoreGroup(sessionId, gid, prevTitle) {
  if (gid == null) return;
  const s = await getSettings();
  await chrome.tabGroups.update(gid, { color: s.groupColor }).catch(() => {});
  const known = (await getGroups())[sessionId] === gid;
  if (known) await titleGroup(sessionId, gid).catch(() => {});
  else await chrome.tabGroups.update(gid, { title: prevTitle && !isFlag(prevTitle) ? prevTitle : s.groupPrefix || agentOf(sessionId) }).catch(() => {});
  await markAttention(gid, null);
}

// Returns true if a wait was finished, false if there was none for this tab.
function finishWait(tabId, how) {
  const w = waits.get(tabId);
  if (!w) return false;
  waits.delete(tabId);
  clearTimeout(w.timer);
  clearInterval(w.pulse);
  clearInterval(w.reping);
  if (how !== 'closed') page(tabId, 'attention', { on: false }).catch(() => {});
  chrome.notifications?.clear(`cb-wait-${tabId}`).catch?.(() => {});
  restoreGroup(w.sessionId, w.gid, w.prevTitle).catch(() => {});
  if (!waits.size) chrome.storage.session.get('status').then(({ status }) => setStatus(status?.state || 'disconnected', status?.detail));
  w.resolve(how);
  return true;
}

// Play the chime. MV3 service workers can't play audio, so we keep one hidden offscreen page and message it.
let offscreenReady = null;
async function ensureOffscreen() {
  if (!chrome.offscreen) return false;
  if (await chrome.offscreen.hasDocument?.()) return true;
  offscreenReady ||= chrome.offscreen.createDocument({
    url: 'offscreen.html', reasons: ['AUDIO_PLAYBACK'], justification: 'Play the "needs you" alert chime.',
  }).catch((e) => { if (!/single offscreen/i.test(String(e?.message))) offscreenReady = null; });
  await offscreenReady;
  return true;
}
async function playChime() {
  const s = await getSettings();
  if (!s.notifySound) return;
  try { if (await ensureOffscreen()) chrome.runtime.sendMessage({ type: 'cb-play', src: 'sounds/needs-you.mp3' }).catch?.(() => {}); } catch {}
}

// Desktop notification for wait_for_user: Done hands back to Claude; the body or "Show the tab" opens the tab.
// Both are the user's own clicks, so switching to the tab here is their choice, not Claude's.
async function showTab(tabId) {
  const t = await chrome.tabs.update(tabId, { active: true }).catch(() => null);
  if (t) await chrome.windows.update(t.windowId, { focused: true }).catch(() => {});
}
// Jump to a session's tab group (its active tab, or the first): used when its permission/turn-end alert is clicked.
async function showSessionTab(sessionId) {
  await loadGroups();
  const gid = groupsCache[sessionId];
  if (gid == null) return;
  const tabs = await chrome.tabs.query({ groupId: gid }).catch(() => []);
  const t = tabs.find((x) => x.active) || tabs[0];
  if (t) await showTab(t.id);
}
function onNotifButton(id, idx) {
  const m = /^cb-wait-(\d+)$/.exec(id);
  if (!m) return;
  if (idx === 0) finishWait(Number(m[1]), 'done'); else showTab(Number(m[1]));
}
chrome.notifications?.onButtonClicked.addListener(onNotifButton);
chrome.notifications?.onClicked.addListener(async (id) => {
  const m = /^cb-wait-(\d+)$/.exec(id);
  if (m) { showTab(Number(m[1])); return; }           // CAPTCHA/login: go to the tab that needs you
  if (id.startsWith('cb-web-')) {
    chrome.notifications.clear(id);
    return openPanel(true).catch(() => {});
  }
  if (id.startsWith('cb-sess-')) {                     // permission/turn-end: go to that session's tab, then clear
    await showSessionTab(id.slice('cb-sess-'.length));
    chrome.notifications.clear(id);
  }
});

// A desktop notification when a session that used this Chrome finishes its turn (your reply is needed) or stops
// to ask for permission, from the Claude Code hooks. Cleared as soon as the session is working again.
async function sessionAlert(sessionId, prev, state, message) {
  if (!chrome.notifications) return;
  const id = `cb-sess-${sessionId}`;
  if (state === 'working') return chrome.notifications.clear(id);
  await loadGroups();
  if (groupsCache[sessionId] == null) return; // a session that never touched this Chrome
  const s = await getSettings();
  const turnEnd = state === 'idle' && prev !== 'idle' && s.notifyTurnEnd;
  const ask = state === 'asking' && s.notifyPermission;
  if (!turnEnd && !ask) return;
  await chrome.notifications.clear(id);
  await chrome.notifications.create(id, {
    type: 'basic', iconUrl: 'icons/icon-128.png',
    title: ask ? `${agentOf(sessionId)} is asking for permission` : `${agentOf(sessionId)} finished: your turn`,
    message: message || (ask ? 'Allow or deny it where you run it.' : 'Reply where you run it.'),
    contextMessage: `AgentBridge · ${sessionName(sessionId)}`,
    requireInteraction: ask, priority: ask ? 2 : 1,
  });
  playChime();
}
self.__bridgeTest = { onNotifButton }; // lets the e2e test press the notification's Done button

// The banner lives in the page, so a reload or a new page drops it: show it again once the page has loaded.
chrome.tabs.onUpdated.addListener((tabId, info) => {
  const w = waits.get(tabId);
  if (w && info.status === 'complete') page(tabId, 'attention', { on: true, message: w.message, flash: w.flash, agent: agentOf(w.sessionId) }).catch(() => {});
});
chrome.tabs.onRemoved.addListener((tabId) => finishWait(tabId, 'closed'));

// After a service-worker restart no wait is running: undo any chip or banner left from before.
async function cleanupStaleAttention() {
  const { attention = {} } = await chrome.storage.session.get('attention');
  const groups = await chrome.tabGroups.query({}).catch(() => []);
  for (const g of groups) {
    if (!isFlag(g.title) && !(g.id in attention)) continue;
    if ([...waits.values()].some((w) => w.gid === g.id)) continue;
    const sessionId = Object.entries(await getGroups()).find(([, id]) => id === g.id)?.[0];
    await restoreGroup(sessionId, g.id, attention[g.id]);
    for (const t of await chrome.tabs.query({ groupId: g.id })) page(t.id, 'attention', { on: false }).catch(() => {});
  }
  for (const gid of Object.keys(attention)) if (!groups.some((g) => String(g.id) === gid)) await markAttention(gid, null);
  const notes = await chrome.notifications?.getAll().catch(() => ({})) || {};
  for (const id of Object.keys(notes)) if (/^cb-wait-/.test(id)) chrome.notifications.clear(id);
}
cleanupStaleAttention().catch(() => {}).then(() => paintStatus()); // after a restart nothing is running: all idle

async function waitForUser(sessionId, tabId, message, seconds) {
  finishWait(tabId, 'replaced');
  const s = await getSettings();
  const flash = s.flashTitle;
  await page(tabId, 'attention', { on: true, message, flash, agent: agentOf(sessionId) }).catch(() => {});
  if (s.attentionBadge) {
    chrome.action.setBadgeText({ text: '!' });
    chrome.action.setBadgeBackgroundColor({ color: '#ef4444' });
  }
  // Post (and re-post) the desktop notification. Re-creating with the same id refreshes it, so it comes back
  // instead of vanishing for good if the user missed the first banner (macOS auto-hides Banners after seconds).
  const postNote = () => chrome.notifications?.create(`cb-wait-${tabId}`, {
    type: 'basic', iconUrl: 'icons/icon-128.png', title: `${agentOf(sessionId)} needs you`, message: message || 'Please take over in this tab.',
    contextMessage: `AgentBridge · ${sessionName(sessionId)}`, buttons: [{ title: `Done, hand back to ${agentOf(sessionId)}` }, { title: 'Show the tab' }],
    requireInteraction: true, priority: 2,
  }).catch(() => {});
  if (s.notifyDesktop && chrome.notifications) postNote();
  playChime();
  const gid = await groupFor(sessionId);
  const prevTitle = gid != null ? (await chrome.tabGroups.get(gid).catch(() => null))?.title : null;
  if (gid != null) await markAttention(gid, prevTitle || '');
  let tick = false;
  const pulse = setInterval(async () => {
    if (gid == null) return;
    tick = !tick;
    const t = await chrome.tabs.get(tabId).catch(() => null);
    // Blink while the user is elsewhere; hold steady red once they are on the tab (or when blinking is off).
    const color = t?.active || !s.blinkChip ? 'red' : tick ? 'red' : 'yellow';
    chrome.tabGroups.update(gid, { color, title: flagFor(sessionId) }).catch(() => {});
  }, 700);
  // Keep reminding: re-post the notification every 45 s while the user is away from the tab, so a missed banner
  // isn't the end of it. Stops as soon as they're on the tab, or the wait ends (finishWait clears it).
  const reping = setInterval(async () => {
    const t = await chrome.tabs.get(tabId).catch(() => null);
    if (t?.active) return;
    if (s.notifyDesktop && chrome.notifications) postNote();
    playChime();
  }, 45000);
  return new Promise((resolve) => {
    const timer = setTimeout(() => finishWait(tabId, 'timeout'), seconds * 1000);
    waits.set(tabId, { sessionId, gid, prevTitle, message, flash, resolve, timer, pulse, reping });
  });
}

// The tab-group colour or label changed in the settings: restyle every session's group now.
async function restyleGroups() {
  await loadGroups();
  const s = await getSettings();
  for (const [sessionId, gid] of Object.entries(groupsCache)) {
    if ([...waits.values()].some((w) => w.sessionId === sessionId)) continue;
    await chrome.tabGroups.update(gid, { color: s.groupColor }).catch(() => {});
    await titleGroup(sessionId, gid).catch(() => {});
  }
}

const tabInfo = (t) => ({ tabId: t.id, title: t.title, url: t.url || t.pendingUrl, active: t.active });

async function ownTab(sessionId, tabId) {
  if (tabId == null) throw new Error('tabId is required. Call tabs_context first to get this session\'s tab ids.');
  let tab;
  try { tab = await chrome.tabs.get(tabId); } catch { throw new Error(`Tab ${tabId} does not exist. Call tabs_context for fresh ids.`); }
  const gid = await groupFor(sessionId);
  if (gid == null || tab.groupId !== gid) throw new Error(`Tab ${tabId} is not in this session's tab group. Call tabs_context for this session's tabs.`);
  return tab;
}

function hostOf(url) { try { return new URL(url).hostname; } catch { return ''; } }

function checkUrl(url, s) {
  if (BLOCKED_SCHEMES.test(url)) throw new Error(`AgentBridge does not open ${url.split(':')[0]}: URLs.`);
  const host = hostOf(url).toLowerCase();
  const hit = (s.blockedSites || []).find((d) => d && (host === d || host.endsWith('.' + d)));
  if (hit) throw new Error(`${host} is on the blocked-sites list in AgentBridge. The user has to remove it in the extension popup.`);
}

function normalizeUrl(url) {
  url = url.trim();
  if (url.includes('://') || /^(about|data|javascript|chrome|file|view-source|blob):/i.test(url)) return url;
  if (/^(localhost|127\.|0\.0\.0\.0|\[::1\])|\.(localhost|test|local)(:|\/|$)/i.test(url)) return 'http://' + url;
  return 'https://' + url;
}

// Resolves false when the page has loaded, or 1.5 s after DOMContentLoaded if images/ads keep it "loading";
// true on timeout.
function waitForLoad(tabId, timeoutMs) {
  const t0 = Date.now();
  return new Promise((resolve) => {
    let finished = false;
    const done = (timedOut) => {
      if (finished) return;
      finished = true;
      chrome.tabs.onUpdated.removeListener(listener);
      clearTimeout(timer);
      clearInterval(poll);
      resolve(timedOut);
    };
    const listener = (id, info) => { if (id === tabId && info.status === 'complete') done(false); };
    const timer = setTimeout(() => done(true), timeoutMs);
    const poll = setInterval(() => {
      const b = buffers.get(tabId);
      if (b?.domReadyAt > t0 && Date.now() - b.domReadyAt > 1500) done(false);
    }, 100);
    chrome.tabs.onUpdated.addListener(listener);
  });
}

// ---------------------------------------------------------------- debugger (CDP), console and network buffers

const attached = new Set();
const buffers = new Map(); // tabId -> { console: [], network: Map, host, mainFrameId }

function buf(tabId) {
  if (!buffers.has(tabId)) {
    buffers.set(tabId, { console: [], network: new Map(), host: '', mainFrameId: null, inflight: new Map(), lastNet: 0, loading: false, domReadyAt: 0 });
  }
  return buffers.get(tabId);
}

const cdp = (tabId, method, params = {}) => chrome.debugger.sendCommand({ tabId }, method, params);

async function ensureAttached(tabId) {
  if (attached.has(tabId)) return;
  try {
    await chrome.debugger.attach({ tabId }, '1.3');
  } catch (e) {
    if (!/already attached/i.test(e.message)) throw e;
  }
  attached.add(tabId);
  await Promise.all([cdp(tabId, 'Runtime.enable'), cdp(tabId, 'Network.enable'), cdp(tabId, 'Page.enable'), cdp(tabId, 'Log.enable')]);
  await cdp(tabId, 'Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
  const tree = await cdp(tabId, 'Page.getFrameTree').catch(() => null);
  if (tree) { const b = buf(tabId); b.mainFrameId = tree.frameTree.frame.id; b.host = hostOf(tree.frameTree.frame.url); }
}

chrome.debugger.onDetach.addListener((src, reason) => {
  attached.delete(src.tabId);
  emulated.delete(src.tabId); // emulation ends with the debugger session
  if (reason === 'canceled_by_user') logActivity({ tool: 'debugger', summary: 'User cancelled debugging on a tab' });
});
chrome.tabs.onRemoved.addListener((tabId) => { attached.delete(tabId); buffers.delete(tabId); });

function pushCapped(arr, item, cap = 1000) { arr.push(item); if (arr.length > cap) arr.splice(0, arr.length - cap); }

function fmtArg(a) {
  if (a.value !== undefined) return typeof a.value === 'string' ? a.value : JSON.stringify(a.value);
  if (a.unserializableValue) return a.unserializableValue;
  if (a.preview?.properties) return `${a.description || a.className || 'Object'} {${a.preview.properties.map((p) => `${p.name}: ${p.value}`).join(', ')}}`;
  return a.description || a.type;
}

const SECRET_PARAM = /(token|key|auth|secret|pass|sig|session|code|jwt|credential|bearer)/i;
function redact(url) {
  try {
    const u = new URL(url);
    if (u.username || u.password) { u.username = 'REDACTED'; u.password = ''; }
    for (const k of [...u.searchParams.keys()]) if (SECRET_PARAM.test(k)) u.searchParams.set(k, 'REDACTED');
    return u.toString();
  } catch { return url; }
}

const LONG_LIVED = new Set(['WebSocket', 'EventSource']);

// Wait until the page has reacted to an action: no requests the action started are still open, the network has
// been quiet for a moment and any navigation it caused has finished loading. Capped, so long-polling or a
// slow page never hangs a call (the auto screenshot shows the state at that point).
const settleOpts = (s) => ({ quiet: s.settleQuietMs, max: s.settleMaxMs, navMax: Math.max(s.pageLoadMaxMs, s.settleMaxMs) });

async function settle(tabId, t0, { min = 40, quiet = 100, max = 1500, navMax = 5000 } = {}) {
  const b = buf(tabId);
  await sleep(min);
  for (;;) {
    const now = Date.now();
    if (b.loading && now - t0 < navMax) { await sleep(40); continue; }
    if (now - t0 >= max) return;
    let open = false;
    for (const ts of b.inflight.values()) if (ts >= t0 - 20) { open = true; break; }
    if (!open && now - Math.max(b.lastNet, t0) >= quiet) return;
    await sleep(25);
  }
}

chrome.debugger.onEvent.addListener((src, method, p) => {
  const tabId = src.tabId;
  if (tabId == null) return;
  const b = buf(tabId);
  const now = Date.now();
  switch (method) {
    case 'Runtime.consoleAPICalled':
      pushCapped(b.console, { level: p.type, text: p.args.map(fmtArg).join(' '), url: p.stackTrace?.callFrames?.[0]?.url || '', ts: now });
      break;
    case 'Runtime.exceptionThrown': {
      const d = p.exceptionDetails;
      pushCapped(b.console, { level: 'exception', text: d.exception?.description || d.text, url: d.url || '', ts: now });
      break;
    }
    case 'Log.entryAdded':
      pushCapped(b.console, { level: p.entry.level === 'verbose' ? 'debug' : p.entry.level, text: p.entry.text, url: p.entry.url || '', ts: now });
      break;
    case 'Network.requestWillBeSent': {
      if (p.type === 'Document' && p.frameId === b.mainFrameId) {
        const host = hostOf(p.request.url);
        if (b.host && host !== b.host) { b.network.clear(); b.console = []; }
        b.host = host;
      }
      b.network.set(p.requestId, { url: redact(p.request.url), method: p.request.method, type: p.type || '', ts: now });
      if (b.network.size > 1000) b.network.delete(b.network.keys().next().value);
      if (!LONG_LIVED.has(p.type)) { b.inflight.set(p.requestId, now); b.lastNet = now; }
      if (b.inflight.size > 500) b.inflight.delete(b.inflight.keys().next().value);
      break;
    }
    case 'Network.loadingFinished':
      if (b.inflight.delete(p.requestId)) b.lastNet = now;
      break;
    case 'Network.responseReceived': {
      const r = b.network.get(p.requestId);
      if (r) { r.status = p.response.status; r.mime = p.response.mimeType; r.type = p.type || r.type; }
      break;
    }
    case 'Network.loadingFailed': {
      const r = b.network.get(p.requestId);
      if (r) r.failed = p.canceled ? 'canceled' : p.errorText;
      if (b.inflight.delete(p.requestId)) b.lastNet = now;
      break;
    }
    case 'Page.frameStartedLoading':
      if (p.frameId === b.mainFrameId) { b.loading = true; b.domReadyAt = 0; b.lastNet = now; }
      break;
    case 'Page.frameStoppedLoading':
      if (p.frameId === b.mainFrameId) { b.loading = false; b.lastNet = now; }
      break;
    case 'Page.screencastFrame':
      cdp(tabId, 'Page.screencastFrameAck', { sessionId: p.sessionId }).catch(() => {});
      frameWaiters.get(tabId)?.();
      break;
    case 'Page.domContentEventFired':
      b.domReadyAt = now;
      break;
    case 'Page.frameNavigated':
      if (!p.frame.parentId) b.mainFrameId = p.frame.id;
      break;
    case 'Page.javascriptDialogOpening': {
      // A JS dialog blocks every CDP command on the page. Close it at once: OK an alert, cancel confirm/prompt.
      const accept = p.type === 'alert' || p.type === 'beforeunload';
      cdp(tabId, 'Page.handleJavaScriptDialog', { accept }).catch(() => {});
      pushCapped(b.console, { level: 'warning', text: `[${p.type} dialog ${accept ? 'accepted' : 'dismissed'} by AgentBridge] ${p.message}`, url: p.url, ts: now });
      break;
    }
  }
});

// ---------------------------------------------------------------- page helper (content.js)

async function page(tabId, fn, args, frameId = 0) {
  const target = { tabId, frameIds: [frameId] };
  const run = () => chrome.scripting.executeScript({
    target,
    func: (f, a, fid) => {
      if (!window.__agentBridge) return { missing: true };
      window.__agentBridge.call('ping', { frameId: fid }); // each frame learns its id, for the parent's probe
      return window.__agentBridge.call(f, a);
    },
    args: [fn, args || {}, frameId],
  });
  try {
    // One round trip when content.js is already in the page; inject it only on the first call per document.
    let [r] = await run();
    if (r?.result?.missing) {
      await chrome.scripting.executeScript({ target, files: ['content.js'] });
      [r] = await run();
    }
    const v = r?.result;
    if (!v) throw new Error('The page returned nothing.');
    if (v.error) throw new Error(v.error);
    return v.value;
  } catch (e) {
    if (/Cannot access|cannot be scripted|about:blank/i.test(e.message)) {
      throw new Error('This page cannot be read by extensions (blank, chrome:// or Web Store page). Navigate to a website first.');
    }
    throw e;
  }
}

// ---------------------------------------------------------------- iframes
// A ref from a child frame carries the frame id: ref_12_f34. content.js only knows plain ref_12.
const REF_RE = /^ref_(\d+)(?:_f(\d+))?$/;
function splitRef(ref) {
  const m = REF_RE.exec(String(ref ?? ''));
  return m ? { frameId: m[2] ? Number(m[2]) : 0, ref: `ref_${m[1]}` } : { frameId: 0, ref };
}
const tagRefs = (text, frameId) => (frameId ? String(text).replace(/\[ref_(\d+)\]/g, `[ref_$1_f${frameId}]`) : text);
const refIn = (fn, tabId, args) => { const { frameId, ref } = splitRef(args.ref); return page(tabId, fn, { ...args, ref }, frameId).then((t) => (typeof t === 'string' ? tagRefs(t, frameId) : t)); };

// The tab's visible child frames, with where each one's content starts in the top viewport. Tiny or hidden
// frames (ads, trackers) are skipped. Cross-origin frames work too: each answers its parent's probe itself.
async function childFrames(tabId) {
  const all = await chrome.webNavigation.getAllFrames({ tabId }).catch(() => null);
  if (!all || all.length < 2) return [];
  const byParent = new Map();
  for (const f of all) {
    if (f.frameId === 0 || f.errorOccurred) continue;
    if (!byParent.has(f.parentFrameId)) byParent.set(f.parentFrameId, []);
    byParent.get(f.parentFrameId).push(f);
  }
  const out = [];
  const visit = async (parentId, ox, oy, depth) => {
    const kids = byParent.get(parentId);
    if (!kids || depth > 4) return;
    await Promise.all(kids.map((k) => page(tabId, 'ping', { frameId: k.frameId }, k.frameId).catch(() => null)));
    const owners = await page(tabId, 'frameOwners', {}, parentId).catch(() => []);
    for (const o of owners) {
      const k = kids.find((x) => x.frameId === o.frameId);
      if (!k || !o.visible || o.w < 20 || o.h < 20) continue;
      const f = { frameId: k.frameId, parentFrameId: parentId, url: k.url, title: o.title, x: ox + o.x, y: oy + o.y, ownerRef: tagRefs(`[${o.ref}]`, parentId).slice(1, -1) };
      out.push(f);
      await visit(k.frameId, f.x, f.y, depth + 1);
    }
  };
  await visit(0, 0, 0, 0);
  return out;
}

// Centre of a ref's element in top-viewport coordinates, scrolling its iframes (and it) into view first.
async function refPointAbs(tabId, ref) {
  const { frameId, ref: local } = splitRef(ref);
  if (!frameId) return page(tabId, 'refPoint', { ref: local });
  let frames = await childFrames(tabId);
  let f = frames.find((x) => x.frameId === frameId);
  if (!f) throw new Error(`The iframe holding ${ref} is gone or hidden. Call read_page again.`);
  const chain = [];
  for (let c = f; c; c = frames.find((x) => x.frameId === c.parentFrameId)) chain.unshift(c);
  for (const c of chain) await page(tabId, 'scrollToRef', { ref: splitRef(c.ownerRef).ref }, c.parentFrameId).catch(() => {});
  const [x, y] = await page(tabId, 'refPoint', { ref: local }, frameId);
  frames = await childFrames(tabId); // positions after scrolling
  f = frames.find((x2) => x2.frameId === frameId) || f;
  return [Math.round(f.x + x), Math.round(f.y + y)];
}
// One header format for a child frame's part of read_page / find output.
const frameHead = (f) => `--- inside iframe ${f.ownerRef}${f.title ? ` "${f.title.replace(/"/g, "'")}"` : ''} (frame f${f.frameId}, ${f.url}) ---`;
const afterHead = (t) => { const i = String(t).indexOf('\n\n'); return i < 0 ? t : t.slice(i + 2); };

// ---------------------------------------------------------------- emulation (per tab, while the debugger is attached)
const DEVICES = {
  iphone: { width: 390, height: 844, dpr: 3, mobile: true, ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' },
  android: { width: 412, height: 915, dpr: 2.625, mobile: true, ua: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36' },
  ipad: { width: 820, height: 1180, dpr: 2, mobile: true, ua: 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' },
};
const NETWORKS = {
  offline: { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 },
  'slow-3g': { offline: false, latency: 400, downloadThroughput: 50000, uploadThroughput: 50000 },
  'fast-3g': { offline: false, latency: 150, downloadThroughput: 200000, uploadThroughput: 90000 },
  none: { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 },
};
const emulated = new Map(); // tabId -> { device, color_scheme, location, network }

// Visible "Claude is working" overlay (glow, moving cursor, action label). Never fails a tool call.
// Calls that don't wait for it are tracked, so a screenshot can let it finish before hiding the overlay.
const showing = new Map();
const tabAgent = new Map(); // tabId -> the agent acting in it last, for the label ("Cursor  Clicks …")
const show = (tabId, args) => {
  const p = getSettings().then((s) => {
    if (!s.showOverlay) return null;
    return page(tabId, 'overlay', { ...args, agent: tabAgent.get(tabId), glideMs: s.cursorGlideMs, fadeSec: s.overlayFadeSec });
  }).catch(() => {});
  showing.set(tabId, p);
  p.finally(() => { if (showing.get(tabId) === p) showing.delete(tabId); });
  return p;
};

// ---------------------------------------------------------------- screenshots

// Hide the overlay for a screenshot with one CDP call; the host element is reachable from the page world.
const overlayVisible = (tabId, on) => cdp(tabId, 'Runtime.evaluate', {
  expression: `(() => { const h = document.querySelector('agent-bridge-overlay'); if (h) h.style.visibility = '${on ? 'visible' : 'hidden'}'; })()`,
}).catch(() => {});

function withTimeout(promise, ms, label) {
  return Promise.race([promise, new Promise((_, rej) => setTimeout(() => rej(new Error(`timeout: ${label}`)), ms))]);
}

function b64ToBlob(b64, mime) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

async function blobToB64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

const frameWaiters = new Map(); // tabId -> resolve, for the first screencast frame
async function withScreencast(tabId, fn) {
  const first = new Promise((r) => { frameWaiters.set(tabId, r); setTimeout(r, 1500); });
  await cdp(tabId, 'Page.startScreencast', { format: 'jpeg', quality: 30, everyNthFrame: 1 });
  try {
    await first;
    return await fn();
  } finally {
    frameWaiters.delete(tabId);
    cdp(tabId, 'Page.stopScreencast').catch(() => {});
  }
}

async function capture(tabId, { scale = 1, region = null, format = 'jpeg' } = {}) {
  await ensureAttached(tabId);
  const m = await cdp(tabId, 'Page.getLayoutMetrics');
  const vv = m.cssVisualViewport || m.visualViewport;
  const vw = Math.round(vv.clientWidth);
  const vh = Math.round(vv.clientHeight);
  const params = { format, captureBeyondViewport: false, fromSurface: true };
  if (format === 'jpeg') params.quality = 80;
  let cssW = vw;
  let cssH = vh;
  if (region) {
    let [x0, y0, x1, y1] = region.map(Math.round);
    x0 = Math.max(0, x0); y0 = Math.max(0, y0); x1 = Math.min(vw, x1); y1 = Math.min(vh, y1);
    if (x1 <= x0 || y1 <= y0) throw new Error(`Zoom region is outside the ${vw}x${vh} viewport.`);
    params.clip = { x: vv.pageX + x0, y: vv.pageY + y0, width: x1 - x0, height: y1 - y0, scale: 1 };
    cssW = x1 - x0;
    cssH = y1 - y0;
  }
  if (showing.has(tabId)) await withTimeout(showing.get(tabId), 1000, 'overlay').catch(() => {});
  await overlayVisible(tabId, false);
  let shot;
  try {
    shot = await withTimeout(cdp(tabId, 'Page.captureScreenshot', params), 2500, 'screenshot');
  } catch (e) {
    if (!/timeout/.test(e.message)) throw e;
    // Claude's tab is usually in the background, and Chrome may not paint a hidden tab. A screencast makes
    // Chrome render it without showing it to the user, so capture while one is running. Never switch tabs.
    shot = await withScreencast(tabId, () => withTimeout(cdp(tabId, 'Page.captureScreenshot', params), 8000, 'screenshot'));
  } finally {
    overlayVisible(tabId, true);
  }
  const mime = format === 'png' ? 'image/png' : 'image/jpeg';
  const bmp = await createImageBitmap(b64ToBlob(shot.data, mime));
  let tw;
  let th;
  if (region) {
    // zoom: at least 2x the region so small text is readable, capped
    const k = Math.min(Math.max(bmp.width / cssW, 2), MAX_SIDE / Math.max(cssW, cssH));
    tw = Math.round(cssW * k); th = Math.round(cssH * k);
  } else {
    const k = Math.min(scale, MAX_SIDE / Math.max(cssW, cssH));
    tw = Math.round(cssW * k); th = Math.round(cssH * k);
  }
  let data = shot.data;
  if (tw !== bmp.width || th !== bmp.height) {
    const canvas = new OffscreenCanvas(tw, th);
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmp, 0, 0, tw, th);
    data = await blobToB64(await canvas.convertToBlob({ type: mime, quality: 0.8 }));
  }
  bmp.close();
  return { data, mime, width: tw, height: th, viewport: { width: vw, height: vh }, region };
}

// ---------------------------------------------------------------- mouse and keyboard

const MOD_BITS = { alt: 1, option: 1, ctrl: 2, control: 2, cmd: 4, meta: 4, command: 4, win: 4, windows: 4, super: 4, shift: 8 };

function parseMods(str) {
  if (!str) return 0;
  return str.split('+').reduce((m, p) => {
    const bit = MOD_BITS[p.trim().toLowerCase()];
    if (bit === undefined) throw new Error(`Unknown modifier "${p}"`);
    return m | bit;
  }, 0);
}

const mouse = (tabId, type, x, y, o = {}) => cdp(tabId, 'Input.dispatchMouseEvent', {
  type, x, y, button: o.button || 'none', buttons: o.buttons || 0, clickCount: o.clickCount || 0,
  modifiers: o.modifiers || 0, ...(o.deltaX !== undefined ? { deltaX: o.deltaX, deltaY: o.deltaY } : {}),
});

// ---------------------------------------------------------------- native popups
// Chrome's own popups (a password data-breach warning, a sign-in prompt, a permission or print dialog) sit above the
// page as browser UI. They swallow the input we send (or stall it), never appear in read_page and may not appear in
// our screenshots, so the agent clicks again and again. Before a click, key or scroll we make sure every frame has
// content.js (which notes each input it receives); afterwards we ask whether any frame got it.
async function armInput(tabId) {
  try {
    const res = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: () => !!window.__agentBridge });
    const missing = res.filter((r) => !r.result).map((r) => r.frameId);
    if (missing.length) await chrome.scripting.executeScript({ target: { tabId, frameIds: missing }, files: ['content.js'] }).catch(() => {});
  } catch {}
}

// 'ok' (a frame got it), 'blocked' (no frame did) or 'unknown' (can't tell: a new page loaded, or a frame we
// couldn't read).
async function inputVerdict(tabId, tIn) {
  const since = tIn - 30;
  try {
    const res = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: (t) => window.__agentBridge ? window.__agentBridge.call('inputSince', { t }) : null,
      args: [since],
    });
    const vals = res.map((r) => r.result?.value ?? null);
    if (vals.some((v) => v?.got)) return 'ok';
    const top = res.find((r) => r.frameId === 0)?.result?.value;
    if (!top || vals.includes(null) || top.born > tIn) return 'unknown'; // the action loaded a new page
    return 'blocked';
  } catch { return 'unknown'; }
}

const POPUP_NOTE = 'Input blocked: no part of the page received this. Something outside the page is on top of it, most likely a native Chrome popup (a password or data-breach warning after a login, a sign-in prompt, a permission or print dialog). It is not in read_page and may not show in screenshots. Press Escape once (computer key "Escape"); if that is blocked too, call wait_for_user and ask the user to close the Chrome popup, then continue. (If the screenshot shows this action did work, ignore this.)';
const HANG_MS = 5000;
const PROBED = new Set(['left_click', 'right_click', 'double_click', 'triple_click', 'left_click_drag', 'key', 'scroll']);

async function click(tabId, x, y, button, count, modifiers) {
  const mask = { left: 1, right: 2, middle: 4 }[button];
  await mouse(tabId, 'mouseMoved', x, y, { modifiers });
  for (let i = 1; i <= count; i++) {
    await mouse(tabId, 'mousePressed', x, y, { button, buttons: mask, clickCount: i, modifiers });
    await mouse(tabId, 'mouseReleased', x, y, { button, buttons: 0, clickCount: i, modifiers });
  }
}

const KEYS = {
  enter: ['Enter', 'Enter', 13, '\r'], return: ['Enter', 'Enter', 13, '\r'], tab: ['Tab', 'Tab', 9],
  backspace: ['Backspace', 'Backspace', 8], delete: ['Delete', 'Delete', 46], del: ['Delete', 'Delete', 46],
  escape: ['Escape', 'Escape', 27], esc: ['Escape', 'Escape', 27], space: [' ', 'Space', 32, ' '],
  arrowup: ['ArrowUp', 'ArrowUp', 38], up: ['ArrowUp', 'ArrowUp', 38], arrowdown: ['ArrowDown', 'ArrowDown', 40],
  down: ['ArrowDown', 'ArrowDown', 40], arrowleft: ['ArrowLeft', 'ArrowLeft', 37], left: ['ArrowLeft', 'ArrowLeft', 37],
  arrowright: ['ArrowRight', 'ArrowRight', 39], right: ['ArrowRight', 'ArrowRight', 39], home: ['Home', 'Home', 36],
  end: ['End', 'End', 35], pageup: ['PageUp', 'PageUp', 33], pagedown: ['PageDown', 'PageDown', 34],
  insert: ['Insert', 'Insert', 45], shift: ['Shift', 'ShiftLeft', 16], ctrl: ['Control', 'ControlLeft', 17],
  control: ['Control', 'ControlLeft', 17], alt: ['Alt', 'AltLeft', 18], option: ['Alt', 'AltLeft', 18],
  cmd: ['Meta', 'MetaLeft', 91], meta: ['Meta', 'MetaLeft', 91], command: ['Meta', 'MetaLeft', 91],
};
for (let i = 1; i <= 12; i++) KEYS['f' + i] = ['F' + i, 'F' + i, 111 + i];
const PUNCT = {
  ';': ['Semicolon', 186], '=': ['Equal', 187], ',': ['Comma', 188], '-': ['Minus', 189], '.': ['Period', 190],
  '/': ['Slash', 191], '`': ['Backquote', 192], '[': ['BracketLeft', 219], '\\': ['Backslash', 220],
  ']': ['BracketRight', 221], "'": ['Quote', 222],
};

function resolveKey(name, shift) {
  const lower = name.toLowerCase();
  if (KEYS[lower] && (name.length > 1 || lower === ' ')) {
    const [key, code, vk, text] = KEYS[lower];
    return { key, code, vk, text };
  }
  if (name.length === 1) {
    if (/[a-z]/i.test(name)) {
      const up = name.toUpperCase();
      const key = shift ? up : name;
      return { key, code: 'Key' + up, vk: up.charCodeAt(0), text: key };
    }
    if (/[0-9]/.test(name)) return { key: name, code: 'Digit' + name, vk: name.charCodeAt(0), text: name };
    const p = PUNCT[name];
    return { key: name, code: p ? p[0] : '', vk: p ? p[1] : 0, text: name };
  }
  throw new Error(`Unknown key "${name}"`);
}

// On macOS, editing shortcuts are handled by the browser's menus, so CDP needs the matching editing command.
const MAC_COMMANDS = {
  'meta+a': 'selectAll', 'meta+c': 'copy', 'meta+x': 'cut', 'meta+v': 'paste', 'meta+z': 'undo', 'meta+shift+z': 'redo',
  'meta+backspace': 'deleteToBeginningOfLine', 'alt+backspace': 'deleteWordBackward', 'alt+delete': 'deleteWordForward',
  'meta+arrowleft': 'moveToBeginningOfLine', 'meta+arrowright': 'moveToEndOfLine', 'meta+arrowup': 'moveToBeginningOfDocument',
  'meta+arrowdown': 'moveToEndOfDocument', 'alt+arrowleft': 'moveWordLeft', 'alt+arrowright': 'moveWordRight',
  'meta+shift+arrowleft': 'moveToBeginningOfLineAndModifySelection', 'meta+shift+arrowright': 'moveToEndOfLineAndModifySelection',
  'alt+shift+arrowleft': 'moveWordLeftAndModifySelection', 'alt+shift+arrowright': 'moveWordRightAndModifySelection',
};

async function pressCombo(tabId, combo) {
  const parts = combo.split('+').filter(Boolean);
  let mods = 0;
  let main = null;
  parts.forEach((p, i) => {
    const bit = MOD_BITS[p.toLowerCase()];
    if (bit !== undefined && i < parts.length - 1) mods |= bit;
    else main = p;
  });
  if (!main) throw new Error(`Bad key "${combo}"`);
  if ((mods & 6) && /^(=|\+|-|_|0|plus|minus)$/i.test(main)) {
    throw new Error('Page zoom shortcuts are not supported. Use the zoom action to magnify a region.');
  }
  const d = resolveKey(main, !!(mods & 8));
  const text = mods & 7 ? undefined : d.text;
  let commands;
  if (platform === 'mac' && mods & 5) {
    const names = [];
    if (mods & 4) names.push('meta');
    if (mods & 1) names.push('alt');
    if (mods & 8) names.push('shift');
    const cmd = MAC_COMMANDS[[...names, d.key.toLowerCase()].join('+')];
    if (cmd) commands = [cmd];
  }
  const base = { key: d.key, code: d.code, windowsVirtualKeyCode: d.vk, nativeVirtualKeyCode: d.vk, modifiers: mods };
  await cdp(tabId, 'Input.dispatchKeyEvent', { ...base, type: text ? 'keyDown' : 'rawKeyDown', text, unmodifiedText: text, commands });
  await cdp(tabId, 'Input.dispatchKeyEvent', { ...base, type: 'keyUp' });
}

// ---------------------------------------------------------------- tools

const TOOLS = {
  async tabs_context({ sessionId, createIfEmpty, name }) {
    if (name) await noteSession(sessionId, { name: String(name).trim().slice(0, 30) });
    let gid = await groupFor(sessionId);
    let tabs = gid != null ? await chrome.tabs.query({ groupId: gid }) : [];
    if (!tabs.length && createIfEmpty) {
      gid = await createGroup(sessionId);
      tabs = await chrome.tabs.query({ groupId: gid });
    }
    if (!tabs.length) return { text: 'No tabs in this session\'s group yet. Call tabs_context with createIfEmpty: true, or tabs_create.', tabs: [] };
    const list = tabs.map(tabInfo);
    return { text: JSON.stringify({ tabGroupId: gid, tabs: list }, null, 2), tabs: list };
  },

  async tabs_create({ sessionId, name }) {
    if (name) await noteSession(sessionId, { name: String(name).trim().slice(0, 30) });
    let gid = await groupFor(sessionId);
    let tab;
    if (gid == null) {
      gid = await createGroup(sessionId);
      [tab] = await chrome.tabs.query({ groupId: gid });
    } else {
      const { windowId } = await chrome.tabGroups.get(gid);
      tab = await chrome.tabs.create({ windowId, url: 'about:blank', active: false });
      await chrome.tabs.group({ groupId: gid, tabIds: [tab.id] });
      await ensureAttached(tab.id).catch(() => {});
    }
    return { text: `Created tab ${tab.id} in this session's group.`, tabId: tab.id };
  },

  async tabs_close({ sessionId, tabId }) {
    await ownTab(sessionId, tabId);
    await chrome.tabs.remove(tabId);
    return { text: `Closed tab ${tabId}.` };
  },

  async navigate({ sessionId, tabId, url }, s) {
    let extra = '';
    if (tabId == null) {
      if (url === 'back' || url === 'forward') throw new Error('tabId is required for back/forward.');
      const ctx = await TOOLS.tabs_context({ sessionId, createIfEmpty: true });
      tabId = ctx.tabs[0].tabId;
      extra = `\n\nSession tabs:\n${ctx.text}`;
    }
    await ownTab(sessionId, tabId);
    await ensureAttached(tabId).catch(() => {});
    let timedOut;
    if (url === 'back' || url === 'forward') {
      const wait = waitForLoad(tabId, 8000);
      await (url === 'back' ? chrome.tabs.goBack(tabId) : chrome.tabs.goForward(tabId));
      timedOut = await wait;
    } else {
      url = normalizeUrl(url);
      checkUrl(url, s);
      const wait = waitForLoad(tabId, 30000);
      await chrome.tabs.update(tabId, { url });
      timedOut = await wait;
    }
    const t = await chrome.tabs.get(tabId);
    checkUrl(t.url || '', s);
    const host = hostOf(t.url || '');
    show(tabId, { label: `Opened ${host || t.url}` });
    if (host) noteSession(sessionId, { host: host.replace(/^www\./, '') });
    return { text: `Tab ${tabId}: ${t.url}\nTitle: ${t.title}${timedOut ? '\n(still loading)' : ''}${extra}`, tabId };
  },

  async computer(a, s) {
    const tab = await ownTab(a.sessionId, a.tabId);
    checkUrl(tab.url || '', s);
    const tabId = tab.id;
    const { action } = a;
    if (action === 'screenshot') return { image: await capture(tabId, { scale: a.scale ?? 1 }) };
    if (action === 'zoom') {
      if (!a.region) throw new Error('zoom needs region [x0, y0, x1, y1]');
      return { image: await capture(tabId, { region: a.region }) };
    }
    if (action === 'wait') {
      const secs = Math.min(10, Math.max(0, a.duration ?? 1));
      await sleep(secs * 1000);
      return { text: `Waited ${secs}s` };
    }
    if (action === 'scroll_to') {
      if (!a.ref) throw new Error('scroll_to needs ref');
      await refPointAbs(tabId, a.ref);
      return { text: `Scrolled ${a.ref} into view` };
    }
    await ensureAttached(tabId);
    const mods = parseMods(a.modifiers);
    let point = a.coordinate;
    if (!point && a.ref) point = await refPointAbs(tabId, a.ref);
    const need = () => { if (!point) throw new Error(`${action} needs coordinate or ref`); return point.map(Math.round); };
    const say = a.action_summary;
    const bg = !tab.active; // nobody is watching a background tab, so don't wait for the pointer to glide
    let text;
    let t0 = Date.now();
    const probe = PROBED.has(action);
    if (probe) await armInput(tabId);
    const tIn = Date.now();
    const act = (async () => { switch (action) {
      case 'left_click': case 'right_click': case 'double_click': case 'triple_click': {
        const [x, y] = need();
        await show(tabId, { x, y, click: true, noWait: bg, label: say || action.replace('_', ' ').replace(/^./, (c) => c.toUpperCase()) });
        const count = { left_click: 1, right_click: 1, double_click: 2, triple_click: 3 }[action];
        t0 = Date.now();
        await click(tabId, x, y, action === 'right_click' ? 'right' : 'left', count, mods);
        text = `${action} at (${x}, ${y})`;
        break;
      }
      case 'hover': {
        const [x, y] = need();
        await show(tabId, { x, y, noWait: bg, label: say || 'Hovering' });
        await mouse(tabId, 'mouseMoved', x, y, { modifiers: mods });
        text = `Hovered at (${x}, ${y})`;
        break;
      }
      case 'type':
        if (typeof a.text !== 'string') throw new Error('type needs text');
        show(tabId, { label: say || `Typing "${a.text.length > 40 ? a.text.slice(0, 40) + '…' : a.text}"` });
        await cdp(tabId, 'Input.insertText', { text: a.text });
        text = `Typed ${a.text.length} characters`;
        break;
      case 'key': {
        if (!a.text) throw new Error('key needs text, e.g. "Enter" or "cmd+a"');
        show(tabId, { label: say || `Pressing ${a.text}` });
        const repeat = Math.min(100, Math.max(1, a.repeat || 1));
        for (let r = 0; r < repeat; r++) for (const combo of a.text.trim().split(/\s+/)) await pressCombo(tabId, combo);
        text = `Pressed ${a.text}${repeat > 1 ? ` x${repeat}` : ''}`;
        break;
      }
      case 'scroll': {
        const [x, y] = need();
        const dir = a.scroll_direction;
        if (!dir) throw new Error('scroll needs scroll_direction');
        await show(tabId, { x, y, noWait: bg, label: say || `Scrolling ${dir}` });
        const delta = Math.min(10, Math.max(1, a.scroll_amount || 3)) * 100;
        t0 = Date.now();
        await mouse(tabId, 'mouseWheel', x, y, {
          modifiers: mods, deltaX: dir === 'left' ? -delta : dir === 'right' ? delta : 0, deltaY: dir === 'up' ? -delta : dir === 'down' ? delta : 0,
        });
        await settle(tabId, t0, { ...settleOpts(s), min: 220 }); // let smooth scrolling finish
        text = `Scrolled ${dir} ${delta / 100} ticks at (${x}, ${y})`;
        break;
      }
      case 'left_click_drag': {
        const [x1, y1] = need();
        if (!a.start_coordinate) throw new Error('left_click_drag needs start_coordinate');
        const [x0, y0] = a.start_coordinate.map(Math.round);
        await show(tabId, { x: x0, y: y0, noWait: bg, label: say || 'Dragging' });
        await mouse(tabId, 'mouseMoved', x0, y0, { modifiers: mods });
        await mouse(tabId, 'mousePressed', x0, y0, { button: 'left', buttons: 1, clickCount: 1, modifiers: mods });
        for (let i = 1; i <= 12; i++) {
          await mouse(tabId, 'mouseMoved', x0 + ((x1 - x0) * i) / 12, y0 + ((y1 - y0) * i) / 12, { button: 'left', buttons: 1, modifiers: mods });
          await sleep(8);
        }
        await mouse(tabId, 'mouseReleased', x1, y1, { button: 'left', buttons: 0, clickCount: 1, modifiers: mods });
        text = `Dragged (${x0}, ${y0}) -> (${x1}, ${y1})`;
        break;
      }
      default:
        throw new Error(`Unknown computer action "${action}"`);
    } })();
    // A native Chrome popup can stall CDP input instead of dropping it: don't hang with it.
    const hung = await Promise.race([act.then(() => false), sleep(HANG_MS).then(() => true)]);
    if (hung) {
      act.catch(() => {});
      return { text: `${action} was sent, but the page did not take it within ${HANG_MS / 1000} s.\n\n${POPUP_NOTE}` };
    }
    const verdict = probe ? await inputVerdict(tabId, tIn) : 'ok';
    if (action !== 'scroll') await settle(tabId, t0, settleOpts(s));
    return { text: verdict === 'blocked' ? `${text}\n\n${POPUP_NOTE}` : text };
  },

  async wait_for_user({ sessionId, tabId, message, timeout_s }) {
    await ownTab(sessionId, tabId);
    const st = await getSettings();
    const secs = Math.min(st.waitMaxMin * 60, Math.max(1, Math.round(timeout_s ?? st.waitDefaultMin * 60)));
    logActivity({ session: sessionName(sessionId), tool: 'wait_for_user', summary: `Waiting for you: ${message || ''}`.trim() });
    const how = await waitForUser(sessionId, tabId, message, secs);
    const text = {
      done: 'The user pressed Done. Continue the task in this tab.',
      closed: 'The user closed the tab. Stop and ask them in chat how to continue.',
      replaced: 'A newer wait_for_user call replaced this one.',
      ended: 'This session ended while waiting.',
      stopped: 'The user stopped this session from the AgentBridge popup. Stop using the browser and ask them in chat.',
      timeout: `No answer after ${secs} s. The user may be away; ask them in chat, or call wait_for_user again.`,
    }[how];
    return { text, tabId: how === 'closed' ? undefined : tabId };
  },

  async read_page({ sessionId, tabId, filter, depth, ref_id, max_chars }, s) {
    const tab = await ownTab(sessionId, tabId);
    checkUrl(tab.url || '', s);
    if (ref_id) { const r = splitRef(ref_id); return { text: tagRefs(await page(tabId, 'readPage', { filter, depth, ref_id: r.ref, max_chars }, r.frameId), r.frameId) }; }
    let text = await page(tabId, 'readPage', { filter, depth, max_chars });
    for (const f of await childFrames(tabId)) {
      const t = await page(tabId, 'readPage', { filter, depth, max_chars: Math.min(max_chars || 20000, 20000) }, f.frameId).catch((e) => `\n\n(could not read this frame: ${e.message})`);
      text += `\n\n${frameHead(f)}\n${tagRefs(afterHead(t), f.frameId)}`;
    }
    return { text };
  },

  async find({ sessionId, tabId, query }, s) {
    const tab = await ownTab(sessionId, tabId);
    checkUrl(tab.url || '', s);
    const parts = [];
    const top = await page(tabId, 'find', { query });
    if (!/^No elements matched/.test(top)) parts.push(top);
    for (const f of await childFrames(tabId)) {
      const t = await page(tabId, 'find', { query }, f.frameId).catch(() => '');
      if (t && !/^No elements matched/.test(t)) parts.push(`${frameHead(f)}\n${tagRefs(t, f.frameId)}`);
    }
    return { text: parts.length ? parts.join('\n') : top };
  },

  async form_input({ sessionId, tabId, ref, value, action_summary }, s) {
    const tab = await ownTab(sessionId, tabId);
    checkUrl(tab.url || '', s);
    const pt = await refPointAbs(tabId, ref).catch(() => null);
    await show(tabId, { ...(pt ? { x: pt[0], y: pt[1], click: true } : {}), noWait: !tab.active, label: action_summary || 'Filling a form field' });
    return { text: await refIn('formInput', tabId, { ref, value }) };
  },

  async get_page_text({ sessionId, tabId }, s) {
    const tab = await ownTab(sessionId, tabId);
    checkUrl(tab.url || '', s);
    let text = await page(tabId, 'pageText');
    for (const f of await childFrames(tabId)) {
      const t = await page(tabId, 'pageText', {}, f.frameId).catch(() => '');
      const body = afterHead(afterHead(t)).trim();
      if (body) text += `\n\n--- inside iframe (${f.url}) ---\n${body.slice(0, 20000)}`;
    }
    return { text };
  },

  async javascript_tool({ sessionId, tabId, text }, s) {
    const tab = await ownTab(sessionId, tabId);
    checkUrl(tab.url || '', s);
    await ensureAttached(tabId);
    const r = await withTimeout(cdp(tabId, 'Runtime.evaluate', {
      expression: text, awaitPromise: true, returnByValue: true, replMode: true, userGesture: true,
    }), 30000, 'javascript (30 s)');
    if (r.exceptionDetails) {
      throw new Error('JavaScript error: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
    }
    const v = r.result;
    let out;
    if (v.type === 'undefined') out = 'undefined';
    else if ('value' in v) out = typeof v.value === 'string' ? v.value : JSON.stringify(v.value, null, 2);
    else out = v.description || v.type;
    if (out && out.length > 50000) out = out.slice(0, 50000) + '\n[truncated at 50,000 chars]';
    return { text: out };
  },

  async read_console_messages({ sessionId, tabId, pattern, onlyErrors, limit = 100, clear }) {
    await ownTab(sessionId, tabId);
    const fresh = !attached.has(tabId);
    await ensureAttached(tabId);
    const b = buf(tabId);
    let list = b.console;
    if (onlyErrors) list = list.filter((m) => /^(error|exception|assert)$/.test(m.level));
    if (pattern) { const re = new RegExp(pattern, 'i'); list = list.filter((m) => re.test(m.text) || re.test(m.level)); }
    list = list.slice(-limit);
    if (clear) b.console = [];
    const note = fresh ? 'AgentBridge just attached to this tab, so earlier messages were not captured. Reload the page to capture load-time messages.\n' : '';
    if (!list.length) return { text: note + 'No matching console messages.' };
    return { text: note + list.map((m) => `[${m.level}] ${m.text}${m.url ? `  (${m.url})` : ''}`).join('\n') };
  },

  async read_network_requests({ sessionId, tabId, urlPattern, limit = 100, clear }) {
    await ownTab(sessionId, tabId);
    const fresh = !attached.has(tabId);
    await ensureAttached(tabId);
    const b = buf(tabId);
    let list = [...b.network.values()];
    if (urlPattern) list = list.filter((r) => r.url.includes(urlPattern));
    list = list.slice(-limit);
    if (clear) b.network.clear();
    const note = fresh ? 'AgentBridge just attached to this tab, so earlier requests were not captured. Reload the page to capture them.\n' : '';
    if (!list.length) return { text: note + 'No matching network requests.' };
    return { text: note + list.map((r) => `${r.method} ${r.failed ? 'FAILED(' + r.failed + ')' : r.status ?? 'pending'} ${r.type} ${r.url}`).join('\n') };
  },

  async resize_window({ sessionId, tabId, width, height }) {
    const tab = await ownTab(sessionId, tabId);
    const w = await chrome.windows.update(tab.windowId, { state: 'normal', width: Math.round(width), height: Math.round(height) });
    return { text: `Window is now ${w.width}x${w.height}` };
  },

  async set_files({ sessionId, tabId, ref, files }, s) {
    const tab = await ownTab(sessionId, tabId);
    checkUrl(tab.url || '', s);
    return { text: await refIn('setFiles', tabId, { ref, files }) };
  },

  async drop_files({ sessionId, tabId, coordinate, files }, s) {
    const tab = await ownTab(sessionId, tabId);
    checkUrl(tab.url || '', s);
    return { text: await page(tabId, 'dropFiles', { x: coordinate[0], y: coordinate[1], files }) };
  },

  // Poll until text / a visible element / a URL appears (or, with gone, disappears), in any frame.
  async wait_for({ sessionId, tabId, text, selector, url, gone, timeout_s }, s) {
    const tab = await ownTab(sessionId, tabId);
    checkUrl(tab.url || '', s);
    if (!text && !selector && !url) throw new Error('wait_for needs text, selector or url.');
    // Short on purpose: a brief check, then a picture, so the agent decides its next move instead of sitting still.
    const secs = Math.min(30, Math.max(0.5, timeout_s ?? 5));
    const norm = (x) => String(x || '').replace(/\s+/g, ' ').trim().toLowerCase();
    const what = [text && `text "${text}"`, selector && `element ${selector}`, url && `URL containing "${url}"`].filter(Boolean).join(' and ');
    const t0 = Date.now();
    let misses = 0;
    let found = null;
    // A picture comes back either way: of the area where it appeared, or of the whole page when it did not.
    const focus = async () => {
      if (!found) return capture(tabId, { scale: 0.5 }).catch(() => null);
      const [x0, y0, x1, y1] = found.rect;
      const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
      const w = Math.max(x1 - x0 + 160, 640), h = Math.max(y1 - y0 + 120, 360);
      const left = Math.max(0, Math.min(found.vw - w, cx - w / 2)), top = Math.max(0, Math.min(found.vh - h, cy - h / 2));
      return capture(tabId, { region: [left, top, Math.min(found.vw, left + w), Math.min(found.vh, top + h)] })
        .catch(() => capture(tabId, { scale: 0.5 }).catch(() => null));
    };
    const short = (x, n = 28) => (x.length > n ? `${x.slice(0, n - 1)}…` : x);
    const label = text ? `"${short(text)}"` : selector ? short(selector) : `URL "${short(url)}"`;
    pageWaits.set(sessionId, { what: gone ? `${label} to go` : label, until: t0 + secs * 1000 });
    logActivity({ session: sessionName(sessionId), tool: 'wait_for', summary: `Waiting for ${what} to ${gone ? 'go away' : 'appear'} (up to ${secs} s)` });
    paintStatus();
    try {
    for (;;) {
      let hit = true;
      if (url) { const t = await chrome.tabs.get(tabId); hit = (t.url || t.pendingUrl || '').includes(url); }
      if (hit && (text || selector)) {
        const res = await chrome.scripting.executeScript({
          target: { tabId, allFrames: true },
          func: (q, sel) => {
            const n = (x) => String(x || '').replace(/\s+/g, ' ').trim().toLowerCase();
            let okSel = true;
            let el = null;
            if (sel) {
              try { el = document.querySelector(sel); okSel = !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden'; } catch (err) { return { bad: err.message }; }
            }
            const ok = (!q || n(document.body?.innerText).includes(q)) && okSel;
            if (!ok) return { ok };
            // Where it is, so the picture can focus on it: the element, or the element holding the text.
            let box = el;
            if (!el && q) {
              const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
              for (let t = w.nextNode(); t; t = w.nextNode()) {
                if (!n(t.textContent).includes(q) || !t.parentElement?.getClientRects().length) continue;
                el = t.parentElement;
                box = document.createRange(); // the text itself, not the whole block holding it
                box.selectNodeContents(t);
                break;
              }
            }
            if (!el) return { ok };
            let r = box.getBoundingClientRect();
            if (r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) { el.scrollIntoView({ block: 'center', inline: 'nearest' }); r = box.getBoundingClientRect(); }
            return { ok, rect: [r.left, r.top, r.right, r.bottom], vw: innerWidth, vh: innerHeight };
          },
          args: [text ? norm(text) : '', selector || ''],
        }).catch(() => []);
        const bad = res.find((r) => r.result?.bad);
        if (bad) throw new Error(`Bad selector ${selector}: ${bad.result.bad}`);
        hit = res.some((r) => r.result?.ok);
        found = res.find((r) => r.result?.ok && r.result.rect && r.frameId === 0)?.result || null;
      }
      // "gone" needs two misses in a row, so a page that is mid-navigation does not count as gone
      misses = hit ? 0 : misses + 1;
      const secsNow = ((Date.now() - t0) / 1000).toFixed(1);
      if (!gone && hit) return { text: `Found ${what} after ${secsNow} s.${found ? ' The picture shows the area around it.' : ' The picture shows the page.'}`, image: await focus() };
      if (gone && misses >= 2) { found = null; return { text: `${what} is gone (after ${secsNow} s). The picture shows the page now.`, image: await focus() }; }
      if (Date.now() - t0 > secs * 1000) {
        found = null;
        return { text: `Not ${gone ? 'gone' : 'there'} after ${secs} s: ${what}. The picture shows the page as it is now: decide the next step from it (act, scroll, or check again later) rather than waiting longer.`, image: await focus() };
      }
      await sleep(250);
    }
    } finally {
      pageWaits.delete(sessionId);
      paintStatus();
    }
  },

  // Files this Chrome downloaded while the session was running (and in the last `minutes`), with their paths.
  async downloads({ sessionId, wait_s = 0, minutes = 30, limit = 10 }) {
    await loadGroups();
    const since = Math.max(namesCache[sessionId]?.since || 0, Date.now() - Math.min(1440, Math.max(1, minutes)) * 60000);
    const deadline = Date.now() + Math.min(300, Math.max(0, wait_s)) * 1000;
    let items;
    for (;;) {
      items = await chrome.downloads.search({ startedAfter: new Date(since).toISOString(), orderBy: ['-startTime'], limit: Math.min(50, Math.max(1, limit)) });
      if (!items.some((d) => d.state === 'in_progress') || Date.now() > deadline) break;
      await sleep(500);
    }
    if (!items.length) return { text: `No downloads since ${new Date(since).toLocaleTimeString()}. Click the download link first, then call downloads with wait_s to wait for it.` };
    const mb = (b) => (b >= 0 ? (b > 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.ceil(b / 1e3)} KB`) : '?');
    const lines = items.map((d) => {
      const state = d.state === 'complete' ? 'complete' : d.state === 'interrupted' ? `failed (${d.error || 'interrupted'})`
        : d.danger && d.danger !== 'safe' && d.danger !== 'accepted' ? 'held by Chrome as possibly dangerous: the user must keep or discard it in the download bar'
        : `downloading ${mb(d.bytesReceived)} of ${mb(d.totalBytes)}`;
      return `- ${d.filename || '(no file yet)'}\n  ${state} · ${mb(d.fileSize || d.totalBytes)} · ${d.mime || 'unknown type'} · from ${redact(d.finalUrl || d.url)}`;
    });
    return { text: `${items.length} download${items.length === 1 ? '' : 's'} (newest first). Read a file with its path.\n${lines.join('\n')}` };
  },

  async save_pdf({ sessionId, tabId, landscape = false, background = true }, s) {
    const tab = await ownTab(sessionId, tabId);
    checkUrl(tab.url || '', s);
    await ensureAttached(tabId);
    const r = await withTimeout(cdp(tabId, 'Page.printToPDF', { landscape: !!landscape, printBackground: background !== false, preferCSSPageSize: true }), 60000, 'save_pdf (60 s)');
    return { pdf: r.data, title: tab.title, url: tab.url };
  },

  async extract({ sessionId, tabId, ref, selector, format = 'json', max_rows = 500 }, s) {
    const tab = await ownTab(sessionId, tabId);
    checkUrl(tab.url || '', s);
    if (ref) return { text: await refIn('extract', tabId, { ref, format, max_rows }) };
    return { text: await page(tabId, 'extract', { selector, format, max_rows }) };
  },

  async emulate({ sessionId, tabId, device, width, height, color_scheme, location, network, reset }, s) {
    const tab = await ownTab(sessionId, tabId);
    checkUrl(tab.url || '', s);
    await ensureAttached(tabId);
    const st = reset ? {} : { ...(emulated.get(tabId) || {}) };
    const notes = [];
    if (reset || device === 'desktop' || device === 'none') {
      await cdp(tabId, 'Emulation.clearDeviceMetricsOverride').catch(() => {});
      await cdp(tabId, 'Emulation.setTouchEmulationEnabled', { enabled: false }).catch(() => {});
      await cdp(tabId, 'Network.setUserAgentOverride', { userAgent: navigator.userAgent }).catch(() => {});
      delete st.device;
    } else if (device || (width && height)) {
      const d = DEVICES[device] || (width && height ? { width: Math.round(width), height: Math.round(height), dpr: 1, mobile: false } : null);
      if (!d) throw new Error(`Unknown device "${device}". Use iphone, android, ipad or desktop, or give width and height.`);
      await cdp(tabId, 'Emulation.setDeviceMetricsOverride', { width: d.width, height: d.height, deviceScaleFactor: d.dpr, mobile: d.mobile });
      await cdp(tabId, 'Emulation.setTouchEmulationEnabled', { enabled: d.mobile });
      await cdp(tabId, 'Network.setUserAgentOverride', { userAgent: d.ua || navigator.userAgent });
      st.device = device ? `${device} (${d.width}x${d.height})` : `${d.width}x${d.height}`;
      notes.push('Reload the page (navigate to it again) so the site sees the new user agent.');
    }
    if (reset || color_scheme) {
      const cs = reset ? 'none' : color_scheme;
      await cdp(tabId, 'Emulation.setEmulatedMedia', { features: cs === 'none' ? [] : [{ name: 'prefers-color-scheme', value: cs }] });
      if (cs === 'none') delete st.color_scheme; else st.color_scheme = cs;
    }
    if (reset || location) {
      if (reset || location === 'none') { await cdp(tabId, 'Emulation.clearGeolocationOverride').catch(() => {}); delete st.location; }
      else {
        if (typeof location.latitude !== 'number' || typeof location.longitude !== 'number') throw new Error('location needs { latitude, longitude } or "none".');
        await cdp(tabId, 'Emulation.setGeolocationOverride', { latitude: location.latitude, longitude: location.longitude, accuracy: 50 });
        st.location = `${location.latitude}, ${location.longitude}`;
        notes.push('The site still asks for location permission as usual; if it prompts, ask the user to allow it.');
      }
    }
    if (reset || network) {
      const n = NETWORKS[reset ? 'none' : network];
      if (!n) throw new Error(`Unknown network "${network}". Use offline, slow-3g, fast-3g or none.`);
      await cdp(tabId, 'Network.emulateNetworkConditions', n);
      if (reset || network === 'none') delete st.network; else st.network = network;
    }
    emulated.set(tabId, st);
    const now = Object.entries(st).map(([k, v]) => `${k.replace('_', ' ')}: ${v}`).join(', ') || 'nothing (normal desktop)';
    return { text: `Tab ${tabId} now emulates ${now}. It lasts until reset, or until the debugging bar is cancelled.${notes.length ? '\n' + notes.join('\n') : ''}` };
  },

  async capture({ sessionId, tabId, scale = 0.5, format = 'png' }) {
    await ownTab(sessionId, tabId);
    return { image: await capture(tabId, { scale, format }) };
  },

  // A web chat waits for the user's answer: open the panel and show a notification. Without a message: all answered.
  async notice({ sessionId, title, message }) {
    const id = `cb-web-${sessionId || 'signin'}`;
    await chrome.notifications?.clear(id);
    if (!message) return { text: 'ok' };
    openPanel().catch(() => {});
    if (chrome.notifications && (await getSettings()).notifyPermission) {
      await chrome.notifications.create(id, { type: 'basic', iconUrl: 'icons/icon-128.png', title: String(title || 'AgentBridge').slice(0, 100), message: String(message).slice(0, 300), requireInteraction: true, priority: 2 });
      playChime();
    }
    return { text: 'ok' };
  },

  // Session ended: close the blank tabs Claude opened; keep pages the user may still be reading.
  async end_session({ sessionId }) {
    for (const [tabId, w] of [...waits]) if (w.sessionId === sessionId) finishWait(tabId, 'ended');
    const gid = await groupFor(sessionId);
    if (gid == null) return { text: 'no group' };
    const tabs = await chrome.tabs.query({ groupId: gid });
    const keep = !(await getSettings()).closeBlankTabs;
    const blank = keep ? [] : tabs.filter((t) => /^(about:blank|chrome:\/\/newtab)/.test(t.url || t.pendingUrl || 'about:blank'));
    if (blank.length) await chrome.tabs.remove(blank.map((t) => t.id));
    // The group stays this session's: Claude Code restarts a crashed server under the same session id, and it
    // should come back to its own group rather than open a new one.
    busy.delete(sessionId);
    hookState.delete(sessionId);
    paintStatus();
    return { text: `closed ${blank.length} blank tab(s)` };
  },
};

// The approval panel (panel.html). Chrome lets only the user open its sidebar, so unless that is open already in the window
// they use, the same page opens as a small window at that window's right edge.
let opening = null;
const openPanel = (force) => (opening ||= showPanel(force).finally(() => { opening = null; }));
async function showPanel(force = false) {
  if (!force && !(await getSettings()).panelAuto) return;
  const url = chrome.runtime.getURL('panel.html');
  const open = (await chrome.runtime.getContexts({})).filter((c) => c.documentUrl?.startsWith(url));
  const win = await chrome.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => null);
  if (open.some((c) => c.contextType === 'SIDE_PANEL' && (!win || c.windowId === win.id))) return;
  const own = open.find((c) => c.contextType === 'TAB');
  if (own) { await chrome.windows.update(own.windowId, { focused: true }); return; }
  const size = { url: `${url}?auto=1`, type: 'popup', width: 430, height: Math.max(480, Math.min(win?.height || 760, 900)), focused: true };
  const at = win && win.state !== 'minimized' ? { left: Math.round(win.left + win.width - size.width), top: Math.round(win.top) } : {};
  await chrome.windows.create({ ...size, ...at }).catch(() => chrome.windows.create(size)); // the edge may be off the screen
}

const QUIET = new Set(['notice', 'capture', 'end_session', 'wait_for_user', 'wait_for', 'downloads']); // wait_for_user logs itself when it starts

async function handleCall({ sessionId, label, agent, tool, args = {} }) {
  if (tool === 'notice') return TOOLS.notice({ ...args, sessionId }); // a message for the user, not something in a tab
  const s = await getSettings();
  // Servers before v0.10 send no agent at all; only Claude Code ran those.
  const who = agent === undefined ? 'Claude' : String(agent || '').slice(0, 16);
  if (label || who) await noteSession(sessionId, { label, agent: who });
  if (s.paused) throw new Error('AgentBridge is paused by the user (extension popup). Ask the user to resume it.');
  if (tool !== 'end_session' && (await loadStopped())[sessionId]) {
    throw new Error('The user stopped this session from the AgentBridge popup. Stop using the browser and ask the user in chat before doing anything else.');
  }
  if (tool !== 'end_session') {
    await loadGroups();
    const n = (namesCache[sessionId] ||= {});
    if (!n.since) { n.since = Date.now(); saveGroups(); } // downloads only lists files from after this
  }
  const fn = TOOLS[tool];
  if (!fn) throw new Error(`Unknown tool "${tool}"`);
  if (args.tabId != null) tabAgent.set(args.tabId, agentOf(sessionId));
  const live = tool !== 'end_session';
  if (live) touch(sessionId, +1);
  let result;
  try { result = await fn({ ...args, sessionId }, s); } finally { if (live) touch(sessionId, -1); }
  if (!QUIET.has(tool)) {
    const tabId = args.tabId ?? result?.tabId;
    const entry = { session: sessionName(sessionId), tool, action: args.action || '', summary: args.action_summary || '' };
    (tabId != null ? chrome.tabs.get(tabId).then((t) => hostOf(t.url || ''), () => '') : Promise.resolve(''))
      .then((host) => logActivity({ ...entry, host }));
  }
  return result;
}
