// Adds (or removes) the Claude Code hooks that tell Chrome Bridge exactly when a Claude session is working, idle
// or asking you something, so each tab group's status icon is exact instead of guessed.
//   npm run hooks -- install     add them to ~/.claude/settings.json (a backup is written next to it first)
//   npm run hooks -- uninstall   remove them again
//   npm run hooks -- status      show whether they are installed
// Only entries whose command runs this project's src/hook.js are touched; everything else is left as it is.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HOOK = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/hook.js');
const FILE = process.env.CLAUDE_SETTINGS_FILE || path.join(os.homedir(), '.claude', 'settings.json');
const EVENTS = { UserPromptSubmit: 'prompt', Stop: 'stop', Notification: 'notification' };
const ours = (h) => typeof h?.command === 'string' && h.command.includes('chrome-bridge') && h.command.includes('hook.js');

const cmd = process.argv[2] || 'status';
let settings = {};
try { settings = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw new Error(`Could not read ${FILE}: ${e.message}`); }
const hooks = settings.hooks || {};

function strip() {
  for (const ev of Object.keys(hooks)) {
    hooks[ev] = (hooks[ev] || []).map((g) => ({ ...g, hooks: (g.hooks || []).filter((h) => !ours(h)) })).filter((g) => g.hooks.length);
    if (!hooks[ev].length) delete hooks[ev];
  }
}

if (cmd === 'status') {
  const have = Object.keys(EVENTS).filter((ev) => (hooks[ev] || []).some((g) => (g.hooks || []).some(ours)));
  console.log(have.length ? `Installed for: ${have.join(', ')} (${FILE})` : `Not installed (${FILE})`);
  process.exit(0);
}
if (cmd !== 'install' && cmd !== 'uninstall') { console.error('Use: install | uninstall | status'); process.exit(1); }

if (fs.existsSync(FILE)) fs.copyFileSync(FILE, `${FILE}.bak-chrome-bridge`);
strip();
if (cmd === 'install') {
  for (const [ev, arg] of Object.entries(EVENTS)) {
    (hooks[ev] ||= []).push({ hooks: [{ type: 'command', command: `"${process.execPath}" "${HOOK}" ${arg}`, timeout: 5 }] });
  }
}
if (Object.keys(hooks).length) settings.hooks = hooks; else delete settings.hooks;
fs.mkdirSync(path.dirname(FILE), { recursive: true });
fs.writeFileSync(FILE, JSON.stringify(settings, null, 2) + '\n');
console.log(cmd === 'install'
  ? `Added the Chrome Bridge hooks to ${FILE} (backup: ${FILE}.bak-chrome-bridge). They apply to Claude Code sessions started from now on.`
  : `Removed the Chrome Bridge hooks from ${FILE}.`);
