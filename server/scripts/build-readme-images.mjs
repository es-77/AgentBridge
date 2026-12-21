// Builds the PNGs in docs/images/ that the README uses. Run: npm run readme-images (from server/).
// Two are diagrams drawn in HTML; two are real captures of the extension (overlay on a demo page, and the popup)
// taken from Playwright's Chromium with a copy of the extension that never connects to a hub.
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const OUT = path.join(ROOT, 'docs/images');
fs.mkdirSync(OUT, { recursive: true });

const FONT = `-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, sans-serif`;
const BASE_CSS = `
  * { box-sizing: border-box; margin: 0; }
  body { font: 15px/1.45 ${FONT}; color: #f4f4f5; background: #0c0c0e; -webkit-font-smoothing: antialiased; }
  .k { color: #fbbf24; } .m { color: #8b8b94; } code { font: 12.5px ui-monospace, "SF Mono", Menlo, monospace; color: #fdba74; }
`;
const ICON = fs.readFileSync(path.join(ROOT, 'extension/icons/icon.svg'), 'utf8');
const icon = (size) => ICON.replace('<svg ', `<svg width="${size}" height="${size}" `);
// The agents' own logos (extension/icons/agents: Simple Icons, CC0, in brand colours; Qoder's from qoder.com).
// fill: recolour a one-colour logo, e.g. dark on a white tile.
const AGENTS = [['claude', 'Claude Code'], ['cursor', 'Cursor'], ['codex', 'Codex'], ['gemini', 'Gemini CLI'], ['qoder', 'Qoder']];
const logo = (key, size, fill) => {
  let svg = fs.readFileSync(path.join(ROOT, `extension/icons/agents/${key}.svg`), 'utf8').replace(/^<svg([^>]*?) width="\d+" height="\d+"/, '<svg$1');
  if (fill) svg = svg.replace(/fill="#[0-9A-Fa-f]{6}"/, `fill="${fill}"`);
  return svg.replace('<svg ', `<svg width="${size}" height="${size}" style="vertical-align:middle;flex:none" `);
};
const ARROW = (label = '') => `<div class="arrow"><span>${label}</span><svg width="64" height="18" viewBox="0 0 64 18"><path d="M2 9h54" stroke="#f97316" stroke-width="2.5" stroke-linecap="round"/><path d="M50 3l8 6-8 6" fill="none" stroke="#f97316" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg></div>`;

const browser = await chromium.launch({ channel: 'chromium' });

async function shoot(name, html, width) {
  const page = await browser.newPage({ viewport: { width, height: 400 }, deviceScaleFactor: 2 });
  await page.setContent(html, { waitUntil: 'load' });
  await page.screenshot({ path: path.join(OUT, name), fullPage: true });
  await page.close();
  console.log('docs/images/' + name);
}

