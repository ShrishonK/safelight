/* ============================================================
   Safelight — a raw & photo developer
   p1: state, controls, curve editor, histogram, filmstrip
   ============================================================ */
'use strict';

const $ = (s, r) => (r || document).querySelector(s);
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const lerp = (a, b, t) => a + (b - a) * t;
const HSL_BANDS = ['Red', 'Orange', 'Yellow', 'Green', 'Aqua', 'Blue', 'Purple', 'Magenta'];
const MAXM = 16, MAXBRUSH = 4, MAXRE = 8;   // masks per photo (maskmodel.js MASK_MAX)

function idc() { return Math.random().toString(36).slice(2, 9); }

function defCurve() { return [[0, 0], [1, 1]]; }

function defaults() {
  return {
    v: 3,                                  // settings schema version (schema.js)
    // profile: the base look, applied in display space before the tone curve
    profile: { id: 'sl-standard', amount: 100 },
    // white balance: asShot (temp/tint 0), auto, or custom (eyedropper or sliders)
    wbMode: 'asShot',
    // geometry
    rot90: 0, flipH: false, flipV: false, straighten: 0,
    crop: { x: 0, y: 0, w: 1, h: 1 }, cropAspect: 0,
    // white balance + basic
    temp: 0, tint: 0, exposure: 0, contrast: 0,
    highlights: 0, shadows: 0, whites: 0, blacks: 0,
    texture: 0, clarity: 0, dehaze: 0, vibrance: 0, saturation: 0,
    // curves
    curve: { rgb: defCurve(), r: defCurve(), g: defCurve(), b: defCurve() },
    // hsl
    hslH: new Array(8).fill(0), hslS: new Array(8).fill(0), hslL: new Array(8).fill(0),
    // color grading
    shHue: 220, shSat: 0, shLum: 0, miHue: 0, miSat: 0, miLum: 0, hiHue: 40, hiSat: 0, hiLum: 0, cgBal: 0, cgBlend: 50,
    // detail
    sharpen: 0, sharpRadius: 1.0, sharpDetail: 25, nrLum: 0, nrColor: 0, nrDetail: 50,
    // effects
    vignette: 0, vigFeather: 50, vigRound: 0, grain: 0, grainSize: 25,
    // masks
    masks: [],
    // red eye: spots in image coordinates, r a fraction of the frame height
    redeye: [], redeyeDark: 50
  };
}

function defMaskAdj() {
  return Object.assign({}, MASKMODEL.ADJ_DEFAULTS);
}

/* ---------------- global state ---------------- */
const A = {
  imgs: [], cur: -1, dummy: defaults(),
  selMask: -1, selComp: 0, curveCh: 'rgb', before: false, cropMode: false, redeyeMode: false,
  view: { zoom: 0, ox: 0, oy: 0, fit: true },
  clipboard: null, presets: {}, preview: null, hist: null, painting: false,
  drag: null
};
const S = () => (A.cur >= 0 ? A.imgs[A.cur].s : A.dummy);
const IM = () => (A.cur >= 0 ? A.imgs[A.cur] : null);

function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), 1600);
}

/* ---------------- control factory ---------------- */
const ctrls = [];

function fmtVal(spec, v) {
  // settings written before a slider existed have no value for it
  if (typeof v !== 'number' || !isFinite(v)) v = spec.def;
  if (spec.fmt === 'int') return String(Math.round(v));
  if (spec.fmt === 'deg') return v.toFixed(1) + '°';
  // stored -1..1 (or 0..1), shown -100..+100 (or 0..100)
  if (spec.fmt === 'pct') { const n = Math.round(v * 100); return (spec.min < 0 && n > 0 ? '+' : '') + n; }
  return v.toFixed(2);
}
/* a typed value in the units the slider shows */
function parseVal(spec, text) {
  const n = parseFloat(String(text).replace(/[^\d.+-]/g, ''));
  if (isNaN(n)) return NaN;
  return spec.fmt === 'pct' ? n / 100 : n;
}

/* ---------- colour on the sliders that change colour ----------
   The track shows what the slider does: Temperature runs blue to yellow,
   Tint green to magenta, a hue slider through the hues it reaches, a
   saturation slider from grey to its colour, a luminance slider from dark
   to light. Tracks that depend on another slider (a grading wheel's
   saturation takes its hue) are redrawn when it moves. */
const HSL_CENTERS = [0, 30, 60, 120, 180, 240, 285, 330];
const hslc = (h, s, l) => `hsl(${((h % 360) + 360) % 360},${s}%,${l}%)`;
const RAINBOW = 'linear-gradient(90deg,' + [0, 60, 120, 180, 240, 300, 360].map(h => hslc(h, 75, 52)).join(',') + ')';
function sliderTrack(spec) {
  const k = spec.k, sc = spec.scope, lbl = String(spec.label || '');
  const obj = () => { try { return sc() || {}; } catch { return {}; } };
  // the colour mixer: k is the band index into the H / S / L array
  if (typeof k === 'number' && k >= 0 && k < 8 && /^(hsl|mask|mix)/.test(spec.grp || 'hsl')) {
    const h = HSL_CENTERS[k];
    const kind = spec.mix || (lbl === 'Hue' ? 'H' : lbl === 'Saturation' ? 'S' : lbl === 'Luminance' ? 'L' : null);
    if (kind === 'H') return `linear-gradient(90deg,${hslc(h - 40, 75, 52)},${hslc(h, 75, 52)},${hslc(h + 40, 75, 52)})`;
    if (kind === 'S') return `linear-gradient(90deg,hsl(0,0%,52%),${hslc(h, 90, 52)})`;
    if (kind === 'L') return `linear-gradient(90deg,${hslc(h, 60, 14)},${hslc(h, 70, 50)},${hslc(h, 80, 86)})`;
    return null;
  }
  switch (k) {
    case 'temp': return 'linear-gradient(90deg,#3f7fe0,#d9dee6,#e8b631)';
    case 'tint': return 'linear-gradient(90deg,#3fae4a,#dddddd,#c84fb8)';
    case 'saturation': case 'vibrance': return 'linear-gradient(90deg,hsl(0,0%,40%),hsl(20,25%,55%) 50%,hsl(8,90%,55%))';
    case 'hue': return 'linear-gradient(90deg,' + [-180, -120, -60, 0, 60, 120, 180].map(d => hslc(30 + d, 75, 52)).join(',') + ')';
    case 'colorH': case 'shHue': case 'miHue': case 'hiHue': return RAINBOW;
    case 'colorS': return () => `linear-gradient(90deg,hsl(0,0%,52%),${hslc(+obj().colorH || 0, 85, 52)})`;
    case 'shSat': case 'miSat': case 'hiSat': { const hk = k.slice(0, 2) + 'Hue'; return () => `linear-gradient(90deg,hsl(0,0%,52%),${hslc(+obj()[hk] || 0, 85, 52)})`; }
    case 'shLum': case 'miLum': case 'hiLum': return 'linear-gradient(90deg,#111,#888,#f2f2f2)';
  }
  return null;
}

/* spec: {k,label,min,max,step,def,fmt,scope} scope() returns the object holding k */
function mkSlider(parent, spec) {
  const row = document.createElement('div'); row.className = 'row';
  const lab = document.createElement('label'); lab.textContent = spec.label;
  const val = document.createElement('input'); val.className = 'val'; val.type = 'text'; val.spellcheck = false;
  row.append(lab, val);
  const sr = document.createElement('div'); sr.className = 'srow';
  const rng = document.createElement('input'); rng.type = 'range';
  rng.min = spec.min; rng.max = spec.max; rng.step = spec.step;
  sr.append(rng); parent.append(row, sr);
  const track = spec.track !== undefined ? spec.track : sliderTrack(spec);
  if (track) rng.classList.add('tinted');

  const get = () => {
    const o = spec.scope();
    if (!o) return spec.def;
    const v = o[spec.k];
    if (typeof v !== 'number' || !isFinite(v)) { o[spec.k] = spec.def; return spec.def; }
    return v;
  };
  const set = (v, commit) => {
    const o = spec.scope(); if (!o) return;
    o[spec.k] = clamp(v, spec.min, spec.max);
    if (spec.onSet) spec.onSet(o[spec.k]);
    c.sync(); requestRender(commit !== false);
    // tracks that take their colour from this slider (a grading wheel's hue -> its saturation)
    if (/Hue$|^colorH$/.test(String(spec.k))) for (const x of ctrls) if (x !== c && x.dynTrack) x.sync();
  };
  const c = {
    spec, dynTrack: typeof track === 'function', sync() {
      const v = get(); rng.value = v; val.value = fmtVal(spec, v);
      if (track) { const t = typeof track === 'function' ? track() : track; if (t !== rng._track) { rng._track = t; rng.style.setProperty('--track', t); } }
      row.classList.toggle('mod', Math.abs(v - spec.def) > 1e-6);
    }
  };
  // a drag renders live without committing; letting go is one undo step
  rng.addEventListener('input', () => set(parseFloat(rng.value), false));
  rng.addEventListener('change', () => requestRender(true));
  rng.addEventListener('dblclick', () => set(spec.def));
  lab.addEventListener('dblclick', () => set(spec.def));
  val.addEventListener('change', () => { const n = parseVal(spec, val.value); if (!isNaN(n)) set(n); else c.sync(); });

  // hover + scroll wheel: one notch = 4 steps, Shift for single steps; a burst of
  // scrolling is one undo step. Scrolling the panel past a slider doesn't grab it.
  let wheelT = 0;
  const wheel = e => {
    if (performance.now() - (A.panelScrolled || 0) < 400) return;
    if (!spec.scope()) return;
    e.preventDefault();
    const notches = Math.max(-5, Math.min(5, -e.deltaY / (e.deltaMode === 1 ? 3 : 100)));
    const stepN = e.shiftKey ? 1 : 4;
    let nv = get() + notches * spec.step * stepN;
    nv = Math.round(nv / spec.step) * spec.step;
    set(nv, false);
    clearTimeout(wheelT);
    wheelT = setTimeout(() => requestRender(true), 350);
  };
  row.addEventListener('wheel', wheel, { passive: false });
  sr.addEventListener('wheel', wheel, { passive: false });
  val.addEventListener('keydown', e => { if (e.key === 'Enter') val.blur(); });

  // horizontal scrub on label / value
  const scrub = el => el.addEventListener('pointerdown', e => {
    if (e.target === val && document.activeElement === val) return;
    el.setPointerCapture(e.pointerId);
    const x0 = e.clientX, v0 = get(), span = (spec.max - spec.min);
    const move = ev => {
      const dx = (ev.clientX - x0) / 260 * span * (ev.shiftKey ? .2 : 1);
      let nv = v0 + dx;
      nv = Math.round(nv / spec.step) * spec.step;
      set(nv, false);
    };
    const up = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); requestRender(true); };
    el.addEventListener('pointermove', move); el.addEventListener('pointerup', up);
  });
  scrub(lab); scrub(val);
  ctrls.push(c); c.sync();
  return c;
}

function mkSection(parent, title, open, build) {
  const s = document.createElement('div'); s.className = 'sect' + (open ? '' : ' closed');
  const h = document.createElement('h3'); h.textContent = title;
  const b = document.createElement('div'); b.className = 'body';
  s.append(h, b); parent.append(s);
  h.addEventListener('click', () => s.classList.toggle('closed'));
  build(b, s, h);
  return s;
}

function toggleChip(parent, label, get, set) {
  const c = document.createElement('div'); c.className = 'chip'; c.textContent = label;
  c.addEventListener('click', () => { set(!get()); c.classList.toggle('on', get()); requestRender(true); });
  parent.append(c);
  const o = { sync: () => c.classList.toggle('on', get()) };
  ctrls.push(o); o.sync(); return c;
}

