// Changes a web chat wants to make to files: each one waits here until the user accepts it in the panel (with the diff in
// front of them), unless they chose to accept everything in that folder. Accepted ones can be undone from the panel.
import crypto from 'node:crypto';
import { applyChange, planChange, undoChange } from './files.js';

const WAITING_MS = 10 * 60 * 1000; // an unanswered change is forgotten after this
const NO_MS = 2 * 60 * 1000; // the same change again, right after a No, gets the same No
const MAX_ROWS = 400;

// Characters that make text look different from what it is (right-to-left overrides, zero width) are shown by code.
const plain = (s) => s.replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, (c) => `⟨U+${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}⟩`).slice(0, 500);

// Line diff for the panel: rows of [' ' | '-' | '+' | '…', line number, text], three unchanged lines around each change.
export function diffRows(before, after) {
  const a = before === null ? [] : before.split(/\r?\n/);
  const b = after.split(/\r?\n/);
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let e = 0;
  while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
  const x = a.slice(s, a.length - e);
  const y = b.slice(s, b.length - e);
  const all = a.slice(0, s).map((t, i) => [' ', i + 1, t]);
  if (x.length * y.length <= 4e6) {
    // Longest common subsequence of the part that differs.
    const w = y.length + 1;
    const len = new Uint32Array((x.length + 1) * w);
    for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) len[i * w + j] = x[i] === y[j] ? len[(i + 1) * w + j + 1] + 1 : Math.max(len[(i + 1) * w + j], len[i * w + j + 1]);
    let i = 0;
    let j = 0;
    while (i < x.length || j < y.length) {
      if (i < x.length && j < y.length && x[i] === y[j]) { all.push([' ', s + j + 1, x[i]]); i++; j++; }
      else if (i < x.length && (j >= y.length || len[(i + 1) * w + j] >= len[i * w + j + 1])) { all.push(['-', s + i + 1, x[i]]); i++; }
      else { all.push(['+', s + j + 1, y[j]]); j++; }
    }
  } else { // too big to line up: all old lines, then all new ones
    x.forEach((t, i) => all.push(['-', s + i + 1, t]));
    y.forEach((t, j) => all.push(['+', s + j + 1, t]));
  }
  b.slice(b.length - e).forEach((t, i) => all.push([' ', b.length - e + i + 1, t]));
  const added = all.filter((r) => r[0] === '+').length;
  const removed = all.filter((r) => r[0] === '-').length;
  const near = new Uint8Array(all.length);
  all.forEach((r, i) => { if (r[0] !== ' ') near.fill(1, Math.max(0, i - 3), i + 4); });
  const rows = [];
  let hidden = 0;
  all.forEach(([k, n, t], i) => {
    if (!near[i]) return;
    if (rows.length >= MAX_ROWS) { if (k !== ' ') hidden++; return; }
    if (i && !near[i - 1] && rows.length) rows.push(['…', 0, '']);
    rows.push([k, n, plain(t)]);
  });
  return { rows, added, removed, hidden }; // hidden: changed lines that did not fit
}

export class Review {
  constructor({ web, save, waitMs }) {
    Object.assign(this, { web, save, waitMs });
    this.items = new Map(); // key (the exact call) -> change
    this.done = []; // the latest applied changes, newest first
  }

  clean() {
    const now = Date.now();
    for (const [k, c] of this.items) if (now - c.at > (c.state === 'no' ? NO_MS : WAITING_MS)) this.items.delete(k);
  }

  // Resolves with the text for the chat once the change is made; throws when it was refused, failed or still waits.
  async change(who, tool, args, notice, waitMs = this.waitMs) {
    this.clean();
    const key = crypto.createHash('sha256').update(JSON.stringify([tool, args])).digest('hex');
    let c = this.items.get(key);
    if (!c) {
      const plan = await planChange(this.web.folders, tool, args); // throws when it can't be done, or isn't shared
      c = { id: crypto.randomBytes(9).toString('base64url'), key, who, tool, args, plan, at: Date.now(), state: 'waiting', ...diffRows(plan.before, plan.after) };
      c.answered = new Promise((r) => { c.answer = r; });
      if (this.web.autoEdit.includes(plan.root)) this.settle(c, true);
      else if ([...this.items.values()].filter((x) => x.state === 'waiting').length >= 10) throw new Error('Ten changes already wait for the user. Ask them to answer those first.');
      else this.items.set(key, c);
    }
    if (c.state === 'waiting') {
      notice({ title: `${who} wants to change a file`, message: `${plan(c)}. Accept or reject it in the AgentBridge panel.` });
      await Promise.race([c.answered, new Promise((r) => setTimeout(r, waitMs))]);
      if (c.state === 'waiting') throw new Error(`Waiting for the user to accept this change in the AgentBridge panel, which opened in their Chrome. Tell them that, then call ${tool} again with exactly the same arguments to get the result. Do not send a different version meanwhile.`);
    }
    if (c.state === 'no') throw new Error('The user rejected this change; the file is as it was. Ask them in the chat what they want instead.');
    this.items.delete(key); // told once; the same call later is a new change
    if (c.error) throw new Error(c.error);
    return c.result;
  }

