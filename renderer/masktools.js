/* ============================================================
   masktools.js — colour, luminance and depth range components
   ------------------------------------------------------------
   Colour range: click the photo to sample a colour, Shift-click
   to add more (up to five), Alt-click a marker to remove it, or
   drag a box to sample the average of an area. Refine widens or
   narrows what counts as a match.
   Luminance range: a bar to drag the range on, Smoothness for
   the falloff, or click the photo to centre the range there.
   Depth range: the same bar over a depth map (near ↔ far), from
   the depth model (Phase 4). "Show depth map" draws it over the
   photo.

   Ranges read the photo as the camera recorded it (as-shot
   white balance, no edits), so changing exposure doesn't change
   what a range selects. Range masks from before 1.12 read the
   edited image and still do.
   ============================================================ */
'use strict';

const MT = { sampling: true, box: null, showDepth: false };

/* the photo's colour at a frame position, as range masks see it: a small patch averaged */
function probeLinear(im, f, box) {
  const G = geom(im.s, im.w, im.h);
  const k = 6;
  const VSx = box ? Math.max(box[0], 3 / G.outW) : 5 / G.outW, VSy = box ? Math.max(box[1], 3 / G.outH) : 5 / G.outH;
  const tgt = (TONE.f32 ? fbo32 : (n, w, h) => fbo(n, w, h, true))('probe', k, k);
  const u = use(PROG.base);
  bindTarget(tgt);
  gl.uniform1i(u.uSrc, tex(0, im.tex));
  gl.uniform2f(u.uSrcSize, im.w, im.h);
  gl.uniform2f(u.uOutSize, G.outW, G.outH);
  gl.uniform2f(u.uVS, VSx, VSy); gl.uniform2f(u.uVO, f[0], f[1]);
  gl.uniform2f(u.uCenter, G.cx, G.cy);
  gl.uniformMatrix2fv(u.uM, false, new Float32Array([G.inv[0], G.inv[2], G.inv[1], G.inv[3]]));
  gl.uniform1f(u.uSrcLinear, im.linear ? 1 : 0);
  gl.uniform1f(u.uTemp, 0); gl.uniform1f(u.uTint, 0); gl.uniform1f(u.uExp, 0);
  draw();
  const px = new Float32Array(k * k * 4);
  gl.readPixels(0, 0, k, k, gl.RGBA, gl.FLOAT, px);
  const acc = [0, 0, 0];
  for (let i = 0; i < k * k; i++) for (let c = 0; c < 3; c++) acc[c] += px[i * 4 + c];
  return acc.map(x => x / (k * k));
}
const l2sJS = x => x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055;
function rgb2hsvJS(r, g, b) {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d > 1e-9) { if (mx === r) h = ((g - b) / d) % 6; else if (mx === g) h = (b - r) / d + 2; else h = (r - g) / d + 4; h /= 6; if (h < 0) h += 1; }
  return [h, mx > 1e-9 ? d / mx : 0, mx];
}
function displayOf(lin) { return lin.map(x => Math.max(0, Math.min(1, l2sJS(Math.max(0, x))))); }

/* ---------- colour range ---------- */
function colorSample(c, f, mode, box) {
  const im = IM(), G = geom(im.s, im.w, im.h);
  const p = c.p; p.samples = Array.isArray(p.samples) ? p.samples : [];
  const pos = frameToComp(c, im, G, f);
  if (mode === 'remove') {
    if (!p.samples.length) return;
    let best = 0, bd = Infinity;
    p.samples.forEach((s, i) => { const d = Math.hypot((s[3] - pos[0]) * im.w, (s[4] - pos[1]) * im.h); if (d < bd) { bd = d; best = i; } });
    p.samples.splice(best, 1);
  } else {
    const d = displayOf(probeLinear(im, f, box));
    const hsv = rgb2hsvJS(...d);
    const s = [+hsv[0].toFixed(4), +hsv[1].toFixed(4), +hsv[2].toFixed(4), +pos[0].toFixed(5), +pos[1].toFixed(5)];
    if (mode === 'add' && p.samples.length < 5) p.samples.push(s);
    else if (mode === 'add') { toast('Five samples at most — Alt-click one to remove it'); return; }
    else p.samples = [s];
  }
  rebuildMasks(); requestRender(true);
}

