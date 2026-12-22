// The Chrome Web Store graphics (docs/images/store/): the icon, five screenshots, the small and the marquee promo tile.
// The popups in them are real captures of the extension, with demo data. Run: npm run store-images (from server/).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import QRCode from 'qrcode';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = path.join(ROOT, 'docs/images/store');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'store-images-'));
fs.mkdirSync(OUT, { recursive: true });

// ---------------------------------------------------------------- the popup, captured from a copy on its own port
const EXT = path.join(TMP, 'ext');
fs.cpSync(path.join(ROOT, 'extension'), EXT, { recursive: true });
const settings = path.join(EXT, 'settings.js');
fs.writeFileSync(settings, fs.readFileSync(settings, 'utf8').replace('default: 8765', 'default: 20165')); // never the real server
const ctx = await chromium.launchPersistentContext(path.join(TMP, 'profile'), { channel: 'chromium', headless: true, viewport: { width: 375, height: 600 }, deviceScaleFactor: 3,
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`] });
const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker');
for (let i = 0; i < 50 && !(await sw.evaluate(() => !!globalThis.chrome?.storage?.local)); i++) await new Promise((r) => setTimeout(r, 100));

const link = 'https://bridge.example.com';
const app = (id, name, host, min) => ({ id, name, host, lastSeen: Date.now() - min * 60000 });
const status = (o = {}, web = {}) => ({ version: 99, dir: '/home/you/AgentBridge', autostart: true, enabled: true, sessions: [{ status: 'working' }, { status: 'idle' }],
  devices: [], pending: [], link, qr, tunnel: { status: 'on', provider: 'cloudflare' }, ...o,
  web: { enabled: true, url: `${link}/mcp`, address: link, ready: true, full: false, folders: [], autoEdit: [], asks: [], changes: [], pending: [], connections: [], ...web } });
const qr = await QRCode.toString(link, { type: 'svg', margin: 0 });
let now = status();
await ctx.route('**/status', (r) => r.fulfill({ json: now }));

async function popup(name, { view = 'main', theme = 'light', service = status(), scrollTo = '', height = 600 } = {}) {
  now = service;
  const page = await ctx.newPage();
  await page.setViewportSize({ width: 375, height });
  await page.emulateMedia({ colorScheme: theme });
  const seed = () => sw.evaluate(async (view) => {
    const t = Date.now();
    await chrome.storage.local.set({ browserName: 'Jade Otter', popupView: view, blockedSites: ['mybank.com', 'payroll.example.com'] });
    await chrome.storage.session.set({ status: { state: 'connected' }, sessions: ['1', '2'], using: ['1', '2'],
      liveSessions: [{ sessionId: '1', agent: 'Claude Code', name: 'Flights', state: 'working', last: t - 4000 }, { sessionId: '2', agent: 'Cursor', name: 'Fix login', state: 'idle', last: t - 90000 }],
      activity: [{ tool: 'navigate', at: t - 4000, host: 'skyway.example', session: 'Flights' }] });
  }, view);
  await seed();
  await page.goto(`chrome-extension://${new URL(sw.url()).host}/popup.html`);
  await page.waitForTimeout(700);
  await seed(); // the worker may have reported "disconnected" meanwhile
  await page.evaluate(() => document.fonts.ready);
  if (scrollTo) await page.evaluate((s) => { document.querySelector(s).scrollIntoView({ block: 'start' }); scrollBy(0, -10); }, scrollTo);
  await page.waitForTimeout(300);
  await page.evaluate(() => { const m = document.getElementById('meta'); m.textContent = m.textContent.replace('20165', '8765'); }); // the port people see
  const state = await page.textContent('#pillText');
  if (state !== 'Connected') throw new Error(`${name}: the popup says ${state}`);
  const png = await page.screenshot({ animations: 'disabled' });
  await page.close();
  return `data:image/png;base64,${png.toString('base64')}`;
}
const shots = {
  home: await popup('home'),
  web: await popup('web', { view: 'web', service: status({}, { connections: [app('a', 'Claude.ai', 'claude.ai', 2), app('b', 'ChatGPT', 'chatgpt.com', 9)] }) }),
  allow: await popup('allow', { view: 'web', theme: 'dark', service: status({}, { pending: [{ id: 'p', code: '4821', name: 'ChatGPT', host: 'chatgpt.com' }] }) }),
  remote: await popup('remote', { scrollTo: '#remote' }),
  settings: await popup('settings', { view: 'settings', theme: 'dark' }),
};
await ctx.close();

// ---------------------------------------------------------------- the pictures around them
const file = (f, type) => `data:${type};base64,${fs.readFileSync(path.join(ROOT, f)).toString('base64')}`;
const ICON = fs.readFileSync(path.join(ROOT, 'extension/icons/icon.svg'), 'utf8');
const icon = (size) => ICON.replace('<svg ', `<svg width="${size}" height="${size}" `);
const mark = (size) => icon(size).replace(/<rect[^>]*\/>/, '').replace('viewBox="0 0 128 128"', 'viewBox="14 22 100 86"'); // the A alone, for indigo grounds
const CSS = `
  @font-face { font-family: Onest; font-weight: 100 900; src: url(${file('extension/fonts/onest-latin.woff2', 'font/woff2')}); }
  * { box-sizing: border-box; margin: 0; } svg, img { display: block; }
  body { font-family: Onest; overflow: hidden; position: relative; -webkit-font-smoothing: antialiased; }
  h1 { font-weight: 700; letter-spacing: -.03em; line-height: 1.06; text-wrap: balance; }
  .light { background: #e9ebf5; color: #171a2e; --sub: #565a73; } .dark { background: #090b14; color: #f0f1fa; --sub: #aeb3cf; }
  .indigo { background: #5b4cf0; color: #fff; --sub: #ffffffe0; }
  .shot { width: 1280px; height: 800px; display: grid; grid-template-columns: 1fr 450px; gap: 70px; align-items: center; padding: 0 90px; }
  .shot.flip { grid-template-columns: 450px 1fr; } .shot.flip .pop { order: -1; }
  .shot h1 { font-size: 62px; } .shot p { font-size: 25px; line-height: 1.42; margin-top: 24px; color: var(--sub); text-wrap: pretty; }
  .pop { width: 450px; border-radius: 18px; box-shadow: 0 30px 70px #0a0c2040, 0 0 0 1px #0a0c2018; } .dark .pop { box-shadow: 0 0 0 1px #2d3352; }
`;
const browser = await chromium.launch({ channel: 'chromium' });
async function draw(name, width, height, cls, html, css = '', transparent = false) {
  const page = await browser.newPage({ viewport: { width, height } });
  await page.setContent(`<!doctype html><style>${CSS}${css}</style><body class="${cls}" style="width:${width}px;height:${height}px">${html}</body>`);
  await page.evaluate(() => Promise.all([document.fonts.ready, ...[...document.images].map((i) => i.decode())]));
  await page.screenshot({ path: path.join(OUT, `${name}.png`), omitBackground: transparent });
  await page.close();
  console.log(`docs/images/store/${name}.png`);
}
const shot = (name, ground, flip, pop, title, text) => draw(name, 1280, 800, ground, `<div class="shot ${flip ? 'flip' : ''}"><div><h1>${title}</h1><p>${text}</p></div><img class="pop" src="${shots[pop]}"></div>`);

// The store asks for a 96 px picture inside the 128 px icon, with clear space around it.
await draw('icon-128', 128, 128, '', `<div style="padding:16px">${icon(96).replace('viewBox="0 0 128 128"', 'viewBox="4 4 120 120"')}</div>`, '', true);
await shot('screenshot-1-home', 'indigo', false, 'home', 'Your coding agent, in your real Chrome', 'Claude Code, Cursor, Codex and more open their own tabs and use the logins you already have.');
await shot('screenshot-2-web-chats', 'light', true, 'web', 'Bring in your web chats too', 'Pick Claude, ChatGPT, Gemini or Grok. AgentBridge copies your address and opens the page to paste it.');
await shot('screenshot-3-allow', 'dark', false, 'allow', 'Nothing connects until you allow it', 'Each web chat shows a 4-digit code. Allow it only when the same code is on both sides.');
await shot('screenshot-4-phone', 'light', true, 'remote', 'Follow along from your phone', 'Scan the code, approve the phone, then read your sessions and answer them from anywhere.');
await shot('screenshot-5-settings', 'dark', false, 'settings', 'You set the limits', 'Block sites, cap upload sizes and choose when the agent gets a screenshot. Pause everything with one switch.');

await draw('promo-small-440x280', 440, 280, 'indigo', `<div class="s">${mark(104)}<h1>AgentBridge</h1><p>Your agent, in your real Chrome</p></div>`,
  '.s { height: 280px; display: grid; justify-items: center; align-content: center; } .s h1 { font-size: 46px; margin-top: 18px; } .s p { font-size: 19px; font-weight: 500; margin-top: 8px; }');
await draw('promo-marquee-1400x560', 1400, 560, 'indigo', `<div class="m"><div class="b">${mark(58)}<span>AgentBridge</span></div><h1>Your coding agent, in your real Chrome</h1></div><img class="pop p1" src="${shots.home}"><img class="pop p2" src="${shots.allow}">`,
  `.m { position: absolute; left: 80px; top: 0; height: 560px; width: 600px; display: flex; flex-direction: column; justify-content: center; } .m h1 { font-size: 62px; margin-top: 30px; }
   .b { display: flex; align-items: center; gap: 16px; font-size: 32px; font-weight: 700; letter-spacing: -.02em; }
   .pop { position: absolute; width: 330px; } .p1 { left: 686px; top: 56px; } .p2 { left: 1036px; top: 112px; }`);
await browser.close();
fs.rmSync(TMP, { recursive: true, force: true });
