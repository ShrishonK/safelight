/* Runs inside the Safelight window (see main.js). Builds synthetic linear
   frames in memory, so no image files are needed, and measures what each
   control does to the developed pixels. */
(async () => {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const errors = [];
  const origErr = console.error;
  console.error = (...a) => { errors.push(a.map(x => x && x.stack ? x.stack : String(x)).join(' ').slice(0, 300)); origErr(...a); };
  const results = [];
  const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail: detail || '' });
  await sleep(600);

  const W = 256, H = 192, ONE = toHalf(1);
  let seed = 5; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  /* rows 0-63: a ramp from 1/1000 to 4x white; rows 64-191: four textured patches */
  const PATCH = { dark: [0, 64, 64, 128], mid: [64, 64, 128, 128], bright: [128, 64, 192, 128], hazy: [192, 64, 256, 128] };
  function frame(cast) {
    cast = cast || [1, 1, 1];
    const h = new Uint16Array(W * H * 4);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      let v, col = [1, 1, 1];
      if (y < 64) v = 0.001 * Math.pow(4000, x / (W - 1));
      else if (y >= 128) { v = 0.18; col = [1, 1, 1]; if (x >= 96 && x < 160 && y >= 144 && y < 176) v = 0.18; }   // a grey card row
      else {
        const t = (rnd() - 0.5) * 0.25 + ((x >> 3) % 2 ? 0.08 : -0.08);   // fine grain + a coarse pattern
        if (x < 64) v = 0.01 * (1 + t);
        else if (x < 128) v = 0.18 * (1 + t);
        else if (x < 192) v = 0.75 * (1 + t);
        else { v = 0.35 + 0.05 * t; col = [0.95, 1, 1.08]; }               // low contrast under a pale veil
      }
      const q = (y * W + x) * 4;
      for (let c = 0; c < 3; c++) h[q + c] = toHalf(Math.max(0, v * col[c] * cast[c]));
      h[q + 3] = ONE;
    }
    return h;
  }
  const im = imageFromLinear('test-frame', W, H, frame(), {});
  A.imgs.push(im); selectImage(A.imgs.length - 1);
  await sleep(200);

  function render(over) {
    const saved = im.s;
    im.s = Object.assign(defaults(), over || {});
    uploadLUT();
    const R = develop(im, W, H, [1, 1], [.5, .5], true);
    const px = new Uint8Array(W * H * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, R.out.fb);
    gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px);
    im.s = saved; uploadLUT(); freeExport();
    return px;
  }
  const L = (px, i) => 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];
  function stats(px, r) {
    const [x0, y0, x1, y1] = r; let s = 0, s2 = 0, n = 0;
    for (let y = y0 + 2; y < y1 - 2; y++) for (let x = x0 + 2; x < x1 - 2; x++) { const v = L(px, (y * W + x) * 4); s += v; s2 += v * v; n++; }
    const m = s / n; return { mean: m, sd: Math.sqrt(Math.max(0, s2 / n - m * m)) };
  }
  const base = render();
  const b = k => stats(base, PATCH[k]);

  // regional tone
  let p = render({ highlights: -1 });
  check('Highlights -100 darkens bright areas', stats(p, PATCH.bright).mean < b('bright').mean - 12, `${b('bright').mean.toFixed(1)} -> ${stats(p, PATCH.bright).mean.toFixed(1)}`);
  check('Highlights -100 leaves shadows alone', Math.abs(stats(p, PATCH.dark).mean - b('dark').mean) < 2);
  check('Highlights -100 keeps local contrast in the highlights (regional, not a flat curve)', stats(p, PATCH.bright).sd > b('bright').sd * 0.6, `sd ${b('bright').sd.toFixed(1)} -> ${stats(p, PATCH.bright).sd.toFixed(1)}`);
  p = render({ shadows: 1 });
  check('Shadows +100 lifts dark areas', stats(p, PATCH.dark).mean > b('dark').mean + 8, `${b('dark').mean.toFixed(1)} -> ${stats(p, PATCH.dark).mean.toFixed(1)}`);
  check('Shadows +100 leaves highlights alone', Math.abs(stats(p, PATCH.bright).mean - b('bright').mean) < 4);
  p = render({ whites: -1 }); check('Whites -100 pulls the top end down', stats(p, PATCH.bright).mean < b('bright').mean - 5);
  p = render({ blacks: -1 }); check('Blacks -100 deepens the darkest tones', stats(p, PATCH.dark).mean < b('dark').mean - 2);

  // no tone inversion along the ramp, even with everything at an extreme
  for (const set of [{ highlights: -1, whites: -1 }, { highlights: -1, shadows: 1, whites: -1, blacks: -1, clarity: 0.5 }, { highlights: 1, whites: 1, shadows: -1, blacks: 1 }]) {
    p = render(set);
    let prev = -1, worst = 0;
    for (let x = 4; x < W - 4; x++) { const v = L(p, (32 * W + x) * 4); worst = Math.min(worst, v - prev); prev = Math.max(prev, v); }
    check('Ramp stays in order with ' + JSON.stringify(set), worst > -3, 'largest step back ' + worst.toFixed(1) + ' levels');
  }

  // presence
  p = render({ clarity: 1 }); const pc = render({ clarity: -1 });
  check('Clarity +100 adds midtone local contrast', stats(p, PATCH.mid).sd > b('mid').sd * 1.1, `sd ${b('mid').sd.toFixed(1)} -> ${stats(p, PATCH.mid).sd.toFixed(1)}`);
  check('Clarity -100 softens it', stats(pc, PATCH.mid).sd < b('mid').sd * 0.95, `sd -> ${stats(pc, PATCH.mid).sd.toFixed(1)}`);
  p = render({ texture: 1 }); check('Texture +100 adds fine detail', stats(p, PATCH.mid).sd > b('mid').sd * 1.05);
  p = render({ dehaze: 1 }); check('Dehaze +100 adds contrast to a hazy area', stats(p, PATCH.hazy).sd > b('hazy').sd * 1.15 || stats(p, PATCH.hazy).mean < b('hazy').mean - 8, `mean ${b('hazy').mean.toFixed(1)} -> ${stats(p, PATCH.hazy).mean.toFixed(1)}`);
  p = render({ dehaze: -1 }); check('Dehaze -100 adds haze', stats(p, PATCH.dark).mean > b('dark').mean + 3);

  // profiles
  const chroma = px => { let s = 0; for (let i = 0; i < px.length; i += 4) s += Math.max(px[i], px[i + 1], px[i + 2]) - Math.min(px[i], px[i + 1], px[i + 2]); return s / (px.length / 4); };
  const tinted = imageFromLinear('tinted', W, H, frame([1.3, 1, 0.7]), {});
  A.imgs.push(tinted); selectImage(A.imgs.length - 1); await sleep(100);
  const rimg = (over) => { const s0 = tinted.s; tinted.s = Object.assign(defaults(), over); uploadLUT(); const R = develop(tinted, W, H, [1, 1], [.5, .5], true); const px = new Uint8Array(W * H * 4); gl.bindFramebuffer(gl.FRAMEBUFFER, R.out.fb); gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px); tinted.s = s0; uploadLUT(); freeExport(); return px; };
  const std = rimg({});
  check('Monochrome profile has no colour', chroma(rimg({ profile: { id: 'sl-mono', amount: 100 } })) < 0.5);
  check('Vivid profile adds colour', chroma(rimg({ profile: { id: 'sl-vivid', amount: 100 } })) > chroma(std) * 1.05);
  const zero = rimg({ profile: { id: 'sl-vivid', amount: 0 } });
  let diff = 0; for (let i = 0; i < zero.length; i++) diff = Math.max(diff, Math.abs(zero[i] - std[i]));
  check('Profile Amount 0 is the same as no profile', diff <= 1, 'max difference ' + diff);
  check('Profile Amount 200 goes further than 100', chroma(rimg({ profile: { id: 'sl-vivid', amount: 200 } })) > chroma(rimg({ profile: { id: 'sl-vivid', amount: 100 } })));

  // white balance: the eyedropper makes the grey card grey
  const r = wbPickAt(128 / W, 160 / H);
  const after = rimg({ temp: r ? r.temp : 0, tint: r ? r.tint : 0 });
  const i = (160 * W + 128) * 4, spread = Math.max(after[i], after[i + 1], after[i + 2]) - Math.min(after[i], after[i + 1], after[i + 2]);
  check('Eyedropper on a grey card under a warm cast makes it neutral', r && spread <= 3, `rgb ${after[i]},${after[i + 1]},${after[i + 2]}`);
  const au = wbAuto();
  check('Auto white balance cools a warm cast', au && au.temp < -10, au ? `temp ${au.temp}, tint ${au.tint}` : 'no result');

  // one undo step per slider drag
  const basic = [...document.querySelectorAll('#insp > .sect > h3')].find(h => h.textContent.startsWith('Basic')).parentElement;
  const row = l => [...basic.querySelectorAll('.row label')].find(x => x.textContent === l).parentElement;
  renderNow(true);
  await sleep(150);                                  // let any queued commit (from Auto above) land first
  const h0 = IM().hist.length;
  const rng = row('Clarity').nextElementSibling.querySelector('input');
  for (let k = 1; k <= 8; k++) { rng.value = String(k / 16); rng.dispatchEvent(new Event('input')); await sleep(25); }
  rng.dispatchEvent(new Event('change')); await sleep(150);
  check('A slider drag is one undo step', IM().hist.length - h0 === 1, `${IM().hist.length - h0} steps`);
  check('Tone sliders show -100..+100', row('Clarity').querySelector('.val').value === '+50', row('Clarity').querySelector('.val').value);

  // masks (Phase 2): coverage from layers, combined by components
  {
    selectImage(A.imgs.indexOf(im)); await sleep(50);
    const R = MASKMODEL;
    const radial = (o) => Object.assign(R.newComp('radial'), { space: 'src' }, { p: Object.assign({ cx: .5, cy: .5, rx: .2, ry: .2 * W / H, ang: 0, feather: 10 }, o || {}) });
    const ctr = [128, 96], edge = [20, 96];               // the frame's centre, and a point well outside the circle
    const at = (px, q) => L(px, (q[1] * W + q[0]) * 4);
    const plain = render();
    let px = render({ masks: [R.newMask('m', [radial()], Object.assign(defMaskAdj(), { exposure: 2 }))] });
    check('A radial mask brightens inside and leaves outside alone', at(px, ctr) > at(plain, ctr) + 20 && Math.abs(at(px, edge) - at(plain, edge)) < 2, `${at(plain, ctr).toFixed(0)} -> ${at(px, ctr).toFixed(0)}`);
    const sub = R.newMask('m', [radial(), Object.assign(radial({ rx: .1, ry: .1 * W / H }), { op: 'sub' })], Object.assign(defMaskAdj(), { exposure: 2 }));
    px = render({ masks: [sub] });
    check('Subtracting a smaller circle leaves a hole in the middle', Math.abs(at(px, ctr) - at(plain, ctr)) < 3, `${at(plain, ctr).toFixed(0)} vs ${at(px, ctr).toFixed(0)}`);
    const midp = [100, 96];                                // a midtone patch inside the circle: room to brighten
    const half = R.newMask('m', [radial()], Object.assign(defMaskAdj(), { exposure: 1 })); half.amount = 50;
    const full = render({ masks: [R.newMask('m', [radial()], Object.assign(defMaskAdj(), { exposure: 1 }))] });
    px = render({ masks: [half] });
    check('Amount 50 sits between none and full', at(px, midp) > at(plain, midp) + 5 && at(px, midp) < at(full, midp) - 5, `none ${at(plain, midp).toFixed(0)}, half ${at(px, midp).toFixed(0)}, full ${at(full, midp).toFixed(0)}`);
    const hidden = R.newMask('m', [radial()], Object.assign(defMaskAdj(), { exposure: 2 })); hidden.visible = false;
    px = render({ masks: [hidden] });
    check('A hidden mask does nothing', Math.abs(at(px, ctr) - at(plain, ctr)) < 2);
    // a reference: mask B = everything minus mask A
    const a = R.newMask('a', [radial()], defMaskAdj()); a.helper = true;
    const b = R.newMask('b', [R.newComp('linear', 'add', { x0: 0, y0: -1, x1: 0, y1: -0.5 }), R.newComp('ref', 'sub', { mask: a.id })], Object.assign(defMaskAdj(), { exposure: -2 }));
    b.comps[0].space = 'src';
    px = render({ masks: [a, b] });
    check('Another mask can be subtracted (sky minus subject)', Math.abs(at(px, ctr) - at(plain, ctr)) < 3 && at(px, edge) < at(plain, edge) - 3);
    // adjustments alone never redraw a mask's layer
    const one = R.newMask('m', [radial()], Object.assign(defMaskAdj(), { exposure: 1 }));
    im.s = Object.assign(defaults(), { masks: [one] }); uploadLUT();
    develop(im, W, H, [1, 1], [.5, .5], false, 'z');
    one.adj.exposure = 1.5; one.amount = 60;
    develop(im, W, H, [1, 1], [.5, .5], false, 'z');
    check('Changing a mask\'s adjustments or Amount does not redraw its layer', MGPU.lastRedrawn === false);
    one.comps[0].p.rx = .3;
    develop(im, W, H, [1, 1], [.5, .5], false, 'z');
    check('Changing its shape does', MGPU.lastRedrawn === true);
    im.s = defaults();
  }

  // manual mask tools (Phase 3), on a red | blue frame
  {
    const W3 = 200, H3 = 100, h3 = new Uint16Array(W3 * H3 * 4);
    for (let y = 0; y < H3; y++) for (let x = 0; x < W3; x++) {
      const q = (y * W3 + x) * 4, c = x < 100 ? [0.25, 0.03, 0.02] : [0.35, 0.55, 0.85];
      h3[q] = toHalf(c[0]); h3[q + 1] = toHalf(c[1]); h3[q + 2] = toHalf(c[2]); h3[q + 3] = ONE;
    }
    const im3 = imageFromLinear('p3-frame', W3, H3, h3, {});
    A.imgs.push(im3); selectImage(A.imgs.length - 1); await sleep(150);
    const cov = (fx, fy) => { renderNow(true); const V = viewInfo(); return readMaskAt('', 0, V.vw * ((fx - V.VO[0]) / V.VS[0] + .5), V.vh * ((fy - V.VO[1]) / V.VS[1] + .5)); };
    const stroke = (c, x0, x1, step) => { brushBegin(c, [x0, .5]); for (let x = x0; x <= x1; x += step) brushTo([x, .5]); brushEnd(); };
    addMask('brush'); let c = selComp();
    c.p.brush = { size: 8, feather: 30, flow: 100, density: 100 };
    stroke(c, .3, .7, .02);
    check('A brush stroke paints where it goes and nowhere else', cov(.5, .5) > .95 && cov(.5, .1) < .05);
    check('Strokes are stored as data, not pixels', c.p.strokes.length === 1 && typeof c.p.strokes[0].d === 'string');
    c.p.strokes = []; c.p.brush.density = 40; stroke(c, .3, .7, .01);
    check('Density caps how far a stroke builds up', Math.abs(cov(.5, .5) - .4) < .05, cov(.5, .5).toFixed(2));
    c.p.strokes = []; c.p.brush = { size: 8, feather: 30, flow: 30, density: 100 };
    brushBegin(c, [.5, .5]); brushEnd(); const one = cov(.5, .5);
    stroke(c, .45, .55, .002);
    check('Flow builds up with overlapping dabs', Math.abs(one - .3) < .05 && cov(.5, .5) > .85, `${one.toFixed(2)} -> ${cov(.5, .5).toFixed(2)}`);
    c.p.brush = { size: 4, feather: 10, flow: 100, density: 100, erase: true };
    brushBegin(c, [.5, .5]); brushEnd();
    check('The eraser removes paint', cov(.5, .5) < .05);
    const n0 = c.p.strokes.length; renderNow(true); await sleep(50); undo(-1);
    check('Undo takes back one whole stroke', selComp().p.strokes.length === n0 - 1);
    S().masks = []; addMask('brush'); c = selComp();
    c.p.brush = { size: 20, feather: 20, flow: 100, density: 100, auto: true };
    brushBegin(c, [.42, .5]); brushTo([.45, .5]); brushEnd();
    check('Auto Mask stops at an edge', cov(.47, .5) > .9 && cov(.53, .5) < .1, `${cov(.47, .5).toFixed(2)} / ${cov(.53, .5).toFixed(2)}`);
    S().masks = []; addMask('color'); c = selComp();
    colorSample(c, [.75, .5], 'set');
    check('A colour sample selects that colour only', cov(.8, .5) > .9 && cov(.2, .5) < .1);
    colorSample(c, [.25, .5], 'add');
    check('Shift-click adds a second colour', c.p.samples.length === 2 && cov(.2, .5) > .9);
    colorSample(c, [.76, .5], 'remove');
    check('Alt-click removes the nearest sample', c.p.samples.length === 1 && cov(.8, .5) < .1);
    S().masks = []; addMask('lum'); c = selComp();
    maskPointerDownMore({ altKey: false, shiftKey: false }, viewInfo(), [.8, .5], selMask(), c); A.drag = null;
    check('Clicking with Luminance Range centres the range on that tone', cov(.8, .5) > .9 && cov(.2, .5) < .1, `${c.p.lo}-${c.p.hi}`);
    S().masks = [];
    const b = ensureBitmap(im3, 'depth', 'src', 200, 100);
    const gr = b.ctx.createLinearGradient(0, 0, 200, 0); gr.addColorStop(0, '#fff'); gr.addColorStop(1, '#000');
    b.ctx.fillStyle = gr; b.ctx.fillRect(0, 0, 200, 100); touchBitmap(im3, 'depth');
    addMask('depth'); c = selComp(); c.p.lo = 0; c.p.hi = .3;
    check('Depth Range picks the near part of a depth map', cov(.1, .5) > .9 && cov(.9, .5) < .1);
    S().masks = [];
    selectImage(A.imgs.indexOf(im)); await sleep(50);
  }

  // schema
  check('Old settings are migrated on the way in', SCHEMA.migrateSettings({ exposure: 1 }).v === 3);
  check('No WebGL errors', gl.getError() === 0);
  return { results, errors };
})()
