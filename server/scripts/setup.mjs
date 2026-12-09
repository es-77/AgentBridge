// One-step setup: puts everything in place for Chrome Bridge on this computer, so nothing has to be edited by hand.
//   ./setup.sh               (from the repo root; installs the server's packages first)
//   npm run setup            (from server/, after npm install)
// Flags: --yes  also set up every other agent found (Cursor, Codex, Gemini CLI, Qoder) and install cloudflared
//               without asking · --no-others  only Claude Code · --no-open  don't open chrome://extensions
// Safe to run again: whatever is already right is left alone. Each config file it changes gets a backup next to it
// (<file>.bak-chrome-bridge), and only Chrome Bridge's own entries are added or updated.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const SERVER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = path.resolve(SERVER, '..');
const INDEX = path.join(SERVER, 'src', 'index.js');
const EXTENSION = path.join(ROOT, 'extension');
const home = os.homedir();
const args = new Set(process.argv.slice(2));
const YES = args.has('--yes') || args.has('-y');
const interactive = process.stdin.isTTY && process.stdout.isTTY && !YES;

const ok = (m) => console.log(`  \x1b[32m✓\x1b[0m ${m}`);
const skip = (m) => console.log(`  \x1b[2m–\x1b[0m ${m}`);
const warn = (m) => console.log(`  \x1b[33m!\x1b[0m ${m}`);
const title = (m) => console.log(`\n\x1b[1m${m}\x1b[0m`);
const run = (cmd, a, opts = {}) => spawnSync(cmd, a, { encoding: 'utf8', ...opts });
const has = (cmd) => run(process.platform === 'win32' ? 'where' : 'which', [cmd]).status === 0;
let rl;
async function ask(q, dflt = false) {
  if (YES) return true;
  if (!interactive) return dflt;
  rl ??= readline.createInterface({ input: process.stdin, output: process.stdout });
  const a = (await rl.question(`  ? ${q} ${dflt ? '[Y/n]' : '[y/N]'} `)).trim().toLowerCase();
  return a ? a.startsWith('y') : dflt;
}
function backup(file) {
  if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.bak-chrome-bridge`);
}
// Adds or updates mcpServers["chrome-bridge"] in a JSON config, keeping everything else.
function jsonServer(file, entry) {
  let cfg = {};
  if (fs.existsSync(file)) {
    try { cfg = JSON.parse(fs.readFileSync(file, 'utf8') || '{}'); } catch { return `can't read ${file} (not plain JSON), so it was left alone. Add the entry from docs/SETUP.md by hand`; }
  }
  if (JSON.stringify(cfg.mcpServers?.['chrome-bridge']) === JSON.stringify(entry)) return 'same';
  backup(file);
  cfg.mcpServers = { ...(cfg.mcpServers || {}), 'chrome-bridge': entry };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + '\n');
  return 'written';
}
const hooks = (agent) => {
  const r = run(process.execPath, [path.join(SERVER, 'scripts', 'hooks.mjs'), 'install', '--agent', agent]);
  return r.status === 0 ? ok(`hooks for ${agent} (exact status, "your turn" notifications${agent === 'claude' ? ', phone messages' : ''})`)
    : warn(`hooks for ${agent} failed: ${(r.stderr || r.stdout).trim()}`);
};

console.log(`\x1b[1mChrome Bridge setup\x1b[0m  ${ROOT}`);

// ------------------------------------------------------------------ 1. the server
title('1. Server');
const [major] = process.versions.node.split('.').map(Number);
if (major < 18) { warn(`Node ${process.versions.node} is too old: Chrome Bridge needs Node 18 or newer`); process.exit(1); }
if (!fs.existsSync(path.join(SERVER, 'node_modules', '@modelcontextprotocol'))) {
  console.log('  installing packages…');
  const r = run('npm', ['install', '--no-fund', '--no-audit'], { cwd: SERVER, stdio: 'inherit', shell: process.platform === 'win32' });
  if (r.status !== 0) { warn('npm install failed; fix that and run setup again'); process.exit(1); }
}
ok(`packages installed (Node ${process.versions.node})`);

// ------------------------------------------------------------------ 2. Claude Code
title('2. Claude Code');
if (has('claude')) {
  const got = run('claude', ['mcp', 'get', 'chrome-bridge']);
  const registered = got.status === 0;
  if (registered && got.stdout.includes(INDEX)) ok('MCP server registered (all your projects)');
  else {
    if (registered) run('claude', ['mcp', 'remove', 'chrome-bridge', '-s', 'user']); // an older copy, somewhere else
    const add = run('claude', ['mcp', 'add', 'chrome-bridge', '-s', 'user', '--', 'node', INDEX]);
    if (add.status === 0) ok(`MCP server ${registered ? 're-pointed to this folder' : 'registered'} (all your projects)`);
    else warn(`couldn't register the MCP server: ${(add.stderr || add.stdout).trim()}\n    Run: claude mcp add chrome-bridge -s user -- node "${INDEX}"`);
  }
} else if (fs.existsSync(path.join(home, '.claude'))) {
  warn(`the claude command isn't on PATH. Register the server with:\n    claude mcp add chrome-bridge -s user -- node "${INDEX}"`);
} else skip('Claude Code not found');
if (fs.existsSync(path.join(home, '.claude'))) {
  hooks('claude');
  const cmdFile = path.join(home, '.claude', 'commands', 'bridge.md');
  const ours = fs.readFileSync(path.join(ROOT, 'commands', 'bridge.md'), 'utf8');
  const theirs = fs.existsSync(cmdFile) ? fs.readFileSync(cmdFile, 'utf8') : null;
  if (theirs === ours) ok('/bridge command');
  else if (theirs && !theirs.includes('chrome-bridge')) skip(`/bridge command: ${cmdFile} is someone else's command, left alone`);
  else { fs.mkdirSync(path.dirname(cmdFile), { recursive: true }); fs.writeFileSync(cmdFile, ours); ok('/bridge command (e.g. /bridge open wikipedia.org and search for Lahore)'); }
}

