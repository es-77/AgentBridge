// This computer's files for a web chat: reading inside folders the user shared, and changing them there
// once the user accepted the change (review.js). Each change keeps a backup; a web chat can't delete anything. Hidden files (.env, .git, .ssh) and files that usually hold passwords or keys are refused.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SECRET = /\.(pem|key|p12|pfx|keystore|jks|kdbx|ovpn|ppk)$|^id_(rsa|ed25519|ecdsa|dsa)|^(credentials?|secrets?)(\.|$)|^service-account.*\.json$|^wp-config\.php$|^auth\.json$/i;
const SKIP = new Set(['node_modules', 'vendor']); // not searched or listed below, but readable when asked for
const refused = (name) => name.startsWith('.') || SECRET.test(name);
const MAX_FILE = 2 * 1024 * 1024;
const MAX_CHARS = 60000;

const home = (p) => String(p || '').trim().replace(/^~(?=$|[\\/])/, os.homedir());

export const WRITES = new Set(['edit_file', 'write_file']);
export const FILE_TOOLS = [
  {
    name: 'list_files',
    description: 'List files in a folder on the user\'s computer, e.g. ~/projects/shop. Without a path: the folders already shared with you. For a folder that is not shared yet, the user is asked to allow it. Hidden and secret files are left out.',
    inputSchema: { type: 'object', properties: { path: { type: 'string', description: 'Full path of a folder; ~ is the user\'s home folder.' }, depth: { type: 'number', minimum: 1, maximum: 4, description: 'How many levels down (default 1).' } } },
  },
  {
    name: 'read_file',
    description: 'Read a text file on the user\'s computer, e.g. ~/projects/shop/README.md, with line numbers. Use this, never a file:// page. If its folder is not shared yet, the user is asked to allow it. Long files come in parts: pass offset to go on.',
    inputSchema: { type: 'object', properties: { path: { type: 'string', description: 'Full path; ~ is the user\'s home folder.' }, offset: { type: 'number', description: 'First line, from 1.' }, limit: { type: 'number', description: 'Lines to read (default 1000).' } }, required: ['path'] },
  },
  {
    name: 'search_files',
    description: 'Find lines containing a text (case ignored, not a regex) in the files of a shared folder. node_modules and vendor are skipped.',
    inputSchema: { type: 'object', properties: { query: { type: 'string' }, path: { type: 'string', description: 'Full path of a folder; ~ is the user\'s home folder.' } }, required: ['query', 'path'] },
  },
  {
    name: 'edit_file',
    description: 'Change part of a text file on the user\'s computer: replaces old_text with new_text. Read the file first; old_text must match it exactly (without the line numbers) and occur once, unless replace_all is true. To add a line, replace a neighbouring line with itself plus the new one. The user sees the change and accepts or rejects it, now or later.',
    inputSchema: { type: 'object', properties: { path: { type: 'string', description: 'Full path; ~ is the user\'s home folder.' }, old_text: { type: 'string' }, new_text: { type: 'string', description: 'Empty to remove old_text.' }, replace_all: { type: 'boolean' } }, required: ['path', 'old_text', 'new_text'] },
  },
  {
    name: 'write_file',
    description: 'Create a text file on the user\'s computer (missing folders are made). For a file that exists use edit_file; overwrite: true replaces all of its content. The user sees the change and accepts or rejects it, now or later.',
    inputSchema: { type: 'object', properties: { path: { type: 'string', description: 'Full path; ~ is the user\'s home folder.' }, content: { type: 'string' }, overwrite: { type: 'boolean' } }, required: ['path', 'content'] },
  },
].map((t) => { const w = WRITES.has(t.name); return { ...t, annotations: { readOnlyHint: !w, destructiveHint: w, openWorldHint: false } }; });

// A folder to share: a real one, and never the whole disk, the home folder (or anything above it), or a hidden one.
export function sharedFolder(p) {
  const s = home(p);
  if (!path.isAbsolute(s)) throw new Error('give the full path of a folder');
  let real;
  try { real = fs.realpathSync(s); } catch { throw new Error(`no such folder: ${s}`); }
  if (!fs.statSync(real).isDirectory()) throw new Error(`not a folder: ${s}`);
  if (inside(real, fs.realpathSync(os.homedir())) || real === path.parse(real).root) throw new Error('that is your whole home folder or disk; share a project folder instead');
  if (real.split(path.sep).some((x) => x.startsWith('.'))) throw new Error('hidden folders cannot be shared');
  return real;
}

// The folder to offer the user when a web chat asks for something that isn't shared: the project (the nearest folder with
// .git) or else the folder itself. '' when there is nothing that may be shared.
export function folderToOffer(p, folders = [], write = false) {
  try {
    let at = path.resolve(home(p));
    while (write && !fs.existsSync(at) && path.dirname(at) !== at) at = path.dirname(at); // a file still to be made
    let dir = fs.realpathSync(at);
    const shared = folders.find((f) => inside(f, dir));
    if (shared) return shared; // never more than what is shared already
    if (!fs.statSync(dir).isDirectory()) dir = path.dirname(dir);
    const start = sharedFolder(dir);
    if (!inside(fs.realpathSync(os.homedir()), start)) return ''; // system folders: only the user can add those
    for (let d = start; ; d = path.dirname(d)) {
      try { sharedFolder(d); } catch { return start; } // reached the home folder
      if (fs.existsSync(path.join(d, '.git'))) return d;
    }
  } catch { return ''; }
}

