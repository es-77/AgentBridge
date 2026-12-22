// The settings controls, drawn from settings.js, for both the popup and the full page. Kept deliberately short:
// the few settings people change (basic: true) come first; everything else sits in a collapsed "Advanced"
// section. Help text is a tooltip on the ⓘ, not a paragraph under every row. Every change saves itself;
// onStatus reports 'saving', 'saved' or 'error'. Class names start with "s-" so they never clash with the host page.
import { SECTIONS, FIELDS, DEFAULTS, clean } from './settings.js';

export const COLOR_HEX = { grey: '#5f6368', blue: '#1a73e8', red: '#d93025', yellow: '#f9ab00', green: '#188038', pink: '#d01884', purple: '#a142f4', cyan: '#007b83', orange: '#fa903e' };

// The everyday settings, one card per group.
const CARDS = [['browserName', 'uploadMaxMB', 'waitDefaultMin'], ['autoScreenshot'], ['groupColor'], ['blockedSites']];

const field = (key) => FIELDS.find((f) => f.key === key);

export function normalize(f, value) {
  let v = clean(f, value);
  if (f.key === 'blockedSites') v = v.map((d) => d.toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '')).filter(Boolean);
  return v;
}

function el(tag, props = {}, ...kids) {
  const n = Object.assign(document.createElement(tag), props);
  for (const k of kids) if (k != null) n.append(k);
  return n;
}

