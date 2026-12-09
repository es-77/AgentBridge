// Reads a Claude Code session's transcript (~/.claude/projects/<folder>/<session id>.jsonl) into a short chat:
// your prompts and Claude's text replies, without tool calls, tool output, thinking or system notes. Only the end
// of the file is read (transcripts grow to tens of MB), so the oldest part of a long session is left out.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TAIL_BYTES = 6 * 1024 * 1024;
const MAX_TEXT = 6000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const projectsDir = () => path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');

// The transcript of a session id, if this machine has one.
export function findTranscript(sessionId) {
  if (!UUID.test(String(sessionId))) return '';
  const root = projectsDir();
  try {
    for (const d of fs.readdirSync(root)) {
      const f = path.join(root, d, `${sessionId}.jsonl`);
      if (fs.existsSync(f)) return f;
    }
  } catch {}
  return '';
}

// Only files inside Claude's projects folder are ever read, whatever a hook says.
export function safeTranscript(file) {
  const f = path.resolve(String(file || ''));
  return f.startsWith(projectsDir() + path.sep) && f.endsWith('.jsonl') && fs.existsSync(f) ? f : '';
}

const textOf = (content) => (typeof content === 'string' ? content
  : Array.isArray(content) ? content.filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n') : '');
// Text Claude Code puts in the user's turn that the user didn't type.
const NOISE = /^\s*(<(command-|local-command|system-reminder|bash-|task-notification|user-prompt-submit-hook|ide_)|Caveat: The messages below)/;

export function readTranscript(file, max = 80) {
  let text = '';
  let partial = false;
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const size = fs.fstatSync(fd).size;
      const start = Math.max(0, size - TAIL_BYTES);
      const buf = Buffer.alloc(size - start);
      fs.readSync(fd, buf, 0, buf.length, start);
      text = buf.toString('utf8');
      partial = start > 0;
    } finally { fs.closeSync(fd); }
  } catch { return { items: [], title: '', cwd: '' }; }
  const lines = text.split('\n');
  if (partial) lines.shift(); // cut mid-line
  const items = [];
  let title = '';
  let cwd = '';
  let lastAssistant = null; // one reply can be split over several lines with the same message id
  for (const line of lines) {
    if (!line || line[0] !== '{') continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (e.type === 'ai-title' && e.aiTitle) title = String(e.aiTitle);
    else if (e.type === 'custom-title' && e.customTitle) title = String(e.customTitle);
    if (e.cwd) cwd = e.cwd;
    if (e.isSidechain) continue;
    const at = Date.parse(e.timestamp) || 0;
    if (e.type === 'user' && !e.isMeta) {
      const t = textOf(e.message?.content).trim();
      if (!t || NOISE.test(t)) continue;
      if (/^\[Request interrupted by user/.test(t)) items.push({ role: 'system', text: 'Interrupted', at });
      else items.push({ role: 'you', text: t.slice(0, MAX_TEXT), at });
      lastAssistant = null;
    } else if (e.type === 'assistant') {
      const t = textOf(e.message?.content).trim();
      if (!t) continue;
      const id = e.message?.id;
      if (lastAssistant && id && lastAssistant.mid === id) lastAssistant.text = `${lastAssistant.text}\n\n${t}`.slice(0, MAX_TEXT);
      else { lastAssistant = { role: 'agent', text: t.slice(0, MAX_TEXT), at, mid: id }; items.push(lastAssistant); }
    }
  }
  return { items: items.slice(-max).map(({ mid, ...i }) => i), title, cwd };
}
