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
  // strength along the ramp (display levels at a given linear input), so the sliders do as much as Lightroom's
  {
    const at = (px, lin) => { const x = Math.round(Math.log(lin / 0.001) / Math.log(4000) * (W - 1)); return L(px, (32 * W + x) * 4); };
    const r0 = render(), rs = render({ shadows: 1 }), rb = render({ blacks: -1 }), rB = render({ blacks: 1 }), rsn = render({ shadows: -1 });
    const t = lin => `${at(r0, lin).toFixed(0)}`;
    check('Shadows +100 lifts a tone two stops under grey by about a stop', at(rs, 0.045) > at(r0, 0.045) * 1.3 && at(rs, 0.0225) > at(r0, 0.0225) * 1.6,
      `${t(0.0225)}→${at(rs, 0.0225).toFixed(0)}, ${t(0.045)}→${at(rs, 0.045).toFixed(0)}`);
    check('Shadows +100 barely moves middle grey', Math.abs(at(rs, 0.18) - at(r0, 0.18)) < 12, `${t(0.18)}→${at(rs, 0.18).toFixed(0)}`);
    check('Shadows -100 darkens the lower midtones', at(rsn, 0.045) < at(r0, 0.045) - 8, `${t(0.045)}→${at(rsn, 0.045).toFixed(0)}`);
    check('Blacks -100 sinks the darkest tones toward black', at(rb, 0.01) < at(r0, 0.01) * 0.45 && at(rb, 0.0225) < at(r0, 0.0225) - 8,
      `${t(0.01)}→${at(rb, 0.01).toFixed(0)}, ${t(0.0225)}→${at(rb, 0.0225).toFixed(0)}`);
    check('Blacks +100 lifts the darkest tones', at(rB, 0.003) > at(r0, 0.003) + 15, `${t(0.003)}→${at(rB, 0.003).toFixed(0)}`);
    check('Blacks leaves middle grey alone', Math.abs(at(rb, 0.18) - at(r0, 0.18)) < 2 && Math.abs(at(rB, 0.18) - at(r0, 0.18)) < 2);
  }

  // no tone inversion along the ramp, even with everything at an extreme
  for (const set of [{ highlights: -1, whites: -1 }, { highlights: -1, shadows: 1, whites: -1, blacks: -1, clarity: 0.5 }, { highlights: 1, whites: 1, shadows: -1, blacks: 1 }]) {
    p = render(set);
    let prev = -1, worst = 0;
    for (let x = 4; x < W - 4; x++) { const v = L(p, (32 * W + x) * 4); worst = Math.min(worst, v - prev); prev = Math.max(prev, v); }
    check('Ramp stays in order with ' + JSON.stringify(set), worst > -3, 'largest step back ' + worst.toFixed(1) + ' levels');
  }

  // a mask's colour mixer: only the chosen colour, only inside the mask
  {
    const CW = 128, CH = 64, hb = new Uint16Array(CW * CH * 4), one = toHalf(1);
    for (let y = 0; y < CH; y++) for (let x = 0; x < CW; x++) {
      const q = (y * CW + x) * 4, blue = y < CH / 2, c = blue ? [0.03, 0.08, 0.45] : [0.45, 0.05, 0.03];
      for (let k = 0; k < 3; k++) hb[q + k] = toHalf(c[k]); hb[q + 3] = one;
    }
    const cim = imageFromLinear('mixer', CW, CH, hb, {});
    const rd = st => {
      cim.s = Object.assign(defaults(), st);
      const R = develop(cim, CW, CH, [1, 1], [.5, .5], true), px = new Uint8Array(CW * CH * 4);
      gl.bindFramebuffer(gl.FRAMEBUFFER, R.out.fb); gl.readPixels(0, 0, CW, CH, gl.RGBA, gl.UNSIGNED_BYTE, px); freeExport();
      // the export target keeps the picture's row order: blue (the top half) is in the first rows
      const at = (x0, x1, blue) => { const s = [0, 0, 0]; let n = 0; for (let y = blue ? 4 : CH * .6; y < (blue ? CH * .4 : CH - 4); y++) for (let x = x0; x < x1; x++) { const i = (Math.floor(y) * CW + x) * 4; s[0] += px[i]; s[1] += px[i + 1]; s[2] += px[i + 2]; n++; } return s.map(v => v / n); };
      return { blueIn: at(8, 48, true), blueOut: at(80, 120, true), redIn: at(8, 48, false) };
    };
    const lin = Object.assign(MASKMODEL.newComp('linear', 'add', { x0: .62, y0: .5, x1: .5, y1: .5 }), { space: 'src' });   // the left half
    const L0 = rd({});
    const mk = adj => ({ masks: [MASKMODEL.newMask('mix', [lin], Object.assign(defMaskAdj(), adj))] });
    const dark = rd(mk({ mixL: [0, 0, 0, 0, 0, -100, 0, 0] }));
    const lumY = c => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    check('Mask color mixer: Blue luminance darkens blue inside the mask', lumY(dark.blueIn) < lumY(L0.blueIn) - 8, `${lumY(L0.blueIn).toFixed(0)} -> ${lumY(dark.blueIn).toFixed(0)}`);
    check('...and leaves blue outside the mask, and red inside it, alone', Math.abs(lumY(dark.blueOut) - lumY(L0.blueOut)) < 2 && Math.abs(lumY(dark.redIn) - lumY(L0.redIn)) < 2,
      `blue outside ${lumY(L0.blueOut).toFixed(0)} -> ${lumY(dark.blueOut).toFixed(0)}, red inside ${lumY(L0.redIn).toFixed(0)} -> ${lumY(dark.redIn).toFixed(0)}`);
    const grey = rd(mk({ mixS: [-100, 0, 0, 0, 0, 0, 0, 0] }));
    const sat = c => (Math.max(...c) - Math.min(...c)) / Math.max(1, Math.max(...c));
    check('Mask color mixer: Red saturation -100 greys red inside the mask', sat(grey.redIn) < sat(L0.redIn) * 0.4 && Math.abs(sat(grey.blueIn) - sat(L0.blueIn)) < 0.05, `${sat(L0.redIn).toFixed(2)} -> ${sat(grey.redIn).toFixed(2)}`);
    const glob = rd({ hslL: [0, 0, 0, 0, 0, -100, 0, 0] });
    check('Global color mixer still darkens blue everywhere', lumY(glob.blueOut) < lumY(L0.blueOut) - 8 && Math.abs(lumY(glob.blueIn) - lumY(dark.blueIn)) < 4);
    gl.deleteTexture(cim.tex);
  }

  // zoomed out, a frame of fine detail averages instead of aliasing (fit view of a 24 MP photo)
  {
    const BW = 2400, BH = 1600, hb = new Uint16Array(BW * BH * 4), one = toHalf(1), lo = toHalf(0.02), hi = toHalf(0.5);
    for (let y = 0; y < BH; y++) for (let x = 0; x < BW; x++) { const q = (y * BW + x) * 4, v = ((x + y) & 1) ? hi : lo; hb[q] = hb[q + 1] = hb[q + 2] = v; hb[q + 3] = one; }
    const big = imageFromLinear('fine', BW, BH, hb, {});
    const sw = 240, sh = 160, px = new Uint8Array(sw * sh * 4);
    big.s = defaults();
    let R = develop(big, sw, sh, [1, 1], [.5, .5], true);
    gl.bindFramebuffer(gl.FRAMEBUFFER, R.out.fb); gl.readPixels(0, 0, sw, sh, gl.RGBA, gl.UNSIGNED_BYTE, px); freeExport();
    let s1 = 0, s2 = 0, n = 0;
    for (let i = 0; i < sw * sh; i++) { const v = px[i * 4 + 1]; s1 += v; s2 += v * v; n++; }
    const sd = Math.sqrt(Math.max(0, s2 / n - (s1 / n) ** 2));
    check('Zoomed out, fine detail is averaged rather than aliased', sd < 6, `sd ${sd.toFixed(1)} levels around ${(s1 / n).toFixed(0)}`);
    const lo2 = makeHalfTex(big.tex, BW, BH);
    check('A full-size-only photo gets a half-size copy', lo2 && lo2.w === 1200 && lo2.h === 800);
    if (lo2) gl.deleteTexture(lo2.tex);
    gl.deleteTexture(big.tex);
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

  // local adjustments (Phase 5): per-pixel parameters
  {
    selectImage(A.imgs.indexOf(im)); await sleep(50);
    const R = MASKMODEL;
    const full = () => Object.assign(R.newComp('linear', 'add', { x0: 0, y0: -1, x1: 0, y1: -0.5 }), { space: 'src' });   // covers everything
    const mask = (adj, amount) => { const m = R.newMask('m', [full()], Object.assign(defMaskAdj(), adj)); if (amount !== undefined) m.amount = amount; return m; };
    const mean = (px, k) => stats(px, PATCH[k]).mean;
    let a = render({ masks: [mask({ highlights: -1 })] }), g = render({ highlights: -1 });
    check('Local Highlights is the same regional curve as the global slider', Math.abs(mean(a, 'bright') - mean(g, 'bright')) < 3 && stats(a, PATCH.bright).sd > b('bright').sd * 0.6, `local ${mean(a, 'bright').toFixed(1)}, global ${mean(g, 'bright').toFixed(1)}`);
    a = render({ masks: [mask({ shadows: 1 })] }); g = render({ shadows: 1 });
    check('Local Shadows matches the global slider', Math.abs(mean(a, 'dark') - mean(g, 'dark')) < 3, `local ${mean(a, 'dark').toFixed(1)}, global ${mean(g, 'dark').toFixed(1)}`);
    a = render({ masks: [mask({ whites: -1 })] });
    check('Local Whites pulls the top end down', mean(a, 'bright') < b('bright').mean - 5);
    a = render({ masks: [mask({ blacks: -1 })] }); g = render({ blacks: -1 });
    check('Local Blacks deepens the darkest tones, as much as the global slider', mean(a, 'dark') < b('dark').mean * 0.6 && Math.abs(mean(a, 'dark') - mean(g, 'dark')) < 3, `${b('dark').mean.toFixed(1)} -> ${mean(a, 'dark').toFixed(1)} (global ${mean(g, 'dark').toFixed(1)})`);
    a = render({ masks: [mask({ blacks: 1 })] });
    check('Local Blacks +100 lifts a dark area', mean(a, 'dark') > b('dark').mean + 10, `${b('dark').mean.toFixed(1)} -> ${mean(a, 'dark').toFixed(1)}`);
    a = render({ masks: [mask({ clarity: 1 })] });
    check('Local Clarity adds midtone local contrast', stats(a, PATCH.mid).sd > b('mid').sd * 1.1, `sd ${b('mid').sd.toFixed(1)} -> ${stats(a, PATCH.mid).sd.toFixed(1)}`);
    a = render({ masks: [mask({ texture: 1 })] });
    check('Local Texture adds fine detail', stats(a, PATCH.mid).sd > b('mid').sd * 1.05);
    a = render({ masks: [mask({ dehaze: 1 })] });
    check('Local Dehaze clears a hazy area (without blacking it out)', (stats(a, PATCH.hazy).sd > b('hazy').sd * 1.1 || mean(a, 'hazy') < b('hazy').mean - 6) && mean(a, 'hazy') > 40 && mean(a, 'mid') > 20, `mean ${b('hazy').mean.toFixed(1)} -> ${mean(a, 'hazy').toFixed(1)}`);
    g = render({ dehaze: 1 });
    check('Local Dehaze is close to the global one', Math.abs(mean(a, 'hazy') - mean(g, 'hazy')) < 25, `local ${mean(a, 'hazy').toFixed(1)}, global ${mean(g, 'hazy').toFixed(1)}`);
    a = render({ masks: [mask({ sharpness: -1 })] });
    check('Negative Sharpness softens', stats(a, PATCH.mid).sd < b('mid').sd * 0.95);
    a = render({ masks: [mask({ noise: 1 })] });
    check('Noise smooths grain', stats(a, PATCH.mid).sd < b('mid').sd * 0.95, `sd ${b('mid').sd.toFixed(1)} -> ${stats(a, PATCH.mid).sd.toFixed(1)}`);
    // Amount scales every slider; overlapping masks add
    const e1 = render({ masks: [mask({ exposure: 1, clarity: .5 })] });
    a = render({ masks: [mask({ exposure: 2, clarity: 1 }, 50)] });
    check('Amount scales every slider (Amount 50 of +2 EV = +1 EV)', Math.abs(mean(a, 'mid') - mean(e1, 'mid')) < 2 && Math.abs(stats(a, PATCH.mid).sd - stats(e1, PATCH.mid).sd) < 1.5);
    a = render({ masks: [mask({ exposure: .5 }, 200)] });
    const e1b = render({ masks: [mask({ exposure: 1 })] });
    check('Amount goes to 200', Math.abs(mean(a, 'mid') - mean(e1b, 'mid')) < 2);
    a = render({ masks: [mask({ exposure: .5 }), mask({ exposure: .5 })] });
    check('Overlapping masks add up', Math.abs(mean(a, 'mid') - mean(e1b, 'mid')) < 2, `${mean(a, 'mid').toFixed(1)} vs ${mean(e1b, 'mid').toFixed(1)}`);
    // a mask from before 1.12 keeps its old arithmetic
    const old = R.newMask('m', [full()], R.upgradeAdj({ exposure: 1, contrast: 0, highlights: 0, shadows: 0, saturation: 0, temp: 0, tint: 0, texture: 0, nr: 1, sharp: 1 }));
    check('Masks from before 1.12 are marked to keep their arithmetic', old.adj.legacyTone === true);
    a = render({ masks: [old] });
    check('…and still render (+1 EV the old way)', Math.abs(mean(a, 'mid') - mean(e1b, 'mid')) < 3);
    // colour: a small two-tone frame (orange | dark grey)
    const W5 = 64, H5 = 32, h5 = new Uint16Array(W5 * H5 * 4);
    for (let y = 0; y < H5; y++) for (let x = 0; x < W5; x++) {
      const q = (y * W5 + x) * 4, col = x < 32 ? [0.40, 0.16, 0.04] : [0.012, 0.012, 0.012];
      h5[q] = toHalf(col[0]); h5[q + 1] = toHalf(col[1]); h5[q + 2] = toHalf(col[2]); h5[q + 3] = ONE;
    }
    const im5 = imageFromLinear('p5-colour', W5, H5, h5, {});
    const rgbAt = (over, x) => {
      const saved = im5.s; im5.s = Object.assign(defaults(), over || {}); uploadLUT();
      const Rr = develop(im5, W5, H5, [1, 1], [.5, .5], true), px = new Uint8Array(W5 * H5 * 4);
      gl.bindFramebuffer(gl.FRAMEBUFFER, Rr.out.fb); gl.readPixels(0, 0, W5, H5, gl.RGBA, gl.UNSIGNED_BYTE, px);
      im5.s = saved; uploadLUT(); freeExport();
      const i = (16 * W5 + x) * 4; return [px[i], px[i + 1], px[i + 2]];
    };
    const o0 = rgbAt({}, 16), o1 = rgbAt({ masks: [mask({ hue: 180 })] }, 16);
    check('Hue 180 turns orange to its opposite', o0[0] > o0[2] + 40 && o1[2] > o1[0] + 20, `${o0} -> ${o1}`);
    const o2 = rgbAt({ masks: [mask({ saturation: -1 })] }, 16);
    check('Saturation -100 makes it grey', Math.max(...o2) - Math.min(...o2) < 4, String(o2));
    const g0 = rgbAt({}, 48), g1 = rgbAt({ masks: [mask({ shHue: 220, shSat: 100 })] }, 48), o3 = rgbAt({ masks: [mask({ shHue: 220, shSat: 100 })] }, 16);
    check('Local grading tints the shadows', g1[2] > g1[0] + 6 && Math.abs(g0[0] - g0[2]) < 3, `${g0} -> ${g1}`);
    const c1 = rgbAt({ masks: [mask({ colorH: 220, colorS: 100 })] }, 48);
    const lum3 = q => 0.2126 * q[0] + 0.7152 * q[1] + 0.0722 * q[2];
    check('Color tints toward the colour and keeps the brightness', c1[2] > c1[0] + 4 && c1[2] < 120 && Math.abs(lum3(c1) - lum3(g0)) < 8, `${g0} -> ${c1}`);
    // favourites and the slider order are remembered
    const keep = { fav: localStorage.getItem('safelight.maskAdj.fav'), order: localStorage.getItem('safelight.maskAdj.order') };
    ADJUI.save('fav', ['clarity']); ADJUI.save('order', ['dehaze', 'exposure']);
    im.s = Object.assign(defaults(), { masks: [mask({})] }); A.selMask = 0; A.selComp = 0;
    ADJUI.view = 'fav'; rebuildMasks();
    const rows = [...document.querySelectorAll('#maskHost .adjrow')].map(r => r.dataset.k);
    check('Favorites shows only the starred sliders', rows.length === 1 && rows[0] === 'clarity', rows.join(','));
    check('The slider order is remembered', adjOrder()[0] === 'dehaze' && adjOrder()[1] === 'exposure' && adjOrder().length === MASKMODEL.ADJ_SPEC.length);
    ADJUI.view = 'all'; rebuildMasks();
    check('All shows every slider', document.querySelectorAll('#maskHost .adjrow').length === MASKMODEL.ADJ_SPEC.length);
    ['fav', 'order'].forEach(k => { if (keep[k] == null) localStorage.removeItem('safelight.maskAdj.' + k); else localStorage.setItem('safelight.maskAdj.' + k, keep[k]); });
    im.s = defaults(); A.selMask = -1; rebuildMasks();
  }

  // export in tiles (the iPhone app, and very large frames): seamless and the same as one piece
  {
    const W6 = 1200, H6 = 900, h6 = new Uint16Array(W6 * H6 * 4);
    let sd = 11; const rn = () => { sd = (sd * 16807) % 2147483647; return sd / 2147483647; };
    for (let y = 0; y < H6; y++) for (let x = 0; x < W6; x++) {
      const q = (y * W6 + x) * 4, g = 0.02 + 0.6 * Math.pow((x / W6) * (0.4 + 0.6 * y / H6), 1.5) * (1 + 0.15 * (rn() - 0.5)) + (((x >> 5) + (y >> 5)) % 2 ? 0.03 : 0);
      h6[q] = toHalf(g * 1.05); h6[q + 1] = toHalf(g); h6[q + 2] = toHalf(g * 0.9); h6[q + 3] = ONE;
    }
    const im6 = imageFromLinear('tiles', W6, H6, h6, {});
    A.imgs.push(im6); selectImage(A.imgs.length - 1); await sleep(100);
    const R = MASKMODEL;
    const rad = Object.assign(R.newComp('radial', 'add', { cx: .4, cy: .5, rx: .25, ry: .3, ang: 0, feather: 60 }), { space: 'src' });
    im6.s = Object.assign(defaults(), { clarity: .5, dehaze: .4, texture: .4, highlights: -.5, shadows: .4,
      masks: [R.newMask('m', [rad], Object.assign(defMaskAdj(), { exposure: .7, clarity: .6, dehaze: .3 }))] });
    im6.s.masks[0].feather = 40;
    uploadLUT();
    const whole = new Uint8Array(W6 * H6 * 4);
    let Rw = develop(im6, W6, H6, [1, 1], [.5, .5], true);
    gl.bindFramebuffer(gl.FRAMEBUFFER, Rw.out.fb); gl.readPixels(0, 0, W6, H6, gl.RGBA, gl.UNSIGNED_BYTE, whole);
    const tiled = new Uint8Array(W6 * H6 * 4);
    developTiles(im6, W6, H6, 300, tiled);
    freeExport();
    let mx = 0, sum = 0, n = 0, seam = 0;
    for (let i = 0; i < whole.length; i += 4) for (let c = 0; c < 3; c++) { const d = Math.abs(whole[i + c] - tiled[i + c]); mx = Math.max(mx, d); sum += d; n++; }
    // the largest jump across a tile boundary compared with the same spot one pixel inside
    for (let y = 1; y < H6 - 1; y++) for (const x of [300, 600, 900]) {
      const a = (y * W6 + x - 1) * 4, b = (y * W6 + x) * 4;
      seam = Math.max(seam, Math.abs(Math.abs(tiled[a + 1] - tiled[b + 1]) - Math.abs(whole[a + 1] - whole[b + 1])));
    }
    check('A tiled export matches the one-piece render', mx <= 4 && sum / n < 0.6, `max ${mx}, mean ${(sum / n).toFixed(3)} levels`);
    check('Tiles meet without a seam', seam <= 3, `largest extra step ${seam}`);
    A.imgs.splice(A.imgs.indexOf(im6), 1); selectImage(A.imgs.indexOf(im));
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
  check('Old settings are migrated on the way in', SCHEMA.migrateSettings({ exposure: 1 }).v === SCHEMA.SCHEMA_VERSION && SCHEMA.SCHEMA_VERSION === 4);
  check('No WebGL errors', gl.getError() === 0);
  return { results, errors };
})()