// container: the element to draw into. advancedOpen: start with Advanced expanded.
export function createSettingsUI({ container, onStatus = () => {}, advancedOpen = false, onAdvancedToggle = () => {} }) {
  const controls = new Map(); // key -> { set(value), focus() }
  const timers = new Map(); // key -> { timer, value } for typed input waiting to be saved

  async function save(key, value) {
    let v = normalize(field(key), value);
    try {
      if (key === 'browserName' && !v) v = (await chrome.storage.local.get('browserName')).browserName || ''; // never blank
      await chrome.storage.local.set({ [key]: v });
      if (!timers.size) onStatus('saved');
    } catch (e) {
      onStatus('error', e.message);
    }
  }

  function saveSoon(key, value) {
    clearTimeout(timers.get(key)?.timer);
    onStatus('saving');
    timers.set(key, { value, timer: setTimeout(() => { timers.delete(key); save(key, value); }, 400) });
  }

  // Save anything still waiting right away (a field lost focus, or the popup is closing).
  function flush(key) {
    for (const [k, t] of [...timers]) {
      if (key && k !== key) continue;
      clearTimeout(t.timer);
      timers.delete(k);
      save(k, t.value);
    }
  }

  function control(f) {
    switch (f.type) {
      case 'bool': {
        const b = el('button', { className: 's-switch', role: 'switch', title: f.label });
        b.onclick = () => { const on = !b.classList.contains('on'); b.classList.toggle('on', on); b.setAttribute('aria-checked', on); onStatus('saving'); save(f.key, on); };
        controls.set(f.key, { set: (v) => { b.classList.toggle('on', !!v); b.setAttribute('aria-checked', !!v); }, focus: () => b.focus() });
        return b;
      }
      case 'number': {
        const i = el('input', { type: 'number', min: f.min, max: f.max, step: f.step || 1 });
        i.oninput = () => saveSoon(f.key, i.value);
        i.onblur = () => { flush(f.key); i.value = normalize(f, i.value); };
        controls.set(f.key, { set: (v) => { if (document.activeElement !== i) i.value = v; }, focus: () => i.focus() });
        return el('span', { className: 's-ctl' }, i, f.unit ? el('span', { className: 's-unit', textContent: f.unit }) : null);
      }
      case 'text': {
        const i = el('input', { type: 'text', maxLength: f.max || 200, placeholder: f.placeholder || '' });
        i.oninput = () => saveSoon(f.key, i.value);
        i.onblur = () => flush(f.key);
        i.onkeydown = (e) => { if (e.key === 'Enter') i.blur(); };
        controls.set(f.key, { set: (v) => { if (document.activeElement !== i) i.value = v; }, focus: () => { i.focus(); i.select(); } });
        return i;
      }
      case 'list': {
        const t = el('textarea', { placeholder: f.placeholder || '', spellcheck: false, rows: 2 });
        t.oninput = () => saveSoon(f.key, t.value);
        t.onblur = () => flush(f.key);
        controls.set(f.key, { set: (v) => { if (document.activeElement !== t) t.value = (v || []).join('\n'); }, focus: () => t.focus() });
        return t;
      }
      case 'select': {
        const wrap = el('div', { className: 's-seg' });
        const btns = f.options.map(([v, label]) => {
          const b = el('button', { textContent: label });
          b.dataset.v = v;
          b.onclick = () => { btns.forEach((x) => x.classList.toggle('on', x === b)); onStatus('saving'); save(f.key, v); };
          return b;
        });
        wrap.append(...btns);
        controls.set(f.key, { set: (v) => btns.forEach((b) => b.classList.toggle('on', b.dataset.v === v)), focus: () => btns[0].focus() });
        return wrap;
      }
      case 'color': {
        const wrap = el('div', { className: 's-swatches' });
        const btns = f.options.map((c) => {
          const b = el('button', { title: c });
          b.style.background = COLOR_HEX[c];
          b.dataset.v = c;
          b.onclick = () => { btns.forEach((x) => x.classList.toggle('on', x === b)); onStatus('saving'); save(f.key, c); };
          return b;
        });
        wrap.append(...btns);
        controls.set(f.key, { set: (v) => btns.forEach((b) => b.classList.toggle('on', b.dataset.v === v)), focus: () => btns[0].focus() });
        return wrap;
      }
    }
    return null;
  }

  function row(f) {
    const lbl = el('div', { className: 's-lbl', textContent: f.label });
    if (f.help) lbl.append(el('span', { className: 's-info', textContent: 'ⓘ', title: f.help }));
    const r = el('div', { className: `s-row t-${f.type}` }, lbl, control(f));
    r.dataset.key = f.key;
    return r;
  }

  // The everyday settings. One that is in no group yet gets a card of its own.
  const loose = FIELDS.filter((f) => f.basic && !CARDS.flat().includes(f.key)).map((f) => [f.key]);
  const basic = [...CARDS, ...loose].map((keys) => el('div', { className: 's-card' }, ...keys.map((k) => row(field(k)))));

  // Everything else, grouped, collapsed until asked for.
  const adv = el('details', { className: 's-adv', open: advancedOpen });
  adv.append(el('summary', { textContent: 'Advanced' }));
  for (const sec of SECTIONS) {
    const rest = FIELDS.filter((f) => f.section === sec.id && !f.basic);
    if (!rest.length) continue;
    const card = el('div', { className: 's-card' });
    rest.forEach((f) => card.append(row(f)));
    adv.append(el('div', { className: 's-gtitle', textContent: sec.title }), card);
  }
  const reset = el('button', { className: 's-reset', textContent: 'Reset everything to defaults' });
  reset.onclick = async () => {
    const keys = FIELDS.filter((f) => f.key !== 'browserName' && f.key !== 'paused').map((f) => f.key);
    onStatus('saving');
    await chrome.storage.local.set(Object.fromEntries(keys.map((k) => [k, DEFAULTS[k]])));
    onStatus('saved');
  };
  adv.append(el('div', { className: 's-foot' }, el('span', { className: 's-note', textContent: 'Password fields are never shown to the agent.' }), reset));
  adv.addEventListener('toggle', () => onAdvancedToggle(adv.open));

  container.append(...basic, adv);

  function render(s) {
    for (const [key, c] of controls) c.set(s[key]);
  }

  return { render, flush, focus: (key) => controls.get(key)?.focus(), setAdvanced: (open) => { adv.open = open; } };
}
