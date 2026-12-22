// The approval panel: what a web chat is waiting for, with Accept and Reject, the changes it already made that are still to
// review (file by file, with comments for the chat), and the latest ones with Undo.
// It is Chrome's sidebar when the user keeps it open, and otherwise a small window that opens by itself (background.js).
// Always the extension's own page, never drawn into a site: a page, or the agent clicking in one, can't press Accept.
import { sendToChat } from './chat-send.js';
import { makeHandover } from './handover.js';
import { DEFAULTS, EDIT_MODES, SERVICE, keepEditMode } from './settings.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
const AUTO = new URLSearchParams(location.search).has('auto'); // the window that opened by itself also closes by itself
const ARM_MS = 700; // a request that just appeared can't be answered by a click or key meant for something else
const seen = new Map(); // request id -> when it first showed
const drafts = new Map(); // request id -> the message being typed; survives a redraw
const folded = new Map(); // file to review -> did the user open (true) or close (false) its diff
const posted = new Map(); // app -> how putting the message into its open chat went (chat-send.js)
let last = '';
let acted = false;
let old = ''; // the folder of a server that is older than this extension
let timer = 0;

async function call(route, body = {}, signal) {
  const { port } = await chrome.storage.local.get(DEFAULTS);
  const r = await fetch(`http://127.0.0.1:${port + 2}${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `error ${r.status}`);
  return j;
}
// chat: { name, text } to also say in the open chat, once the server has it.
async function act(route, { chat, ...body }, id = body.id || body.items?.[0]?.id) {
  acted = true;
  for (const b of document.querySelectorAll('#mode button, #waiting button, #done button')) b.disabled = true;
  let bad = '';
  try { await call(route, body); if (body.message) drafts.delete(id); if (chat) posted.set(chat.name, await sendToChat(chat.name, chat.text)); } catch (e) { bad = e.message; }
  $('err').hidden = !bad;
  $('err').textContent = bad;
  last = '';
  poll();
}
const button = (text, cls, id, route, body) => {
  const wait = ARM_MS - (Date.now() - (seen.get(id) || 0));
  const b = el('button', { textContent: text, className: cls, disabled: wait > 0, onclick: () => act(route, typeof body === 'function' ? body() : body) });
  if (wait > 0) setTimeout(() => { b.disabled = false; }, wait);
  return b;
};
const short = (p, folder) => { const f = p.startsWith(folder) ? p.slice(folder.length + 1) : p; return el('div', { className: 'path', title: p }, f, el('small', { textContent: folder })); };
const stat = (c) => el('span', {}, el('span', { className: 'add', textContent: `+${c.added} ` }), el('span', { className: 'del', textContent: `−${c.removed}` }));

// A message for the chat. It goes along with whichever button is pressed.
const said = (id) => (drafts.get(id) || '').trim();
function message(id, name, onType = () => {}) {
  const t = el('textarea', { rows: 1, maxLength: 2000, value: drafts.get(id) || '', placeholder: `Tell ${name} what to change (optional)`, ariaLabel: `Message for ${name}` });
  t.dataset.draft = id;
  const fit = () => { t.style.height = 'auto'; t.style.height = `${t.scrollHeight + 2}px`; };
  t.oninput = () => { drafts.set(id, t.value); fit(); onType(); };
  if (t.value) setTimeout(fit);
  return t;
}

function modes(w) {
  const now = EDIT_MODES.find(([m]) => m === w.editMode);
  return el('section', { className: 'mode' }, el('h2', { textContent: 'When a chat changes a file' }),
    el('div', { className: 'seg', role: 'group', ariaLabel: 'When a chat changes a file' }, ...EDIT_MODES.map(([mode, label, why]) => {
      const b = el('button', { textContent: label, title: why, className: mode === w.editMode ? 'on' : '', ariaPressed: String(mode === w.editMode), onclick: () => act('/web/mode', { mode }) });
      b.dataset.mode = mode;
      return b;
    })), el('p', { textContent: `${now[2]}.` }));
}

// The files a chat changed while it went on working.
function toReview(w) {
  const list = w.review;
  if (!list.length) return [];
  const sum = (k) => list.reduce((n, e) => n + e[k], 0);
  const items = list.map(({ id, rev }) => ({ id, rev }));
  const newest = list.reduce((a, b) => (seen.get(b.id) > seen.get(a.id) ? b : a)).id;
  return [
    el('div', { className: 'card bulk' }, el('p', {}, el('b', { textContent: `${list.length} file${list.length === 1 ? '' : 's'} to review ` }), stat({ added: sum('added'), removed: sum('removed') })),
      ...(list.length > 1 ? [el('div', { className: 'acts' }, button('Accept all', 'yes', newest, '/web/review', { items, accept: true }), button('Reject all', 'no', newest, '/web/review', { items, accept: false }))] : [])),
    ...list.map((e) => {
      const it = [{ id: e.id, rev: e.rev }];
      // The server tells the chat with its next call; said in the chat too, one that has finished starts again.
      const answer = (accept, what) => {
        const message = said(e.id);
        return { items: it, accept, message, ...(message && { chat: { name: e.name, text: `${what} ${e.path}: ${message} (Sent from AgentBridge, which may repeat this in its next answer. Act on it once.)` } }) };
      };
      const open = folded.get(e.id) ?? list.length === 1;
      const more = el('details', { open }, el('summary', { textContent: e.rev > 1 ? `Show the change (${e.rev} edits)` : 'Show the change' }), diff(e),
        ...(e.hidden ? [el('p', { className: 'err', textContent: `${e.hidden} more changed lines are not shown here.` })] : []));
      more.ontoggle = () => folded.set(e.id, more.open);
      const send = button('Send', 'small', e.id, '/web/review', () => answer(undefined, 'About your change to'));
      send.title = 'Send only the message; the change stays in the list';
      const show = () => { send.hidden = !said(e.id); };
      show();
      const card = el('div', { className: 'card file' }, el('div', { className: 'row' }, short(e.path, e.folder), ...(e.isNew ? [el('small', { textContent: 'new' })] : []), stat(e)), more,
        ...e.comments.map((c) => el('p', { className: 'said' }, el('b', { textContent: 'You: ' }), c)),
        el('div', { className: 'row' }, message(e.id, e.name, show), send),
        el('div', { className: 'acts' }, button('Accept', 'yes', e.id, '/web/review', () => answer(true, 'I accepted your change to')),
          button(e.isNew ? 'Reject (delete)' : 'Reject', 'no', e.id, '/web/review', () => answer(false, 'I rejected your change, so read the file again:'))));
      card.dataset.id = e.id;
      return card;
    }),
  ];
}

function diff(c) {
  const box = el('div', { className: 'diff' });
  for (const [k, n, t] of c.rows) box.append(el('div', { className: { '+': 'p', '-': 'm', '…': 'g' }[k] || '' }, el('i', { textContent: n || '' }), el('b', { textContent: k === '…' ? '' : k }), el('span', { textContent: k === '…' ? '⋯' : t })));
  if (!c.rows.length) box.append(el('div', { className: 'g' }, el('i'), el('b'), el('span', { textContent: c.isNew ? 'Empty file' : 'Only line endings change' })));
  return box;
}

function draw(w) {
  const now = Date.now();
  const items = [...(w?.pending || []), ...(w?.asks || []), ...(w?.changes || [])];
  for (const x of [...items, ...(w?.review || [])]) if (!seen.has(x.id)) seen.set(x.id, now);
  $('count').textContent = !w ? 'Server not running' : items.length ? `${items.length} waiting` : w.review?.length ? `${w.review.length} to review` : 'Nothing waiting';
  $('count').className = items.length ? 'on' : '';
  document.title = items.length ? `(${items.length}) AgentBridge` : 'AgentBridge';
  if (AUTO && !items.length && acted) return setTimeout(() => close(), 900); // answered: get out of the way
  const typing = document.activeElement?.dataset?.draft && { id: document.activeElement.dataset.draft, at: [document.activeElement.selectionStart, document.activeElement.selectionEnd] };
  const cards = [];
  if (w && old) {
    const cmd = `cd "${old}" && git pull && node server/src/cli.js web on`;
    const copy = el('button', { className: 'small', textContent: 'Copy the command' });
    copy.onclick = async () => { await navigator.clipboard.writeText(cmd); copy.textContent = 'Copied'; };
    cards.push(el('div', { className: 'card wait' }, el('p', {}, el('b', { textContent: 'The server is older than this extension.' }), ' Until you update it, file changes may be made without asking you here. Run this in a terminal:'), el('div', { className: 'diff cmd', textContent: cmd }), el('div', { className: 'acts' }, copy)));
  }
  const many = w?.changes || [];
  if (many.length > 1) {
    const ids = many.map((c) => c.id);
    const newest = ids.reduce((a, b) => (seen.get(b) > seen.get(a) ? b : a));
    const files = new Set(many.map((c) => c.path)).size;
    cards.push(el('div', { className: 'card wait bulk' }, el('p', {}, el('b', { textContent: `${many.length} changes in ${files} file${files === 1 ? '' : 's'} ` }), stat({ added: many.reduce((n, c) => n + c.added, 0), removed: many.reduce((n, c) => n + c.removed, 0) })),
      el('div', { className: 'acts' }, button('Accept all', 'yes', newest, '/web/change', { ids, accept: true }), button('Reject all', 'no', newest, '/web/change', { ids, accept: false }))));
  }
  for (const p of w?.pending || []) {
    cards.push(el('div', { className: 'card wait' }, el('p', {}, el('b', { textContent: `${p.name === p.host ? p.host : `${p.name} (${p.host})`}` }), ' wants to use this Chrome. Allow it only if you started this and its page shows the same code:'),
      el('div', { className: 'code', textContent: p.code }),
      el('div', { className: 'acts' }, button('Allow', 'yes', p.id, '/web/approve', { id: p.id }), button('Deny', 'no', p.id, '/web/deny', { id: p.id }))));
  }
  for (const a of w?.asks || []) {
    cards.push(el('div', { className: 'card wait' }, el('p', {}, el('b', { textContent: a.name }), ' wants to read this folder:'), el('div', { className: 'path', textContent: a.folder }),
      el('p', { textContent: `Your web chats can then read it until you remove it. ${w.editMode && w.editMode !== 'ask' ? 'They can also change files there without asking first, as you chose above.' : 'Every change to a file is still shown here first.'}` }),
      el('div', { className: 'acts' }, button('Allow', 'yes', a.id, '/web/share', { id: a.id, allow: true }), button('Deny', 'no', a.id, '/web/share', { id: a.id, allow: false }))));
  }
  for (const c of w?.changes || []) {
    cards.push(el('div', { className: 'card wait' }, el('p', {}, el('b', { textContent: c.name }), c.isNew ? ' wants to create a file ' : ' wants to change a file ', stat(c)), short(c.path, c.folder), diff(c),
      ...(c.hidden ? [el('p', { className: 'err', textContent: `${c.hidden} more changed lines are not shown here. Reject it if you want smaller steps.` })] : []),
      message(c.id, c.name),
      el('div', { className: 'acts' }, button('Accept', 'yes', c.id, '/web/change', () => ({ id: c.id, accept: true, message: said(c.id) })), button('Reject', 'no', c.id, '/web/change', () => ({ id: c.id, accept: false, message: said(c.id) })),
        button('Accept, and stop asking for this folder', 'more', c.id, '/web/change', { id: c.id, accept: true, always: true }))));
  }
  if (!items.length && !old && !w?.review?.length) cards.push(el('div', { className: 'empty' }, el('b', { textContent: w ? 'Nothing needs you' : 'The AgentBridge server is not running' }), w ? 'When a web chat asks for permission or changes a file, it shows here.' : 'Open the AgentBridge popup, Connect web, for the commands.'));
  for (const name of [...posted.keys()]) if (!w?.notes?.includes(name)) posted.delete(name); // it has them now
  for (const name of w?.notes || []) {
    const how = posted.get(name);
    const now = el('button', { className: 'small', textContent: `Send to the ${name} chat now`, onclick: async () => {
      now.disabled = true;
      posted.set(name, await sendToChat(name, 'I left comments on your file changes in AgentBridge. Call its list_files tool without a path to get them, then act on them.'));
      last = '';
      poll();
    } });
    cards.push(el('div', { className: 'card note' }, el('p', { textContent: {
      sent: `Sent to the ${name} chat.`,
      typed: `Your message is in the ${name} chat box. Press Enter there to send it.`,
      draft: `The ${name} chat box already has text in it, so nothing was added. Send or clear it, then press the button.`,
      none: `The ${name} chat is not open beside this panel. Open it in this window, then press the button.`,
    }[how] || `Your answer reaches ${name} with its next step. If it has already stopped, press the button.` }), ...(how === 'sent' || how === 'typed' ? [] : [el('div', { className: 'acts' }, now)])));
  }
  if (w?.review) cards.push(...toReview(w));
  $('mode').replaceChildren(...(w?.editMode ? [modes(w)] : []));
  $('waiting').replaceChildren(...cards);
  if (typing) {
    const t = document.querySelector(`[data-draft="${typing.id}"]`);
    if (t) { t.focus({ preventScroll: true }); t.setSelectionRange(...typing.at); }
  }
  const done = w?.done || [];
  const can = done.filter((d) => !d.undone).map((d) => d.id);
  const open = new Set([...document.querySelectorAll('#done details[open]')].map((x) => x.dataset.id)); // stay open on a redraw
  $('done').replaceChildren(...(done.length ? [el('div', { className: 'row' }, el('h2', { textContent: 'Latest changes' }), ...(can.length > 1 ? [button(`Undo all ${can.length}`, 'small', '', '/web/undo', { ids: can })] : []))] : []), ...done.map((d) => {
    const more = el('details', { open: open.has(d.id) }, el('summary', { textContent: 'Show the change' }), diff(d));
    more.dataset.id = d.id;
    return el('div', { className: `card${d.undone ? ' undone' : ''}` }, el('div', { className: 'row' }, short(d.path, d.folder), stat(d),
      d.undone ? el('small', { textContent: 'undone' }) : button(d.isNew ? 'Undo (delete)' : 'Undo', 'small', '', '/web/undo', { id: d.id })), more);
  }));
}

// The handover for another AI. Outside of what draw() replaces, so the text stays while the list changes.
let web = null;
$('hand').hidden = AUTO;
$('handmake').onclick = async () => {
  $('handmake').disabled = true;
  const h = await makeHandover(web).catch((e) => ({ error: e.message }));
  $('handmake').disabled = false;
  $('handsay').textContent = h.error || `${h.count ? `${h.count} messages from ${h.app}` : `The text of the ${h.app} page`}. Older messages count only if the page has loaded them: scroll up there and create it again. Remove anything private, then copy.`;
  if (h.error) return; // an earlier text stays
  $('handtext').value = h.text;
  $('handtext').hidden = $('handcopy').hidden = false;
  $('handtext').scrollTop = 0;
  $('handcopy').textContent = 'Copy handover';
  $('handmake').textContent = 'Create again';
};
$('handtext').oninput = () => { $('handcopy').textContent = 'Copy handover'; };
$('handcopy').onclick = async () => {
  try { await navigator.clipboard.writeText($('handtext').value); $('handcopy').textContent = 'Copied. Paste it into the other AI'; } catch { $('handtext').select(); $('handcopy').textContent = 'Press Ctrl+C to copy'; }
};

let asked = 0;
async function poll() {
  clearTimeout(timer);
  const mine = ++asked;
  timer = setTimeout(poll, 5000); // now and then an answer never comes: ask again, or the panel would stand still
  let w = null;
  try { const s = await call('/status', {}, AbortSignal.timeout(5000)); w = s.web; old = (s.version || 1) < SERVICE ? s.dir || '<AgentBridge folder>' : ''; } catch {}
  if (mine !== asked) return; // a newer one was started meanwhile (a button): that one draws and goes on
  web = w;
  keepEditMode(w);
  const key = JSON.stringify([!!w, old, w?.pending, w?.asks, w?.changes, w?.done, w?.review, w?.notes, w?.editMode, [...posted]]);
  if (key !== last) { last = key; draw(w); } // only when something changed, so scrolling and a press are never lost
  clearTimeout(timer);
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
