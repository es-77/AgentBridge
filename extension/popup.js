import { DEFAULTS as SETTINGS, EDIT_MODES, SERVICE, keepEditMode } from './settings.js';
import { createSettingsUI } from './settings-ui.js';
import { autosaveStatus } from './autosave.js';

const $ = (id) => document.getElementById(id);
const DEFAULTS = { ...SETTINGS, popupView: 'main' };

const I = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const ICONS = {
  globe: I('<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>'),
  cursor: I('<path d="M5 3l14 8-6 2-2 6z"/>'),
  keys: I('<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M7 10h.01M11 10h.01M15 10h.01M8 14h8"/>'),
  eye: I('<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>'),
  code: I('<path d="M8 8l-4 4 4 4M16 8l4 4-4 4"/>'),
  camera: I('<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>'),
  tabs: I('<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 9h18"/>'),
  form: I('<path d="M4 7h16M4 12h10M4 17h7"/>'),
  upload: I('<path d="M12 16V4M7 9l5-5 5 5M5 20h14"/>'),
  scroll: I('<path d="M12 4v16M7 15l5 5 5-5"/>'),
  stop: I('<circle cx="12" cy="12" r="9"/><path d="M9 9l6 6M15 9l-6 6"/>'),
  hand: I('<path d="M18 11V6a2 2 0 0 0-4 0v5M14 10V4a2 2 0 0 0-4 0v6M10 10.5V6a2 2 0 0 0-4 0v8a8 8 0 0 0 16 0v-3a2 2 0 0 0-4 0"/>'),
};

function iconFor(a) {
  if (a.tool === 'navigate') return ICONS.globe;
  if (a.tool === 'computer') {
    if (a.action === 'screenshot' || a.action === 'zoom') return ICONS.camera;
    if (a.action === 'type' || a.action === 'key') return ICONS.keys;
    if (a.action === 'scroll' || a.action === 'scroll_to') return ICONS.scroll;
    return ICONS.cursor;
  }
  if (/^(read_page|find|get_page_text|read_console_messages|read_network_requests)$/.test(a.tool)) return ICONS.eye;
  if (a.tool === 'javascript_tool') return ICONS.code;
  if (a.tool.startsWith('tabs_') || a.tool === 'resize_window') return ICONS.tabs;
  if (a.tool === 'form_input') return ICONS.form;
  if (/upload|set_files|drop_files/.test(a.tool)) return ICONS.upload;
  if (a.tool === 'debugger') return ICONS.stop;
  if (a.tool === 'wait_for_user') return ICONS.hand;
  return ICONS.cursor;
}

const PRETTY = {
  navigate: 'Opened a page', read_page: 'Read the page', find: 'Looked for an element', get_page_text: 'Read the text',
  javascript_tool: 'Ran JavaScript', read_console_messages: 'Checked the console', read_network_requests: 'Checked network requests',
  tabs_context: 'Listed its tabs', tabs_create: 'Opened a tab', tabs_close: 'Closed a tab', form_input: 'Filled a field',
  resize_window: 'Resized the window', set_files: 'Attached a file', drop_files: 'Dropped a file',
};
function describe(a) {
  if (a.summary) return a.summary;
  if (a.tool === 'computer') return { screenshot: 'Took a screenshot', zoom: 'Zoomed in', type: 'Typed text', key: 'Pressed a key', scroll: 'Scrolled', wait: 'Waited' }[a.action] || a.action.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
  return PRETTY[a.tool] || a.tool.replace(/_/g, ' ');
}

function ago(t) {
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.round(s / 60)}m`;
  return `${Math.round(s / 3600)}h`;
}

async function render() {
  const s = await chrome.storage.local.get(DEFAULTS);
  const { status = { state: 'disconnected' }, activity = [], sessions = [], using = [], liveSessions: sessionsLive = [] } = await chrome.storage.session.get(['status', 'activity', 'sessions', 'using', 'liveSessions']);
  const connected = status.state === 'connected';
  const count = connected ? using.length : 0;
  const total = connected ? sessions.length : 0;

  $('ver').textContent = 'v' + chrome.runtime.getManifest().version;
  const pillState = s.paused ? 'paused' : connected ? 'connected' : 'waiting';
  $('pill').className = 'pill ' + pillState;
  $('pillText').textContent = { paused: 'Paused', connected: 'Connected', waiting: 'Waiting' }[pillState];

  $('hero').classList.toggle('paused', s.paused);
  $('num').textContent = count;
  $('bname').textContent = s.browserName || 'This Chrome';
  $('unit').textContent = `agent session${count === 1 ? '' : 's'} using this Chrome`;
  $('meta').textContent = connected
    ? `${total} connected in all · port ${s.port}`
    : `Start your coding agent and it connects by itself · port ${s.port}`;
  $('usecmd').textContent = `use ${s.browserName || 'this Chrome'}`;

  $('switch').classList.toggle('on', !s.paused);
  $('swTxt').textContent = s.paused ? 'Agents are paused' : 'Agents can act';
  $('swSub').textContent = s.paused ? 'Every action is refused' : 'Turn off to stop every action';

  ui.render(s);
  $('foot').textContent = s.blockedSites.length ? `${s.blockedSites.length} blocked site${s.blockedSites.length === 1 ? '' : 's'}` : '';

  renderSessions(sessionsLive);

  const log = $('log');
  if (!activity.length) {
    log.innerHTML = `<div class="empty">${ICONS.cursor.replace('<svg ', '<svg width="30" height="30" ')}Nothing yet. Your agent's actions show up here.</div>`;
  } else {
    log.replaceChildren(...activity.slice(0, 60).map((a) => {
      const li = document.createElement('li');
      li.innerHTML = `<div class="ic">${iconFor(a)}</div><div class="body"><div class="what"></div><div class="where"></div></div><time>${ago(a.at)}</time>`;
      li.querySelector('.what').textContent = describe(a);
      li.querySelector('.where').textContent = [a.host, a.session].filter(Boolean).join(' · ');
      return li;
    }));
  }
}

