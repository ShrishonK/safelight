/* ============================================================
   wb.js — white balance: As Shot, Auto, and the eyedropper
   ------------------------------------------------------------
   Temperature and Tint stay relative to the camera's own white
   balance (0 / 0 = As Shot), so presets and old edits keep their
   meaning. Auto and the eyedropper both work the same way: find
   the colour that should be neutral, then solve for the Temp and
   Tint that make it grey through the same gains the shader uses.

   The maths (solveWB, autoNeutral) is plain JS and runs under Node
   for the tests; the panel and the eyedropper need the page.
   ============================================================ */
'use strict';

(function (root) {
  /* must match wbGain() in the shaders and wbGainJS() in tone.js */
  function gains(tp, tn) {
    tp /= 100; tn /= 100;
    return [1 + tp * 0.42 + tn * 0.06, 1 - tn * 0.34 - Math.abs(tp) * 0.015, 1 - tp * 0.42 + tn * 0.06];
  }
  function cost(rgb, t, n) {
    const g = gains(t, n);
    if (g[0] <= 0 || g[1] <= 0 || g[2] <= 0) return Infinity;
    const r = Math.log(g[0] * rgb[0]), gg = Math.log(g[1] * rgb[1]), b = Math.log(g[2] * rgb[2]);
    return (r - gg) ** 2 + (b - gg) ** 2;
  }
  /* temp/tint (each -100..100) that turn rgb grey; also how close it got */
  function solveWB(rgb) {
    const c = rgb.map(x => Math.max(x, 1e-5));
    let best = [0, 0], bc = cost(c, 0, 0);
    for (let t = -100; t <= 100; t += 4) for (let n = -100; n <= 100; n += 4) {
      const k = cost(c, t, n); if (k < bc) { bc = k; best = [t, n]; }
    }
    for (const step of [2, 1, 0.5, 0.25]) {
      let moved = true;
      while (moved) {
        moved = false;
        for (const [dt, dn] of [[step, 0], [-step, 0], [0, step], [0, -step], [step, step], [-step, -step], [step, -step], [-step, step]]) {
          const t = Math.max(-100, Math.min(100, best[0] + dt)), n = Math.max(-100, Math.min(100, best[1] + dn));
          const k = cost(c, t, n); if (k < bc - 1e-12) { bc = k; best = [t, n]; moved = true; }
        }
      }
    }
    return { temp: Math.round(best[0] * 2) / 2, tint: Math.round(best[1] * 2) / 2, residual: Math.sqrt(bc) };
  }

  /* The colour that should be neutral, from a small linear frame (RGBA floats).
     Two estimates, combined:
       grey edge  — the colour of the differences across edges (Minkowski p=6).
                    Edges between surfaces mostly differ in brightness, not hue,
                    so this holds up on scenes that are warm or green overall.
       grey world — a log-space average of well-exposed, less saturated pixels.
     Clipped pixels are left out of both. With no W/H only grey world is used. */
  function autoNeutral(px, W, H) {
    const world = greyWorld(px);
    if (!W || !H) return world;
    const edge = greyEdge(px, W, H);
    if (!edge) return world;
    if (!world) return edge;
    // geometric blend, mostly edges. Grey world only gets a say when it roughly
    // agrees: on a scene that really is warm or green overall it is just wrong.
    // Then eased 10% toward the camera's own balance, usually close and never wild.
    const le = [0, 1, 2].map(c => Math.log(edge[c] / (edge[1] || 1)));
    const lw = [0, 1, 2].map(c => Math.log(world[c] / (world[1] || 1)));
    const dist = Math.hypot(le[0] - lw[0], le[2] - lw[2]);
    const ww = 0.15 * Math.exp(-((dist / 0.25) ** 2));
    return [0, 1, 2].map(c => Math.exp(0.9 * ((1 - ww) * le[c] + ww * lw[c])));
  }

  function greyEdge(px, W, H) {
    let mx = 0;
    for (let i = 0; i < W * H; i++) mx = Math.max(mx, px[i * 4], px[i * 4 + 1], px[i * 4 + 2]);
    const clip = 0.97 * Math.max(mx, 1);
    const P = 6, acc = [0, 0, 0];
    let n = 0;
    const at = (x, y, c) => px[(y * W + x) * 4 + c];
    for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
      let bad = false;
      for (const [dx, dy] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const i = ((y + dy) * W + x + dx) * 4;
        if (px[i] >= clip || px[i + 1] >= clip || px[i + 2] >= clip) { bad = true; break; }
      }
      if (bad) continue;
      for (let c = 0; c < 3; c++) {
        const gx = at(x + 1, y, c) - at(x - 1, y, c), gy = at(x, y + 1, c) - at(x, y - 1, c);
        acc[c] += Math.pow(Math.sqrt(gx * gx + gy * gy), P);
      }
      n++;
    }
    if (n < 50 || acc.some(v => !(v > 0))) return null;
    return acc.map(v => Math.pow(v / n, 1 / P));
  }

  function greyWorld(px) {
    const n = px.length / 4, lum = new Float32Array(n);
    let mx = 0;
    for (let i = 0; i < n; i++) { const l = 0.2126 * px[i * 4] + 0.7152 * px[i * 4 + 1] + 0.0722 * px[i * 4 + 2]; lum[i] = l; if (l > mx) mx = l; }
    const sorted = Array.from(lum).sort((a, b) => a - b);
    const lo = sorted[Math.floor(n * 0.05)], hi = sorted[Math.floor(n * 0.985)];
    let sw = 0; const acc = [0, 0, 0];
    for (let i = 0; i < n; i++) {
      const r = px[i * 4], g = px[i * 4 + 1], b = px[i * 4 + 2], l = lum[i];
      if (l <= lo || l >= hi || l <= 1e-5) continue;
      if (Math.max(r, g, b) > 0.97 * Math.max(mx, 1)) continue;          // clipped channels lie about colour
      const m = Math.max(r, g, b), sat = m > 0 ? (m - Math.min(r, g, b)) / m : 0;
      const w = Math.sqrt(l / hi) * (1 - Math.min(0.9, sat));
      if (w <= 0) continue;
      acc[0] += w * Math.log(Math.max(r, 1e-5)); acc[1] += w * Math.log(Math.max(g, 1e-5)); acc[2] += w * Math.log(Math.max(b, 1e-5));
      sw += w;
    }
    if (sw <= 0) return null;
    return acc.map(x => Math.exp(x / sw));
  }

  const api = { gains, solveWB, autoNeutral, greyEdge, greyWorld };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.WBMATH = api;
})(typeof window !== 'undefined' ? window : globalThis);