  // Made as soon as the user accepts, whether or not the chat's call still waits.
  settle(c, accept) {
    if (accept) {
      try {
        c.result = applyChange(this.web.folders, c.plan);
        this.done.unshift({ id: c.id, who: c.who, at: Date.now(), plan: c.plan, added: c.added, removed: c.removed, rows: c.rows, hidden: c.hidden, undone: false });
        this.done.length = Math.min(this.done.length, 50);
        this.refresh(c.plan.real);
      } catch (e) { c.error = `The change was accepted but could not be made: ${e.message}`; }
    }
    c.state = accept ? 'yes' : 'no';
    c.at = Date.now();
    c.answer();
    return c.error || '';
  }

  // Another accepted change (or an undo) altered this file: work out the waiting edits again, so several edits of one file
  // can all be accepted and each diff shows the file as it is now. Not write_file: that would drop the other change.
  refresh(real) {
    for (const c of this.items.values()) {
      if (c.state !== 'waiting' || c.plan.real !== real || c.tool !== 'edit_file') continue;
      // On an error the old plan stays, and accepting it says why it can't be made.
      planChange(this.web.folders, c.tool, c.args).then((plan) => { if (c.state === 'waiting') Object.assign(c, { plan }, diffRows(plan.before, plan.after)); }, () => {});
    }
  }

  // Several at once, in the order they were asked. Only the ids the user saw, never one that came in just now.
  async decideAll(ids, accept) {
    const bad = [];
    for (const id of ids) {
      const c = [...this.items.values()].find((x) => x.id === id);
      const e = this.decide(id, accept, false);
      if (e) bad.push(`${c ? c.plan.real : 'A change'}: ${e}`);
      if (accept) await new Promise((r) => setTimeout(r, 20)); // let refresh() finish for the same file
    }
    return bad.join('\n');
  }
  // Newest first, so several changes of one file come off in the right order.
  undoAll(ids) {
    return this.done.filter((d) => ids.includes(d.id) && !d.undone).map((d) => [d, this.undo(d.id)]).filter(([, e]) => e).map(([d, e]) => `${d.plan.real}: ${e}`).join('\n');
  }

  // The user's answer. always: also accept everything else in this folder from now on. '' when all went well.
  decide(id, accept, always) {
    this.clean();
    const c = [...this.items.values()].find((x) => x.id === id && x.state === 'waiting');
    if (!c) return 'no such change';
    if (accept && always && !this.web.autoEdit.includes(c.plan.root)) { this.web.autoEdit.push(c.plan.root); this.save(); }
    return this.settle(c, accept);
  }

  undo(id) {
    const d = this.done.find((x) => x.id === id && !x.undone);
    if (!d) return 'no such change';
    try { undoChange(this.web.folders, d.plan); } catch (e) { return e.message; }
    d.undone = true;
    this.refresh(d.plan.real);
    return '';
  }

  list() {
    this.clean();
    return {
      changes: [...this.items.values()].filter((c) => c.state === 'waiting').map((c) => ({ id: c.id, name: c.who, path: c.plan.real, folder: c.plan.root, isNew: c.plan.before === null, rows: c.rows, added: c.added, removed: c.removed, hidden: c.hidden })),
      done: this.done.map((d) => ({ id: d.id, name: d.who, path: d.plan.real, folder: d.plan.root, isNew: d.plan.before === null, at: d.at, added: d.added, removed: d.removed, undone: d.undone, rows: d.rows.slice(0, 120), hidden: d.hidden + d.rows.slice(120).filter((r) => r[0] === '+' || r[0] === '-').length })),
    };
  }
}
const plan = (c) => `${c.plan.before === null ? 'New file' : 'Change'}: ${c.plan.real} (+${c.added} −${c.removed})`;
