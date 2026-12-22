// The web connector end to end, with no tunnel, test ports and its own state: the service, the MCP SDK's client
// signing in as a web chat does, and a stand-in for the extension (e2e.mjs covers the real one and the popup).
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { Provider, connect, signInPage } from './web-client.mjs';

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(DIR, 'test', 'out');
fs.mkdirSync(OUT, { recursive: true });
const STATE = path.join(OUT, 'web-state.json');
fs.rmSync(STATE, { force: true });
const HUB = 18780, ADMIN = 18782, BASE = 'http://127.0.0.1:18781';
const TOKEN = 'web-test-token-0123456789abcdef';
const env = { ...process.env, BRIDGE_PORT: String(HUB), BRIDGE_REMOTE_PORT: '18781', BRIDGE_REMOTE_ADMIN_PORT: String(ADMIN), BRIDGE_REMOTE_FILE: STATE, BRIDGE_REMOTE_TUNNEL: 'off', BRIDGE_REMOTE_AUTOSTART: 'off', BRIDGE_TOKEN: TOKEN, BRIDGE_WEB_ANSWER_MS: '700' };
const DAEMON_HOME = fs.mkdtempSync(path.join(fs.realpathSync(OUT), 'home-')); // backups go here, not to the real home
process.on('exit', () => fs.rmSync(DAEMON_HOME, { recursive: true, force: true }));
const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (c, m) => { if (!c) throw new Error(m); };
let passed = 0;
const failures = [];
async function check(name, fn) {
  try { await fn(); passed++; console.log(`  ok   ${name}`); } catch (e) { failures.push(name); console.log(`  FAIL ${name}\n        ${e.stack.split('\n').slice(0, 4).join('\n        ')}`); }
}
const admin = async (route, body, method = 'POST') => {
  const r = await fetch(`http://127.0.0.1:${ADMIN}${route}`, { method, headers: { 'x-bridge-token': TOKEN }, body: body && JSON.stringify(body) });
  return { code: r.status, body: await r.json() };
};
const web = async () => (await admin('/status', null, 'GET')).body.web;
const answer = (what) => async (code) => {
  const p = (await web()).pending.find((x) => x.code === code);
  assert(p, 'the request is not listed for the popup');
  await admin(`/web/${what}`, { id: p.id });
  return p;
};
const text = (r) => r.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
const rpc = (token, body, method = 'POST') => fetch(`${BASE}/mcp`, { method, headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: method === 'POST' ? JSON.stringify(body) : undefined });
const LIST = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
const callMsg = (name, args, meta) => ({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args, ...(meta ? { _meta: meta } : {}) } });
const tokenReq = (p) => fetch(`${BASE}/oauth/token`, { method: 'POST', body: new URLSearchParams(p) });

// A stand-in for the system's folder picker (Linux): it "chooses" what this file says, or cancels when it is empty.
const PICKED = path.join(DAEMON_HOME, 'picked');
const FAKE_BIN = path.join(DAEMON_HOME, 'bin');
fs.mkdirSync(FAKE_BIN);
fs.writeFileSync(path.join(FAKE_BIN, 'zenity'), `#!/bin/sh\n[ -s '${PICKED}' ] || exit 1\ncat '${PICKED}'\n`, { mode: 0o755 });

const start = async () => {
  const d = spawn(process.execPath, [path.join(DIR, 'src/remote/daemon.js')], { env: { ...env, AGENTBRIDGE_DATA: DAEMON_HOME, PATH: `${FAKE_BIN}${path.delimiter}${process.env.PATH}` }, stdio: ['ignore', 'inherit', 'inherit'] });
  for (let i = 0; i < 80; i++) { await sleep(100); if (await admin('/status', null, 'GET').catch(() => null)) return d; }
  throw new Error('the service did not start');
};

// The extension: answers every call, and holds wait_for_user until the test presses Done.
const calls = [];
let pressDone = null;
let ext = null;
let extOn = true;
function extension() {
  const ws = new WebSocket(`ws://127.0.0.1:${HUB}`, { origin: 'chrome-extension://dmehgchfmkfakmcdiadkakfifmmjojjc' });
  ws.on('open', () => ws.send(JSON.stringify({ type: 'hello', role: 'extension', browserId: 'b1', name: 'Test Chrome', platform: 'test', version: '0' })));
  ws.on('message', (raw) => {
    const m = JSON.parse(raw);
    if (m.type !== 'call') return;
    calls.push(m);
    const done = (result) => ws.send(JSON.stringify({ type: 'result', id: m.id, ok: true, result }));
    if (m.tool === 'wait_for_user') pressDone = () => done({ text: 'The user pressed Done.', tabId: 1 });
    else if (m.tool === 'capture') done({ image: { data: 'aGk=', mime: 'image/jpeg', width: 10, height: 10, viewport: { width: 10, height: 10 } } });
    else setTimeout(() => done({ text: `${m.tool} ok`, tabId: 1 }), m.args.slow || 0);
  });
  ws.on('error', () => {});
  ws.on('close', () => { if (extOn) setTimeout(extension, 200); });
  ext = ws;
}

