/* Headless render tests: start Safelight with a throwaway profile folder, run
   checks.js inside the window, print the results and exit non-zero on failure.
     npm run test:render            (Windows / macOS: a window flashes up)
     xvfb-run -a npx electron tests/render/main.js --no-sandbox   (Linux CI) */
'use strict';
const { app } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'safelight-test-'));
app.setPath('userData', tmp);
if (process.env.SAFELIGHT_SWIFTSHADER) {
  app.commandLine.appendSwitch('use-gl', 'swiftshader');
  app.commandLine.appendSwitch('enable-unsafe-swiftshader');
}
// the app opens files named on its command line: this script isn't a photo
process.argv = process.argv.slice(0, 1);
require('../../main/main.js');
const finish = code => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { } app.exit(code); };
app.on('browser-window-created', (_e, win) => {
  win.webContents.once('did-finish-load', async () => {
    try {
      const r = await win.webContents.executeJavaScript(fs.readFileSync(path.join(__dirname, 'checks.js'), 'utf8'));
      // camera raw decoding; SAFELIGHT_RAW_SAMPLES=<folder> also decodes every raw in that folder
      {
        const dir = process.env.SAFELIGHT_RAW_SAMPLES;
        const samples = dir ? fs.readdirSync(dir).filter(f => /\.(arw|cr2|cr3|nef|dng|raf|rw2|orf)$/i.test(f)).map(f => path.join(dir, f)) : [];
        const fixdir = path.join(__dirname, '..', 'fixtures') + path.sep;
        const r3 = await win.webContents.executeJavaScript(`const FIXDIR = ${JSON.stringify(fixdir)}, SAMPLES = ${JSON.stringify(samples)};\n` + fs.readFileSync(path.join(__dirname, 'rawchecks.js'), 'utf8'));
        r.results.push(...r3.results); r.errors = (r.errors || []).concat(r3.errors || []);
      }
      // the AI masks run their networks on the CPU here: set SAFELIGHT_AI_TESTS=0 to skip them
      if (process.env.SAFELIGHT_AI_TESTS !== '0') {
        const fx = require('url').pathToFileURL(path.join(__dirname, '..', 'fixtures') + path.sep).href;
        const r2 = await win.webContents.executeJavaScript(`const FIXTURES = ${JSON.stringify(fx)};\n` + fs.readFileSync(path.join(__dirname, 'aichecks.js'), 'utf8'));
        r.results.push(...r2.results); r.errors = (r.errors || []).concat(r2.errors || []);
      }
      let failed = 0;
      for (const c of r.results) {
        console.log(`${c.ok ? 'ok  ' : 'FAIL'}  ${c.name}${c.detail ? '  — ' + c.detail : ''}`);
        if (!c.ok) failed++;
      }
      if (r.errors && r.errors.length) { console.log('console errors:\n  ' + r.errors.join('\n  ')); failed++; }
      console.log(`\n${r.results.length - failed} passed, ${failed} failed`);
      finish(failed ? 1 : 0);
    } catch (e) { console.log('harness error: ' + (e && e.message)); finish(2); }
  });
});
setTimeout(() => { console.log('timed out'); finish(3); }, 900000);