function buildColorRange(host, m, c) {
  const p = c.p; p.samples = Array.isArray(p.samples) ? p.samples : [];
  if (p.refine === undefined) p.refine = 50;
  const sw = document.createElement('div'); sw.className = 'swatches'; host.append(sw);
  p.samples.forEach((s, i) => {
    const d = document.createElement('span'); d.className = 'sw';
    const [r, g, b] = hsvToRgbJS(s[0], s[1], s[2]);
    d.style.background = `rgb(${r * 255 | 0},${g * 255 | 0},${b * 255 | 0})`;
    d.title = 'Click to remove';
    d.onclick = () => { p.samples.splice(i, 1); rebuildMasks(); requestRender(true); };
    sw.append(d);
  });
  if (!p.samples.length) sw.innerHTML = '<span class="hint">No samples yet — click the photo.</span>';
  sl(host, 'refine', 'Refine', 0, 100, 1, 50, 'int', () => c.p, 'mask');
  samplingChip(host);
  host.insertAdjacentHTML('beforeend', '<div class="hint">Click the photo to pick a colour, <b>Shift</b>-click to add (up to 5), <b>Alt</b>-click near a marker to remove it, or drag a box to sample an area. Refine: lower is stricter.</div>');
  if (!p.samples.length) {
    // older colour masks: the hue controls they were made with
    host.insertAdjacentHTML('beforeend', '<div class="hint mhead">Manual hue (used until you sample)</div>');
    sl(host, 'hue', 'Target hue', 0, 360, 1, 210, 'int', () => c.p, 'mask');
    sl(host, 'tol', 'Hue range', 5, 120, 1, 30, 'int', () => c.p, 'mask');
    sl(host, 'satMin', 'Min saturation', 0, .5, .005, .08, 'f2', () => c.p, 'mask');
  }
}
function hsvToRgbJS(h, s, v) {
  const i = Math.floor(h * 6) % 6, f = h * 6 - Math.floor(h * 6), p = v * (1 - s), q = v * (1 - f * s), t = v * (1 - (1 - f) * s);
  return [[v, t, p], [q, v, p], [p, v, t], [p, q, v], [t, p, v], [v, p, q]][i];
}

function samplingChip(host) {
  const g = document.createElement('div'); g.className = 'grp'; host.append(g);
  const x = document.createElement('div'); x.className = 'chip' + (MT.sampling ? ' on' : ''); x.textContent = 'Pick from photo';
  x.title = 'While on, clicking the photo samples; turn off to pan with a drag';
  x.onclick = () => { MT.sampling = !MT.sampling; x.classList.toggle('on', MT.sampling); };
  g.append(x);
  return g;
}

/* ---------- range bar (luminance and depth) ---------- */
function rangeBar(host, c, kind) {
  const p = c.p;
  const wrap = document.createElement('div'); wrap.className = 'rangebar';
  const cv = document.createElement('canvas'); cv.height = 34; wrap.append(cv);
  host.append(wrap);
  const paint = () => {
    const W = cv.clientWidth || 260; cv.width = W * 2; cv.height = 68;
    const g = cv.getContext('2d'); g.setTransform(2, 0, 0, 2, 0, 0);
    const gr = g.createLinearGradient(0, 0, W, 0);
    if (kind === 'depth') { gr.addColorStop(0, '#0b1d33'); gr.addColorStop(1, '#f3e3c4'); } else { gr.addColorStop(0, '#000'); gr.addColorStop(1, '#fff'); }
    g.fillStyle = gr; g.fillRect(0, 14, W, 12);
    // the selection curve, as the shader computes it
    g.beginPath();
    const f = Math.max(p.feather || 0.004, 0.004);
    const ss = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
    for (let i = 0; i <= W; i++) {
      const x = i / W, w = ss(p.lo - f, p.lo + f, x) * (1 - ss(p.hi - f, p.hi + f, x));
      const y = 12 - w * 10;
      if (i === 0) g.moveTo(i, y); else g.lineTo(i, y);
    }
    g.strokeStyle = '#e9a23b'; g.lineWidth = 1.5; g.stroke();
    for (const v of [p.lo, p.hi]) {
      const x = v * W;
      g.fillStyle = '#e9a23b'; g.beginPath(); g.moveTo(x, 26); g.lineTo(x - 5, 33); g.lineTo(x + 5, 33); g.closePath(); g.fill();
    }
    g.fillStyle = 'rgba(200,210,220,.6)'; g.font = '9px monospace';
    g.fillText(kind === 'depth' ? 'near' : 'black', 2, 9);
    const r = kind === 'depth' ? 'far' : 'white';
    g.fillText(r, W - g.measureText(r).width - 2, 9);
  };
  // drag a handle (the nearer one), or the middle to move both
  let drag = null;
  cv.onpointerdown = e => {
    const r = cv.getBoundingClientRect(), x = (e.clientX - r.left) / r.width;
    const dl = Math.abs(x - p.lo), dh = Math.abs(x - p.hi);
    drag = (x > p.lo + 0.03 && x < p.hi - 0.03 && Math.min(dl, dh) > 0.04) ? { k: 'both', x, lo: p.lo, hi: p.hi } : { k: dl < dh ? 'lo' : 'hi' };
    cv.setPointerCapture(e.pointerId); move(e);
  };
  const move = e => {
    if (!drag) return;
    const r = cv.getBoundingClientRect(), x = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    if (drag.k === 'both') { const d = x - drag.x; const w = drag.hi - drag.lo; p.lo = clamp(drag.lo + d, 0, 1 - w); p.hi = p.lo + w; }
    else if (drag.k === 'lo') p.lo = Math.min(x, p.hi - 0.01);
    else p.hi = Math.max(x, p.lo + 0.01);
    p.lo = +p.lo.toFixed(3); p.hi = +p.hi.toFixed(3);
    paint(); requestRender(false);
  };
  cv.onpointermove = move;
  cv.onpointerup = () => { if (drag) { drag = null; requestRender(true); } };
  requestAnimationFrame(paint);
  ctrls.push({ grp: 'mask', sync: paint });
  return paint;
}

