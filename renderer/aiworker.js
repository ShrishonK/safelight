/* ============================================================
   aiworker.js — the AI masks' networks, off the interface thread
   ------------------------------------------------------------
   The page sends the photo once per analysis as a small sRGB
   frame (1024 px on its long side, the source's own orientation,
   uncropped). Each task resizes it for its network, runs it and
   returns plain 8-bit maps at the frame's size, so the page only
   copies them into canvases. Sliders, scrolling and painting never
   wait on a network.

   Networks (all bundled in vendor/models, see MODELS.md):
     subject  ISNet (general use)                  1024 x 1024
     seg      EfficientViT-Seg B1, ADE20K classes   512 on the short side
     depth    Depth Anything V2 Small               518 on the short side
     sam      MobileSAM encoder + prompt decoder    1024 on the long side

   Models load on first use and stay loaded. A GPU (WebGPU) is used
   when there is one; otherwise the CPU runtime, with threads.
   ============================================================ */
'use strict';

importScripts('vendor/ort/ort.min.js');

const W_ = { ort: null, gpu: false, device: 'auto', sessions: {}, where: {}, sam: new Map(), label: 'CPU' };
const post = (m, t) => self.postMessage(m, t || []);

const MEAN = [0.485, 0.456, 0.406], STD = [0.229, 0.224, 0.225];

/* ---------- ADE20K classes into the groups the Landscape mask offers ---------- */
const GROUPS = {
  sky: [2],
  water: [21, 26, 60, 104, 109, 113, 128],
  vegetation: [4, 9, 17, 66, 72],
  mountains: [16, 34, 68],
  naturalGround: [13, 29, 46, 91, 94],
  artificialGround: [3, 6, 11, 52, 53, 54, 59, 121, 140],
  architecture: [0, 1, 25, 42, 48, 61, 79, 84, 86, 106],
  person: [12]
};
const GROUP_ORDER = ['sky', 'water', 'vegetation', 'mountains', 'naturalGround', 'artificialGround', 'architecture', 'person'];

/* ---------- the runtime ---------- */
async function setup(d) {
  const ort = self.ort;
  if (!ort) throw new Error('the inference runtime failed to load');
  ort.env.wasm.wasmPaths = d.wasmPaths;
  ort.env.wasm.numThreads = d.threads || 1;
  ort.env.webgpu.powerPreference = 'high-performance';
  ort.env.logLevel = 'error';
  W_.ort = ort; W_.device = d.device || 'auto';
  W_.gpu = false;
  if (W_.device !== 'cpu') {
    try { W_.gpu = !!(self.navigator.gpu && await self.navigator.gpu.requestAdapter({ powerPreference: 'high-performance' })); }
    catch { W_.gpu = false; }
  }
  W_.label = W_.gpu ? 'GPU' : `CPU × ${ort.env.wasm.numThreads}`;
  return { label: W_.label };
}

/* cpu: the page has seen this model fail on this machine's GPU before */
async function load(name, bytes, cpu) {
  if (W_.sessions[name]) return W_.where[name];
  const ort = W_.ort, gpu = W_.gpu && !cpu;
  const opts = { executionProviders: gpu ? ['webgpu', 'wasm'] : ['wasm'], graphOptimizationLevel: 'all' };
  try { W_.sessions[name] = await ort.InferenceSession.create(bytes, opts); W_.where[name] = gpu ? 'gpu' : 'cpu'; }
  catch (e) {
    if (!gpu) throw e;
    // some graphs don't run on every GPU; the CPU always can
    W_.sessions[name] = await ort.InferenceSession.create(bytes, Object.assign({}, opts, { executionProviders: ['wasm'] }));
    W_.where[name] = 'cpu';
  }
  return W_.where[name];
}
async function unload(names) {
  for (const n of names || []) {
    const s = W_.sessions[n]; delete W_.sessions[n]; delete W_.where[n];
    if (s && s.release) try { await s.release(); } catch { }
  }
}

