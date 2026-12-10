// Builds the remote-access images in docs/images/: the phone's pairing, session list and chat screens, the popup's
// Remote access card, and remote.webp, the three-step picture the README shows. Run: npm run remote-images
// (from server/). Everything is made up and local: a throwaway Claude home with three sessions, a remote service on
// spare ports with no tunnel, and a copy of the extension. Nothing of yours is read, and nothing leaves this computer.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import QRCode from 'qrcode';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.resolve(HERE, '..');
const ROOT = path.resolve(SERVER, '..');
const OUT = path.join(ROOT, 'docs/images');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-remote-images-'));
const HOME = path.join(TMP, 'claude');
const HUB = 19870; // phone side 19871, admin side 19872
const TOKEN = 'remote-images-token-0123456789';
const FAKE_HOST = 'quiet-river-lantern.trycloudflare.com'; // what a real link looks like; the shots use no tunnel
const env = {
  ...process.env, CLAUDE_CONFIG_DIR: HOME, BRIDGE_PORT: String(HUB), BRIDGE_TOKEN: TOKEN, BRIDGE_REMOTE_TUNNEL: 'off',
  BRIDGE_REMOTE_ENABLE: '1', BRIDGE_REMOTE_FILE: path.join(TMP, 'remote.json'), BRIDGE_REMOTE_AUTOSTART: 'off',
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const admin = async (method, route, body) => (await fetch(`http://127.0.0.1:${HUB + 2}${route}`, {
  method, headers: { 'content-type': 'application/json', 'x-bridge-token': TOKEN }, body: body ? JSON.stringify(body) : undefined,
})).json();

// ---------------------------------------------------------------- three Claude Code sessions
const t0 = Date.now() - 20 * 60000;
const at = (min) => new Date(t0 + min * 60000).toISOString();
const SESSIONS = [
  {
    sid: '6f1d2c3b-4a59-4e6f-8a7b-1c2d3e4f5a60', folder: 'shop', title: 'Shop dark mode', hook: 'stop', when: 18,
    turns: [
      ['you', 'Add a dark mode toggle to the shop, and keep the choice after a reload'],
      ['agent', `Dark mode is in. Here is what changed:

- **Toggle** in the header, next to the cart
- The choice is saved in \`localStorage\`, so it survives a reload
- Colours come from CSS variables in \`theme.css\`

\`\`\`css
[data-theme="dark"] { --bg: #0e1014; --text: #e8eaed; }
\`\`\`

All **42 tests** pass. Want me to deploy it to staging?`],
    ],
  },
  {
    sid: '7a2e3d4c-5b6a-4f70-9b8c-2d3e4f5a6b71', folder: 'api', title: 'Fix flaky login test', hook: 'prompt', when: 19,
    turns: [
      ['you', 'The login test fails about one run in ten. Find out why'],
      ['agent', 'It races the session cookie: the test reads it before the redirect has finished. Fixing that now.'],
    ],
  },
  {
    sid: '8b3f4e5d-6c7b-4081-8c9d-3e4f5a6b7c82', folder: 'docs', title: 'Release notes 2.4', hook: 'idle', when: 9,
    turns: [
      ['you', 'Write the release notes for 2.4 from the merged pull requests'],
      ['agent', 'Done: **RELEASE-NOTES.md** has 14 items in three groups (new, fixed, changed).'],
    ],
  },
];
for (const s of SESSIONS) {
  const file = path.join(HOME, 'projects', `-work-${s.folder}`, `${s.sid}.jsonl`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const lines = s.turns.map(([role, text], i) => (role === 'you'
    ? { type: 'user', message: { role: 'user', content: text }, timestamp: at(s.when - 2 + i), cwd: `/work/${s.folder}`, sessionId: s.sid }
    : { type: 'assistant', message: { id: `m${i}`, role: 'assistant', content: [{ type: 'text', text }] }, timestamp: at(s.when - 2 + i), cwd: `/work/${s.folder}` }));
  lines.push({ type: 'ai-title', aiTitle: s.title, sessionId: s.sid });
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  s.file = file;
}

const daemon = spawn(process.execPath, [path.join(SERVER, 'src/remote/daemon.js')], { env, stdio: 'ignore' });
const hooks = [];
try {
  for (let i = 0; i < 50; i++) { try { if ((await admin('GET', '/status')).running) break; } catch {} await sleep(100); }
  // The hooks, as each session would run them: one finished and waiting for the phone, one working, one finished
  // before remote access was on (a headless-style run never waits, which leaves it idle).
  for (const s of SESSIONS) {
    const event = s.hook === 'idle' ? 'stop' : s.hook;
    const h = spawn(process.execPath, [path.join(SERVER, 'src/hook.js'), event], {
      env: { ...env, BRIDGE_PTY: '', CLAUDE_CODE_SESSION_ATTENDED: '', CLAUDE_CODE_ENTRYPOINT: s.hook === 'idle' ? 'sdk-cli' : 'cli', BRIDGE_HOLD_MAX_S: '120' },
      stdio: ['pipe', 'ignore', 'ignore'],
    });
    h.stdin.end(JSON.stringify({ session_id: s.sid, transcript_path: s.file, cwd: `/work/${s.folder}`, prompt: s.turns.at(-2)?.[1] }));
    hooks.push(h);
    await sleep(250);
  }

  const browser = await chromium.launch({ channel: 'chromium' });
  const shots = {};

  // ---------------------------------------------------------------- the phone
  const phone = await browser.newPage({ viewport: { width: 390, height: 700 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const secret = JSON.parse(fs.readFileSync(env.BRIDGE_REMOTE_FILE, 'utf8')).secret;
  await phone.goto(`http://127.0.0.1:${HUB + 1}/#k=${secret}`);
  await phone.locator('#code').filter({ hasText: /\d{4}/ }).waitFor({ timeout: 8000 });
  await sleep(300);
  shots.pair = await phone.screenshot();
  const pending = (await admin('GET', '/status')).pending[0];

  // ---------------------------------------------------------------- the popup, while that phone waits to be allowed
  const EXT = path.join(TMP, 'extension');
  fs.cpSync(path.join(ROOT, 'extension'), EXT, { recursive: true });
  const ctx = await chromium.launchPersistentContext(path.join(TMP, 'profile'), {
    channel: 'chromium', headless: true, deviceScaleFactor: 2, args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
  });
  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent('serviceworker');
  const extId = new URL(sw.url()).host;
  for (let i = 0; i < 50 && !(await sw.evaluate(() => !!globalThis.chrome?.storage?.local)); i++) await sleep(100);
  await sw.evaluate((port) => chrome.storage.local.set({ port, browserName: 'Work Chrome' }), HUB);
  const qr = await QRCode.toString(`https://${FAKE_HOST}/#k=${'x'.repeat(43)}`, { type: 'svg', margin: 1, color: { dark: '#111111', light: '#ffffff' } });
  const pop = await ctx.newPage();
  // The card asks the real service; only the tunnel's address is made up, since these shots run without one.
  await pop.route(`http://127.0.0.1:${HUB + 2}/**`, async (route) => {
    const r = await route.fetch({ headers: { ...route.request().headers(), 'x-bridge-token': TOKEN } });
    const body = await r.json();
    if (body.tunnel) Object.assign(body, { tunnel: { status: 'on', url: `https://${FAKE_HOST}`, provider: 'cloudflare', error: '' }, link: `https://${FAKE_HOST}/#k=${secret}`, qr });
    await route.fulfill({ response: r, json: body });
  });
  await pop.setViewportSize({ width: 360, height: 600 });
  await pop.goto(`chrome-extension://${extId}/popup.html`);
  await pop.locator('#rbody .req .code', { hasText: pending.code }).waitFor({ timeout: 8000 });
  await pop.locator('#rbody .qr img').waitFor();
  await sleep(300);
  shots.popup = await pop.locator('#remote').screenshot();
  await ctx.close();

  // ---------------------------------------------------------------- allowed: the session list and a chat
  await admin('POST', '/approve', { id: pending.id });
  await phone.locator('#sessions li').nth(2).waitFor({ timeout: 8000 });
  await sleep(400);
  shots.list = await phone.screenshot();
  await phone.locator('#sessions li', { hasText: 'Shop dark mode' }).click();
  await phone.locator('#chat li.md ul').waitFor({ timeout: 8000 });
  await phone.locator('#text').fill('Yes, deploy it to staging');
  await phone.locator('#text').blur();
  await sleep(400);
  shots.chat = await phone.screenshot();

  for (const [name, buf] of [['remote-pair', shots.pair], ['remote-list', shots.list], ['remote-chat', shots.chat], ['remote-popup', shots.popup]]) {
    fs.writeFileSync(path.join(OUT, `${name}.png`), buf);
  }

  // ---------------------------------------------------------------- remote.webp: the three steps side by side
  const img = (b) => `data:image/png;base64,${b.toString('base64')}`;
  const page = await browser.newPage({ viewport: { width: 1320, height: 400 }, deviceScaleFactor: 2 });
  await page.setContent(`<!doctype html><html><head><style>
    * { box-sizing: border-box; margin: 0; }
    body { font: 15px/1.45 -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, sans-serif; color: #f4f4f5;
      background: radial-gradient(1200px 500px at 50% -10%, #2a1a0e 0%, #0c0c0e 60%); padding: 40px 44px 44px; -webkit-font-smoothing: antialiased; }
    h1 { font-size: 38px; letter-spacing: -.025em; } h1 b { color: #fb923c; }
    h1 .new { font-size: 13px; vertical-align: 6px; margin-left: 10px; padding: 4px 9px; border-radius: 99px; background: #f97316; color: #1c0a00; letter-spacing: .04em; }
    .sub { color: #a1a1aa; margin: 8px 0 30px; font-size: 20px; }
    .row { display: flex; gap: 26px; align-items: flex-start; justify-content: center; }
    .step { display: flex; flex-direction: column; gap: 14px; align-items: center; }
    .cap { display: flex; gap: 10px; align-items: center; font-size: 20px; font-weight: 700; }
    .n { width: 26px; height: 26px; border-radius: 50%; background: #f97316; color: #111; display: grid; place-items: center; font-size: 14px; }
    .cap small { display: block; font-weight: 400; color: #a1a1aa; font-size: 16px; }
    .card { width: 360px; border-radius: 14px; overflow: hidden; border: 1px solid #2a2a30; box-shadow: 0 20px 50px rgba(0,0,0,.5); }
    .card img { width: 100%; display: block; }
    .phone { width: 300px; padding: 10px; border-radius: 42px; background: #1b1b1f; border: 1px solid #34343b; box-shadow: 0 24px 60px rgba(0,0,0,.55); }
    .phone img { width: 100%; display: block; border-radius: 32px; }
  </style></head><body>
    <h1>Your open Claude Code sessions, <b>on your phone</b><span class="new">NEW</span></h1>
    <div class="sub">The sessions already running in VS Code or a terminal. No Claude login on the phone, and a notification when Claude replies or needs your OK.</div>
    <div class="row">
      <div class="step"><div class="cap"><span class="n">1</span><span>Switch on, scan the QR<small>in the Chrome Bridge popup</small></span></div>
        <div class="card"><img src="${img(shots.popup)}"></div></div>
      <div class="step"><div class="cap"><span class="n">2</span><span>See every session<small>waiting, working or idle</small></span></div>
        <div class="phone"><img src="${img(shots.list)}"></div></div>
      <div class="step"><div class="cap"><span class="n">3</span><span>Read and reply<small>it goes in as your next message</small></span></div>
        <div class="phone"><img src="${img(shots.chat)}"></div></div>
    </div>
  </body></html>`);
  await page.screenshot({ path: path.join(OUT, 'remote.png'), fullPage: true });

  // PNG → WebP at most 1660 px wide, with Chromium's own encoder (as build-readme-images.mjs does).
  for (const f of ['remote', 'remote-pair', 'remote-list', 'remote-chat', 'remote-popup']) {
    const file = path.join(OUT, `${f}.png`);
    const png = fs.readFileSync(file).toString('base64');
    const webp = await page.evaluate(async ({ png, maxW }) => {
      const im = new Image();
      im.src = 'data:image/png;base64,' + png;
      await im.decode();
      const k = Math.min(1, maxW / im.naturalWidth);
      const c = document.createElement('canvas');
      c.width = Math.round(im.naturalWidth * k);
      c.height = Math.round(im.naturalHeight * k);
      const g = c.getContext('2d');
      g.imageSmoothingQuality = 'high';
      g.drawImage(im, 0, 0, c.width, c.height);
      return c.toDataURL('image/webp', 0.85).split(',')[1];
    }, { png, maxW: 1660 });
    fs.writeFileSync(file.replace(/\.png$/, '.webp'), Buffer.from(webp, 'base64'));
    fs.rmSync(file);
    console.log(`docs/images/${f}.webp (${Math.round(Buffer.byteLength(webp, 'base64') / 1024)} KB)`);
  }
  await browser.close();
} finally {
  for (const h of hooks) h.kill();
  daemon.kill();
  await sleep(200);
  fs.rmSync(TMP, { recursive: true, force: true });
}
