// Settings page, drawn from settings.js. Every panel is built once (switching tabs is instant and keeps typed
// input); the active tab lives in the address (?tab=uploads) so it can be linked and reloaded.
import { SECTIONS, FIELDS, DEFAULTS, clean } from './settings.js';

const $ = (id) => document.getElementById(id);
const COLOR_HEX = { grey: '#5f6368', blue: '#1a73e8', red: '#d93025', yellow: '#f9ab00', green: '#188038', pink: '#d01884', purple: '#a142f4', cyan: '#007b83', orange: '#fa903e' };
const SHOTS = { on: 'Every action', errors: 'Errors only', off: 'Off' };
const field = (key) => FIELDS.find((f) => f.key === key);
const controls = new Map(); // key -> { set(value) } to reflect stored values

// ---------------------------------------------------------------- saving
let toastTimer;
function saved() {
  const t = $('toast');
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 1100);
}

function normalize(f, value) {
  let v = clean(f, value);
  if (f.key === 'blockedSites') v = v.map((d) => d.toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '')).filter(Boolean);
  return v;
}

async function save(key, value) {
  const f = field(key);
  let v = normalize(f, value);
  if (key === 'browserName' && !v) v = (await chrome.storage.local.get('browserName')).browserName || ''; // never blank
  await chrome.storage.local.set({ [key]: v });
  saved();
}

const debounced = new Map();
function saveSoon(key, value) {
  clearTimeout(debounced.get(key));
  debounced.set(key, setTimeout(() => save(key, value), 400));
}

// ---------------------------------------------------------------- controls
function el(tag, props = {}, ...kids) {
  const n = Object.assign(document.createElement(tag), props);
  for (const k of kids) if (k != null) n.append(k);
  return n;
}

function control(f) {
  switch (f.type) {
    case 'bool': {
      const b = el('button', { className: 'switch', role: 'switch', title: f.label });
      b.onclick = () => { const on = !b.classList.contains('on'); b.classList.toggle('on', on); b.setAttribute('aria-checked', on); save(f.key, on); };
      controls.set(f.key, { set: (v) => { b.classList.toggle('on', !!v); b.setAttribute('aria-checked', !!v); } });
      return b;
    }
    case 'number': {
      const i = el('input', { type: 'number', min: f.min, max: f.max, step: f.step || 1 });
      i.oninput = () => saveSoon(f.key, i.value);
      i.onblur = () => { i.value = normalize(f, i.value); };
      controls.set(f.key, { set: (v) => { if (document.activeElement !== i) i.value = v; } });
      return el('span', { className: 'ctl' }, i, f.unit ? el('span', { className: 'unit', textContent: f.unit }) : null);
    }
    case 'text': {
      const i = el('input', { type: 'text', maxLength: f.max || 200, placeholder: f.placeholder || '' });
      i.oninput = () => saveSoon(f.key, i.value);
      controls.set(f.key, { set: (v) => { if (document.activeElement !== i) i.value = v; } });
      return i;
    }
    case 'list': {
      const t = el('textarea', { placeholder: f.placeholder || '', spellcheck: false });
      t.oninput = () => saveSoon(f.key, t.value);
      controls.set(f.key, { set: (v) => { if (document.activeElement !== t) t.value = (v || []).join('\n'); } });
      return t;
    }
    case 'select': {
      const wrap = el('div', { className: 'seg' });
      const btns = f.options.map(([v, label]) => {
        const b = el('button', { textContent: label });
        b.onclick = () => { btns.forEach((x) => x.classList.toggle('on', x === b)); save(f.key, v); };
        b.dataset.v = v;
        return b;
      });
      wrap.append(...btns);
      controls.set(f.key, { set: (v) => btns.forEach((b) => b.classList.toggle('on', b.dataset.v === v)) });
      return wrap;
    }
    case 'color': {
      const wrap = el('div', { className: 'swatches' });
      const btns = f.options.map((c) => {
        const b = el('button', { title: c });
        b.style.background = COLOR_HEX[c];
        b.dataset.v = c;
        b.onclick = () => { btns.forEach((x) => x.classList.toggle('on', x === b)); save(f.key, c); };
        return b;
      });
      wrap.append(...btns);
      controls.set(f.key, { set: (v) => btns.forEach((b) => b.classList.toggle('on', b.dataset.v === v)) });
      return wrap;
    }
  }
  return null;
}

function row(f) {
  const stacked = f.type === 'list' || f.type === 'select';
  const txt = el('div', { className: 'txt' }, el('div', { className: 'lbl', textContent: f.label }), f.help ? el('div', { className: 'help', textContent: f.help }) : null);
  return el('div', { className: 'row' + (stacked ? ' stack' : '') }, txt, control(f));
}

