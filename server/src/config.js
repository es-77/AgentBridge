// Paths and secrets, all resolved relative to this folder so the project can be moved.
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';

export const SERVER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const PROJECT_DIR = path.resolve(SERVER_DIR, '..');
export const PORT = Number(process.env.BRIDGE_PORT) || 8765;
// The extension's ID is fixed by the "key" in extension/manifest.json, so the hub can trust it without a login.
export const EXTENSION_IDS = ['dmehgchfmkfakmcdiadkakfifmmjojjc', ...(process.env.BRIDGE_EXTENSION_IDS || '').split(',').map((s) => s.trim()).filter(Boolean)];
// One token per user, not per folder: a second copy of the project must be able to talk to the server that already runs.
export const TOKEN_FILE = path.join(os.homedir(), '.agentbridge', 'token');
const OLD_TOKEN_FILE = path.join(SERVER_DIR, '.bridge-token'); // where it was before; taken over the first time
// Which Chrome each Claude session chose, so a restarted server keeps using it (git-ignored).
export const CHOICE_FILE = path.join(SERVER_DIR, '.browser-choice.json');

// Remote access (src/remote/). The phone side is the only port the tunnel exposes; the admin side (wrappers,
// hooks, the extension popup) stays on this machine. State (link secret, approved devices) is git-ignored.
export const REMOTE_PORT = Number(process.env.BRIDGE_REMOTE_PORT) || PORT + 1; // 8766: the only port the tunnel exposes
export const REMOTE_ADMIN_PORT = Number(process.env.BRIDGE_REMOTE_ADMIN_PORT) || PORT + 2; // 8767: this computer only (popup, CLI, hooks)
export const REMOTE_FILE = process.env.BRIDGE_REMOTE_FILE || path.join(SERVER_DIR, '.remote.json');
// The installable phone app (a PWA, under app/; the site's root is the landing page), served from a fixed address so it can be added to the Home Screen once and get
// notifications, even when the tunnel's address changes. The page is only the app's code (GitHub Pages, built from
// server/src/remote/web by .github/workflows/pages.yml); each phone connects to its own computer's tunnel, whose
// address and secret travel in the link's #fragment and never reach GitHub. A fork sets its own Pages address here.
// BRIDGE_REMOTE_APP=off: the phone opens the page the tunnel itself serves (no Home Screen app, no notifications).
const APP_ENV = process.env.BRIDGE_REMOTE_APP;
export const REMOTE_APP_URL = APP_ENV === 'off' ? '' : (APP_ENV || 'https://es-77.github.io/AgentBridge/app/').replace(/\/?$/, '/');

// Raised when the service (src/remote/daemon.js) changes: `bridge web on` and setup replace an older one that still runs.
export const SERVICE_VERSION = 8; // extension/settings.js SERVICE says the same

export function getToken() {
  if (process.env.BRIDGE_TOKEN) return process.env.BRIDGE_TOKEN.trim();
  try {
    return fs.readFileSync(TOKEN_FILE, 'utf8').trim();
  } catch {
    let token = '';
    try { token = fs.readFileSync(OLD_TOKEN_FILE, 'utf8').trim(); } catch {}
    token ||= crypto.randomBytes(24).toString('base64url');
    try {
      fs.mkdirSync(path.dirname(TOKEN_FILE), { recursive: true, mode: 0o700 });
      fs.writeFileSync(TOKEN_FILE, token + '\n', { mode: 0o600, flag: 'wx' });
      return token;
    } catch {
      return fs.readFileSync(TOKEN_FILE, 'utf8').trim(); // another process created it first
    }
  }
}
