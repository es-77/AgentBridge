// One-step setup: puts everything in place for AgentBridge on this computer, so nothing has to be edited by hand.
//   ./setup.sh               (macOS, Linux: from the repo root; installs the server's packages first)
//   setup.cmd                (Windows: the same)
//   npm run setup            (from server/, after npm install; any system)
// Flags: --yes  also set up every other agent found (Cursor, Codex, Gemini CLI, Qoder) and install cloudflared
//               without asking · --no-others  only Claude Code · --no-open  don't open chrome://extensions
// Safe to run again: whatever is already right is left alone. Each config file it changes gets a backup next to it
// (<file>.bak-agentbridge), and only AgentBridge's own entries are added or updated.
import { spawn, spawnSync } from 'node:child_process';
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
const WIN = process.platform === 'win32';
const MAC = process.platform === 'darwin';
// On Windows, claude, npm and winget are often .cmd files, which need a shell to start.
const run = (cmd, a, opts = {}) => spawnSync(cmd, a, { encoding: 'utf8', shell: WIN && cmd !== process.execPath, ...opts });
const has = (cmd) => spawnSync(WIN ? 'where' : 'which', [cmd], { encoding: 'utf8' }).status === 0;
const quote = (f) => (WIN ? `"${f}"` : f.includes(' ') ? `'${f}'` : f);
let rl;
async function ask(q, dflt = false) {
  if (YES) return true;
  if (!interactive) return dflt;
  rl ??= readline.createInterface({ input: process.stdin, output: process.stdout });
  const a = (await rl.question(`  ? ${q} ${dflt ? '[Y/n]' : '[y/N]'} `)).trim().toLowerCase();
  return a ? a.startsWith('y') : dflt;
}
// The project's name before it became AgentBridge: setup replaces entries under it, so no agent gets the tools twice.
const OLD = 'chrome-bridge';
function backup(file) {
  if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.bak-agentbridge`);
}
// Adds or updates mcpServers["agentbridge"] in a JSON config, keeping everything else.
function jsonServer(file, entry) {
  let cfg = {};
  if (fs.existsSync(file)) {
    try { cfg = JSON.parse(fs.readFileSync(file, 'utf8') || '{}'); } catch { return `can't read ${file} (not plain JSON), so it was left alone. Add the entry from docs/SETUP.md by hand`; }
  }
  if (!cfg.mcpServers?.[OLD] && JSON.stringify(cfg.mcpServers?.agentbridge) === JSON.stringify(entry)) return 'same';
  backup(file);
  cfg.mcpServers = { ...(cfg.mcpServers || {}), agentbridge: entry };
  delete cfg.mcpServers[OLD];
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + '\n');
  return 'written';
}
const hooks = (agent) => {
  const r = run(process.execPath, [path.join(SERVER, 'scripts', 'hooks.mjs'), 'install', '--agent', agent]);
  return r.status === 0 ? ok(`hooks for ${agent} (exact status, "your turn" notifications${agent === 'claude' ? ', phone messages' : ''})`)
    : warn(`hooks for ${agent} failed: ${(r.stderr || r.stdout).trim()}`);
};

console.log(`\x1b[1mAgentBridge setup\x1b[0m  ${ROOT}`);

// ------------------------------------------------------------------ 1. the server
title('1. Server');
const [major] = process.versions.node.split('.').map(Number);
if (major < 18) { warn(`Node ${process.versions.node} is too old: AgentBridge needs Node 18 or newer`); process.exit(1); }
if (!fs.existsSync(path.join(SERVER, 'node_modules', '@modelcontextprotocol'))) {
  console.log('  installing packages…');
  const r = run('npm', ['install', '--no-fund', '--no-audit'], { cwd: SERVER, stdio: 'inherit' });
  if (r.status !== 0) { warn('npm install failed; fix that and run setup again'); process.exit(1); }
}
ok(`packages installed (Node ${process.versions.node})`);

