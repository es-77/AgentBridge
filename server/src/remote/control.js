// Talking to the local remote service, and starting it in the background when needed. Used by the `bridge` command,
// by `bridge run`, and by the hub (so the popup's Remote switch works with no command at all).
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { REMOTE_ADMIN_PORT, REMOTE_FILE, SERVICE_VERSION, getToken } from '../config.js';

const DAEMON = path.join(path.dirname(fileURLToPath(import.meta.url)), 'daemon.js');
const ADMIN = `http://127.0.0.1:${REMOTE_ADMIN_PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function admin(method, route, body) {
  const res = await fetch(ADMIN + route, {
    method, headers: { 'content-type': 'application/json', 'x-bridge-token': getToken() },
    body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(3000),
  });
  if (!res.ok) throw Object.assign(new Error(`${route}: ${res.status} ${(await res.json().catch(() => ({}))).error || ''}`.trim()), { status: res.status });
  return res.json();
}

// Another copy of the project runs the service with a token of its own (copies from before the token was shared).
function otherCopy() {
  let dir = '';
  try {
    const all = execFileSync('ps', ['-eo', 'args'], { encoding: 'utf8' }).split('\n');
    dir = all.map((l) => /(\/\S.*)\/server\/src\/remote\/daemon\.js$/.exec(l.replace(/^\S+ /, ''))?.[1]).find(Boolean) || '';
  } catch {} // no ps on Windows
  return new Error(`another copy of AgentBridge is already running${dir ? ` from ${dir}` : ''}. Stop it, then run this again:\n  node "${path.join(dir || '<that folder>', 'server', 'src', 'cli.js')}" remote stop`);
}

// Start the remote service in the background if it isn't running (it stays local-only until something is turned on).
// enable: also turn remote access (the phone) on. web: also turn the web connector on. These are the popup's switches.
export async function ensureDaemon({ enable = false, web = false } = {}) {
  let st = null;
  try { st = await admin('GET', '/status'); } catch (e) { if (e.status === 403) throw otherCopy(); }
  if (st && web && (st.version || 1) < SERVICE_VERSION) { // an older service still runs: replace it (it keeps its settings)
    await admin('POST', '/stop').catch(() => {});
    for (let i = 0; i < 30 && st; i++) { await sleep(100); try { await admin('GET', '/status'); } catch { st = null; } }
  }
  if (!st) {
    const child = spawn(process.execPath, [DAEMON], { detached: true, stdio: 'ignore', env: process.env });
    child.unref();
    for (let i = 0; i < 40 && !st; i++) {
      await sleep(100);
      try { st = await admin('GET', '/status'); } catch {}
    }
    if (!st) throw new Error('the remote service did not start');
  }
  if (enable && !st.enabled) st = await admin('POST', '/enable', { on: true });
  if (web && !st.web.enabled) st = await admin('POST', '/web/enable', { on: true });
  return st;
}

// Was remote access or the web connector left on (they survive restarts until turned off)?
export function remoteWasOn() {
  try { const s = JSON.parse(fs.readFileSync(REMOTE_FILE, 'utf8')); return s.enabled === true || s.web?.enabled === true; } catch { return false; }
}
