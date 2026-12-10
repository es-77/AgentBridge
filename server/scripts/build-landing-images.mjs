// The README's landing-page sections (docs/images/*.webp): a features bento, the setup steps, and titled frames
// around the existing captures. Same look as remote.webp: dark, a warm glow at the top, one orange accent.
// Run: npm run landing-images (from server/). Run readme-images and remote-images first if their captures changed.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const OUT = path.join(ROOT, 'docs/images');
const FONT = `-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, sans-serif`;
const MONO = `ui-monospace, "SF Mono", Menlo, monospace`;
const data = (f) => `data:image/webp;base64,${fs.readFileSync(path.join(OUT, f)).toString('base64')}`;
const ICON = fs.readFileSync(path.join(ROOT, 'extension/icons/icon.svg'), 'utf8');
const icon = (size) => ICON.replace('<svg ', `<svg width="${size}" height="${size}" style="vertical-align:middle;flex:none" `);
const logo = (key, size, fill) => {
  let svg = fs.readFileSync(path.join(ROOT, `extension/icons/agents/${key}.svg`), 'utf8').replace(/^<svg([^>]*?) width="\d+" height="\d+"/, '<svg$1');
  if (fill) svg = svg.replace(/fill="#[0-9A-Fa-f]{6}"/g, `fill="${fill}"`);
  return svg.replace('<svg ', `<svg width="${size}" height="${size}" style="vertical-align:middle;flex:none" `);
};

const CSS = `
  * { box-sizing: border-box; margin: 0; }
  body { width: 1320px; font: 16px/1.45 ${FONT}; color: #f4f4f5; -webkit-font-smoothing: antialiased;
    background: radial-gradient(1200px 500px at 50% -10%, #2a1a0e 0%, #0c0c0e 60%); padding: 40px 44px 44px; }
  h1 { font-size: 38px; letter-spacing: -.025em; } h1 b { color: #fb923c; }
  .sub { color: #a1a1aa; margin: 8px 0 30px; font-size: 20px; max-width: 1050px; }
  code, .mono { font-family: ${MONO}; }
`;

const browser = await chromium.launch({ channel: 'chromium' });
const page = await browser.newPage({ viewport: { width: 1320, height: 400 }, deviceScaleFactor: 2 });
async function shoot(name, body, extraCss = '') {
  await page.setContent(`<!doctype html><html><head><style>${CSS}${extraCss}</style></head><body>${body}</body></html>`, { waitUntil: 'load' });
  await page.evaluate(() => Promise.all([...document.images].map((i) => i.decode().catch(() => {}))));
  const png = await page.screenshot({ fullPage: true });
  const conv = await browser.newPage();
  const webp = await conv.evaluate(async ({ png, maxW }) => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + png;
    await img.decode();
    const k = Math.min(1, maxW / img.naturalWidth);
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    const g = c.getContext('2d');
    g.imageSmoothingQuality = 'high';
    g.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/webp', 0.84).split(',')[1];
  }, { png: png.toString('base64'), maxW: 1660 });
  await conv.close();
  fs.writeFileSync(path.join(OUT, name), Buffer.from(webp, 'base64'));
  console.log(`docs/images/${name} (${Math.round(Buffer.byteLength(webp, 'base64') / 1024)} KB)`);
}

