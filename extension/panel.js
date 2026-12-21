// The approval panel: what a web chat is waiting for, with Accept and Reject, and the latest changes with Undo.
// It is Chrome's sidebar when the user keeps it open, and otherwise a small window that opens by itself (background.js).
// Always the extension's own page, never drawn into a site: a page, or the agent clicking in one, can't press Accept.
import { DEFAULTS } from './settings.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
const AUTO = new URLSearchParams(location.search).has('auto'); // the window that opened by itself also closes by itself
const ARM_MS = 700; // a request that just appeared can't be answered by a click or key meant for something else
const seen = new Map(); // request id -> when it first showed
let last = '';
let acted = false;
let timer = 0;

async function call(route, body = {}) {
  const { port } = await chrome.storage.local.get(DEFAULTS);
  const r = await fetch(`http://127.0.0.1:${port + 2}${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `error ${r.status}`);
  return j;
}
async function act(route, body) {
  acted = true;
  for (const b of document.querySelectorAll('button')) b.disabled = true;
  let bad = '';
  try { await call(route, body); } catch (e) { bad = e.message; }
  $('err').hidden = !bad;
  $('err').textContent = bad;
  last = '';
  poll();
}
const button = (text, cls, id, route, body) => {
  const wait = ARM_MS - (Date.now() - (seen.get(id) || 0));
  const b = el('button', { textContent: text, className: cls, disabled: wait > 0, onclick: () => act(route, body) });
  if (wait > 0) setTimeout(() => { b.disabled = false; }, wait);
  return b;
};
const short = (p, folder) => { const f = p.startsWith(folder) ? p.slice(folder.length + 1) : p; return el('div', { className: 'path', title: p }, f, el('small', { textContent: folder })); };
const stat = (c) => el('span', {}, el('span', { className: 'add', textContent: `+${c.added} ` }), el('span', { className: 'del', textContent: `−${c.removed}` }));

function diff(c) {
  const box = el('div', { className: 'diff' });
  for (const [k, n, t] of c.rows) box.append(el('div', { className: { '+': 'p', '-': 'm', '…': 'g' }[k] || '' }, el('i', { textContent: n || '' }), el('b', { textContent: k === '…' ? '' : k }), el('span', { textContent: k === '…' ? '⋯' : t })));
  if (!c.rows.length) box.append(el('div', { className: 'g' }, el('i'), el('b'), el('span', { textContent: c.isNew ? 'Empty file' : 'Only line endings change' })));
  return box;
}

function draw(w) {
  const now = Date.now();
  const items = [...(w?.pending || []), ...(w?.asks || []), ...(w?.changes || [])];
  for (const x of items) if (!seen.has(x.id)) seen.set(x.id, now);
  $('count').textContent = !w ? 'Server not running' : items.length ? `${items.length} waiting` : 'Nothing waiting';
  $('count').className = items.length ? 'on' : '';
  document.title = items.length ? `(${items.length}) AgentBridge` : 'AgentBridge';
  if (AUTO && !items.length && acted) return setTimeout(() => close(), 900); // answered: get out of the way
  const cards = [];
  for (const p of w?.pending || []) {
    cards.push(el('div', { className: 'card wait' }, el('p', {}, el('b', { textContent: `${p.name === p.host ? p.host : `${p.name} (${p.host})`}` }), ' wants to use this Chrome. Allow it only if you started this and its page shows the same code:'),
      el('div', { className: 'code', textContent: p.code }),
      el('div', { className: 'acts' }, button('Allow', 'yes', p.id, '/web/approve', { id: p.id }), button('Deny', 'no', p.id, '/web/deny', { id: p.id }))));
  }
  for (const a of w?.asks || []) {
    cards.push(el('div', { className: 'card wait' }, el('p', {}, el('b', { textContent: a.name }), ' wants to read this folder:'), el('div', { className: 'path', textContent: a.folder }),
      el('p', { textContent: 'Your web chats can then read it until you remove it. Every change to a file is still shown here first.' }),
      el('div', { className: 'acts' }, button('Allow', 'yes', a.id, '/web/share', { id: a.id, allow: true }), button('Deny', 'no', a.id, '/web/share', { id: a.id, allow: false }))));
  }
  for (const c of w?.changes || []) {
    cards.push(el('div', { className: 'card wait' }, el('p', {}, el('b', { textContent: c.name }), c.isNew ? ' wants to create a file ' : ' wants to change a file ', stat(c)), short(c.path, c.folder), diff(c),
      ...(c.hidden ? [el('p', { className: 'err', textContent: `${c.hidden} more changed lines are not shown here. Reject it if you want smaller steps.` })] : []),
      el('div', { className: 'acts' }, button('Accept', 'yes', c.id, '/web/change', { id: c.id, accept: true }), button('Reject', 'no', c.id, '/web/change', { id: c.id, accept: false }),
        button('Accept, and stop asking for this folder', 'more', c.id, '/web/change', { id: c.id, accept: true, always: true }))));
  }
  if (!items.length) cards.push(el('div', { className: 'empty' }, el('b', { textContent: w ? 'Nothing needs you' : 'The AgentBridge server is not running' }), w ? 'When a web chat asks for permission or changes a file, it shows here.' : 'Open the AgentBridge popup, Connect web, for the commands.'));
  $('waiting').replaceChildren(...cards);
  const done = w?.done || [];
  $('done').replaceChildren(...(done.length ? [el('h2', { textContent: 'Latest changes' })] : []), ...done.map((d) => el('div', { className: `card row${d.undone ? ' undone' : ''}`, style: 'display:flex' }, short(d.path, d.folder), stat(d),
    d.undone ? el('small', { textContent: 'undone' }) : button(d.isNew ? 'Undo (delete)' : 'Undo', 'small', '', '/web/undo', { id: d.id }))));
}

async function poll() {
  clearTimeout(timer);
  let w = null;
  try { w = (await call('/status')).web; } catch {}
  const key = JSON.stringify([!!w, w?.pending, w?.asks, w?.changes, w?.done]);
  if (key !== last) { last = key; draw(w); } // only when something changed, so scrolling and a press are never lost
  timer = setTimeout(poll, 1000);
}
// Only from a click: Chrome opens its sidebar for the user, never by itself.
if (AUTO && chrome.sidePanel?.open) {
  chrome.windows.getLastFocused({ windowTypes: ['normal'] }).then((win) => {
    $('dock').hidden = false;
    $('dock').onclick = () => chrome.sidePanel.open({ windowId: win.id }).then(() => close(), () => {});
  }, () => {});
}
poll();
