// Remote access end to end, with no tunnel and test ports/token/state, so it never touches a real setup:
// the remote service, a `bridge run` wrapper around a fake agent, a phone over WebSocket, the hooks' chat, device
// pairing / revoke / new link / lockout, the admin port's refusals, and the phone page itself in Chromium.
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { chromium } from 'playwright';

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(DIR, 'test', 'out');
fs.mkdirSync(OUT, { recursive: true });
const STATE = path.join(OUT, 'remote-state.json');
fs.rmSync(STATE, { force: true });
const PHONE = 18766, ADMIN = 18767, APP = 18770;
const PUSH_LOG = path.join(OUT, 'remote-push.log');
const TOKEN = 'remote-test-token-0123456789abcdef';
// A stand-in for ~/.claude: one session's transcript, as Claude Code writes it.
const CLAUDE_HOME = path.join(OUT, 'claude-home');
const SID = '11111111-2222-4333-8444-555555555555';
const TRANSCRIPT = path.join(CLAUDE_HOME, 'projects', '-tmp-shop', `${SID}.jsonl`);
fs.rmSync(CLAUDE_HOME, { recursive: true, force: true });
fs.mkdirSync(path.dirname(TRANSCRIPT), { recursive: true });
const t0 = Date.now() - 60000;
fs.writeFileSync(TRANSCRIPT, [
  { type: 'user', message: { role: 'user', content: 'Add a dark mode toggle to the shop' }, timestamp: new Date(t0).toISOString(), cwd: '/tmp/shop', sessionId: SID },
  { type: 'assistant', message: { id: 'm1', role: 'assistant', content: [{ type: 'thinking', thinking: 'hmm' }, { type: 'tool_use', id: 't', name: 'Edit', input: {} }] }, timestamp: new Date(t0 + 1000).toISOString() },
  { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'ok' }] }, timestamp: new Date(t0 + 2000).toISOString() },
  { type: 'assistant', message: { id: 'm2', role: 'assistant', content: [{ type: 'text', text: 'Dark mode is in. Want me to deploy it?' }] }, timestamp: new Date(t0 + 3000).toISOString() },
  { type: 'ai-title', aiTitle: 'Shop dark mode', sessionId: SID },
].map((e) => JSON.stringify(e)).join('\n') + '\n');

// A second session, idle with no hook waiting: the phone wakes it with (a stand-in for) claude -p --resume.
const SID2 = '22222222-3333-4444-8555-666666666666';
const TRANSCRIPT2 = path.join(CLAUDE_HOME, 'projects', '-tmp-wake', `${SID2}.jsonl`);
fs.mkdirSync(path.dirname(TRANSCRIPT2), { recursive: true });
fs.writeFileSync(TRANSCRIPT2, [
  // Started in auto mode in VS Code: a run woken from the phone must keep that mode.
  { type: 'user', message: { role: 'user', content: 'Build the landing page' }, timestamp: new Date(t0).toISOString(), cwd: OUT, sessionId: SID2, entrypoint: 'claude-vscode', permissionMode: 'auto' },
  { type: 'assistant', message: { id: 'a1', role: 'assistant', content: [{ type: 'text', text: 'The landing page is done.' }] }, timestamp: new Date(t0 + 1000).toISOString() },
  { type: 'ai-title', aiTitle: 'Landing page', sessionId: SID2 },
].map((e) => JSON.stringify(e)).join('\n') + '\n');

