// Reading this computer's files from a web chat: read only, and only inside folders the user added in the popup or with
// `bridge web folder add`. Hidden files (.env, .git, .ssh) and files that usually hold passwords or keys are refused.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SECRET = /\.(pem|key|p12|pfx|keystore|jks|kdbx|ovpn|ppk)$|^id_(rsa|ed25519|ecdsa|dsa)|^(credentials?|secrets?)(\.|$)|^service-account.*\.json$|^wp-config\.php$|^auth\.json$/i;
const SKIP = new Set(['node_modules', 'vendor']); // not searched or listed below, but readable when asked for
const refused = (name) => name.startsWith('.') || SECRET.test(name);
const MAX_FILE = 2 * 1024 * 1024;
const MAX_CHARS = 60000;

const home = (p) => String(p || '').trim().replace(/^~(?=$|[\\/])/, os.homedir());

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
].map((t) => ({ ...t, annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false } }));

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
export function folderToOffer(p) {
  try {
    let dir = fs.realpathSync(home(p));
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