// Is p the folder itself or below it?
function inside(folder, p) {
  const rel = path.relative(folder, p);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

// The real path (links followed) of something the web chat may read; throws otherwise.
export function allowedPath(folders, asked) {
  const p = home(asked);
  const no = () => Object.assign(new Error(`Not shared: ${p}. ${folders.length ? `Shared folders: ${folders.join(', ')}.` : 'The user has shared no folders.'} They can add one in the AgentBridge popup (Connect web).`), { notShared: true });
  if (!path.isAbsolute(p)) throw new Error('Use an absolute path.');
  // Asked for outside: the same answer whether it exists or not.
  let real;
  try { real = fs.realpathSync(String(p)); } catch { throw folders.some((f) => inside(f, path.resolve(String(p)))) ? new Error(`No such file: ${p}`) : no(); }
  const root = folders.find((f) => inside(f, real));
  if (!root) throw no();
  if (path.relative(root, real).split(path.sep).some((x) => x && refused(x))) throw new Error(`Refused: ${p} is hidden or usually holds passwords or keys. Web chats never get those.`);
  return real;
}

// The real path of a file the web chat may change or make; throws otherwise (notShared: the user can still allow it).
function writablePath(folders, asked) {
  const p = path.resolve(home(asked));
  if (!path.isAbsolute(home(asked))) throw new Error('Use an absolute path.');
  let at = p;
  const missing = [];
  while (!fs.existsSync(at)) {
    // A link to nowhere: writing would follow it to a place that was never checked.
    if (fs.lstatSync(at, { throwIfNoEntry: false })) throw new Error(`Refused: ${asked} is a broken link.`);
    if (path.dirname(at) === at) break;
    missing.unshift(path.basename(at));
    at = path.dirname(at);
  }
  const real = allowedPath(folders, at);
  if (missing.some(refused)) throw new Error(`Refused: ${asked} is hidden or usually holds passwords or keys. Web chats never get those.`);
  if (missing.length && !fs.statSync(real).isDirectory()) throw new Error(`Not a folder: ${real}`);
  if (!missing.length) {
    const st = fs.statSync(real);
    if (!st.isFile()) throw new Error('That is a folder, not a file.');
    if (st.nlink > 1) throw new Error('Refused: this file is shared with other places on the disk (hard links).');
  }
  return path.join(real, ...missing);
}

// The file as it was, kept for 30 days under ~/.agentbridge/backups/<time>/<its path>.
function keepBackup(real) {
  const root = path.join(process.env.AGENTBRIDGE_DATA || path.join(os.homedir(), '.agentbridge'), 'backups');
  const file = path.join(root, new Date().toISOString().replace(/[:.]/g, '-'), real.replace(/^([A-Za-z]):/, '$1'));
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.copyFileSync(real, file);
  for (const d of fs.readdirSync(root)) {
    const t = Date.parse(d.replace(/^(\d{4}-\d\d-\d\dT\d\d)-(\d\d)-(\d\d)-(\d+Z)$/, '$1:$2:$3.$4'));
    if (Date.now() - t > 30 * 24 * 3600 * 1000) fs.rmSync(path.join(root, d), { recursive: true, force: true });
  }
  return file;
}

// What a call would do, without doing it: { real, root, before (null: a new file), after, note }. Throws when it can't be done.
export async function planChange(folders, tool, args) {
  const { path: p } = args;
  const real = writablePath(folders, p);
  const root = folders.find((f) => inside(f, real));
  const there = fs.existsSync(real);
  let before = null;
  if (there) {
    before = await readText(real);
    if (!Buffer.from(before).equals(fs.readFileSync(real))) throw new Error('Not a UTF-8 text file, so it was left alone.');
  }
  if (tool === 'write_file') {
    if (typeof args.content !== 'string') throw new Error('content is required.');
    if (Buffer.byteLength(args.content) > MAX_FILE) throw new Error('Too big (2 MB at most).');
    if (there && !args.overwrite) throw new Error('This file exists. Use edit_file to change part of it, or overwrite: true to replace everything in it.');
    if (before === args.content) throw new Error('The file already has exactly this content; nothing to change.');
    return { real, root, before, after: args.content, note: there ? `Replaced ${real}.` : `Created ${real}` };
  }
  const { old_text: from, new_text: to, replace_all: all } = args;
  if (!there) throw new Error(`No such file: ${p}. Use write_file to create it.`);
  if (typeof from !== 'string' || !from || typeof to !== 'string') throw new Error('old_text and new_text are required.');
  const nl = (s) => (before.includes('\r\n') ? s.replace(/\r?\n/g, '\r\n') : s); // keep the file's own line ends
  const parts = before.split(nl(from));
  const n = parts.length - 1;
  if (!n) throw new Error('old_text is not in the file. Read it again and copy the text exactly, without line numbers.');
  if (n > 1 && !all) throw new Error(`old_text occurs ${n} times. Give more of the text around it, or replace_all: true.`);
  const after = parts.join(nl(to));
  if (after === before) throw new Error('old_text and new_text are the same; nothing to change.');
  const line = parts[0].split('\n').length;
  const now = after.split(/\r?\n/).slice(Math.max(0, line - 3), line + to.split('\n').length + 2).map((l, i) => `${Math.max(1, line - 2) + i}\t${l.slice(0, 300)}`).slice(0, 40).join('\n');
  return { real, root, before, after, note: `Changed ${real} (${n} place${n === 1 ? '' : 's'}). It now reads:\n${now}` };
}

// The file must still be what the user saw, and still be allowed (the folder may have been removed since).
function unchanged(folders, real, expected) {
  if (writablePath(folders, real) !== real) throw new Error('the file has moved.');
  const now = fs.existsSync(real) ? fs.readFileSync(real, 'utf8') : null;
  if (now !== expected) throw new Error('the file has changed in the meantime. Read it again.');
}
export function applyChange(folders, { real, before, after, note }) {
  unchanged(folders, real, before);
  if (before === null) {
    fs.mkdirSync(path.dirname(real), { recursive: true });
    fs.writeFileSync(real, after, { flag: 'wx' });
    return note;
  }
  const kept = keepBackup(real);
  fs.writeFileSync(real, after);
  return `${note}\nThe version before is kept in ${kept}`;
}
// The user's Undo. Only while the file is still exactly as the change left it; a new file is deleted again.
export function undoChange(folders, { real, before, after }) {
  unchanged(folders, real, after);
  keepBackup(real);
  if (before === null) fs.rmSync(real);
  else fs.writeFileSync(real, before);
}

async function* walk(dir, depth) {
  let list;
  try { list = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return; }
  for (const e of list.sort((a, b) => a.name.localeCompare(b.name))) {
    if (refused(e.name) || !(e.isFile() || e.isDirectory())) continue; // links are not followed
    const full = path.join(dir, e.name);
    yield { full, dir: e.isDirectory() };
    if (e.isDirectory() && depth > 1 && !SKIP.has(e.name)) yield* walk(full, depth - 1);
  }
}

async function readText(real) {
  const st = await fs.promises.stat(real);
  if (!st.isFile()) throw new Error('Not a file. Use list_files for folders.');
  if (st.size > MAX_FILE) throw new Error(`Too big: ${Math.round(st.size / 1024)} KB (2 MB at most).`);
  const buf = await fs.promises.readFile(real);
  if (buf.subarray(0, 8000).includes(0)) throw new Error('Not a text file.');
  return buf.toString('utf8');
}

export async function listFiles(folders, { path: p, depth }) {
  if (!p) return folders.length ? `Shared folders:\n${folders.join('\n')}` : 'No folder is shared yet. Call this with the path of the folder the user means (~ is their home folder); they are then asked to allow it.';
  const real = allowedPath(folders, p);
  if (!fs.statSync(real).isDirectory()) throw new Error('Not a folder. Use read_file.');
  const out = [];
  for await (const e of walk(real, Math.min(4, Math.max(1, Number(depth) || 1)))) {
    if (out.length >= 1000) { out.push('[more not shown; list a folder further down]'); break; }
    out.push(path.relative(real, e.full) + (e.dir ? path.sep : ''));
  }
  return `${real}\n${out.join('\n') || '(empty)'}`;
}

export async function readFile(folders, { path: p, offset, limit }) {
  const lines = (await readText(allowedPath(folders, p))).split(/\r?\n/);
  const from = Math.max(1, Math.floor(Number(offset) || 1));
  const max = Math.max(1, Math.floor(Number(limit) || 1000));
  const out = [];
  let size = 0;
  let i = from;
  for (; i <= lines.length && out.length < max && size < MAX_CHARS; i++) {
    const l = `${i}\t${lines[i - 1].slice(0, 5000)}`;
    size += l.length;
    out.push(l);
  }
  return out.join('\n') + (i <= lines.length ? `\n[lines ${from}-${i - 1} of ${lines.length}; go on with offset ${i}]` : '');
}

export async function searchFiles(folders, { query, path: p }) {
  const q = String(query || '').toLowerCase();
  if (!q) throw new Error('query is required.');
  const real = allowedPath(folders, p);
  const until = Date.now() + 15000;
  const out = [];
  let note = '';
  for await (const e of walk(real, 30)) {
    if (Date.now() > until || out.length >= 200) { note = '\n[stopped early; search a folder further down or a longer text]'; break; }
    if (e.dir) continue;
    let text;
    try { text = await readText(e.full); } catch { continue; }
    if (!text.toLowerCase().includes(q)) continue;
    text.split(/\r?\n/).forEach((l, n) => { if (out.length < 200 && l.toLowerCase().includes(q)) out.push(`${e.full}:${n + 1}: ${l.trim().slice(0, 300)}`); });
  }
  return (out.join('\n') || 'Nothing found.') + note;
}