// ------------------------------------------------------------------ features: a bento of six tiles
const chip = (k, t, extra = '') => `<div class="gchip" ${extra}>${logo(k, 15, '#1c0a00')}<span>${t}</span></div>`;
await shoot('features.webp', `
  <h1>What it <b>does</b></h1>
  <div class="sub">A Chrome extension and a small local server. Your agent gets your real, signed-in Chrome, and you keep your screen.</div>
  <div class="grid">
    <div class="tile">
      <div class="vis stack">
        ${chip('claude', 'Claude · Flight search')}
        ${chip('cursor', 'Cursor · wikipedia.org', 'style="margin-left:46px"')}
        ${chip('codex', 'Codex · Add to cart', 'style="margin-left:18px"')}
      </div>
      <h3>Any agent, several at once</h3>
      <p>Claude Code, Cursor, Codex, Gemini CLI, Qoder. Each gets its own named tab group.</p>
    </div>
    <div class="tile">
      <div class="vis tabs">
        <div class="strip">
          <span class="t on">Your docs</span>
          <span class="g">${logo('claude', 13, '#1c0a00')} Claude · Shop</span><span class="t glow">shop.example</span>
        </div>
        <div class="hint">you stay here &nbsp;·&nbsp; <b>it works back there</b></div>
      </div>
      <h3>Never takes your screen</h3>
      <p>It works in a background tab. Your own tabs are never touched.</p>
    </div>
    <div class="tile">
      <div class="vis">
        <div class="needs"><div><b>${logo('claude', 14)} Claude needs you</b><span>Log in, then press Done.</span></div><i>Done</i></div>
      </div>
      <h3>Hands you logins and CAPTCHAs</h3>
      <p>A blinking chip, a notification and a Done button. Then it carries on.</p>
    </div>
    <div class="tile hot">
      <em class="new">NEW</em>
      <div class="vis phonevis">
        <div class="ph">
          <div class="notif">${icon(18)}<div><b>Shop dark mode</b><span>Dark mode is in. Deploy it?</span></div></div>
          <div class="bub me">Yes, deploy to staging</div>
          <div class="bub ai">Deployed ✓</div>
        </div>
      </div>
      <h3>Your sessions on your phone</h3>
      <p>Chat with the Claude Code sessions open on your computer. Get a notification when Claude replies.</p>
    </div>
    <div class="tile">
      <div class="vis stat"><div class="big">0.3<small> s</small></div><div class="tags"><span>per click, screenshot included</span><span>iframes</span><span>shadow DOM</span><span>React re-renders</span></div></div>
      <h3>Fast, and sees everything</h3>
      <p>25 tools: the Claude in Chrome set, plus tables, PDFs, downloads and device emulation.</p>
    </div>
    <div class="tile">
      <div class="vis local">
        <div class="lock"><svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#fb923c" stroke-width="2.2" stroke-linecap="round"><rect x="4" y="10.5" width="16" height="10" rx="2.5"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/></svg><span class="mono">127.0.0.1</span></div>
        <div class="tags"><span>no login</span><span>no cloud</span><span>no API key</span></div>
      </div>
      <h3>Local only</h3>
      <p>Everything runs on your machine. Each session can touch only its own tabs.</p>
    </div>
  </div>`, `
  .grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 18px; }
  .tile { position: relative; background: linear-gradient(180deg, #17171b, #121215); border: 1px solid #26262c; border-radius: 20px; padding: 22px 24px 24px; }
  .tile.hot { border-color: #f97316aa; box-shadow: 0 0 0 1px #f9731633, 0 20px 60px #f9731618; }
  .tile h3 { font-size: 24px; letter-spacing: -.015em; margin-top: 18px; }
  .tile p { color: #a1a1aa; font-size: 18px; margin-top: 6px; line-height: 1.4; }
  .new { position: absolute; top: 16px; right: 16px; font: 700 12px ${FONT}; font-style: normal; letter-spacing: .05em; padding: 4px 9px; border-radius: 99px; background: #f97316; color: #1c0a00; }
  .vis { height: 150px; border-radius: 14px; background: #0c0c0e; border: 1px solid #1f1f24; padding: 16px; display: flex; flex-direction: column; justify-content: center; overflow: hidden; }
  .gchip { display: inline-flex; align-self: flex-start; align-items: center; gap: 7px; background: #f97316; color: #1c0a00; font-weight: 700; font-size: 14px; padding: 6px 11px; border-radius: 9px; box-shadow: 0 8px 20px #f9731630; }
  .stack { gap: 9px; }
  .tabs { gap: 14px; }
  .strip { display: flex; align-items: center; gap: 6px; background: #1d1d22; border-radius: 10px; padding: 7px; }
  .strip span { white-space: nowrap; }
  .strip .t { font-size: 13px; color: #8b8b94; padding: 5px 9px; border-radius: 7px; }
  .strip .t.on { background: #f4f4f5; color: #111; font-weight: 600; }
  .strip .t.glow { color: #fdba74; box-shadow: inset 0 0 0 1.5px #f97316, 0 0 16px #f9731655; }
  .strip .g { display: inline-flex; align-items: center; gap: 5px; background: #f97316; color: #1c0a00; font-weight: 700; font-size: 12px; padding: 5px 8px; border-radius: 7px; }
  .hint { color: #8b8b94; font-size: 14px; text-align: center; } .hint b { color: #fdba74; font-weight: 600; }
  .needs { display: flex; align-items: center; gap: 14px; background: #16161a; border: 2px solid #f97316; border-radius: 14px; padding: 14px 16px; box-shadow: 0 10px 30px #f9731625; }
  .needs div { flex: 1; display: flex; flex-direction: column; gap: 3px; }
  .needs b { color: #fbbf24; font-size: 15px; display: flex; align-items: center; gap: 7px; } .needs span { color: #d4d4d8; font-size: 14px; }
  .needs i { font-style: normal; font-weight: 800; color: #1c0a00; background: linear-gradient(90deg, #fbbf24, #f97316); padding: 9px 14px; border-radius: 10px; }
  .phonevis { align-items: center; padding: 0; justify-content: flex-start; padding-top: 12px; }
  .ph { width: 250px; height: 190px; border-radius: 26px 26px 0 0; background: #eef0f4; border: 6px solid #2a2a30; border-bottom: 0; padding: 10px; display: flex; flex-direction: column; gap: 7px; }
  .notif { display: flex; gap: 9px; align-items: center; background: #ffffffee; border-radius: 13px; padding: 8px 10px; box-shadow: 0 6px 16px #0002; color: #111; }
  .notif div { display: flex; flex-direction: column; font-size: 12px; line-height: 1.3; } .notif span { color: #555; }
  .bub { font-size: 12.5px; padding: 6px 10px; border-radius: 13px; max-width: 80%; }
  .bub.me { align-self: flex-end; background: #f26a1b; color: #fff; } .bub.ai { align-self: flex-start; background: #fff; color: #111; }
  .stat { gap: 12px; } .big { font: 900 56px/1 ${FONT}; letter-spacing: -.04em; color: #fb923c; } .big small { font-size: 26px; color: #fdba74; }
  .tags { display: flex; flex-wrap: wrap; gap: 6px; } .tags span { font-size: 12.5px; color: #d4d4d8; background: #1d1d22; border: 1px solid #2a2a30; padding: 4px 9px; border-radius: 99px; }
  .local { gap: 16px; align-items: center; } .lock { display: flex; align-items: center; gap: 10px; font-size: 22px; color: #f4f4f5; font-weight: 600; }
`);