// One row per Claude session with a tab group in this Chrome: what it is doing now, and Show / Stop.
const STATES = {
  working: ['◐', 'Working'], idle: ['💤', 'Idle'], waiting: ['🟠', 'Needs you in its tab'],
  asking: ['🔔', 'Asking for permission'], stopped: ['⏸', 'Stopped by you'],
};
function renderSessions(list) {
  $('sesswrap').hidden = !list.length;
  $('sess').replaceChildren(...list.map((x) => {
    const [icon, label] = x.state === 'idle' && x.hooked ? ['💬', 'Your turn'] : STATES[x.state] || STATES.idle;
    const li = document.createElement('li');
    li.dataset.session = x.sessionId;
    li.innerHTML = `<div class="st ${x.state}"></div><div class="body"><div class="what"></div><div class="where"></div></div><div class="acts"><button class="show">Show</button><button class="stop"></button></div>`;
    li.querySelector('.st').textContent = icon;
    const what = li.querySelector('.what');
    const key = ['claude', 'cursor', 'codex', 'gemini', 'qoder'].find((k) => String(x.agent).toLowerCase().includes(k));
    if (key) what.append(Object.assign(document.createElement('img'), { src: `icons/agents/${key}.svg`, className: 'agent', alt: '' }));
    what.append(`${x.agent || 'Agent'} · ${x.name}`);
    li.querySelector('.where').textContent = label + (x.last ? ` · ${ago(x.last)} ago` : '');
    const stop = li.querySelector('.stop');
    stop.textContent = x.state === 'stopped' ? 'Resume' : 'Stop';
    stop.title = x.state === 'stopped' ? 'Let this session use the browser again' : 'Refuse every browser action from this session';
    stop.onclick = () => chrome.runtime.sendMessage({ type: 'stop-session', sessionId: x.sessionId, stop: x.state !== 'stopped' });
    li.querySelector('.show').title = 'Switch to this session\'s tabs';
    li.querySelector('.show').onclick = () => chrome.runtime.sendMessage({ type: 'show-session', sessionId: x.sessionId });
    return li;
  }));
}

$('switch').onclick = async () => {
  const { paused } = await chrome.storage.local.get(DEFAULTS);
  await chrome.storage.local.set({ paused: !paused });
};
$('switch').onkeydown = (e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); $('switch').click(); } };
$('reconnect').onclick = () => {
  const b = $('reconnect');
  b.classList.remove('spin'); b.offsetWidth; b.classList.add('spin');
  chrome.runtime.sendMessage({ type: 'reconnect' });
};
// ---------------------------------------------------------------- settings, inside the popup
const ui = createSettingsUI({ container: $('sbody'), onStatus: autosaveStatus($('autosave')) });

let lastTab = 'main'; // where Back from the settings goes
function showView(view, persist = true) {
  if (view !== 'settings') lastTab = view;
  document.body.classList.toggle('settings', view === 'settings');
  document.body.classList.toggle('web', view === 'web');
  $('tabMain').setAttribute('aria-selected', String(view === 'main'));
  $('tabWeb').setAttribute('aria-selected', String(view === 'web'));
  $('gear').classList.toggle('on', view === 'settings');
  $('gear').title = view === 'settings' ? 'Back' : 'Settings';
  if (persist) chrome.storage.local.set({ popupView: view });
}

$('gear').onclick = () => showView(document.body.classList.contains('settings') ? lastTab : 'settings');
$('tabMain').onclick = () => showView('main');
$('tabWeb').onclick = () => showView('web');
$('back').onclick = () => { ui.flush(); showView(lastTab); };
$('full').onclick = () => { ui.flush(); chrome.tabs.create({ url: chrome.runtime.getURL('options.html') }); };
$('rename').onclick = () => { showView('settings'); $('sbody').scrollTop = 0; setTimeout(() => ui.focus('browserName'), 0); };
addEventListener('pagehide', () => ui.flush()); // typed text still waiting is saved when the popup closes
addEventListener('blur', () => ui.flush());

chrome.storage.local.get(DEFAULTS).then((s) => showView(s.popupView, false));
chrome.storage.onChanged.addListener(render);
setInterval(render, 15000); // keep the "12s ago" times fresh
render();

