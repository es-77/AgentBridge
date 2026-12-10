// Builds the installable phone app for a static host (GitHub Pages): the same files the computer serves, plus xterm.
// Usage: node scripts/build-app.mjs [outDir]   (default: ../app-dist, next to server/)
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const web = path.join(here, '..', 'src', 'remote', 'web');
const out = path.resolve(process.argv[2] || path.join(here, '..', '..', 'app-dist'));

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(path.join(out, 'vendor'), { recursive: true });
for (const f of fs.readdirSync(web)) if (fs.statSync(path.join(web, f)).isFile()) fs.copyFileSync(path.join(web, f), path.join(out, f));
fs.copyFileSync(require.resolve('@xterm/xterm/lib/xterm.js'), path.join(out, 'vendor', 'xterm.js'));
fs.copyFileSync(require.resolve('@xterm/xterm/css/xterm.css'), path.join(out, 'vendor', 'xterm.css'));
fs.writeFileSync(path.join(out, '.nojekyll'), '');
console.log(`Phone app built in ${path.relative(process.cwd(), out) || '.'} (${fs.readdirSync(out).length} entries)`);
