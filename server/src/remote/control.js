// Talking to the local remote service, and starting it in the background when needed. Used by the `bridge` command,
// by `bridge run`, and by the hub (so the popup's Remote switch works with no command at all).
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { REMOTE_ADMIN_PORT, REMOTE_FILE, getToken } from '../config.js';

const DAEMON = path.join(path.dirname(fileURLToPath(import.meta.url)), 'daemon.js');
const ADMIN = `http://127.0.0.1:${REMOTE_ADMIN_PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function admin(method, route, body) {
  const res = await fetch(ADMIN + route, {
    method, headers: { 'content-type': 'application/json', 'x-bridge-token': getToken() },
    body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(3000),
  });
  if (!res.ok) throw new Error(`${route}: ${res.status} ${(await res.json().catch(() => ({}))).error || ''}`.trim());
  return res.json();
}

// Start the remote service in the background if it isn't running (it stays local-only until remote access is on).
// enable: also turn remote access on (the popup's switch, when the service wasn't running yet).
export async function ensureDaemon({ enable = false } = {}) {
  try {
    const st = await admin('GET', '/status');
    return enable && !st.enabled ? await admin('POST', '/enable', { on: true }) : st;
  } catch {}
  const env = { ...process.env, ...(enable ? { BRIDGE_REMOTE_ENABLE: '1' } : {}) };
  const child = spawn(process.execPath, [DAEMON], { detached: true, stdio: 'ignore', env });
  child.unref();
  for (let i = 0; i < 40; i++) {
    await sleep(100);
    try { return await admin('GET', '/status'); } catch {}
  }
  throw new Error('the remote service did not start');
}

// Was remote access left on (it survives restarts until it is turned off)?
export function remoteWasOn() {
  try { return JSON.parse(fs.readFileSync(REMOTE_FILE, 'utf8')).enabled === true; } catch { return false; }
}