/* ---------- pixels ---------- */
function canvasOf(rgba, w, h) {
  const c = new OffscreenCanvas(w, h);
  c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, w * h * 4), w, h), 0, 0);
  return c;
}
/* the frame resized (aspect not kept unless the sizes keep it) into a CHW float tensor */
function tensorOf(src, W, H, norm, pad) {
  const c = new OffscreenCanvas(pad ? pad[0] : W, pad ? pad[1] : H), g = c.getContext('2d');
  g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
  g.drawImage(src, 0, 0, W, H);
  const CW = c.width, CH = c.height, px = g.getImageData(0, 0, CW, CH).data, P = CW * CH;
  const out = new Float32Array(3 * P);
  for (let i = 0, p = 0; i < P; i++, p += 4) {
    const inside = !pad || ((i % CW) < W && ((i / CW) | 0) < H);
    for (let ch = 0; ch < 3; ch++) {
      const v = px[p + ch] / 255;
      out[ch * P + i] = !inside ? 0 : norm === 'imagenet' ? (v - MEAN[ch]) / STD[ch] : norm === 'half' ? v - 0.5 : norm === 'sam' ? (v * 255 - [123.675, 116.28, 103.53][ch]) / [58.395, 57.12, 57.375][ch] : v;
    }
  }
  return out;
}
/* a float map (sw x sh) resampled bilinearly to w x h, as 0..255 */
function resample(src, sw, sh, w, h, f) {
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const fy = Math.min(sh - 1, Math.max(0, (y + 0.5) * sh / h - 0.5)), y0 = Math.floor(fy), y1 = Math.min(sh - 1, y0 + 1), ty = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = Math.min(sw - 1, Math.max(0, (x + 0.5) * sw / w - 0.5)), x0 = Math.floor(fx), x1 = Math.min(sw - 1, x0 + 1), tx = fx - x0;
      const v = (src[y0 * sw + x0] * (1 - tx) + src[y0 * sw + x1] * tx) * (1 - ty) + (src[y1 * sw + x0] * (1 - tx) + src[y1 * sw + x1] * tx) * ty;
      const q = f ? f(v) : v;
      out[y * w + x] = q <= 0 ? 0 : q >= 1 ? 255 : Math.round(q * 255);
    }
  }
  return out;
}
const sigmoid = x => 1 / (1 + Math.exp(-x));

/* ---------- tasks ---------- */
async function subject(d) {
  const s = W_.sessions.subject, ort = W_.ort, N = 1024;
  const x = tensorOf(canvasOf(d.rgba, d.w, d.h), N, N, 'half');
  const r = await s.run({ [s.inputNames[0]]: new ort.Tensor('float32', x, [1, 3, N, N]) });
  const m = r[s.outputNames[0]].data;
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < m.length; i++) { if (m[i] < lo) lo = m[i]; if (m[i] > hi) hi = m[i]; }
  // ISNet ends in a sigmoid; a flat frame (nothing found) stays near zero
  const span = hi - lo, unit = lo >= -0.01 && hi <= 1.01;
  const map = resample(m, N, N, d.w, d.h, v => unit ? v : span > 0 ? (v - lo) / span : 0);
  return { maps: { subject: map } };
}

async function seg(d) {
  const s = W_.sessions.seg, ort = W_.ort, sh = 512;
  let W, H;
  if (d.w >= d.h) { H = sh; W = Math.max(32, Math.round(sh * d.w / d.h / 32) * 32); }
  else { W = sh; H = Math.max(32, Math.round(sh * d.h / d.w / 32) * 32); }
  const x = tensorOf(canvasOf(d.rgba, d.w, d.h), W, H, 'imagenet');
  const r = await s.run({ [s.inputNames[0]]: new ort.Tensor('float32', x, [1, 3, H, W]) });
  const t = r[s.outputNames[0]], [, C, h, w] = t.dims, lg = t.data, P = h * w;
  // softmax over the classes, summed into groups
  const grp = {}; for (const k of GROUP_ORDER) grp[k] = new Float32Array(P);
  const lut = new Int8Array(C).fill(-1);
  GROUP_ORDER.forEach((k, gi) => GROUPS[k].forEach(ci => { lut[ci] = gi; }));
  const arrs = GROUP_ORDER.map(k => grp[k]);
  for (let i = 0; i < P; i++) {
    let mx = -Infinity;
    for (let c = 0; c < C; c++) { const v = lg[c * P + i]; if (v > mx) mx = v; }
    let sum = 0;
    for (let c = 0; c < C; c++) sum += Math.exp(lg[c * P + i] - mx);
    for (let c = 0; c < C; c++) { const g = lut[c]; if (g >= 0) arrs[g][i] += Math.exp(lg[c * P + i] - mx) / sum; }
  }
  const maps = {}, cover = {};
  for (const k of GROUP_ORDER) {
    maps[k] = resample(grp[k], w, h, d.w, d.h);
    let n = 0; for (let i = 0; i < P; i++) if (grp[k][i] > 0.5) n++;
    cover[k] = n / P;
  }
  return { maps, cover };
}

async function depth(d) {
  const s = W_.sessions.depth, ort = W_.ort, sh = 518;
  let W, H;
  if (d.w >= d.h) { H = sh; W = Math.min(1036, Math.max(14, Math.round(sh * d.w / d.h / 14) * 14)); }
  else { W = sh; H = Math.min(1036, Math.max(14, Math.round(sh * d.h / d.w / 14) * 14)); }
  const x = tensorOf(canvasOf(d.rgba, d.w, d.h), W, H, 'imagenet');
  const r = await s.run({ [s.inputNames[0]]: new ort.Tensor('float32', x, [1, 3, H, W]) });
  const t = r[s.outputNames[0]], dims = t.dims, oh = dims[dims.length - 2], ow = dims[dims.length - 1], m = t.data;
  // relative inverse depth (bigger = nearer), spread over 0..1 by its own range
  const sorted = Float32Array.from(m).sort();
  const lo = sorted[Math.floor(sorted.length * 0.01)], hi = sorted[Math.floor(sorted.length * 0.995)];
  const span = (hi - lo) || 1;
  return { maps: { depth: resample(m, ow, oh, d.w, d.h, v => (v - lo) / span) } };
}