// ------------------------------------------------------------------ 3. other agents found on this computer
title('3. Other agents');
const entry = (agent, extra = {}) => ({ command: 'node', args: [INDEX], env: { BRIDGE_AGENT: agent, ...(extra.env || {}) }, ...(extra.top || {}) });
const OTHERS = [
  { name: 'Cursor', dir: '.cursor', agent: 'cursor', hooks: true,
    apply: () => jsonServer(path.join(home, '.cursor', 'mcp.json'), entry('cursor', { env: { BRIDGE_WORKSPACE: '${workspaceFolder}' } })) },
  { name: 'Gemini CLI', dir: '.gemini', agent: 'gemini', hooks: true,
    apply: () => jsonServer(path.join(home, '.gemini', 'settings.json'), entry('gemini', { top: { timeout: 1900000 } })) },
  { name: 'Qoder CLI', dir: '.qoder', agent: 'qoder', hooks: false,
    apply: () => jsonServer(path.join(home, '.qoder', 'settings.json'), entry('qoder')) },
  { name: 'Codex', dir: '.codex', agent: 'codex', hooks: true, apply: codexServer },
];
function codexServer() {
  const file = path.join(home, '.codex', 'config.toml');
  let toml = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const block = `[mcp_servers.chrome-bridge]\ncommand = "node"\nargs = [${JSON.stringify(INDEX)}]\nenv = { BRIDGE_AGENT = "codex" }\n`
    + 'tool_timeout_sec = 1900   # wait_for_user can wait for you for up to 30 minutes\n';
  const table = /^\[mcp_servers\.(?:chrome-bridge|"chrome-bridge")\][^\n]*\n(?:(?!\[)[^\n]*\n?)*/m;
  const m = toml.match(table);
  if (m && m[0].includes(JSON.stringify(INDEX))) return 'same';
  backup(file);
  toml = m ? toml.replace(table, `${block}\n`) : `${toml}${toml && !toml.endsWith('\n') ? '\n' : ''}\n${block}`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, toml);
  return 'written';
}
const found = OTHERS.filter((o) => fs.existsSync(path.join(home, o.dir)));
if (args.has('--no-others') || !found.length) skip(found.length ? 'skipped (--no-others)' : 'none found');
for (const o of args.has('--no-others') ? [] : found) {
  if (!(await ask(`Set up Chrome Bridge for ${o.name} too?`, false))) { skip(`${o.name}: skipped`); continue; }
  const r = o.apply();
  if (r === 'same') ok(`${o.name}: MCP server already set`);
  else if (r === 'written') ok(`${o.name}: MCP server added`);
  else warn(`${o.name}: ${r}`);
  if (o.hooks) hooks(o.agent);
}

// ------------------------------------------------------------------ 4. remote access (optional)
title('4. Remote access (phone)');
const cloudflared = has('cloudflared') || ['/opt/homebrew/bin/cloudflared', '/usr/local/bin/cloudflared'].some((f) => fs.existsSync(f));
if (cloudflared) ok('cloudflared found: the phone link will be a free trycloudflare.com address (no account)');
else if (process.platform === 'darwin' && has('brew') && await ask('Install cloudflared with Homebrew for a steadier phone link?', false)) {
  const r = run('brew', ['install', 'cloudflared'], { stdio: 'inherit' });
  if (r.status === 0) ok('cloudflared installed');
  else warn('brew install cloudflared failed; remote access will use localhost.run over ssh instead');
} else skip(`no cloudflared: remote access uses localhost.run over ssh instead (also free, no account)${process.platform === 'darwin' ? '. For a steadier link: brew install cloudflared' : ''}`);

// ------------------------------------------------------------------ 5. the extension (Chrome only lets you do this)
title('5. The Chrome extension');
let copied = false;
if (process.platform === 'darwin') copied = run('pbcopy', [], { input: EXTENSION }).status === 0;
console.log(`  Chrome only lets you add an unpacked extension yourself, once:
    1. Open chrome://extensions and turn on Developer mode (top right)
    2. Click Load unpacked and pick this folder${copied ? ' (its path is on your clipboard: Cmd+Shift+G pastes it)' : ''}:
       ${EXTENSION}
    3. Pin the orange icon`);
if (!args.has('--no-open') && process.platform === 'darwin' && fs.existsSync('/Applications/Google Chrome.app')) {
  run('open', ['-a', 'Google Chrome', 'chrome://extensions']);
}

title('Done');
console.log(`  Start a new Claude Code session and ask: "use chrome-bridge to open wikipedia.org and search for Lahore".
  The popup turns green and shows Connected. For your phone, switch on Remote access in the popup.`);
rl?.close();