function buildLumRange(host, m, c) {
  rangeBar(host, c, 'lum');
  sl(host, 'feather', 'Smoothness', .005, .4, .005, .12, 'f2', () => c.p, 'mask');
  samplingChip(host);
  host.insertAdjacentHTML('beforeend', '<div class="hint">Drag the handles (or the middle to move both), or click the photo to centre the range on that brightness.</div>');
}

function buildDepthRange(host, m, c) {
  const im = IM();
  const have = !!(im && im.bitmaps && im.bitmaps.depth);
  if (!have) {
    const g = document.createElement('div'); g.className = 'grp'; host.append(g);
    const x = document.createElement('div'); x.className = 'chip'; x.textContent = 'Estimate depth';
    x.title = 'Runs the depth model on this photo (once; the result is kept)';
    x.onclick = async () => {
      if (typeof estimateDepth !== 'function') { toast('The depth model isn\'t installed'); return; }
      await estimateDepth(im); rebuildMasks(); requestRender(true);
    };
    g.append(x);
    host.insertAdjacentHTML('beforeend', '<div class="hint">This photo has no depth map yet.</div>');
  }
  rangeBar(host, c, 'depth');
  sl(host, 'feather', 'Smoothness', .005, .4, .005, .1, 'f2', () => c.p, 'mask');
  const g = document.createElement('div'); g.className = 'grp'; host.append(g);
  const sd = document.createElement('div'); sd.className = 'chip' + (MT.showDepth ? ' on' : ''); sd.textContent = 'Show depth map';
  sd.onclick = () => { MT.showDepth = !MT.showDepth; sd.classList.toggle('on', MT.showDepth); drawOverlay(); };
  g.append(sd);
  host.insertAdjacentHTML('beforeend', '<div class="hint">Near is on the left, far on the right. Click the photo to centre the range on that distance.</div>');
}

/* ---------- dispatch from maskui.js ---------- */
function buildCompControlsMore(host, m, c) {
  if (c.tool === 'brush') buildBrushControls(host, m, c);
  else if (c.tool === 'depth') buildDepthRange(host, m, c);
}

const _pdBrush = typeof maskPointerDownMore === 'function' ? maskPointerDownMore : null;
const _pmBrush = typeof maskPointerMoveMore === 'function' ? maskPointerMoveMore : null;
const _ovBrush = typeof drawMaskOverlayMore === 'function' ? drawMaskOverlayMore : null;