/* ---------------- monotone cubic spline ---------------- */
function splineFn(pts) {
  const p = pts.slice().sort((a, b) => a[0] - b[0]);
  const n = p.length;
  if (n < 2) return x => x;
  const xs = p.map(q => q[0]), ys = p.map(q => q[1]);
  const dx = [], dy = [], m = [];
  for (let i = 0; i < n - 1; i++) { dx[i] = xs[i + 1] - xs[i] || 1e-6; dy[i] = ys[i + 1] - ys[i]; m[i] = dy[i] / dx[i]; }
  const t = new Array(n);
  t[0] = m[0]; t[n - 1] = m[n - 2];
  for (let i = 1; i < n - 1; i++) t[i] = (m[i - 1] * m[i] <= 0) ? 0 : (m[i - 1] + m[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (m[i] === 0) { t[i] = 0; t[i + 1] = 0; continue; }
    const a = t[i] / m[i], b = t[i + 1] / m[i], s = a * a + b * b;
    if (s > 9) { const f = 3 / Math.sqrt(s); t[i] = f * a * m[i]; t[i + 1] = f * b * m[i]; }
  }
  return x => {
    if (x <= xs[0]) return clamp(ys[0] + t[0] * (x - xs[0]), 0, 1);
    if (x >= xs[n - 1]) return clamp(ys[n - 1] + t[n - 1] * (x - xs[n - 1]), 0, 1);
    let i = 0; while (i < n - 2 && x > xs[i + 1]) i++;
    const h = dx[i], u = (x - xs[i]) / h, u2 = u * u, u3 = u2 * u;
    const h00 = 2 * u3 - 3 * u2 + 1, h10 = u3 - 2 * u2 + u, h01 = -2 * u3 + 3 * u2, h11 = u3 - u2;
    return clamp(h00 * ys[i] + h10 * h * t[i] + h01 * ys[i + 1] + h11 * h * t[i + 1], 0, 1);
  };
}

function curveIsIdentity(c) {
  return c.length === 2 && c[0][0] === 0 && c[0][1] === 0 && c[1][0] === 1 && c[1][1] === 1;
}

function buildLUT() {
  const N = 1024, data = new Float32Array(N * 4);
  const f = { rgb: splineFn(S().curve.rgb), r: splineFn(S().curve.r), g: splineFn(S().curve.g), b: splineFn(S().curve.b) };
  for (let i = 0; i < N; i++) {
    const x = i / (N - 1);
    data[i * 4] = f.r(x); data[i * 4 + 1] = f.g(x); data[i * 4 + 2] = f.b(x); data[i * 4 + 3] = f.rgb(x);
  }
  return data;
}

/* ---------------- tone curve editor ---------------- */
function drawCurve() {
  const cv = $('#curve'), g = cv.getContext('2d');
  const r = cv.getBoundingClientRect(), dpr = Math.min(devicePixelRatio || 1, 2);
  const W = Math.max(80, Math.round(r.width * dpr)), H = W;
  if (cv.width !== W) { cv.width = W; cv.height = H; }
  g.clearRect(0, 0, W, H);
  // histogram behind
  if (A.hist) {
    const h = A.hist.lum, mx = A.hist.max || 1;
    g.fillStyle = 'rgba(120,140,160,.16)';
    g.beginPath(); g.moveTo(0, H);
    for (let i = 0; i < 256; i++) g.lineTo(i / 255 * W, H - Math.pow(h[i] / mx, .42) * H * .92);
    g.lineTo(W, H); g.fill();
  }
  // grid
  g.strokeStyle = 'rgba(255,255,255,.055)'; g.lineWidth = 1;
  for (let i = 1; i < 4; i++) {
    g.beginPath(); g.moveTo(W * i / 4, 0); g.lineTo(W * i / 4, H); g.stroke();
    g.beginPath(); g.moveTo(0, H * i / 4); g.lineTo(W, H * i / 4); g.stroke();
  }
  g.strokeStyle = 'rgba(255,255,255,.09)'; g.setLineDash([3, 4]);
  g.beginPath(); g.moveTo(0, H); g.lineTo(W, 0); g.stroke(); g.setLineDash([]);
  // curve
  const col = { rgb: '#e9e9e9', r: '#e8756f', g: '#7fd484', b: '#7fa6e8' }[A.curveCh];
  const pts = S().curve[A.curveCh], f = splineFn(pts);
  g.strokeStyle = col; g.lineWidth = 1.6 * dpr; g.beginPath();
  for (let i = 0; i <= 128; i++) { const x = i / 128; const y = f(x); i ? g.lineTo(x * W, (1 - y) * H) : g.moveTo(x * W, (1 - y) * H); }
  g.stroke();
  // points
  pts.forEach((p, i) => {
    g.beginPath(); g.arc(p[0] * W, (1 - p[1]) * H, (A.curvePick === i ? 5.5 : 4) * dpr, 0, 6.2832);
    g.fillStyle = A.curvePick === i ? col : '#0d1116'; g.strokeStyle = col; g.lineWidth = 1.4 * dpr;
    g.fill(); g.stroke();
  });
}

function curveHit(pts, x, y) {
  let best = -1, bd = 0.045;
  pts.forEach((p, i) => { const d = Math.hypot(p[0] - x, p[1] - y); if (d < bd) { bd = d; best = i; } });
  return best;
}

function wireCurve(cv) {
  const pos = e => {
    const r = cv.getBoundingClientRect();
    return [clamp((e.clientX - r.left) / r.width, 0, 1), clamp(1 - (e.clientY - r.top) / r.height, 0, 1)];
  };
  cv.addEventListener('pointerdown', e => {
    if (A.cur < 0) return;
    e.preventDefault(); cv.setPointerCapture(e.pointerId);
    const pts = S().curve[A.curveCh];
    const [x, y] = pos(e);
    let i = curveHit(pts, x, y);
    if (e.button === 2 || e.altKey) { if (i > 0 && i < pts.length - 1) { pts.splice(i, 1); A.curvePick = -1; drawCurve(); requestRender(true); } return; }
    if (i < 0) { pts.push([x, y]); pts.sort((a, b) => a[0] - b[0]); i = pts.findIndex(p => p[0] === x && p[1] === y); }
    A.curvePick = i;
    const isEnd = (i === 0 || i === pts.length - 1);
    const move = ev => {
      const [mx, my] = pos(ev);
      const p = pts[A.curvePick];
      if (!isEnd) {
        const lo = pts[A.curvePick - 1][0] + .004, hi = pts[A.curvePick + 1][0] - .004;
        p[0] = clamp(mx, lo, hi);
      }
      p[1] = my;
      drawCurve(); requestRender(false);
    };
    const up = () => {
      cv.removeEventListener('pointermove', move); cv.removeEventListener('pointerup', up);
      requestRender(true); syncCurveBadge();
    };
    cv.addEventListener('pointermove', move); cv.addEventListener('pointerup', up);
    drawCurve(); requestRender(false);
  });
  cv.addEventListener('contextmenu', e => e.preventDefault());
  cv.addEventListener('dblclick', () => { S().curve[A.curveCh] = defCurve(); A.curvePick = -1; drawCurve(); requestRender(true); syncCurveBadge(); });
}

function syncCurveBadge() {
  const b = $('#curveBadge'); if (!b) return;
  const c = S().curve;
  const n = ['rgb', 'r', 'g', 'b'].filter(k => !curveIsIdentity(c[k])).length;
  b.textContent = n ? n + ' active' : '';
}

/* ---------------- histogram ---------------- */
function drawHisto() {
  const cv = $('#histo'), g = cv.getContext('2d');
  const r = cv.getBoundingClientRect(), dpr = Math.min(devicePixelRatio || 1, 2);
  const W = Math.max(80, Math.round(r.width * dpr)), H = Math.round(78 * dpr);
  if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
  g.clearRect(0, 0, W, H);
  g.strokeStyle = 'rgba(255,255,255,.05)';
  for (let i = 1; i < 4; i++) { g.beginPath(); g.moveTo(W * i / 4, 0); g.lineTo(W * i / 4, H); g.stroke(); }
  if (!A.hist) return;
  const mx = A.hist.max || 1;
  g.globalCompositeOperation = 'screen';
  const chans = [['r', 'rgba(220,70,60,.75)'], ['g', 'rgba(70,200,90,.72)'], ['b', 'rgba(70,120,230,.75)']];
  for (const [k, col] of chans) {
    const h = A.hist[k];
    g.fillStyle = col; g.beginPath(); g.moveTo(0, H);
    for (let i = 0; i < 256; i++) g.lineTo(i / 255 * W, H - Math.pow(h[i] / mx, .42) * H * .95);
    g.lineTo(W, H); g.fill();
  }
  g.globalCompositeOperation = 'source-over';
  // clipping markers
  const shad = A.hist.clipLo, high = A.hist.clipHi;
  if (high > 0.0005) { g.fillStyle = 'rgba(255,92,77,.9)'; g.fillRect(W - 6 * dpr, 0, 6 * dpr, 6 * dpr); }
  if (shad > 0.0005) { g.fillStyle = 'rgba(120,170,255,.9)'; g.fillRect(0, 0, 6 * dpr, 6 * dpr); }
}


/* ============================================================
   noise measurement + auto denoise
   Noise only exists at 1:1, so this develops a native-resolution
   window with NR, sharpening and local contrast switched off, then
   reads the high-frequency energy that is left.
   ============================================================ */
function measureNoise(im) {
  const s = im.s, G = geom(s, im.w, im.h);
  const W = Math.min(256, Math.round(G.outW)), H = Math.min(256, Math.round(G.outH));
  const VS = [W / G.outW, H / G.outH];
  const probe = Object.assign({}, JSON.parse(JSON.stringify(s)), {
    nrLum: 0, nrColor: 0, sharpen: 0, clarity: 0, texture: 0, dehaze: 0,
    grain: 0, vignette: 0, masks: []
  });
  // one window can land on something atypically flat (a black jacket) or busy
  // (a star field), so sample a spread and take the median
  const spots = [[.5, .5], [.3, .28], [.7, .28], [.3, .72], [.7, .72]];
  const saved = im.s;
  const lums = [], chrs = [];
  try {
    im.s = probe;
    for (const spot of spots) {
      const vo = [clamp(spot[0], VS[0] / 2, 1 - VS[0] / 2), clamp(spot[1], VS[1] / 2, 1 - VS[1] / 2)];
      const R = develop(im, W, H, VS, vo, true);
      const px = new Uint8Array(W * H * 4);
      gl.bindFramebuffer(gl.FRAMEBUFFER, R.out.fb);
      gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px);
      const r = windowNoise(px, W, H);
      lums.push(r.lum); chrs.push(r.chroma);
    }
  } finally {
    im.s = saved;
    freeExport();
  }
  const mid = a => { a.sort((p, q) => p - q); return a[a.length >> 1] || 0; };
  return { lum: mid(lums), chroma: mid(chrs), spots: spots.length };
}

/* high-frequency energy of one window, in output-referred sigma */
function windowNoise(px, W, H) {
  // A plain mean would count every star and edge as noise, and a median lands on
  // 8-bit quantisation steps, so take a trimmed mean of the quiet middle of the
  // distribution: flat areas, sub-quantum resolution.
  const lum = [], chr = [];
  const Y = (i) => (0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]) / 255;
  const C1 = (i) => (px[i] - px[i + 2]) / 255;                       // red - blue
  const C2 = (i) => (px[i + 1] - (px[i] + px[i + 2]) * 0.5) / 255;   // green - magenta
  const lap = (f, i) => Math.abs(4 * f(i) - f(i - 4) - f(i + 4) - f(i - W * 4) - f(i + W * 4));
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const i = (y * W + x) * 4;
      lum.push(lap(Y, i));
      chr.push(Math.max(lap(C1, i), lap(C2, i)));
    }
  }
  const band = a => {
    a.sort((p, q) => p - q);
    const lo = Math.floor(a.length * 0.45), hi = Math.floor(a.length * 0.90);
    let t = 0; for (let i = lo; i < hi; i++) t += a[i];
    return t / Math.max(1, hi - lo);
  };
  const k = 1.253 / Math.sqrt(20);   // mean|.| -> sigma, undo the Laplacian gain
  return { lum: band(lum) * k, chroma: band(chr) * k };
}

async function autoDenoise() {
  const im = IM();
  if (!im) { toast('Open a photo first'); return null; }
  // noise only means something at 1:1, so a raw still on its half-size copy waits for the full decode
  if (im.path && im.stage !== 'full' && typeof ensureStage === 'function') {
    await busy('Loading full resolution to measure noise');
    try { await ensureStage(im, 'full'); } catch (e) { /* measure what there is */ } finally { busy(null); }
    if (im !== IM()) return null;
  }
  const n = measureNoise(im);
  const s = im.s;
  // floors: sensor read noise below these is not worth smoothing
  // calibrated against underexposed high-ISO night frames: a lifted one measures
  // around 3.5 / 3.0 and wants roughly 0.35 luminance, 0.55 colour
  s.nrLum = +clamp((n.lum - 0.0012) * 150, 0, 0.75).toFixed(2);
  s.nrColor = +clamp((n.chroma - 0.0010) * 260, 0, 0.90).toFixed(2);
  // heavy smoothing needs a higher sharpening threshold or it re-etches the grain
  if (s.nrDetail === undefined) s.nrDetail = 50;
  // more smoothing needs a higher detail threshold to hold edges and stars
  s.nrDetail = Math.round(clamp(45 + s.nrLum * 45, 45, 85));
  if (s.sharpen > 0 && s.nrLum > 0.25) s.sharpDetail = Math.max(s.sharpDetail, 60);
  syncAll();
  requestRender(true);
  toast(`Noise ${(n.lum * 1000).toFixed(1)} lum / ${(n.chroma * 1000).toFixed(1)} colour → NR ${s.nrLum} / ${s.nrColor}`);
  return { n, applied: { nrLum: s.nrLum, nrColor: s.nrColor } };
}