// ------------------------------------------------------------------ 0. banner (top of the README): an orange poster
const POINTER = `<svg width="46" height="56" viewBox="0 0 26 32"><defs><linearGradient id="pg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fbbf24"/><stop offset=".6" stop-color="#f97316"/><stop offset="1" stop-color="#c2410c"/></linearGradient></defs><path d="M3 2 L3 25 L9 19.5 L13.5 29 L18 27 L13.5 17.5 L21.5 17.5 Z" fill="url(#pg)" stroke="#fff" stroke-width="2" stroke-linejoin="round"/></svg>`;
await shoot('banner.png', `<html><head><style>
  * { box-sizing: border-box; margin: 0; }
  html, body { width: 1280px; height: 420px; overflow: hidden; background: #ea580c; }
  .poster { position: relative; width: 1280px; height: 420px; overflow: hidden; font-family: ${FONT}; -webkit-font-smoothing: antialiased;
    background: linear-gradient(120deg, #fbbf24 0%, #f97316 45%, #ea580c 100%); color: #1c0a00; }
  .noise { position: absolute; inset: 0; background-image: radial-gradient(#ffffff26 1px, transparent 1.3px); background-size: 6px 6px; opacity: .5; }
  .ring { position: absolute; right: -90px; top: -70px; width: 560px; height: 560px; border-radius: 50%; border: 70px solid #ffffff1f; }
  .wm { position: absolute; left: 70px; top: 92px; }
  .wm .row { display: flex; align-items: center; gap: 20px; }
  .wm .ic { width: 84px; height: 84px; border-radius: 22px; background: #1c0a00; display: grid; place-items: center; box-shadow: 0 12px 30px #7c2d1255; }
  .wm h1 { font: 900 92px/0.95 ${FONT}; letter-spacing: -.05em; }
  .wm p { margin-top: 22px; font: 600 22px ${FONT}; letter-spacing: -.01em; color: #431407; max-width: 560px; }
  .f { position: absolute; box-shadow: 0 18px 40px #7c2d1240; }
  .chip { right: 150px; top: 56px; background: #fff; font-weight: 700; font-size: 15px; padding: 9px 14px; border-radius: 12px; transform: rotate(-4deg); display: flex; gap: 8px; align-items: center; }
  .chip i { width: 12px; height: 12px; border-radius: 4px; background: #f97316; }
  .by { position: absolute; right: 34px; bottom: 24px; font: 700 17px ${FONT}; color: #431407; }
  .works { display: flex; gap: 10px; margin-top: 22px; }
  .works span { display: flex; align-items: center; gap: 8px; background: #ffffffe6; border-radius: 12px; padding: 7px 12px 7px 9px;
    font: 700 14.5px ${FONT}; color: #1c0a00; box-shadow: 0 6px 16px #7c2d1230; }
  .lbl { right: 90px; top: 160px; background: #18181b; color: #fff; font-weight: 600; font-size: 16px; padding: 11px 18px; border-radius: 999px; transform: rotate(3deg); }
  .lbl b { color: #fbbf24; margin-right: 8px; display: inline-flex; align-items: center; gap: 6px; }
  .ptr { right: 250px; top: 186px; box-shadow: none; filter: drop-shadow(0 8px 10px #7c2d1255); transform: rotate(-8deg); }
  .ask { right: 160px; top: 278px; background: #18181b; color: #e4e4e7; font-size: 15px; padding: 14px 14px 14px 18px; border-radius: 18px; display: flex; align-items: center; gap: 16px;
    transform: rotate(-2deg); box-shadow: 0 0 0 3px #fff, 0 20px 40px #7c2d1255; }
  .ask b { display: flex; align-items: center; gap: 6px; color: #fbbf24; font-size: 14px; margin-bottom: 2px; }
  .ask .d { background: linear-gradient(135deg, #fbbf24, #f97316); color: #1c0a00; font-weight: 800; padding: 9px 14px; border-radius: 11px; }
</style></head><body><div class="poster"><div class="noise"></div><div class="ring"></div><div class="by">by Emmanuel Saleem</div>
  <div class="wm"><div class="row"><div class="ic">${icon(78)}</div><h1>AgentBridge</h1></div>
    <p>Your coding agent drives your real Chrome, in the background, and taps you when it needs a hand.</p>
    <div class="works">${AGENTS.map(([k, n]) => `<span>${logo(k, 20, k === 'cursor' || k === 'codex' ? '#18181b' : null)}${n}</span>`).join('')}</div></div>
  <div class="f chip">${logo('claude', 17)}Claude · Coffee order</div>
  <div class="f lbl"><b>${logo('codex', 17)}Codex</b>Clicks "Add to cart"</div>
  <div class="f ptr">${POINTER}</div>
  <div class="f ask"><div><b>${logo('gemini', 16)}Gemini needs you</b>Sign in to pay, then press Done.</div><span class="d">Done</span></div>
</div></body></html>`, 1280);

