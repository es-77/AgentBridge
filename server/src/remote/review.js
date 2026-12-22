// Changes a web chat wants to make to files: each one waits here until the user accepts it in the panel (with the diff in
// front of them), unless they chose otherwise (web.editMode):
//   ask    each change waits for the answer
//   later  changes are made at once and collected per file, to accept, reject (put back) or comment on afterwards
//   auto   changes are made at once, nothing to review (also per folder: web.autoEdit)
// Accepted ones can be undone from the panel. A web chat can't be called, so what the user says about a change made
// earlier goes out with the answer to that app's next call (takeNotes).
import crypto from 'node:crypto';
import fs from 'node:fs';
import { applyChange, planChange, undoChange } from './files.js';

const WAITING_MS = 10 * 60 * 1000; // an unanswered change is forgotten after this
const NO_MS = 2 * 60 * 1000; // the same change again, right after a No, gets the same No
const MAX_ROWS = 400;
export const MODES = ['ask', 'later', 'auto'];
const MAX_REVIEW = 100; // files waiting for review; and their text in all. Past this, changes ask first again
const MAX_REVIEW_CHARS = 8e6;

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
  // file: where the changes still to review are kept, so a restart does not lose the list.
  constructor({ web, save, waitMs, file = '' }) {
    Object.assign(this, { web, save, waitMs, file });
    this.later = []; // made, not reviewed yet: one entry per file, from how it was to how it is now; oldest first
    this.notes = []; // what the user said, for an app's next call: { who, text }
    this.lock = Promise.resolve();
    if (file) try {
      const s = JSON.parse(fs.readFileSync(file, 'utf8'));
      this.later = s.later.map((e) => ({ ...e, ...diffRows(e.plan.before, e.plan.after) }));
      this.notes = s.notes;
    } catch {}
    this.items = new Map(); // key (the exact call) -> change
    this.done = []; // the latest applied changes, newest first
  }

  keep() {
    if (!this.file) return;
    const later = this.later.map(({ id, who, at, rev, comments, plan: { real, root, before, after } }) => ({ id, who, at, rev, comments, plan: { real, root, before, after } }));
    try {
      fs.writeFileSync(`${this.file}.tmp`, JSON.stringify({ later, notes: this.notes }), { mode: 0o600 });
      fs.renameSync(`${this.file}.tmp`, this.file);
    } catch {}
  }

  mode(root) { return this.web.autoEdit.includes(root) ? 'auto' : MODES.includes(this.web.editMode) ? this.web.editMode : 'ask'; }

  // From now on. Changes that wait right now are made too when the user stops being asked, so the chat goes on.
  async setMode(mode) {
    this.web.editMode = mode;
    this.save();
    if (mode === 'ask') return;
    for (const c of [...this.items.values()].filter((x) => x.state === 'waiting')) {
      if (c.state === 'waiting') this.settle(c, true);
      await new Promise((r) => setTimeout(r, 20)); // let refresh() finish for the same file
    }
  }

  room(plan) {
    const size = (p) => (p.before?.length || 0) + p.after.length;
    return this.later.length < MAX_REVIEW && this.later.reduce((n, e) => n + size(e.plan), size(plan)) < MAX_REVIEW_CHARS;
  }

  clean() {
    const now = Date.now();
    for (const [k, c] of this.items) if (now - c.at > (c.state === 'no' ? NO_MS : WAITING_MS)) this.items.delete(k);
  }

  // Resolves with the text for the chat once the change is made; throws when it was refused, failed or still waits.
  async change(who, tool, args, notice, waitMs = this.waitMs) {
    this.clean();
    const key = crypto.createHash('sha256').update(JSON.stringify([tool, args])).digest('hex');
    // One at a time: a chat may send several edits of one file at once, and each has to start from the one before.
    const find = async () => {
      let c = this.items.get(key);
      if (c) return c;
      const plan = await planChange(this.web.folders, tool, args); // throws when it can't be done, or isn't shared
      c = { id: crypto.randomBytes(9).toString('base64url'), key, who, tool, args, plan, at: Date.now(), state: 'waiting', ...diffRows(plan.before, plan.after) };
      c.answered = new Promise((r) => { c.answer = r; });
      const mode = this.mode(plan.root);
      if (mode === 'auto' || (mode === 'later' && this.room(plan))) this.settle(c, true);
      else if ([...this.items.values()].filter((x) => x.state === 'waiting').length >= 10) throw new Error('Ten changes already wait for the user. Ask them to answer those first.');
      else this.items.set(key, c);
      return c;
    };
    const c = await (this.lock = this.lock.catch(() => {}).then(find));
    if (c.state === 'waiting') {
      notice({ title: `${who} wants to change a file`, message: `${plan(c)}. Accept or reject it in the AgentBridge panel.` });
      await Promise.race([c.answered, new Promise((r) => setTimeout(r, waitMs))]);
      if (c.state === 'waiting') throw new Error(`Waiting for the user to accept this change in the AgentBridge panel, which opened in their Chrome. Tell them that, then call ${tool} again with exactly the same arguments to get the result. Do not send a different version meanwhile.`);
    }
    if (c.state === 'no') throw new Error(`The user rejected this change; the file is as it was. ${c.message ? `They say: ${c.message}` : 'Ask them in the chat what they want instead.'}`);
    this.items.delete(key); // told once; the same call later is a new change
    if (c.error) throw new Error(c.error);
    return c.message ? `${c.result}\nThe user accepted it and says: ${c.message}` : c.result;
  }

  // Made as soon as the user accepts, whether or not the chat's call still waits.
  settle(c, accept, message = '') {
    c.message = message;
    if (accept) {
      try {
        c.result = applyChange(this.web.folders, c.plan);
        if (this.collect(c)) c.result += '\nThe user reviews this later. Go on with your work; if they reject it or have a comment, you are told in the answer to a later call.';
        else this.finish(c);
        this.refresh(c.plan.real);
      } catch (e) { c.error = `The change was accepted but could not be made: ${e.message}`; }
    }
    c.state = accept ? 'yes' : 'no';
    c.at = Date.now();
    c.answer();
    return c.error || '';
  }

  finish({ id, who, plan, added, removed, rows, hidden }, undone = false) {
    this.done.unshift({ id, who, at: Date.now(), plan, added, removed, rows, hidden, undone });
    this.done.length = Math.min(this.done.length, 50);
  }

  // Adds a change that was just made to the list to review. False when it doesn't belong there. A file that is already in
  // the list keeps its first version, so rejecting it takes back everything; unless someone else wrote to it in between.
  collect(c) {
    const e = this.later.find((x) => x.plan.real === c.plan.real && x.plan.after === c.plan.before);
    if (e) {
      Object.assign(e, { who: c.who, at: Date.now(), rev: e.rev + 1, plan: { ...e.plan, after: c.plan.after } });
      Object.assign(e, diffRows(e.plan.before, e.plan.after));
      if (e.plan.before === e.plan.after) this.later.splice(this.later.indexOf(e), 1); // the chat took it back itself
    } else if (this.mode(c.plan.root) === 'later') {
      this.later.push({ id: c.id, who: c.who, at: Date.now(), rev: 1, comments: [], plan: c.plan, added: c.added, removed: c.removed, rows: c.rows, hidden: c.hidden });
    } else return false;
    this.keep();
    return true;
  }

  // The user's review. items: [{ id, rev }] as they saw them; accept: true, false (put the file back), or undefined for only
  // a comment. Returns what went wrong, '' when nothing did.
  review(items, accept, message = '') {
    const bad = [];
    for (const { id, rev } of [...items].reverse()) { // newest first, should a file be in the list twice
      const e = this.later.find((x) => x.id === id);
      if (!e) { bad.push('This change is no longer in the list.'); continue; }
      const file = e.plan.real;
      if (accept === undefined) {
        e.comments.push(message);
        this.tell(e.who, `About your change to ${file} the user says: ${message}`);
        continue;
      }
      if (accept && rev !== e.rev) { bad.push(`${file}: it was changed again just now. Look at the new version first.`); continue; }
      if (!accept) try { undoChange(this.web.folders, e.plan); } catch (x) { bad.push(`${file}: ${x.message.replace(' Read it again.', ' It was left as it is.')}`); continue; }
      this.later.splice(this.later.indexOf(e), 1);
      this.finish(e, !accept);
      if (!accept) {
        this.tell(e.who, `The user rejected your change to ${file}. ${e.plan.before === null ? 'The new file was removed' : 'The file is back to how it was before your changes'}; read it again before you change it.${message ? ` They say: ${message}` : ''}`);
        this.refresh(file);
      } else if (message) this.tell(e.who, `The user accepted your change to ${file} and says: ${message}`);
    }
    this.keep();
    return bad.join('\n');
  }
  tell(who, text) { this.notes.push({ who, text }); this.notes = this.notes.slice(-50); }
  // For the answer to this app's next call; told once.
  takeNotes(who) {
    const mine = this.notes.filter((n) => n.who === who);
    if (mine.length) { this.notes = this.notes.filter((n) => n.who !== who); this.keep(); }
    return mine.map((n) => n.text);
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
  decide(id, accept, always, message = '') {
    this.clean();
    const c = [...this.items.values()].find((x) => x.id === id && x.state === 'waiting');
    if (!c) return 'no such change';
    if (accept && always && !this.web.autoEdit.includes(c.plan.root)) { this.web.autoEdit.push(c.plan.root); this.save(); }
    return this.settle(c, accept, message);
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
    const short = (rows, hidden, max) => ({ rows: rows.slice(0, max), hidden: hidden + rows.slice(max).filter((r) => r[0] === '+' || r[0] === '-').length });
    return {
      editMode: this.mode(''),
      review: this.later.map((e) => ({ id: e.id, rev: e.rev, name: e.who, path: e.plan.real, folder: e.plan.root, isNew: e.plan.before === null, at: e.at, added: e.added, removed: e.removed, comments: e.comments, ...short(e.rows, e.hidden, 200) })),
      notes: [...new Set(this.notes.map((n) => n.who))], // apps that have not picked up what the user said yet
      changes: [...this.items.values()].filter((c) => c.state === 'waiting').map((c) => ({ id: c.id, name: c.who, path: c.plan.real, folder: c.plan.root, isNew: c.plan.before === null, rows: c.rows, added: c.added, removed: c.removed, hidden: c.hidden })),
      done: this.done.map((d) => ({ id: d.id, name: d.who, path: d.plan.real, folder: d.plan.root, isNew: d.plan.before === null, at: d.at, added: d.added, removed: d.removed, undone: d.undone, ...short(d.rows, d.hidden, 120) })),
    };
  }
}
const plan = (c) => `${c.plan.before === null ? 'New file' : 'Change'}: ${c.plan.real} (+${c.added} −${c.removed})`;