/* ---------------- colour grading wheels ---------------- */
function buildWheel(host) {
  if (!host) return;
  clearGroup('cg'); host.innerHTML = '';
  const k = A.cgRange || 'sh';
  const cv = document.createElement('canvas');
  cv.className = 'wheel'; cv.width = 320; cv.height = 320;
  host.append(cv);
  const sliders = document.createElement('div'); host.append(sliders);
  sl(sliders, k + 'Lum', 'Luminance', -100, 100, 1, 0, 'int', () => S(), 'cg');
  sl(sliders, k + 'Sat', 'Saturation', 0, 100, 1, 0, 'int', () => S(), 'cg');

  const draw = () => {
    const g = cv.getContext('2d'), R = 160, cx = 160, cy = 160;
    g.clearRect(0, 0, 320, 320);
    // hue around, saturation outward
    const img = g.createImageData(320, 320);
    for (let y = 0; y < 320; y++) for (let x = 0; x < 320; x++) {
      const dx = x - cx, dy = y - cy, r = Math.hypot(dx, dy);
      const i = (y * 320 + x) * 4;
      if (r > R) { img.data[i + 3] = 0; continue; }
      const hue = (Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360;
      const sat = Math.min(1, r / R);
      const c = hsv2rgbJS(hue, sat * 0.92, 1);
      img.data[i] = c[0] * 255; img.data[i + 1] = c[1] * 255; img.data[i + 2] = c[2] * 255;
      img.data[i + 3] = 255 * Math.min(1, (R - r) / 2);      // soft rim
    }
    g.putImageData(img, 0, 0);
    // darken toward the middle so the neutral centre reads as neutral
    const grd = g.createRadialGradient(cx, cy, 0, cx, cy, R);
    grd.addColorStop(0, 'rgba(13,17,22,.92)');
    grd.addColorStop(.55, 'rgba(13,17,22,0)');
    g.globalCompositeOperation = 'source-atop';
    g.fillStyle = grd; g.beginPath(); g.arc(cx, cy, R, 0, 6.2832); g.fill();
    g.globalCompositeOperation = 'source-over';
    g.strokeStyle = 'rgba(255,255,255,.10)'; g.lineWidth = 1;
    g.beginPath(); g.arc(cx, cy, R - .5, 0, 6.2832); g.stroke();
    g.beginPath(); g.arc(cx, cy, R * .5, 0, 6.2832); g.stroke();
    // the puck
    const s = S(), hue = s[k + 'Hue'] || 0, sat = (s[k + 'Sat'] || 0) / 100;
    const px = cx + Math.cos(hue * Math.PI / 180) * sat * R;
    const py = cy + Math.sin(hue * Math.PI / 180) * sat * R;
    g.beginPath(); g.moveTo(cx, cy); g.lineTo(px, py);
    g.strokeStyle = 'rgba(255,255,255,.28)'; g.stroke();
    const col = hsv2rgbJS(hue, sat * .92, 1);
    g.beginPath(); g.arc(px, py, 11, 0, 6.2832);
    g.fillStyle = `rgb(${col.map(v => Math.round(v * 255)).join(',')})`;
    g.strokeStyle = '#0d1116'; g.lineWidth = 3; g.fill(); g.stroke();
    g.strokeStyle = 'rgba(255,255,255,.85)'; g.lineWidth = 1.5; g.stroke();
  };

  const set = (ev) => {
    const r = cv.getBoundingClientRect();
    const dx = (ev.clientX - r.left) / r.width * 320 - 160;
    const dy = (ev.clientY - r.top) / r.height * 320 - 160;
    const s = S();
    s[k + 'Hue'] = Math.round(((Math.atan2(dy, dx) * 180 / Math.PI) + 360) % 360);
    s[k + 'Sat'] = Math.round(clamp(Math.hypot(dx, dy) / 160, 0, 1) * 100);
    ctrls.forEach(c => c.sync && c.sync());
    draw(); requestRender(false);
  };
  cv.addEventListener('pointerdown', e => {
    if (A.cur < 0) return;
    e.preventDefault(); cv.setPointerCapture(e.pointerId); set(e);
    const mv = ev => set(ev);
    const up = () => { cv.removeEventListener('pointermove', mv); cv.removeEventListener('pointerup', up); requestRender(true); };
    cv.addEventListener('pointermove', mv); cv.addEventListener('pointerup', up);
  });
  cv.addEventListener('dblclick', () => {
    const s = S();
    s[k + 'Sat'] = 0; s[k + 'Lum'] = 0;
    ctrls.forEach(c => c.sync && c.sync());
    draw(); requestRender(true);
  });
  const o = { grp: 'cg', sync: draw };
  ctrls.push(o); draw();
}

/* ---------------- filmstrip ---------------- */
function buildStrip() {
  const st = $('#strip'); st.innerHTML = '';
  if (!A.imgs.length) { st.innerHTML = '<div class="striphint">Filmstrip<br>drop files anywhere</div>'; return; }
  A.imgs.forEach((im, i) => {
    const d = document.createElement('div'); d.className = 'thumb' + (i === A.cur ? ' sel' : '') + (im.dirty ? ' is-edited' : '');
    d.innerHTML = (im.thumb ? `<img src="${im.thumb}" alt="">` : '<img alt="">') + `<div class="n">${im.name.slice(0, 12)}</div>` +
      '<div class="edited"></div>';
    d.addEventListener('click', () => selectImage(i));
    st.append(d);
  });
}
/* ============================================================
   p2: WebGL2 engine — shaders, FBOs, pipeline
   ============================================================ */

let gl, GLQ, PROG = {}, FBO = {}, LUTTEX = null, BRUSHTEX = [], floatOK = true;

const VS = `#version 300 es
in vec2 p; out vec2 v;
void main(){ v = p*0.5+0.5; gl_Position = vec4(p,0.,1.); }`;

const VS_FLIP = `#version 300 es
in vec2 p; out vec2 v;
void main(){ v = p*0.5+0.5; gl_Position = vec4(p.x,-p.y,0.,1.); }`;

const COMMON = `
precision highp float; precision highp sampler2D; precision highp sampler3D;
const vec3 LW = vec3(0.2126,0.7152,0.0722);
float luma(vec3 c){ return dot(c,LW); }
vec3 s2l(vec3 c){ c=max(c,0.); return mix(c/12.92, pow((c+0.055)/1.055, vec3(2.4)), step(vec3(0.04045),c)); }
vec3 l2s(vec3 c){ c=max(c,0.); return mix(c*12.92, 1.055*pow(c,vec3(1./2.4))-0.055, step(vec3(0.0031308),c)); }
vec3 rgb2hsv(vec3 c){
  vec4 K = vec4(0., -1./3., 2./3., -1.);
  vec4 p = mix(vec4(c.bg,K.wz), vec4(c.gb,K.xy), step(c.b,c.g));
  vec4 q = mix(vec4(p.xyw,c.r), vec4(c.r,p.yzx), step(p.x,c.r));
  float d = q.x-min(q.w,q.y);
  return vec3(abs(q.z+(q.w-q.y)/(6.*d+1e-10)), d/(q.x+1e-10), q.x);
}
vec3 hsv2rgb(vec3 c){
  vec4 K = vec4(1., 2./3., 1./3., 3.);
  vec3 p = abs(fract(c.xxx+K.xyz)*6.-K.www);
  return c.z*mix(K.xxx, clamp(p-K.xxx,0.,1.), c.y);
}
vec3 wbGain(float tp, float tn){
  tp/=100.; tn/=100.;
  return vec3(1.+tp*0.42+tn*0.06, 1.-tn*0.34-abs(tp)*0.015, 1.-tp*0.42+tn*0.06);
}
// Highlights, measured in stops from middle grey: nothing at or below mid-grey
// moves, the effect builds to full strength by white, and pulling back reaches
// further the brighter a tone is past white, so a raw's blown sky comes back.
// The whole pixel is scaled, so hue holds, and the curve never folds over (the
// old one made pure white darker than 90% grey at -100).
// -100: 70% -> 60%, 90% -> 67%, white -> 74%, 4x over white -> 87%
// +100: 70% -> 77%, 80% -> 93%
vec3 hiOp(vec3 c, float hi){
  float L = luma(c);
  if(hi==0. || L<=1e-6) return c;
  float e = log2(L/0.18);
  float w = smoothstep(0.2,2.4,e);
  float s = hi<0. ? 1.0+0.6*max(e-2.4739,0.) : 0.62*(1.-0.6*smoothstep(2.0739,3.4739,e));
  return c*exp2(hi*w*s);
}
// exposure/contrast/hi/sh/sat/wb applied in linear light
vec3 toneOps(vec3 c, float ex, float con, float hi, float sh, float sat, float tp, float tn){
  c *= wbGain(tp,tn);
  c *= exp2(ex);
  float L = max(luma(c),0.);
  float t = L/(L+1.0);
  c = hiOp(c, hi);
  if(sh!=0.){ c *= 1.+sh*(1.-smoothstep(0.02,0.34,t))*1.7; }
  if(con!=0.){ c = 0.18*pow(max(c,1e-5)/0.18, vec3(1.+con*0.7)); }
  if(sat!=0.){ float g = luma(c); c = mix(vec3(g), c, 1.+sat); }
  return c;
}`;

/* ---------- pass 1 : geometry + white balance + tone ---------- */
const FS_BASE = `#version 300 es
${COMMON}
uniform sampler2D uSrc;
uniform vec2 uSrcSize, uOutSize, uVS, uVO, uCenter;
uniform mat2 uM;
uniform float uSrcLinear, uTemp, uTint, uExp;
uniform vec2 uPix;      // photo pixels under one output pixel, along each axis
uniform int uSS;        // taps per axis: a zoomed-out view averages what it covers instead of skipping pixels
in vec2 v; out vec4 o;
void main(){
  vec2 iuv = (v-0.5)*uVS + uVO;
  vec2 q = (iuv-0.5)*uOutSize;
  vec2 sp = uCenter + uM*q;
  vec2 uv = sp/uSrcSize;
  vec3 c;
  if(any(lessThan(uv,vec2(0.))) || any(greaterThan(uv,vec2(1.)))) { o=vec4(0.,0.,0.,1.); return; }
  vec4 t;
  if(uSS <= 1) t = texture(uSrc, uv);
  else {
    t = vec4(0.);
    float n = float(uSS);
    for(int j=0;j<4;j++){ if(j>=uSS) break;
      for(int i=0;i<4;i++){ if(i>=uSS) break;
        vec2 d = (vec2(float(i),float(j))+0.5)/n - 0.5;
        t += texture(uSrc, clamp((uCenter + uM*(q + d*uPix))/uSrcSize, vec2(0.), vec2(1.)));
      } }
    t /= n*n;
  }
  c = uSrcLinear>0.5 ? max(t.rgb,0.) : s2l(t.rgb);
  c *= wbGain(uTemp,uTint);
  c *= exp2(uExp);
  // tone (highlights, shadows, whites, blacks, contrast), dehaze and clarity
  // happen next, regionally, in tone.js
  o = vec4(max(c,0.),1.);
}`;

/* ---------- separable blur ---------- */
const FS_BLUR = `#version 300 es
${COMMON}
uniform sampler2D uTex; uniform vec2 uDir;
in vec2 v; out vec4 o;
void main(){
  vec3 s = texture(uTex,v).rgb*0.2270270;
  s += (texture(uTex,v+uDir*1.3846).rgb + texture(uTex,v-uDir*1.3846).rgb)*0.3162162;
  s += (texture(uTex,v+uDir*3.2307).rgb + texture(uTex,v-uDir*3.2307).rgb)*0.0702702;
  o = vec4(s,1.);
}`;

/* ---------- downsample (for histogram) ---------- */
const FS_DS = `#version 300 es
${COMMON}
uniform sampler2D uTex; in vec2 v; out vec4 o;
void main(){ o = texture(uTex,v); }`;

/* ---------- half size: each texel the mean of a 2x2 block (one bilinear tap at its centre) ---------- */
const FS_HALF = `#version 300 es
${COMMON}
uniform sampler2D uTex; uniform vec2 uK; in vec2 v; out vec4 o;
void main(){ o = texture(uTex, v*uK); }`;

/* ---------- display ---------- */
const FS_SHOW = `#version 300 es
${COMMON}
uniform sampler2D uTex, uRaw; uniform float uSplit, uBefore;
in vec2 v; out vec4 o;
void main(){
  vec3 c = texture(uTex,v).rgb;
  if(uBefore>0.5){
    if(uSplit<0.5 || v.x < uSplit) c = l2s(texture(uRaw,v).rgb);
    if(uSplit>0.5 && abs(v.x-uSplit)<0.0012) c = vec3(0.9,0.65,0.24);
  }
  o = vec4(c,1.);
}`;

/* ---------- pass 3 : the developer ---------- */
const FS_FINAL = `#version 300 es
${COMMON}
#define MAXM 16
precision highp sampler2DArray;
uniform sampler2D uBase, uBlur, uBlur2, uLUT;
uniform sampler2DArray uMaskArr;                    // one layer per mask (maskgpu.js)
uniform vec3 uOvColor; uniform float uOvOpacity;
uniform vec2 uTexel, uVS, uVO;
uniform float uAspect, uSeed;
uniform float uTexture, uVib, uSat, uTexR, uHasLBlur;
uniform sampler2D uLBlur;
uniform sampler3D uProf; uniform float uProfOn, uProfSize, uProfAmt;
uniform float uSharp, uSharpR, uSharpD, uNrL, uNrC, uNrD;
uniform float uVig, uVigF, uVigR, uGrain, uGrainS;
uniform vec3 uCGs, uCGm, uCGh; uniform float uCGbal; uniform vec3 uCGlum;
uniform float uHslH[8], uHslS[8], uHslL[8], uHslC[8];
uniform int uMCount, uShowMask;
// each mask's adjustments, one row of 16 texels per mask (packMaskParams):
//  0 temp/100 tint/100 exposure contrast | 1 highlights shadows whites blacks
//  2 texture clarity dehaze saturation   | 3 hue/360 sharpness noise moire
//  4 defringe, colour tint (rgb)         | 5-7 grading sh/mid/hi (rgb offset, lum)
//  8 denoise x, sharpen x, helper, legacy | 9 weight (Amount, visible), balance
uniform highp sampler2D uMPar;
uniform float uHasB; uniform vec3 uAirL;
#define MP(k,i) texelFetch(uMPar, ivec2(k,i), 0)
/*TONE_GLSL*/
#define MAXRE 8
uniform vec4 uRE[MAXRE]; uniform int uRECount; uniform float uREDark;
in vec2 v; out vec4 o;

float hash(vec2 p){ return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453); }

void main(){
  vec2 iuv = (v-0.5)*uVS + uVO;
  vec3 c = texture(uBase,v).rgb;
  vec3 low = texture(uBlur,v).rgb;

  // Mask weights are needed before denoising, not after: a mask can scale how
  // much noise reduction and sharpening reach its region, so a subject can be
  // left crisp while the sky behind it is smoothed hard.
  // each mask's coverage was rendered into its own layer (components combined,
  // feathered, edged, inverted); here it is only scaled by Amount (and 0 if hidden)
  float mc[MAXM];
  for(int i=0;i<MAXM;i++) mc[i] = (i<uMCount) ? texture(uMaskArr, vec3(v, float(i))).r*MP(9,i).x : 0.0;
  // Local adjustments as per-pixel parameters: every mask's sliders, weighted by its
  // coverage here (times Amount), summed. Each operation below then runs once with
  // these, the same way the global sliders do, so a local Highlights is the same
  // regional curve as the global one and overlapping masks simply add up.
  float nrScale = 1.0, shScale = 1.0;
  vec4 L0 = vec4(0.), L1 = vec4(0.), L2 = vec4(0.), L3 = vec4(0.), L4 = vec4(0.), L5 = vec4(0.), L6 = vec4(0.), L7 = vec4(0.);
  float Lbal = 0.;
  vec4 Mh0 = vec4(0.), Mh1 = vec4(0.), Ms0 = vec4(0.), Ms1 = vec4(0.), Ml0 = vec4(0.), Ml1 = vec4(0.);   // local colour mixer
  for(int i=0;i<MAXM;i++){
    if(i>=uMCount) break;
    vec4 f8 = MP(8,i);
    if(f8.z > 0.5) continue;                           // helpers only shape other masks
    float w = mc[i];
    if(w <= 0.0005) continue;
    nrScale *= mix(1.0, f8.x, min(w,1.));
    shScale *= mix(1.0, f8.y, min(w,1.));
    if(f8.w < 0.5){ L0 += w*MP(0,i); L1 += w*MP(1,i); L2 += w*MP(2,i); }   // legacy masks: below
    L3 += w*MP(3,i); L4 += w*MP(4,i); L5 += w*MP(5,i); L6 += w*MP(6,i); L7 += w*MP(7,i);
    Lbal += w*MP(9,i).y;
    Mh0 += w*MP(10,i); Mh1 += w*MP(11,i); Ms0 += w*MP(12,i); Ms1 += w*MP(13,i); Ml0 += w*MP(14,i); Ml1 += w*MP(15,i);
  }
  float nz = L3.z, keepNR = 1. + min(nz, 0.);           // Noise: + smooths more, - less
  float nrL = clamp(uNrL*nrScale*keepNR + max(nz,0.)*0.7, 0.0, 1.0);
  float nrC = clamp(uNrC*nrScale*keepNR + max(nz,0.)*0.5 + max(L3.w,0.)*0.9, 0.0, 1.0);   // Moiré: colour smoothing
  // how much of an edge this is, for Defringe
  float edgeF = clamp(abs(luma(c)-luma(low))/max(luma(low),0.02)*3., 0., 1.);

  // --- noise reduction: two rings for luminance, a chroma pyramid for colour ---
  if(nrL>0.001){
    float lc = luma(c);
    float sg = 0.014 + 0.20*nrL;
    vec3 acc = c; float ws = 1.;
    for(int i=0;i<8;i++){
      float a = float(i)*0.7853981 + 0.3927;
      vec2 dir = vec2(cos(a),sin(a));
      vec3 s1 = texture(uBase, v+dir*uTexel*1.5).rgb;
      vec3 s2 = texture(uBase, v+dir*uTexel*3.1).rgb;
      float d1 = luma(s1)-lc, d2 = luma(s2)-lc;
      float w1 = exp(-d1*d1/(sg*sg));
      float w2 = 0.55*exp(-d2*d2/(sg*sg));
      acc += s1*w1 + s2*w2; ws += w1 + w2;
    }
    vec3 den = acc/ws;
    // Split into a smoothed base and a detail layer, then soft-threshold the
    // detail: anything smaller than the noise floor is dropped, anything above
    // it is returned untouched. Edges and stars come back at full strength
    // instead of being averaged away.
    vec3 d = c - den;
    float dl = luma(d);
    float thr = (0.004 + 0.02*nrL) * (1.0 - 0.92*uNrD);
    float keep = max(abs(dl) - thr, 0.0);
    float scale = abs(dl) > 1e-6 ? keep/abs(dl) : 0.0;
    // a floor so heavily smoothed areas keep some microtexture and don't go plastic
    scale = max(scale, 0.10*uNrD);
    c = den + d*scale;
  }
  if(nrC>0.001){
    float lc = luma(c);
    vec3 coarse = texture(uBlur2, v).rgb;
    vec3 ref = mix(low, coarse, clamp(nrC*1.3-0.25,0.,1.));
    vec3 chroma = ref - vec3(luma(ref));
    c = mix(c, vec3(lc)+chroma, clamp(nrC,0.,1.)*0.95);
  }

  // --- small-radius reference for texture / sharpen ---
  vec3 sm = c*0.36;
  sm += (texture(uBase,v+vec2(uTexel.x,0.)*uSharpR).rgb + texture(uBase,v-vec2(uTexel.x,0.)*uSharpR).rgb)*0.16;
  sm += (texture(uBase,v+vec2(0.,uTexel.y)*uSharpR).rgb + texture(uBase,v-vec2(0.,uTexel.y)*uSharpR).rgb)*0.16;

  // --- red eye ---
  // Only pixels that are strongly red inside a spot change, so an oversized circle
  // still leaves the iris, the eyelid and the white catchlight alone. Redness is
  // judged on display values: in linear light ordinary skin reads as nearly as red.
  // Skin, brown irises and pink eyelids score 0.2-0.45; a red pupil 0.6-0.9.
  for(int i=0;i<MAXRE;i++){
    if(i>=uRECount) break;
    vec4 e = uRE[i];
    vec2 p = iuv-e.xy; p.x *= uAspect;
    float sw = 1.-smoothstep(0.85,1.,length(p)/max(e.z,1e-5));
    if(sw<=0.) continue;
    vec3 dsp = l2s(max(c,0.));
    float red = (dsp.r-max(dsp.g,dsp.b))/max(dsp.r,1e-3);
    float rw = smoothstep(0.37,0.55,red)*smoothstep(0.06,0.16,dsp.r);
    float n = 0.5*(c.g+c.b);
    c = mix(c, vec3(n)*mix(1.,0.25,uREDark), sw*rw);
  }

  // --- masks made before 1.12: their first sliders the way they were applied then ---
  for(int i=0;i<MAXM;i++){
    if(i>=uMCount) break;
    vec4 f8 = MP(8,i);
    if(f8.z > 0.5 || f8.w < 0.5) continue;
    float w = mc[i];
    if(w<=0.001) continue;
    vec4 a0 = MP(0,i), a1 = MP(1,i), a2 = MP(2,i);
    vec3 m = toneOps(c, a0.z, a0.w, a1.x, a1.y, a2.w, a0.x*100., a0.y*100.);
    if(a2.x!=0.) m += (c-sm)*a2.x*2.2;
    c = mix(c, m, w);
  }

  // --- local light: white balance, exposure, dehaze, regional tone, clarity, contrast ---
  if(L0 != vec4(0.) || L1 != vec4(0.) || L2.y != 0. || L2.z != 0.){
    float l0 = log2(max(luma(c),1e-6)) - LOG_MID;
    c *= wbGain(L0.x*100., L0.y*100.)*exp2(L0.z);
    // the edge-aware base layer the global tone used (tone.js keeps it in alpha)
    float B = uHasB > 0.5 ? texture(uBase, v).a : log2(max(luma(low),1e-6)) - LOG_MID;
    if(L2.z > 0.){
      // haze transmission from the smooth dark channel against the photo's haze colour,
      // capped the way the global Dehaze is (at most ~4x gain)
      float amt = clamp(L2.z, 0., 1.5);
      vec3 rl = (low*wbGain(L0.x*100., L0.y*100.)*exp2(L0.z))/max(uAirL, vec3(1e-4));
      float t = 1. - min(0.95, 0.85*amt)*clamp(min(rl.r, min(rl.g, rl.b)), 0., 1.);
      t = max(t, mix(0.5, 0.24, clamp(amt, 0., 1.)));
      c = max((c - uAirL)/t + uAirL, 0.);
    } else if(L2.z < 0.){
      vec3 veil = uAirL*min(1., 0.6*max(luma(c),0.02)/max(luma(uAirL),1e-4) + 0.25);
      c = mix(c, veil, clamp(-L2.z, 0., 1.5)*0.35);
    }
    float l = log2(max(luma(c),1e-6)) - LOG_MID;
    B += l - l0;                                       // exposure and haze are smooth: they move the base
    float Bn = fWh(B, L1.z); Bn = fHi(Bn, L1.x); Bn = fSh(Bn, L1.y); Bn = fBl(Bn, L1.w);
    float ln = l + (Bn - B);
    if(L2.y != 0.){
      float lf = log2(max(luma(sm),1e-6)) - LOG_MID + (l - l0);
      float band = clamp(lf - B, -1.5, 1.5);
      float quiet = smoothstep(0.02, 0.08, abs(band));
      float mid = 1. - smoothstep(1.2, 4.0, abs(B + 0.4));
      ln += L2.y*(L2.y > 0. ? 0.75 : 0.6)*band*mid*quiet;
    }
    c *= exp2(ln - l);
    if(L0.w != 0.) c = 0.18*pow(max(c,1e-5)/0.18, vec3(1.+L0.w*0.7));
  }

  // dehaze and clarity are applied regionally before this pass (tone.js)
  // --- texture: the band between a very light smoothing and the light blur ---
  // fine edges and surface detail; not the finest pixel noise, not big shapes
  float texAmt = uTexture + L2.x;
  if(texAmt!=0. && uHasLBlur>0.5){
    vec2 tr = uTexel*uTexR;
    vec3 f = c*0.4 + (texture(uBase,v+vec2(tr.x,0.)).rgb + texture(uBase,v-vec2(tr.x,0.)).rgb
                    + texture(uBase,v+vec2(0.,tr.y)).rgb + texture(uBase,v-vec2(0.,tr.y)).rgb)*0.15;
    float lf = log2(max(luma(f),1e-6));
    float lg = texture(uLBlur,v).r;
    float band = clamp(lf - lg, -1.5, 1.5);
    float dark = smoothstep(-11.,-7.,lf);                 // leave deep-shadow noise alone
    c = max(c*exp2(texAmt*(texAmt>0.?1.15:0.9)*band*dark), 0.);
  } else if(texAmt!=0.) c = max(c+(c-sm)*texAmt*1.8, 0.);

  // --- sharpen (unsharp with detail threshold) ---
  float shAmt = uSharp*shScale + max(L3.y, 0.)*0.8;
  if(shAmt>0.001){
    vec3 hi = c-sm;
    float e = clamp((abs(luma(hi))-0.004*(1.-uSharpD))*24.,0.,1.);
    c = max(c + hi*shAmt*2.2*mix(1.,e,uSharpD), 0.);
  }
  if(L3.y < 0.) c = mix(c, sm, clamp(-L3.y, 0., 1.)*0.8);   // negative Sharpness softens

  // --- to display space ---
  vec3 d = clamp(l2s(c),0.,1.);

  // --- profile: a 3D table in display space; amount 0-2 (100% = as made) ---
  if(uProfOn>0.5){
    vec3 q = d*((uProfSize-1.)/uProfSize) + 0.5/uProfSize;
    vec3 lt = texture(uProf, q).rgb;
    d = clamp(d + (lt - d)*uProfAmt, 0., 1.);
  }

  // --- tone curve : per-channel then master ---
  d.r = texture(uLUT, vec2(d.r,0.5)).r;
  d.g = texture(uLUT, vec2(d.g,0.5)).g;
  d.b = texture(uLUT, vec2(d.b,0.5)).b;
  d.r = texture(uLUT, vec2(d.r,0.5)).a;
  d.g = texture(uLUT, vec2(d.g,0.5)).a;
  d.b = texture(uLUT, vec2(d.b,0.5)).a;

  // --- HSL by band ---
  {
    vec3 hs = rgb2hsv(d);
    float H = hs.x*360.;
    float hAdj=0., sAdj=0., lAdj=0.;
    // the global mixer plus each mask's, weighted by its coverage here
    float mh[8] = float[8](Mh0.x,Mh0.y,Mh0.z,Mh0.w,Mh1.x,Mh1.y,Mh1.z,Mh1.w);
    float ms[8] = float[8](Ms0.x,Ms0.y,Ms0.z,Ms0.w,Ms1.x,Ms1.y,Ms1.z,Ms1.w);
    float ml[8] = float[8](Ml0.x,Ml0.y,Ml0.z,Ml0.w,Ml1.x,Ml1.y,Ml1.z,Ml1.w);
    for(int i=0;i<8;i++){
      float ctr = uHslC[i];
      float dh = abs(H-ctr); dh = min(dh,360.-dh);
      float w = 1.-smoothstep(22.,58.,dh);
      w *= smoothstep(0.03,0.14,hs.y);
      hAdj += w*(uHslH[i]+mh[i]); sAdj += w*(uHslS[i]+ms[i]); lAdj += w*(uHslL[i]+ml[i]);
    }
    if(hAdj!=0.||sAdj!=0.||lAdj!=0.){
      hs.x = fract(hs.x + hAdj*0.00055);
      hs.y = clamp(hs.y*(1.+sAdj*0.011),0.,1.);
      hs.z = clamp(hs.z*(1.+lAdj*0.0085),0.,1.);
      d = hsv2rgb(hs);
    }
  }

  // --- local hue shift and defringe ---
  if(L3.x != 0.){ vec3 hs = rgb2hsv(d); hs.x = fract(hs.x + L3.x); d = hsv2rgb(hs); }
  if(L4.x > 0.){
    // purple and green edges: colour fringes where a dark edge meets a bright one
    vec3 hs = rgb2hsv(d); float H = hs.x*360.;
    float purple = 1.-smoothstep(25.,45.,abs(H-290.)), green = 1.-smoothstep(25.,45.,abs(H-115.));
    float f = max(purple, green*0.8)*smoothstep(0.15,0.35,hs.y)*edgeF;
    d = mix(d, vec3(luma(d)), clamp(L4.x*f*1.3, 0., 1.));
  }

  // --- color grading (global plus local) ---
  vec3 cgS = uCGs + L5.rgb, cgM = uCGm + L6.rgb, cgH = uCGh + L7.rgb;
  vec3 cgL = uCGlum + vec3(L5.w, L6.w, L7.w);
  if(cgS!=vec3(0.)||cgM!=vec3(0.)||cgH!=vec3(0.)||cgL!=vec3(0.)){
    float L = clamp(luma(d)+(uCGbal+Lbal)*0.3,0.,1.);
    float ws = 1.-smoothstep(0.0,0.55,L);
    float wh = smoothstep(0.45,1.0,L);
    float wm = clamp(1.-ws-wh,0.,1.);
    d = clamp(d + cgS*ws + cgM*wm + cgH*wh, 0., 1.);
    float lift = cgL.x*ws + cgL.y*wm + cgL.z*wh;
    if(lift!=0.) d = clamp(d + lift*0.25*(1.-abs(luma(d)*2.-1.)*0.4), 0., 1.);
  }
  // --- local colour: a tint that keeps the brightness ---
  if(L4.yzw != vec3(0.)){
    // like a coloured filter: each channel scaled, then the brightness put back
    float g0 = luma(d); vec3 t = d*max(1. + L4.yzw*1.6, 0.);
    d = clamp(t*(g0/max(luma(t),1e-4)), 0., 1.);
  }

  // --- vibrance / saturation ---
  {
    float mx = max(d.r,max(d.g,d.b)), mn = min(d.r,min(d.g,d.b));
    float sat = mx>1e-4 ? (mx-mn)/mx : 0., g = luma(d);
    if(uVib!=0.){
      // vibrance: muted colours move most, saturated ones barely, and skin
      // (orange hues of moderate saturation) is protected when boosting
      vec3 hs = rgb2hsv(d);
      float hdeg = hs.x*360.;
      float skin = (1.-smoothstep(8.,22.,abs(hdeg-28.)))*smoothstep(0.12,0.25,hs.y)*(1.-smoothstep(0.55,0.75,hs.y))*smoothstep(0.15,0.3,hs.z);
      float w = pow(1.-clamp(sat,0.,1.), 1.6);
      if(uVib>0.) w *= 1.-0.75*skin;
      d = clamp(mix(vec3(g), d, 1.+uVib*w*1.25), 0., 1.);
    }
    float satAmt = uSat + L2.w;
    if(satAmt!=0.) d = clamp(mix(vec3(luma(d)), d, 1.+satAmt), 0., 1.);
  }

  // --- vignette ---
  if(uVig!=0.){
    vec2 p = (iuv-0.5); p.x *= uAspect;
    float r = length(p)/(0.7071*mix(1.,1.28,uVigR));
    float f = clamp(uVigF/100.,0.02,1.);
    float m = smoothstep(1.0,1.0-f,r);
    d = clamp(d*(1.+uVig*(1.-m)*0.95),0.,1.);
  }
  // --- grain ---
  if(uGrain>0.001){
    float sc = mix(1400.,220.,uGrainS/100.);
    float n = hash(floor(iuv*sc)+uSeed)-0.5;
    d = clamp(d + n*uGrain*0.16*(1.-abs(luma(d)-0.4)*0.6), 0., 1.);
  }

  if(uShowMask>=0){
    float w = texture(uMaskArr, vec3(v, float(uShowMask))).r;
    d = mix(d, uOvColor, w*uOvOpacity);
  }
  o = vec4(d,1.);
}`;

/* the tone curves come from tone.js; if it ever failed to load, local tone does nothing */
const FALLBACK_TONE_GLSL = `const float LOG_MID = -2.4739312;
float fWh(float e, float a){ return e; } float fHi(float e, float a){ return e; }
float fSh(float e, float a){ return e; } float fBl(float e, float a){ return e; }`;

/* every mask's adjustments as one row of 10 RGBA32F texels (see FS_FINAL) */
let _mparTex = null;
const MPAR_W = 16;                                     // texels per mask: 10 sliders + 6 colour mixer
const _mparBuf = new Float32Array(MAXM * MPAR_W * 4);
function packMaskParams(masks, n, cg) {
  const b = _mparBuf; b.fill(0);
  for (let i = 0; i < n; i++) {
    const m = masks[i], a = Object.assign(defMaskAdj(), m.adj), o = i * MPAR_W * 4;
    const put = (k, v) => b.set(v, o + k * 4);
    const col = a.colorS ? hsv2rgbJS(a.colorH, 1, 1).map(x => (x - 0.5) * a.colorS / 100 * 0.6) : [0, 0, 0];
    put(0, [a.temp / 100, a.tint / 100, a.exposure, a.contrast]);
    put(1, [a.highlights, a.shadows, a.whites, a.blacks]);
    put(2, [a.texture, a.clarity, a.dehaze, a.saturation]);
    put(3, [a.hue / 360, a.sharpness, a.noise, a.moire]);
    put(4, [a.defringe, col[0], col[1], col[2]]);
    put(5, cg(a.shHue, a.shSat).concat([a.shLum / 100]));
    put(6, cg(a.miHue, a.miSat).concat([a.miLum / 100]));
    put(7, cg(a.hiHue, a.hiSat).concat([a.hiLum / 100]));
    put(8, [a.nr, a.sharp, m.helper ? 1 : 0, a.legacyTone ? 1 : 0]);
    put(9, [m.visible === false ? 0 : (m.amount === undefined ? 100 : m.amount) / 100, a.cgBal / 100, 0, 0]);
    // colour mixer: hue, saturation, luminance for the eight bands, two texels each
    const band = (arr, k) => { const v = Array.isArray(arr) ? arr : []; put(k, [0, 1, 2, 3].map(j => +v[j] || 0)); put(k + 1, [4, 5, 6, 7].map(j => +v[j] || 0)); };
    band(a.mixH, 10); band(a.mixS, 12); band(a.mixL, 14);
  }
  gl.activeTexture(gl.TEXTURE11);                       // its own unit: never disturb another binding
  if (!_mparTex) {
    _mparTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, _mparTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, MPAR_W, MAXM);
  }
  gl.bindTexture(gl.TEXTURE_2D, _mparTex);
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, MPAR_W, MAXM, gl.RGBA, gl.FLOAT, b);
  return _mparTex;
}