// ------------------------------------------------------------------ 1. architecture
await shoot('architecture.png', `<html><head><style>${BASE_CSS}
  .wrap { padding: 44px 48px 40px; background: radial-gradient(80% 120% at 100% 0%, #f9731622, transparent 60%), #0c0c0e; }
  h1 { font-size: 24px; font-weight: 700; letter-spacing: -.02em; display: flex; align-items: center; gap: 12px; }
  .sub { margin: 6px 0 30px; color: #8b8b94; }
  .row { display: flex; align-items: center; gap: 6px; }
  .col { display: flex; flex-direction: column; gap: 14px; }
  .card { background: #16161a; border: 1px solid #ffffff14; border-radius: 16px; padding: 16px 18px; width: 250px; }
  .card h3 { font-size: 15px; font-weight: 650; margin-bottom: 6px; display: flex; align-items: center; gap: 8px; }
  .card p { font-size: 13px; color: #a1a1aa; }
  .card ul { padding-left: 16px; font-size: 13px; color: #a1a1aa; } .card li { margin: 3px 0; }
  .hot { border-color: #f9731688; box-shadow: 0 0 0 4px #f9731614; }
  .arrow { display: flex; flex-direction: column; align-items: center; color: #8b8b94; font-size: 11.5px; width: 124px; text-align: center; flex: none; }
  .arrow span { min-height: 30px; display: flex; align-items: flex-end; }
  .tag { display: inline-block; font-size: 11px; font-weight: 600; padding: 2px 8px; border-radius: 999px; background: #f973161f; color: #fdba74; }
  .chrome { width: 330px; background: #1f1f24; border: 1px solid #ffffff14; border-radius: 14px; overflow: hidden; }
  .strip { display: flex; flex-wrap: wrap; gap: 6px; padding: 12px; background: #2a2a31; }
  .chip { font-size: 12px; font-weight: 650; padding: 3px 9px; border-radius: 7px; background: #f97316; color: #1c0a00; }
  .tab { font-size: 12px; padding: 3px 9px; border-radius: 7px; background: #3a3a42; color: #d4d4d8; border-bottom: 2px solid #f97316; }
  .tab.own { border-bottom-color: transparent; color: #a1a1aa; }
  .chrome .body { padding: 14px 16px 16px; font-size: 13px; color: #a1a1aa; }
  .chrome .body b { color: #f4f4f5; font-weight: 600; }
</style></head><body><div class="wrap">
  <h1>${icon(34)} How AgentBridge is wired</h1>
  <div class="sub">Everything runs on your own machine. No cloud relay, no login, any MCP coding agent.</div>
  <div class="row">
    <div class="col">
      <div class="card"><h3 style="display:flex;gap:8px;align-items:center">${['claude', 'cursor', 'codex'].map((k) => logo(k, 18)).join('')}<span style="margin-left:2px">Claude Code, Cursor, Codex</span></h3><p>Any MCP agent, in a terminal or an editor. Calls tools like <code>navigate</code>, <code>computer</code>, <code>read_page</code>.</p></div>
      <div class="card"><h3 style="display:flex;gap:8px;align-items:center">${['gemini', 'qoder'].map((k) => logo(k, 18)).join('')}<span style="margin-left:2px">Gemini CLI, Qoder, …</span></h3><p>Another agent, project or window. Gets its <b style="color:#f4f4f5">own</b> tabs; it can't touch the others'.</p></div>
    </div>
    ${ARROW('stdio MCP')}
    <div class="col"><div class="card hot"><h3>agentbridge server <span class="tag">Node</span></h3>
      <ul><li>The first session's server becomes the <b style="color:#f4f4f5">hub</b>; the others relay through it</li><li>Attaches a screenshot after every action</li><li>Uploads, GIF recording, batching</li></ul></div></div>
    ${ARROW('ws://127.0.0.1:8765<br>local only')}
    <div class="col"><div class="card hot"><h3>${icon(20)} Chrome extension <span class="tag">MV3</span></h3>
      <ul><li>Trusted by its fixed extension ID, so there is no login</li><li>Clicks, keys and screenshots through Chrome's debugger (CDP)</li><li>Reads pages, finds elements, fills forms</li></ul></div></div>
    ${ARROW('acts in')}
    <div class="chrome">
      <div class="strip"><span class="tab own">Your Gmail</span><span class="chip">Claude · Flight search</span><span class="tab">Find a flight</span><span class="chip">Cursor · wikipedia.org</span><span class="tab">Lahore</span><span class="tab own">Your docs</span></div>
      <div class="body"><b>Your real Chrome</b>, with your logins. Each session works only inside its own orange tab group, named after its agent and task. Your own tabs are never touched.</div>
    </div>
  </div>
</div></body></html>`, 1560);

