// Builds the GitHub Pages site: the landing page at the root and the installable phone app under app/.
// Usage: node scripts/build-app.mjs [outDir]   (default: ../app-dist, next to server/)
//
//   /             landing page (site/), with the README's images and the agent logos
//   /app/         the phone app: the same files the computer's tunnel serves, plus xterm
//   /sw.js        the phone app's service worker stays at the root, where it was first installed: the Home Screen app
//                 keeps its registration and notification subscription, and its scope covers the whole site.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..', '..');
const require = createRequire(import.meta.url);
const web = path.join(here, '..', 'src', 'remote', 'web');
const out = path.resolve(process.argv[2] || path.join(root, 'app-dist'));
const app = path.join(out, 'app');
const copyDir = (from, to, keep = () => true) => {
  fs.mkdirSync(to, { recursive: true });
  for (const f of fs.readdirSync(from)) if (fs.statSync(path.join(from, f)).isFile() && keep(f)) fs.copyFileSync(path.join(from, f), path.join(to, f));
};

fs.rmSync(out, { recursive: true, force: true });

// The phone app.
copyDir(web, app, (f) => f !== 'sw.js');
fs.mkdirSync(path.join(app, 'vendor'));
fs.copyFileSync(require.resolve('@xterm/xterm/lib/xterm.js'), path.join(app, 'vendor', 'xterm.js'));
fs.copyFileSync(require.resolve('@xterm/xterm/css/xterm.css'), path.join(app, 'vendor', 'xterm.css'));
// It registers the root service worker, and its scope (for the Home Screen app) is the whole site.
const html = path.join(app, 'index.html');
fs.writeFileSync(html, fs.readFileSync(html, 'utf8').replace('<html lang="en">', '<html lang="en" data-sw="../sw.js">'));
const manifest = JSON.parse(fs.readFileSync(path.join(app, 'manifest.webmanifest'), 'utf8'));
fs.writeFileSync(path.join(app, 'manifest.webmanifest'), JSON.stringify({ ...manifest, start_url: './', scope: '../' }, null, 2) + '\n');

// The service worker and the icons its notifications use (relative to it).
fs.copyFileSync(path.join(web, 'sw.js'), path.join(out, 'sw.js'));
for (const f of ['icon-192.png', 'icon-512.png']) fs.copyFileSync(path.join(web, f), path.join(out, f));

// The landing page.
copyDir(path.join(root, 'site'), out);
copyDir(path.join(root, 'site', 'assets'), path.join(out, 'assets'));
copyDir(path.join(root, 'site', 'vendor'), path.join(out, 'vendor')); // Lenis, the smooth scrolling (MIT)
fs.copyFileSync(path.join(root, 'extension', 'icons', 'icon.svg'), path.join(out, 'logo.svg'));
// The agent logos, with the near-white ones (drawn for the dark popup) made dark for the light page.
copyDir(path.join(root, 'extension', 'icons', 'agents'), path.join(out, 'agents'));
for (const f of fs.readdirSync(path.join(out, 'agents'))) {
  const p = path.join(out, 'agents', f);
  fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace(/#F4F4F5/gi, '#141414'));
}
const used = new Set([...fs.readFileSync(path.join(root, 'site', 'index.html'), 'utf8').matchAll(/images\/([\w-]+\.webp)/g)].map((m) => m[1]));
copyDir(path.join(root, 'docs', 'images'), path.join(out, 'images'), (f) => used.has(f));

// Every local file the landing page links gets ?v=<hash of its contents>. Pages lets browsers keep files for 10 minutes,
// so without it a new page can load with the old stylesheet and fall apart.
const page = path.join(out, 'index.html');
fs.writeFileSync(page, fs.readFileSync(page, 'utf8').replace(/((?:href|src)=")([\w./-]+\.(?:css|js|svg|webp|png))"/g, (m, pre, f) => {
  const file = path.join(out, f);
  if (!fs.existsSync(file)) return m;
  return `${pre}${f}?v=${createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 10)}"`;
}));

fs.writeFileSync(path.join(out, '.nojekyll'), '');
console.log(`Site built in ${path.relative(process.cwd(), out) || '.'}: landing page, app/ (${fs.readdirSync(app).length} entries), ${used.size} images`);
