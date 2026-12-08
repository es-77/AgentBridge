// Paths and secrets, all resolved relative to this folder so the project can be moved.
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';

export const SERVER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const PROJECT_DIR = path.resolve(SERVER_DIR, '..');
export const PORT = Number(process.env.BRIDGE_PORT) || 8765;
// The extension's ID is fixed by the "key" in extension/manifest.json, so the hub can trust it without a login.
export const EXTENSION_IDS = ['dmehgchfmkfakmcdiadkakfifmmjojjc', ...(process.env.BRIDGE_EXTENSION_IDS || '').split(',').map((s) => s.trim()).filter(Boolean)];
export const TOKEN_FILE = path.join(SERVER_DIR, '.bridge-token');
// Which Chrome each Claude session chose, so a restarted server keeps using it (git-ignored).
export const CHOICE_FILE = path.join(SERVER_DIR, '.browser-choice.json');

export function getToken() {
  if (process.env.BRIDGE_TOKEN) return process.env.BRIDGE_TOKEN.trim();
  try {
    return fs.readFileSync(TOKEN_FILE, 'utf8').trim();
  } catch {
    const token = crypto.randomBytes(24).toString('base64url');
    try {
      fs.writeFileSync(TOKEN_FILE, token + '\n', { mode: 0o600, flag: 'wx' });
      return token;
    } catch {
      return fs.readFileSync(TOKEN_FILE, 'utf8').trim(); // another process created it first
    }
  }
}