// ---------------------------------------------------------------- tabs and panels
const NOTES = {
  uploads: 'Claude is told never to copy a refused file somewhere else to get around these rules.',
  speed: 'BRIDGE_AUTO_SCREENSHOT and BRIDGE_AUTO_SCREENSHOT_SCALE, if set for the server, override these two.',
  attention: 'Claude calls wait_for_user for logins, CAPTCHAs, 2FA codes and payments, and waits for your Done.',
  safety: 'Pausing is in General and in the popup. Password field values are never shown to Claude.',
};

function build() {
  for (const sec of SECTIONS) {
    const tab = el('button', { textContent: sec.title });
    tab.dataset.tab = sec.id;
    tab.onclick = () => select(sec.id, true);
    $('tabs').append(tab);

    const card = el('div', { className: 'card' });
    if (sec.id === 'look') card.append(el('div', { className: 'preview', id: 'preview' }));
    FIELDS.filter((f) => f.section === sec.id).forEach((f) => card.append(row(f)));
    const reset = el('button', { className: 'reset', textContent: 'Reset this tab' });
    reset.onclick = async () => {
      const keys = FIELDS.filter((f) => f.section === sec.id && f.key !== 'browserName').map((f) => f.key);
      await chrome.storage.local.set(Object.fromEntries(keys.map((k) => [k, DEFAULTS[k]])));
      saved();
    };
    const panel = el('section', { className: 'panel', id: 'panel-' + sec.id },
      el('p', { className: 'blurb', textContent: sec.blurb }), card,
      el('div', { className: 'foot' }, el('span', { className: 'note', textContent: NOTES[sec.id] || '' }), reset));
    $('panels').append(panel);
  }
}

function select(id, push) {
  if (!SECTIONS.some((s) => s.id === id)) id = SECTIONS[0].id;
  document.querySelectorAll('nav button').forEach((b) => b.classList.toggle('active', b.dataset.tab === id));
  document.querySelectorAll('.panel').forEach((p) => p.classList.toggle('active', p.id === 'panel-' + id));
  if (push) history.replaceState(null, '', `?tab=${id}`);
}

// ---------------------------------------------------------------- reflect stored values
async function render() {
  const s = await chrome.storage.local.get(DEFAULTS);
  const { status = { state: 'disconnected' }, sessions = [], using = [] } = await chrome.storage.session.get(['status', 'sessions', 'using']);
  for (const [key, c] of controls) c.set(s[key]);

  const connected = status.state === 'connected';
  const state = s.paused ? 'paused' : connected ? 'connected' : 'waiting';
  $('pill').className = 'pill ' + state;
  $('pillText').textContent = { paused: 'Paused', connected: 'Connected', waiting: 'Waiting for Claude Code' }[state];
  $('stName').textContent = s.browserName || 'This Chrome';
  $('stSessions').textContent = connected ? using.length : 0;
  $('stSessionsSub').textContent = connected ? `using this Chrome · ${sessions.length} in all` : 'none connected';
  $('stUpload').textContent = `${s.uploadMaxMB} MB`;
  const rules = ['uploadRefuseHidden', 'uploadRefuseKeys', 'uploadRefuseLibrary', 'uploadRefuseHardLinks'].filter((k) => s[k]).length;
  const nf = s.uploadAllowedFolders.length;
  $('stUploadSub').textContent = `${rules}/4 rules on${nf ? ` · ${nf} folder${nf === 1 ? '' : 's'}` : ''}`;
  $('stShots').textContent = SHOTS[s.autoScreenshot] || s.autoScreenshot;
  $('stShotsSub').textContent = s.autoScreenshot === 'off' ? 'Claude asks for one when needed' : `at ${s.autoScreenshotScale}% size`;

  const p = $('preview');
  if (p) {
    p.replaceChildren(el('span', { className: 'm', textContent: 'Preview' }), el('span', { className: 'tab', textContent: 'Your tab' }));
    const chip = el('span', { className: 'chip', textContent: `${s.groupPrefix || 'Claude'} · Flight search` });
    chip.style.background = COLOR_HEX[s.groupColor] || COLOR_HEX.orange;
    p.append(chip, el('span', { className: 'tab', textContent: 'Find a flight' }));
  }
}

$('ver').textContent = 'v' + chrome.runtime.getManifest().version;
build();
select(new URLSearchParams(location.search).get('tab'), false);
render();
chrome.storage.onChanged.addListener(render);