// ------------------------------------------------------------------ 2. Claude Code
title('2. Claude Code');
if (has('claude')) {
  const old = run('claude', ['mcp', 'get', OLD]).status === 0;
  const got = run('claude', ['mcp', 'get', 'agentbridge']);
  const registered = got.status === 0;
  if (registered && got.stdout.includes(INDEX)) ok('MCP server registered (all your projects)');
  else {
    if (registered) run('claude', ['mcp', 'remove', 'agentbridge', '-s', 'user']); // an older copy, somewhere else
    const add = run('claude', ['mcp', 'add', 'agentbridge', '-s', 'user', '--', 'node', WIN ? quote(INDEX) : INDEX]);
    // Only once the new one is in place.
    if (add.status === 0) ok(`MCP server ${registered ? 're-pointed to this folder' : 'registered'} (all your projects)`);
    else warn(`couldn't register the MCP server: ${(add.stderr || add.stdout).trim()}\n    Run: claude mcp add agentbridge -s user -- node "${INDEX}"`);
  }
  if (old && run('claude', ['mcp', 'get', 'agentbridge']).status === 0) {
    if (run('claude', ['mcp', 'remove', OLD, '-s', 'user']).status === 0) ok('removed the entry under the old name, chrome-bridge');
    else warn('the old entry chrome-bridge is still there. Run: claude mcp remove chrome-bridge');
  }
} else if (fs.existsSync(path.join(home, '.claude'))) {
  warn(`the claude command isn't on PATH. Register the server with:\n    claude mcp add agentbridge -s user -- node "${INDEX}"`);
} else skip('Claude Code not found');
if (fs.existsSync(path.join(home, '.claude'))) {
  hooks('claude');
  const cmdFile = path.join(home, '.claude', 'commands', 'bridge.md');
  const ours = fs.readFileSync(path.join(ROOT, 'commands', 'bridge.md'), 'utf8');
  const theirs = fs.existsSync(cmdFile) ? fs.readFileSync(cmdFile, 'utf8') : null;
  if (theirs === ours) ok('/bridge command');
  else if (theirs && !/agentbridge|chrome-bridge/.test(theirs)) skip(`/bridge command: ${cmdFile} is someone else's command, left alone`);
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
  const block = `[mcp_servers.agentbridge]\ncommand = "node"\nargs = [${JSON.stringify(INDEX)}]\nenv = { BRIDGE_AGENT = "codex" }\n`
    + 'tool_timeout_sec = 1900   # wait_for_user can wait for you for up to 30 minutes\n';
  const table = /^\[mcp_servers\.(?:agentbridge|"agentbridge"|chrome-bridge|"chrome-bridge")\][^\n]*\n(?:(?!\[)[^\n]*\n?)*/m;
  const m = toml.match(table);
  if (m && m[0].includes('agentbridge]') && m[0].includes(JSON.stringify(INDEX))) return 'same';
  backup(file);
  toml = m ? toml.replace(table, `${block}\n`) : `${toml}${toml && !toml.endsWith('\n') ? '\n' : ''}\n${block}`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, toml);
  return 'written';
}
const found = OTHERS.filter((o) => fs.existsSync(path.join(home, o.dir)));
if (args.has('--no-others') || !found.length) skip(found.length ? 'skipped (--no-others)' : 'none found');
for (const o of args.has('--no-others') ? [] : found) {
  if (!(await ask(`Set up AgentBridge for ${o.name} too?`, false))) { skip(`${o.name}: skipped`); continue; }
  const r = o.apply();
  if (r === 'same') ok(`${o.name}: MCP server already set`);
  else if (r === 'written') ok(`${o.name}: MCP server added`);
  else warn(`${o.name}: ${r}`);
  if (o.hooks) hooks(o.agent);
}

// ------------------------------------------------------------------ 4. remote access (optional)
title('4. Remote access (phone)');
const cfPlaces = WIN
  ? [process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'cloudflared', 'cloudflared.exe'),
    process.env['ProgramFiles(x86)'] && path.join(process.env['ProgramFiles(x86)'], 'cloudflared', 'cloudflared.exe')]
  : ['/opt/homebrew/bin/cloudflared', '/usr/local/bin/cloudflared', '/usr/bin/cloudflared'];
const cloudflared = has('cloudflared') || cfPlaces.some((f) => f && fs.existsSync(f));
// The installer each system has: Homebrew on a Mac, winget on Windows. Linux: Cloudflare's package, by hand.
const installer = MAC && has('brew') ? ['brew', ['install', 'cloudflared'], 'Homebrew']
  : WIN && has('winget') ? ['winget', ['install', '--id', 'Cloudflare.cloudflared', '-e', '--accept-source-agreements', '--accept-package-agreements'], 'winget']
  : null;
const howTo = MAC ? 'brew install cloudflared' : WIN ? 'winget install --id Cloudflare.cloudflared'
  : 'see https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/ (a .deb, .rpm or single binary)';
if (cloudflared) ok('cloudflared found: the phone link will be a free trycloudflare.com address (no account)');
else if (installer && await ask(`Install cloudflared with ${installer[2]} for a steadier phone link?`, false)) {
  const r = run(installer[0], installer[1], { stdio: 'inherit' });
  if (r.status === 0) ok('cloudflared installed (a new terminal may be needed for it to be on PATH)');
  else warn(`installing cloudflared failed; remote access will use localhost.run over ssh instead. By hand: ${howTo}`);
} else skip(`no cloudflared: remote access uses localhost.run over ssh instead (also free, no account). For a steadier link: ${howTo}`);
if (!cloudflared && !has('ssh')) warn(`no ssh either: install cloudflared (${howTo})${WIN ? ' or the OpenSSH client (Settings → Optional features)' : ''} for remote access`);

// ------------------------------------------------------------------ 5. the extension (Chrome only lets you do this)
title('5. The Chrome extension');
let copied = false;
const clip = MAC ? ['pbcopy', []] : WIN ? ['clip', []] : has('wl-copy') ? ['wl-copy', []] : has('xclip') ? ['xclip', ['-selection', 'clipboard']] : null;
if (clip) copied = spawnSync(clip[0], clip[1], { input: EXTENSION, shell: WIN }).status === 0;
console.log(`  Chrome only lets you add an unpacked extension yourself, once:
    1. Open chrome://extensions and turn on Developer mode (top right)
    2. Click Load unpacked and pick this folder${copied ? ` (its path is on your clipboard${MAC ? ': Cmd+Shift+G pastes it' : ''})` : ''}:
       ${EXTENSION}
    3. Pin the orange icon`);
// Open chrome://extensions in Chrome (best effort: some setups don't let a program open chrome:// pages).
if (!args.has('--no-open')) {
  if (MAC && fs.existsSync('/Applications/Google Chrome.app')) run('open', ['-a', 'Google Chrome', 'chrome://extensions']);
  else if (WIN) spawnSync('cmd', ['/c', 'start', '', 'chrome', 'chrome://extensions'], { stdio: 'ignore' });
  else {
    const chrome = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'].find(has);
    if (chrome) spawn(chrome, ['chrome://extensions'], { stdio: 'ignore', detached: true }).unref();
  }
}

title('Done');
console.log(`  Start a new Claude Code session and ask: "use agentbridge to open wikipedia.org and search for Lahore".
  The popup turns green and shows Connected. For your phone, switch on Remote access in the popup.`);
rl?.close();
