// The settings controls, drawn from settings.js. Used by the popup (compact) and the full settings page, so both
// always show the same settings. Every change saves itself; onStatus reports 'saving', 'saved' or 'error'.
// Class names start with "s-" so they never clash with the page that hosts them.
import { SECTIONS, FIELDS, DEFAULTS, clean } from './settings.js';

export const COLOR_HEX = { grey: '#5f6368', blue: '#1a73e8', red: '#d93025', yellow: '#f9ab00', green: '#188038', pink: '#d01884', purple: '#a142f4', cyan: '#007b83', orange: '#fa903e' };

export const NOTES = {
  uploads: 'Claude is told never to copy a refused file somewhere else to get around these rules.',
  speed: 'BRIDGE_AUTO_SCREENSHOT and BRIDGE_AUTO_SCREENSHOT_SCALE, if set for the server, override the two screenshot settings.',
  attention: 'Claude calls wait_for_user for logins, CAPTCHAs, 2FA codes and payments, and waits for your Done.',
  safety: 'Password field values are never shown to Claude.',
};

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

// nav: element that gets one button per section. panels: element that gets one panel per section.
export function createSettingsUI({ nav, panels, short = false, onStatus = () => {}, onSelect = () => {} }) {
  const controls = new Map(); // key -> { set(value), focus() }
  const timers = new Map(); // key -> { timer, value } for typed input waiting to be saved

  async function save(key, value) {
    const f = field(key);
    let v = normalize(f, value);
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
        const t = el('textarea', { placeholder: f.placeholder || '', spellcheck: false });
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
    const txt = el('div', { className: 's-txt' }, el('div', { className: 's-lbl', textContent: f.label }), f.help ? el('div', { className: 's-help', textContent: f.help }) : null);
    return el('div', { className: `s-row t-${f.type}` }, txt, control(f));
  }

  for (const sec of SECTIONS) {
    const tab = el('button', { textContent: short ? sec.short : sec.title });
    tab.dataset.tab = sec.id;
    tab.onclick = () => select(sec.id, true);
    nav.append(tab);

    const card = el('div', { className: 's-card' });
    if (sec.id === 'look') card.append(el('div', { className: 's-preview' }));
    FIELDS.filter((f) => f.section === sec.id).forEach((f) => card.append(row(f)));
    const reset = el('button', { className: 's-reset', textContent: 'Reset this tab' });
    reset.onclick = async () => {
      const keys = FIELDS.filter((f) => f.section === sec.id && f.key !== 'browserName').map((f) => f.key);
      onStatus('saving');
      await chrome.storage.local.set(Object.fromEntries(keys.map((k) => [k, DEFAULTS[k]])));
      onStatus('saved');
    };
    panels.append(el('section', { className: 's-panel', id: 'panel-' + sec.id },
      el('p', { className: 's-blurb', textContent: sec.blurb }), card,
      el('div', { className: 's-foot' }, el('span', { className: 's-note', textContent: NOTES[sec.id] || '' }), reset)));
  }

  function select(id, user) {
    if (!SECTIONS.some((s) => s.id === id)) id = SECTIONS[0].id;
    nav.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.tab === id));
    panels.querySelectorAll('.s-panel').forEach((p) => p.classList.toggle('active', p.id === 'panel-' + id));
    if (user) nav.querySelector('button.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    onSelect(id, user);
  }

  function render(s) {
    for (const [key, c] of controls) c.set(s[key]);
    for (const p of panels.querySelectorAll('.s-preview')) {
      p.replaceChildren(el('span', { className: 'm', textContent: 'Preview' }), el('span', { className: 'tab', textContent: 'Your tab' }));
      const chip = el('span', { className: 'chip', textContent: `${s.groupPrefix || 'Claude'} · Flight search` });
      chip.style.background = COLOR_HEX[s.groupColor] || COLOR_HEX.orange;
      p.append(chip);
    }
  }

  return { select, render, flush, focus: (key) => controls.get(key)?.focus() };
}
