/* Camera raw decoding (LibRaw in WebAssembly), run after checks.js inside the
   Safelight window. Uses tests/fixtures/test-bayer.dng, a small synthetic raw
   made by tools/make-test-dng.py. FIXDIR (a path) is set by main.js.
   If SAFELIGHT_RAW_SAMPLES names a folder, every raw in it is decoded too
   (main.js passes those paths in as SAMPLES). */
(async () => {
  const errors = [];
  const origErr = console.error;
  console.error = (...a) => { errors.push(a.map(x => x && x.stack ? x.stack : String(x)).join(' ').slice(0, 300)); origErr(...a); };
  const results = [];
  const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail: detail || '' });
  const h2f = h => { const s = h >> 15, e = (h >> 10) & 31, m = h & 1023; return (s ? -1 : 1) * (e ? Math.pow(2, e - 15) * (1 + m / 1024) : Math.pow(2, -14) * m / 1024); };
  const mean = (r, x0, x1, y0, y1) => {
    const s = [0, 0, 0]; let n = 0;
    for (let y = Math.round(y0 * r.h); y < y1 * r.h; y++) for (let x = Math.round(x0 * r.w); x < x1 * r.w; x++) {
      const i = (y * r.w + x) * 4; for (let c = 0; c < 3; c++) s[c] += h2f(r.rgba[i + c]); n++;
    }
    return s.map(v => v / n);
  };
  const near = (a, b, tol) => a.every((v, i) => Math.abs(v - b[i]) <= tol);
  const fmt = a => a.map(v => v.toFixed(3)).join(', ');
  const dng = FIXDIR + 'test-bayer.dng';

  try {
    // one decode, full size
    const r = await rawJob({ path: dng, half: false, prio: 0 }).promise;
    check('raw: the test DNG decodes at its full size', r.w === 384 && r.h === 256, `${r.w}×${r.h}`);
    check('raw: LibRaw decoded it, with the camera named', r.meta && r.meta.decoder === 'LibRaw 0.22' && /Safelight/.test(r.meta.camera), JSON.stringify(r.meta && { camera: r.meta.camera, decoder: r.meta.decoder }));
    const grey = mean(r, 0.06, 0.27, 0.2, 0.8), red = mean(r, 0.4, 0.6, 0.2, 0.8);
    check('raw: 18% grey comes out linear and neutral', near(grey, [0.18, 0.18, 0.18], 0.02), fmt(grey));
    check('raw: the red patch keeps its colour', near(red, [0.40, 0.08, 0.05], 0.03), fmt(red));
    const g1 = mean(r, 0.70, 0.72, 0.4, 0.6)[1], g2 = mean(r, 0.83, 0.85, 0.4, 0.6)[1], g3 = mean(r, 0.96, 0.98, 0.4, 0.6)[1];
    check('raw: a linear ramp stays linear (no gamma, no auto-brightening)',
      g1 < g2 && g2 < g3 && Math.abs((g2 - g1) - (g3 - g2)) < 0.03 && g3 < 0.95, `${g1.toFixed(3)} ${g2.toFixed(3)} ${g3.toFixed(3)}`);

    // half size
    const rh = await rawJob({ path: dng, half: true, prio: 0 }).promise;
    check('raw: half-size decode halves the frame', rh.w === 192 && rh.h === 128, `${rh.w}×${rh.h}`);

    // a file that isn't a raw is turned down with a clear message
    let msg = '';
    try { await rawJob({ path: FIXDIR + 'rocket.png', half: false, prio: 5 }).promise; msg = 'decoded'; } catch (e) { msg = e.message; }
    check('raw: a non-raw file is reported as such', /not a raw image/.test(msg), msg);

    // many at once, through the app's queue and the background passes together,
    // all inside one memory budget
    let peak = 0;
    const iv = setInterval(() => { peak = Math.max(peak, GATE.used); }, 5);
    const jobs = [];
    for (let i = 0; i < 8; i++) jobs.push(rawJob({ path: dng, half: i % 2 === 1, prio: i ? 5 : 0 }).promise.then(x => x.w, e => 'FAIL ' + e.message));
    for (let i = 0; i < 4; i++) jobs.push(decodeRawDetached(dng, 3 + i).then(x => x.w, e => 'FAIL ' + e.message));
    const got = await Promise.all(jobs);
    clearInterval(iv);
    check('raw: twelve decodes started together all finish', got.every(v => v === 384 || v === 192), got.join(' '));
    check('raw: they never go past the memory budget', peak <= GATE.cap + 1 + 1e-6, `peak ${peak.toFixed(2)} of ${GATE.cap}`);
    check('raw: the budget is all given back afterwards', GATE.used === 0 && GATE.waiting.length === 0 && RAW.running.size === 0, `used ${GATE.used} waiting ${GATE.waiting.length} running ${RAW.running.size}`);

    // a cancelled background decode gives its place back
    const p = decodeRawDetached(dng, 9); p.cancel();
    let c = ''; try { await p; } catch (e) { c = e.message; }
    check('raw: a cancelled decode stops and frees its share', c === 'cancelled' && GATE.used === 0, `${c} used ${GATE.used}`);

    // Export for Lightroom: a raw goes out with a sidecar, a photo without a raw as a linear DNG
    {
      const dngRaw = await rawJob({ path: dng, half: false, prio: 0 }).promise;
      const im = imageFromLinear('lr', dngRaw.w, dngRaw.h, dngRaw.rgba, {});
      im.linear = true;
      const q = readLinearRGB(im);
      const bytes = DNGWRITE.linearDng({ w: im.w, h: im.h, rgb: q.rgb, headroomStops: q.headroomStops, xmp: LREXPORT.photoXmp(Object.assign(defaults(), { exposure: 0.5 }), {}).text });
      if (!window.RAWDEC) await loadScript('rawdecode.js');
      const back = await RAWDEC.decode(bytes, { half: false, maxTex: 16384 }, loadScript);
      const mean = (r, x0, x1) => { const t = [0, 0, 0]; let n = 0; for (let y = 50; y < 200; y++) for (let x = Math.round(x0 * r.w); x < x1 * r.w; x++) { for (let c = 0; c < 3; c++) t[c] += h2f(r.rgba[(y * r.w + x) * 4 + c]); n++; } return t.map(v => v / n); };
      const g = mean(back, .06, .27), rd = mean(back, .4, .6);
      // one stop of headroom is stored; LibRaw ignores BaselineExposure, so values read back halved
      check('Export for Lightroom: a linear DNG decodes to the same pixels', back.w === 384 && back.h === 256 && near(g.map(v => v * 2), [0.18, 0.18, 0.18], 0.01) && near(rd.map(v => v * 2), [0.40, 0.08, 0.05], 0.015), `grey ${fmt(g.map(v => v * 2))}, red ${fmt(rd.map(v => v * 2))}`);
      const x = PRESETIO.parseXmp(PRESETIO.xmpFromBinary(bytes));
      check('Export for Lightroom: the edits ride inside the DNG', x && x.Exposure2012 === '+0.5', x && x.Exposure2012);
      gl.deleteTexture(im.tex);
    }

    for (const s of (typeof SAMPLES !== 'undefined' ? SAMPLES : [])) {
      const t0 = performance.now();
      try {
        const x = await rawJob({ path: s, half: false, prio: 0 }).promise;
        check('raw sample: ' + s.split(/[\\/]/).pop(), x.w > 1000 && x.h > 1000, `${x.w}×${x.h} ${x.meta.camera} in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
      } catch (e) { check('raw sample: ' + s.split(/[\\/]/).pop(), false, e.message); }
    }
  } catch (e) {
    check('raw checks ran to the end', false, e && e.stack ? e.stack.slice(0, 300) : String(e));
  }
  console.error = origErr;
  return { results, errors };
})()
