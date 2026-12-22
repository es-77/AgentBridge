// End-to-end test: loads the real extension into Playwright's Chromium, starts two MCP server processes
// (hub + client) and drives a local test page through every tool. Run: npm test (from server/).
import http from 'node:http';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { WebSocket } from 'ws';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Provider, connect } from './web-client.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.resolve(HERE, '../src/index.js');
const SRC_EXT = path.resolve(HERE, '../../extension');
const OUT = path.join(HERE, 'out');
const PORT = 18765;
const TOKEN = 'e2e-token-' + Math.random().toString(36).slice(2);
// Remote access in this test keeps its own state, so a test hub never starts or changes a real one.
const REMOTE_STATE = path.join(HERE, 'out', 'remote-popup-state.json');
for (const f of [REMOTE_STATE, `${REMOTE_STATE}.review`]) fs.rmSync(f, { force: true });
// Stop a remote service a hub of this test started (also one left over from an aborted run, by the extension's origin).
const stopTestRemote = async () => {
  for (const headers of [{ 'x-bridge-token': TOKEN }, { origin: 'chrome-extension://dmehgchfmkfakmcdiadkakfifmmjojjc' }]) {
    await fetch(`http://127.0.0.1:${PORT + 2}/enable`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: '{"on":false}' }).catch(() => {});
    await fetch(`http://127.0.0.1:${PORT + 2}/stop`, { method: 'POST', headers }).catch(() => {});
  }
};
await stopTestRemote();
fs.mkdirSync(OUT, { recursive: true });

let passed = 0;
const failures = [];
async function check(name, fn) {
  try { await fn(); passed++; console.log('  ok  ', name); } catch (e) { failures.push(name); console.log('  FAIL', name, '\n       ', e.message.split('\n').slice(0, 4).join('\n        ')); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (c, m) => { if (!c) throw new Error(m); };
const text = (res) => res.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');

// ------------------------------------------------------------------ test page
const PAGE = `<!doctype html><html><head><title>Bridge Test</title><style>body{font:16px sans-serif;margin:0;padding:20px}
#tall{height:2000px;background:linear-gradient(#fff,#ddd)} #low{display:block;margin-top:20px;width:200px;height:60px}</style></head><body>
<h1>Bridge test page</h1>
<button id="btn" onclick="window.clicks=(window.clicks||0)+1;this.textContent='Clicked '+window.clicks;console.log('button-clicked', window.clicks)">Click me</button>
<label for="name">Name</label><input id="name" placeholder="Your name">
<label for="pw">Password</label><input id="pw" type="password" value="hunter2">
<select id="color" aria-label="Colour"><option value="r">Red</option><option value="g">Green</option></select>
<label><input id="agree" type="checkbox"> I agree</label>
<input id="file" type="file" aria-label="Upload file" multiple>
<div id="dz" style="width:200px;height:80px;border:2px dashed #999">Drop here</div>
<button id="alert" onclick="alert('hi');document.title='after alert'">Alert</button>
<button id="fetch" onclick="fetch('/api/data?token=SECRET123&q=1').then(r=>r.json()).then(j=>{window.apiOk=j.ok})">Load data</button>
<div role="button" tabindex="0" id="fake" onclick="this.dataset.hit=1">Fake button</div>
<form id="wikiform" title="Site search"><input name="title" placeholder="Search the wiki"></form>
<article><p>Some article text for get_page_text.</p></article>
<div id="tall"></div>
<button id="low" onclick="window.lowClicked=true">Low button</button>
<script>
window.inputEvents=0; document.getElementById('name').addEventListener('input',()=>window.inputEvents++);
document.getElementById('dz').addEventListener('dragover',e=>e.preventDefault());
document.getElementById('dz').addEventListener('drop',e=>{e.preventDefault();window.dropped=[...e.dataTransfer.files].map(f=>f.name+':'+f.size)});
console.error('boot-error-marker');
</script></body></html>`;
// A second page for iframes (same-origin and cross-origin), a closed shadow root, a re-rendered button, a table,
// a list, a delayed element and a download.
const EXTRA = (port) => `<!doctype html><html><head><title>Extra</title></head><body style="font:16px sans-serif;margin:0;padding:20px">
<h1>Extra features</h1>
<iframe title="Same-origin frame" src="/frame?n=1" style="width:300px;height:110px;border:4px solid #999;margin-left:40px"></iframe>
<iframe title="Cross-origin frame" src="http://crossorigin.test:${port}/frame?n=2" style="width:300px;height:110px;border:0"></iframe>
<x-shadow></x-shadow>
<div id="rr"><button onclick="window.rrc=(window.rrc||0)+1">Rerender me</button></div>
<table id="people"><thead><tr><th>Name</th><th>Age</th></tr></thead><tbody><tr><td>Ada</td><td>36</td></tr><tr><td>Linus</td><td>28</td></tr></tbody></table>
<table id="cities"><tr><th rowspan="2">City</th><th colspan="2">City proper</th></tr><tr><th>Population</th><th>Area</th></tr><tr><td>Tokyo</td><td>13,515,271</td><td>2,191</td></tr></table>
<ul id="fruits"><li><a href="/apple">Apple</a></li><li>Banana</li></ul>
<button id="later" onclick="document.getElementById('spin').remove();setTimeout(()=>{const p=document.createElement('p');p.textContent='Arrived late';document.body.appendChild(p)},800)">Load later</button>
<span id="spin">Loading…</span>
<a id="dl" href="/file.txt" download>Download the file</a>
<script>customElements.define('x-shadow', class extends HTMLElement { constructor() { super(); const r = this.attachShadow({ mode: 'closed' });
r.innerHTML = '<button>Shadow action</button>'; r.querySelector('button').onclick = () => { document.body.dataset.shadow = (+document.body.dataset.shadow || 0) + 1; }; } });</script>
</body></html>`;
const web = http.createServer((req, res) => {
  if (req.url.startsWith('/api/')) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"ok":true}'); }
  if (req.url === '/extra') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(EXTRA(web.address().port)); }
  if (req.url.startsWith('/frame')) {
    const n = new URL(req.url, 'http://x').searchParams.get('n');
    res.writeHead(200, { 'content-type': 'text/html' });
    return res.end(`<!doctype html><body style="margin:0;font:14px sans-serif"><button style="margin:10px" onclick="this.textContent='Paid '+(window.n=(window.n||0)+1)">Pay now ${n}</button></body>`);
  }
  // Stand-ins for a native Chrome popup: one page never receives input, the other stalls on it.
  if (req.url === '/swallow') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(`<!doctype html><body style="margin:0;height:100vh"><button style="margin:40px" onclick="document.title='clicked'">Behind a popup</button><script>for (const t of ['pointerdown','mousedown','mouseup','click','contextmenu','keydown','keyup','wheel']) addEventListener(t, (e) => e.stopImmediatePropagation(), true);</script></body>`); }
  if (req.url === '/busy') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<!doctype html><body style="margin:0"><button style="margin:40px;width:120px;height:40px" onmousedown="const t=Date.now();while(Date.now()-t<6500){}">Slow</button></body>'); }
  if (req.url === '/file.txt') { res.writeHead(200, { 'content-type': 'text/plain', 'content-disposition': 'attachment; filename="bridge-e2e.txt"' }); return res.end('downloaded by the e2e test\n'); }
  res.writeHead(200, { 'content-type': 'text/html' }); res.end(PAGE);
});
await new Promise((r) => web.listen(0, '127.0.0.1', r));
const SITE = `http://127.0.0.1:${web.address().port}/`;

// ------------------------------------------------------------------ browser with the extension
// Load a copy whose default port is the test port, so the test browser never joins a real hub on 8765
// (it would, briefly, before the port setting below lands). Same manifest key, so the same extension ID.
const EXT = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-ext-'));
fs.cpSync(SRC_EXT, EXT, { recursive: true });
const settingsFile = path.join(EXT, 'settings.js');
const patched = fs.readFileSync(settingsFile, 'utf8').replace("type: 'number', default: 8765,", `type: 'number', default: ${PORT},`);
if (!patched.includes(`default: ${PORT},`)) throw new Error('could not set the test port in the extension copy');
fs.writeFileSync(settingsFile, patched);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-profile-'));
const ctx = await chromium.launchPersistentContext(profile, {
  channel: 'chromium', headless: true, viewport: null,
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--window-size=1280,900', '--host-resolver-rules=MAP crossorigin.test 127.0.0.1'],
});
let [sw] = ctx.serviceWorkers();
if (!sw) sw = await ctx.waitForEvent('serviceworker');
for (let i = 0; i < 50 && !(await sw.evaluate(() => !!globalThis.chrome?.storage?.local)); i++) await new Promise((r) => setTimeout(r, 100));
// No login: only the port is changed for the test (the real default is 8765). The extension pairs by its fixed ID.
await sw.evaluate((port) => chrome.storage.local.set({ port }), PORT);
assert(new URL(sw.url()).host === 'dmehgchfmkfakmcdiadkakfifmmjojjc', `unexpected extension id ${sw.url()}`);

// ------------------------------------------------------------------ two MCP sessions
async function mcp(name, sessionId = `test-${name}-${process.pid}`, extraEnv = {}) {
  const transport = new StdioClientTransport({
    command: process.execPath, args: [SERVER], env: { ...process.env, BRIDGE_PORT: String(PORT), BRIDGE_TOKEN: TOKEN, BRIDGE_SESSION_ID: sessionId, BRIDGE_AGENT: 'claude', BRIDGE_REMOTE_FILE: REMOTE_STATE, BRIDGE_REMOTE_TUNNEL: 'off', AGENTBRIDGE_DATA: path.join(OUT, 'data'), ...extraEnv }, stderr: 'pipe',
  });
  const client = new Client({ name, version: '1' });
  await client.connect(transport);
  transport.stderr?.on('data', (d) => process.env.DEBUG && process.stderr.write(`[${name}] ${d}`));
  return client;
}
const A = await mcp('session-A');
const timings = {};
const call = async (c, name, args = {}) => {
  const t0 = performance.now();
  const r = await c.callTool({ name, arguments: args });
  const key = name === 'computer' ? `computer.${args.action}` : name;
  (timings[key] ||= []).push(performance.now() - t0);
  return r;
};

let connected = false;
for (let i = 0; i < 40 && !connected; i++) {
  const r = await call(A, 'list_connected_browsers');
  connected = text(r).includes('deviceId');
  if (!connected) await new Promise((r) => setTimeout(r, 500));
}
console.log(`\nAgentBridge e2e against ${SITE}\n`);

let tabId;
const js = async (code) => text(await call(A, 'javascript_tool', { tabId, text: code }));
const refOf = (tree, re) => { const line = tree.split('\n').find((l) => re.test(l)); assert(line, `no line matching ${re} in:\n${tree.slice(0, 1500)}`); return line.match(/\[(ref_\d+)\]/)[1]; };

await check('extension connects to the hub', async () => assert(connected, 'browser never connected'));

await check('tools are listed', async () => {
  const { tools } = await A.listTools();
  assert(tools.length === 25, `expected 25 tools, got ${tools.length}`);
});

await check('tabs_context createIfEmpty opens a group', async () => {
  const r = await call(A, 'tabs_context', { createIfEmpty: true });
  const j = JSON.parse(text(r));
  tabId = j.tabs[0].tabId;
  assert(tabId, 'no tab id');
});

await check('navigate loads the page', async () => {
  const r = await call(A, 'navigate', { tabId, url: SITE });
  assert(text(r).includes('Bridge Test'), text(r));
});

