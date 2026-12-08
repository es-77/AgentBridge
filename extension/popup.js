const $ = (id) => document.getElementById(id);
const DEFAULTS = { port: 8765, paused: false, blockedSites: [], browserName: '', popupTab: 'activity' };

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

function setTab(tab) {
  document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  document.querySelectorAll('.panel').forEach((p) => p.classList.toggle('active', p.id === `panel-${tab}`));
}

async function render() {
  const s = await chrome.storage.local.get(DEFAULTS);
  const { status = { state: 'disconnected' }, activity = [], sessions = [], using = [] } = await chrome.storage.session.get(['status', 'activity', 'sessions', 'using']);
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
  $('unit').textContent = `Claude session${count === 1 ? '' : 's'} using this Chrome`;
  $('meta').textContent = connected
    ? `${total} connected in all · tell Claude "use ${s.browserName || 'this Chrome'}" · port ${s.port}`
    : `Start Claude Code and it connects by itself · port ${s.port}`;

  $('switch').classList.toggle('on', !s.paused);
  $('swTxt').textContent = s.paused ? 'Claude is paused' : 'Claude can act';
  $('swSub').textContent = s.paused ? 'Every action is refused' : 'Turn off to stop every action';

  if (document.activeElement !== $('port')) $('port').value = s.port;
  if (document.activeElement !== $('name')) $('name').value = s.browserName;
  if (document.activeElement !== $('blocked')) $('blocked').value = s.blockedSites.join('\n');
  $('foot').textContent = s.blockedSites.length ? `${s.blockedSites.length} blocked site${s.blockedSites.length === 1 ? '' : 's'}` : '';

  const log = $('log');
  if (!activity.length) {
    log.innerHTML = `<div class="empty">${ICONS.cursor.replace('<svg ', '<svg width="30" height="30" ')}Nothing yet. Claude's actions show up here.</div>`;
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
document.querySelectorAll('.tabs button').forEach((b) => {
  b.onclick = () => { setTab(b.dataset.tab); chrome.storage.local.set({ popupTab: b.dataset.tab }); };
});
$('rename').onclick = () => { setTab('settings'); chrome.storage.local.set({ popupTab: 'settings' }); $('name').focus(); $('name').select(); };
$('gear').onclick = $('allSettings').onclick = () => chrome.runtime.openOptionsPage();
$('saveSettings').onclick = async () => {
  const s0 = await chrome.storage.local.get(DEFAULTS); // an empty name keeps the current one
  const blockedSites = $('blocked').value.split(/\s+/).map((d) => d.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '')).filter(Boolean);
  await chrome.storage.local.set({ port: Number($('port').value) || 8765, browserName: $('name').value.trim() || s0.browserName, blockedSites });
  const btn = $('saveSettings');
  btn.textContent = 'Saved'; btn.classList.add('done');
  setTimeout(() => { btn.textContent = 'Save'; btn.classList.remove('done'); }, 1400);
};

chrome.storage.local.get(DEFAULTS).then((s) => setTab(s.popupTab));
chrome.storage.onChanged.addListener(render);
setInterval(render, 15000); // keep the "12s ago" times fresh
render();