// ------------------------------------------------------------------ 2. the autonomous loop
const step = (n, title, text) => `<div class="step"><div class="n">${n}</div><h3>${title}</h3><p>${text}</p></div>`;
await shoot('loop.png', `<html><head><style>${BASE_CSS}
  .wrap { padding: 44px 48px 36px; }
  h1 { font-size: 24px; font-weight: 700; letter-spacing: -.02em; }
  .sub { margin: 6px 0 28px; color: #8b8b94; }
  .row { display: flex; align-items: stretch; gap: 0; }
  .step { flex: 1; background: #16161a; border: 1px solid #ffffff14; border-radius: 16px; padding: 18px; }
  .step .n { width: 30px; height: 30px; border-radius: 50%; display: grid; place-items: center; font-weight: 700; color: #1c0a00;
    background: linear-gradient(135deg, #fbbf24, #f97316); margin-bottom: 12px; }
  .step h3 { font-size: 15.5px; font-weight: 650; margin-bottom: 6px; }
  .step p { font-size: 13px; color: #a1a1aa; }
  .arrow { align-self: center; width: 64px; display: flex; justify-content: center; }
  .arrow span { display: none; }
  .back { margin: 14px 0 0; height: 46px; border: 2.5px solid #f97316; border-top: 0; border-radius: 0 0 22px 22px; position: relative;
    margin-left: 12%; margin-right: 12%; }
  .back::before { content: ""; position: absolute; left: -9px; top: -10px; border: 8px solid transparent; border-bottom: 11px solid #f97316; }
  .back em { position: absolute; left: 50%; bottom: -12px; transform: translateX(-50%); background: #0c0c0e; padding: 0 14px;
    font-style: normal; font-size: 13.5px; color: #fdba74; white-space: nowrap; }
  .note { margin-top: 30px; text-align: center; color: #8b8b94; font-size: 13px; }
</style></head><body><div class="wrap">
  <h1>The agent sees every step, so it runs on its own</h1>
  <div class="sub">One tool call, start to finish. A click on a typical page takes about 0.3 s.</div>
  <div class="row">
    ${step(1, 'The agent picks the next step', 'e.g. <code>left_click ref_4</code> with a short summary such as "Clicks Search flights". It prefers element refs over guessed coordinates.')}
    ${ARROW()}
    ${step(2, 'The extension acts in your tab', 'The orange pointer glides to the target and the click, key press or scroll is sent through Chrome\'s debugger, like a real user.')}
    ${ARROW()}
    ${step(3, 'It waits for the page to settle', 'Until the requests the action started have finished, or a new page has loaded. Capped at 1.5 s (5 s for a page load).')}
    ${ARROW()}
    ${step(4, 'A screenshot comes back', 'A half-size picture of the result, about 400 tokens. Errors send one too, so the agent can see what went wrong.')}
  </div>
  <div class="back"><em>repeat until the task is done</em></div>
  <div class="note">It stops and asks you before logins, payments, sending messages, or deleting anything.</div>
</div></body></html>`, 1560);

// ------------------------------------------------------------------ 3 + 4. real captures of the extension
// A copy of the extension that never connects (so it can't join a real hub) and keeps the demo status we set.
const EXT = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-img-ext-'));
fs.cpSync(path.join(ROOT, 'extension'), EXT, { recursive: true });
const bgFile = path.join(EXT, 'background.js');
fs.writeFileSync(bgFile, fs.readFileSync(bgFile, 'utf8').replace('async function connect() {', 'async function connect() { return;'));

