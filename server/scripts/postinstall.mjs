// node-pty 1.1.0 ships its macOS spawn-helper without the execute bit, so every spawn fails with
// "posix_spawnp failed". Put the bit back after each npm install. Harmless everywhere else.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const pre = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../node_modules/node-pty/prebuilds');
if (fs.existsSync(pre)) {
  for (const dir of fs.readdirSync(pre)) {
    const helper = path.join(pre, dir, 'spawn-helper');
    if (fs.existsSync(helper)) fs.chmodSync(helper, 0o755);
  }
}