// ---------------------------------------------------------------- remote access (phone), from the local remote service
// The service runs only on this computer (the hub starts it when the switch below is turned on); it accepts this popup
// by the extension's own origin. Nothing here is reachable from the phone side.
const GUIDE = 'https://github.com/es-77/AgentBridge/blob/HEAD/docs/REMOTE.md';
let remote = null;
let showQr = null; // null: shown until the first phone is approved
let armedRotate = 0;
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };

async function remoteCall(method, route, body, signal) {
  const { port } = await chrome.storage.local.get(DEFAULTS); // the remote service's admin port is the hub port + 2 (8767)
  const r = await fetch(`http://127.0.0.1:${port + 2}${route}`, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined, signal });
  if (!r.ok) throw new Error(`remote ${r.status}`);
  return r.json();
}
async function refreshRemote() {
  // POST carries the extension's Origin (GET does not); it also brings the sessions' names, as this popup shows them.
  const { liveSessions = [] } = await chrome.storage.session.get('liveSessions');
  const browserSessions = liveSessions.map(({ sessionId, agent, name, state, last }) => ({ sessionId, agent, name, state, last }));
  // The time limit: an answer that never comes must not stop the refresh.
  try { remote = await remoteCall('POST', '/status', { browserSessions }, AbortSignal.timeout(5000)); } catch { remote = null; }
  polled = true;
  renderRemote();
  renderWeb();
  renderServer();
}
async function remoteAct(route, body) {
  try { remote = await remoteCall('POST', route, body); } catch { await refreshRemote(); return; }
  renderRemote();
  renderWeb();
}

function renderRemote() {
  const sw = $('rswitch');
  const body = $('rbody');
  const on = !!remote?.enabled;
  sw.classList.toggle('on', on);
    sw.setAttribute('aria-checked', String(on));
  if (!remote) {
    if (starting) return;
    $('rsub').textContent = 'Off';
    const note = el('div', { className: 'note', textContent: 'Switch on to follow your sessions and send them messages from your phone. ' });
    note.append(el('a', { href: GUIDE, target: '_blank', textContent: 'How it works' }));
    return body.replaceChildren(note);
  }
  const live = remote.sessions.filter((s) => s.status !== 'ended').length;
  const waiting = remote.sessions.filter((s) => s.status === 'waiting').length;
  const t = remote.tunnel;
  $('rsub').textContent = !on ? 'Off · no phone can connect'
    : t.status === 'starting' ? (t.error ? `${t.error}` : 'Opening the secure link…')
    : t.status === 'error' ? `Link failed: ${t.error || 'cloudflared stopped'}`
    : t.status === 'disabled' ? 'Tunnel is turned off (BRIDGE_REMOTE_TUNNEL)'
    : waiting ? `${waiting} session${waiting === 1 ? '' : 's'} waiting for your phone · ${remote.devices.length} phone${remote.devices.length === 1 ? '' : 's'}`
    : `${live} session${live === 1 ? '' : 's'} · ${remote.devices.length} phone${remote.devices.length === 1 ? '' : 's'} approved`;
  if (!on) return body.replaceChildren();

  const rows = [];
  for (const p of remote.pending) {
    const allow = el('button', { className: 'btn go', textContent: 'Allow', onclick: () => remoteAct('/approve', { id: p.id }) });
    const deny = el('button', { className: 'btn quiet', textContent: 'Deny', onclick: () => remoteAct('/deny', { id: p.id }) });
    rows.push(el('div', { className: 'req', title: 'Allow only if your phone shows the same code' },
      el('span', { className: 'code', textContent: p.code }), el('span', { className: 'who', textContent: `${p.name} wants access. Same code on your phone?` }), allow, deny));
  }
  if (remote.link) {
    const host = new URL(remote.link).host;
    const copy = el('button', { className: 'btn go main', textContent: 'Copy link' });
    copy.onclick = async () => { await navigator.clipboard.writeText(remote.link); copy.textContent = 'Copied'; setTimeout(() => { copy.textContent = 'Copy link'; }, 1500); };
    const qrOpen = showQr ?? remote.devices.length === 0;
    const qr = el('button', { className: 'btn', textContent: qrOpen ? 'Hide QR' : 'QR', onclick: () => { showQr = !qrOpen; renderRemote(); } });
    rows.push(el('div', { className: 'linkrow' }, el('code', { textContent: host, title: 'The link also carries a secret, so share it only with your own phone' })), el('div', { className: 'linkrow' }, copy, qr));
    if (qrOpen) rows.push(el('div', { className: 'qr' }, el('img', { alt: 'QR code of the remote link', src: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(remote.qr) })));
  }
  for (const d of remote.devices) {
    const seen = d.online ? 'connected' : d.lastSeen ? `${ago(d.lastSeen)} ago` : '';
    rows.push(el('div', { className: 'dev' }, el('span', { textContent: d.name + (d.notifications ? ' 🔔' : ''), title: d.notifications ? 'Notifications on' : '' }), el('small', { textContent: seen }),
      el('button', { className: 'btn quiet', textContent: 'Remove', title: 'This phone will have to be approved again', onclick: () => remoteAct('/revoke', { id: d.id }) })));
  }
  const rotate = el('button', { className: 'btn quiet', textContent: Date.now() - armedRotate < 4000 ? 'Click again to confirm' : 'New link' });
  rotate.title = 'Make a new link; the old one stops working on every phone';
  rotate.onclick = () => {
    if (Date.now() - armedRotate < 4000) { armedRotate = 0; remoteAct('/rotate'); } else { armedRotate = Date.now(); renderRemote(); setTimeout(renderRemote, 4100); }
  };
  rows.push(el('div', { className: 'note', textContent: 'Nothing waits for the phone, so your computer stays free. A message from the phone goes into a working session after its next step, and wakes an idle one right away.' }));
  rows.push(el('div', { className: 'linkrow' }, el('span', { className: 'note', style: 'flex:1', textContent: 'Approved phones reconnect by themselves.' }), rotate));
  body.replaceChildren(...rows);
}
let starting = 0;