const DEMO = `<!doctype html><html><head><meta charset="utf-8"><title>Find a flight</title><style>
  * { box-sizing: border-box; margin: 0; }
  body { font: 15px/1.4 ${FONT}; color: #0f172a; background: linear-gradient(160deg, #e0f2fe, #f8fafc 55%); min-height: 100vh; }
  nav { display: flex; align-items: center; justify-content: space-between; padding: 18px 48px; }
  .logo { font-weight: 800; font-size: 20px; letter-spacing: -.02em; color: #0369a1; }
  nav a { color: #334155; text-decoration: none; margin-left: 26px; font-size: 14px; }
  .hero { padding: 40px 48px 0; }
  h1 { font-size: 40px; letter-spacing: -.03em; font-weight: 750; }
  .lead { color: #475569; margin: 8px 0 28px; font-size: 17px; }
  .box { background: #fff; border-radius: 18px; box-shadow: 0 10px 40px #0f172a14; padding: 22px; display: grid;
    grid-template-columns: 1.2fr 1.2fr 1fr 1fr .9fr auto; gap: 12px; align-items: end; max-width: 1100px; }
  label { display: block; font-size: 12px; font-weight: 600; color: #64748b; margin-bottom: 6px; }
  .f { border: 1.5px solid #cbd5e1; border-radius: 12px; padding: 11px 13px; font-size: 15px; background: #fff; }
  .f.done { border-color: #0ea5e9; }
  button { border: 0; border-radius: 12px; padding: 13px 24px; font: 650 15px ${FONT}; color: #fff; background: #0284c7; }
  .deals { display: grid; grid-template-columns: repeat(3, 1fr); gap: 16px; margin-top: 32px; max-width: 1100px; }
  .deal { background: #fff; border-radius: 16px; padding: 18px; box-shadow: 0 4px 18px #0f172a0d; }
  .deal b { display: block; font-size: 16px; } .deal span { color: #64748b; font-size: 13.5px; } .deal i { float: right; font-style: normal; font-weight: 700; color: #0369a1; }
</style></head><body>
  <nav><div class="logo">skyway</div><div><a>Flights</a><a>Hotels</a><a>My trips</a></div></nav>
  <div class="hero"><h1>Find a flight</h1><div class="lead">Compare fares from 400 airlines.</div>
  <div class="box">
    <div><label>From</label><div class="f done">Lahore (LHE)</div></div>
    <div><label>To</label><div class="f done">Dubai (DXB)</div></div>
    <div><label>Depart</label><div class="f done">Fri 18 Dec</div></div>
    <div><label>Return</label><div class="f done">Sun 27 Dec</div></div>
    <div><label>Travellers</label><div class="f">1 adult</div></div>
    <button id="search">Search flights</button>
  </div>
  <div class="deals"><div class="deal"><i>$189</i><b>Lahore → Dubai</b><span>Non-stop · 3 h 10 m</span></div>
  <div class="deal"><i>$412</i><b>Lahore → Istanbul</b><span>1 stop · 9 h 5 m</span></div>
  <div class="deal"><i>$540</i><b>Lahore → London</b><span>1 stop · 11 h 40 m</span></div></div></div>
</body></html>`;
const web = http.createServer((_q, r) => { r.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); r.end(DEMO); });
await new Promise((r) => web.listen(0, '127.0.0.1', r));
const SITE = `http://127.0.0.1:${web.address().port}/`;

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-img-profile-'));
const ctx = await chromium.launchPersistentContext(profile, {
  channel: 'chromium', headless: true, viewport: { width: 1280, height: 600 }, deviceScaleFactor: 2,
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
});
let [sw] = ctx.serviceWorkers();
if (!sw) sw = await ctx.waitForEvent('serviceworker');
for (let i = 0; i < 50 && !(await sw.evaluate(() => !!globalThis.chrome?.storage?.local)); i++) await new Promise((r) => setTimeout(r, 100));
const EXT_ID = new URL(sw.url()).host;

// 3. the overlay on a demo page, framed as a Chrome window with the session's named tab group
const demo = await ctx.newPage();
await demo.goto(SITE);
const btn = await demo.locator('#search').boundingBox();
const x = Math.round(btn.x + btn.width * 0.86);
const y = Math.round(btn.y + btn.height * 0.72);
await sw.evaluate(async ({ site, x, y }) => {
  const tab = (await chrome.tabs.query({})).find((t) => (t.url || '').startsWith(site));
  await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
  await chrome.scripting.executeScript({
    target: { tabId: tab.id }, func: (a) => window.__agentBridge.call('overlay', a), args: [{ x, y, click: true, agent: 'Codex', label: 'Clicks "Search flights"' }],
  });
}, { site: SITE, x, y });
await demo.waitForTimeout(140); // mid-ripple
const shot = (await demo.screenshot()).toString('base64');