let _emptyArr = null;
function emptyMaskArray() {
  if (_emptyArr) return _emptyArr;
  _emptyArr = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D_ARRAY, _emptyArr);
  gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.R8, 1, 1, 1);
  return _emptyArr;
}

/* ---------------- gl plumbing ---------------- */
function compile(vsrc, fsrc) {
  const p = gl.createProgram();
  for (const [t, s] of [[gl.VERTEX_SHADER, vsrc], [gl.FRAGMENT_SHADER, fsrc]]) {
    const sh = gl.createShader(t); gl.shaderSource(sh, s); gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      console.error(gl.getShaderInfoLog(sh), s.split('\n').map((l, i) => (i + 1) + ' ' + l).join('\n'));
      throw new Error('shader compile failed');
    }
    gl.attachShader(p, sh);
  }
  gl.bindAttribLocation(p, 0, 'p');
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  const u = {}, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) { const inf = gl.getActiveUniform(p, i); u[inf.name.replace('[0]', '')] = gl.getUniformLocation(p, inf.name); }
  return { p, u };
}

function initGL() {
  const cv = $('#gl');
  gl = cv.getContext('webgl2', { alpha: false, antialias: false, depth: false, premultipliedAlpha: false, preserveDrawingBuffer: false });
  if (!gl) { alert('This browser has no WebGL2. Try Chrome, Edge, Safari 16+ or Firefox.'); throw new Error('no webgl2'); }
  // a GPU reset (driver update, sleep, memory pressure) takes every texture with it;
  // edits are safe on disk, so save what's pending and start over with the same photo
  cv.addEventListener('webglcontextlost', e => {
    e.preventDefault();
    try { if (typeof flushEditsSync === 'function') flushEditsSync(); } catch (err) { console.error(err); }
    toast('The graphics driver was reset — reloading your photo');
    setTimeout(() => location.reload(), 700);
  });
  floatOK = !!(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'));
  gl.getExtension('OES_texture_float_linear');
  GLQ = gl.createVertexArray(); gl.bindVertexArray(GLQ);
  const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  PROG.base = compile(VS, FS_BASE);
  PROG.blur = compile(VS, FS_BLUR);
  PROG.final = compile(VS, FS_FINAL.replace('/*TONE_GLSL*/', typeof TONE_GLSL === 'string' ? TONE_GLSL : FALLBACK_TONE_GLSL));
  PROG.ds = compile(VS, FS_DS);
  PROG.half = compile(VS, FS_HALF);
  PROG.show = compile(VS_FLIP, FS_SHOW);
  if (typeof toneInit === 'function') toneInit();
  if (typeof maskGpuInit === 'function') maskGpuInit();
  if (typeof brushInit === 'function') brushInit();
  if (typeof aiGpuInit === 'function') aiGpuInit();
  LUTTEX = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, LUTTEX);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
}

function mkTex() {
  const t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 0]));
  return t;
}

/* Fixed-size (immutable) storage. On Windows the GPU process keeps noticeably less
   alongside these than alongside redefinable textures, and hands it back on delete. */
function storageTex(format, w, h) {
  const t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texStorage2D(gl.TEXTURE_2D, 1, format, w, h);
  return t;
}

function fbo(name, w, h, float) {
  w = Math.max(1, Math.round(w)); h = Math.max(1, Math.round(h));
  const f = FBO[name];
  if (f && f.w === w && f.h === h && f.float === float) return f;
  if (f) { gl.deleteTexture(f.tex); gl.deleteFramebuffer(f.fb); }
  const tex = storageTex(float && floatOK ? gl.RGBA16F : gl.RGBA8, w, h);
  const fb = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  return FBO[name] = { tex, fb, w, h, float };
}

function bindTarget(f) {
  if (f) { gl.bindFramebuffer(gl.FRAMEBUFFER, f.fb); gl.viewport(0, 0, f.w, f.h); }
  else { gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, gl.canvas.width, gl.canvas.height); }
}
function use(pr) { gl.useProgram(pr.p); return pr.u; }
function tex(unit, t) { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t); return unit; }
function draw() { gl.drawArrays(gl.TRIANGLES, 0, 3); }

/* ---------------- geometry ---------------- */
function geom(s, sw, sh) {
  const cw = Math.max(8, s.crop.w * sw), ch = Math.max(8, s.crop.h * sh);
  const a = s.straighten * Math.PI / 180;
  const ca = Math.abs(Math.cos(a)), sa = Math.abs(Math.sin(a));
  const zoom = Math.max((cw * ca + ch * sa) / cw, (cw * sa + ch * ca) / ch);
  const swap = (((s.rot90 % 4) + 4) % 4) % 2 === 1;
  const outW = swap ? ch : cw, outH = swap ? cw : ch;
  // forward: src(centered) -> flip -> rotate(a) -> zoom -> rot90 -> out
  const fx = s.flipH ? -1 : 1, fy = s.flipV ? -1 : 1;
  let M = [fx, 0, 0, fy];                    // [m00,m01,m10,m11] row-major
  const c1 = Math.cos(a), s1 = Math.sin(a);
  M = mul2([c1, -s1, s1, c1], M);
  M = mul2([zoom, 0, 0, zoom], M);
  const r = ((s.rot90 % 4) + 4) % 4, cr = Math.round(Math.cos(r * Math.PI / 2)), sr = Math.round(Math.sin(r * Math.PI / 2));
  M = mul2([cr, -sr, sr, cr], M);
  const inv = inv2(M);
  const cx = (s.crop.x + s.crop.w / 2) * sw, cy = (s.crop.y + s.crop.h / 2) * sh;
  return { outW, outH, inv, cx, cy };
}
function mul2(a, b) { return [a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3]]; }
function inv2(m) { const d = m[0] * m[3] - m[1] * m[2] || 1e-6; return [m[3] / d, -m[1] / d, -m[2] / d, m[0] / d]; }

/* ---------------- pipeline ---------------- */
function hex2lin(h) { const c = s2lJS(h); return c; }
function s2lJS(c) { return c.map(x => x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4)); }
function hsv2rgbJS(h, s, v) {
  h = ((h % 360) + 360) % 360 / 60; const i = Math.floor(h), f = h - i;
  const p = v * (1 - s), q = v * (1 - s * f), t = v * (1 - s * (1 - f));
  return [[v, t, p], [q, v, p], [p, v, t], [p, q, v], [t, p, v], [v, p, q]][i % 6];
}

let _lutKey = '';
function uploadLUT() {
  const key = JSON.stringify(S().curve);
  if (key === _lutKey) return;               // rebuilding 4 splines every frame of a drag adds up
  _lutKey = key;
  gl.bindTexture(gl.TEXTURE_2D, LUTTEX);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, 1024, 1, 0, gl.RGBA, gl.FLOAT, buildLUT());
}

