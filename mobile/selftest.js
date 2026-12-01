/* Self-test for the iPhone build, run in the iOS Simulator by the cloud build
   (.github/workflows/ios.yml). Only present in builds made with --selftest.

   It runs the same render and AI checks as the desktop's npm run test:render, but
   inside the real iPhone web engine (WKWebView), plus checks of the iPhone bridge
   (platform-ios.js) and of memory-safe export. Results go to Documents/selftest.json
   in the app's container, written after every stage so a crash still leaves a trail;
   the workflow reads that file and fails the build if anything failed. */
(function () {
  'use strict';
  const T0 = performance.now();
  const report = { started: new Date().toISOString(), stage: 'boot', env: {}, stages: {}, results: [], errors: [], done: false };
  addEventListener('error', e => report.errors.push(String(e.message || e.error) + ' @' + (e.filename || '') + ':' + (e.lineno || '')));
  addEventListener('unhandledrejection', e => report.errors.push('unhandled: ' + (e.reason && (e.reason.stack || e.reason.message) || JSON.stringify(e.reason))));
  const str = x => { if (x && x.stack) return x.stack; if (x && typeof x === 'object') { try { return JSON.stringify(x); } catch { } } return String(x); };
  const ce = console.error;
  console.error = (...a) => { report.errors.push(a.map(str).join(' ').slice(0, 400)); ce(...a); };

  async function save() {
    report.ms = Math.round(performance.now() - T0);
    const data = JSON.stringify(report, null, 1);
    const cap = window.Capacitor;
    if (cap && cap.nativePromise) {
      try { await cap.nativePromise('Filesystem', 'writeFile', { path: 'selftest.json', data, directory: 'DOCUMENTS', encoding: 'utf8' }); return; }
      catch (e) { console.warn('selftest: could not write the report', e); }
    }
    try { localStorage.setItem('selftest', data); } catch { }
  }
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const check = (name, ok, detail) => report.results.push({ name, ok: !!ok, detail: detail || '', stage: report.stage });
  async function stage(name, fn) {
    report.stage = name; await save();
    const t = performance.now();
    try { await fn(); report.stages[name] = { ms: Math.round(performance.now() - t) }; }
    catch (e) { report.stages[name] = { ms: Math.round(performance.now() - t), error: String(e && (e.stack || e.message) || e).slice(0, 600) }; check(name + ' ran', false, report.stages[name].error); }
    await save();
  }
  async function runScript(url, prefix) {
    const text = await (await fetch(url)).text();
    const r = await (0, eval)((prefix || '') + text);
    for (const c of r.results) report.results.push(Object.assign({ stage: report.stage }, c));
    for (const e of r.errors || []) report.errors.push(e);
  }

  async function main() {
    await sleep(1500);
    await stage('environment', async () => {
      const c = document.createElement('canvas').getContext('webgl2');
      report.env = {
        ua: navigator.userAgent, platform: typeof MOBILE !== 'undefined' ? MOBILE : null,
        cores: navigator.hardwareConcurrency, deviceMemory: navigator.deviceMemory || null,
        crossOriginIsolated: self.crossOriginIsolated, sab: typeof SharedArrayBuffer !== 'undefined',
        webgl2: !!c, maxTexture: c && c.getParameter(c.MAX_TEXTURE_SIZE),
        maxFragUniforms: c && c.getParameter(c.MAX_FRAGMENT_UNIFORM_VECTORS),
        extensions: c ? c.getSupportedExtensions().filter(x => /float|half|color_buffer/.test(x)) : [],
        webgpu: !!navigator.gpu, screen: [screen.width, screen.height, devicePixelRatio],
        bridge: !!(window.native && window.native.isIOS)
      };
      if (navigator.gpu) { try { const a = await navigator.gpu.requestAdapter(); report.env.webgpuAdapter = !!a; } catch (e) { report.env.webgpuAdapter = String(e); } }
      check('WebGL2 is available', report.env.webgl2);
      check('The iPhone bridge is in place', report.env.bridge);
    });
    await stage('bridge', async () => { if (typeof bridgeSelfTest === 'function') await bridgeSelfTest(check); });
    await stage('render', () => runScript('selftest/checks.js'));
    await stage('export', async () => {
      // the phone's export path: tiles, then a JPEG, for a 12 MP frame
      const W = 4032, H = 3024, h = new Uint16Array(W * H * 4), one = toHalf(1);
      for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) {
        const q = (y * W + x) * 4, g = 0.05 + 0.5 * (x / W) * (y / H);
        h[q] = toHalf(g); h[q + 1] = toHalf(g * 0.95); h[q + 2] = toHalf(g * 0.9); h[q + 3] = one;
      }
      const im = imageFromLinear('export-12mp', W, H, h, {});
      A.imgs.push(im); selectImage(A.imgs.length - 1); await sleep(200);
      im.s.clarity = 0.4; im.s.dehaze = 0.2;
      const t = performance.now();
      const r = await renderFull(im, { format: 'jpeg', quality: 90, longEdge: 0 });
      const ms = Math.round(performance.now() - t);
      check('A 12 MP photo exports at full size on the phone', r && r.blob && r.blob.size > 100000 && r.w === W && r.h === H, `${r && r.w}x${r && r.h}, ${r && Math.round(r.blob.size / 1024)} KB in ${ms} ms`);
      A.imgs.splice(A.imgs.indexOf(im), 1);
    });
    await stage('raw', async () => {
      // LibRaw's WebAssembly build in WebKit's workers, on the synthetic DNG from tools/make-test-dng.py
      const bytes = new Uint8Array(await (await fetch('selftest/fixtures/test-bayer.dng')).arrayBuffer());
      const t = performance.now();
      const r = await rawJob({ bytes: bytes.slice(), half: false, prio: 0 }).promise;   // a decode takes its bytes over
      const ms = Math.round(performance.now() - t);
      const h2f = v => { const e = (v >> 10) & 31, m = v & 1023; return e ? Math.pow(2, e - 15) * (1 + m / 1024) : Math.pow(2, -14) * m / 1024; };
      let s = 0, n = 0;
      for (let y = 50; y < 200; y++) for (let x = 25; x < 100; x++) { s += h2f(r.rgba[(y * r.w + x) * 4 + 1]); n++; }
      check('A camera raw decodes on the phone (LibRaw)', r.w === 384 && r.h === 256 && r.meta.decoder === 'LibRaw 0.22' && Math.abs(s / n - 0.18) < 0.02,
        `${r.w}x${r.h}, grey ${(s / n).toFixed(3)}, ${r.meta.decoder}, ${ms} ms, ${RAW.workersOK ? 'in a worker' : 'on the page'}, budget ${GATE.cap}`);
      const many = await Promise.all([0, 1, 2, 3].map(i => rawJob({ bytes: bytes.slice(), half: i % 2 === 1, prio: 5 }).promise.then(x => x.w, e => 'FAIL ' + e.message)));
      check('Four raws decoding at once all finish', many.every(w => w === 384 || w === 192) && GATE.used === 0, many.join(' '));
    });
    await stage('ai', () => runScript('selftest/aichecks.js', `const FIXTURES = ${JSON.stringify(new URL('selftest/fixtures/', location.href).href)};\n`));
    // leave something worth looking at for the screenshot
    await stage('screen', async () => {
      const im = A.imgs.find(x => /astronaut/.test(x.name));
      if (im) { selectImage(A.imgs.indexOf(im)); A.selMask = 0; A.showMask = false; requestRender(true); }
      await sleep(800);
    });
    report.done = true; report.stage = 'done';
    report.passed = report.results.filter(r => r.ok).length;
    report.failed = report.results.filter(r => !r.ok).length;
    await save();
  }
  addEventListener('load', () => { main().catch(e => { report.errors.push('selftest: ' + (e.stack || e)); report.done = true; save(); }); });
})();