// Chip titles without the live status icon in front (◐◓◑◒ working, 💤 idle).
const groupTitles = () => sw.evaluate(async () => (await chrome.tabGroups.query({})).map((g) => g.title.replace(/^(?:[◐◓◑◒]|💤) /u, '')));
await check('group is named after the site it is on', async () => {
  const titles = await groupTitles();
  assert(titles.includes('Claude · 127.0.0.1'), JSON.stringify(titles));
});

let tree;
await check('read_page interactive lists controls with refs and hides passwords', async () => {
  tree = text(await call(A, 'read_page', { tabId, filter: 'interactive' }));
  for (const re of [/button "Click me"/, /textbox "Name"/, /combobox "Colour"/, /checkbox "I agree"/, /Fake button/, /button "Upload file"/]) refOf(tree, re);
  assert(!tree.includes('hunter2') && tree.includes('value=[hidden]'), 'password leaked or not marked');
  assert(/button "Low button".*offscreen/.test(tree), 'offscreen flag missing');
});

await check('read_page all includes headings and text', async () => {
  const t = text(await call(A, 'read_page', { tabId }));
  assert(/heading "Bridge test page".*level=1/.test(t) && t.includes('text "Some article text'), t.slice(0, 800));
});

await check('read_page max_chars truncates with a note', async () => {
  const t = text(await call(A, 'read_page', { tabId, max_chars: 200 }));
  assert(t.includes('[truncated'), t);
});

await check('computer left_click by ref', async () => {
  await call(A, 'computer', { tabId, action: 'left_click', ref: refOf(tree, /button "Click me"/), action_summary: 'Clicks test button' });
  assert((await js('window.clicks')) === '1', 'click did not register');
});

await check('actions return an automatic screenshot of the result', async () => {
  const r = await call(A, 'computer', { tabId, action: 'hover', ref: refOf(tree, /button "Click me"/) });
  assert(r.content.some((c) => c.type === 'image') && text(r).includes('Page after this action'), text(r));
  const ro = await call(A, 'read_page', { tabId, filter: 'interactive' });
  assert(!ro.content.some((c) => c.type === 'image'), 'read-only tool should not attach a screenshot');
});

await check('errors return a screenshot so Claude can see what went wrong', async () => {
  const r = await call(A, 'computer', { tabId, action: 'left_click', ref: 'ref_99999' });
  assert(r.isError && r.content.some((c) => c.type === 'image') && text(r).includes('Page at the time of the error'), text(r));
});