/* renders the developed image into FBO 'out' at viewport size vw x vh */
function develop(im, vw, vh, VS_, VO_, forExport, tag) {
  const s = im.s, G = geom(s, im.w, im.h);
  // at fit size a full-resolution raw would be sampled one pixel in four; the half-size
  // copy is both closer to what the eye sees at that scale and cheaper to read
  const srcTex = im.texLo && vw / (VS_[0] * G.outW) <= 0.5 ? im.texLo : im.tex;
  // render targets are named per use, so an export or a low-res drag frame never
  // resizes (and so reallocates) the ones the view keeps using
  const P = forExport ? 'e' : (tag || '');
  const pre = fbo(P + 'pre', vw, vh, true);
  const bw = Math.max(2, Math.round(vw / 4)), bh = Math.max(2, Math.round(vh / 4));
  const b1 = fbo(P + 'b1', bw, bh, true);
  const b2 = fbo(P + 'b2', bw, bh, true);
  const out = fbo(P + 'out', vw, vh, false);

  // pass 1: geometry, white balance, exposure
  let u = use(PROG.base);
  bindTarget(pre);
  gl.uniform1i(u.uSrc, tex(0, srcTex));
  gl.uniform2f(u.uSrcSize, im.w, im.h);
  gl.uniform2f(u.uOutSize, G.outW, G.outH);
  gl.uniform2f(u.uVS, VS_[0], VS_[1]);
  gl.uniform2f(u.uVO, VO_[0], VO_[1]);
  gl.uniform2f(u.uCenter, G.cx, G.cy);
  gl.uniformMatrix2fv(u.uM, false, new Float32Array([G.inv[0], G.inv[2], G.inv[1], G.inv[3]]));
  gl.uniform1f(u.uSrcLinear, im.linear ? 1 : 0);
  gl.uniform1f(u.uTemp, s.temp); gl.uniform1f(u.uTint, s.tint);
  gl.uniform1f(u.uExp, s.exposure);
  {
    // how many photo pixels one output pixel covers; bilinear filtering already
    // averages about two texels, so past that the pass takes a grid of taps
    const px = VS_[0] * G.outW / vw, py = VS_[1] * G.outH / vh;
    const texel = srcTex === im.texLo && im.texLoW ? im.w / im.texLoW : srcTex === im.texLo ? 2 : 1;
    gl.uniform2f(u.uPix, px, py);
    gl.uniform1i(u.uSS, Math.max(1, Math.min(4, Math.ceil(Math.max(px, py) / texel / 2 - 0.01))));
  }
  draw();

  // regional tone, dehaze, clarity (tone.js)
  const T = toneStage(im, s, pre, vw, vh, VS_, P);
  const base = T.base || pre;

  // masks into their layers (maskgpu.js); redrawn only when their shape changes
  const MK = typeof renderMasks === 'function' ? renderMasks(im, s, vw, vh, VS_, VO_, G, P, base.tex, srcTex) : { tex: null, count: 0 };

  // pass 2 : low-frequency blur at quarter res
  u = use(PROG.blur);
  const F = 0.0062;                       // halo radius as a fraction of the frame
  const fx = F / VS_[0], fy = F * (G.outW / G.outH) / VS_[1];
  bindTarget(b1);
  gl.uniform1i(u.uTex, tex(0, base.tex));
  gl.uniform2f(u.uDir, fx, 0); draw();
  bindTarget(b2);
  gl.uniform1i(u.uTex, tex(0, b1.tex));
  gl.uniform2f(u.uDir, 0, fy); draw();
  // a much coarser level: chroma blotches are low frequency and the quarter-res
  // blur above is far too fine to reach them
  const cw2 = Math.max(2, Math.round(vw / 16)), ch2 = Math.max(2, Math.round(vh / 16));
  const b3 = fbo(P + 'b3', cw2, ch2, true);
  const b4 = fbo(P + 'b4', cw2, ch2, true);
  bindTarget(b3);
  gl.uniform1i(u.uTex, tex(0, b2.tex));
  gl.uniform2f(u.uDir, fx * 4.5, 0); draw();
  bindTarget(b4);
  gl.uniform1i(u.uTex, tex(0, b3.tex));
  gl.uniform2f(u.uDir, 0, fy * 4.5); draw();

  // pass 3 : develop
  u = use(PROG.final);
  bindTarget(out);
  gl.uniform1i(u.uBase, tex(0, base.tex));
  gl.uniform1i(u.uBlur, tex(1, b2.tex));
  gl.uniform1i(u.uBlur2, tex(7, b4.tex));
  gl.uniform1i(u.uLUT, tex(2, LUTTEX));
  gl.uniform2f(u.uTexel, 1 / vw, 1 / vh);
  gl.uniform2f(u.uVS, VS_[0], VS_[1]); gl.uniform2f(u.uVO, VO_[0], VO_[1]);
  gl.uniform1f(u.uAspect, G.outW / G.outH);
  gl.uniform1f(u.uSeed, im.seed || 7.3);
  gl.uniform1f(u.uTexture, s.texture);
  gl.uniform1i(u.uLBlur, tex(8, T.lblur || b2.tex));
  gl.uniform1f(u.uHasLBlur, T.lblur ? 1 : 0);
  // texture's fine edge: 0.04% of the long edge, in this render's texels
  gl.uniform1f(u.uTexR, Math.max(0.6, 0.0004 * (T.Lt || Math.max(vw, vh))));
  gl.uniform1f(u.uVib, s.vibrance); gl.uniform1f(u.uSat, s.saturation);
  if (typeof bindProfile === 'function') bindProfile(u, s); else if (u.uProfOn) { gl.uniform1f(u.uProfOn, 0); gl.uniform1i(u.uProf, 9); }
  gl.uniform1f(u.uSharp, s.sharpen); gl.uniform1f(u.uSharpR, s.sharpRadius);
  gl.uniform1f(u.uSharpD, s.sharpDetail / 100); gl.uniform1f(u.uNrL, s.nrLum); gl.uniform1f(u.uNrC, s.nrColor);
  gl.uniform1f(u.uNrD, (s.nrDetail === undefined ? 50 : s.nrDetail) / 100);
  gl.uniform1f(u.uVig, s.vignette); gl.uniform1f(u.uVigF, s.vigFeather); gl.uniform1f(u.uVigR, s.vigRound);
  gl.uniform1f(u.uGrain, s.grain); gl.uniform1f(u.uGrainS, s.grainSize);
  const cg = (h, sat) => { const c = hsv2rgbJS(h, 1, 1); const k = sat / 100 * 0.42; return [(c[0] - 0.5) * k, (c[1] - 0.5) * k, (c[2] - 0.5) * k]; };
  gl.uniform3fv(u.uCGs, cg(s.shHue, s.shSat));
  gl.uniform3fv(u.uCGm, cg(s.miHue, s.miSat));
  gl.uniform3fv(u.uCGh, cg(s.hiHue, s.hiSat));
  gl.uniform1f(u.uCGbal, s.cgBal / 100);
  gl.uniform3fv(u.uCGlum, new Float32Array([(s.shLum || 0) / 100, (s.miLum || 0) / 100, (s.hiLum || 0) / 100]));
  gl.uniform1fv(u.uHslC, new Float32Array([0,30,60,120,180,240,285,330]));
  gl.uniform1fv(u.uHslH, new Float32Array(s.hslH));
  gl.uniform1fv(u.uHslS, new Float32Array(s.hslS));
  gl.uniform1fv(u.uHslL, new Float32Array(s.hslL));
  // masks: coverage from their layers, adjustments from a small parameter texture
  const n = Math.min(s.masks.length, MAXM);
  gl.uniform1i(u.uMCount, MK.count ? n : 0);
  gl.uniform1i(u.uMPar, tex(11, packMaskParams(s.masks, n, cg)));
  gl.uniform1f(u.uHasB, T.base ? 1 : 0);
  // local Dehaze needs the photo's haze colour (only measured when a mask uses it)
  let airL = [1, 1, 1];
  if (s.masks.some(m => m.adj && m.adj.dehaze)) {
    const r = airlightRef(im), gw = wbGainJS(s.temp, s.tint), ex = Math.pow(2, s.exposure || 0);
    airL = [r[0] * gw[0] * ex, r[1] * gw[1] * ex, r[2] * gw[2] * ex];
  }
  gl.uniform3f(u.uAirL, airL[0], airL[1], airL[2]);
  gl.activeTexture(gl.TEXTURE10);
  gl.bindTexture(gl.TEXTURE_2D_ARRAY, MK.tex || emptyMaskArray());
  gl.uniform1i(u.uMaskArr, 10);
  const re = (s.redeye || []).slice(0, MAXRE), rv = new Float32Array(MAXRE * 4);
  re.forEach((e, i) => rv.set([e.x, e.y, e.r, 0], i * 4));
  gl.uniform4fv(u.uRE, rv); gl.uniform1i(u.uRECount, re.length);
  gl.uniform1f(u.uREDark, (s.redeyeDark === undefined ? 50 : s.redeyeDark) / 100);
  const showing = (!forExport && im === IM() && A.selMask >= 0 && A.showMask && A.selMask < n) ? A.selMask : -1;
  gl.uniform1i(u.uShowMask, showing);
  if (showing >= 0) {
    const ov = s.masks[showing].overlay || { color: '#ff3b30', opacity: 55 };
    const hx = String(ov.color || '#ff3b30').replace('#', '');
    gl.uniform3f(u.uOvColor, parseInt(hx.slice(0, 2), 16) / 255, parseInt(hx.slice(2, 4), 16) / 255, parseInt(hx.slice(4, 6), 16) / 255);
    gl.uniform1f(u.uOvOpacity, (ov.opacity === undefined ? 55 : ov.opacity) / 100);
  }
  draw();
  return { out, base, G };
}
/* ============================================================
   p3: UI wiring, interaction, export
   ============================================================ */

/* ---------------- panels ---------------- */
function clearGroup(g) { for (let i = ctrls.length - 1; i >= 0; i--) if (ctrls[i].grp === g) ctrls.splice(i, 1); }
function sl(parent, k, label, min, max, step, def, fmt, scope, grp) {
  if ((!fmt || fmt === 'f2') && max === 1 && (min === -1 || min === 0)) fmt = 'pct';
  const c = mkSlider(parent, { k, label, min, max, step, def, fmt: fmt || 'f2', scope: scope || (() => S()), grp });
  c.grp = grp || 'main'; return c;
}

function buildPanels() {
  const P = $('#insp');

  mkSection(P, 'Scope', true, b => {
    const h = document.createElement('canvas'); h.id = 'histo'; b.append(h);
    const st = document.createElement('div'); st.className = 'hint'; st.id = 'scopeInfo';
    st.textContent = 'No photo loaded.'; b.append(st);
  });

  mkSection(P, 'Crop & rotate', false, b => {
    const g1 = document.createElement('div'); g1.className = 'grp'; b.append(g1);
    const chip = (t, fn) => { const c = document.createElement('div'); c.className = 'chip'; c.textContent = t; c.onclick = fn; g1.append(c); return c; };
    chip('⟲ 90°', () => { S().rot90 = (S().rot90 + 3) % 4; A.view.fit = true; requestRender(true); });
    chip('⟳ 90°', () => { S().rot90 = (S().rot90 + 1) % 4; A.view.fit = true; requestRender(true); });
    chip('Flip H', () => { S().flipH = !S().flipH; requestRender(true); });
    chip('Flip V', () => { S().flipV = !S().flipV; requestRender(true); });
    sl(b, 'straighten', 'Straighten', -45, 45, .1, 0, 'deg');
    const g2 = document.createElement('div'); g2.className = 'grp'; b.append(g2);
    const cropBtn = document.createElement('div'); cropBtn.className = 'chip'; cropBtn.id = 'cropBtn';
    cropBtn.textContent = 'Crop tool'; cropBtn.onclick = toggleCrop; g2.append(cropBtn);
    const ar = document.createElement('div'); ar.className = 'grp'; b.append(ar);
    [['Free', 0], ['1:1', 1], ['3:2', 3 / 2], ['2:3', 2 / 3], ['4:5', .8], ['16:9', 16 / 9]].forEach(([t, r]) => {
      const c = document.createElement('div'); c.className = 'chip'; c.textContent = t;
      c.onclick = () => { S().cropAspect = r; [...ar.children].forEach(x => x.classList.remove('on')); c.classList.add('on'); applyAspect(); };
      ar.append(c);
    });
    const rst = document.createElement('div'); rst.className = 'grp'; b.append(rst);
    const rc = document.createElement('div'); rc.className = 'chip'; rc.textContent = 'Reset crop';
    rc.onclick = () => { S().crop = { x: 0, y: 0, w: 1, h: 1 }; A.cropDraft = null; A.view.fit = true; requestRender(true); };
    rst.append(rc);
    b.insertAdjacentHTML('beforeend', '<div class="hint">In crop mode, drag inside the frame to move it, corners to resize. Press <b>C</b> to apply.</div>');
  });

  mkSection(P, 'Basic', true, b => {
    sl(b, 'temp', 'Temperature', -100, 100, .5, 0, 'int');
    sl(b, 'tint', 'Tint', -100, 100, .5, 0, 'int');
    b.insertAdjacentHTML('beforeend', '<div class="divline"></div>');
    sl(b, 'exposure', 'Exposure', -5, 5, .01, 0);
    sl(b, 'contrast', 'Contrast', -1, 1, .01, 0);
    sl(b, 'highlights', 'Highlights', -1, 1, .01, 0);
    sl(b, 'shadows', 'Shadows', -1, 1, .01, 0);
    sl(b, 'whites', 'Whites', -1, 1, .01, 0);
    sl(b, 'blacks', 'Blacks', -1, 1, .01, 0);
    b.insertAdjacentHTML('beforeend', '<div class="divline"></div>');
    sl(b, 'texture', 'Texture', -1, 1, .01, 0);
    sl(b, 'clarity', 'Clarity', -1, 1, .01, 0);
    sl(b, 'dehaze', 'Dehaze', -1, 1, .01, 0);
    sl(b, 'vibrance', 'Vibrance', -1, 1, .01, 0);
    sl(b, 'saturation', 'Saturation', -1, 1, .01, 0);
  });

  mkSection(P, 'Tone curve', true, (b, sect, h) => {
    const bd = document.createElement('span'); bd.className = 'badge'; bd.id = 'curveBadge'; h.append(bd);
    const w = document.createElement('div'); w.className = 'chwrap';
    [['rgb', 'RGB', ''], ['r', 'R', 'ch-r'], ['g', 'G', 'ch-g'], ['b', 'B', 'ch-b']].forEach(([k, t, cl]) => {
      const c = document.createElement('div'); c.className = 'chip ' + cl + (k === 'rgb' ? ' on' : '');
      c.textContent = t;
      c.onclick = () => { A.curveCh = k; A.curvePick = -1; [...w.children].forEach(x => x.classList.remove('on')); c.classList.add('on'); drawCurve(); };
      w.append(c);
    });
    b.append(w);
    const cv = document.createElement('canvas'); cv.id = 'curve'; b.append(cv);
    wireCurve(cv);
    b.insertAdjacentHTML('beforeend', '<div class="hint">Click to add a point · drag to shape · alt-click removes · double-click the grid resets this channel.</div>');
  });

  mkSection(P, 'Color mixer', false, b => {
    const host = document.createElement('div'); host.id = 'hslHost'; b.append(host);
    rebuildHSL();
  });

  mkSection(P, 'Color grading', false, b => {
    const tabs = document.createElement('div'); tabs.className = 'chwrap';
    const host = document.createElement('div'); host.id = 'cgHost';
    const RANGES = [['sh', 'Shadows'], ['mi', 'Midtones'], ['hi', 'Highlights']];
    A.cgRange = A.cgRange || 'sh';
    RANGES.forEach(([k, label]) => {
      const c = document.createElement('div');
      c.className = 'chip' + (k === A.cgRange ? ' on' : '');
      c.textContent = label;
      c.onclick = () => {
        A.cgRange = k;
        [...tabs.children].forEach(x => x.classList.remove('on'));
        c.classList.add('on');
        buildWheel(host);
      };
      tabs.append(c);
    });
    b.append(tabs, host);
    buildWheel(host);
    const tail = document.createElement('div'); b.append(tail);
    sl(tail, 'cgBal', 'Balance', -100, 100, 1, 0, 'int');
    sl(tail, 'cgBlend', 'Blending', 0, 100, 1, 50, 'int');
    b.insertAdjacentHTML('beforeend',
      '<div class="hint">Drag inside the wheel: angle sets hue, distance from centre sets strength. Double-click the wheel to reset it.</div>');
  });

  mkSection(P, 'Detail', false, b => {
    sl(b, 'sharpen', 'Sharpening', 0, 1.5, .01, 0);
    sl(b, 'sharpRadius', 'Radius', .5, 3, .05, 1);
    sl(b, 'sharpDetail', 'Detail', 0, 100, 1, 25, 'int');
    b.insertAdjacentHTML('beforeend', '<div class="divline"></div>');
    const ag = document.createElement('div'); ag.className = 'grp';
    const ab = document.createElement('div'); ab.className = 'chip';
    ab.textContent = 'Auto denoise'; ab.title = 'Measure this frame and set both sliders';
    ab.onclick = () => autoDenoise();
    ag.append(ab); b.append(ag);
    sl(b, 'nrLum', 'Noise · luminance', 0, 1, .01, 0);
    sl(b, 'nrColor', 'Noise · color', 0, 1, .01, 0);
    sl(b, 'nrDetail', 'Noise · detail', 0, 100, 1, 50, 'int');
    b.insertAdjacentHTML('beforeend', '<div class="hint">Long exposures: start at 0.25 luminance, 0.4 color, then raise sharpening detail to protect stars.</div>');
  });

  mkSection(P, 'Effects', false, b => {
    sl(b, 'vignette', 'Vignette', -1, 1, .01, 0);
    sl(b, 'vigFeather', 'Feather', 0, 100, 1, 50, 'int');
    sl(b, 'vigRound', 'Roundness', -1, 1, .01, 0);
    b.insertAdjacentHTML('beforeend', '<div class="divline"></div>');
    sl(b, 'grain', 'Grain', 0, 1, .01, 0);
    sl(b, 'grainSize', 'Grain size', 0, 100, 1, 25, 'int');
  });

  mkSection(P, 'Red eye', false, b => {
    const g = document.createElement('div'); g.className = 'grp'; b.append(g);
    const btn = document.createElement('div'); btn.className = 'chip'; btn.id = 'redeyeBtn';
    btn.textContent = 'Fix red eye (E)'; btn.onclick = () => toggleRedeye(); g.append(btn);
    const clr = document.createElement('div'); clr.className = 'chip';
    clr.textContent = 'Clear'; clr.onclick = clearRedeye; g.append(clr);
    sl(b, 'redeyeDark', 'Pupil darkness', 0, 100, 1, 50, 'int');
    const info = document.createElement('div'); info.className = 'hint'; info.id = 'redeyeInfo'; b.append(info);
    b.insertAdjacentHTML('beforeend', '<div class="hint">Turn the tool on, then click each red pupil. Drag while placing to size the circle, drag a circle to move it, Alt-click to remove. Only red pixels change, so the catchlight stays.</div>');
    ctrls.push({ grp: 'main', sync: syncRedeye });
  });

  mkSection(P, 'Masks', true, (b, sect, h) => {
    const bd = document.createElement('span'); bd.className = 'badge'; bd.id = 'maskBadge'; h.append(bd);
    const add = document.createElement('div'); add.className = 'grp';
    [['brush', 'Brush'], ['linear', 'Linear'], ['radial', 'Radial'], ['color', 'Color'], ['lum', 'Luminance'], ['depth', 'Depth']].forEach(([t, n]) => {
      const c = document.createElement('div'); c.className = 'chip'; c.textContent = '+ ' + n;
      c.onclick = () => addMask(t); add.append(c);
    });
    b.append(add);
    // AI masks (aimasks.js): the networks run in a worker, the status line says what they're doing
    const ai = document.createElement('div'); ai.className = 'grp';
    [['ai.subject', 'Subject'], ['ai.sky', 'Sky'], ['ai.background', 'Background'], ['ai.object', 'Objects'], ['ai.person', 'People'], ['ai.landscape', 'Landscape']].forEach(([t, n]) => {
      const c = document.createElement('div'); c.className = 'chip ai'; c.textContent = '+ ' + n;
      c.onclick = () => addMask(t); ai.append(c);
    });
    b.append(ai);
    const st = document.createElement('div'); st.className = 'hint aistatus'; st.id = 'aiStatus'; b.append(st);
    const pk = document.createElement('div'); pk.className = 'aipick'; pk.id = 'aiPick'; b.append(pk);
    const list = document.createElement('div'); list.className = 'mlist'; list.id = 'maskList'; b.append(list);
    const host = document.createElement('div'); host.id = 'maskHost'; b.append(host);
  });
}