/* clicks on the photo while a range component is selected sample it */
maskPointerDownMore = function (e, V, f, m, c) {
  if (_pdBrush && _pdBrush(e, V, f, m, c)) return true;
  if (!MT.sampling || (c.tool !== 'color' && c.tool !== 'lum' && c.tool !== 'depth')) return false;
  if (c.tool === 'color') {
    A.drag = { kind: 'csample', c, f0: f, f1: f, mode: e.altKey ? 'remove' : e.shiftKey ? 'add' : 'set' };
    return true;
  }
  const im = IM();
  let v;
  if (c.tool === 'lum') {
    const d = displayOf(probeLinear(im, f));
    v = 0.2126 * d[0] + 0.7152 * d[1] + 0.0722 * d[2];
  } else {
    const b = im.bitmaps && im.bitmaps.depth; if (!b) { toast('Estimate the depth map first'); return true; }
    const G = geom(im.s, im.w, im.h), s = frame2src(G, im, f);
    const px = b.ctx.getImageData(Math.max(0, Math.min(b.canvas.width - 1, Math.round(s[0] * b.canvas.width))), Math.max(0, Math.min(b.canvas.height - 1, Math.round(s[1] * b.canvas.height))), 1, 1).data;
    v = 1 - px[0] / 255;                               // the bar runs near (0) to far (1)
  }
  const w = Math.max(0.06, (c.p.hi - c.p.lo) || 0.2);
  c.p.lo = +clamp(v - w / 2, 0, 1).toFixed(3); c.p.hi = +clamp(v + w / 2, 0, 1).toFixed(3);
  rebuildMasks(); requestRender(true);
  A.drag = { kind: 'done', c };
  return true;
};
maskPointerMoveMore = function (e, V, f, d) {
  if (_pmBrush && _pmBrush(e, V, f, d)) return true;
  if (d.kind === 'csample') { d.f1 = f; drawOverlay(); return true; }
  if (d.kind === 'done') return true;
  return false;
};
function csampleEnd() {
  const d = A.drag; if (!d || d.kind !== 'csample') return;
  const bx = Math.abs(d.f1[0] - d.f0[0]), by = Math.abs(d.f1[1] - d.f0[1]);
  const big = bx > 0.01 || by > 0.01;
  const ctr = big ? [(d.f0[0] + d.f1[0]) / 2, (d.f0[1] + d.f1[1]) / 2] : d.f0;
  colorSample(d.c, ctr, d.mode, big && d.mode !== 'remove' ? [bx, by] : null);
}

drawMaskOverlayMore = function (g, V, m, c, scr) {
  if (_ovBrush) _ovBrush(g, V, m, c, scr);
  const im = IM();
  if (c.tool === 'color') {
    for (const s of c.p.samples || []) {
      const q = scr([s[3], s[4]]);
      const [r, gg, b] = hsvToRgbJS(s[0], s[1], s[2]);
      g.beginPath(); g.arc(q[0], q[1], 6, 0, 6.2832);
      g.fillStyle = `rgb(${r * 255 | 0},${gg * 255 | 0},${b * 255 | 0})`; g.fill();
      g.strokeStyle = '#e9a23b'; g.lineWidth = 1.5; g.stroke();
    }
    const d = A.drag;
    if (d && d.kind === 'csample' && d.c === c) {
      const a = img2screen(V, d.f0[0], d.f0[1]), b = img2screen(V, d.f1[0], d.f1[1]);
      g.setLineDash([4, 3]); g.strokeStyle = '#e9a23b'; g.strokeRect(a[0], a[1], b[0] - a[0], b[1] - a[1]); g.setLineDash([]);
    }
  }
  if (c.tool === 'depth' && MT.showDepth && im.bitmaps && im.bitmaps.depth) {
    // the depth map, drawn through the photo's geometry: three corners fix the transform
    const b = im.bitmaps.depth.canvas, G = V.G || geom(im.s, im.w, im.h);
    const p0 = img2screen(V, ...src2frame(G, im, [0, 0])), p1 = img2screen(V, ...src2frame(G, im, [1, 0])), p2 = img2screen(V, ...src2frame(G, im, [0, 1]));
    g.save();
    g.globalAlpha = 0.85;
    g.setTransform(g.getTransform().multiply(new DOMMatrix([(p1[0] - p0[0]) / b.width, (p1[1] - p0[1]) / b.width, (p2[0] - p0[0]) / b.height, (p2[1] - p0[1]) / b.height, p0[0], p0[1]])));
    g.drawImage(b, 0, 0);
    g.restore();
  }
};

document.addEventListener('DOMContentLoaded', () => {
  // finish a colour sample when the press ends (before the stage clears the drag)
  document.getElementById('stage').addEventListener('pointerup', csampleEnd, true);
});
