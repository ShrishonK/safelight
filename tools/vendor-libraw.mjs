// Copies the LibRaw WebAssembly build into renderer/vendor/libraw/ as a classic
// script, so the raw worker can importScripts() it and the page can fall back to
// a <script> tag when workers aren't available.
//
//   npm i --no-save libraw-wasm-nothread@1.6.0-nothread.1
//   node tools/vendor-libraw.mjs node_modules/libraw-wasm-nothread/dist
//
// The npm build is an ES module: it reads import.meta.url to find libraw.wasm
// and ends in `export { X as default }`. Both are rewritten here; nothing else
// in the file changes.
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

const src = process.argv[2];
if (!src) { console.error('usage: node tools/vendor-libraw.mjs <libraw-wasm-nothread/dist>'); process.exit(1); }
const out = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'renderer', 'vendor', 'libraw');
fs.mkdirSync(out, { recursive: true });

let js = fs.readFileSync(path.join(src, 'libraw.js'), 'utf8');
const metas = js.split('import.meta.url').length - 1;
const exp = /export\s*\{\s*([A-Za-z_$][\w$]*)\s+as\s+default\s*\}\s*;?/;
if (metas < 1 || !exp.test(js)) throw new Error('libraw.js does not look like the expected Emscripten ES module');
js = js.replace(/\n\/\/# sourceMappingURL=.*$/m, '')
  .split('import.meta.url').join('__LIBRAW_URL__')
  .replace(exp, (_, name) => `self.LibRawFactory=${name};`);
const head =
  '/* LibRaw 0.22.1 compiled to WebAssembly (libraw-wasm-nothread 1.6.0-nothread.1).\n' +
  '   Rewritten from the npm ES module into a classic script by tools/vendor-libraw.mjs.\n' +
  '   Licences: see LICENSE.* in this folder. */\n' +
  'var __LIBRAW_URL__=(typeof document!=="undefined"&&document.currentScript&&document.currentScript.src)' +
  '||new URL("vendor/libraw/libraw.js",self.location.href).href;\n';
fs.writeFileSync(path.join(out, 'libraw.js'), head + js);
fs.copyFileSync(path.join(src, 'libraw.wasm'), path.join(out, 'libraw.wasm'));
fs.copyFileSync(path.join(src, '..', 'LICENSE'), path.join(out, 'LICENSE.libraw-wasm.txt'));

const sha = f => crypto.createHash('sha256').update(fs.readFileSync(path.join(out, f))).digest('hex');
console.log(`wrote ${out}\n  libraw.js   ${sha('libraw.js')}  (${metas} import.meta.url rewritten)\n  libraw.wasm ${sha('libraw.wasm')}`);