function rebuildHSL() {
  const host = $('#hslHost'); if (!host) return;
  clearGroup('hsl'); host.innerHTML = '';
  mixerUI(host, { H: () => S().hslH, S: () => S().hslS, L: () => S().hslL }, 'hsl', MIXUI.main, rebuildHSL);
}

/* ---------- the colour mixer, for the photo and for each mask ----------
   Two ways to work, as in Lightroom: one colour at a time (its Hue,
   Saturation and Luminance), or one property across all eight colours. */
const MIX_DOT = ['#e5484d', '#f08c35', '#e9c53a', '#4caf50', '#3fc1c9', '#3b82f6', '#8b5cf6', '#e04fa3'];
const MIXUI = { main: { view: 'color', band: 0 }, mask: { view: 'color', band: 0 } };
function mixerUI(host, arrs, grp, st, rebuild) {
  const views = [['color', 'By color'], ['H', 'Hue'], ['S', 'Saturation'], ['L', 'Luminance']];
  const bar = document.createElement('div'); bar.className = 'grp mixviews'; host.append(bar);
  for (const [k, t] of views) {
    const c = document.createElement('div'); c.className = 'chip' + (st.view === k ? ' on' : ''); c.textContent = t;
    c.onclick = () => { st.view = k; rebuild(); };
    bar.append(c);
  }
  const names = { H: 'Hue', S: 'Saturation', L: 'Luminance' };
  if (st.view === 'color') {
    const bands = document.createElement('div'); bands.className = 'grp mixbands'; host.append(bands);
    HSL_BANDS.forEach((n, i) => {
      const c = document.createElement('div'); c.className = 'chip mixband' + (i === (st.band | 0) ? ' on' : ''); c.title = n;
      c.innerHTML = `<i style="background:${MIX_DOT[i]}"></i>${n.slice(0, 3)}`;
      c.onclick = () => { st.band = i; rebuild(); };
      bands.append(c);
    });
    const i = st.band | 0;
    for (const k of ['H', 'S', 'L']) sl(host, i, names[k], -100, 100, 1, 0, 'int', arrs[k], grp);
  } else {
    HSL_BANDS.forEach((n, i) => {
      mkSlider(host, { k: i, label: n, min: -100, max: 100, step: 1, def: 0, fmt: 'int', scope: arrs[st.view], grp: 'mix', mix: st.view }).grp = grp;
      const row = host.lastElementChild && host.lastElementChild.previousElementSibling;
      const lab = row && row.querySelector('label');
      if (lab) lab.insertAdjacentHTML('afterbegin', `<i class="mixdot" style="background:${MIX_DOT[i]}"></i>`);
    });
  }
}

/* ---------------- masks ---------------- */
function viewInfo() {
  const im = IM(); if (!im) return null;
  const st = $('#stage').getBoundingClientRect();
  const G = geom(A.cropMode ? Object.assign({}, im.s, { crop: { x: 0, y: 0, w: 1, h: 1 } }) : im.s, im.w, im.h);
  const dpr = Math.min(devicePixelRatio || 1, 2);
  const fit = Math.min((st.width - 24) / G.outW, (st.height - 24) / G.outH);
  if (A.view.fit) A.view.zoom = fit;
  const z = clamp(A.view.zoom, fit * .5, 16);
  const cssW = Math.min(st.width, G.outW * z), cssH = Math.min(st.height, G.outH * z);
  let vw = Math.round(cssW * dpr), vh = Math.round(cssH * dpr);
  const cap = 2600, k = Math.min(1, cap / Math.max(vw, vh, 1));
  vw = Math.max(2, Math.round(vw * k)); vh = Math.max(2, Math.round(vh * k));
  const VSx = Math.min(1, (cssW / z) / G.outW), VSy = Math.min(1, (cssH / z) / G.outH);
  const ox = VSx >= 1 ? .5 : clamp(A.view.ox || .5, VSx / 2, 1 - VSx / 2);
  const oy = VSy >= 1 ? .5 : clamp(A.view.oy || .5, VSy / 2, 1 - VSy / 2);
  A.view.ox = ox; A.view.oy = oy; A.view.zoom = z; A.view.fitZoom = fit;
  return { G, vw, vh, cssW, cssH, VS: [VSx, VSy], VO: [ox, oy], z, st };
}

let _raf = 0, _commit = false;
/* While a slider is moving, if frames arrive slower than ~22 a second the preview
   drops to 60% resolution until you let go (the commit renders full size). On a
   fast GPU this never kicks in. */
const DRAG = { scale: 1, last: 0, slowRun: 0 };
function requestRender(commit) {
  if (commit) _commit = true; else A.interacting = performance.now();
  if (_raf) return;
  _raf = requestAnimationFrame(() => { _raf = 0; const c = _commit; _commit = false; renderNow(c); });
}

function renderNow(commit) {
  const im = IM(); if (!im) { drawHisto(); return; }
  const cv = $('#gl');
  if (typeof placeholderSync === 'function') placeholderSync(im);
  if (typeof loadPillSync === 'function') loadPillSync();
  cv.style.visibility = im.tex ? '' : 'hidden';
  if (!im.tex) {                              // still loading: its thumbnail stands in
    $('#stat').textContent = im.name;
    drawOverlay();
    return;
  }
  const V = viewInfo(); if (!V) return;
  if (typeof ensureFullOnZoom === 'function') ensureFullOnZoom(im);
  if (cv.width !== V.vw || cv.height !== V.vh) { cv.width = V.vw; cv.height = V.vh; }
  cv.style.width = V.cssW + 'px'; cv.style.height = V.cssH + 'px';

  const saved = im.s;
  if (A.before) {
    const d = defaults();
    d.crop = saved.crop; d.rot90 = saved.rot90; d.flipH = saved.flipH; d.flipV = saved.flipV; d.straighten = saved.straighten;
    im.s = d;
  } else if (A.preview && A.preview.im === im) {
    // hovering a preset shows it on the photo without touching the photo's own settings
    im.s = A.preview.s;
  }
  if (A.cropMode) im.s = Object.assign({}, im.s, { crop: { x: 0, y: 0, w: 1, h: 1 } });
  uploadLUT();
  const now = performance.now();
  const interactive = !commit && now - (A.interacting || 0) < 300;
  if (interactive) {
    const dt = now - DRAG.last;
    if (dt < 250) DRAG.slowRun = dt > 45 ? DRAG.slowRun + 1 : Math.max(0, DRAG.slowRun - 1);
    if (DRAG.slowRun >= 3) DRAG.scale = 0.6;
  } else { DRAG.scale = 1; DRAG.slowRun = 0; }
  DRAG.last = now;
  const ds = interactive ? DRAG.scale : 1;
  const R = ds < 1
    ? develop(im, Math.max(2, Math.round(V.vw * ds)), Math.max(2, Math.round(V.vh * ds)), V.VS, V.VO, false, 'd')
    : develop(im, V.vw, V.vh, V.VS, V.VO, false);
  im.s = saved;

  // to screen
  const u = use(PROG.show);
  bindTarget(null);
  gl.uniform1i(u.uTex, tex(0, R.out.tex));
  if (u.uRaw) gl.uniform1i(u.uRaw, tex(1, R.out.tex));
  if (u.uBefore) gl.uniform1f(u.uBefore, 0);
  if (u.uSplit) gl.uniform1f(u.uSplit, 0);
  draw();

  drawOverlay();
  const st = $('#stat');
  st.textContent = `${im.name} · ${Math.round(V.G.outW)}×${Math.round(V.G.outH)} · ${Math.round(A.view.zoom * 100)}%` +
    (im.linear ? ' · linear raw' : '') + (A.before ? ' · BEFORE' : '') +
    (!A.before && A.preview && A.preview.im === im ? ' · preview: ' + A.preview.name : '');
  $('#badge').hidden = !A.before; $('#badge').textContent = 'BEFORE';

  if (commit) {
    im.dirty = typeof isEdited === 'function' ? isEdited(im.s) : true;
    readHistogram(R.out);
    drawHisto(); drawCurve(); syncCurveBadge();
    pushHistory();
    buildStrip();
    // cache the edit to disk (debounced) so it's never lost by navigating away or quitting
    if (im.path && typeof scheduleEditPersist === 'function') scheduleEditPersist(im);
    // and refresh the folder thumbnail so it shows the edit, not the untouched original
    if (typeof scheduleThumbRefresh === 'function') scheduleThumbRefresh(im);
  }
}

function readHistogram(out) {
  const hf = fbo('hist', 160, 160, false);
  const u = use(PROG.ds);
  bindTarget(hf);
  gl.uniform1i(u.uTex, tex(0, out.tex));
  draw();
  const px = new Uint8Array(160 * 160 * 4);
  gl.readPixels(0, 0, 160, 160, gl.RGBA, gl.UNSIGNED_BYTE, px);
  const r = new Float32Array(256), g = new Float32Array(256), b = new Float32Array(256), lum = new Float32Array(256);
  let lo = 0, hi = 0, n = 0;
  for (let i = 0; i < px.length; i += 4) {
    const R = px[i], G = px[i + 1], B = px[i + 2];
    if (R === 0 && G === 0 && B === 0) { /* letterbox */ }
    r[R]++; g[G]++; b[B]++;
    const L = Math.round(0.2126 * R + 0.7152 * G + 0.0722 * B); lum[L]++;
    if (R > 253 || G > 253 || B > 253) hi++;
    if (R < 2 && G < 2 && B < 2) lo++;
    n++;
  }
  let mx = 0; for (let i = 1; i < 255; i++) mx = Math.max(mx, r[i], g[i], b[i]);
  A.hist = { r, g, b, lum, max: mx || 1, clipLo: lo / n, clipHi: hi / n };
  const info = $('#scopeInfo');
  if (info) info.textContent = `clipped highlights ${(A.hist.clipHi * 100).toFixed(2)}% · crushed blacks ${(A.hist.clipLo * 100).toFixed(2)}%`;
}

/* ---------------- overlay (mask handles + crop) ---------------- */
function img2screen(V, ix, iy) {
  const r = $('#gl').getBoundingClientRect(), s = $('#stage').getBoundingClientRect();
  return [r.left - s.left + ((ix - V.VO[0]) / V.VS[0] + .5) * V.cssW,
  r.top - s.top + ((iy - V.VO[1]) / V.VS[1] + .5) * V.cssH];
}
function screen2img(V, cx, cy) {
  const r = $('#gl').getBoundingClientRect();
  return [((cx - r.left) / V.cssW - .5) * V.VS[0] + V.VO[0], ((cy - r.top) / V.cssH - .5) * V.VS[1] + V.VO[1]];
}

function drawOverlay() {
  const ov = $('#overlay'), st = $('#stage').getBoundingClientRect();
  const dpr = Math.min(devicePixelRatio || 1, 2);
  ov.width = Math.round(st.width * dpr); ov.height = Math.round(st.height * dpr);
  ov.style.width = st.width + 'px'; ov.style.height = st.height + 'px';
  const g = ov.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, st.width, st.height);
  const im = IM(); if (!im || !im.tex) return;
  const V = viewInfo(); if (!V) return;
  const dot = (x, y, f) => {
    g.beginPath(); g.arc(x, y, f ? 7 : 5, 0, 6.2832);
    g.fillStyle = f ? '#e9a23b' : 'rgba(20,26,33,.85)'; g.strokeStyle = '#e9a23b'; g.lineWidth = 1.5;
    g.fill(); g.stroke();
  };
  if (A.cropMode) {
    const c = A.cropDraft || im.s.crop;
    const p0 = img2screen(V, c.x, c.y), p1 = img2screen(V, c.x + c.w, c.y + c.h);
    g.fillStyle = 'rgba(6,9,12,.62)';
    g.fillRect(0, 0, st.width, st.height);
    g.clearRect(p0[0], p0[1], p1[0] - p0[0], p1[1] - p0[1]);
    g.strokeStyle = '#e9a23b'; g.lineWidth = 1; g.strokeRect(p0[0], p0[1], p1[0] - p0[0], p1[1] - p0[1]);
    g.strokeStyle = 'rgba(233,162,59,.35)';
    for (let i = 1; i < 3; i++) {
      const x = lerp(p0[0], p1[0], i / 3), y = lerp(p0[1], p1[1], i / 3);
      g.beginPath(); g.moveTo(x, p0[1]); g.lineTo(x, p1[1]); g.stroke();
      g.beginPath(); g.moveTo(p0[0], y); g.lineTo(p1[0], y); g.stroke();
    }
    [[p0[0], p0[1]], [p1[0], p0[1]], [p0[0], p1[1]], [p1[0], p1[1]]].forEach(p => dot(p[0], p[1], true));
    return;
  }
  if (A.redeyeMode) {
    const hpx = V.cssH / V.VS[1];                     // screen pixels per frame height
    for (const e of im.s.redeye || []) {
      const c = img2screen(V, e.x, e.y);
      g.beginPath(); g.arc(c[0], c[1], e.r * hpx, 0, 6.2832);
      g.strokeStyle = 'rgba(10,14,18,.7)'; g.lineWidth = 3; g.stroke();
      g.strokeStyle = '#e9a23b'; g.lineWidth = 1.4; g.stroke();
    }
    return;
  }
  drawMaskOverlay(g, V);
}

