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
const ARROW = (label = '') => `<div class="arrow"><span>${label}</span><svg width="64" height="18" viewBox="0 0 64 18"><path d="M2 9h54" stroke="#f97316" stroke-width="2.5" stroke-linecap="round"/><path d="M50 3l8 6-8 6" fill="none" stroke="#f97316" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg></div>`;

const browser = await chromium.launch({ channel: 'chromium' });

async function shoot(name, html, width) {
  const page = await browser.newPage({ viewport: { width, height: 400 }, deviceScaleFactor: 2 });
  await page.setContent(html, { waitUntil: 'load' });
  await page.screenshot({ path: path.join(OUT, name), fullPage: true });
  await page.close();
  console.log('docs/images/' + name);
}

// ------------------------------------------------------------------ 0. banner (top of the README)
const POINTER = `<svg width="30" height="36" viewBox="0 0 26 32"><defs><linearGradient id="pg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fbbf24"/><stop offset=".6" stop-color="#f97316"/><stop offset="1" stop-color="#c2410c"/></linearGradient></defs><path d="M3 2 L3 25 L9 19.5 L13.5 29 L18 27 L13.5 17.5 L21.5 17.5 Z" fill="url(#pg)" stroke="#fff" stroke-width="2" stroke-linejoin="round"/></svg>`;
await shoot('banner.png', `<html><head><style>${BASE_CSS}
  body { width: 1280px; height: 420px; overflow: hidden; }
  .b { position: relative; width: 1280px; height: 420px; overflow: hidden;
    background: radial-gradient(60% 90% at 82% 40%, #f9731638, transparent 70%), radial-gradient(40% 60% at 0% 100%, #fbbf2414, transparent 70%), #0b0b0d; }
  .dots { position: absolute; inset: 0; background-image: radial-gradient(#ffffff12 1px, transparent 1.2px); background-size: 22px 22px;
    -webkit-mask-image: linear-gradient(90deg, #000 0%, transparent 55%); }
  .left { position: absolute; left: 64px; top: 0; bottom: 0; width: 540px; display: flex; flex-direction: column; justify-content: center; }
  .brand { display: flex; align-items: center; gap: 18px; }
  .brand h1 { font-size: 58px; font-weight: 800; letter-spacing: -.035em; line-height: 1; }
  .brand h1 span { background: linear-gradient(135deg, #fde68a, #fbbf24 30%, #f97316 75%); -webkit-background-clip: text; color: transparent; }
  .tag { margin-top: 20px; font-size: 20px; line-height: 1.4; color: #d4d4d8; font-weight: 450; letter-spacing: -.01em; }
  .tag b { color: #fff; font-weight: 650; }
  .pills { display: flex; gap: 8px; margin-top: 26px; flex-wrap: wrap; }
  .pill { font-size: 13.5px; font-weight: 600; color: #fdba74; padding: 6px 12px; border-radius: 999px; background: #f9731614; border: 1px solid #f9731640; }

  .win { position: absolute; right: 52px; top: 44px; width: 600px; height: 332px; border-radius: 16px; overflow: hidden;
    background: #f6f7fb; box-shadow: 0 30px 80px #000c, 0 0 0 1px #ffffff1a; transform: perspective(1800px) rotateY(-8deg) rotateX(2deg); transform-origin: right center; }
  .bar { height: 42px; background: #dfe1e7; display: flex; align-items: center; gap: 8px; padding: 0 14px; font-size: 12.5px; color: #3f3f46; }
  .lights { display: flex; gap: 6px; margin-right: 8px; } .lights i { width: 11px; height: 11px; border-radius: 50%; background: #ff5f57; } .lights i:nth-child(2) { background: #febc2e; } .lights i:nth-child(3) { background: #28c840; }
  .t { padding: 5px 11px; border-radius: 8px; }
  .t.own { background: #ffffffd0; font-weight: 550; box-shadow: 0 1px 2px #0002; }
  .chip { padding: 4px 10px; border-radius: 7px; background: #f97316; color: #fff; font-weight: 700; }
  .t.c { border-bottom: 2px solid #f97316; border-radius: 8px 8px 0 0; }
  .url { height: 34px; display: flex; align-items: center; padding: 0 14px; background: #fff; border-bottom: 1px solid #e4e4e7; font-size: 12.5px; color: #52525b; }
  .url span { background: #f1f2f5; border-radius: 999px; padding: 4px 14px; width: 100%; }
  .page { position: relative; height: 256px; padding: 20px 24px; display: flex; gap: 22px; background: #fbf8f3; box-shadow: inset 0 0 0 3px #f9731699, inset 0 0 42px #f9731655; }
  .shot { flex: none; width: 170px; height: 170px; border-radius: 16px; background: radial-gradient(80% 80% at 50% 35%, #f6e7d3, #e9d3b6); display: grid; place-items: center; position: relative; }
  .bag { width: 84px; height: 116px; border-radius: 10px 10px 14px 14px; background: linear-gradient(160deg, #3f6b4f, #234033); box-shadow: 0 14px 22px #3b2a1a40; position: relative; }
  .bag::before { content: ""; position: absolute; left: 8px; right: 8px; top: -9px; height: 14px; border-radius: 4px; background: #2b4a3a; }
  .bag i { position: absolute; left: 10px; right: 10px; top: 36px; padding: 7px 0; border-radius: 6px; background: #f8f1e5; color: #234033; font: 800 13px ${FONT}; letter-spacing: .12em; text-align: center; font-style: normal; }
  .bag b { position: absolute; left: 0; right: 0; top: 70px; text-align: center; color: #d9c9a8; font: 600 9px ${FONT}; letter-spacing: .16em; }
  .info { flex: 1; min-width: 0; color: #2a1f16; }
  .info .shop { font-size: 11.5px; font-weight: 700; letter-spacing: .14em; color: #a16207; }
  .info h2 { font-size: 26px; font-weight: 800; letter-spacing: -.025em; margin-top: 2px; }
  .info .notes { font-size: 13px; color: #78665a; margin-top: 3px; }
  .row1 { display: flex; align-items: center; gap: 10px; margin-top: 12px; }
  .price { font-size: 22px; font-weight: 800; }
  .stars { color: #f59e0b; font-size: 13px; letter-spacing: 1px; } .stars span { color: #78665a; letter-spacing: 0; margin-left: 4px; }
  .sizes { display: flex; align-items: center; gap: 6px; margin-top: 10px; }
  .sizes span { font-size: 12.5px; font-weight: 600; padding: 6px 11px; border-radius: 9px; border: 1.5px solid #e7dccd; color: #5b4a3d; background: #fff; }
  .sizes span.on { border-color: #2a1f16; color: #2a1f16; }
  .cart { position: relative; display: inline-block; margin-left: 8px; background: #2a1f16; color: #fff; font-weight: 700; font-size: 13.5px; border-radius: 11px; padding: 11px 20px; }
  .ring { position: absolute; right: 6px; top: 8px; width: 34px; height: 34px; border-radius: 50%; border: 3px solid #f97316; opacity: .75; }
  .ptr { position: absolute; right: -4px; top: 18px; filter: drop-shadow(0 3px 5px #0005); }
  .label { position: absolute; right: 22px; bottom: 10px; background: #18181b; color: #fff; font-size: 13px; font-weight: 550; padding: 7px 13px; border-radius: 999px; white-space: nowrap; }
  .label b { color: #fbbf24; margin-right: 6px; }

  .ask { position: absolute; right: 440px; top: 336px; display: flex; align-items: center; gap: 14px; padding: 12px 12px 12px 16px; border-radius: 16px;
    background: #18181b; box-shadow: 0 0 0 2px #f97316, 0 0 0 7px #f9731633, 0 18px 40px #000a; font-size: 13.5px; color: #e4e4e7; }
  .ask b { display: block; color: #fbbf24; font-size: 13px; margin-bottom: 2px; }
  .ask .done { background: linear-gradient(135deg, #fbbf24, #f97316); color: #1c0a00; font-weight: 700; padding: 8px 12px; border-radius: 10px; white-space: nowrap; }
</style></head><body><div class="b"><div class="dots"></div>
  <div class="left">
    <div class="brand">${icon(64)}<h1>Chrome <span>Bridge</span></h1></div>
    <div class="tag"><b>Claude Code drives your real Chrome.</b> Your own logins, a tab in the background, and a nudge when it needs you.</div>
    <div class="pills"><span class="pill">Runs on your Mac</span><span class="pill">Never switches your tab</span><span class="pill">No API key</span></div>
  </div>
  <div class="win">
    <div class="bar"><div class="lights"><i></i><i></i><i></i></div><span class="t own">Your work</span><span class="t">Inbox (3)</span><span class="chip">Claude · Coffee order</span><span class="t c">Guji · Hillside</span></div>
    <div class="url"><span>hillside.example/coffee/guji</span></div>
    <div class="page">
      <div class="shot"><div class="bag"><i>GUJI</i><b>HILLSIDE</b></div></div>
      <div class="info">
        <div class="shop">HILLSIDE ROASTERS</div>
        <h2>Ethiopia Guji</h2>
        <div class="notes">Peach, jasmine, honey · light roast</div>
        <div class="row1"><span class="price">$18</span><span class="stars">★★★★★<span>412 reviews</span></span></div>
        <div class="sizes"><span class="on">250 g</span><span>500 g</span><span>1 kg</span><div class="cart">Add to cart<div class="ring"></div><div class="ptr">${POINTER}</div></div></div>
      </div>
      <div class="label"><b>Claude</b>Adds "Ethiopia Guji" to the cart</div>
    </div>
  </div>
  <div class="ask"><div><b>🟠 Claude needs you</b>Sign in to pay, then press Done.</div><span class="done">Done</span></div>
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
  <h1>${icon(34)} How Chrome Bridge is wired</h1>
  <div class="sub">Everything runs on your own machine. No cloud relay and no claude.ai login.</div>
  <div class="row">
    <div class="col">
      <div class="card"><h3>Claude Code · session 1</h3><p>Your terminal or VS Code. Calls tools like <code>navigate</code>, <code>computer</code>, <code>read_page</code>.</p></div>
      <div class="card"><h3>Claude Code · session 2</h3><p>Another project or window. Gets its <b style="color:#f4f4f5">own</b> tabs; it can't touch session 1's.</p></div>
    </div>
    ${ARROW('stdio MCP')}
    <div class="col"><div class="card hot"><h3>chrome-bridge server <span class="tag">Node</span></h3>
      <ul><li>The first session's server becomes the <b style="color:#f4f4f5">hub</b>; the others relay through it</li><li>Attaches a screenshot after every action</li><li>Uploads, GIF recording, batching</li></ul></div></div>
    ${ARROW('ws://127.0.0.1:8765<br>local only')}
    <div class="col"><div class="card hot"><h3>${icon(20)} Chrome extension <span class="tag">MV3</span></h3>
      <ul><li>Trusted by its fixed extension ID, so there is no login</li><li>Clicks, keys and screenshots through Chrome's debugger (CDP)</li><li>Reads pages, finds elements, fills forms</li></ul></div></div>
    ${ARROW('acts in')}
    <div class="chrome">
      <div class="strip"><span class="tab own">Your Gmail</span><span class="chip">Claude · Flight search</span><span class="tab">Find a flight</span><span class="chip">Claude · wikipedia.org</span><span class="tab">Lahore</span><span class="tab own">Your docs</span></div>
      <div class="body"><b>Your real Chrome</b>, with your logins. Each session works only inside its own orange tab group, named after its task. Your own tabs are never touched.</div>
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
  <h1>Claude sees every step, so it runs on its own</h1>
  <div class="sub">One tool call, start to finish. A click on a typical page takes about 0.3 s.</div>
  <div class="row">
    ${step(1, 'Claude picks the next step', 'e.g. <code>left_click ref_4</code> with a short summary such as "Clicks Search flights". It prefers element refs over guessed coordinates.')}
    ${ARROW()}
    ${step(2, 'The extension acts in your tab', 'The orange pointer glides to the target and the click, key press or scroll is sent through Chrome\'s debugger, like a real user.')}
    ${ARROW()}
    ${step(3, 'It waits for the page to settle', 'Until the requests the action started have finished, or a new page has loaded. Capped at 1.5 s (5 s for a page load).')}
    ${ARROW()}
    ${step(4, 'A screenshot comes back', 'A half-size picture of the result, about 400 tokens. Errors send one too, so Claude can see what went wrong.')}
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
    target: { tabId: tab.id }, func: (a) => window.__chromeBridge.call('overlay', a), args: [{ x, y, click: true, label: 'Clicks "Search flights"' }],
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
    <div class="info">"Chrome Bridge" started debugging this browser</div>
    <img src="data:image/png;base64,${img}">
  </div>
  <div class="cap">${caption.map((c, i) => `<span><b>${i + 1}</b> ${c}</span>`).join('')}</div>
</body></html>`;

await shoot('in-action.png', frame(shot, {
  chip: 'Claude · Flight search', tabTitle: 'Find a flight',
  caption: ['The orange group chip is named after Claude\'s task', 'The glow means Claude is working in this tab', 'The pointer and label show each action'],
}), 1352);

// 3b. "Claude needs you": the banner with Done, and the red chip that blinks in the tab strip
await demo.reload();
await sw.evaluate(async ({ site }) => {
  const tab = (await chrome.tabs.query({})).find((t) => (t.url || '').startsWith(site));
  await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
  await chrome.scripting.executeScript({
    target: { tabId: tab.id }, func: (a) => window.__chromeBridge.call('attention', a),
    args: [{ on: true, message: 'Log in to Skyway so I can see your saved trips, then press Done.' }],
  });
}, { site: SITE });
await demo.waitForTimeout(200);
const askShot = (await demo.screenshot()).toString('base64');
await shoot('needs-you.png', frame(askShot, {
  chip: '🟠 Claude needs you', chipColor: '#dc2626', tabTitle: '🟠 Claude needs you',
  caption: ['The chip blinks red and yellow, whichever tab you are in', 'The tab title flashes too', 'Do the step, press Done, and Claude carries on'],
}), 1352);

// 4. the popup with demo activity
const now = Date.now();
await sw.evaluate(async (now) => {
  await chrome.storage.local.set({ browserName: 'Jade Otter', paused: false, popupView: 'main' });
  await chrome.storage.session.set({
    status: { state: 'connected', detail: '', at: now },
    sessions: ['a', 'b', 'c'],
    using: ['a', 'b'],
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
await pop.setViewportSize({ width: 360, height: 300 }); // fullPage grows it to the popup's real height
await pop.goto(`chrome-extension://${EXT_ID}/popup.html`);
await pop.waitForTimeout(300);
await pop.screenshot({ path: path.join(OUT, 'popup.png'), fullPage: true });
console.log('docs/images/popup.png');

// 4b. the settings inside the popup, on Uploads, just after a change was saved
await pop.setViewportSize({ width: 360, height: 600 }); // Chrome's popup limit
await pop.click('#gear');
await pop.click('#snav button[data-tab=uploads]');
await pop.fill('#panel-uploads input[type=number]', '25');
for (let i = 0; i < 30 && (await pop.textContent('#autosave')) !== 'Saved'; i++) await pop.waitForTimeout(100);
await pop.waitForTimeout(300); // let the colour change finish
await pop.screenshot({ path: path.join(OUT, 'popup-settings.png') });
console.log('docs/images/popup-settings.png');
await sw.evaluate(() => chrome.storage.local.set({ uploadMaxMB: 10, popupView: 'main' }));

// 5. the settings page, on its Uploads tab
await sw.evaluate(() => chrome.storage.local.set({ uploadAllowedFolders: ['/Users/you/Documents/to-upload'] }));
const opt = await ctx.newPage();
await opt.setViewportSize({ width: 1000, height: 900 });
await opt.goto(`chrome-extension://${EXT_ID}/options.html?tab=uploads`);
await opt.waitForTimeout(400);
await opt.screenshot({ path: path.join(OUT, 'settings.png'), fullPage: true });
console.log('docs/images/settings.png');
if (process.env.LOOK_PREVIEW) { await opt.goto(`chrome-extension://${EXT_ID}/options.html?tab=look`); await opt.waitForTimeout(300); await opt.screenshot({ path: process.env.LOOK_PREVIEW, fullPage: true }); }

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
