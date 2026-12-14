// Builds the phone app's Home Screen icons (server/src/remote/web/icon-192.png, icon-512.png, apple-touch-icon.png)
// from the extension's logo. Full-bleed squares, because iOS and Android round the corners themselves.
// Run: node scripts/build-app-icons.mjs (from server/).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const OUT = path.join(ROOT, 'server/src/remote/web');
const svg = fs.readFileSync(path.join(ROOT, 'extension/icons/icon.svg'), 'utf8');
const browser = await chromium.launch();
for (const [name, size] of [['icon-192.png', 192], ['icon-512.png', 512], ['apple-touch-icon.png', 180]]) {
  const page = await browser.newPage({ viewport: { width: size, height: size } });
  // The logo's gradient fills the whole square and only the white mark is drawn on it: the phone rounds the corners,
  // so the logo's own rounded tile would show as a second edge.
  const mark = svg.replace(/<rect[^>]*\/>/g, '');
  await page.setContent(`<html><body style="margin:0;width:${size}px;height:${size}px;background:linear-gradient(180deg,#ec4a25 0%,#bf2b1a 55%,#8c1219 100%);display:grid;place-items:center">
    <div style="width:${size}px;height:${size}px">${mark.replace('<svg ', '<svg width="100%" height="100%" ')}</div></body></html>`);
  await page.screenshot({ path: path.join(OUT, name) });
  await page.close();
  console.log(`server/src/remote/web/${name}`);
}
await browser.close();