// ---------------------------------------------------------------- Connect web (Claude, ChatGPT, Gemini, Grok), same service
// The page is fixed markup and only its changing parts are redrawn, so typing and "Copied" survive the 2 s refresh.
const APPS = {
  claude: { name: 'Claude', url: 'https://claude.ai/plugins', how: 'In Connectors, choose Add custom connector, paste the address and press Continue.',
    fields: (u) => [['Server URL', u, true]] },
  chatgpt: { name: 'ChatGPT', url: 'https://chatgpt.com/plugins', how: 'Turn on Developer mode, add a custom MCP server and fill in these. Leave the advanced settings alone and tick "I understand".',
    fields: (u) => [['Name', 'AgentBridge', true], ['Server URL', u, true], ['Authentication', 'OAuth', false]] },
  gemini: { name: 'Gemini', url: 'https://gemini.google.com/customize/connectors', how: 'Add a custom app, paste the address and press Next. Leave the additional settings closed.',
    fields: (u) => [['MCP Server URL', u, true]] },
  grok: { name: 'Grok', url: 'https://grok.com/?_s=connectors', how: 'Choose New Connector, then Custom, and paste the address.',
    fields: (u) => [['MCP Server URL', u, true]] },
};
let webApp = 'claude';
let polled = false; // the service has been asked at least once
let webBusy = '';
const drawn = new Map();
function redraw(id, key, make) { // only when something changed
  const k = JSON.stringify(key);
  if (drawn.get(id) === k) return;
  drawn.set(id, k);
  $(id).replaceChildren(...make());
}
async function copyText(btn, text) {
  await navigator.clipboard.writeText(text);
  btn.textContent = 'Copied';
  setTimeout(() => { btn.textContent = 'Copy'; }, 1500);
}
for (const b of document.querySelectorAll('[data-copy]')) b.onclick = () => copyText(b, $(b.dataset.copy).textContent);

// Apps that share a name are numbered in the order they were allowed: Gemini 1, Gemini 2.
function numbered(connections) {
  const seen = {};
  return connections.map((c) => {
    if (connections.filter((x) => x.name === c.name).length < 2) return c.name;
    seen[c.name] = (seen[c.name] || 0) + 1;
    return `${c.name} ${seen[c.name]}`;
  });
}

function logoOf(name) {
  const key = Object.keys(APPS).find((k) => name.startsWith(APPS[k].name));
  return key ? [el('i', { className: `logo ${key}` })] : [];
}