// A Chrome window drawn around a real capture of the page, with the session's tab group in the tab strip.
const frame = (img, { chip, chipColor = '#f97316', tabTitle, caption }) => `<html><head><style>${BASE_CSS}
  body { background: #0c0c0e; padding: 36px; }
  .win { border-radius: 14px; overflow: hidden; box-shadow: 0 30px 80px #000a; border: 1px solid #ffffff1a; background: #dee1e6; }
  .bar { display: flex; align-items: center; gap: 8px; padding: 10px 14px 0; }
  .dots { display: flex; gap: 8px; margin-right: 10px; } .dots i { width: 12px; height: 12px; border-radius: 50%; display: block; }
  .tab { font: 12.5px ${FONT}; color: #3c4043; padding: 8px 14px; border-radius: 10px 10px 0 0; }
  .tab.on { background: #fff; color: #202124; border-bottom: 3px solid ${chipColor}; }
  .chip { font: 650 12px ${FONT}; color: #fff; background: ${chipColor}; padding: 3px 9px; border-radius: 7px; margin-left: 6px; }
  .url { background: #fff; padding: 8px 14px; display: flex; gap: 10px; align-items: center; border-bottom: 1px solid #dadce0; }
  .url div { flex: 1; background: #f1f3f4; border-radius: 999px; padding: 6px 14px; font: 13px ${FONT}; color: #3c4043; }
  .url svg { flex: none; }
  .info { background: #fff8e1; color: #5f4b00; font: 12.5px ${FONT}; padding: 7px 16px; border-bottom: 1px solid #f0e2b4; }
  img { display: block; width: 1280px; }
  .cap { display: flex; gap: 26px; margin-top: 18px; color: #a1a1aa; font-size: 14px; }
  .cap b { color: #fdba74; font-weight: 600; }
</style></head><body>
  <div class="win">
    <div class="bar"><div class="dots"><i style="background:#ff5f57"></i><i style="background:#febc2e"></i><i style="background:#28c840"></i></div>
      <span class="tab">Inbox (3)</span><span class="tab">Q4 plan – Docs</span><span class="chip">${chip}</span><span class="tab on">${tabTitle}</span></div>
    <div class="url">${icon(18)}<div>skyway.example/flights</div></div>
    <div class="info">"AgentBridge" started debugging this browser</div>
    <img src="data:image/png;base64,${img}">
  </div>
  <div class="cap">${caption.map((c, i) => `<span><b>${i + 1}</b> ${c}</span>`).join('')}</div>
</body></html>`;

await shoot('in-action.png', frame(shot, {
  chip: 'Codex · Flight search', tabTitle: 'Find a flight',
  caption: ['The orange chip names the agent and its task', 'The glow means the agent is working in this tab', 'The pointer and label show each action'],
}), 1352);

// 3b. "Claude needs you": the banner with Done, and the red chip that blinks in the tab strip
await demo.reload();
await sw.evaluate(async ({ site }) => {
  const tab = (await chrome.tabs.query({})).find((t) => (t.url || '').startsWith(site));
  await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
  await chrome.scripting.executeScript({
    target: { tabId: tab.id }, func: (a) => window.__agentBridge.call('attention', a),
    args: [{ on: true, agent: 'Claude', message: 'Log in to Skyway so I can see your saved trips, then press Done.' }],
  });
}, { site: SITE });
await demo.waitForTimeout(200);
const askShot = (await demo.screenshot()).toString('base64');
await shoot('needs-you.png', frame(askShot, {
  chip: '🟠 Claude needs you', chipColor: '#dc2626', tabTitle: '🟠 Claude needs you',
  caption: ['The chip blinks red and yellow, whichever tab you are in', 'The tab title flashes too', 'Do the step, press Done, and the agent carries on'],
}), 1352);

