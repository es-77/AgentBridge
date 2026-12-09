// Remote access end to end, with no tunnel and test ports/token/state, so it never touches a real setup:
// the remote service, a `bridge run` wrapper around a fake agent, a phone over WebSocket, the hooks' chat, device
// pairing / revoke / new link / lockout, the admin port's refusals, and the phone page itself in Chromium.
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { chromium } from 'playwright';

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(DIR, 'test', 'out');
fs.mkdirSync(OUT, { recursive: true });
const STATE = path.join(OUT, 'remote-state.json');
fs.rmSync(STATE, { force: true });
const PHONE = 18766, ADMIN = 18767;
const TOKEN = 'remote-test-token-0123456789abcdef';
const env = { ...process.env, BRIDGE_REMOTE_PORT: String(PHONE), BRIDGE_REMOTE_ADMIN_PORT: String(ADMIN), BRIDGE_REMOTE_FILE: STATE, BRIDGE_REMOTE_TUNNEL: 'off', BRIDGE_TOKEN: TOKEN, BRIDGE_PORT: '18799' };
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
const daemon = spawn(process.execPath, [path.join(DIR, 'src/remote/daemon.js')], { env, stdio: ['ignore', 'inherit', 'inherit'] });
for (let i = 0; i < 50; i++) { await sleep(100); if ((await admin('GET', '/status').catch(() => ({}))).code === 200) break; }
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
    const code = await page.locator('#code').textContent({ timeout: 4000 });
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
    wrapper.stdin.write('quit\n');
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
  wrapper?.kill();
  daemon.kill();
}
const failed = results.filter((r) => !r[1]);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed${failed.length ? ': ' + failed.map((f) => f[0]).join('; ') : ''}`);
process.exit(failed.length ? 1 : 0);