if (typeof document !== 'undefined') {
  const WB = { pick: false, chips: {} };

  /* the frame as pass 1 sees it, but with no white balance or exposure: a float readback */
  function wbNeutralRender(im, W, H, VS_, VO_) {
    const G = geom(im.s, im.w, im.h);
    const f = (TONE.f32 ? fbo32 : (n, w, h) => fbo(n, w, h, true))('wbprobe', W, H);
    const u = use(PROG.base);
    bindTarget(f);
    gl.uniform1i(u.uSrc, tex(0, im.tex));
    gl.uniform2f(u.uSrcSize, im.w, im.h);
    gl.uniform2f(u.uOutSize, G.outW, G.outH);
    gl.uniform2f(u.uVS, VS_[0], VS_[1]); gl.uniform2f(u.uVO, VO_[0], VO_[1]);
    gl.uniform2f(u.uCenter, G.cx, G.cy);
    gl.uniformMatrix2fv(u.uM, false, new Float32Array([G.inv[0], G.inv[2], G.inv[1], G.inv[3]]));
    gl.uniform1f(u.uSrcLinear, im.linear ? 1 : 0);
    gl.uniform1f(u.uTemp, 0); gl.uniform1f(u.uTint, 0); gl.uniform1f(u.uExp, 0);
    draw();
    const px = new Float32Array(W * H * 4);
    gl.readPixels(0, 0, W, H, gl.RGBA, gl.FLOAT, px);
    return px;
  }

  function applyWB(temp, tint, mode) {
    const s = S();
    s.temp = temp; s.tint = tint; s.wbMode = mode;
    syncAll(); requestRender(true);
  }

  function wbAsShot() { if (A.cur < 0) return; applyWB(0, 0, 'asShot'); toast('White balance: as shot'); }

  function wbAuto() {
    const im = IM(); if (!im || !im.tex) return;
    const G = geom(im.s, im.w, im.h);
    const W = 160, H = Math.max(8, Math.round(160 * G.outH / G.outW));
    const px = wbNeutralRender(im, W, H, [1, 1], [.5, .5]);
    const rgb = WBMATH.autoNeutral(px, W, H);
    if (!rgb) { toast('Not enough well-exposed area to judge white balance'); return; }
    const r = WBMATH.solveWB(rgb);
    applyWB(r.temp, r.tint, 'auto');
    toast(`Auto white balance: ${fmtSigned(r.temp)} temp, ${fmtSigned(r.tint)} tint`);
    return r;
  }

  /* sample around an output position (0..1 across the cropped frame) and neutralise it */
  function wbPickAt(ix, iy) {
    const im = IM(); if (!im || !im.tex) return null;
    const G = geom(im.s, im.w, im.h);
    // a 5×5 patch at the photo's own resolution, so one noisy pixel can't decide
    const k = 5;
    const px = wbNeutralRender(im, k, k, [k / G.outW, k / G.outH], [ix, iy]);
    const acc = [0, 0, 0];
    for (let i = 0; i < k * k; i++) for (let c = 0; c < 3; c++) acc[c] += px[i * 4 + c];
    const rgb = acc.map(x => x / (k * k));
    if (Math.max(...rgb) <= 1e-4) { toast('That spot is black — pick something light grey'); return null; }
    const lum = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
    if (Math.max(...rgb) >= 0.98 && !im.linear) { toast('That spot is clipped — pick something a little darker'); return null; }
    const r = WBMATH.solveWB(rgb);
    applyWB(r.temp, r.tint, 'custom');
    toast(`White balance from the picked spot: ${fmtSigned(r.temp)} temp, ${fmtSigned(r.tint)} tint` + (lum < 0.01 ? ' (a dark spot: noisy)' : ''));
    return r;
  }
  const fmtSigned = v => (v > 0 ? '+' : '') + Math.round(v);

  function setPick(on) {
    WB.pick = !!on && A.cur >= 0;
    document.getElementById('stage').classList.toggle('picking', WB.pick);
    if (WB.chips.pick) WB.chips.pick.classList.toggle('on', WB.pick);
    if (WB.pick) toast('Click something that should be neutral grey or white · Esc to cancel');
  }

  function syncWBChips() {
    const im = IM();
    const s = im ? S() : null;
    let mode = s ? s.wbMode || 'asShot' : 'asShot';
    if (s && mode === 'asShot' && (Math.abs(s.temp) > 1e-6 || Math.abs(s.tint) > 1e-6)) mode = 'custom';
    for (const [k, c] of Object.entries(WB.chips)) if (k !== 'pick') c.classList.toggle('on', k === mode);
  }

  function buildWBRow() {
    const tempRow = [...document.querySelectorAll('#insp .row label')].find(l => l.textContent === 'Temperature');
    if (!tempRow) return;
    const row = tempRow.parentElement;
    const g = document.createElement('div'); g.className = 'grp wbrow';
    const chip = (key, label, title, fn) => {
      const c = document.createElement('div'); c.className = 'chip'; c.textContent = label; c.title = title; c.onclick = fn;
      g.append(c); WB.chips[key] = c; return c;
    };
    chip('asShot', 'As Shot', 'The camera\'s own white balance (Temp and Tint 0)', wbAsShot);
    chip('auto', 'Auto', 'Estimate white balance from the photo', () => wbAuto());
    chip('custom', 'Custom', 'Set by the sliders or the eyedropper', () => { });
    WB.chips.custom.style.pointerEvents = 'none';
    chip('pick', '⊹ Pick', 'Eyedropper: click something neutral (W)', () => setPick(!WB.pick));
    row.parentElement.insertBefore(g, row);
    ctrls.push({ sync: syncWBChips });
    // moving Temp or Tint by hand makes the balance custom
    for (const c of ctrls) if (c.spec && (c.spec.k === 'temp' || c.spec.k === 'tint') && c.grp === 'main') {
      c.spec.onSet = () => { const s = S(); if (s) { s.wbMode = 'custom'; syncWBChips(); } };
    }
    syncWBChips();
  }

  document.addEventListener('DOMContentLoaded', () => {
    buildWBRow();
    const stage = document.getElementById('stage');
    // capture phase: while picking, a click is a sample, not a mask edit or a pan
    stage.addEventListener('pointerdown', e => {
      if (!WB.pick || e.button !== 0) return;
      const V = viewInfo(); if (!V) return;
      const [ix, iy] = screen2img(V, e.clientX, e.clientY);
      e.preventDefault(); e.stopImmediatePropagation();
      if (ix < 0 || iy < 0 || ix > 1 || iy > 1) { toast('Click inside the photo'); return; }
      wbPickAt(ix, iy);
      setPick(false);
    }, true);
    window.addEventListener('keydown', e => {
      const t = e.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'w' || e.key === 'W') { setPick(!WB.pick); e.preventDefault(); }
      else if (e.key === 'Escape' && WB.pick) setPick(false);
    });
  });

  window.wbAuto = wbAuto; window.wbPickAt = wbPickAt; window.wbAsShot = wbAsShot; window.setWBPick = setPick;
}