// ------------------------------------------------------------------ titled frames around the existing captures
// The captures have their own dark margin and a caption row; show only the browser window (1572x884 at 44,44 of 1660).
const win = (file) => `<div class="win"><img src="${data(file)}"></div>`;
await shoot('in-use.webp', `
  <div class="two">
    <div><h1>Works in a <b>background tab</b></h1><div class="sub">An orange tab group per agent. A glow, a pointer and a label show every action.</div>${win('in-action.webp')}</div>
    <div><h1>Taps you when it <b>needs you</b></h1><div class="sub">Logins, CAPTCHAs and payments stay yours. Do the step, press Done, it carries on.</div>${win('needs-you.webp')}</div>
  </div>`, `
  .two { display: grid; grid-template-columns: 1fr 1fr; gap: 34px; }
  .two h1 { font-size: 32px; } .two .sub { font-size: 18.5px; min-height: 56px; margin-bottom: 20px; }
  .win { width: 100%; aspect-ratio: 1572 / 884; overflow: hidden; border-radius: 12px; box-shadow: 0 24px 60px #000a, 0 0 0 1px #2a2a30; }
  .win img { display: block; width: calc(100% * 1660 / 1572); margin: calc(-100% * 44 / 1572) 0 0 calc(-100% * 44 / 1572); }
`);

// ------------------------------------------------------------------ the popup, its settings and the chip legend
const pill = (ic, t, d) => `<div class="pl"><span class="ic">${ic}</span><div><b>${t}</b><span>${d}</span></div></div>`;
await shoot('popup-tour.webp', `
  <h1>One popup, and a status on <b>every tab group</b></h1>
  <div class="sub">See every agent session, show or stop it, pause everything, read the activity log, change settings.</div>
  <div class="row">
    <div class="popcut"><img class="pop" src="${data('popup.webp')}"></div>
    <img class="pop" src="${data('popup-settings.webp')}">
    <div class="legend">
      <h4>On the tab group chip</h4>
      ${pill('◐', 'Working', 'the agent is acting in its tabs')}
      ${pill('⏳', 'Checking the page', 'a few seconds, with what it looks for')}
      ${pill('💤', 'Your turn', 'it finished and waits for you')}
      ${pill('🔔', 'Asking', 'a permission prompt in your editor')}
      ${pill('🟠', 'Needs you', 'do the step, then press Done')}
      ${pill('⏸', 'Stopped', 'you stopped it from the popup')}
    </div>
  </div>`, `
  .row { display: flex; gap: 26px; align-items: flex-start; justify-content: center; }
  .pop { width: 340px; border-radius: 16px; border: 1px solid #2a2a30; box-shadow: 0 20px 50px #0008; }
  .popcut { width: 340px; height: 566px; overflow: hidden; border-radius: 16px; -webkit-mask-image: linear-gradient(#000 78%, transparent); }
  .popcut .pop { border: 0; box-shadow: none; }
  .legend { width: 470px; display: flex; flex-direction: column; gap: 10px; }
  .legend h4 { font-size: 16px; color: #a1a1aa; font-weight: 600; text-transform: uppercase; letter-spacing: .08em; margin: 4px 0 4px; }
  .pl { display: flex; align-items: center; gap: 14px; background: #16161a; border: 1px solid #26262c; border-radius: 14px; padding: 11px 16px; }
  .pl .ic { width: 40px; height: 40px; border-radius: 11px; background: #f97316; color: #1c0a00; display: grid; place-items: center; font-size: 20px; font-weight: 800; flex: none; }
  .pl div { display: flex; flex-direction: column; } .pl b { font-size: 19px; } .pl span { color: #a1a1aa; font-size: 16px; }
`);