function renderWeb() {
  const w = remote?.web;
  keepEditMode(w);
  const on = !!w?.enabled;
  $('wswitch').classList.toggle('on', on);
  $('wswitch').setAttribute('aria-checked', String(on));
  $('where').textContent = on ? 'Open to the web chats you allow' : remote?.enabled ? 'Open to the phones you allow' : 'Local only · no login';
  $('won').hidden = !on;
  $('woff').hidden = on;
  const pending = on ? w.pending : [];
  const asks = on ? w.asks || [] : [];
  const changes = on ? w.changes || [] : [];
  const review = on ? w.review || [] : []; // made already, to look at when the user likes
  const waiting = pending.length + asks.length + changes.length + review.length;
  $('wbadge').hidden = !waiting;
  $('wbadge').textContent = waiting || '';
  $('wreqcard').hidden = !waiting;
  if (!on) {
    $('wsub').textContent = webBusy || 'Off · no web chat can connect';
    return redraw('wconns', [], () => []);
  }
  const n = w.connections.length;
  const t = remote.tunnel;
  const ready = w.ready ?? !!w.url; // a service from before v0.16 does not say
  $('wsub').textContent = n ? `On · ${n} app${n === 1 ? '' : 's'} connected` : 'On · no app connected yet';

  redraw('wreqs', [pending, asks, changes.map((c) => c.id), review.length, w.editMode], () => [...(review.length ? [el('div', { className: 'req' }, el('span', { className: 'who' }, el('b', { textContent: `${review.length} changed file${review.length === 1 ? '' : 's'}` }), ' to review'), el('button', { className: 'btn go', textContent: 'Review', onclick: openSidebar }))] : []), ...(changes.length ? [el('div', { className: 'req' }, el('span', { className: 'who' }, el('b', { textContent: `${changes.length} file change${changes.length === 1 ? '' : 's'}` }), ' waiting for you'), el('button', { className: 'btn go', textContent: 'Review', onclick: openSidebar }))] : []), ...asks.map((a) => el('div', { className: 'req ask' },
    el('span', { className: 'who', title: a.folder }, `${a.name} wants to read this folder: `, el('b', { textContent: a.folder }), ` Your web chats can read it until you remove it; ${w.editMode && w.editMode !== 'ask' ? 'they can also change files there without asking first, as you chose below' : 'each change to a file is shown to you first'}.`),
    el('button', { className: 'btn go', textContent: 'Allow', onclick: () => remoteAct('/web/share', { id: a.id, allow: true }) }),
    el('button', { className: 'btn quiet', textContent: 'Deny', onclick: () => remoteAct('/web/share', { id: a.id, allow: false }) }))), ...pending.map((p) => el('div', { className: 'req', title: 'Allow only if you started this and the sign-in page shows the same code' },
    el('span', { className: 'code', textContent: p.code }), el('span', { className: 'who', textContent: `${p.name === p.host ? p.host : `${p.name} (${p.host})`} wants to use this Chrome. Same code on its page?` }),
    el('button', { className: 'btn go', textContent: 'Allow', onclick: () => remoteAct('/web/approve', { id: p.id }) }),
    el('button', { className: 'btn quiet', textContent: 'Deny', onclick: () => remoteAct('/web/deny', { id: p.id }) })))]);
  const names = numbered(w.connections);
  redraw('wconns', w.connections.map((c, i) => [c.id, names[i], ago(c.lastSeen)]), () => w.connections.map((c, i) => el('div', { className: 'dev' },
    ...logoOf(c.name), el('span', { textContent: names[i], title: c.host }), el('small', { textContent: `used ${ago(c.lastSeen)} ago` }),
    el('button', { className: 'btn quiet', textContent: 'Remove', title: 'It will have to be allowed again', onclick: () => remoteAct('/web/remove', { id: c.id }) }))));

  // 1. the address
  $('waddr').textContent = w.url || 'Getting an address…';
  $('waddr').title = w.url;
  document.querySelector('[data-copy=waddr]').disabled = !w.url;
  $('wready').className = `note ${ready ? 'ok' : 'wait'}`;
  $('wready').textContent = ready ? 'Ready to use'
    : w.url ? (w.address ? 'Your address does not reach this computer yet. Is your tunnel running?' : 'Not reachable yet. A new address takes a minute or two.')
    : t.status === 'disabled' ? 'Tunnel is turned off (BRIDGE_REMOTE_TUNNEL)' : t.error || 'Opening the secure link…';
  $('step1').classList.toggle('done', ready);
  $('wfree').hidden = !w.address;
  $('wmoved').hidden = !w.moved;

  // 2. the chat app
  const app = APPS[webApp];
  for (const b of $('wapps').children) { b.classList.toggle('on', b.dataset.app === webApp); b.setAttribute('aria-pressed', String(b.dataset.app === webApp)); }
  $('whow').textContent = app.how;
  redraw('wfields', [webApp, w.url], () => app.fields(w.url || '…').map(([label, value, canCopy]) => {
    const row = el('div', { className: 'linkrow' }, el('small', { textContent: label }), el('code', { textContent: value, title: value }));
    if (canCopy) { const b = el('button', { className: 'btn', textContent: 'Copy', disabled: !w.url }); b.onclick = () => copyText(b, value); row.append(b); }
    return row;
  }));
  $('wopen').textContent = ready ? `Copy address and open ${app.name}` : 'Wait until the address is ready';
  $('wopen').disabled = !ready;
  $('wlinksub').textContent = ready ? 'Copies your address and opens the page to paste it' : 'Wait until your address is ready';
  for (const b of $('wlinks').children) b.disabled = !ready;
  for (const id of ['step2', 'step3']) $(id).classList.toggle('done', w.connections.some((c) => c.name.startsWith(app.name)));

  // what they may do
  $('wfull').classList.toggle('on', w.full);
  $('wfull').setAttribute('aria-checked', String(w.full));
  const mode = w.editMode || 'ask';
  $('wmodewhy').textContent = EDIT_MODES.find(([m]) => m === mode)[2];
  $('wmode').hidden = !w.editMode; // a server from before v8 always asks
  redraw('wmode', mode, () => EDIT_MODES.map(([m, label]) => {
    const b = el('button', { textContent: label, className: m === mode ? 'on' : '', ariaPressed: String(m === mode), onclick: () => remoteAct('/web/mode', { mode: m }) });
    b.dataset.mode = m;
    return b;
  }));
  const asksHere = { ask: 'Asks first', later: 'Review later' }[mode];
  redraw('wfolders', [w.folders, w.autoEdit, mode], () => w.folders.map((f) => el('div', { className: 'dev' }, el('span', { textContent: `📁 ${f}`, title: f }),
...(w.autoEdit && asksHere ? [el('button', { className: `btn${w.autoEdit.includes(f) ? '' : ' quiet'}`, textContent: w.autoEdit.includes(f) ? 'Edits freely' : asksHere, title: w.autoEdit.includes(f) ? 'Changes here are made with nothing to review. Click to go back to the choice below' : 'Click to accept all changes in this folder by itself', onclick: () => remoteAct('/web/folders', { auto: { folder: f, on: !w.autoEdit.includes(f) } }) })] : []),
    el('button', { className: 'btn quiet', textContent: 'Remove', title: 'Stop sharing this folder', onclick: () => remoteAct('/web/folders', { remove: f }) }))));
}

