/* Packs the desktop editor (../renderer) for the iPhone app.
     node scripts/build-www.mjs              the app
     node scripts/build-www.mjs --selftest   plus the render and AI checks, run on launch
   The editor is the same code: platform-ios.js stands in for Electron's window.native,
   backed by the app's own storage, and the page gets the phone layout. Left out: the
   neural denoiser (77 MB, and too heavy for a phone's memory). */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const src = path.join(root, 'renderer');
const out = path.resolve(here, '..', 'www');
const selftest = process.argv.includes('--selftest');
const SKIP = [/^vendor\/models\/scunet/, /\.map$/];

fs.rmSync(out, { recursive: true, force: true });
let files = 0, bytes = 0;
(function copy(dir) {
  for (const e of fs.readdirSync(path.join(src, dir), { withFileTypes: true })) {
    const rel = path.posix.join(dir, e.name);
    if (SKIP.some(r => r.test(rel))) continue;
    if (e.isDirectory()) { copy(rel); continue; }
    fs.mkdirSync(path.join(out, dir), { recursive: true });
    fs.copyFileSync(path.join(src, rel), path.join(out, rel));
    files++; bytes += fs.statSync(path.join(out, rel)).size;
  }
})('');
fs.copyFileSync(path.join(here, '..', 'platform-ios.js'), path.join(out, 'platform-ios.js'));

let html = fs.readFileSync(path.join(out, 'index.html'), 'utf8');
// first script on the page: native.js reads window.native when it loads
const first = html.indexOf('<script src=');
if (first < 0) throw new Error('index.html has no scripts');
html = html.slice(0, first) + '<script src="platform-ios.js"></script>\n  ' + html.slice(first);
// the phone needs a real viewport (no zoom: the editor zooms the photo itself)
html = html.replace(/<meta name="viewport"[^>]*>/, '');
html = html.replace('<head>', '<head>\n  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover">');

if (selftest) {
  const t = path.join(root, 'tests');
  fs.mkdirSync(path.join(out, 'selftest/fixtures'), { recursive: true });
  for (const f of ['checks.js', 'aichecks.js']) fs.copyFileSync(path.join(t, 'render', f), path.join(out, 'selftest', f));
  for (const f of fs.readdirSync(path.join(t, 'fixtures'))) fs.copyFileSync(path.join(t, 'fixtures', f), path.join(out, 'selftest/fixtures', f));
  fs.copyFileSync(path.join(here, '..', 'selftest.js'), path.join(out, 'selftest', 'selftest.js'));
  html = html.replace('</body>', '  <script src="selftest/selftest.js"></script>\n</body>');
}
fs.writeFileSync(path.join(out, 'index.html'), html);
console.log(`www: ${files} files, ${(bytes / 1048576).toFixed(0)} MB${selftest ? ' (with self-test)' : ''}`);