// ------------------------------------------------------------------ setup in three steps
await shoot('setup-steps.webp', `
  <h1>Set up in <b>a minute</b></h1>
  <div class="sub">Node 18 or newer, on macOS, Windows or Linux. The commands are right below this picture.</div>
  <div class="steps">
    <div class="st"><div class="cap"><i>1</i>Run setup</div>
      <div class="term"><div class="bar"><u></u><u></u><u></u></div>
        <div class="tx"><span class="pr">$</span> ./setup.sh<br><span class="ok">✓</span> server installed<br><span class="ok">✓</span> added to Claude Code<br><span class="ok">✓</span> hooks and /bridge added<br><span class="ok">✓</span> Cursor, Codex found: offered<br><span class="dim">backups made, safe to re-run</span></div></div>
    </div>
    <div class="st"><div class="cap"><i>2</i>Load the extension</div>
      <div class="ext"><div class="eh"><span>Extensions</span><span class="dev">Developer mode <em></em></span></div>
        <div class="eb"><span class="lu">Load unpacked</span><span class="arrow">→</span><span class="mono folder">extension/</span></div>
        <div class="card">${icon(30)}<div><b>Chrome Bridge</b><span>Pin the orange icon</span></div></div></div>
    </div>
    <div class="st"><div class="cap"><i>3</i>Ask in plain words</div>
      <div class="chat"><div class="me">use chrome-bridge to open wikipedia.org and search for Lahore</div>
        <div class="ai">${logo('claude', 15)}<span>Opened it in a new tab group. Lahore is the capital of Punjab…</span></div></div>
    </div>
  </div>`, `
  .steps { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 18px; }
  .st { display: flex; flex-direction: column; gap: 12px; }
  .cap { display: flex; align-items: center; gap: 10px; font-size: 22px; font-weight: 700; }
  .cap i { font-style: normal; width: 28px; height: 28px; border-radius: 50%; background: #f97316; color: #111; display: grid; place-items: center; font-size: 15px; }
  .term, .ext, .chat { height: 262px; border-radius: 16px; border: 1px solid #26262c; background: #121215; overflow: hidden; }
  .bar { display: flex; gap: 6px; padding: 11px 12px; background: #1a1a1f; } .bar u { width: 11px; height: 11px; border-radius: 50%; background: #3a3a42; }
  .tx { font: 17px/1.75 ${MONO}; padding: 12px 16px; color: #e4e4e7; } .pr { color: #fb923c; } .ok { color: #4ade80; } .dim { color: #71717a; }
  .ext { background: #f4f5f7; color: #111; display: flex; flex-direction: column; }
  .eh { display: flex; justify-content: space-between; align-items: center; padding: 14px 16px; background: #fff; border-bottom: 1px solid #e4e4e7; font-weight: 700; font-size: 18px; }
  .dev { font-size: 13px; font-weight: 500; color: #333; display: flex; align-items: center; gap: 8px; }
  .dev em { width: 32px; height: 18px; border-radius: 99px; background: #1a73e8; position: relative; } .dev em::after { content: ''; position: absolute; right: 2px; top: 2px; width: 14px; height: 14px; border-radius: 50%; background: #fff; }
  .eb { display: flex; align-items: center; gap: 10px; padding: 16px; }
  .lu { border: 2px solid #f97316; color: #c2410c; font-weight: 700; padding: 8px 13px; border-radius: 8px; background: #fff7ed; font-size: 16px; }
  .arrow { color: #f97316; font-weight: 800; } .folder { background: #e4e4e7; padding: 5px 9px; border-radius: 6px; font-size: 13px; }
  .card { margin: 0 16px; display: flex; gap: 12px; align-items: center; background: #fff; border-radius: 12px; padding: 12px 14px; box-shadow: 0 4px 14px #0001; }
  .card div { display: flex; flex-direction: column; font-size: 17px; } .card span { font-size: 14.5px; color: #666; }
  .chat { padding: 18px; display: flex; flex-direction: column; gap: 12px; background: #121215; }
  .chat .me { align-self: flex-end; max-width: 88%; background: #f26a1b; color: #fff; padding: 11px 14px; border-radius: 15px 15px 4px 15px; font-size: 18px; }
  .chat .ai { display: flex; gap: 9px; align-items: flex-start; max-width: 92%; background: #1d1d22; border: 1px solid #2a2a30; padding: 11px 14px; border-radius: 15px 15px 15px 4px; font-size: 18px; color: #e4e4e7; }
  .chat .ai svg { margin-top: 2px; }
`);

await browser.close();