console.log('web connector e2e');
let daemon = await start();
extension();
const provider = new Provider(CALLBACK);
let client;
try {
  await check('off by default: nothing answers on the public port', async () => {
    for (const p of ['/mcp', '/.well-known/oauth-authorization-server', '/oauth/authorize']) assert((await fetch(BASE + p)).status === 404, `${p} answered`);
  });

  await check('only a plain https address is taken as your own', async () => {
    for (const url of ['http://example.com', 'https://example.com/other', 'javascript:alert(1)', 'https://u:p@example.com']) assert((await admin('/web/url', { url })).code === 400, `${url} was accepted`);
    assert((await admin('/web/url', { url: 'https://bridge.example.com/mcp' })).body.web.address === 'https://bridge.example.com', 'the /mcp ending was not trimmed');
    await admin('/web/enable', { on: true });
    const st = await admin('/web/url', { url: BASE });
    assert(st.body.web.url === `${BASE}/mcp` && !st.body.enabled && !st.body.link, JSON.stringify(st.body.web));
  });

  await check('no token: 401 that points to the sign-in; the admin routes are not on the public port', async () => {
    const r = await rpc('', LIST);
    assert(r.status === 401 && r.headers.get('www-authenticate').includes('/.well-known/oauth-protected-resource/mcp'), `${r.status}`);
    assert((await rpc('x'.repeat(43), LIST)).status === 401, 'a made-up token was accepted');
    assert((await fetch(`${BASE}/web/approve`, { method: 'POST', headers: { 'x-bridge-token': TOKEN } })).status === 404, 'admin route on the public port');
  });

  await check('Deny sends the chat app away without a code', async () => {
    let msg = '';
    await connect(BASE, new Provider(CALLBACK), answer('deny')).catch((e) => { msg = e.message; });
    assert(msg === 'refused: access_denied', msg || 'it got in');
    assert(!(await web()).connections.length, 'a connection was stored');
  });

  await check('the SDK client signs in, named after where the answer goes, not what it calls itself', async () => {
    client = await connect(BASE, provider, async (code) => {
      const p = await answer('approve')(code);
      assert(p.name === 'Claude.ai' && p.host === 'claude.ai', JSON.stringify(p));
    });
    assert((await web()).connections.length === 1, 'not listed');
    const saved = fs.readFileSync(STATE, 'utf8');
    assert(!saved.includes(provider.saved.tokens.access_token) && !saved.includes(provider.saved.tokens.refresh_token), 'a token is stored in the clear');
  });

  await check('Gemini is known by the address it really uses', async () => {
    let seen;
    await connect(BASE, new Provider('https://oauth-redirect.googleusercontent.com/r/gemini'), async (code) => { seen = await answer('deny')(code); }).catch(() => {});
    assert(seen.name === 'Gemini', JSON.stringify(seen));
  });

  await check('an unknown site is shown by its address', async () => {
    const p = new Provider('https://claude.ai.evil.example/cb');
    let seen;
    await connect(BASE, p, async (code) => { seen = await answer('deny')(code); }).catch(() => {});
    assert(seen.name === 'claude.ai.evil.example', JSON.stringify(seen));
  });

  await check('20 browser tools and 5 for files: none that run code or touch files, with read-only ones marked', async () => {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    assert(tools.length === 25, `${tools.length}: ${names}`);
    for (const n of ['javascript_tool', 'file_upload', 'gif_creator', 'save_pdf', 'downloads']) assert(!names.includes(n), n);
    assert(tools.find((t) => t.name === 'read_page').annotations.readOnlyHint === true && tools.find((t) => t.name === 'computer').annotations.readOnlyHint === false, 'annotations');
    assert(!JSON.stringify(tools).includes('"save_to_disk"'), 'save_to_disk is offered');
  });

  await check('a call reaches the browser and comes back with its screenshot', async () => {
    let r;
    for (let i = 0; i < 30; i++) { r = await client.callTool({ name: 'navigate', arguments: { url: 'example.com', tabId: 1 } }); if (!r.isError) break; await sleep(200); }
    assert(text(r).includes('navigate ok') && r.content.some((c) => c.type === 'image'), text(r));
    const c = calls.find((x) => x.tool === 'navigate');
    assert(c.agent === 'Claude.ai' && c.sessionId.startsWith('web-'), JSON.stringify(c));
  });

  await check('left-out tools are refused, also inside a batch; nothing is saved to disk', async () => {
    const n = calls.length;
    for (const name of ['javascript_tool', 'file_upload', 'save_pdf']) {
      assert((await client.callTool({ name, arguments: { tabId: 1, text: '1', ref: 'r', paths: ['/etc/hostname'] } })).isError, `${name} ran`);
      const r = await client.callTool({ name: 'browser_batch', arguments: { actions: [{ name: `mcp__agentbridge__${name}`, input: { tabId: 1, text: '1', ref: 'r', paths: ['/etc/hostname'] } }] } });
      assert(r.isError && text(r).includes('not available from a web chat'), text(r));
    }
    for (const url of ['file:///etc/hostname', ' FILE:/etc/hostname', 'fi\nle:///etc/hostname']) {
      for (const r of [await client.callTool({ name: 'navigate', arguments: { tabId: 1, url } }), await client.callTool({ name: 'browser_batch', arguments: { actions: [{ name: 'navigate', input: { tabId: 1, url } }] } })]) assert(r.isError && text(r).includes('not available from a web chat'), `${JSON.stringify(url)}: ${text(r)}`);
    }
    assert(!calls.slice(n).some((c) => c.tool !== 'capture'), `the browser was asked: ${calls.slice(n).map((c) => c.tool)}`);
    await client.callTool({ name: 'computer', arguments: { tabId: 1, action: 'screenshot', save_to_disk: true } });
    assert(!('save_to_disk' in calls.findLast((c) => c.tool === 'computer').args), 'save_to_disk was passed on');
  });

  await check('shared folders: read, list and search there, and nowhere else', async () => {
    const root = path.join(OUT, 'web-share');
    fs.rmSync(root, { recursive: true, force: true });
    fs.mkdirSync(path.join(root, 'proj', 'src'), { recursive: true });
    fs.mkdirSync(path.join(root, 'proj2'));
    const P = fs.realpathSync(path.join(root, 'proj'));
    const put = (f, s) => fs.writeFileSync(path.join(root, f), s);
    put('proj/src/app.php', '<?php\necho "Needle here";\n'); put('proj/.env', 'PASS=topsecret Needle'); put('proj/wp-config.php', 'topsecret Needle'); put('proj2/other.txt', 'topsecret');
    if (process.platform !== 'win32') fs.symlinkSync(path.join(root, 'proj2'), path.join(root, 'proj', 'link'));
    const tool = async (name, args) => { const r = await client.callTool({ name, arguments: args }); return { bad: !!r.isError, t: text(r) }; };
    assert((await tool('read_file', { path: path.join(P, 'src/app.php') })).bad, 'read before any folder was shared');
    for (const add of ['/', process.env.HOME || process.env.USERPROFILE, 'relative', path.join(root, 'nope')]) assert((await admin('/web/folders', { add })).code === 400, `${add} was shared`);
    if (process.platform === 'linux') { // Browse: the same rules as a typed folder
      const pick = async (dir) => { fs.writeFileSync(PICKED, dir ? `${dir}\n` : ''); return admin('/web/folders/pick'); };
      const none = await pick('');
      assert(none.code === 200 && !none.body.web.folders.length, 'cancelling the picker shared something');
      assert((await pick(process.env.HOME)).code === 400, 'the picker shared the home folder');
      assert((await pick(P)).body.web.folders.join() === P, 'the picked folder was not added');
      await admin('/web/folders', { remove: P });
      assert((await fetch(`http://127.0.0.1:${ADMIN}/web/folders/pick`, { method: 'POST', headers: { origin: 'https://evil.example' } })).status === 403, 'a web page can open the picker');
    }
    assert((await admin('/web/folders', { add: P })).body.web.folders.join() === P, 'not added');
    assert((await client.listTools()).tools.length === 25, 'file tools are not offered');
    const got = await tool('read_file', { path: path.join(P, 'src', 'app.php') });
    assert(!got.bad && got.t.includes('2\techo "Needle here";'), got.t);
    assert(calls.some((c) => c.args.action_summary?.startsWith('Reads file:')), 'not in the activity log');
    const ls = await tool('list_files', { path: P, depth: 2 });
    assert(ls.t.includes('app.php') && !/\.env|wp-config|link/.test(ls.t), ls.t);
    const found = await tool('search_files', { path: P, query: 'needle' });
    assert(found.t.includes('app.php:2') && !found.t.includes('topsecret'), found.t);
    const out = [path.join(P, '.env'), path.join(P, 'wp-config.php'), path.join(P, '..', 'proj2', 'other.txt'), path.join(root, 'proj2', 'other.txt'), path.join(P, 'link', 'other.txt'), '/etc/passwd', P + '2'];
    for (const f of out) { const r = await tool('read_file', { path: f }); assert(r.bad && !r.t.includes('topsecret'), `${f}: ${r.t}`); }
    assert((await tool('browser_batch', { actions: [{ name: 'read_file', input: { path: out[0] } }] })).bad, 'read .env in a batch');
  });

  await check('asking for a folder: the user allows it in the popup, and the waiting call goes on', async () => {
    const repo = path.join(OUT, 'web-ask', 'shop');
    fs.rmSync(path.dirname(repo), { recursive: true, force: true });
    fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
    fs.mkdirSync(path.join(repo, 'docs'));
    fs.writeFileSync(path.join(repo, 'docs', 'README.md'), 'hello from the readme');
    const real = fs.realpathSync(repo);
    const read = (p) => client.callTool({ name: 'read_file', arguments: { path: p } });
    const f = path.join(repo, 'docs', 'README.md');
    for (const a of (await web()).asks) { assert(!a.folder.startsWith('/etc'), 'a system folder was offered'); await admin('/web/share', { id: a.id, allow: false }); } // left by the checks above
    const nav = text(await client.callTool({ name: 'navigate', arguments: { tabId: 1, url: `file://${f}` } }));
    assert(nav.includes('read_file'), nav);
    assert(text(await read(f)).includes('press Allow') && (await web()).asks.length === 1, 'the user was not asked');
    const waiting = read(f); // asks again while the first request is still open: no second one
    await sleep(150);
    const [ask, ...more] = (await web()).asks;
    assert(!more.length && ask.folder === real && ask.name === 'Claude.ai', JSON.stringify([ask, more]));
    assert(calls.some((c) => c.tool === 'notice' && c.args.message?.includes(real)), 'no notification');
    await admin('/web/share', { id: ask.id, allow: true });
    assert(text(await waiting).includes('hello from the readme'), text(await waiting));
    // Nothing to offer: missing, home, hidden, a system file's folder is offered but Deny holds.
    for (const p of ['~', '~/nope-xyz/README.md', path.join(repo, '..', '.hidden', 'x')]) { const r = await read(p); assert(r.isError && !(await web()).asks.length, `${p}: ${text(r)}`); }
    fs.mkdirSync(path.join(OUT, 'web-ask', 'other'));
    const other = path.join(OUT, 'web-ask', 'other');
    await admin('/web/folders', { remove: real });
    const p2 = client.callTool({ name: 'list_files', arguments: { path: repo } });
    await sleep(150);
    await admin('/web/share', { id: (await web()).asks[0].id, allow: false });
    assert(text(await p2).includes('did not allow') && text(await read(f)).includes('did not allow') && !(await web()).asks.length, 'Deny did not hold');
    assert(!(await web()).folders.includes(real) && other, 'shared after Deny');
  });

  await check('changing files: each one shown and accepted or rejected, with Undo, and never outside or in secret files', async () => {
    const dir = path.join(OUT, 'web-edit');
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(path.join(dir, 'proj', '.git'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'secret'));
    const P = fs.realpathSync(path.join(dir, 'proj'));
    const at = (...x) => path.join(P, ...x);
    fs.writeFileSync(at('README.md'), '# Title\r\nsame\r\nsame\r\n');
    fs.writeFileSync(at('.env'), 'A=1');
    fs.writeFileSync(at('bin.dat'), Buffer.from([0x41, 0xff, 0x42]));
    const tool = async (name, args) => { const r = await client.callTool({ name, arguments: args }); return { bad: !!r.isError, t: text(r) }; };
    const edit = (o, n, more = {}) => tool('edit_file', { path: at('README.md'), old_text: o, new_text: n, ...more });
    await admin('/web/folders', { add: P });
    const read = (f) => fs.readFileSync(at(f), 'utf8');
    const next = async () => { for (let i = 0; i < 40; i++) { const [c] = (await web()).changes; if (c) return c; await sleep(20); } throw new Error('nothing to review'); };
    const answer1 = async (call, accept, always) => { const c = await next(); await admin('/web/change', { id: c.id, accept, always }); return call; };
    // Shown first, with the diff; nothing is written until Accept, and the waiting call goes on.
    const first = edit('# Title', 'Hello $& \u202e there\n# Title');
    const c = await next();
    assert(c.name === 'Claude.ai' && c.path === at('README.md') && c.added === 1 && c.removed === 0 && JSON.stringify(c.rows[0]) === JSON.stringify(['+', 1, 'Hello $& ⟨U+202E⟩ there']) && c.rows[1][0] === ' ', JSON.stringify(c));
    assert(read('README.md').startsWith('# Title') && calls.some((x) => x.tool === 'notice' && x.args.title?.includes('change a file')), 'written too early, or no notice');
    await admin('/web/change', { id: c.id, accept: true });
    const done = await first;
    assert(!done.bad && read('README.md') === 'Hello $& \u202e there\r\n# Title\r\nsame\r\nsame\r\n', done.t);
    const kept = /kept in (.+)$/.exec(done.t)[1];
    assert(kept.startsWith(DAEMON_HOME) && fs.readFileSync(kept, 'utf8') === '# Title\r\nsame\r\nsame\r\n', `backup: ${kept}`);
    // Reject leaves the file alone, and the same change again gets the same No.
    const was = read('README.md');
    assert((await answer1(edit('# Title', 'BAD'), false)).t.includes('rejected') && (await edit('# Title', 'BAD')).t.includes('rejected') && read('README.md') === was, 'Reject did not hold');
    // Accepted after the chat's call gave up: made at once, and the repeated call gets the result.
    const slow = await edit('# Title', '# Late');
    assert(slow.bad && slow.t.includes('same arguments'), slow.t);
    await admin('/web/change', { id: (await next()).id, accept: true });
    assert(read('README.md').includes('# Late') && (await edit('# Title', '# Late')).t.includes('Changed'), 'late accept');
    // Undo, but not once the file was changed by someone else.
    const [d] = (await web()).done;
    assert((await admin('/web/undo', { id: d.id })).code === 200 && read('README.md') === was && (await admin('/web/undo', { id: d.id })).code === 409, 'undo');
    const stale = edit('# Title', '# Stale');
    const sc = await next();
    fs.appendFileSync(at('README.md'), 'mine');
    assert((await admin('/web/change', { id: sc.id, accept: true })).code === 409 && (await stale).bad && read('README.md') === `${was}mine`, 'overwrote my own edit');
    assert((await edit('same', 'x')).t.includes('2 times') && (await edit('nope', 'x')).bad, 'matching');
    // A new file, and "stop asking for this folder".
    assert(!(await answer1(tool('write_file', { path: at('src', 'new', 'a.txt'), content: 'new' }), true)).bad && read('src/new/a.txt') === 'new', 'not created');
    assert((await admin('/web/undo', { id: (await web()).done[0].id })).code === 200 && !fs.existsSync(at('src', 'new', 'a.txt')), 'undo of a new file');
    assert(!(await answer1(edit('same', 'x', { replace_all: true }), true, true)).bad && (await web()).autoEdit.join() === P, 'always');
    assert(!(await edit('# Title', '# Auto')).bad && read('README.md').includes('# Auto'), 'asked again after always');
    assert((await tool('write_file', { path: at('README.md'), content: 'gone' })).bad, 'overwrote without being told to');
    if (process.platform !== 'win32') { fs.symlinkSync(path.join(dir, 'secret'), at('link')); fs.symlinkSync(path.join(dir, 'secret', 'made.txt'), at('dangling')); }
    for (const f of [at('.env'), at('.git', 'hooks', 'pre-commit'), at('id_rsa'), at('wp-config.php'), at('..', 'secret', 'x.txt'), at('link', 'x.txt'), at('dangling'), P]) assert((await tool('write_file', { path: f, content: 'x', overwrite: true })).bad, `${f} was written`);
    assert(fs.readFileSync(at('.env'), 'utf8') === 'A=1' && !fs.readdirSync(path.join(dir, 'secret')).length, 'something got through');
    assert((await tool('edit_file', { path: at('bin.dat'), old_text: 'A', new_text: 'C' })).bad, 'a file that is not UTF-8 was changed');
    for (const a of (await web()).asks) await admin('/web/share', { id: a.id, allow: false });
    await admin('/web/folders', { auto: { folder: P, on: false } });
    const off = edit('# Auto', 'x');
    const oc = await next();
    await admin('/web/folders', { remove: P }); // no longer shared: Accept can't write there any more
    assert((await admin('/web/change', { id: oc.id, accept: true })).code === 409 && (await off).bad && read('README.md').includes('# Auto'), 'written to a folder that is not shared');
    assert(!(await web()).autoEdit.length, 'still on after Remove');
  });

  await check('several changes: accept all, also two edits of one file; reject all; undo all', async () => {
    const dir = path.join(OUT, 'web-many');
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir);
    const P = fs.realpathSync(dir);
    const at = (x) => path.join(P, x);
    fs.writeFileSync(at('a.txt'), 'one\ntwo\nthree\n');
    fs.writeFileSync(at('b.txt'), 'bee\n');
    await admin('/web/folders', { add: P });
    const edit = (f, o, n) => client.callTool({ name: 'edit_file', arguments: { path: at(f), old_text: o, new_text: n } });
    const waiting = async (n) => { for (let i = 0; i < 40; i++) { const { changes } = await web(); if (changes.length === n) return changes.map((c) => c.id); await sleep(15); } throw new Error(`never ${n} waiting`); };
    const ask = () => [edit('a.txt', 'one', '1'), edit('a.txt', 'three', '3'), edit('b.txt', 'bee', 'B'), client.callTool({ name: 'write_file', arguments: { path: at('c.txt'), content: 'new' } })];
    let all = ask();
    await admin('/web/change', { ids: await waiting(4), accept: false });
    assert((await Promise.all(all)).every((r) => text(r).includes('rejected')) && fs.readFileSync(at('a.txt'), 'utf8') === 'one\ntwo\nthree\n' && !fs.existsSync(at('c.txt')), 'reject all');
    all = [edit('a.txt', 'one\n', '1\n'), edit('a.txt', 'three\n', '3\n'), edit('b.txt', 'bee\n', 'B\n'), client.callTool({ name: 'write_file', arguments: { path: at('c.txt'), content: 'new!' } })];
    const r = await admin('/web/change', { ids: await waiting(4), accept: true });
    const said = (await Promise.all(all)).map(text);
    assert(r.code === 200 && fs.readFileSync(at('a.txt'), 'utf8') === '1\ntwo\n3\n' && fs.readFileSync(at('b.txt'), 'utf8') === 'B\n' && fs.readFileSync(at('c.txt'), 'utf8') === 'new!', JSON.stringify([r.body.error, said]));
    const done = (await web()).done.slice(0, 4);
    assert(done.every((d) => d.rows.length), 'no diff kept for the list');
    const u = await admin('/web/undo', { ids: done.map((d) => d.id) });
    assert(u.code === 200 && fs.readFileSync(at('a.txt'), 'utf8') === 'one\ntwo\nthree\n' && fs.readFileSync(at('b.txt'), 'utf8') === 'bee\n' && !fs.existsSync(at('c.txt')), `undo all: ${u.body.error}`);
    await admin('/web/folders', { remove: P });
    const { SERVICE } = await import('../../extension/settings.js');
    const { SERVICE_VERSION } = await import('../src/config.js');
    assert(SERVICE === SERVICE_VERSION, 'the extension and the server disagree on the version');
  });

  await check('review later: the chat goes on, one entry per file; accept, reject, comments; kept over a restart; auto accept', async () => {
    const dir = path.join(OUT, 'web-later');
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir);
    const P = fs.realpathSync(dir);
    const at = (x) => path.join(P, x);
    const read = (f) => fs.readFileSync(at(f), 'utf8');
    fs.writeFileSync(at('a.txt'), 'one\ntwo\nthree\n');
    fs.writeFileSync(at('b.txt'), 'bee\n');
    await admin('/web/folders', { add: P });
    const edit = async (f, o, n) => { const r = await client.callTool({ name: 'edit_file', arguments: { path: at(f), old_text: o, new_text: n } }); return { bad: !!r.isError, t: text(r) }; };
    const make = async (f, content) => text(await client.callTool({ name: 'write_file', arguments: { path: at(f), content } }));
    const list = async () => (await web()).review;
    const it = (...es) => es.map(({ id, rev }) => ({ id, rev }));
    const of = async (f) => (await list()).find((e) => e.path === at(f));
    // Ask first is the default; a message goes along with the answer.
    assert((await web()).editMode === 'ask', 'the default changed');
    const asked = edit('b.txt', 'bee', 'wasp');
    let c; for (let i = 0; i < 40 && !c; i++) { [c] = (await web()).changes; await sleep(15); }
    await admin('/web/change', { id: c.id, accept: false, message: 'call it hornet' });
    assert((await asked).t.includes('They say: call it hornet') && read('b.txt') === 'bee\n', (await asked).t);
    // A change that waits when the mode is switched is made, and the chat goes on.
    const held = edit('b.txt', 'bee', 'hornet');
    for (let i = 0; i < 40 && !(await web()).changes.length; i++) await sleep(15);
    assert((await admin('/web/mode', { mode: 'nope' })).code === 400 && (await admin('/web/mode', { mode: 'later' })).code === 200, 'mode');
    assert(!(await held).bad && read('b.txt') === 'hornet\n', (await held).t);
    // Several at once, two of them in one file: all made without an answer, one entry per file.
    const t0 = Date.now();
    const all = await Promise.all([edit('a.txt', 'one', '1'), edit('a.txt', 'three', '3'), make('sub/c.txt', 'new')]);
    assert(Date.now() - t0 < 600 && !all[0].bad && !all[1].bad && all[0].t.includes('reviews this later') && read('a.txt') === '1\ntwo\n3\n' && read('sub/c.txt') === 'new', JSON.stringify(all));
    const a = await of('a.txt');
    assert((await list()).length === 3 && a.rev === 2 && a.added === 2 && a.removed === 2 && !(await web()).changes.length, JSON.stringify(await list()));
    // A comment alone: told once, at the start of the next answer, and the change stays.
    assert((await admin('/web/review', { items: it(a) })).code === 400, 'an empty review');
    await admin('/web/review', { items: it(a), message: 'use words' });
    assert((await web()).notes.join() === 'Claude.ai', 'not waiting to be told');
    const next = text(await client.callTool({ name: 'list_files', arguments: {} }));
    assert(next.startsWith('[AgentBridge') && next.includes('use words') && next.includes('Shared folders') && !(await web()).notes.length, next);
    assert(!text(await client.callTool({ name: 'list_files', arguments: {} })).includes('use words') && (await of('a.txt')).comments.join() === 'use words', 'told twice');
    // Accepting what was changed after the user looked is refused.
    await edit('a.txt', 'two', '2');
    assert((await admin('/web/review', { items: it(a), accept: true })).code === 409 && await of('a.txt'), 'accepted unseen');
    // The list, with a message still to deliver, survives a restart.
    await admin('/web/review', { items: it(await of('b.txt')), message: 'still there?' });
    daemon.kill();
    await new Promise((r) => daemon.on('exit', r));
    daemon = await start();
    assert((await list()).length === 3 && (await of('a.txt')).rev === 3 && (await of('a.txt')).rows.length && (await web()).editMode === 'later' && (await web()).notes.length === 1, 'lost in the restart');
    // Reject puts back the first version, all edits at once; a new file goes; the chat hears of it.
    assert((await admin('/web/review', { items: it(await of('a.txt'), await of('sub/c.txt')), accept: false, message: 'too much' })).code === 200, 'reject');
    assert(read('a.txt') === 'one\ntwo\nthree\n' && !fs.existsSync(at('sub/c.txt')), 'not put back');
    let told; for (let i = 0; i < 40; i++) { told = text(await client.callTool({ name: 'list_files', arguments: {} })); if (told.includes('rejected')) break; await sleep(200); }
    assert(told.includes('still there?') && told.includes('rejected your change') && told.includes('too much') && told.includes('new file was removed'), told);
    // The stand-in browser needs a moment to come back after the restart; edits go through it (Pause counts for them).
    for (let i = 0; i < 100 && (await client.callTool({ name: 'tabs_context', arguments: {} })).isError; i++) await sleep(200);
    // Accept keeps it, and Undo is still there after.
    assert((await admin('/web/review', { items: it(await of('b.txt')), accept: true })).code === 200 && !(await list()).length && read('b.txt') === 'hornet\n', 'accept');
    assert((await admin('/web/undo', { id: (await web()).done[0].id })).code === 200 && read('b.txt') === 'bee\n', 'undo after accept');
    // What I wrote myself afterwards is never thrown away by a Reject.
    await edit('b.txt', 'bee', 'ant');
    fs.appendFileSync(at('b.txt'), 'mine');
    assert((await admin('/web/review', { items: it(await of('b.txt')), accept: false })).code === 409 && read('b.txt') === 'ant\nmine', 'my edit was lost');
    await admin('/web/review', { items: it(await of('b.txt')), accept: true });
    // Taken back by the chat itself: nothing left to review. Auto accept: nothing to review at all, still inside the rules.
    await edit('b.txt', 'ant', 'x'); await edit('b.txt', 'x', 'ant');
    assert(!(await list()).length, 'an entry without a change');
    await admin('/web/mode', { mode: 'auto' });
    assert(!(await edit('b.txt', 'ant', 'auto')).bad && read('b.txt').startsWith('auto') && !(await list()).length && (await web()).done[0].path === at('b.txt'), 'auto');
    assert((await client.callTool({ name: 'write_file', arguments: { path: at('.env'), content: 'x' } })).isError && !fs.existsSync(at('.env')), 'auto wrote a hidden file');
    await admin('/web/mode', { mode: 'ask' });
    await admin('/web/folders', { remove: P });
  });

  await check('the diff: far-apart changes, long files, line ends', async () => {
    const { diffRows } = await import('../src/remote/review.js');
    const lines = Array.from({ length: 60 }, (_, i) => `l${i + 1}`);
    const after = [...lines]; after[4] = 'X'; after.splice(50, 1);
    const r = diffRows(lines.join('\n'), after.join('\n'));
    assert(r.added === 1 && r.removed === 2 && r.rows.filter((x) => x[0] === '…').length === 1 && r.rows.some((x) => x.join() === '-,5,l5') && r.rows.some((x) => x.join() === '+,5,X') && r.rows.some((x) => x.join() === '-,51,l51') && r.rows.length === 16, JSON.stringify(r));
    const big = diffRows(null, 'a\n'.repeat(5000));
    assert(big.rows.length === 400 && big.hidden === 4601 && !diffRows('a\n', 'a\r\n').rows.length, `${big.rows.length} ${big.hidden}`);
  });

  await check('Full control: all 25 tools, uploads only from shared folders; switching it off takes them back', async () => {
    await admin('/web/full', { on: true });
    assert((await client.listTools()).tools.length === 30, 'not all tools');
    assert(!(await client.callTool({ name: 'javascript_tool', arguments: { tabId: 1, text: '1' } })).isError, 'JavaScript refused');
    const P = (await web()).folders[0];
    const up = (f) => client.callTool({ name: 'file_upload', arguments: { tabId: 1, ref: 'r', paths: [f] } });
    const ok = await up(path.join(P, 'src', 'app.php'));
    assert(!ok.isError, text(ok));
    for (const f of [path.join(P, '.env'), path.join(OUT, 'web-state.json')]) assert((await up(f)).isError, `${f} was uploaded`);
    assert((await client.callTool({ name: 'navigate', arguments: { tabId: 1, url: 'file:///etc/hostname' } })).isError, 'file:// opened');
    await admin('/web/full', { on: false });
    await admin('/web/folders', { remove: P });
    assert((await client.listTools()).tools.length === 25, 'still offered');
    assert((await client.callTool({ name: 'javascript_tool', arguments: { tabId: 1, text: '1' } })).isError && (await client.callTool({ name: 'read_file', arguments: { path: path.join(P, 'src', 'app.php') } })).isError, 'still works');
  });

  await check('a long batch stops in time and says where', async () => {
    const r = await client.callTool({ name: 'browser_batch', arguments: { actions: Array.from({ length: 6 }, () => ({ name: 'read_page', input: { tabId: 1, slow: 300 } })) } });
    assert(!r.isError && /Stopped after [345] of 6/.test(text(r)), text(r));
  });

  await check('wait_for_user answers early, and a Done between two calls is kept', async () => {
    const wait = () => client.callTool({ name: 'wait_for_user', arguments: { tabId: 1, message: 'Log in' } });
    const t = Date.now();
    assert(text(await wait()).includes('not pressed Done yet') && Date.now() - t < 5000, 'did not answer early');
    assert(text(await wait()).includes('not pressed Done yet'), 'second wait');
    assert(calls.filter((c) => c.tool === 'wait_for_user').length === 1, 'Chrome was asked twice');
    pressDone();
    await sleep(150);
    assert(text(await wait()).includes('pressed Done.'), 'Done was lost');
  });

  await check('ChatGPT conversations get a tab group each; other chats share one per connection', async () => {
    const t = provider.saved.tokens.access_token;
    const sid = async (meta) => { await rpc(t, callMsg('tabs_context', {}, meta)); return calls.findLast((c) => c.tool === 'tabs_context').sessionId; };
    const [a, b, a2, none, none2] = [await sid({ 'openai/session': 'A' }), await sid({ 'openai/session': 'B' }), await sid({ 'openai/session': 'A' }), await sid(), await sid()];
    assert(a === a2 && a !== b && none === none2 && none !== a, [a, b, a2, none, none2].join(' '));
  });

  await check('a restart keeps the connection, with no new sign-in', async () => {
    daemon.kill();
    await new Promise((r) => daemon.on('exit', r));
    daemon = await start();
    let r;
    for (let i = 0; i < 40; i++) { r = await client.callTool({ name: 'tabs_context', arguments: {} }); if (!r.isError) return; await sleep(200); }
    throw new Error(text(r));
  });

  await check('refresh tokens work, and only for the app they were given to', async () => {
    const { client: c, tokens } = provider.saved;
    const other = await (await fetch(`${BASE}/oauth/register`, { method: 'POST', body: JSON.stringify({ redirect_uris: [CALLBACK], token_endpoint_auth_method: 'none' }) })).json();
    assert((await tokenReq({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: other.client_id })).status === 400, 'another app used it');
    const r = await tokenReq({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: c.client_id });
    const j = await r.json();
    assert(r.status === 200 && j.refresh_token !== tokens.refresh_token, JSON.stringify(j));
    assert((await rpc(j.access_token, LIST)).status === 200, 'the new token does not work');
  });

  await check('codes: once only, PKCE checked, client secret checked', async () => {
    const verifier = crypto.randomBytes(32).toString('base64url');
    const reg = await (await fetch(`${BASE}/oauth/register`, { method: 'POST', body: JSON.stringify({ redirect_uris: [CALLBACK], token_endpoint_auth_method: 'client_secret_post' }) })).json();
    const url = (over = {}) => `${BASE}/oauth/authorize?${new URLSearchParams({ response_type: 'code', client_id: reg.client_id, redirect_uri: CALLBACK, state: 's', code_challenge_method: 'S256', code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), ...over })}`;
    const code = async () => (await signInPage(BASE, url(), answer('approve'))).searchParams.get('code');
    const good = { grant_type: 'authorization_code', client_id: reg.client_id, client_secret: reg.client_secret, redirect_uri: CALLBACK, code_verifier: verifier };
    assert((await tokenReq({ ...good, code: await code(), code_verifier: 'wrong' })).status === 400, 'a wrong verifier passed');
    assert((await tokenReq({ ...good, code: await code(), client_secret: 'wrong' })).status === 401, 'a wrong secret passed');
    const c = await code();
    assert((await tokenReq({ ...good, code: c })).status === 200, 'a good code failed');
    assert((await tokenReq({ ...good, code: c })).status === 400, 'a code worked twice');
    const at = async (over) => { const r = await fetch(url(over), { redirect: 'manual' }); return [r.status, r.headers.get('location') || '']; };
    assert((await at({ redirect_uri: 'https://evil.example/cb' }))[0] === 400, 'sent to an unregistered address');
    assert((await at({ code_challenge_method: 'plain' }))[1].includes('error=invalid_request'), 'PKCE plain passed');
    assert((await at({ resource: 'https://other.example/mcp' }))[1].includes('error=invalid_target'), 'another resource passed');
  });

  await check('apps cannot register an unsafe address; waiting sign-ins are limited', async () => {
    for (const u of ['http://example.com/cb', 'javascript:alert(1)', 'https://a.example/#x']) assert((await fetch(`${BASE}/oauth/register`, { method: 'POST', body: JSON.stringify({ redirect_uris: [u] }) })).status === 400, u);
    const { client: c } = provider.saved;
    const u = `${BASE}/oauth/authorize?${new URLSearchParams({ response_type: 'code', client_id: c.client_id, redirect_uri: CALLBACK, code_challenge_method: 'S256', code_challenge: 'a'.repeat(43) })}`;
    const codes = [];
    for (let i = 0; i < 4; i++) codes.push((await fetch(u)).status);
    assert(codes.join() === '200,200,200,429', codes.join());
    for (const p of (await web()).pending) await admin('/web/deny', { id: p.id });
  });

  await check('Remove cuts the connection at once, and Off closes the door', async () => {
    const t = provider.saved.tokens.access_token;
    assert((await rpc(t, LIST)).status === 200, 'not connected before the test');
    assert((await rpc(t, null, 'GET')).status === 405, 'GET');
    const c = (await web()).connections.find((x) => x.name === 'Claude.ai');
    for (const x of (await web()).connections) await admin('/web/remove', { id: x.id });
    assert(c && (await rpc(t, LIST)).status === 401, 'still connected after Remove');
    await admin('/web/enable', { on: false });
    assert((await rpc(t, LIST)).status === 404, 'still answering when off');
  });
  await check('a free address that Cloudflare dropped is noticed and replaced', async () => {
    // A stand-in for Cloudflare: "gone" does not exist any more, a new request gets "fresh".
    const cloud = http.createServer((q, r) => { const u = new URL(q.url, 'http://x'); r.end(JSON.stringify(u.pathname === '/tunnel' ? { result: { id: 'i2', secret: 's', account_tag: 'a', hostname: 'fresh-test.trycloudflare.com' } } : u.searchParams.get('name').startsWith('gone') ? { Status: 3 } : { Status: 0, Answer: [1] })); });
    await new Promise((r) => cloud.listen(0, '127.0.0.1', r));
    const fake = path.join(OUT, 'fake-cloudflared.mjs');
    fs.writeFileSync(fake, "console.log('INF Registered tunnel connection'); setInterval(() => {}, 1000);");
    const file = path.join(OUT, 'tunnel-state.json');
    fs.writeFileSync(file, JSON.stringify({ web: { enabled: true, connections: [{ id: 'c', name: 'Claude.ai', host: 'claude.ai', clientId: 'x', approvedAt: 1, lastSeen: Date.now(), access: [], refresh: [] }] }, lastHost: 'gone-test.trycloudflare.com', quick: { id: 'i1', secret: 's', account: 'a', hostname: 'gone-test.trycloudflare.com' } }));
    const d = spawn(process.execPath, [path.join(DIR, 'src/remote/daemon.js')], { env: { ...env, BRIDGE_PORT: '18775', BRIDGE_REMOTE_PORT: '18776', BRIDGE_REMOTE_ADMIN_PORT: '18777', BRIDGE_REMOTE_FILE: file, BRIDGE_REMOTE_TUNNEL: 'cloudflare', BRIDGE_CLOUDFLARED: fake, BRIDGE_TEST_CLOUD: `http://127.0.0.1:${cloud.address().port}`, BRIDGE_TUNNEL_CHECK_MS: '100' }, stdio: ['ignore', 'inherit', 'inherit'] });
    try {
      const urls = [];
      let st;
      for (let i = 0; i < 100 && !String(urls.at(-1)).includes('fresh'); i++) {
        await sleep(50);
        st = await fetch('http://127.0.0.1:18777/status', { headers: { 'x-bridge-token': TOKEN } }).then((r) => r.json()).catch(() => null);
        if (st?.web.url && urls.at(-1) !== st.web.url) urls.push(st.web.url);
      }
      assert(urls[0]?.includes('gone') && urls.at(-1).includes('fresh-test'), urls.join(' '));
      assert(st.web.moved === true && st.dir && st.version >= 2, JSON.stringify(st.web));
    } finally { d.kill(); cloud.close(); }
  });

  await check('two copies: one shared token, and a clear message when an older copy with its own is running', async () => {
    const home = path.join(OUT, 'token-home');
    fs.rmSync(home, { recursive: true, force: true });
    fs.mkdirSync(home, { recursive: true });
    const e = { ...env, HOME: home, USERPROFILE: home };
    delete e.BRIDGE_TOKEN;
    const token = () => execFileSync(process.execPath, [path.join(DIR, 'src/token.js')], { env: e, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const t = token();
    const f = path.join(home, '.agentbridge', 'token');
    assert(t.length > 20 && t === token() && fs.readFileSync(f, 'utf8').trim() === t, 'the token is not shared');
    if (process.platform !== 'win32') assert((fs.statSync(f).mode & 0o777) === 0o600, 'others can read the token');
    let said = '';
    try { execFileSync(process.execPath, [path.join(DIR, 'src/cli.js'), 'web', 'status'], { env: { ...env, BRIDGE_TOKEN: 'another-copys-token' }, encoding: 'utf8', stdio: 'pipe' }); } catch (x) { said = x.stderr; }
    assert(said.includes('another copy of AgentBridge is already running') && said.includes('remote stop'), said);
  });

  await check('starting with the computer: the right file for each system, and it really starts the server', async () => {
    const { autostartFile } = await import('../src/remote/autostart.js');
    const mac = autostartFile('darwin', '/opt/node', '/Users/a & b/daemon.js', '/Users/a', {});
    assert(mac.file.endsWith('com.agentbridge.server.plist') && mac.text.includes('<string>/Users/a &amp; b/daemon.js</string>'), mac.text);
    const win = autostartFile('win32', 'C:\\node.exe', 'C:\\My App\\daemon.js', 'C:\\Users\\a', { APPDATA: 'C:\\R' });
    assert(win.text.includes('.Run """C:\\node.exe"" ""C:\\My App\\daemon.js""", 0, False'), win.text);
    const lin = autostartFile('linux', '/usr/bin/node', '/home/a b/100%/daemon.js', '/home/a', {});
    assert(lin.file === path.join('/home/a', '.config', 'autostart', 'agentbridge.desktop') && lin.text.includes('Exec="/usr/bin/node" "/home/a b/100%%/daemon.js"'), lin.text);
    // On and off, in a home of its own.
    const home = path.join(OUT, 'auto-home');
    fs.rmSync(home, { recursive: true, force: true });
    const e = { ...env, HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'AppData'), XDG_CONFIG_HOME: '' };
    const cli = (on) => execFileSync(process.execPath, [path.join(DIR, 'src/cli.js'), 'autostart', on], { env: e, encoding: 'utf8' });
    const file = /\((.+)\)/.exec(cli('on'))[1];
    assert(file.startsWith(home) && fs.existsSync(file), file);
    cli('off');
    assert(!fs.existsSync(file), 'off left the file');
  });
} finally {
  extOn = false;
  ext?.close();
  daemon.kill();
}
console.log(`\n${passed} passed, ${failures.length} failed${failures.length ? `: ${failures.join('; ')}` : ''}`);
process.exit(failures.length ? 1 : 0);