const tryConnect = (headers, hello) => new Promise((resolve) => {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}`, { headers });
  ws.on('open', () => ws.send(JSON.stringify(hello)));
  ws.on('message', (m) => { const j = JSON.parse(m); if (j.type === 'welcome') { ws.close(); resolve('accepted'); } });
  ws.on('close', () => resolve('refused'));
  ws.on('error', () => resolve('refused'));
});
await check('web pages, other extensions and token-less clients are refused', async () => {
  const fake = { type: 'hello', role: 'extension', browserId: 'x', name: 'evil' };
  assert(await tryConnect({ Origin: 'https://evil.example' }, fake) === 'refused', 'web origin accepted');
  assert(await tryConnect({ Origin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop' }, fake) === 'refused', 'other extension accepted');
  assert(await tryConnect({}, fake) === 'refused', 'extension role without origin accepted');
  assert(await tryConnect({}, { type: 'hello', role: 'client', token: 'wrong', sessionId: 'x' }) === 'refused', 'bad client token accepted');
});

await check('computer left_click by coordinate', async () => {
  const [x, y] = JSON.parse(await js(`(() => { const r = document.getElementById('btn').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`));
  await call(A, 'computer', { tabId, action: 'left_click', coordinate: [x, y] });
  assert((await js('window.clicks')) === '2', 'coordinate click missed');
});

await check('form_input text fires input events', async () => {
  await call(A, 'form_input', { tabId, ref: refOf(tree, /textbox "Name"/), value: 'Shayan' });
  assert((await js(`document.getElementById('name').value + '|' + (window.inputEvents > 0)`)) === 'Shayan|true', 'value/event wrong');
});

await check('form_input select and checkbox', async () => {
  await call(A, 'form_input', { tabId, ref: refOf(tree, /combobox "Colour"/), value: 'Green' });
  await call(A, 'form_input', { tabId, ref: refOf(tree, /checkbox "I agree"/), value: true });
  assert((await js(`document.getElementById('color').value + document.getElementById('agree').checked`)) === 'gtrue', 'select/checkbox wrong');
});

await check('key select-all + type replaces text', async () => {
  await call(A, 'computer', { tabId, action: 'triple_click', ref: refOf(tree, /textbox "Name"/) });
  const combo = os.platform() === 'darwin' ? 'cmd+a' : 'ctrl+a';
  await call(A, 'computer', { tabId, action: 'key', text: combo });
  await call(A, 'computer', { tabId, action: 'type', text: 'Hello' });
  const v = await js(`document.getElementById('name').value`);
  assert(v === 'Hello', `value is "${v}"`);
});

await check('key Backspace with repeat', async () => {
  await call(A, 'computer', { tabId, action: 'key', text: 'Backspace', repeat: 2 });
  const v = await js(`document.getElementById('name').value`);
  assert(v === 'Hel', `value is "${v}"`);
});

await check('page zoom shortcut is refused', async () => {
  const r = await call(A, 'computer', { tabId, action: 'key', text: 'cmd+=' });
  assert(r.isError && text(r).includes('zoom'), text(r));
});

await check('forms with a control named "title" do not break naming (Wikipedia regression)', async () => {
  const t = text(await call(A, 'find', { tabId, query: 'search the wiki' }));
  assert(/textbox "Search the wiki"/.test(t), t);
  const all = await call(A, 'read_page', { tabId });
  assert(!all.isError && /form "Site search"|form \[/.test(text(all)), text(all).slice(0, 600));
});

await check('find returns matching refs', async () => {
  const t = text(await call(A, 'find', { tabId, query: 'load data button' }));
  assert(t.split('\n')[0].includes('Load data'), t);
});

await check('find with no keyword match sends a screenshot so Claude can pick the element itself', async () => {
  const r = await call(A, 'find', { tabId, query: 'zebra unicorn telescope' });
  assert(!r.isError && text(r).includes('No elements matched'), text(r));
  assert(r.content.some((c) => c.type === 'image'), 'no screenshot with the empty find');
  assert(text(r).includes('pick the element yourself'), text(r));
});

let shotId;
await check('screenshot returns an image at viewport size', async () => {
  const r = await call(A, 'computer', { tabId, action: 'screenshot' });
  const img = r.content.find((c) => c.type === 'image');
  assert(img && img.data.length > 1000, 'no image');
  const note = text(r);
  shotId = note.match(/(ss_\d+)/)[1];
  assert(/Image pixels = click coordinates|Multiply/.test(note), note);
});

await check('screenshot scale + save_to_disk', async () => {
  const r = await call(A, 'computer', { tabId, action: 'screenshot', scale: 0.5, save_to_disk: true });
  const file = text(r).match(/Saved to (.+)/)[1].trim();
  assert(fs.existsSync(file), 'file missing');
  assert(/Multiply image pixels by 2\.0/.test(text(r)), text(r));
  fs.unlinkSync(file);
});

await check('zoom returns a region image', async () => {
  const r = await call(A, 'computer', { tabId, action: 'zoom', region: [0, 0, 300, 120] });
  assert(r.content.some((c) => c.type === 'image') && text(r).includes('Zoom'), text(r));
});

await check('scroll then click by coordinate below the fold', async () => {
  await call(A, 'computer', { tabId, action: 'scroll', coordinate: [400, 400], scroll_direction: 'down', scroll_amount: 10 });
  await call(A, 'computer', { tabId, action: 'scroll', coordinate: [400, 400], scroll_direction: 'down', scroll_amount: 10 });
  const y = Number(await js('scrollY'));
  assert(y > 0, 'did not scroll');
  const [x, yy] = JSON.parse(await js(`(() => { const r = document.getElementById('low').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`));
  assert(yy > 0 && yy < 900, `low button not in view (y=${yy})`);
  await call(A, 'computer', { tabId, action: 'left_click', coordinate: [x, yy] });
  assert((await js('window.lowClicked')) === 'true', 'click after scroll missed');
});

await check('scroll_to ref and hover', async () => {
  await call(A, 'computer', { tabId, action: 'scroll_to', ref: refOf(tree, /button "Click me"/) });
  assert(Number(await js('scrollY')) < 400, 'scroll_to did not move up');
  const r = await call(A, 'computer', { tabId, action: 'hover', ref: refOf(tree, /button "Click me"/) });
  assert(!r.isError, text(r));
});

await check('console messages with pattern / onlyErrors', async () => {
  const t = text(await call(A, 'read_console_messages', { tabId, pattern: 'button-clicked' }));
  assert(t.includes('button-clicked'), t);
  const e = text(await call(A, 'read_console_messages', { tabId, onlyErrors: true }));
  assert(e.includes('boot-error-marker'), e);
});

await check('network requests are captured and secrets redacted', async () => {
  await call(A, 'computer', { tabId, action: 'left_click', ref: refOf(tree, /button "Load data"/) });
  await new Promise((r) => setTimeout(r, 500));
  const t = text(await call(A, 'read_network_requests', { tabId, urlPattern: '/api/' }));
  assert(t.includes('200') && t.includes('token=REDACTED') && !t.includes('SECRET123'), t);
});

await check('JS alert is auto-dismissed and the page keeps working', async () => {
  await call(A, 'computer', { tabId, action: 'left_click', ref: refOf(tree, /button "Alert"/) });
  assert((await js('document.title')) === 'after alert', 'dialog blocked the page');
});

await check('javascript_tool top-level await + errors', async () => {
  assert((await js('await new Promise(r => setTimeout(() => r(41 + 1), 50))')) === '42', 'await failed');
  const r = await call(A, 'javascript_tool', { tabId, text: 'throw new Error("boom")' });
  assert(r.isError && text(r).includes('boom'), text(r));
});

await check('file_upload attaches a local file', async () => {
  const f = path.join(OUT, 'hello.txt');
  fs.writeFileSync(f, 'hello bridge');
  await call(A, 'file_upload', { tabId, ref: refOf(tree, /button "Upload file"/), paths: [f] });
  assert((await js(`[...document.getElementById('file').files].map(f => f.name + ':' + f.size).join()`)) === 'hello.txt:12', 'file not attached');
});

await check('file_upload refuses credential-looking paths', async () => {
  const f = path.join(OUT, 'server.pem');
  fs.writeFileSync(f, 'x');
  const r = await call(A, 'file_upload', { tabId, ref: refOf(tree, /button "Upload file"/), paths: [f] });
  assert(r.isError && /credential|key/.test(text(r)), text(r));
});

// Settings from the extension's settings page reach the server (it re-reads them at most once a second).
const setSettings = async (obj) => { await sw.evaluate((o) => chrome.storage.local.set(o), obj); await new Promise((r) => setTimeout(r, 1300)); };

await check('the group chip shows a spinner while Claude works, and 💤 once idle', async () => {
  const chip = () => sw.evaluate(async (id) => (await chrome.tabGroups.get((await chrome.tabs.get(id)).groupId)).title, tabId);
  await setSettings({ idleAfterSec: 5 });
  await call(A, 'read_page', { tabId, filter: 'interactive' });
  const working = await chip();
  let idle = working;
  for (let i = 0; i < 40 && !idle.startsWith('💤'); i++) { await new Promise((r) => setTimeout(r, 250)); idle = await chip(); }
  await setSettings({ idleAfterSec: 30 });
  assert(/^[◐◓◑◒] Claude · /u.test(working), `while working: ${working}`);
  assert(idle.startsWith('💤 Claude · '), `when idle: ${idle}`);
});

await check('a restarted server for the same Claude session goes back to its own group', async () => {
  const sid = `test-restart-${process.pid}`;
  let R = await mcp('session-R', sid);
  const first = JSON.parse(text(await call(R, 'tabs_context', { createIfEmpty: true, name: 'Restart test' })));
  await call(R, 'navigate', { tabId: first.tabs[0].tabId, url: SITE });
  await R.close(); // like Claude Code losing its MCP server; it starts a new one under the same session id
  await new Promise((r) => setTimeout(r, 800));
  R = await mcp('session-R', sid);
  const second = JSON.parse(text(await call(R, 'tabs_context', { createIfEmpty: true })));
  const chips = (await groupTitles()).filter((t) => t.includes('Restart test'));
  for (const t of second.tabs) await call(R, 'tabs_close', { tabId: t.tabId });
  await R.close();
  assert(second.tabGroupId === first.tabGroupId, `new group ${second.tabGroupId}, was ${first.tabGroupId}`);
  assert(chips.length === 1, `chips: ${JSON.stringify(chips)}`);
});

// ------------------------------------------------------------------ iframes, shadow DOM, new tools (v0.9)
const soon = async (fn, ms = 4000) => { for (let t = 0; t < ms; t += 150) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 150)); } return false; };
const refAny = (tree, re) => { const line = tree.split('\n').find((l) => re.test(l)); assert(line, `no line matching ${re} in:\n${tree.slice(0, 2500)}`); return line.match(/\[(ref_\d+(?:_f\d+)?)\]/)[1]; };
const EXTRA_URL = `${SITE}extra`;
const xTab = Number(/Created tab (\d+)/.exec(text(await call(A, 'tabs_create')))[1]);
await call(A, 'navigate', { tabId: xTab, url: EXTRA_URL });
const xjs = async (code) => text(await call(A, 'javascript_tool', { tabId: xTab, text: code }));

await check('read_page sees inside same-origin and cross-origin iframes, and a click by frame ref lands', async () => {
  const tree = text(await call(A, 'read_page', { tabId: xTab, filter: 'interactive' }));
  const r1 = refAny(tree, /button "Pay now 1"/);
  const r2 = refAny(tree, /button "Pay now 2"/);
  assert(/_f\d+$/.test(r1) && /_f\d+$/.test(r2) && r1.split('_f')[1] !== r2.split('_f')[1], `frame refs: ${r1} ${r2}`);
  const c2 = text(await call(A, 'computer', { tabId: xTab, action: 'left_click', ref: r2 }));
  const c1 = text(await call(A, 'computer', { tabId: xTab, action: 'left_click', ref: r1 }));
  assert(!/Input blocked/.test(c1 + c2), `false popup alarm for a click inside an iframe:\n${c1}\n${c2}`);
  const pageText = text(await call(A, 'get_page_text', { tabId: xTab }));
  assert(/Paid 1[\s\S]*Paid 1/.test(pageText), `both frames should say Paid 1:\n${pageText.slice(-400)}`);
  const found = text(await call(A, 'find', { tabId: xTab, query: 'Paid' }));
  assert(/inside iframe/.test(found) && /_f\d+\]/.test(found), found);
});

await check('input that never reaches the page (a native Chrome popup) is reported; a stalled one does not hang', async () => {
  const pTab = Number(/Created tab (\d+)/.exec(text(await call(A, 'tabs_create')))[1]);
  await call(A, 'navigate', { tabId: pTab, url: SITE });
  const fine = text(await call(A, 'computer', { tabId: pTab, action: 'left_click', coordinate: [4, 4] }));
  assert(!/Input blocked/.test(fine), `false alarm on a normal page:\n${fine}`);
  await call(A, 'navigate', { tabId: pTab, url: `${SITE}swallow` });
  const blocked = text(await call(A, 'computer', { tabId: pTab, action: 'left_click', coordinate: [100, 60] }));
  assert(/Input blocked/.test(blocked) && /wait_for_user/.test(blocked), `no popup note for a swallowed click:\n${blocked}`);
  const key = text(await call(A, 'computer', { tabId: pTab, action: 'key', text: 'Escape' }));
  assert(/Input blocked/.test(key), `no popup note for a swallowed key:\n${key}`);
  await call(A, 'navigate', { tabId: pTab, url: `${SITE}busy` });
  const t = Date.now();
  const stalled = text(await call(A, 'computer', { tabId: pTab, action: 'left_click', coordinate: [100, 60] }));
  assert(/did not take it within/.test(stalled) && Date.now() - t < 9000, `stalled click: ${Date.now() - t} ms\n${stalled}`);
  await call(A, 'tabs_close', { tabId: pTab });
});

await check('closed shadow DOM is readable and clickable', async () => {
  const tree = text(await call(A, 'read_page', { tabId: xTab, filter: 'interactive' }));
  await call(A, 'computer', { tabId: xTab, action: 'left_click', ref: refAny(tree, /button "Shadow action"/) });
  assert((await xjs('document.body.dataset.shadow')) === '1', 'shadow button not clicked');
});

await check('a ref survives the page re-rendering its element', async () => {
  const tree = text(await call(A, 'read_page', { tabId: xTab, filter: 'interactive' }));
  const ref = refAny(tree, /button "Rerender me"/);
  await xjs(`document.getElementById('rr').innerHTML = '<button onclick="window.rrc=(window.rrc||0)+1">Rerender me</button>'; 'ok'`);
  const r = await call(A, 'computer', { tabId: xTab, action: 'left_click', ref });
  assert(!r.isError, text(r));
  const rr = await xjs('String(window.rrc)');
  assert(rr === '1', `the re-rendered button was not clicked (rr=${rr}); click said: ${text(r)}`);
});

await check('extract: biggest table as JSON, a table as CSV, a list with links', async () => {
  const auto = text(await call(A, 'extract', { tabId: xTab }));
  assert(/2 rows/.test(auto) && /"Name": "Ada"/.test(auto) && /"Age": "36"/.test(auto), auto);
  const csv = text(await call(A, 'extract', { tabId: xTab, selector: '#people', format: 'csv' }));
  assert(csv.includes('Name,Age\nAda,36\nLinus,28'), csv);
  const two = text(await call(A, 'extract', { tabId: xTab, selector: '#cities', format: 'csv' }));
  assert(two.includes('City,City proper / Population,City proper / Area\nTokyo,"13,515,271","2,191"'), two);
  const list = text(await call(A, 'extract', { tabId: xTab, selector: '#fruits' }));
  assert(/"text": "Apple"/.test(list) && /\/apple"/.test(list), list);
});

await check('wait_for: a short check that always returns a picture (focused on what appeared, or the page), and its status on the chip', async () => {
  await xjs(`document.getElementById('later').click(); 'ok'`);
  const gone = text(await call(A, 'wait_for', { tabId: xTab, selector: '#spin', gone: true, timeout_s: 5 }));
  assert(/is gone/.test(gone), gone);
  const foundRes = await call(A, 'wait_for', { tabId: xTab, text: 'arrived  LATE', timeout_s: 5 });
  const found = text(foundRes);
  assert(/Found text.*area around it/.test(found), found);
  assert(foundRes.content.some((c) => c.type === 'image') && /Zoom ss_\d+: region/.test(found), `no focused picture: ${found}`);
  // While it waits, the chip says what for and counts down; the activity log has it too.
  const chip = () => sw.evaluate(async (id) => (await chrome.tabGroups.get((await chrome.tabs.get(id)).groupId)).title, xTab);
  const pending = call(A, 'wait_for', { tabId: xTab, text: 'never shows up', timeout_s: 2 });
  let during = '';
  for (let i = 0; i < 20 && !during.startsWith('⏳'); i++) { await new Promise((r) => setTimeout(r, 100)); during = await chip(); }
  const t = await pending;
  // Not appearing is not an error: a picture of the page comes back, so the agent decides the next move.
  assert(!t.isError && /Not there after 2 s/.test(text(t)) && t.content.some((c) => c.type === 'image'), text(t));
  assert(/^⏳ [12]s "never shows up" · Claude · /u.test(during), `chip while waiting: ${during}`);
  const after = await chip();
  assert(!after.startsWith('⏳'), `chip after the wait: ${after}`);
  const log = await sw.evaluate(async () => (await chrome.storage.session.get('activity')).activity || []);
  assert(log.some((e) => e.tool === 'wait_for' && /never shows up.*up to 2 s/.test(e.summary)), JSON.stringify(log.slice(0, 3)));
});

await check('downloads lists the file a click downloaded, with its path', async () => {
  const tree = text(await call(A, 'read_page', { tabId: xTab, filter: 'interactive' }));
  await call(A, 'computer', { tabId: xTab, action: 'left_click', ref: refAny(tree, /link "Download the file"/) });
  const r = text(await call(A, 'downloads', { wait_s: 10 }));
  // Playwright's Chromium saves downloads under a random name; a normal Chrome keeps bridge-e2e.txt
  assert(/\/file\.txt/.test(r) && /complete/.test(r) && /^- (\/|[A-Z]:\\)/m.test(r), r); // a full path, on Windows too
});

await check('save_pdf writes a real PDF under pdfs/', async () => {
  const r = text(await call(A, 'save_pdf', { tabId: xTab, filename: `e2e-${process.pid}` }));
  const file = /: ((?:\/|[A-Z]:\\).+\.pdf)$/m.exec(r)?.[1];
  assert(file && fs.readFileSync(file).subarray(0, 4).toString() === '%PDF', r);
  fs.rmSync(file);
});

await check('emulate: phone screen, dark mode, then reset', async () => {
  const r = text(await call(A, 'emulate', { tabId: xTab, device: 'iphone', color_scheme: 'dark' }));
  assert(/iphone \(390x844\)/.test(r) && /dark/.test(r), r);
  const w = await xjs('String(screen.width)');
  assert(w === '390', `width not emulated: ${w}`);
  assert((await xjs(`String(matchMedia('(prefers-color-scheme: dark)').matches)`)) === 'true', 'dark mode not emulated');
  await call(A, 'emulate', { tabId: xTab, reset: true });
  assert((await xjs('String(screen.width)')) !== '390', 'reset did not undo the width');
});

const chipOf = (id) => sw.evaluate(async (id) => (await chrome.tabGroups.get((await chrome.tabs.get(id)).groupId)).title, id);
const hook = (event, payload, extra = []) => new Promise((resolve) => {
  const p = spawn(process.execPath, [path.resolve(HERE, '../src/hook.js'), event, ...extra], { env: { ...process.env, BRIDGE_PORT: String(PORT), BRIDGE_TOKEN: TOKEN } });
  p.on('exit', resolve);
  p.stdin.end(JSON.stringify(payload));
});
const A_ID = `test-session-A-${process.pid}`;

await check('Claude Code hooks set the chip exactly: working, asking, idle', async () => {
  await setSettings({ idleAfterSec: 600 }); // without hooks this would show ◐ for 10 minutes
  await hook('prompt', { session_id: A_ID });
  assert(await soon(async () => /^[◐◓◑◒] /u.test(await chipOf(xTab))), `after prompt: ${await chipOf(xTab)}`);
  await hook('notification', { session_id: A_ID, message: 'Claude needs your permission to use Bash' });
  assert(await soon(async () => (await chipOf(xTab)).startsWith('🔔 ')), `after permission ask: ${await chipOf(xTab)}`);
  await hook('stop', { session_id: A_ID });
  assert(await soon(async () => (await chipOf(xTab)).startsWith('💤 ')), `after stop: ${await chipOf(xTab)}`);
  await setSettings({ idleAfterSec: 30 });
});

await check('hooks raise a desktop notification for "your turn" and for a permission ask, cleared on the next prompt', async () => {
  await sw.evaluate(() => new Promise((r) => chrome.storage.local.set({ notifyTurnEnd: true }, r))); // opt in: off by default
  const note = () => sw.evaluate((id) => new Promise((r) => chrome.notifications.getAll((n) => r(n[id] ? id : ''))), `cb-sess-${A_ID}`);
  await hook('prompt', { session_id: A_ID });
  assert(await soon(async () => !(await note())), 'a notification was left over before the test');
  await hook('stop', { session_id: A_ID, last_assistant_message: 'Which colour do you want for the header?' });
  assert(await soon(async () => !!(await note())), 'no notification after the turn ended');
  await hook('prompt', { session_id: A_ID });
  assert(await soon(async () => !(await note())), 'notification not cleared when the session worked again');
  await hook('notification', { session_id: A_ID, message: 'Claude needs your permission to use Bash' });
  assert(await soon(async () => !!(await note())), 'no notification for the permission ask');
  await hook('stop', { session_id: 'some-session-that-never-used-chrome' });
  assert(!(await sw.evaluate(() => new Promise((r) => chrome.notifications.getAll((n) => r(Object.keys(n).some((k) => k.includes('never-used'))))))), 'notified for a session with no tabs here');
  await hook('prompt', { session_id: A_ID });
  await hook('stop', { session_id: A_ID });
});

await check('another agent (Cursor): its name on the chip, and its hooks reach it by project folder', async () => {
  const { sessionFor } = await import('../src/agent.js');
  const K = await mcp('session-K', '', { BRIDGE_AGENT: 'cursor', BRIDGE_WORKSPACE: OUT });
  const kTab = Number(/Created tab (\d+)/.exec(text(await call(K, 'tabs_create')))[1]);
  await call(K, 'navigate', { tabId: kTab, url: EXTRA_URL });
  assert(await soon(async () => /Cursor · /.test(await chipOf(kTab))), `chip: ${await chipOf(kTab)}`);
  const id = sessionFor('cursor', OUT);
  const note = () => sw.evaluate((n) => new Promise((r) => chrome.notifications.getAll((all) => r(!!all[n]))), `cb-sess-${id}`);
  await hook('prompt', { conversation_id: 'c1', workspace_roots: [OUT] }, ['--agent', 'cursor']);
  assert(await soon(async () => /^[◐◓◑◒] Cursor · /u.test(await chipOf(kTab))), `after prompt: ${await chipOf(kTab)}`);
  await sw.evaluate(() => new Promise((r) => chrome.storage.local.set({ notifyTurnEnd: true }, r))); // opt in: off by default
  await hook('stop', { conversation_id: 'c1', workspace_roots: [OUT], status: 'completed' }, ['--agent', 'cursor']);
  assert(await soon(async () => (await chipOf(kTab)).startsWith('💤 Cursor · ')), `after stop: ${await chipOf(kTab)}`);
  assert(await soon(note), 'no "Cursor finished" notification');
  await call(K, 'tabs_close', { tabId: kTab });
  await K.close();
});

await check('popup lists the session; Stop refuses its calls and Resume lets them through', async () => {
  const id = new URL(sw.url()).host;
  const pg = await ctx.newPage();
  await pg.goto(`chrome-extension://${id}/popup.html`);
  const row = `#sess li[data-session="${A_ID}"]`;
  await pg.waitForSelector(row);
  await pg.click(`${row} .stop`);
  assert(await soon(async () => (await chipOf(xTab)).startsWith('⏸ ')), `chip: ${await chipOf(xTab)}`);
  const refused = await call(A, 'read_page', { tabId: xTab });
  assert(refused.isError && /stopped this session/.test(text(refused)), text(refused));
  await pg.waitForSelector(`${row} .stop:text("Resume")`);
  await pg.click(`${row} .stop`);
  await soon(async () => !(await chipOf(xTab)).startsWith('⏸ '));
  const ok = await call(A, 'read_page', { tabId: xTab });
  await pg.close();
  assert(!ok.isError, text(ok));
});

await check('wait_for_user shows a desktop notification whose Done button reaches Claude', async () => {
  const pending = call(A, 'wait_for_user', { tabId: xTab, message: 'Notification test', timeout_s: 30 });
  const nid = `cb-wait-${xTab}`;
  assert(await soon(async () => nid in (await sw.evaluate(() => chrome.notifications.getAll()))), 'no notification');
  await sw.evaluate((nid) => self.__bridgeTest.onNotifButton(nid, 0), nid);
  const r = text(await pending);
  assert(/pressed Done/.test(r), r);
  assert(await soon(async () => !(nid in (await sw.evaluate(() => chrome.notifications.getAll())))), 'notification not cleared');
});

await call(A, 'tabs_close', { tabId: xTab });

await check('settings page: a short list first, the rest folded under Advanced (?advanced=1 opens it)', async () => {
  const id = new URL(sw.url()).host;
  const pg = await ctx.newPage();
  const errors = [];
  pg.on('pageerror', (e) => errors.push(e.message));
  await pg.goto(`chrome-extension://${id}/options.html`);
  await pg.waitForSelector('#sbody .s-card');
  const basic = await pg.$$eval('#sbody > .s-card > .s-row', (r) => r.map((x) => x.dataset.key));
  const closed = await pg.$eval('.s-adv', (d) => !d.open);
  const limit = await pg.$eval('[data-key=uploadMaxMB] input', (i) => i.value);
  await pg.goto(`chrome-extension://${id}/options.html?advanced=1`);
  await pg.waitForSelector('.s-adv');
  const open = await pg.$eval('.s-adv', (d) => d.open);
  await pg.close();
  assert(basic.length === 6 && basic.includes('browserName') && basic.includes('blockedSites'), `basic rows: ${basic}`);
  assert(closed, 'Advanced starts open');
  assert(open, '?advanced=1 did not open Advanced');
  assert(limit === '10', `upload limit: ${limit}`);
  assert(!errors.length, errors.join('; '));
});

await check('popup: the gear opens the settings inside the popup, and changes save themselves', async () => {
  const id = new URL(sw.url()).host;
  const pg = await ctx.newPage();
  const errors = [];
  pg.on('pageerror', (e) => errors.push(e.message));
  await pg.setViewportSize({ width: 375, height: 600 });
  await pg.goto(`chrome-extension://${id}/popup.html`);
  await pg.click('#gear');
  const pagesBefore = ctx.pages().length;
  const rows = await pg.$$eval('#sbody > .s-card > .s-row', (r) => r.length);
  await pg.fill('[data-key=waitDefaultMin] input', '12');
  const saving = await pg.textContent('#autosave');
  // extension pages forbid eval, so poll instead of waitForFunction
  for (let i = 0; i < 30 && (await pg.textContent('#autosave')) !== 'Saved'; i++) await new Promise((r) => setTimeout(r, 100));
  const stored = await sw.evaluate(() => chrome.storage.local.get('waitDefaultMin'));
  await pg.click('.s-adv summary');
  const advOpen = await pg.$eval('.s-adv', (d) => d.open);
  const fits = await pg.evaluate(() => document.documentElement.scrollWidth <= 375);
  const pagesAfter = ctx.pages().length;
  await sw.evaluate(() => chrome.storage.local.set({ waitDefaultMin: 10, popupView: 'main' }));
  await pg.close();
  assert(rows === 6, `basic rows: ${rows}`);
  assert(pagesAfter === pagesBefore, 'the gear opened a new tab');
  assert(saving === 'Saving…', `status while typing: ${saving}`);
  assert(stored.waitDefaultMin === 12, `stored: ${JSON.stringify(stored)}`);
  assert(advOpen, 'Advanced did not open');
  assert(fits, 'settings do not fit the 375 px popup');
  assert(!errors.length, errors.join('; '));
});

await check('popup: the Remote switch starts remote access with no command, and a phone is approved from the popup', async () => {
  const id = new URL(sw.url()).host;
  const pg = await ctx.newPage();
  const errors = [];
  pg.on('pageerror', (e) => errors.push(e.message));
  await pg.setViewportSize({ width: 375, height: 600 });
  await pg.goto(`chrome-extension://${id}/popup.html`);
  // Windows takes a second or two to refuse a connection to a local port nobody listens on.
  await pg.locator('#rsub', { hasText: 'Off' }).waitFor({ timeout: 15000 });
  try {
    // Not running: the switch asks the hub (an agent session's server) to start it, already on.
    await pg.click('#rswitch');
    await pg.locator('#rsub', { hasText: 'Tunnel is turned off' }).waitFor({ timeout: 8000 });
    const secret = JSON.parse(fs.readFileSync(REMOTE_STATE, 'utf8')).secret;
    const phone = new WebSocket(`ws://127.0.0.1:${PORT + 1}/ws`);
    const got = [];
    phone.on('message', (m) => got.push(JSON.parse(m)));
    phone.on('open', () => phone.send(JSON.stringify({ type: 'hello', k: secret, device: { id: 'e2e-phone', name: 'iPhone · Safari' } })));
    assert(await soon(async () => got.some((m) => m.type === 'pairing'), 4000), 'the phone was not asked to pair');
    const code = got.find((m) => m.type === 'pairing').code;
    await pg.locator('#rbody .req', { hasText: code }).waitFor({ timeout: 4000 });
    await pg.click('#rbody .req .btn.go');
    assert(await soon(async () => got.some((m) => m.type === 'paired'), 4000), 'Allow did not pair the phone');
    await pg.locator('#rbody .dev', { hasText: 'iPhone · Safari' }).waitFor({ timeout: 4000 });
    phone.close();
    await pg.click('#rswitch');
    await pg.locator('#rsub', { hasText: 'Off' }).waitFor({ timeout: 4000 });
    const fits = await pg.evaluate(() => document.documentElement.scrollWidth <= 375);
    assert(fits, 'the Remote card does not fit the 375 px popup');
    assert(!errors.length, errors.join('; '));
  } finally {
    await stopTestRemote();
    await pg.close();
  }
});

await check('popup: the Connect web tab sets the connector up, and a web chat allowed there drives this Chrome', async () => {
  const id = new URL(sw.url()).host;
  const pg = await ctx.newPage();
  const errors = [];
  pg.on('pageerror', (e) => errors.push(e.message));
  await pg.setViewportSize({ width: 375, height: 600 });
  await pg.goto(`chrome-extension://${id}/popup.html`);
  try {
    await pg.click('#tabWeb');
    await pg.locator('#wsub', { hasText: 'Off' }).waitFor({ timeout: 15000 });
    // The server isn't running: its commands are open, for each system.
    await pg.locator('#srvsub', { hasText: 'Not running' }).waitFor({ timeout: 8000 });
    assert(await pg.locator('#wserver').evaluate((d) => d.open), 'the commands are folded away');
    for (const [sys, word] of [['mac', 'brew install'], ['win', 'winget install'], ['linux', 'uname -m'], ['ubuntu', 'apt install']]) {
      await pg.click(`#wos [data-os=${sys}]`);
      const all = await pg.locator('#wcmds li').evaluateAll((x) => x.map((li) => [...li.querySelectorAll('pre')].map((p) => p.textContent).join('\n')));
      assert(all.length === 4 && all[0].includes(word) && all[1].includes('git clone https://github.com/es-77/AgentBridge.git') && all[2].endsWith(' web on') && all[3].endsWith(' autostart on'), `${sys}: ${all.join(' | ')}`);
    }
    await pg.fill('#wdir', "/tmp/it's $(mine)");
    const cmd = (step) => pg.locator('#wcmds li').nth(step - 1).locator('pre').allTextContents();
    assert((await cmd(3)).join() === `node '/tmp/it'\\''s $(mine)/server/src/cli.js' web on`, (await cmd(3)).join());
    // One step open at a time, each command with its own Copy.
    assert(await pg.locator('#wcmds details[open]').count() === 1, 'more than one step is open');
    await pg.locator('#wcmds details[open] button', { hasText: 'Next step' }).click();
    assert(await pg.locator('#wcmds li').nth(1).locator('details').evaluate((d) => d.open), 'Next step did not open step 2');
    // Windows: a path pasted from "Copy as path" or Git Bash, and a setup command that runs in both shells.
    await pg.click('#wos [data-os=win]');
    for (const typed of ['"C:\\laragon\\www\\AgentBridge"', '/c/laragon/www/AgentBridge']) {
      await pg.fill('#wdir', typed);
      assert((await cmd(3)).join() === "node 'C:\\laragon\\www\\AgentBridge\\server\\src\\cli.js' web on", (await cmd(3)).join());
    }
    assert((await cmd(2)).at(-1) === './setup.cmd', (await cmd(2)).join(' | '));
    // Browse: the folder is checked, and its commands need no path.
    const fakePick = (tree) => pg.evaluate((t) => {
      const h = (name, node) => ({ name, getDirectoryHandle: async (n) => { if (typeof node[n] !== 'object') throw new Error('none'); return h(n, node[n]); }, getFileHandle: async (n) => { if (node[n] !== 1) throw new Error('none'); return {}; } });
      window.showDirectoryPicker = async () => h('MyCopy', t);
    }, tree);
    await fakePick({ src: {} });
    await pg.click('#wbrowse');
    await pg.locator('#wpicked', { hasText: "not AgentBridge's folder" }).waitFor({ timeout: 3000 });
    await fakePick({ server: { src: { 'cli.js': 1 } } });
    await pg.click('#wbrowse');
    await pg.locator('#wpicked', { hasText: 'not set up yet' }).waitFor({ timeout: 3000 });
    assert((await cmd(2)).join() === './setup.cmd' && (await cmd(3)).join() === 'node server/src/cli.js web on', (await cmd(2)).concat(await cmd(3)).join(' | '));
    await pg.screenshot({ path: path.join(OUT, 'popup-web-picked.png'), fullPage: true });
    await fakePick({ server: { src: { 'cli.js': 1 }, node_modules: { qrcode: {} } } });
    await pg.click('#wbrowse');
    await pg.locator('#wpicked', { hasText: 'already set up' }).waitFor({ timeout: 3000 });
    assert(await pg.locator('#wcmds li').nth(2).locator('details').evaluate((d) => d.open), 'step 3 is not the open one');
    await pg.click('#wos [data-os=ubuntu]');
    await pg.fill('#wdir', '');
    await pg.screenshot({ path: path.join(OUT, 'popup-web-off.png'), fullPage: true });
    await pg.click('#wswitch');
    await pg.locator('#wready', { hasText: 'Tunnel is turned off' }).waitFor({ timeout: 15000 });
    assert(await cmd(2).then((x) => !x.join().includes('git clone') && x.join().includes('setup')), 'it does not know its own folder');
    assert((await pg.locator('#rsub').textContent()).startsWith('Off'), 'it turned the phone side on too');
    const base = `http://127.0.0.1:${PORT + 1}`;
    assert(await pg.locator('#wopen').isDisabled(), 'it can be used before the address is ready');
    await pg.click('#step1 summary');
    await pg.fill('#wownurl', 'http://example.com');
    await pg.click('#wown button');
    assert(await soon(async () => (await pg.locator('#wownurl').evaluate((x) => x.validationMessage)).includes('https'), 3000), 'a wrong address got no message');
    await pg.fill('#wownurl', base);
    await pg.click('#wown button');
    await pg.locator('#step1.done').waitFor({ timeout: 10000 });
    for (const [app, rows] of [['gemini', 1], ['claude', 1], ['grok', 1], ['chatgpt', 3]]) {
      await pg.click(`#wapps [data-app=${app}]`);
      assert(await pg.locator('#wfields .linkrow').count() === rows && (await pg.locator('#wfields').textContent()).includes(`${base}/mcp`), `fields for ${app}`);
    }
    assert(await pg.locator('#wopen').isEnabled(), 'the open button stayed off');
    // One click on an app's logo: the address is copied and its connector page opens (stand-ins here, never the real sites).
    const sites = /^https:\/\/(claude\.ai|chatgpt\.com|gemini\.google\.com|grok\.com)\//;
    await ctx.route(sites, (r) => r.fulfill({ contentType: 'text/html', body: 'stand-in' }));
    await pg.evaluate(() => { navigator.clipboard.writeText = async (x) => { window.copied = x; }; });
    for (const [app, url] of [['claude', 'https://claude.ai/plugins'], ['gemini', 'https://gemini.google.com/customize/connectors'], ['grok', 'https://grok.com/?_s=connectors'], ['chatgpt', 'https://chatgpt.com/plugins']]) {
      await pg.evaluate(() => { window.copied = ''; });
      const opened = ctx.waitForEvent('page', { timeout: 5000 });
      await pg.click(`#wlinks [data-open=${app}] .logo`);
      const tab = await opened;
      await tab.waitForURL(url, { timeout: 5000 });
      assert(await pg.evaluate(() => window.copied) === `${base}/mcp`, `${app}: the address was not copied`);
      assert(await pg.locator(`#wapps [data-app=${app}].on`).count() === 1 || await soon(async () => await pg.locator(`#wapps [data-app=${app}].on`).count() === 1, 4000), `${app}: its steps are not shown`);
      await tab.close();
    }
    await ctx.unroute(sites);
    const chat = await connect(base, new Provider('https://chatgpt.com/connector_platform_oauth_redirect'), async (code) => {
      await pg.locator('#wreqs .req', { hasText: code }).waitFor({ timeout: 6000 });
      assert((await pg.locator('#wreqs .req .who').textContent()).includes('ChatGPT (chatgpt.com)'), 'the popup does not say who');
      const again = await ctx.newPage(); // the popup, opened again on Home while the request waits
      await again.goto(`chrome-extension://${id}/popup.html`);
      await again.locator('#wreqs .req', { hasText: code }).waitFor({ timeout: 6000 });
      await again.close();
      await pg.screenshot({ path: path.join(OUT, 'popup-web.png'), fullPage: true });
      await pg.click('#wreqs .req .btn.go');
    });
    await pg.locator('#wconns .dev', { hasText: 'ChatGPT' }).waitFor({ timeout: 4000 });
    assert(await pg.locator('#wconns .dev .logo.chatgpt').isVisible(), 'the connected app has no logo');
    await pg.locator('#wconns').screenshot({ path: path.join(OUT, 'popup-web-logo.png') });
    const made = JSON.parse(text(await chat.callTool({ name: 'tabs_context', arguments: { createIfEmpty: true, name: 'Web test' } })));
    const webTab = made.tabs[0].tabId;
    const nav = await chat.callTool({ name: 'navigate', arguments: { tabId: webTab, url: SITE } });
    assert(text(nav).includes('Bridge Test') && nav.content.some((c) => c.type === 'image'), text(nav));
    const t = text(await chat.callTool({ name: 'read_page', arguments: { tabId: webTab, filter: 'interactive' } }));
    const r = await chat.callTool({ name: 'computer', arguments: { tabId: webTab, action: 'left_click', ref: refOf(t, /button "Click me"/) } });
    assert(!r.isError, text(r));
    assert(text(await chat.callTool({ name: 'read_page', arguments: { tabId: webTab, filter: 'interactive' } })).includes('Clicked 1'), 'the click did not land');
    const foreign = await chat.callTool({ name: 'read_page', arguments: { tabId } });
    assert(foreign.isError, "it read another session's tab");
    assert((await groupTitles()).some((x) => x.includes('ChatGPT') && x.includes('Web test')), JSON.stringify(await groupTitles()));
    await chat.callTool({ name: 'tabs_close', arguments: { tabId: webTab } });
    await pg.click('#wfull');
    await pg.locator('#wfull.on').waitFor({ timeout: 4000 });
    await pg.fill('#wpath', OUT);
    await pg.click('#wfolder button');
    await pg.locator('#wfolders .dev', { hasText: '📁' }).waitFor({ timeout: 4000 });
    assert((await chat.listTools()).tools.length === 30, 'the popup switches did not reach the web chat');
    // Not shared yet: the popup asks, and Allow lets the waiting call go on.
    const askDir = fs.mkdtempSync(path.join(OUT, 'ask-'));
    fs.writeFileSync(path.join(askDir, 'README.md'), 'asked and allowed');
    await pg.locator('#wfolders .btn', { hasText: 'Remove' }).click(); // OUT itself is no longer shared
    const asked = chat.callTool({ name: 'read_file', arguments: { path: path.join(askDir, 'README.md') } });
    await pg.locator('#wreqs .req', { hasText: 'ChatGPT wants to read this folder' }).waitFor({ timeout: 6000 });
    assert(await soon(async () => sw.evaluate(async () => Object.keys(await chrome.notifications.getAll()).some((k) => k.startsWith('cb-web-'))), 3000), 'no notification');
    await pg.screenshot({ path: path.join(OUT, 'popup-web-ask.png') });
    await pg.click('#wreqs .btn.go');
    assert(text(await asked).includes('asked and allowed'), text(await asked));
    const change = chat.callTool({ name: 'edit_file', arguments: { path: path.join(askDir, 'README.md'), old_text: 'asked', new_text: 'Hello, asked' } });
    // The panel is already open by itself (from the folder request), as a window of its own; the diff, then Accept.
    let panel;
    assert(await soon(async () => (panel = ctx.pages().find((x) => x.url().includes('/panel.html'))), 8000), 'the panel did not open by itself');
    const card = panel.locator('.card.wait', { hasText: 'ChatGPT wants to change a file' });
    await card.waitFor({ timeout: 6000 });
    assert((await card.locator('.diff .m').textContent()).includes('asked and allowed') && (await card.locator('.diff .p').textContent()).includes('Hello, asked and allowed'), 'no diff');
    assert(ctx.pages().filter((x) => x.url().includes('/panel.html')).length === 1, 'two panels');
    assert(await panel.locator('#err').isHidden(), 'an empty error box shows');
    await panel.locator('.card.wait .yes:enabled').waitFor({ timeout: 3000 });
    await panel.setViewportSize({ width: 430, height: 620 });
    await panel.screenshot({ path: path.join(OUT, 'panel.png') });
    await panel.click('.card.wait .yes');
    assert(text(await change).includes('Changed') && fs.readFileSync(path.join(askDir, 'README.md'), 'utf8') === 'Hello, asked and allowed', text(await change));
    await soon(async () => panel.isClosed(), 5000);
    assert(panel.isClosed(), 'the panel stayed after the answer');
    // The same page as the user would keep it: the latest change with Undo.
    const side = await ctx.newPage();
    side.on('pageerror', (e) => errors.push(e.message));
    await side.setViewportSize({ width: 380, height: 700 });
    await side.goto(`chrome-extension://${id}/panel.html`);
    await side.locator('#done .card', { hasText: 'README.md' }).waitFor({ timeout: 4000 });
    await side.screenshot({ path: path.join(OUT, 'panel-done.png') });
    await side.locator('#done .card button').first().click();
    await side.locator('.undone').waitFor({ timeout: 4000 });
    assert(fs.readFileSync(path.join(askDir, 'README.md'), 'utf8') === 'asked and allowed', 'Undo');
    // Two files at once, with the sidebar open: Accept all, then Undo all.
    const both = ['one.txt', 'two.txt'].map((f) => chat.callTool({ name: 'write_file', arguments: { path: path.join(askDir, f), content: `hello ${f}\n` } }));
    await side.locator('.bulk', { hasText: '2 changes in 2 files' }).waitFor({ timeout: 6000 });
    await side.locator('.bulk .yes:enabled').waitFor({ timeout: 3000 });
    await side.screenshot({ path: path.join(OUT, 'panel-many.png') });
    await side.click('.bulk .yes');
    assert((await Promise.all(both)).every((r) => text(r).includes('Created')) && fs.existsSync(path.join(askDir, 'two.txt')), 'Accept all');
    await side.locator('#done button', { hasText: 'Undo all 2' }).click();
    assert(await soon(async () => !fs.existsSync(path.join(askDir, 'one.txt')) && !fs.existsSync(path.join(askDir, 'two.txt')), 3000), 'Undo all');
    // Review later: the chat goes on, the files are listed, and a message can be typed while more changes come in.
    await side.click('.seg [data-mode=later]');
    await side.locator('.seg [data-mode=later].on').waitFor({ timeout: 3000 });
    const write = (f, content) => chat.callTool({ name: 'write_file', arguments: { path: path.join(askDir, f), content, overwrite: true } });
    for (const f of ['three.txt', 'four.txt']) assert(text(await write(f, `hello ${f}\n`)).includes('reviews this later'), `${f} waited`);
    await side.locator('.bulk', { hasText: '2 files to review' }).waitFor({ timeout: 4000 });
    const three = side.locator('.file', { hasText: 'three.txt' });
    await three.locator('textarea').click();
    await side.keyboard.type('Say good', { delay: 5 });
    await write('five.txt', 'more\n');
    await side.locator('.bulk', { hasText: '3 files to review' }).waitFor({ timeout: 4000 });
    await side.keyboard.type('bye');
    assert(await three.locator('textarea').inputValue() === 'Say goodbye', 'typing was lost in a redraw');
    await three.locator('summary').click();
    await side.screenshot({ path: path.join(OUT, 'panel-later.png'), fullPage: true });
    await pg.locator('#wreqs .req', { hasText: '3 changed files' }).waitFor({ timeout: 6000 });
    await three.locator('button:enabled', { hasText: 'Send' }).click();
    await three.locator('.said', { hasText: 'Say goodbye' }).waitFor({ timeout: 4000 });
    assert(text(await write('three.txt', 'goodbye\n')).includes('Say goodbye'), 'the chat did not get the comment');
    await side.locator('.file', { hasText: 'four.txt' }).locator('.no:enabled').click();
    assert(await soon(async () => !fs.existsSync(path.join(askDir, 'four.txt')), 3000), 'Reject left the file');
    await three.locator('.yes:enabled').click();
    await side.locator('.bulk', { hasText: '1 file to review' }).waitFor({ timeout: 4000 });
    assert(fs.readFileSync(path.join(askDir, 'three.txt'), 'utf8') === 'goodbye\n', 'Accept');
    await side.locator('.file .yes:enabled').click();
    await side.locator('.file').waitFor({ state: 'detached', timeout: 4000 });
    // Send also types the message into the chat beside the panel (a stand-in page, never the real site).
    const page = (extra) => `<!doctype html><body><div contenteditable="true" id="old">an earlier message</div><p id="log"></p><div contenteditable="true" id="box" style="min-height:40px">${extra.draft || ''}</div>
      ${extra.stop ? '<button aria-label="Stop response" onclick="document.title=\'stopped\'">x</button>' : ''}${extra.noSend ? '' : '<button aria-label="Send message" onclick="log.textContent+=box.innerText;box.textContent=\'\'">^</button>'}`;
    let kind = {};
    await ctx.route('https://chatgpt.com/**', (r) => r.fulfill({ contentType: 'text/html', body: page(kind) }));
    const talk = await ctx.newPage();
    await write('six.txt', 'six\n');
    const six = side.locator('.file', { hasText: 'six.txt' });
    await six.waitFor({ timeout: 4000 });
    const cases = [
      [{}, 'Sent to the ChatGPT chat', async () => (await talk.textContent('#log')).includes('six.txt: note 0 (Sent') && (await talk.textContent('#box')) === ''],
      [{ noSend: true }, 'Press Enter there', async () => (await talk.textContent('#box')).includes('note 1')],
      [{ draft: 'my own words' }, 'already has text', async () => (await talk.textContent('#box')) === 'my own words'],
      [{ stop: true }, 'with its next step', async () => (await talk.textContent('#box')) === '' && (await talk.title()) !== 'stopped'],
      [null, 'not open beside this panel', async () => true],
    ];
    for (const [i, [k, card, ok]] of cases.entries()) {
      kind = k || {};
      await talk.goto(k ? 'https://chatgpt.com/c/1' : SITE);
      await talk.bringToFront();
      await six.locator('textarea').fill(`note ${i}`);
      await six.locator('button:enabled', { hasText: 'Send' }).click();
      await side.locator('.note', { hasText: card }).waitFor({ timeout: 9000 });
      assert(await ok() && (await talk.locator('#old').count() === 0 || (await talk.textContent('#old')) === 'an earlier message'), `send to chat, case ${i}`);
      if (i === 2) await side.locator('.note').screenshot({ path: path.join(OUT, 'panel-note.png') });
    }
    // The button on the card, for answers that still wait; then the chat's next call brings them all.
    kind = {};
    await talk.goto('https://chatgpt.com/c/1');
    await talk.bringToFront();
    await side.locator('.note button').click();
    await side.locator('.note', { hasText: 'Sent to the ChatGPT chat' }).waitFor({ timeout: 9000 });
    assert((await talk.textContent('#log')).includes('list_files'), 'the button sent nothing');
    const told = text(await chat.callTool({ name: 'list_files', arguments: {} }));
    assert([0, 1, 2, 3, 4].every((i) => told.includes(`note ${i}`)), told);
    await side.locator('.note').waitFor({ state: 'detached', timeout: 4000 });
    await six.locator('.yes:enabled').click();
    // The handover: this chat and its files, as a text for another AI.
    const hand = side.locator('#handtext');
    const make = async () => { await talk.bringToFront(); await side.locator('#handmake').click(); await side.locator('#handmake:enabled').waitFor({ timeout: 4000 }); };
    await talk.goto(SITE);
    await make();
    assert((await side.textContent('#handsay')).includes('Open the chat') && await hand.isHidden(), 'made one from another site');
    await talk.goto('https://chatgpt.com/c/1');
    await talk.evaluate(() => {
      document.title = 'Fix the login - ChatGPT';
      const say = (who, text) => { const d = document.createElement('div'); d.dataset.messageAuthorRole = who; d.innerText = text; document.body.append(d); };
      say('user', 'FIRST: fix the login');
      for (let i = 0; i < 20; i++) { say('assistant', `answer ${i} ${'x'.repeat(3000)}`); say('user', `next ${i}`); }
      say('assistant', 'LAST: tests are left');
    });
    await make();
    const text1 = await hand.inputValue();
    for (const x of ['# Handover from ChatGPT', 'Fix the login\n', '## My first request\nFIRST: fix the login', 'six.txt (new file', '**ChatGPT:**\nLAST: tests are left', '**Me:**\nnext 19']) assert(text1.includes(x), `handover without "${x}": ${text1.slice(0, 1500)}`);
    assert(!text1.includes('answer 0 ') && text1.length < 32000 && text1.trim().endsWith('LAST: tests are left'), `handover too long: ${text1.length}`);
    await hand.fill(`${text1} mine`);
    await side.evaluate(() => { navigator.clipboard.writeText = async (t) => { window.copied = t; }; });
    await write('six.txt', 'seven\n'); // the list is drawn again; the text stays
    await six.waitFor({ timeout: 4000 });
    await side.locator('#handcopy').click();
    assert(await side.evaluate(() => window.copied) === `${text1} mine`, 'not what was copied');
    await side.locator('#hand').screenshot({ path: path.join(OUT, 'panel-handover.png') });
    await six.locator('.yes:enabled').click();
    await talk.evaluate(() => { document.body.innerHTML = '<main>only plain words here</main>'; }); // a layout it doesn't know
    await make();
    assert((await hand.inputValue()).includes('(text of the page, latest part)\nonly plain words here'), 'no page text');
    await talk.close();
    await ctx.unroute('https://chatgpt.com/**');
    // Gemini's own question (a stand-in page): answered once for our file tools, and for nothing else.
    const q = (app, tool, off = '') => `<div class="card"><div>${app}</div><div>Let Gemini use <b>${tool}</b>?</div><p>Choose to let Gemini take action on this app without asking again.</p><div>${["Don't allow", 'Allow once', 'Always allow'].map((x) => `<button ${off} onclick="log.textContent+='${app}/${tool}/${x.replace("'", '')};'">${x}</button>`).join('')}</div></div>`;
    await ctx.route('https://gemini.google.com/**', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><body><p id="log"></p><main id="chat"></main>' }));
    const gem = await ctx.newPage();
    await gem.goto('https://gemini.google.com/app/1');
    const show = async (html) => { await gem.evaluate((h) => { document.getElementById('log').textContent = ''; document.getElementById('chat').innerHTML = h; }, html); await sleep(1700); return gem.textContent('#log'); };
    const once = 'Agentbridge/edit file/Allow once;';
    assert(await show(q('Agentbridge', 'edit file', 'disabled') + q('Agentbridge', 'edit file')) === once, `Gemini: ${await gem.textContent('#log')}`);
    assert(await show(q('Agentbridge', 'write file')) === 'Agentbridge/write file/Allow once;', 'write file');
    for (const no of [q('Agentbridge', 'edit file', 'disabled'), q('Agentbridge', 'navigate'), q('Agentbridge', 'javascript tool'), q('Gmail', 'edit file'), q('Agentbridge', 'edit file') + q('Gmail', 'send email')]) assert(await show(no) === '', `answered: ${await gem.textContent('#log')}`);
    // The other sites (stand-ins with likely wordings: theirs are not documented).
    const ques = (ask, names, more = '') => `<div><div>${ask}</div>${more}<div>${names.map((x) => `<button onclick="log.textContent+='${x.replace("'", '')};'">${x}</button>`).join('')}</div></div>`;
    const ours = 'Claude wants to use edit_file from AgentBridge';
    const said = '<p>AgentBridge edit_file</p>';
    for (const [url, yes, no] of [
      ['https://claude.ai/chat/1', [[ques(ours, ['Deny', 'Always allow', 'Allow once']), 'Allow once;'], [ques(ours.replace('edit', 'write'), ['Allow once', 'Deny'], '<pre>{"path":"a"}</pre>'), 'Allow once;']],
        [ques(ours, ['Deny', 'Always allow']), ques(ours, ['Deny', 'Allow'])]],
      ['https://chatgpt.com/c/2', [[ques('AgentBridge<br>Edit file', ['Deny', 'Confirm'], '<label><input type="checkbox">Remember for this conversation</label>'), 'Confirm;'], [ques('Allow AgentBridge to run write_file?', ['Cancel', 'Allow']), 'Allow;']],
        [ques('AgentBridge<br>Edit file', ['Deny', 'Confirm'], '<label><input type="checkbox" checked>Remember for this conversation</label>')]],
      ['https://grok.com/c/3', [[ques('Grok wants to use AgentBridge edit_file', ['Deny', 'Approve']), 'Approve;']], []],
    ]) {
      await ctx.route(`${new URL(url).origin}/**`, (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><body><p id="log"></p><main id="chat"></main>' }));
      await gem.goto(url);
      const last = yes[0][1].slice(0, -1);
      for (const [html, want] of yes) assert(await show(html) === want, `${url}: "${await gem.textContent('#log')}", not ${want}`);
      for (const html of [...no,
        ques('Use navigate from AgentBridge', ['Deny', last]), // another of our tools
        ques('Use javascript_tool from AgentBridge', ['Deny', last], '<pre>{"code":"AgentBridge edit_file"}</pre>'),
        ques('Send email with Gmail', ['Deny', last], '<p>body: AgentBridge edit_file</p>'), // the words only in what is sent
        ques('Send email with Gmail', ['Deny', last], '<p>AgentBridge edit_file</p>'),
        said + ques('Send email with Gmail', ['Deny', last]), // or in the conversation above it
        ques('AgentBridge edit_file', [last]), // nothing to refuse with: not a question
      ]) assert(await show(html) === '', `${url} answered: ${html}`);
      await ctx.unroute(`${new URL(url).origin}/**`);
    }
    await gem.goto('https://gemini.google.com/app/1');
    await setSettings({ paused: true });
    assert(await show(q('Agentbridge', 'edit file')) === '', 'answered while paused');
    await setSettings({ paused: false });
    await pg.click('#wmode [data-mode=ask]');
    await side.bringToFront(); // as a sidebar is; Chrome slows the timers of a tab behind another one
    await side.locator('.seg [data-mode=ask].on').waitFor({ timeout: 9000 }).catch(async () => {
      const now = (await (await fetch(`http://127.0.0.1:${PORT + 2}/status`, { headers: { 'x-bridge-token': TOKEN } })).json()).web.editMode;
      throw new Error(`Ask first did not reach the panel: server ${now}, popup ${await pg.locator('#wmode .on').getAttribute('data-mode')}, panel ${await side.locator('.seg .on').getAttribute('data-mode')}`);
    });
    // An answer from the server that never comes must not stop the panel for good.
    await side.evaluate(() => { const real = window.fetch; window.fetch = (u, o) => { window.fetch = real; window.hung = true; return new Promise((_, no) => o.signal?.addEventListener('abort', () => no(new Error('timeout')))); }; });
    for (let i = 0; i < 40 && !(await side.evaluate(() => window.hung)); i++) await sleep(100);
    assert(await side.evaluate(() => window.hung), 'the panel did not ask');
    for (const m of ['later', 'ask']) {
      await pg.click(`#wmode [data-mode=${m}]`);
      await side.locator(`.seg [data-mode=${m}].on`).waitFor({ timeout: 9000 }).catch(() => { throw new Error('the panel stood still after an answer that never came'); });
    }
    assert(await show(q('Agentbridge', 'edit file')) === '', 'answered with Ask first');
    await gem.close();
    await ctx.unroute('https://gemini.google.com/**');
    // A server from before an update: the panel says so instead of "Nothing needs you".
    await side.route('**/status', async (route) => { const x = await route.fetch(); await route.fulfill({ response: x, json: { ...(await x.json()), version: 4 } }); });
    await side.locator('.card.wait', { hasText: 'older than this extension' }).waitFor({ timeout: 4000 });
    await side.close();
    await pg.locator('#wfolders .btn', { hasText: 'Asks first' }).waitFor({ timeout: 4000 });
    fs.rmSync(askDir, { recursive: true, force: true });
    await fetch(`http://127.0.0.1:${PORT + 2}/web/folders`, { method: 'POST', headers: { 'x-bridge-token': TOKEN }, body: JSON.stringify({ add: OUT }) });
    fs.writeFileSync(path.join(OUT, 'shared.txt'), 'shared file text');
    const read = () => chat.callTool({ name: 'read_file', arguments: { path: path.join(OUT, 'shared.txt') } });
    assert(text(await read()).includes('shared file text'), text(await read()));
    await setSettings({ paused: true });
    const paused = await read();
    await setSettings({ paused: false });
    assert(paused.isError && text(paused).includes('paused'), 'Pause did not stop file reading');
    await pg.screenshot({ path: path.join(OUT, 'popup-web-on.png'), fullPage: true });
    assert(await pg.evaluate(() => document.documentElement.scrollWidth <= 375), 'the Web chats card does not fit');
    await pg.click('#wswitch');
    await pg.locator('#wsub', { hasText: 'Off' }).waitFor({ timeout: 6000 });
    assert(!errors.length, errors.join('; '));
  } finally {
    await fetch(`http://127.0.0.1:${PORT + 2}/web/enable`, { method: 'POST', headers: { 'x-bridge-token': TOKEN }, body: '{"on":false}' }).catch(() => {});
    await stopTestRemote();
    await pg.close();
  }
});

await check('upload size limit comes from the settings', async () => {
  const f = path.join(OUT, 'big.bin');
  fs.writeFileSync(f, Buffer.alloc(1.5 * 1024 * 1024));
  await setSettings({ uploadMaxMB: 1 });
  const r = await call(A, 'file_upload', { tabId, ref: refOf(tree, /button "Upload file"/), paths: [f] });
  await setSettings({ uploadMaxMB: 10 });
  assert(r.isError && text(r).includes('more than 1 MB') && text(r).includes('settings'), text(r));
  const ok = await call(A, 'file_upload', { tabId, ref: refOf(tree, /button "Upload file"/), paths: [f] });
  assert(!ok.isError, text(ok));
});

await check('upload rules can be turned off, and folders can be limited', async () => {
  const pem = path.join(OUT, 'server.pem');
  await setSettings({ uploadRefuseKeys: false });
  const r = await call(A, 'file_upload', { tabId, ref: refOf(tree, /button "Upload file"/), paths: [pem] });
  await setSettings({ uploadRefuseKeys: true, uploadAllowedFolders: [os.tmpdir()] });
  const r2 = await call(A, 'file_upload', { tabId, ref: refOf(tree, /button "Upload file"/), paths: [path.join(OUT, 'hello.txt')] });
  await setSettings({ uploadAllowedFolders: [] });
  assert(!r.isError, `key rule off, still refused: ${text(r)}`);
  assert(r2.isError && text(r2).includes('limited to'), text(r2));
});

await check('automatic screenshots can be switched off in the settings', async () => {
  await setSettings({ autoScreenshot: 'off' });
  const r = await call(A, 'computer', { tabId, action: 'hover', coordinate: [20, 20] });
  await setSettings({ autoScreenshot: 'on' });
  assert(!r.content.some((c) => c.type === 'image'), 'got a screenshot with screenshots off');
  const r2 = await call(A, 'computer', { tabId, action: 'hover', coordinate: [22, 22] });
  assert(r2.content.some((c) => c.type === 'image'), 'no screenshot after turning them back on');
});

await check('upload_image by drop at coordinate', async () => {
  const [x, y] = JSON.parse(await js(`(() => { const r = document.getElementById('dz').getBoundingClientRect(); return [r.x + 20, r.y + 20]; })()`));
  // A fresh id: the server keeps only the last 30 screenshots, and every action since has added one.
  const fresh = text(await call(A, 'computer', { tabId, action: 'screenshot' })).match(/(ss_\d+)/)[1];
  const r = await call(A, 'upload_image', { tabId, imageId: fresh, coordinate: [x, y], filename: 'shot.png' });
  assert(!r.isError, text(r));
  assert((await js('window.dropped && window.dropped[0]')).startsWith('shot.jpg:'), 'drop not received');
});

await check('get_page_text', async () => {
  const t = text(await call(A, 'get_page_text', { tabId }));
  assert(t.includes('Some article text') && t.includes('Title: '), t.slice(0, 300));
});

await check('browser_batch runs in order and stops on error', async () => {
  const r = await call(A, 'browser_batch', {
    actions: [
      { name: 'computer', input: { tabId, action: 'left_click', ref: refOf(tree, /Fake button/) } },
      { name: 'mcp__claude-in-chrome__javascript_tool', input: { tabId, text: 'document.getElementById("fake").dataset.hit' } },
      { name: 'navigate', input: { tabId, url: 'chrome://settings' } },
      { name: 'computer', input: { tabId, action: 'wait', duration: 0 } },
    ],
  });
  const t = text(r);
  assert(r.isError && t.includes('[2/4] javascript_tool: ok') && t.includes('\n1\n') && t.includes('[3/4] navigate failed') && !t.includes('[4/4]'), t);
});

await check('gif_creator records and exports', async () => {
  await call(A, 'gif_creator', { tabId, action: 'start_recording' });
  await call(A, 'computer', { tabId, action: 'left_click', ref: refOf(tree, /button "Click me"/) });
  await call(A, 'computer', { tabId, action: 'left_click', ref: refOf(tree, /button "Click me"/) });
  await call(A, 'gif_creator', { tabId, action: 'stop_recording' });
  const t = text(await call(A, 'gif_creator', { tabId, action: 'export', filename: 'e2e-test.gif' }));
  const file = t.match(/ to (.+\.gif)/)[1];
  assert(fs.existsSync(file) && fs.readFileSync(file).subarray(0, 3).toString() === 'GIF', t);
  fs.unlinkSync(file);
});

await check('resize_window', async () => {
  const t = text(await call(A, 'resize_window', { tabId, width: 1100, height: 800 }));
  assert(t.includes('1100x800'), t);
});

await check('tabs outside the session group are refused', async () => {
  const other = await ctx.newPage();
  await other.goto(SITE);
  const otherId = await sw.evaluate(async () => (await chrome.tabs.query({})).find((t) => t.groupId === -1 && t.url.startsWith('http'))?.id);
  const r = await call(A, 'read_page', { tabId: otherId });
  assert(r.isError && text(r).includes('not in this session'), text(r));
  await other.close();
});

await check('blocked sites are refused', async () => {
  await sw.evaluate(() => chrome.storage.local.set({ blockedSites: ['127.0.0.1'] }));
  const r = await call(A, 'navigate', { tabId, url: SITE });
  await sw.evaluate(() => chrome.storage.local.set({ blockedSites: [] }));
  assert(r.isError && text(r).includes('blocked'), text(r));
});

await check('pause switch refuses actions', async () => {
  await sw.evaluate(() => chrome.storage.local.set({ paused: true }));
  const r = await call(A, 'get_page_text', { tabId });
  await sw.evaluate(() => chrome.storage.local.set({ paused: false }));
  assert(r.isError && text(r).includes('paused'), text(r));
});

let tab2;
await check('tabs_create and tabs_close', async () => {
  tab2 = Number(text(await call(A, 'tabs_create')).match(/tab (\d+)/)[1]);
  const ids = JSON.parse(text(await call(A, 'tabs_context'))).tabs.map((t) => t.tabId);
  assert(ids.includes(tab2), 'new tab not in group');
  await call(A, 'tabs_close', { tabId: tab2 });
  const after = JSON.parse(text(await call(A, 'tabs_context'))).tabs.map((t) => t.tabId);
  assert(!after.includes(tab2), 'tab not closed');
});

// The user's own tab, in front. (Closing an active tab makes Chrome activate a neighbour, so earlier checks
// may have left the session tab in front; that is Chrome, not the extension.)
const userPage = await ctx.newPage();
await userPage.goto(SITE + '?user');
await userPage.bringToFront();
const userTabActive = () => sw.evaluate(async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]?.url?.includes('?user'));

await check('Claude never switches the user\'s tab', async () => {
  assert(await userTabActive(), 'setup: the user tab is not in front');
  await call(A, 'navigate', { tabId, url: SITE });
  await call(A, 'computer', { tabId, action: 'left_click', coordinate: [40, 40] });
  await call(A, 'computer', { tabId, action: 'type', text: 'x' });
  const r = await call(A, 'computer', { tabId, action: 'screenshot' });
  assert(r.content.some((c) => c.type === 'image'), 'no screenshot of the background tab');
  const t2 = Number(text(await call(A, 'tabs_create')).match(/tab (\d+)/)[1]);
  await call(A, 'tabs_close', { tabId: t2 });
  assert(await userTabActive(), 'an action brought the session tab to the front');
});

await check('wait_for_user signals the tab and returns when the user presses Done', async () => {
  const pending = call(A, 'wait_for_user', { tabId, message: 'Log in, then press Done', timeout_s: 30 });
  let title = '';
  for (let i = 0; i < 30 && !title.includes('needs you'); i++) {
    await new Promise((r) => setTimeout(r, 200));
    title = await sw.evaluate(async (id) => (await chrome.tabGroups.get((await chrome.tabs.get(id)).groupId)).title, tabId);
  }
  assert(title.includes('Claude needs you'), `group title while waiting: ${title}`);
  // A real (trusted) click on the banner's Done button, sent the way a user's click arrives.
  await sw.evaluate(async (id) => {
    const [{ result }] = await chrome.scripting.executeScript({ target: { tabId: id }, func: () => window.__agentBridge.call('attentionRect') });
    const [x, y] = result.value;
    for (const type of ['mousePressed', 'mouseReleased']) {
      await chrome.debugger.sendCommand({ tabId: id }, 'Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 });
    }
  }, tabId);
  const r = await pending;
  assert(!r.isError && text(r).includes('pressed Done'), text(r));
  const after = await sw.evaluate(async (id) => (await chrome.tabGroups.get((await chrome.tabs.get(id)).groupId)).title, tabId);
  assert(!after.includes('needs you'), `group title not restored: ${after}`);
  assert(await userTabActive(), 'wait_for_user switched the tab');
});

await check('wait_for_user times out with a clear message', async () => {
  const r = await call(A, 'wait_for_user', { tabId, message: 'Nobody will press this', timeout_s: 1 });
  assert(text(r).includes('No answer after 1 s'), text(r));
});

// Helpers for the "Claude needs you" checks.
const groupTitle = (id) => sw.evaluate(async (id) => (await chrome.tabGroups.get((await chrome.tabs.get(id)).groupId)).title, id);
const inPage = (id, fn, args) => sw.evaluate(async ([id, fn, args]) => {
  const [{ result }] = await chrome.scripting.executeScript({ target: { tabId: id }, func: (fn, args) => window.__agentBridge?.call(fn, args), args: [fn, args ?? {}] });
  return result?.value;
}, [id, fn, args]);
const clickDone = (id) => sw.evaluate(async (id) => {
  const [{ result }] = await chrome.scripting.executeScript({ target: { tabId: id }, func: () => window.__agentBridge.call('attentionRect') });
  const [x, y] = result.value;
  for (const type of ['mousePressed', 'mouseReleased']) {
    await chrome.debugger.sendCommand({ tabId: id }, 'Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 });
  }
}, id);
const until = async (fn, ms = 4000) => { for (let t = 0; t < ms; t += 150) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 150)); } return false; };

await check('wait_for_user: the banner comes back after the page reloads, and Done still reaches Claude', async () => {
  const pending = call(A, 'wait_for_user', { tabId, message: 'Reload test', timeout_s: 30 });
  assert(await until(async () => (await groupTitle(tabId)).includes('needs you')), 'chip never showed');
  await sw.evaluate((id) => chrome.tabs.reload(id), tabId);
  await new Promise((r) => setTimeout(r, 400));
  assert(await until(async () => ((await inPage(tabId, 'askTexts')) || []).some((t) => t.includes('Reload test'))), 'banner not shown again after the reload');
  await clickDone(tabId);
  const r = await pending;
  assert(text(r).includes('pressed Done'), text(r));
  assert(!(await groupTitle(tabId)).includes('needs you'), 'chip not restored');
});

await check('wait_for_user: Done pressed after Claude stopped waiting says it was not sent', async () => {
  await inPage(tabId, 'attention', { on: true, message: 'Stale banner', agent: 'Claude' }); // a banner with no wait behind it
  await clickDone(tabId);
  assert(await until(async () => ((await inPage(tabId, 'askTexts')) || []).some((t) => t.includes('Not sent to Claude'))), 'no "not sent" notice');
});

await check('wait_for_user: a Claude session killed mid-wait leaves no chip or banner behind', async () => {
  const C = await mcp('session-C');
  const ctxC = JSON.parse(text(await call(C, 'tabs_context', { createIfEmpty: true, name: 'Gone session' })));
  const cTab = ctxC.tabs[0].tabId;
  await call(C, 'navigate', { tabId: cTab, url: SITE });
  call(C, 'wait_for_user', { tabId: cTab, message: 'Killed while waiting', timeout_s: 60 }).catch(() => {});
  assert(await until(async () => (await groupTitle(cTab)).includes('needs you')), 'chip never showed');
  C.transport._process.kill('SIGKILL'); // the session's server dies without saying goodbye
  assert(await until(async () => !(await groupTitle(cTab).catch(() => 'gone')).includes('needs you')), 'chip still says Claude needs you');
  const left = (await inPage(cTab, 'askTexts').catch(() => [])) || [];
  assert(!left.length, `banner still shown: ${left}`);
  await sw.evaluate((id) => chrome.tabs.remove(id).catch(() => {}), cTab);
});

await check('several Chromes: each has a name, Claude must ask, then select_browser by name', async () => {
  const realName = await sw.evaluate(async () => (await chrome.storage.local.get('browserName')).browserName);
  assert(/^[A-Z][a-z]+ [A-Z][a-z]+$/.test(realName || ''), `no generated name: ${realName}`);
  // A second Chrome connects with the same name (as the real extension would, from another profile).
  const fake = new WebSocket(`ws://127.0.0.1:${PORT}`, { headers: { Origin: 'chrome-extension://dmehgchfmkfakmcdiadkakfifmmjojjc' } });
  const welcomed = new Promise((r) => fake.on('message', (m) => { if (JSON.parse(m).type === 'welcome') r(); }));
  await new Promise((r) => fake.on('open', r));
  fake.send(JSON.stringify({ type: 'hello', role: 'extension', browserId: 'fake-2', name: realName, platform: 'mac', version: 'test' }));
  await welcomed;
  try {
    const r = await call(A, 'tabs_context');
    assert(r.isError && text(r).includes(`"${realName}"`) && text(r).includes('Ask the user'), text(r));
    const names = JSON.parse(text(await call(A, 'list_connected_browsers'))).map((b) => b.name);
    assert(names.includes(realName) && names.includes(`${realName} (fake)`), `names not kept apart: ${names}`);
    const sel = await call(A, 'select_browser', { name: realName.toLowerCase() });
    assert(!sel.isError && text(sel).includes(realName), text(sel));
    const ok = await call(A, 'tabs_context');
    assert(!ok.isError && text(ok).includes(String(tabId)), text(ok));
    const using = await sw.evaluate(async () => (await chrome.storage.session.get('using')).using || []);
    assert(using.length === 1, `popup should count 1 session using this Chrome, got ${using.length}`);
  } finally {
    fake.close();
  }
});

// second session: a client relaying through the hub, with its own tab group
const B = await mcp('session-B');
await check('second session works through the hub with its own group', async () => {
  const r = await call(B, 'navigate', { url: SITE });
  assert(text(r).includes('Bridge Test'), text(r));
  const tb = JSON.parse(text(await call(B, 'tabs_context'))).tabs[0].tabId;
  assert(tb !== tabId, 'sessions share a tab');
  const rr = await call(B, 'read_page', { tabId });
  assert(rr.isError, 'session B could read session A\'s tab');
});

await check('a second group on the same site is numbered, and a task name replaces it', async () => {
  let titles = await groupTitles();
  assert(titles.includes('Claude · 127.0.0.1') && titles.includes('Claude · 127.0.0.1 2'), JSON.stringify(titles));
  await call(B, 'tabs_context', { name: 'Flight search' });
  titles = await groupTitles();
  assert(titles.includes('Claude · Flight search') && titles.includes('Claude · 127.0.0.1'), JSON.stringify(titles));
});

await check('activity log records action summaries', async () => {
  const log = await sw.evaluate(async () => (await chrome.storage.session.get('activity')).activity || []);
  assert(log.some((e) => e.summary === 'Clicks test button'), JSON.stringify(log.slice(0, 3)));
});

await check('hub hand-over: session B keeps working after session A exits', async () => {
  await A.close();
  let ok = false;
  for (let i = 0; i < 30 && !ok; i++) {
    await new Promise((r) => setTimeout(r, 500));
    const r = await call(B, 'tabs_context');
    ok = !r.isError && text(r).includes('tabId');
  }
  assert(ok, 'session B did not recover');
});

let C = null;
await check('a newer server takes the hub over from an older one, and both keep working', async () => {
  const hubBanner = async () => { try { return await (await fetch(`http://127.0.0.1:${PORT}/`)).text(); } catch { return ''; } };
  assert((await hubBanner()).includes('v6'), `hub before: ${await hubBanner()}`);
  C = await mcp('session-C', `test-session-C-${process.pid}`, { BRIDGE_HUB_VERSION: '99' });
  assert(await soon(async () => (await hubBanner()).includes('v99'), 15000), `hub never handed over: ${await hubBanner()}`);
  let okB = false, okC = false;
  for (let i = 0; i < 30 && !(okB && okC); i++) {
    await new Promise((r) => setTimeout(r, 500));
    if (!okB) { const r = await call(B, 'tabs_context'); okB = !r.isError && text(r).includes('tabId'); }
    if (!okC) { const r = await call(C, 'tabs_context', { createIfEmpty: true }); okC = !r.isError && text(r).includes('tabId'); }
  }
  assert(okB && okC, `after hand-over B ok=${okB}, C ok=${okC}`);
});

await C?.close();
await B.close();
await stopTestRemote();
await ctx.close();
web.close();
fs.rmSync(profile, { recursive: true, force: true });
console.log('\nTimings (median ms per call, includes the automatic screenshot where one is attached):');
for (const k of Object.keys(timings).sort()) {
  const v = timings[k].sort((x, y) => x - y);
  console.log(`  ${k.padEnd(26)} ${String(Math.round(v[Math.floor(v.length / 2)])).padStart(5)}  (n=${v.length})`);
}
console.log(`\n${passed} passed, ${failures.length} failed${failures.length ? ': ' + failures.join('; ') : ''}`);
process.exit(failures.length ? 1 : 0);