/* ---------------- stage interaction ---------------- */
function wireStage() {
  const stage = $('#stage');
  stage.addEventListener('wheel', e => {
    if (A.cur < 0) return;
    e.preventDefault();
    const V = viewInfo(); if (!V) return;
    const before = screen2img(V, e.clientX, e.clientY);
    A.view.fit = false;
    A.view.zoom = clamp(A.view.zoom * Math.exp(-e.deltaY * 0.0016), V.G ? A.view.fitZoom * .5 : .1, 16);
    const V2 = viewInfo();
    const after = screen2img(V2, e.clientX, e.clientY);
    A.view.ox += before[0] - after[0]; A.view.oy += before[1] - after[1];
    requestRender(false);
  }, { passive: false });

  stage.addEventListener('pointerdown', e => {
    if (A.cur < 0) return;
    const V = viewInfo(); if (!V) return;
    stage.setPointerCapture(e.pointerId);
    const iuv = screen2img(V, e.clientX, e.clientY);
    const im = IM(), s = im.s;

    if (A.cropMode) { startCropDrag(e, V, iuv); return; }
    if (A.redeyeMode && !e.shiftKey) { redeyeDown(e, V, iuv); return; }
    if (maskPointerDown(e, V, iuv)) return;
    A.drag = { kind: 'pan', sx: e.clientX, sy: e.clientY, ox: A.view.ox, oy: A.view.oy, VS: V.VS, cssW: V.cssW, cssH: V.cssH };
  });

  stage.addEventListener('pointermove', e => {
    const d = A.drag; if (!d) { return; }
    const V = viewInfo(); if (!V) return;
    const iuv = screen2img(V, e.clientX, e.clientY);
    if (d.kind === 'pan') {
      A.view.ox = d.ox - (e.clientX - d.sx) / d.cssW * d.VS[0];
      A.view.oy = d.oy - (e.clientY - d.sy) / d.cssH * d.VS[1];
      requestRender(false); return;
    }
    if (d.kind === 'crop') { moveCropDrag(d, iuv); return; }
    if (d.kind === 'reNew' || d.kind === 'reMove') { redeyeMove(d, V, iuv, e); return; }
    maskPointerMove(e, V, iuv);
  });

  const end = () => {
    if (typeof brushPointerUp === 'function') brushPointerUp();   // the stroke is whole before it's committed
    const d = A.drag;
    if (d && d.kind === 'reNew' && !d.found && !d.sizing) {
      const list = S().redeye, i = list.indexOf(d.sp);
      if (i >= 0) list.splice(i, 1);
      syncRedeye();
      toast('No red pupil found there — drag to draw the circle yourself');
    }
    if (A.drag) { A.drag = null; A.painting = false; requestRender(true); }
  };
  stage.addEventListener('pointerup', end);
  stage.addEventListener('pointercancel', end);
  stage.addEventListener('contextmenu', e => e.preventDefault());
}

/* ---------------- red eye ----------------
   Click a pupil to fix it, drag while placing to size the circle, drag an
   existing circle to move it, Alt- or right-click one to remove it. */
function toggleRedeye(on) {
  if (A.cur < 0) { toast('Open a photo first'); return; }
  if (typeof CULL !== 'undefined' && CULL.on) return;      // a viewing mode: nothing to edit
  A.redeyeMode = on === undefined ? !A.redeyeMode : on;
  if (A.redeyeMode && A.cropMode) toggleCrop();
  const b = $('#redeyeBtn'); if (b) b.classList.toggle('on', A.redeyeMode);
  if (A.redeyeMode) toast('Click each red pupil · drag to size · Alt-click to remove');
  drawOverlay();
}

function redeyeHit(V, iuv) {
  const s = S(), list = s.redeye || [], hpx = V.cssH / V.VS[1];
  const p = img2screen(V, iuv[0], iuv[1]);
  for (let i = list.length - 1; i >= 0; i--) {
    const c = img2screen(V, list[i].x, list[i].y);
    if (Math.hypot(p[0] - c[0], p[1] - c[1]) <= Math.max(list[i].r * hpx, 8)) return i;
  }
  return -1;
}

function redeyeDown(e, V, iuv) {
  const s = S();
  if (!s.redeye) s.redeye = [];
  const hit = redeyeHit(V, iuv);
  if (hit >= 0 && (e.altKey || e.button === 2)) {
    s.redeye.splice(hit, 1); syncRedeye(); requestRender(true); return;
  }
  if (e.button !== 0) return;
  if (hit >= 0) { const sp = s.redeye[hit]; A.drag = { kind: 'reMove', sp, o: [...iuv], g: { x: sp.x, y: sp.y } }; return; }
  if (s.redeye.length >= MAXRE) { toast(`${MAXRE} red-eye spots max — remove one first`); return; }
  // the circle finds the pupil itself; dragging while placing overrides its size
  const found = redeyeFind(V, iuv);
  const sp = found || { x: iuv[0], y: iuv[1], r: 2 / V.G.outH };
  s.redeye.push(sp);
  // with nothing found, only a drag places a circle — a stray click must not darken lips
  A.drag = { kind: 'reNew', sp, sx: e.clientX, sy: e.clientY, found: !!found };
  syncRedeye(); requestRender(false);
}

/* Render a small patch around the click without any red-eye fix, grow the red
   region the click landed in, and fit a circle to it. Returns null when there is
   no compact red blob there (a click on skin, or on a red shirt). */
function redeyeFind(V, iuv) {
  const im = IM(), G = V.G, N_ = 96;
  const P = Math.max(24, 4 * 14 * G.outH / (V.cssH / V.VS[1]));   // patch side in image pixels
  const saved = im.s, px = new Uint8Array(N_ * N_ * 4);
  try {
    im.s = Object.assign({}, saved, { redeye: [] });
    const R = develop(im, N_, N_, [P / G.outW, P / G.outH], [iuv[0], iuv[1]], true);
    gl.bindFramebuffer(gl.FRAMEBUFFER, R.out.fb);
    gl.readPixels(0, 0, N_, N_, gl.RGBA, gl.UNSIGNED_BYTE, px);
  } finally { im.s = saved; freeExport(); requestRender(false); }

  const red = new Uint8Array(N_ * N_);
  for (let i = 0; i < N_ * N_; i++) {
    const r = px[i * 4], g = px[i * 4 + 1], b = px[i * 4 + 2];
    red[i] = r >= 40 && (r - Math.max(g, b)) / r > 0.5 ? 1 : 0;    // same scale as the shader
  }
  // start from the red pixel nearest the click (it may have landed on the catchlight)
  const c = N_ >> 1;
  let seed = -1, best = Infinity;
  for (let y = c - 12; y <= c + 12; y++) for (let x = c - 12; x <= c + 12; x++) {
    const d = (x - c) ** 2 + (y - c) ** 2;
    if (red[y * N_ + x] && d < best) { best = d; seed = y * N_ + x; }
  }
  if (seed < 0) return null;
  const seen = new Uint8Array(N_ * N_), stack = [seed], pts = [];
  seen[seed] = 1;
  while (stack.length) {
    const i = stack.pop(), x = i % N_, y = (i / N_) | 0;
    if (x === 0 || y === 0 || x === N_ - 1 || y === N_ - 1) return null;   // ran off the patch: not a pupil
    pts.push(x, y);
    for (const j of [i - 1, i + 1, i - N_, i + N_]) if (red[j] && !seen[j]) { seen[j] = 1; stack.push(j); }
  }
  let sx = 0, sy = 0;
  for (let k = 0; k < pts.length; k += 2) { sx += pts[k]; sy += pts[k + 1]; }
  const n = pts.length / 2, mx = sx / n, my = sy / n;
  let rmax = 0;
  for (let k = 0; k < pts.length; k += 2) rmax = Math.max(rmax, Math.hypot(pts[k] - mx, pts[k + 1] - my));
  const k = P / N_;                                    // patch pixels -> image pixels
  return {
    x: iuv[0] + (mx + .5 - c) * k / G.outW,
    y: iuv[1] + (my + .5 - c) * k / G.outH,
    r: (rmax + 1.5) * 1.15 * k / G.outH                // a little past the edge, so the rim goes too
  };
}

function redeyeMove(d, V, iuv, ev) {
  const sp = d.sp;
  if (d.kind === 'reMove') { sp.x = d.g.x + iuv[0] - d.o[0]; sp.y = d.g.y + iuv[1] - d.o[1]; }
  else {
    // a real drag sizes the circle by hand; a twitch of the hand does not
    if (Math.hypot(ev.clientX - d.sx, ev.clientY - d.sy) < 5 && !d.sizing) return;
    d.sizing = true;
    const asp = V.G.outW / V.G.outH;
    sp.r = Math.max(2 / V.G.outH, Math.hypot((iuv[0] - sp.x) * asp, iuv[1] - sp.y));
  }
  requestRender(false);
}

function clearRedeye() {
  const s = S(); if (!s.redeye || !s.redeye.length) return;
  s.redeye = []; syncRedeye(); requestRender(true);
}

function syncRedeye() {
  const n = (S().redeye || []).length;
  const el = $('#redeyeInfo');
  if (el) el.textContent = n ? `${n} eye${n === 1 ? '' : 's'} fixed` : 'No eyes fixed yet.';
}

/* ---------------- crop ---------------- */
function toggleCrop() {
  if (A.cur < 0) return;
  A.cropMode = !A.cropMode;
  $('#cropBtn').classList.toggle('on', A.cropMode);
  if (A.cropMode && A.redeyeMode) toggleRedeye(false);
  if (A.cropMode) { A.cropDraft = { ...S().crop }; A.view.fit = true; }
  else { S().crop = A.cropDraft || S().crop; A.cropDraft = null; A.view.fit = true; }
  requestRender(true);
}
function applyAspect() {
  const s = S(), r = s.cropAspect; if (!r) return;
  const im = IM(); if (!im) return;
  const c = A.cropDraft || s.crop;
  const imgAsp = im.w / im.h;
  let w = c.w, h = w * imgAsp / r;
  if (h > 1) { h = 1; w = h * r / imgAsp; }
  c.w = w; c.h = h;
  c.x = clamp(c.x, 0, 1 - w); c.y = clamp(c.y, 0, 1 - h);
  if (!A.cropMode) s.crop = c;
  requestRender(true);
}
function startCropDrag(e, V, iuv) {
  const c = A.cropDraft || (A.cropDraft = { ...S().crop });
  const corners = [[c.x, c.y], [c.x + c.w, c.y], [c.x, c.y + c.h], [c.x + c.w, c.y + c.h]];
  let hit = -1;
  corners.forEach((p, i) => {
    const a = img2screen(V, p[0], p[1]), b = img2screen(V, iuv[0], iuv[1]);
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) < 18) hit = i;
  });
  A.drag = { kind: 'crop', hit, o: [...iuv], c: { ...c } };
}
function moveCropDrag(d, iuv) {
  const c = A.cropDraft, s = S(), im = IM();
  const dx = iuv[0] - d.o[0], dy = iuv[1] - d.o[1];
  if (d.hit < 0) {
    c.x = clamp(d.c.x + dx, 0, 1 - d.c.w); c.y = clamp(d.c.y + dy, 0, 1 - d.c.h);
  } else {
    let x0 = d.c.x, y0 = d.c.y, x1 = d.c.x + d.c.w, y1 = d.c.y + d.c.h;
    if (d.hit === 0) { x0 = clamp(iuv[0], 0, x1 - .02); y0 = clamp(iuv[1], 0, y1 - .02); }
    if (d.hit === 1) { x1 = clamp(iuv[0], x0 + .02, 1); y0 = clamp(iuv[1], 0, y1 - .02); }
    if (d.hit === 2) { x0 = clamp(iuv[0], 0, x1 - .02); y1 = clamp(iuv[1], y0 + .02, 1); }
    if (d.hit === 3) { x1 = clamp(iuv[0], x0 + .02, 1); y1 = clamp(iuv[1], y0 + .02, 1); }
    c.x = x0; c.y = y0; c.w = x1 - x0; c.h = y1 - y0;
    if (s.cropAspect) {
      const imgAsp = im.w / im.h;
      c.h = c.w * imgAsp / s.cropAspect;
      if (c.y + c.h > 1) { c.h = 1 - c.y; c.w = c.h * s.cropAspect / imgAsp; }
    }
  }
  drawOverlay();
}

/* ---------------- history ---------------- */
function snapshot() { return JSON.stringify(S()); }
function pushHistory() {
  const im = IM(); if (!im) return;
  im.hist = im.hist || []; im.hp = im.hp === undefined ? -1 : im.hp;
  const s = snapshot();
  if (im.hist[im.hp] === s) return;
  im.hist = im.hist.slice(0, im.hp + 1);
  im.hist.push(s); if (im.hist.length > 60) im.hist.shift();
  im.hp = im.hist.length - 1;
}
function undo(dir) {
  const im = IM(); if (!im || !im.hist) return;
  const np = im.hp + dir;
  if (np < 0 || np >= im.hist.length) return;
  im.hp = np; im.s = JSON.parse(im.hist[np]);
  A.selMask = Math.min(A.selMask, im.s.masks.length - 1);
  syncAll(); rebuildMasks(); requestRender(false);
  toast(dir < 0 ? 'Undo' : 'Redo');
}

function syncAll() { ctrls.forEach(c => c.sync && c.sync()); drawCurve(); syncCurveBadge(); }
/* ============================================================
   p4: loading, export, shortcuts, boot
   ============================================================ */

/* ---------------- loading ---------------- */
async function loadFiles(files) {
  const list = [...files];
  if (!list.length) return;
  let first = A.imgs.length;
  for (const f of list) {
    try {
      const im = f.name.toLowerCase().endsWith('.fedr') ? await loadFedr(f) : await loadStd(f);
      if (im) A.imgs.push(im);
    } catch (err) {
      console.error(err);
      const raw = /\.(cr2|cr3|nef|nrw|arw|srf|sr2|raf|rw2|rwl|orf|dng|pef|srw|3fr|iiq|erf|mrw|mos|kdc|dcr|mef|x3f)$/i.test(f.name);
      toast(raw ? `${f.name}: camera raw needs rawprep.py first` : `Could not read ${f.name}`);
    }
  }
  $('#drop').hidden = A.imgs.length > 0;
  buildStrip();
  if (A.cur < 0 && A.imgs.length) selectImage(first < A.imgs.length ? first : 0);
  else buildStrip();
}

function baseImage(name, w, h, linear) {
  return { name, w, h, linear, s: defaults(), tex: null, texLo: null, stage: 'full', jobs: {}, waiters: [],
    brushes: [], seed: Math.random() * 40, dirty: false, hist: [], hp: -1 };
}

async function loadStd(file) {
  const bmp = await createImageBitmap(file, { colorSpaceConversion: 'default' });
  const im = baseImage(file.name, bmp.width, bmp.height, false);
  im.tex = storageTex(gl.RGBA8, bmp.width, bmp.height);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, bmp);
  im.thumb = thumbFromBitmap(bmp);
  bmp.close && bmp.close();
  return im;
}

/* .fedr : "FEDR" | u32 headerLen | JSON header | float16 RGBA planarless
   v2 files (written by the batch denoiser) carry compression: 'deflate-shuffle' —
   the same pixels with each half float's low and high bytes in two planes, deflated. */
async function readFedr(buf) {
  if (buf instanceof Uint8Array) buf = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  const dv = new DataView(buf);
  const magic = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
  if (magic !== 'FEDR') throw new Error('not a fedr file');
  const hlen = dv.getUint32(4, true);
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, hlen)));
  const n = head.width * head.height * 4;
  if (!head.compression) return { head, data: new Uint16Array(buf, 8 + hlen, n) };
  if (head.compression !== 'deflate-shuffle') throw new Error('this .fedr uses a compression this version does not know');
  try {
    const data = await new Promise((res, rej) => {
      const w = new Worker('fedrworker.js');
      w.onmessage = e => { w.terminate(); e.data.ok ? res(e.data.data) : rej(new Error(e.data.error)); };
      w.onerror = ev => { ev.preventDefault(); w.terminate(); rej(Object.assign(new Error(ev.message || 'worker failed'), { noWorker: true })); };
      w.postMessage({ buf, offset: 8 + hlen, n }, [buf]);
    });
    return { head, data };
  } catch (e) {
    if (!e.noWorker) throw e;
    console.warn('fedr worker unavailable, unpacking here', e.message);
  }
  const packed = new Uint8Array(buf, 8 + hlen);
  const shuf = new Uint8Array(await new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
  if (shuf.length !== n * 2) throw new Error('this .fedr is damaged or incomplete');
  const data = new Uint16Array(n), u8 = new Uint8Array(data.buffer);
  for (let i = 0; i < n; i++) { u8[2 * i] = shuf[i]; u8[2 * i + 1] = shuf[n + i]; }
  return { head, data };
}

async function loadFedr(file) {
  const { head, data } = await readFedr(await file.arrayBuffer());
  const w = head.width, h = head.height;
  const im = baseImage(head.name || file.name, w, h, true);
  im.meta = head;
  if (typeof uploadHalfFloat === 'function') im.tex = await uploadHalfFloat(w, h, data);   // in bands, so painting never stalls
  else {
    im.tex = storageTex(gl.RGBA16F, w, h);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.HALF_FLOAT, data);
  }
  im.thumb = thumbFromHalf(data, w, h);
  if (head.camera) im.name = head.name || file.name;
  return im;
}

