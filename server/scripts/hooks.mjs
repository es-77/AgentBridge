// Adds (or removes) the hooks that tell AgentBridge exactly when an agent session is working, finished (your
// turn) or asking for permission, so each tab group's status is exact and the desktop notifications fire.
//   npm run hooks -- install   [--agent claude|codex|gemini|cursor]   (default: claude)
//   npm run hooks -- uninstall [--agent ...]
//   npm run hooks -- status    [--agent ...]   (no --agent: every agent)
// A backup of the agent's file is written next to it first. Only entries whose command runs this project's
// src/hook.js are touched; everything else is left as it is.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HOOK = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/hook.js');
const home = os.homedir();
// The node to run the hook with. A version-free path where there is one (Homebrew's /opt/homebrew/bin/node rather
// than .../Cellar/node/25.9.0/bin/node), so the hooks keep working after Node is upgraded.
const NODE = (() => {
  const real = (f) => { try { return fs.realpathSync(f); } catch { return ''; } };
  const versioned = /Cellar|\.nvm|fnm|volta|\/v?\d+\.\d+\.\d+/i;
  if (!versioned.test(process.execPath)) return process.execPath;
  const mine = real(process.execPath);
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    const f = path.join(dir, process.platform === 'win32' ? 'node.exe' : 'node');
    if (dir && real(f) === mine && !versioned.test(f)) return f;
  }
  return process.execPath;
})();

// Claude Code, Codex and Gemini CLI share one shape: { hooks: { Event: [ { matcher?, hooks: [ {type, command} ] } ] } }.
// Cursor: { version: 1, hooks: { event: [ { command } ] } }.
const AGENTS = {
  claude: {
    file: process.env.CLAUDE_SETTINGS_FILE || path.join(home, '.claude', 'settings.json'), shape: 'nested',
    // PostToolUse hands a phone message to Claude mid-task (remote access); it returns at once when there is none.
    events: { UserPromptSubmit: 'prompt', Stop: 'stop', Notification: 'notification', PostToolUse: 'tool' },
    // The Stop hook may wait for your phone while remote access is on (src/hook.js holds up to just under this).
    timeouts: { Stop: 4 * 3600 },
    note: 'They apply to Claude Code sessions started from now on.',
  },
  codex: {
    file: process.env.CODEX_HOOKS_FILE || path.join(process.env.CODEX_HOME || path.join(home, '.codex'), 'hooks.json'), shape: 'nested',
    events: { UserPromptSubmit: 'prompt', Stop: 'stop', PermissionRequest: 'ask' },
    note: 'Codex runs a new hook only after you trust it: open /hooks in Codex and trust the three AgentBridge hooks.',
  },
  gemini: {
    file: process.env.GEMINI_SETTINGS_FILE || path.join(home, '.gemini', 'settings.json'), shape: 'nested', matcher: '*', timeout: 5000, // ms in Gemini
    events: { BeforeAgent: 'prompt', AfterAgent: 'stop', Notification: 'notification' },
    note: 'They apply to Gemini CLI sessions started from now on (hooks need Gemini CLI 0.26 or later).',
  },
  cursor: {
    file: process.env.CURSOR_HOOKS_FILE || path.join(home, '.cursor', 'hooks.json'), shape: 'flat',
    events: { beforeSubmitPrompt: 'prompt', afterAgentResponse: 'stop', stop: 'stop' },
    note: 'Restart Cursor (or reload the window) so it picks them up.',
  },
};

// The folder may still have the project's old name, chrome-bridge.
const ours = (h) => typeof h?.command === 'string' && /(chrome-bridge|agent-?bridge)/i.test(h.command) && h.command.includes('hook.js');
const args = process.argv.slice(2);
const ai = args.indexOf('--agent');
const cmd = args.find((a, i) => !a.startsWith('--') && !(ai >= 0 && i === ai + 1)) || 'status';
const only = ai >= 0 ? args[ai + 1] : null;
if (only && !AGENTS[only]) { console.error(`Unknown agent "${only}". Use one of: ${Object.keys(AGENTS).join(', ')}`); process.exit(1); }
if (!['install', 'uninstall', 'status'].includes(cmd)) { console.error('Use: install | uninstall | status [--agent claude|codex|gemini|cursor]'); process.exit(1); }

function read(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {
    if (e.code === 'ENOENT') return {};
    throw new Error(`Could not read ${file}: ${e.message}`);
  }
}

function strip(a, hooks) {
  for (const ev of Object.keys(hooks)) {
    if (!Array.isArray(hooks[ev])) continue;
    hooks[ev] = a.shape === 'flat'
      ? hooks[ev].filter((h) => !ours(h))
      : hooks[ev].map((g) => ({ ...g, hooks: (g.hooks || []).filter((h) => !ours(h)) })).filter((g) => g.hooks.length);
    if (!hooks[ev].length) delete hooks[ev];
  }
}

const installed = (a, hooks) => Object.keys(a.events).filter((ev) => (hooks[ev] || [])
  .some((g) => (a.shape === 'flat' ? ours(g) : (g.hooks || []).some(ours))));

for (const [name, a] of Object.entries(AGENTS)) {
  if (only ? name !== only : cmd !== 'status' && name !== 'claude') continue;
  const settings = read(a.file);
  const hooks = settings.hooks || {};
  if (cmd === 'status') {
    const have = installed(a, hooks);
    console.log(`${name.padEnd(7)} ${have.length ? `installed for ${have.join(', ')}` : 'not installed'} (${a.file})`);
    continue;
  }
  if (fs.existsSync(a.file)) fs.copyFileSync(a.file, `${a.file}.bak-agentbridge`);
  strip(a, hooks);
  if (cmd === 'install') {
    const agentArg = name === 'claude' ? '' : ` --agent ${name}`;
    for (const [ev, arg] of Object.entries(a.events)) {
      // Forward slashes on Windows: the command runs in Git Bash or cmd, and both take C:/… paths, while a backslash
      // would be an escape character in bash.
      const slash = (f) => (process.platform === 'win32' ? f.replace(/\\/g, '/') : f);
      const command = `"${slash(NODE)}" "${slash(HOOK)}" ${arg}${agentArg}`;
      if (a.shape === 'flat') (hooks[ev] ||= []).push({ command });
      else (hooks[ev] ||= []).push({ ...(a.matcher ? { matcher: a.matcher } : {}), hooks: [{ type: 'command', command, timeout: a.timeouts?.[ev] || a.timeout || 5 }] });
    }
  }
  if (a.shape === 'flat') settings.version ??= 1;
  if (Object.keys(hooks).length) settings.hooks = hooks; else delete settings.hooks;
  fs.mkdirSync(path.dirname(a.file), { recursive: true });
  fs.writeFileSync(a.file, JSON.stringify(settings, null, 2) + '\n');
  console.log(cmd === 'install'
    ? `Added the AgentBridge hooks for ${name} to ${a.file} (backup: ${a.file}.bak-agentbridge). ${a.note}`
    : `Removed the AgentBridge hooks for ${name} from ${a.file}.`);
}