// BRIDGE_REMOTE_HOLD=on covers waiting while a phone has the session open; the last check runs without it (default).
const env = { ...process.env, BRIDGE_REMOTE_HOLD: 'on', CLAUDECODE: '1', BRIDGE_CLAUDE: path.join(DIR, 'test', 'fake-claude.mjs'), CLAUDE_CONFIG_DIR: CLAUDE_HOME, BRIDGE_REMOTE_PORT: String(PHONE), BRIDGE_REMOTE_ADMIN_PORT: String(ADMIN), BRIDGE_REMOTE_FILE: STATE, BRIDGE_REMOTE_TUNNEL: 'off', BRIDGE_REMOTE_APP: `http://127.0.0.1:${APP}/app/`, BRIDGE_REMOTE_PUSH_LOG: PUSH_LOG, BRIDGE_TOKEN: TOKEN, BRIDGE_PORT: '18799' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
async function check(name, fn) {
  const t = Date.now();
  try { await fn(); results.push([name, true]); console.log(`  ok   ${name} (${Date.now() - t} ms)`); } catch (e) { results.push([name, false]); console.log(`  FAIL ${name}\n        ${String(e.message).split('\n').join('\n        ')}`); }
}
const assert = (c, m) => { if (!c) throw new Error(m); };
const admin = async (method, route, body, headers = { 'x-bridge-token': TOKEN }) => {
  const r = await fetch(`http://127.0.0.1:${ADMIN}${route}`, { method, headers: { 'content-type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
  return { code: r.status, body: await r.json().catch(() => ({})) };
};
const secret = () => JSON.parse(fs.readFileSync(STATE, 'utf8')).secret;

// A phone: collects every message; waitFor(pred) resolves with the first match (past or future).
function phone(hello) {
  const ws = new WebSocket(`ws://127.0.0.1:${PHONE}/ws`);
  const msgs = [];
  const waiters = [];
  ws.on('message', (raw) => { const m = JSON.parse(raw); msgs.push(m); for (const w of [...waiters]) if (w.p(m)) { waiters.splice(waiters.indexOf(w), 1); w.r(m); } });
  const closed = Promise.race([new Promise((r) => ws.on('close', (code, reason) => r({ code, reason: String(reason) }))), sleep(5000).then(() => ({ code: 'still open' }))]);
  ws.on('open', () => ws.send(JSON.stringify({ type: 'hello', ...hello })));
  return {
    ws, msgs, closed,
    send: (m) => ws.send(JSON.stringify(m)),
    waitFor: (p, ms = 4000) => {
      const hit = msgs.find(p);
      if (hit) return Promise.resolve(hit);
      return new Promise((r, j) => { const w = { p, r }; waiters.push(w); setTimeout(() => j(new Error(`timeout; got: ${JSON.stringify(msgs).slice(-600)}`)), ms); });
    },
  };
}

console.log('remote access e2e');
// The installable phone app, as GitHub Pages serves it: a separate site from the computer's tunnel.
fs.rmSync(PUSH_LOG, { force: true });
const APP_DIR = path.join(OUT, 'app-dist');
execFileSync(process.execPath, [path.join(DIR, 'scripts/build-app.mjs'), APP_DIR]);
const appSite = http.createServer((req, res) => {
  const f = path.join(APP_DIR, decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/\/$/, '/index.html'));
  if (!f.startsWith(APP_DIR) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
  const type = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml' }[path.extname(f)];
  res.writeHead(200, { 'content-type': type || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
}).listen(APP, '127.0.0.1');
const pushes = () => (fs.existsSync(PUSH_LOG) ? fs.readFileSync(PUSH_LOG, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const startDaemon = async () => {
  const d = spawn(process.execPath, [path.join(DIR, 'src/remote/daemon.js')], { env, stdio: ['ignore', 'inherit', 'inherit'] });
  for (let i = 0; i < 50; i++) { await sleep(100); if ((await admin('GET', '/status').catch(() => ({}))).code === 200) break; }
  return d;
};
let daemon = await startDaemon();
let wrapper;
let wrapperExit;
let browser;
const within = (p, ms, what) => Promise.race([p, sleep(ms).then(() => { throw new Error(`${what}: nothing after ${ms} ms`); })]);

try {
  await check('remote access is off until turned on; the admin port refuses strangers and anything via Cloudflare', async () => {
    const p = phone({ k: secret(), device: { id: 'd0' } });
    assert((await p.closed).code === 4403, 'a phone got in while remote access was off');
    assert((await admin('GET', '/status', null, {})).code === 403, 'no token was accepted');
    assert((await admin('GET', '/status', null, { 'x-bridge-token': TOKEN, 'cf-ray': 'abc' })).code === 403, 'a request via Cloudflare reached the admin port');
    assert((await admin('GET', '/status', null, { origin: 'chrome-extension://dmehgchfmkfakmcdiadkakfifmmjojjc' })).code === 200, 'the extension popup was refused');
    assert((await admin('GET', '/status', null, { origin: 'https://evil.example' })).code === 403, 'a web page reached the admin port');
    const on = await admin('POST', '/enable', { on: true });
    assert(on.body.enabled === true && on.body.tunnel.status === 'disabled', JSON.stringify(on.body));
  });

  let sessionId;
  await check('bridge run registers the agent as a session', async () => {
    wrapper = spawn(process.execPath, [path.join(DIR, 'src/cli.js'), 'run', process.execPath, path.join(DIR, 'test/fake-agent.mjs')], { env, stdio: ['pipe', 'pipe', 'inherit'] });
    wrapperExit = new Promise((r) => wrapper.on('exit', r));
    let local = '';
    wrapper.stdout.on('data', (d) => { local += d; });
    for (let i = 0; i < 50 && !sessionId; i++) { await sleep(100); sessionId = (await admin('GET', '/status')).body.sessions?.[0]?.id; }
    assert(sessionId, 'no session registered');
    for (let i = 0; i < 30 && !local.includes('fake agent ready'); i++) await sleep(100);
    assert(local.includes('fake agent ready'), `the local terminal did not get the agent's output: ${JSON.stringify(local)}`);
  });

  let token;
  await check('a wrong link is refused; a new phone must be approved on the computer, with a matching code', async () => {
    const bad = phone({ k: 'nope', device: { id: 'd1' } });
    assert((await bad.closed).code === 4401, 'a wrong secret got in');
    const p = phone({ k: secret(), device: { id: 'd1', name: 'iPhone · Safari' } });
    const pairing = await p.waitFor((m) => m.type === 'pairing');
    const st = (await admin('GET', '/status')).body;
    assert(st.pending.length === 1 && st.pending[0].code === pairing.code && st.pending[0].name === 'iPhone · Safari', JSON.stringify(st.pending));
    assert(!p.msgs.some((m) => m.type === 'sessions'), 'sessions were shown before approval');
    await admin('POST', '/approve', { id: st.pending[0].id });
    token = (await p.waitFor((m) => m.type === 'paired')).token;
    const list = await p.waitFor((m) => m.type === 'sessions');
    assert(list.list.some((s) => s.id === sessionId), JSON.stringify(list));
    p.ws.close();
  });

  let ph;
  await check('an approved phone reconnects without pairing, sees the screen and drives the agent', async () => {
    ph = phone({ k: secret(), device: { id: 'd1', token } });
    await ph.waitFor((m) => m.type === 'ready');
    ph.send({ type: 'open', id: sessionId });
    const screen = await ph.waitFor((m) => m.type === 'screen');
    assert(screen.data.includes('fake agent ready'), JSON.stringify(screen).slice(0, 300));
    ph.send({ type: 'send', id: sessionId, text: 'hello from the phone' });
    await ph.waitFor((m) => m.type === 'out' && m.data.includes('you said: hello from the phone'));
    ph.send({ type: 'input', id: sessionId, data: 'raw keys\r' });
    await ph.waitFor((m) => m.type === 'out' && m.data.includes('you said: raw keys'));
  });

  await check('hooks put the prompt and the reply in the phone\'s chat, and set the status', async () => {
    const hook = (event, payload) => execFileSync(process.execPath, [path.join(DIR, 'src/hook.js'), event], { env: { ...env, BRIDGE_PTY: sessionId }, input: JSON.stringify(payload) });
    hook('prompt', { session_id: 's1', prompt: 'fix the login bug' });
    await ph.waitFor((m) => m.type === 'chat-add' && m.item.role === 'you' && m.item.text === 'fix the login bug');
    hook('stop', { session_id: 's1', last_assistant_message: 'Fixed it: the token was expiring early.' });
    await ph.waitFor((m) => m.type === 'chat-add' && m.item.role === 'agent' && /token was expiring/.test(m.item.text));
    const s = (await admin('GET', '/status')).body.sessions.find((x) => x.id === sessionId);
    assert(s.status === 'idle' && /token was expiring/.test(s.last), JSON.stringify(s));
  });

  await check('the phone page: pairing code, approve, session card, chat and terminal tabs, sending a message', async () => {
    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
    page.on('response', (r) => { if (r.status() >= 400) errors.push(`${r.status()} ${r.url()}`); });
    await page.goto(`http://127.0.0.1:${PHONE}/#k=${secret()}`);
    const code = await page.locator('#code', { hasText: /^\d{4}$/ }).textContent({ timeout: 4000 });
    assert(/^\d{4}$/.test(code), `pairing code: ${code}`);
    assert(!page.url().includes('#k='), 'the secret stayed in the address bar');
    const p = (await admin('GET', '/status')).body.pending.find((x) => x.code === code);
    await admin('POST', '/approve', { id: p.id });
    await page.locator('#sessions li').first().click({ timeout: 4000 });
    await page.locator('#chat', { hasText: 'fix the login bug' }).waitFor({ timeout: 4000 });
    assert(new URL(page.url()).searchParams.get('tab') === 'chat', page.url());
    await page.locator('#text').fill('typed on the phone');
    await page.locator('#send button').click();
    await page.locator('[data-tab="terminal"]').click();
    await page.locator('#term', { hasText: 'you said: typed on the phone' }).waitFor({ timeout: 4000 });
    assert(new URL(page.url()).searchParams.get('tab') === 'terminal', page.url());
    await page.reload();
    await page.locator('#term', { hasText: 'typed on the phone' }).waitFor({ timeout: 4000 });
    assert(!errors.length, `page errors: ${errors.join(' | ')}`);
  });

  await check('the installed phone app on its own site reaches the computer from the link, and only that site may connect', async () => {
    assert((await admin('GET', '/status')).body.app === `http://127.0.0.1:${APP}/app/`, 'status does not name the phone app');
    const stranger = new WebSocket(`ws://127.0.0.1:${PHONE}/ws`, { origin: 'https://someone-else.example' });
    const refused = await new Promise((r) => { stranger.on('open', () => r(false)); stranger.on('error', () => r(true)); });
    assert(refused, 'a page from another site opened the socket');
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, permissions: ['notifications'] });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('response', (r) => { if (r.status() >= 400) errors.push(`${r.status()} ${r.url()}`); });
    // The site's root is the landing page now.
    const landing = await browser.newPage();
    await landing.goto(`http://127.0.0.1:${APP}/`);
    assert(/Real Chrome/.test(await landing.locator('h1').innerText()) && !landing.url().includes('/app/'), `landing page: ${landing.url()}`);
    await landing.close();
    // An old link (the app used to be at the site's root, now the landing page) still reaches the app, link and all.
    await page.goto(`http://127.0.0.1:${APP}/#h=127.0.0.1:${PHONE}&k=${secret()}`);
    await page.waitForURL(/\/app\/#h=/, { timeout: 4000 });
    const code = await page.locator('#code', { hasText: /^\d{4}$/ }).textContent({ timeout: 4000 });
    assert(page.url().includes('#h='), 'the link left the address bar before it could be added to the Home Screen');
    const p = (await admin('GET', '/status')).body.pending.find((x) => x.code === code);
    await admin('POST', '/approve', { id: p.id });
    await page.locator('#sessions li').first().waitFor({ timeout: 4000 });
    // Headless Chrome answers "denied" for notifications whatever it is told; a phone shows "Turn on".
    await page.locator('#notif:not([hidden])').waitFor({ timeout: 4000 });
    const perm = await page.evaluate(() => Notification.permission);
    const banner = await page.locator('#notif').innerText();
    assert(perm === 'denied' ? /blocked/.test(banner) : /Turn on/.test(banner), `notifications banner (${perm}): ${banner}`);
    assert(await page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => !!r)), 'no service worker');
    // A new tunnel address, as a notification brings it (sw.js stores it): the app uses it on the next connect.
    const moved = `localhost:${PHONE}`;
    await page.evaluate((host) => caches.open('chrome-bridge').then((c) => c.put(new URL('../computer-address', location.href).href, new Response(JSON.stringify({ host, at: Date.now() + 1000 })))), moved);
    const next = page.waitForEvent('websocket', { predicate: (w) => w.url() === `ws://${moved}/ws`, timeout: 8000 }).catch(() => null);
    await page.evaluate(() => { location.hash = ''; });
    await page.reload();
    assert(await next, 'the app did not move to the address the notification brought');
    await page.locator('#sessions li').first().waitFor({ timeout: 4000 });
    assert(!errors.length, `page errors: ${errors.join(' | ')}`);
    // The Safari tab's address now carries this phone's identity, for "Add to Home Screen".
    const saved = new URLSearchParams(new URL(page.url()).hash.slice(1));
    assert(/^[\w-]+\.[\w-]+$/.test(saved.get('d') || ''), `no phone identity in the address: ${page.url()}`);
    await page.close();
    // The Home Screen app (its own storage, as on iOS) opened from that address is the same phone: no pairing.
    const before = (await admin('GET', '/status')).body.devices.length;
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await ctx.addInitScript(() => Object.defineProperty(navigator, 'standalone', { get: () => true }));
    const home = await ctx.newPage();
    await home.goto(`http://127.0.0.1:${APP}/app/#${saved}`);
    await home.locator('#sessions li').first().waitFor({ timeout: 4000 });
    assert(!home.url().includes('#'), `the Home Screen app kept the token in its address: ${home.url()}`);
    const after = (await admin('GET', '/status')).body.devices;
    assert(after.length === before, `the Home Screen app paired as a new phone: ${JSON.stringify(after.map((d) => d.name))}`);
    assert(after.find((d) => d.id === saved.get('d').split('.')[0])?.name.endsWith('Home Screen app'), JSON.stringify(after));
    await ctx.close();
  });

  // A Claude Code session started the usual way: only its hooks, no `bridge run`.
  const stopHook = (extraEnv = {}) => {
    const p = spawn(process.execPath, [path.join(DIR, 'src/hook.js'), 'stop'], {
      env: { ...env, BRIDGE_PTY: '', CLAUDE_CODE_SESSION_ATTENDED: '', CLAUDE_CODE_ENTRYPOINT: 'cli', BRIDGE_HOLD_MAX_S: '60', ...extraEnv }, stdio: ['pipe', 'pipe', 'inherit'],
    });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    const exited = new Promise((r) => p.on('exit', () => r(out)));
    p.stdin.end(JSON.stringify({ session_id: SID, transcript_path: TRANSCRIPT, cwd: '/tmp/shop', last_assistant_message: 'Dark mode is in. Want me to deploy it?' }));
    return { p, exited, finished: () => p.exitCode !== null };
  };
  const liveId = `s-${SID}`;
  await check('a session that finishes while nobody has it open on the phone finishes normally (the computer stays free)', async () => {
    const h = stopHook();
    assert((await within(h.exited, 3000, 'stop hook')).trim() === '', 'it waited with no phone looking');
    await ph.waitFor((m) => m.type === 'sessions' && m.list.some((x) => x.id === liveId && x.status === 'idle' && x.reachable));
  });

  await check('a session started the usual way shows on the phone with its transcript, and waits for the phone when it finishes', async () => {
    ph.send({ type: 'open', id: liveId }); // the phone has it open: when it finishes, it waits for the phone
    await sleep(100);
    const h = stopHook();
    const list = await ph.waitFor((m) => m.type === 'sessions' && m.list.some((x) => x.id === liveId && x.status === 'waiting'));
    const s = list.list.find((x) => x.id === liveId);
    assert(s.kind === 'live' && s.title === 'Shop dark mode' && s.agentName === 'Claude', JSON.stringify(s));
    // Its tab group in Chrome has another name: the title stays the one VS Code shows, the group's name goes under it.
    await admin('POST', '/browser-sessions', { list: [{ sessionId: SID, agent: 'claude', name: 'shop.example.com', state: 'idle' }] });
    const named = await ph.waitFor((m) => m.type === 'sessions' && m.list.some((x) => x.id === liveId && x.chrome === 'shop.example.com'));
    assert(named.list.find((x) => x.id === liveId).title === 'Shop dark mode', JSON.stringify(named.list.find((x) => x.id === liveId)));
    ph.send({ type: 'open', id: liveId });
    const chat = await ph.waitFor((m) => m.type === 'chat' && m.id === liveId);
    const texts = chat.items.map((i) => `${i.role}:${i.text}`);
    assert(texts.length === 2 && texts[0] === 'you:Add a dark mode toggle to the shop' && texts[1].startsWith('agent:Dark mode is in'), JSON.stringify(texts));
    await sleep(300);
    assert(!h.finished(), 'the Stop hook did not wait for the phone');
    ph.send({ type: 'send', id: liveId, text: 'yes, deploy it' });
    const out = await within(h.exited, 4000, 'stop hook');
    const reply = JSON.parse(out.trim());
    assert(reply.decision === 'block' && /phone/.test(reply.reason) && reply.reason.endsWith('yes, deploy it'), out);
    await ph.waitFor((m) => m.type === 'sessions' && m.list.some((x) => x.id === liveId && x.status === 'working'));
  });

  await check('hand back ends the wait with no message; a headless run never waits', async () => {
    const h = stopHook();
    await ph.waitFor((m) => m.type === 'sessions' && m.list.some((x) => x.id === liveId && x.status === 'waiting' && !x.released), 4000);
    ph.send({ type: 'release', id: liveId });
    assert((await within(h.exited, 4000, 'stop hook')).trim() === '', 'hand back should not send Claude anything');
    const again = stopHook(); // released: the next finish does not wait either
    assert((await within(again.exited, 4000, 'stop hook after hand back')).trim() === '', 'waited after hand back');
    ph.send({ type: 'control', id: liveId });
    await sleep(200);
    const headless = stopHook({ CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' });
    assert((await within(headless.exited, 4000, 'headless stop hook')).trim() === '', 'a headless run waited for the phone');
  });

  // The session starts a turn on the computer (UserPromptSubmit): it is working, so phone messages wait for a hook.
  const promptHook = async () => {
    const p = spawn(process.execPath, [path.join(DIR, 'src/hook.js'), 'prompt'], {
      env: { ...env, BRIDGE_PTY: '', CLAUDE_CODE_SESSION_ATTENDED: '', CLAUDE_CODE_ENTRYPOINT: 'cli' }, stdio: ['pipe', 'ignore', 'inherit'],
    });
    p.stdin.end(JSON.stringify({ session_id: SID, transcript_path: TRANSCRIPT, cwd: '/tmp/shop', prompt: 'also handle the footer' }));
    await within(new Promise((r) => p.on('exit', r)), 3000, 'prompt hook');
    await ph.waitFor((m) => m.type === 'sessions' && m.list.some((x) => x.id === liveId && x.status === 'working'));
  };
  await check('going back to the list on the phone lets a waiting session go', async () => {
    const h = stopHook();
    await ph.waitFor((m) => m.type === 'sessions' && m.list.some((x) => x.id === liveId && x.status === 'waiting' && !x.released), 4000);
    ph.send({ type: 'close' });
    assert((await within(h.exited, 3000, 'stop hook')).trim() === '', 'it should have let go with nothing for Claude');
    ph.send({ type: 'open', id: liveId });
  });

  await check('a message sent while the session works waits in a queue and goes in when it finishes', async () => {
    await promptHook();
    ph.send({ type: 'send', id: liveId, text: 'also add a test' });
    await ph.waitFor((m) => m.type === 'chat' && m.id === liveId && m.items.some((i) => i.note === 'queued' && i.text === 'also add a test'));
    const h = stopHook();
    const reply = JSON.parse((await within(h.exited, 4000, 'stop hook')).trim());
    assert(reply.reason.endsWith('also add a test'), JSON.stringify(reply));
  });

  await check('a message sent while the session works reaches Claude after its next tool call', async () => {
    const toolHook = () => {
      const p = spawn(process.execPath, [path.join(DIR, 'src/hook.js'), 'tool'], {
        env: { ...env, BRIDGE_PTY: '', CLAUDE_CODE_SESSION_ATTENDED: '', CLAUDE_CODE_ENTRYPOINT: 'cli' }, stdio: ['pipe', 'pipe', 'inherit'],
      });
      let out = '';
      p.stdout.on('data', (d) => { out += d; });
      p.stdin.end(JSON.stringify({ session_id: SID, tool_name: 'Bash' }));
      return new Promise((r) => p.on('exit', () => r(out)));
    };
    await promptHook();
    assert((await within(toolHook(), 3000, 'tool hook')).trim() === '', 'a tool hook with nothing queued printed something');
    ph.send({ type: 'send', id: liveId, text: 'use the blue one instead' });
    await ph.waitFor((m) => m.type === 'chat' && m.id === liveId && m.items.some((i) => i.note === 'queued' && i.text === 'use the blue one instead'));
    const reply = JSON.parse((await within(toolHook(), 3000, 'tool hook')).trim());
    const ctx = reply.hookSpecificOutput;
    assert(ctx.hookEventName === 'PostToolUse' && /phone/.test(ctx.additionalContext) && ctx.additionalContext.endsWith('use the blue one instead'), JSON.stringify(reply));
    await ph.waitFor((m) => m.type === 'chat' && m.id === liveId && m.items.some((i) => i.text === 'use the blue one instead' && i.note !== 'queued'));
    assert((await within(toolHook(), 3000, 'tool hook')).trim() === '', 'the message was handed over twice');
  });

  const wakeId = `s-${SID2}`;
  await check('an idle session with no hook waiting is woken by a phone message: the same session, in the background', async () => {
    const h = spawn(process.execPath, [path.join(DIR, 'src/hook.js'), 'stop'], {
      env: { ...env, BRIDGE_PTY: '', CLAUDE_CODE_SESSION_ATTENDED: '', CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' }, stdio: ['pipe', 'ignore', 'inherit'],
    });
    h.stdin.end(JSON.stringify({ session_id: SID2, transcript_path: TRANSCRIPT2, cwd: OUT }));
    await within(new Promise((r) => h.on('exit', r)), 3000, 'stop hook');
    await ph.waitFor((m) => m.type === 'sessions' && m.list.some((x) => x.id === wakeId && x.status === 'idle' && x.reachable));
    ph.send({ type: 'open', id: wakeId });
    ph.send({ type: 'send', id: wakeId, text: 'add a footer' });
    await ph.waitFor((m) => m.type === 'sessions' && m.list.some((x) => x.id === wakeId && x.status === 'working' && x.woken));
    const chat = await ph.waitFor((m) => m.type === 'chat' && m.id === wakeId && m.items.some((i) => i.role === 'agent' && i.text.startsWith('Woken:')), 6000);
    const said = chat.items.find((i) => i.text.startsWith('Woken:')).text;
    for (const want of [`resume=${SID2}`, `run=${SID2}`, 'nested=no', 'prompt-tool=true', 'mode=auto', `cwd=${fs.realpathSync(OUT)}`]) assert(said.includes(want), `${want} missing: ${said}`);
    assert(chat.items.some((i) => i.role === 'you' && i.text === 'add a footer' && !i.note), JSON.stringify(chat.items.slice(-3)));
    await ph.waitFor((m) => m.type === 'sessions' && m.list.some((x) => x.id === wakeId && x.status === 'idle' && !x.woken), 6000);
  });

  await check('a phone turns notifications on (a real push service only) and gets none while it is on screen', async () => {
    ph.send({ type: 'push', sub: { endpoint: 'https://evil.example/collect', keys: { p256dh: 'x', auth: 'y' } } });
    assert((await ph.waitFor((m) => m.type === 'push-state')).on === false, 'accepted a push address that is not a push service');
    ph.msgs.length = 0;
    ph.send({ type: 'push', sub: { endpoint: 'https://fcm.googleapis.com/fcm/send/test-phone', keys: { p256dh: 'p', auth: 'a' } } });
    assert((await ph.waitFor((m) => m.type === 'push-state')).on === true, 'the subscription was not kept');
    assert(JSON.parse(fs.readFileSync(STATE, 'utf8')).devices.find((d) => d.id === 'd1').push, 'not saved');
    assert(!pushes().length, `notified a phone that has the app on screen: ${JSON.stringify(pushes())}`);
    ph.send({ type: 'visible', on: false }); // the phone is locked or in another app from here
  });

  await check('a woken session asks for permission on the phone, and Allow lets it go on', async () => {
    ph.send({ type: 'send', id: wakeId, text: 'deploy it (needs permission)' });
    const asked = await ph.waitFor((m) => m.type === 'chat' && m.id === wakeId && m.items.some((i) => i.role === 'ask' && i.ask && i.text.includes('npm run deploy')), 6000);
    await ph.waitFor((m) => m.type === 'sessions' && m.list.some((x) => x.id === wakeId && x.status === 'asking'));
    ph.send({ type: 'permission', id: wakeId, ask: asked.items.find((i) => i.ask).ask, allow: true });
    const done = await ph.waitFor((m) => m.type === 'chat' && m.id === wakeId && m.items.some((i) => i.role === 'agent' && i.text.endsWith('Deploy allowed.')), 6000);
    // Still auto: the first woken run's own turns (sdk-cli, its own mode) don't count as the session's choice.
    assert(done.items.findLast((i) => i.text.endsWith('Deploy allowed.')).text.includes('mode=auto'), 'the second woken run lost auto mode');
  });

  await check('the permission ask and the reply to the phone\'s message arrive as notifications', async () => {
    for (let i = 0; i < 20 && !pushes().some((x) => x.kind === 'reply'); i++) await sleep(100);
    const got = pushes();
    const ask = got.find((x) => x.kind === 'ask');
    assert(ask && ask.device === 'd1' && /npm run deploy/.test(ask.body), `no permission notification: ${JSON.stringify(got)}`);
    const reply = got.find((x) => x.kind === 'reply' && x.url.includes(encodeURIComponent(wakeId)));
    assert(reply && reply.body.startsWith('Woken:') && reply.title === 'Landing page', `no reply notification: ${JSON.stringify(got)}`);
    ph.send({ type: 'visible', on: true });
  });

  await check('a session waiting for the phone keeps waiting through a restart of the remote service', async () => {
    const statusOf = async () => (await admin('GET', '/status').catch(() => ({ body: {} }))).body.sessions?.find((x) => x.id === liveId)?.status;
    ph.send({ type: 'open', id: liveId });
    await sleep(100);
    const h = stopHook();
    for (let i = 0; i < 40 && (await statusOf()) !== 'waiting'; i++) await sleep(100);
    assert((await statusOf()) === 'waiting', 'not waiting before the restart');
    daemon.kill();
    await new Promise((r) => daemon.on('exit', r));
    await sleep(300);
    daemon = await startDaemon();
    for (let i = 0; i < 60 && (await statusOf()) !== 'waiting'; i++) await sleep(100);
    assert((await statusOf()) === 'waiting', `after the restart: ${await statusOf()}`);
    assert(!h.finished(), 'the Stop hook gave up when the service restarted');
    ph = phone({ k: secret(), device: { id: 'd1', token } });
    await ph.waitFor((m) => m.type === 'ready');
    ph.send({ type: 'send', id: liveId, text: 'still there?' });
    const reply = JSON.parse((await within(h.exited, 4000, 'stop hook')).trim());
    assert(reply.reason.endsWith('still there?'), JSON.stringify(reply));
    const known = (await admin('GET', '/status')).body.sessions.find((x) => x.id === wakeId);
    assert(known && known.reachable, 'the restarted service forgot the idle session');
  });

  await check('by default nothing waits: a finished session is free even with the phone open, and a message wakes it', async () => {
    daemon.kill();
    await new Promise((r) => daemon.on('exit', r));
    const keep = env.BRIDGE_REMOTE_HOLD;
    delete env.BRIDGE_REMOTE_HOLD;
    try {
      daemon = await startDaemon();
      await sleep(16000); // past the restart grace
      ph = phone({ k: secret(), device: { id: 'd1', token } });
      await ph.waitFor((m) => m.type === 'ready');
      ph.send({ type: 'open', id: liveId });
      await sleep(100);
      const h = stopHook();
      assert((await within(h.exited, 3000, 'stop hook')).trim() === '', 'a finished session waited');
      ph.send({ type: 'send', id: liveId, text: 'one more thing' });
      await ph.waitFor((m) => m.type === 'chat' && m.id === liveId && m.items.some((i) => i.role === 'agent' && i.text.startsWith('Woken:')), 6000);
    } finally { env.BRIDGE_REMOTE_HOLD = keep; }
  });

  await check('the same phone pairing again replaces its old entry; the list says which phone is connected', async () => {
    const pairAs = async (id) => {
      const p = phone({ k: secret(), device: { id, name: 'Pixel · Home Screen app' } });
      const { code } = await p.waitFor((m) => m.type === 'pairing');
      await admin('POST', '/approve', { id: (await admin('GET', '/status')).body.pending.find((x) => x.code === code).id });
      await p.waitFor((m) => m.type === 'ready');
      return p;
    };
    const first = await pairAs('dup-a');
    assert((await admin('GET', '/status')).body.devices.find((d) => d.id === 'dup-a')?.online === true, 'a connected phone is not shown as connected');
    first.ws.close();
    await first.closed;
    const second = await pairAs('dup-b');
    const same = (await admin('GET', '/status')).body.devices.filter((d) => d.name === 'Pixel · Home Screen app');
    assert(same.length === 1 && same[0].id === 'dup-b' && same[0].online, JSON.stringify(same));
    second.ws.close();
    await admin('POST', '/revoke', { id: 'dup-b' });
  });

  await check('revoke makes a phone pair again; a new link stops the old one', async () => {
    await admin('POST', '/revoke', { id: 'd1' });
    const p = phone({ k: secret(), device: { id: 'd1', token } });
    await p.waitFor((m) => m.type === 'pairing');
    p.ws.close();
    const old = secret();
    await admin('POST', '/rotate');
    const q = phone({ k: old, device: { id: 'd1', token } });
    assert((await q.closed).code === 4401, 'the old link still worked');
  });

  await check('the agent exiting ends the session on the phone', async () => {
    const st = (await admin('GET', '/status')).body;
    const dev = st.devices[0];
    assert(dev, 'expected the page\'s device to still be approved');
    wrapper.stdin.write('quit\r'); // Enter is \r in a terminal (a Windows console ignores \n)
    const code = await within(wrapperExit, 5000, 'wrapper exit');
    assert(code === 3, `wrapper exit code ${code} (the agent's was 3)`);
    for (let i = 0; i < 20; i++) { const s = (await admin('GET', '/status')).body.sessions.find((x) => x.id === sessionId); if (s?.status === 'ended') return; await sleep(100); }
    throw new Error('session not marked ended');
  });

  await check('repeated wrong links lock the address out', async () => {
    for (let i = 0; i < 8; i++) await phone({ k: `wrong-${i}`, device: { id: 'x' } }).closed;
    const p = phone({ k: secret(), device: { id: 'x' } });
    assert((await p.closed).code === 4429, 'not locked out after 8 wrong links');
  });
} finally {
  await browser?.close();
  appSite.close();
  wrapper?.kill();
  daemon.kill();
}
const failed = results.filter((r) => !r[1]);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed${failed.length ? ': ' + failed.map((f) => f[0]).join('; ') : ''}`);
process.exit(failed.length ? 1 : 0);