/* MobileSAM: the image is encoded once per photo and kept; each prompt only runs the decoder */
async function samEncode(d) {
  if (W_.sam.has(d.imgId)) return { cached: true };
  const s = W_.sessions.samEnc, ort = W_.ort, N = 1024;
  const sc = N / Math.max(d.w, d.h), w = Math.round(d.w * sc), h = Math.round(d.h * sc);
  const x = tensorOf(canvasOf(d.rgba, d.w, d.h), w, h, 'sam', [N, N]);
  const r = await s.run({ [s.inputNames[0]]: new ort.Tensor('float32', x, [1, 3, N, N]) });
  const e = r[s.outputNames[0]];
  // a handful of photos' worth (4 MB each)
  if (W_.sam.size >= 6) W_.sam.delete(W_.sam.keys().next().value);
  const copy = e.data.slice();
  W_.sam.set(d.imgId, { data: copy, dims: e.dims, sc });
  return { cached: false };
}
async function samDecode(d) {
  const e = W_.sam.get(d.imgId); if (!e) throw new Error('the photo is not encoded yet');
  const s = W_.sessions.samDec, ort = W_.ort;
  const pts = [], lab = [];
  for (const p of d.points || []) { pts.push(p[0] * d.w * e.sc, p[1] * d.h * e.sc); lab.push(p[2] ? 1 : 0); }
  if (d.box) { pts.push(d.box[0] * d.w * e.sc, d.box[1] * d.h * e.sc, d.box[2] * d.w * e.sc, d.box[3] * d.h * e.sc); lab.push(2, 3); }
  else { pts.push(0, 0); lab.push(-1); }             // the padding point the decoder expects without a box
  const n = lab.length;
  const feeds = {
    image_embeddings: new ort.Tensor('float32', e.data, e.dims),
    point_coords: new ort.Tensor('float32', Float32Array.from(pts), [1, n, 2]),
    point_labels: new ort.Tensor('float32', Float32Array.from(lab), [1, n]),
    mask_input: new ort.Tensor('float32', new Float32Array(256 * 256), [1, 1, 256, 256]),
    has_mask_input: new ort.Tensor('float32', new Float32Array([0]), [1]),
    orig_im_size: new ort.Tensor('float32', new Float32Array([d.h, d.w]), [2])
  };
  const r = await s.run(feeds);
  const masks = r.masks, iou = r.iou_predictions.data, k = masks.dims[1];
  // one click is ambiguous (shirt, person, crowd): take the mask the model is surest of.
  // More clicks or a box pin it down; then the first mask is the intended one.
  let best = 0;
  if ((d.points || []).length + (d.box ? 1 : 0) <= 1) for (let i = 1; i < k; i++) if (iou[i] > iou[best]) best = i;
  const P = d.w * d.h, off = best * P, out = new Uint8Array(P);
  let n1 = 0;
  for (let i = 0; i < P; i++) { const v = sigmoid(masks.data[off + i] * 1.5); out[i] = Math.round(v * 255); if (v > 0.5) n1++; }
  return { maps: { object: out }, cover: n1 / P, score: iou[best] };
}

const TASKS = { subject, seg, depth, samEncode, samDecode };
const NEEDS = { subject: ['subject'], seg: ['seg'], depth: ['depth'], samEncode: ['samEnc'], samDecode: ['samDec'] };

self.onmessage = async (ev) => {
  const d = ev.data;
  try {
    if (d.type === 'setup') { post({ type: 'ready', id: d.id, ...(await setup(d)) }); return; }
    if (d.type === 'has') { post({ type: 'result', id: d.id, has: !!W_.sessions[d.name] }); return; }
    if (d.type === 'load') { const where = await load(d.name, d.bytes, d.cpu); post({ type: 'result', id: d.id, where, label: W_.label }); return; }
    if (d.type === 'unload') { await unload(d.names); post({ type: 'result', id: d.id }); return; }
    if (d.type === 'run') {
      for (const n of NEEDS[d.task] || []) if (!W_.sessions[n]) throw new Error('model ' + n + ' is not loaded');
      const onGpu = (NEEDS[d.task] || []).filter(n => W_.where[n] === 'gpu');
      // test hooks (tests/render/aichecks.js): a GPU that fails, or never answers
      if (d.debugFail && onGpu.length) throw new RangeError('Maximum call stack size exceeded (simulated GPU failure)');
      if (d.debugHang && onGpu.length) await new Promise(() => { });
      const t0 = performance.now();
      const res = await TASKS[d.task](d);
      res.ms = Math.round(performance.now() - t0);
      const tr = res.maps ? Object.values(res.maps).map(a => a.buffer) : [];
      post({ type: 'result', id: d.id, ...res }, tr);
    }
  } catch (e) {
    // a failure while a model ran on the GPU: the page moves that model to the CPU and retries
    const gpuModels = d.type === 'run' ? (NEEDS[d.task] || []).filter(n => W_.where[n] === 'gpu') : [];
    post({ type: 'error', id: d.id, error: String(e && e.message || e), gpuFailed: gpuModels.length ? gpuModels : null });
  }
};