// 4. the popup with demo activity
const now = Date.now();
await sw.evaluate(async (now) => {
  await chrome.storage.local.set({ browserName: 'Jade Otter', paused: false, popupView: 'main' });
  await chrome.storage.session.set({
    status: { state: 'connected', detail: '', at: now },
    sessions: ['a', 'b', 'c'],
    using: ['a', 'b', 'c'],
    liveSessions: [
      { sessionId: 'b', gid: 2, agent: 'Codex', name: 'wikipedia.org', state: 'idle', hooked: true, last: now - 50000 },
      { sessionId: 'a', gid: 1, agent: 'Cursor', name: 'Flight search', state: 'working', hooked: true, last: now - 4000 },
      { sessionId: 'c', gid: 3, agent: 'Claude', name: 'Invoices', state: 'stopped', last: now - 600000 },
    ],
    activity: [
      { at: now - 4000, tool: 'computer', action: 'left_click', summary: 'Clicks "Search flights"', host: 'skyway.example', session: 'Flight search' },
      { at: now - 9000, tool: 'form_input', summary: 'Sets the return date', host: 'skyway.example', session: 'Flight search' },
      { at: now - 14000, tool: 'form_input', summary: 'Fills the destination: Dubai', host: 'skyway.example', session: 'Flight search' },
      { at: now - 21000, tool: 'navigate', summary: '', host: 'skyway.example', session: 'Flight search' },
      { at: now - 50000, tool: 'get_page_text', summary: '', host: 'en.wikipedia.org', session: 'wikipedia.org' },
      { at: now - 80000, tool: 'computer', action: 'scroll', summary: 'Scrolls down the article', host: 'en.wikipedia.org', session: 'wikipedia.org' },
      { at: now - 130000, tool: 'computer', action: 'key', summary: 'Submits the search', host: 'en.wikipedia.org', session: 'wikipedia.org' },
    ],
  });
}, now);
const pop = await ctx.newPage();
// Never show this computer's own remote access (its phones, its link): the card shows "Off", as on a fresh install.
await pop.route('http://127.0.0.1:8767/**', (route) => route.abort());
await pop.setViewportSize({ width: 360, height: 300 }); // fullPage grows it to the popup's real height
await pop.goto(`chrome-extension://${EXT_ID}/popup.html`);
await pop.waitForTimeout(300);
await pop.screenshot({ path: path.join(OUT, 'popup.png'), fullPage: true });
console.log('docs/images/popup.png');

// 4b. the settings inside the popup, just after a change was saved
await pop.setViewportSize({ width: 360, height: 600 }); // Chrome's popup limit
await pop.click('#gear');
await pop.fill('[data-key=uploadMaxMB] input', '25');
for (let i = 0; i < 30 && (await pop.textContent('#autosave')) !== 'Saved'; i++) await pop.waitForTimeout(100);
await pop.waitForTimeout(300); // let the colour change finish
await pop.screenshot({ path: path.join(OUT, 'popup-settings.png') });
console.log('docs/images/popup-settings.png');
await sw.evaluate(() => chrome.storage.local.set({ uploadMaxMB: 10, popupView: 'main' }));


// The README shows images at most ~830 px wide, so 2x-scale PNGs are far bigger than needed and load slowly on
// GitHub. Re-encode each as WebP at most 1660 px wide (still sharp on Retina), using Chromium's own encoder.
const conv = await ctx.newPage();
for (const f of fs.readdirSync(OUT).filter((f) => f.endsWith('.png'))) {
  const file = path.join(OUT, f);
  const png = fs.readFileSync(file).toString('base64');
  const webp = await conv.evaluate(async ({ png, maxW }) => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + png;
    await img.decode();
    const k = Math.min(1, maxW / img.naturalWidth);
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * k);
    c.height = Math.round(img.naturalHeight * k);
    const g = c.getContext('2d');
    g.imageSmoothingQuality = 'high';
    g.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/webp', 0.82).split(',')[1];
  }, { png, maxW: 1660 });
  fs.writeFileSync(file.replace(/\.png$/, '.webp'), Buffer.from(webp, 'base64'));
  fs.rmSync(file);
  console.log(`${f} -> ${f.replace(/\.png$/, '.webp')} (${Math.round(Buffer.byteLength(webp, 'base64') / 1024)} KB)`);
}

await ctx.close();
await browser.close();
web.close();
fs.rmSync(EXT, { recursive: true, force: true });
fs.rmSync(profile, { recursive: true, force: true });