// ---- the server's commands, for each system: what to run, and why
const REPO = 'https://github.com/es-77/AgentBridge.git';
const CF = 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-';
// Each command is copied and run by itself: sudo's password question would swallow lines pasted after it.
const OSES = {
  ubuntu: { term: 'Open Terminal with Ctrl+Alt+T. sudo asks for your computer password; it stays hidden while you type.',
    here: 'Open the folder in Files, right-click an empty place and choose Open in Terminal.',
    needs: ['sudo apt update && sudo apt install -y git curl',
      `{ command -v npm && node -v | grep -E 'v(1[89]|[2-9][0-9])'; } || { curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt install -y nodejs; }`,
      `command -v cloudflared || { curl -fsSL -o /tmp/cloudflared.deb "${CF}$(dpkg --print-architecture).deb" && sudo dpkg -i /tmp/cloudflared.deb; }`] },
  linux: { term: 'Install git and Node.js 18 or newer with your own package manager (dnf, pacman, zypper…), then run this for the tunnel.',
    here: 'Open the folder in your file manager and choose Open Terminal Here.',
    needs: [`sudo curl -fsSL -o /usr/local/bin/cloudflared "${CF}$(uname -m | sed 's/x86_64/amd64/;s/aarch64/arm64/')" &&\nsudo chmod +x /usr/local/bin/cloudflared`] },
  mac: { term: 'Open Terminal: press Cmd+Space and type Terminal. The first command needs Homebrew (brew.sh).',
    here: 'In Finder, right-click the folder and choose Services, New Terminal at Folder.', needs: ['brew install git node cloudflared'] },
  win: { term: 'Open PowerShell from the Start menu. After step 1 close it and open a new one, so it finds the new programs.',
    here: 'Open the folder in File Explorer, click its address bar, type powershell and press Enter.',
    needs: ['winget install -e --id Git.Git', 'winget install -e --id OpenJS.NodeJS.LTS', 'winget install -e --id Cloudflare.cloudflared'] },
};
let webOs = '';
let webDir = ''; // typed here, or told by the running server
let webPick = null; // { name, ready }: a folder chosen with Browse. Chrome gives its name, never its path
const defaultDir = () => (webOs === 'win' ? '$HOME\\AgentBridge' : '$HOME/AgentBridge');
// A path as people paste it: quoted (Windows' "Copy as path"), a file:// address, or Git Bash's /c/folder.
function cleanPath(p) {
  p = p.trim().replace(/^(["'])(.*)\1$/, '$2');
  if (p.startsWith('file://')) try { p = decodeURIComponent(p.slice(7)).replace(/^\/(?=[a-z]:)/i, ''); } catch {}
  if (webOs === 'win') p = p.replace(/^\/([a-z])(?=\/|$)/i, (_, d) => `${d.toUpperCase()}:`).replace(/\//g, '\\');
  return p;
}
function commands() {
  const win = webOs === 'win';
  const known = !!remote?.dir;
  const here = !known && !!webPick; // run from a terminal opened in the picked folder, so no path is needed
  const dir = webDir || defaultDir();
  // Quoted for the shell. Only our own $HOME may still be expanded; in a typed path nothing is.
  const q = (p) => (p.startsWith('$HOME') ? `"$HOME${p.slice(5).replace(/["$`\\]/g, (c) => (win ? (c === '\\' ? c : `\`${c}`) : `\\${c}`))}"`
    : `'${p.replace(/'/g, win ? "''" : "'\\''")}'`);
  const cli = `node ${here ? 'server/src/cli.js' : q(win ? `${dir}\\server\\src\\cli.js` : `${dir}/server/src/cli.js`)}`;
  const old = known && (remote.version || 1) < SERVICE;
  const run = win ? './setup.cmd' : './setup.sh'; // with /, setup.cmd starts from PowerShell and from Git Bash
  const setup = [...(known || !here ? [`cd ${q(dir)}`] : []), ...(old ? ['git pull'] : []), run];
  return [
    { t: 'Install what it needs', run: OSES[webOs].needs, why: 'Git downloads AgentBridge, Node.js runs it, and cloudflared gives your computer its https address. Skip this step if you have them.', done: (known && remote.tunnel?.provider === 'cloudflare' && remote.tunnel.status === 'on') || (here && webPick.ready) },
    { t: known || here ? 'Set up AgentBridge' : 'Download and set up AgentBridge', run: known || here ? setup : [`git clone ${REPO} ${q(dir)}`, ...setup], why: 'Installs the server and connects it to the coding agents you have. Safe to run again after an update.', done: (known && !old) || (here && webPick.ready) },
    { t: 'Start the server', run: [`${cli} web on`], why: 'Runs in the background and prints your address: https://…/mcp. You can close the terminal afterwards.', done: !!remote?.web?.enabled && known && !old },
    { t: 'Start it with the computer', run: [`${cli} autostart on`], why: 'Without this you start it again after every restart. To undo it, use off instead of on.', done: !!remote?.autostart },
  ];
}
// Browse: checks that it is AgentBridge's folder and whether its setup has finished.
async function pickAgentBridge() {
  let dir;
  try { dir = await window.showDirectoryPicker({ id: 'agentbridge', mode: 'read' }); } catch (e) {
    if (e.name !== 'AbortError') pickNote(`The folder could not be opened: ${e.message}`);
    return;
  }
  const at = async (...parts) => { let d = dir; for (const p of parts) d = await d.getDirectoryHandle(p); return d; };
  try { await (await at('server', 'src')).getFileHandle('cli.js'); } catch { return pickNote(`"${dir.name}" is not AgentBridge's folder. Choose the one with setup.sh and setup.cmd in it.`); }
  const ready = await at('server', 'node_modules', 'qrcode').then(() => true, () => false);
  webPick = { name: dir.name, ready };
  webDir = '';
  await chrome.storage.local.set({ webPick, webDir });
  renderServer();
}
function pickNote(text) { $('wpicked').hidden = false; $('wpicked').className = 'note'; $('wpicked').textContent = text; }
$('wbrowse').onclick = async () => {
  // Chrome closes the popup when a file window opens, so there the picking happens in a small window of its own.
  if (await chrome.tabs.getCurrent()) return pickAgentBridge();
  await chrome.storage.local.set({ popupView: 'web' });
  await chrome.windows.create({ url: chrome.runtime.getURL('popup.html?pick'), type: 'popup', width: 400, height: 720 });
  window.close();
};
let srvOpened = false;
function renderServer() {
  if (!webOs) return;
  if (remote?.dir && remote.dir !== webDir) { webDir = remote.dir; chrome.storage.local.set({ webDir }); }
  const sub = $('srvsub');
  const old = remote && (remote.version || 1) < SERVICE;
  sub.className = remote && !old ? 'ok' : 'wait';
  sub.textContent = !remote ? 'Not running · open for the commands' : old ? 'Running an older version · run steps 2 and 3 to update it' : remote.autostart ? 'Running · starts with the computer' : 'Running · does not start by itself after a restart';
  $('wupdate').hidden = !old;
  if (!srvOpened) { srvOpened = true; $('wserver').open = !remote; } // when it is only old, the card above opens it
  for (const b of $('wos').children) { b.classList.toggle('on', b.dataset.os === webOs); b.setAttribute('aria-pressed', String(b.dataset.os === webOs)); }
  const picked = !remote?.dir && webPick;
  $('wterm').textContent = picked ? OSES[webOs].here : OSES[webOs].term;
  $('wbrowse').hidden = !!remote?.dir;
  if (picked) {
    pickNote(picked.ready ? `✓ ${picked.name}: already set up. Start it with step 3.` : `✓ ${picked.name}: not set up yet. Run step 2 in it first.`);
    $('wpicked').classList.add(picked.ready ? 'ok' : 'wait');
  } else if (remote?.dir) $('wpicked').hidden = true;
  $('wdir').placeholder = picked ? picked.name : defaultDir();
  if (document.activeElement !== $('wdir')) $('wdir').value = webDir;
  $('wdir').readOnly = !!remote?.dir; // the running server knows where it is
  const list = commands();
  // One step open at a time: the first that is not done.
  redraw('wcmds', list, () => {
    const next = list.findIndex((c) => !c.done);
    const steps = list.map((c, i) => el('details', { name: 'wcmd', open: i === next }, el('summary', { textContent: c.t }), el('div', { className: 'note', textContent: c.why }),
      ...c.run.map((run) => {
        const copy = el('button', { className: 'btn', textContent: 'Copy' });
        copy.onclick = () => copyText(copy, run);
        return el('div', { className: 'cmd' }, el('pre', { textContent: run }), copy);
      }),
      ...(i < list.length - 1 ? [el('button', { className: 'btn quiet', textContent: 'Next step', onclick: () => { steps[i].open = false; steps[i + 1].open = true; } })] : [])));
    return steps.map((d, i) => el('li', { className: list[i].done ? 'done' : '' }, d));
  });
}
$('wupdatebtn').onclick = () => { // step 2 is the update
  $('wserver').open = true;
  $('wcmds').querySelectorAll('details')[1].open = true;
  $('wserver').scrollIntoView({ block: 'start' });
  $('wserver').querySelector('summary').focus({ preventScroll: true });
};
$('wos').onclick = (e) => {
  if (!e.target.dataset.os) return;
  webOs = e.target.dataset.os;
  chrome.storage.local.set({ webOs });
  renderServer();
};
$('wdir').oninput = () => { webDir = cleanPath($('wdir').value); webPick = null; $('wpicked').hidden = true; chrome.storage.local.set({ webDir, webPick }); renderServer(); };
Promise.all([chrome.storage.local.get({ webOs: '', webDir: '', webPick: null }), chrome.runtime.getPlatformInfo()]).then(([s, { os }]) => {
  webDir = webDir || s.webDir;
  webPick = webPick || s.webPick;
  webOs = OSES[s.webOs] ? s.webOs : os === 'mac' ? 'mac' : os === 'win' ? 'win' : 'ubuntu';
  if (polled) renderServer();
});

// Chrome opens its sidebar only from a click like this one.
let winId = null;
chrome.windows.getLastFocused({ windowTypes: ['normal'] }).then((x) => { winId = x.id; }, () => {});
function openSidebar() { chrome.sidePanel?.open({ windowId: winId }).then(() => window.close(), () => {}); }
$('wside').onclick = openSidebar;

$('wapps').onclick = (e) => {
  const b = e.target.closest('[data-app]');
  if (!b) return;
  webApp = b.dataset.app;
  chrome.storage.local.set({ webApp });
  renderWeb();
};
async function openApp(app) {
  await navigator.clipboard.writeText(remote.web.url);
  webApp = app;
  await chrome.storage.local.set({ webApp }); // opened again, the popup shows this app's steps
  chrome.tabs.create({ url: APPS[app].url }); // this closes the popup; it opens on this tab again
}
$('wopen').onclick = () => openApp(webApp);
$('wlinks').onclick = (e) => { const b = e.target.closest('[data-open]'); if (b) openApp(b.dataset.open); };
$('wfull').onclick = () => remoteAct('/web/full', { on: !remote.web.full });
$('wfree').onclick = () => remoteAct('/web/url', { url: '' });
// A form whose answer can be "no, because…": shown at the field.
function webForm(form, input, route, key) {
  $(form).onsubmit = async (e) => {
    e.preventDefault();
    if (!$(input).value.trim()) return;
    const { port } = await chrome.storage.local.get(DEFAULTS);
    const r = await fetch(`http://127.0.0.1:${port + 2}${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ [key]: $(input).value }) }).catch(() => null);
    const j = await r?.json().catch(() => null);
    $(input).setCustomValidity(r?.ok ? '' : j?.error || 'Could not save it');
    if (!r?.ok) return $(input).reportValidity();
    $(input).value = '';
    await refreshRemote();
  };
  $(input).oninput = () => $(input).setCustomValidity('');
}
webForm('wfolder', 'wpath', '/web/folders', 'add');
webForm('wown', 'wownurl', '/web/url', 'url');
$('wpick').onclick = async () => { // the service opens the system's picker and adds the folder, even if this popup closes meanwhile
  const { port } = await chrome.storage.local.get(DEFAULTS);
  $('wpick').disabled = true;
  const r = await fetch(`http://127.0.0.1:${port + 2}/web/folders/pick`, { method: 'POST' }).catch(() => null);
  const j = await r?.json().catch(() => null);
  $('wpick').disabled = false;
  $('wpath').setCustomValidity(r?.ok ? '' : r?.status === 404 ? 'The server on this computer is an older version. Update it with steps 2 and 3 above, or type the path here.' : j?.error || 'Could not open the folder picker');
  if (!r?.ok) return $('wpath').reportValidity();
  await refreshRemote();
};
chrome.storage.local.get({ webApp, port: DEFAULTS.port }).then((s) => { if (APPS[s.webApp]) webApp = s.webApp; $('wport').textContent = `http://127.0.0.1:${s.port + 1}`; renderWeb(); });

$('wswitch').onclick = async () => {
  if (webBusy) return;
  if (remote?.web) return remoteAct('/web/enable', { on: !remote.web.enabled });
  // Not running yet, or from before this existed: the hub starts it.
  const r = await chrome.runtime.sendMessage({ type: 'remote-start', what: 'web' });
  if (!r?.ok) { $('wsub').textContent = 'The server is not running'; $('wserver').open = true; $('wserver').scrollIntoView({ block: 'nearest' }); return; }
  webBusy = 'Starting…';
  renderWeb();
  for (let i = 0; i < 40 && !remote?.web?.enabled; i++) { await new Promise((res) => setTimeout(res, 300)); await refreshRemote(); }
  webBusy = remote?.web?.enabled ? '' : 'Restart your coding agent to update it, then try again';
  renderWeb();
  webBusy = '';
  poll();
};
$('rswitch').onclick = async () => {
  if (remote) return remoteAct('/enable', { on: !remote.enabled });
  // Not running yet: ask the hub (any agent session's AgentBridge server) to start it, already switched on.
  const r = await chrome.runtime.sendMessage({ type: 'remote-start' });
  if (!r?.ok) { $('rsub').textContent = r?.error || 'Could not start it'; return; }
  starting = Date.now();
  $('rsub').textContent = 'Starting…';
  for (let i = 0; i < 30 && !remote; i++) { await new Promise((res) => setTimeout(res, 300)); await refreshRemote(); }
  starting = 0;
  poll(); // back to the 2 s pace now that it runs
};
// Every 2 s while it runs, so a phone asking to pair shows up quickly; every 6 s while it is not running.
let pollTimer = 0;
async function poll() { clearTimeout(pollTimer); await refreshRemote(); pollTimer = setTimeout(poll, remote ? 2000 : 6000); }
// Opened while a chat app waits for its code: go straight to it.
poll().then(() => { if (remote?.web?.pending?.length || remote?.web?.asks?.length || remote?.web?.changes?.length) showView('web', false); });