function thumbFromBitmap(bmp) {
  const c = document.createElement('canvas');
  const k = 150 / Math.max(bmp.width, bmp.height);
  c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k));
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', .72);
}
function half2f(h) {
  const s = (h & 0x8000) >> 15, e = (h & 0x7C00) >> 10, f = h & 0x03FF;
  if (e === 0) return (s ? -1 : 1) * Math.pow(2, -14) * (f / 1024);
  if (e === 31) return f ? NaN : (s ? -Infinity : Infinity);
  return (s ? -1 : 1) * Math.pow(2, e - 15) * (1 + f / 1024);
}
function thumbFromHalf(data, w, h) {
  const c = document.createElement('canvas');
  const k = 150 / Math.max(w, h);
  const tw = Math.max(1, Math.round(w * k)), th = Math.max(1, Math.round(h * k));
  c.width = tw; c.height = th;
  const ctx = c.getContext('2d'), id = ctx.createImageData(tw, th);
  const enc = x => { x = Math.max(0, Math.min(1, x)); return Math.round(255 * (x <= .0031308 ? x * 12.92 : 1.055 * Math.pow(x, 1 / 2.4) - .055)); };
  for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) {
    const sx = Math.min(w - 1, Math.round(x / k)), sy = Math.min(h - 1, Math.round(y / k));
    const si = (sy * w + sx) * 4, di = (y * tw + x) * 4;
    id.data[di] = enc(half2f(data[si])); id.data[di + 1] = enc(half2f(data[si + 1]));
    id.data[di + 2] = enc(half2f(data[si + 2])); id.data[di + 3] = 255;
  }
  ctx.putImageData(id, 0, 0);
  return c.toDataURL('image/jpeg', .72);
}

function selectImage(i) {
  if (i < 0 || i >= A.imgs.length) return;
  A.cur = i; A.selMask = -1; A.selComp = 0; A.showMask = false; A.cropMode = false; A.cropDraft = null; A.redeyeMode = false; A.preview = null;
  const rb = $('#redeyeBtn'); if (rb) rb.classList.remove('on');
  const cb = $('#cropBtn'); if (cb) cb.classList.remove('on');
  A.view = { zoom: 0, ox: .5, oy: .5, fit: true };
  syncAll(); rebuildMasks(); buildStrip();
  $('#drop').hidden = true;
  if (typeof photoSelected === 'function') photoSelected(A.imgs[i]);
  requestRender(true);
}

/* ---------------- export ---------------- */
function freeExport() {
  if (typeof maskSetFree === 'function') maskSetFree('e');
  Object.keys(FBO).filter(k => k[0] === 'e').forEach(k => {
    const f = FBO[k]; if (f) { gl.deleteTexture(f.tex); gl.deleteFramebuffer(f.fb); delete FBO[k]; }
  });
}

/* a small preview of the *developed* photo — used by the folder strip so a
   thumbnail actually shows the edit, not just the untouched embedded preview.
   Temporarily points the shared LUT/brush textures at `im` and restores
   whichever photo was open, so this can run for any photo at any time
   without disturbing what's on screen. */
async function renderThumb(im, longEdge) {
  const idx = A.imgs.indexOf(im);
  if (idx < 0 || !im.tex) return null;   // closed or unloaded before we got to it; skip rather than render nothing
  const keep = A.cur;
  A.cur = idx;
  try {
    uploadLUT();
    const G = geom(im.s, im.w, im.h);
    const k = (longEdge || 220) / Math.max(G.outW, G.outH);
    const W = Math.max(1, Math.round(G.outW * k)), H = Math.max(1, Math.round(G.outH * k));
    const R = develop(im, W, H, [1, 1], [.5, .5], true);
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d'), id = ctx.createImageData(W, H);
    gl.bindFramebuffer(gl.FRAMEBUFFER, R.out.fb);
    gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(id.data.buffer));
    for (let i = 3; i < id.data.length; i += 4) id.data[i] = 255;
    ctx.putImageData(id, 0, 0);
    freeExport();
    return new Promise(res => cv.toBlob(res, 'image/jpeg', .75));
  } finally {
    A.cur = keep;
    if (A.cur >= 0) { uploadLUT(); }
  }
}

const MOBILE_ = typeof window !== 'undefined' && !!window.MOBILE;
/* A full-size frame in tiles, so only one tile's render targets exist at a time
   (a phone can't hold a dozen full-size half-float targets). Each tile is developed
   with a margin around it — further than any filter in the pipeline reaches (tone's
   base layer, clarity, dehaze, mask feathering, the light blur) — and only its middle
   is kept, so the tiles meet without seams. Synchronous, like the one-piece render:
   nothing else can touch the GL state in between. */
function developTiles(im, W, H, T, out) {
  const O = Math.min(400, Math.max(64, Math.ceil(0.05 * Math.max(W, H))));
  const buf = new Uint8Array((T + 2 * O) * (T + 2 * O) * 4);
  for (let y0 = 0; y0 < H; y0 += T) for (let x0 = 0; x0 < W; x0 += T) {
    const x1 = Math.min(W, x0 + T), y1 = Math.min(H, y0 + T);
    const ax = Math.max(0, x0 - O), ay = Math.max(0, y0 - O), bx = Math.min(W, x1 + O), by = Math.min(H, y1 + O);
    const tw = bx - ax, th = by - ay;
    const R = develop(im, tw, th, [tw / W, th / H], [(ax + tw / 2) / W, (ay + th / 2) / H], true);
    gl.bindFramebuffer(gl.FRAMEBUFFER, R.out.fb);
    gl.readPixels(0, 0, tw, th, gl.RGBA, gl.UNSIGNED_BYTE, buf.subarray(0, tw * th * 4));
    const rowB = (x1 - x0) * 4;
    for (let y = y0; y < y1; y++) {
      const so = ((y - ay) * tw + (x0 - ax)) * 4;
      out.set(buf.subarray(so, so + rowB), (y * W + x0) * 4);
    }
  }
}

async function renderFull(im, opts) {
  const G = geom(im.s, im.w, im.h);
  let W = Math.round(G.outW), H = Math.round(G.outH);
  // the pixel cap scales with the machine, and a render target can't exceed the GPU's texture limit
  // a phone keeps the encoder's copy of the frame within reach of its memory
  const MAXPX = MOBILE_ ? 26e6 : (navigator.deviceMemory || 4) >= 8 ? 60e6 : 36e6, MT = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  if (W * H > MAXPX) { const k = Math.sqrt(MAXPX / (W * H)); W = Math.round(W * k); H = Math.round(H * k); }
  if (W > MT || H > MT) { const k = Math.min(MT / W, MT / H); W = Math.floor(W * k); H = Math.floor(H * k); }
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  // a CPU-backed canvas: the frame only goes to the encoder, so a GPU copy would be pure overhead
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  const id = ctx.createImageData(W, H);
  // a phone (or a frame bigger than the GPU wants in one go) develops in tiles
  const tile = opts.tileSize || (MOBILE_ ? 1536 : W * H > 40e6 ? 2048 : 0);
  if (tile && (W > tile || H > tile)) developTiles(im, W, H, tile, new Uint8Array(id.data.buffer));
  else {
    const R = develop(im, W, H, [1, 1], [.5, .5], true);
    // read straight into the ImageData: a separate buffer was one more full-size copy
    gl.bindFramebuffer(gl.FRAMEBUFFER, R.out.fb);
    gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(id.data.buffer));
  }
  for (let i = 3; i < id.data.length; i += 4) id.data[i] = 255;
  ctx.putImageData(id, 0, 0);
  freeExport();

  let outCv = cv;
  let tw = W, th = H;
  if (opts.longEdge > 0) {
    const k = opts.longEdge / Math.max(W, H);
    if (k < 1) { tw = Math.max(1, Math.round(W * k)); th = Math.max(1, Math.round(H * k)); }
  }
  if (tw !== W || th !== H) {
    // two-step box reduction keeps stars crisp
    let cur = cv, cw = W, ch = H;
    while (cw / 2 > tw && ch / 2 > th) {
      const n = document.createElement('canvas'); n.width = Math.round(cw / 2); n.height = Math.round(ch / 2);
      n.getContext('2d').drawImage(cur, 0, 0, n.width, n.height);
      cur = n; cw = n.width; ch = n.height;
    }
    const n = document.createElement('canvas'); n.width = tw; n.height = th;
    const nx = n.getContext('2d'); nx.imageSmoothingQuality = 'high';
    nx.drawImage(cur, 0, 0, tw, th);
    outCv = n;
  }
  const mime = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }[opts.format];
  const blob = await new Promise(res => outCv.toBlob(res, mime, opts.quality / 100));
  outCv.width = outCv.height = 0; cv.width = cv.height = 0;   // release the backing stores now, not at the next GC
  return { blob, w: tw, h: th, ext: opts.format === 'jpeg' ? 'jpg' : opts.format };
}

function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

const EXPORT = { format: 'jpeg', quality: 92, longEdge: 0, suffix: '-dev' };

function exportDialog(all) {
  if (A.cur < 0) { toast('Open a photo first'); return; }
  const card = $('#card');
  card.innerHTML = `
    <h4>Export ${all ? A.imgs.length + ' photos' : 'photo'}</h4>
    <div class="cbody">
      <div class="field"><span>Format</span><select id="exFmt">
        <option value="jpeg">JPEG</option><option value="png">PNG (lossless)</option><option value="webp">WebP</option>
      </select></div>
      <div class="field"><span>Quality</span><input type="number" id="exQ" min="50" max="100" step="1"></div>
      <div class="field"><span>Long edge (px)</span><input type="number" id="exL" min="0" step="100" placeholder="0 = full size"></div>
      <div class="field"><span>Name suffix</span><input type="text" id="exS"></div>
      <div class="hint" id="exInfo"></div>
    </div>
    <div class="foot">
      <button class="tb" id="exCancel">Cancel</button>
      <button class="tb primary" id="exGo">Export</button>
    </div>`;
  $('#exFmt').value = EXPORT.format; $('#exQ').value = EXPORT.quality;
  $('#exL').value = EXPORT.longEdge || ''; $('#exS').value = EXPORT.suffix;
  const im = IM(), G = geom(im.s, im.w, im.h);
  $('#exInfo').textContent = `Full size ${Math.round(G.outW)} × ${Math.round(G.outH)} px`;
  $('#modal').classList.add('open');
  $('#exCancel').onclick = () => $('#modal').classList.remove('open');
  $('#exGo').onclick = async () => {
    EXPORT.format = $('#exFmt').value;
    EXPORT.quality = clamp(parseInt($('#exQ').value) || 92, 50, 100);
    EXPORT.longEdge = parseInt($('#exL').value) || 0;
    EXPORT.suffix = $('#exS').value;
    $('#modal').classList.remove('open');
    const targets = all ? A.imgs.map((_, i) => i) : [A.cur];
    const keep = A.cur;
    for (const i of targets) {
      const image = A.imgs[i];
      toast(`Exporting ${i + 1}/${targets.length} — ${image.name}`);
      A.cur = i; uploadLUT();
      await new Promise(r => setTimeout(r, 16));
      try {
        const r = await renderFull(image, EXPORT);
        const base = image.name.replace(/\.[^.]+$/, '');
        download(r.blob, base + EXPORT.suffix + '.' + r.ext);
      } catch (e) { console.error(e); toast('Export failed for ' + image.name); }
    }
    A.cur = keep; toast(targets.length > 1 ? `Exported ${targets.length} photos` : 'Exported');
    requestRender(false);
  };
}

/* ---------------- presets, copy/paste ---------------- */
function copySettings() {
  if (A.cur < 0) return;
  const s = JSON.parse(snapshot());
  delete s.crop; delete s.rot90; delete s.flipH; delete s.flipV; delete s.straighten; delete s.redeye;
  A.clipboard = s; toast('Settings copied');
}
function pasteSettings() {
  if (A.cur < 0 || !A.clipboard) { toast('Nothing to paste'); return; }
  const im = IM(), keep = { crop: im.s.crop, rot90: im.s.rot90, flipH: im.s.flipH, flipV: im.s.flipV, straighten: im.s.straighten, redeye: im.s.redeye || [] };
  im.s = Object.assign(defaults(), SCHEMA.migrateSettings(A.clipboard), keep);
  // brush masks cannot carry paint across photos
  im.s.masks = im.s.masks.filter(m => m.type !== 'brush');
  A.selMask = im.s.masks.length ? 0 : -1;
  syncAll(); rebuildMasks(); requestRender(true);
  toast('Settings pasted');
  // pasted Subject / Sky / People masks find their own in this photo
  if (typeof presetAIMaps === 'function') presetAIMaps(im);
}
function resetAll() {
  if (A.cur < 0) return;
  IM().s = defaults(); A.selMask = -1; A.cropDraft = null;
  syncAll(); rebuildMasks(); requestRender(true); toast('Reset');
}

/* ---------------- shortcuts ---------------- */
function wireKeys() {
  addEventListener('keydown', e => {
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.isContentEditable)) {
      if (e.key === 'Escape') t.blur(); return;
    }
    const meta = e.metaKey || e.ctrlKey;
    if (meta && e.key.toLowerCase() === 'e') { e.preventDefault(); exportDialog(e.shiftKey); return; }
    if (meta && e.key.toLowerCase() === 'c') { copySettings(); return; }
    if (meta && e.key.toLowerCase() === 'v') { pasteSettings(); return; }
    if (meta && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(e.shiftKey ? 1 : -1); return; }
    if (e.key === '\\') { if (!A.before) { A.before = true; requestRender(false); } e.preventDefault(); return; }
    if (meta) return;
    const k = e.key.toLowerCase();
    if (k === 'z') { A.view.fit = !A.view.fit; if (!A.view.fit) A.view.zoom = 1; requestRender(false); }
    if (k === 'c') toggleCrop();
    if (k === 'e') toggleRedeye();
    if (e.key === 'Escape' && A.redeyeMode) toggleRedeye(false);
    if (k === 'm') addMask('radial');
    if (k === 'g') addMask('linear');
    if (k === 'b') addMask('brush');
    if (k === 'l') addMask('lum');
    if (k === 'k') addMask('color');
    if (k === 'r' && !meta) resetAll();
    if (k === 'o') { A.showMask = !A.showMask; rebuildMasks(); requestRender(true); }
    if (e.key === '[' || e.key === ']') {
      const m = S().masks[A.selMask];
      maskBrushResize(e.key === ']');
    }
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') selectImage(A.cur + 1);
    if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') selectImage(A.cur - 1);
    if (/^[1-9]$/.test(e.key)) {
      const slot = e.key;
      if (e.shiftKey) {
        const s = JSON.parse(snapshot());
        delete s.crop; delete s.rot90; delete s.flipH; delete s.flipV; delete s.straighten; delete s.redeye;
        s.masks = s.masks.filter(m => m.type !== 'brush');
        A.presets[slot] = s; toast('Preset ' + slot + ' saved');
      } else if (A.presets[slot] && A.cur >= 0) {
        const im = IM(), keep = { crop: im.s.crop, rot90: im.s.rot90, flipH: im.s.flipH, flipV: im.s.flipV, straighten: im.s.straighten, redeye: im.s.redeye || [] };
        A.preview = null;
        if (typeof presetResult === 'function') im.s = presetResult(im, { settings: A.presets[slot], partial: !!A.presets[slot]._partial });
        else im.s = Object.assign(defaults(), JSON.parse(JSON.stringify(A.presets[slot])), keep);
        A.selMask = im.s.masks.length ? 0 : -1;
        syncAll(); rebuildMasks(); requestRender(true); toast('Preset ' + slot);
        if (typeof presetAIMaps === 'function') presetAIMaps(im);
      }
    }
  });
  addEventListener('keyup', e => {
    if (e.key === '\\') { A.before = false; requestRender(false); }
  });
}

/* ---------------- boot ---------------- */
function boot() {
  initGL();
  buildPanels();
  // wheel-adjust on sliders steps aside while the panel itself is being scrolled
  $('#insp').addEventListener('scroll', () => { A.panelScrolled = performance.now(); }, { passive: true });
  wireStage();
  wireKeys();

  $('#btnOpen').onclick = () => $('#file').click();
  $('#file').onchange = e => { loadFiles(e.target.files); e.target.value = ''; };
  $('#btnFit').onclick = () => { A.view.fit = true; requestRender(false); };
  $('#btn100').onclick = () => { A.view.fit = false; A.view.zoom = 1; requestRender(false); };
  $('#btnBefore').onclick = () => { A.before = !A.before; $('#btnBefore').classList.toggle('on', A.before); requestRender(false); };
  $('#btnCopy').onclick = copySettings;
  $('#btnPaste').onclick = pasteSettings;
  $('#btnReset').onclick = resetAll;
  $('#btnExport').onclick = () => exportDialog(false);
  $('#btnExportAll').onclick = () => exportDialog(true);
  $('#modal').onclick = e => { if (e.target.id === 'modal') $('#modal').classList.remove('open'); };

  const stage = $('#stage');
  ['dragenter', 'dragover'].forEach(t => addEventListener(t, e => { e.preventDefault(); stage.classList.add('dragover'); }));
  ['dragleave', 'drop'].forEach(t => addEventListener(t, e => { e.preventDefault(); if (t === 'dragleave' && e.relatedTarget) return; stage.classList.remove('dragover'); }));
  addEventListener('drop', e => { e.preventDefault(); if (e.dataTransfer && e.dataTransfer.files.length) loadFiles(e.dataTransfer.files); });

  const ro = new ResizeObserver(() => { requestRender(false); drawHisto(); drawCurve(); });
  ro.observe(stage); ro.observe($('#insp'));

  drawHisto(); drawCurve();
  if (!floatOK) toast('No float render target — highlight headroom limited');
}
document.addEventListener('DOMContentLoaded', boot);