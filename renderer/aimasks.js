/* ============================================================
   aimasks.js — Subject, Sky, Background, Objects, People,
   Landscape and Depth
   ------------------------------------------------------------
   Every AI mask is a component that reads a map. The maps come
   from networks bundled with the app (vendor/models, MODELS.md),
   run in aiworker.js so the interface never waits, and are kept
   per photo as bitmaps in the photo's own (source) coordinates:
   they survive re-cropping and are saved with the edit, so a photo
   is analysed once. At render time aigpu.js refines each map
   against the photo at full resolution.

     ai:subject  r = subject                      (ISNet)
     ai:segA     r g b = sky, water, vegetation   (EfficientViT-Seg)
     ai:segB     r g b = mountains, natural ground, artificial ground
     ai:segC     r g b = architecture, people, —
     depth       r = nearness                     (Depth Anything V2 S)
     ai:o<id>    r = one object                   (MobileSAM)
     ai:p<n>A..D one person's parts, over the person's box only
                 A: person, face skin, body skin
                 B: eyebrows, eye sclera, iris and pupil
                 C: lips, teeth, hair
                 D: clothes
   People are found from the segmentation's people map, one per
   connected figure (split where one figure has several faces);
   their faces come from MediaPipe Face Mesh, run on each person
   developed at full detail.
   ============================================================ */
'use strict';

const AIM = {
  worker: null, ready: null, seq: 0, pending: new Map(), loaded: new Set(), label: '', cpuLabel: 'CPU',
  where: {}, ran: new Set(), cpuOnly: new Set(), debug: {},
  queue: Promise.resolve(), pick: null, fm: null
};
const MODEL_NAMES = { subject: 'subject', seg: 'scene', depth: 'depth', samEnc: 'object', samDec: 'object' };
const TASK_MODELS = { subject: ['subject'], seg: ['seg'], depth: ['depth'], samEncode: ['samEnc', 'samDec'], samDecode: ['samDec'] };

/* models this machine's GPU has failed to run: they go straight to the CPU for a month
   (a graphics driver update may fix it; then they get another chance) */
const CPU_KEY = 'safelight.ai.cpuOnly';
try {
  const v = JSON.parse(localStorage.getItem(CPU_KEY) || 'null');
  if (v && Date.now() - v.at < 30 * 864e5) for (const m of v.models || []) AIM.cpuOnly.add(m);
} catch { }
function saveCpuOnly() {
  try { localStorage.setItem(CPU_KEY, JSON.stringify({ at: Date.now(), models: [...AIM.cpuOnly] })); } catch { }
}

const AI_FILES = {
  subject: 'isnet_general.onnx',
  seg: 'efficientvit_seg_b1_ade20k.onnx',
  depth: 'depth_anything_v2_small.onnx',
  samEnc: 'mobilesam_encoder.onnx',
  samDec: 'mobilesam_decoder.onnx'
};
const AI_ANALYSIS = 1024;                            // long edge of the frame the networks see

const LANDSCAPE = [
  ['sky', 'Sky'], ['water', 'Water'], ['vegetation', 'Vegetation'], ['mountains', 'Mountains'],
  ['naturalGround', 'Natural ground'], ['artificialGround', 'Artificial ground'], ['architecture', 'Architecture']
];
const SEGPACK = {
  sky: ['ai:segA', 0], water: ['ai:segA', 1], vegetation: ['ai:segA', 2],
  mountains: ['ai:segB', 0], naturalGround: ['ai:segB', 1], artificialGround: ['ai:segB', 2],
  architecture: ['ai:segC', 0], person: ['ai:segC', 1]
};
const PERSON_PARTS = [
  ['person', 'Entire person', 'A', 0], ['faceSkin', 'Face skin', 'A', 1], ['bodySkin', 'Body skin', 'A', 2],
  ['eyebrows', 'Eyebrows', 'B', 0], ['sclera', 'Eye sclera', 'B', 1], ['iris', 'Iris and pupil', 'B', 2],
  ['lips', 'Lips', 'C', 0], ['teeth', 'Teeth', 'C', 1], ['hair', 'Hair', 'C', 2],
  ['clothes', 'Clothes', 'D', 0]
];
const FACE_PARTS = new Set(['faceSkin', 'eyebrows', 'sclera', 'iris', 'lips', 'teeth', 'hair']);

/* ============================================================
   the worker
   ============================================================ */
function aimWorker() {
  if (AIM.ready) return AIM.ready;
  AIM.ready = (async () => {
    const base = new URL('vendor/ort/', document.baseURI).href;
    let wasmPaths = base, threads = 1;
    const cores = navigator.hardwareConcurrency || 2;
    // as batchdenoise.js: the threaded runtime can't fetch its own module from file://
    if (typeof SharedArrayBuffer !== 'undefined' && cores > 2 && typeof N !== 'undefined' && N.readAsset) {
      try {
        const r = await N.readAsset('vendor/ort/ort-wasm-simd-threaded.jsep.mjs');
        if (r && r.bytes) {
          wasmPaths = { mjs: URL.createObjectURL(new Blob([r.bytes], { type: 'text/javascript' })), wasm: base + 'ort-wasm-simd-threaded.jsep.wasm' };
          threads = Math.min(6, cores - 2);
        }
      } catch (e) { console.warn('AI masks: threaded runtime unavailable', e); }
    }
    const w = new Worker('aiworker.js');
    AIM.worker = w;
    w.onmessage = e => {
      const d = e.data;
      if (d.type === 'log') { console.log('[aiworker]', d.msg); return; }
      const p = AIM.pending.get(d.id);
      if (!p) return;
      AIM.pending.delete(d.id);
      if (d.type === 'error') p.reject(Object.assign(new Error(d.error), { gpuFailed: d.gpuFailed || null })); else p.resolve(d);
    };
    w.onerror = ev => {
      ev.preventDefault();
      const err = new Error(ev.message || 'the AI worker stopped');
      for (const p of AIM.pending.values()) p.reject(err);
      AIM.pending.clear(); AIM.worker = null; AIM.ready = null; AIM.loaded.clear(); AIM.where = {};
    };
    const device = (typeof AI !== 'undefined' && AI.device) || 'auto';
    const r = await aimCall({ type: 'setup', wasmPaths, threads, device });
    AIM.label = AIM.cpuLabel = r.label.startsWith('GPU') ? 'CPU' : r.label;
    AIM.gpu = r.label.startsWith('GPU');
    return w;
  })();
  AIM.ready.catch(() => { AIM.ready = null; if (AIM.worker) AIM.worker.terminate(); AIM.worker = null; });
  return AIM.ready;
}
function aimCall(msg, transfer) {
  const id = ++AIM.seq;
  return new Promise((resolve, reject) => {
    AIM.pending.set(id, { resolve, reject });
    AIM.worker.postMessage(Object.assign({}, msg, { id }), transfer || []);
  });
}
async function aimModel(name) {
  await aimWorker();
  if (AIM.loaded.has(name)) return;
  aiStatus('Loading the ' + ({ subject: 'subject', seg: 'scene', depth: 'depth', samEnc: 'object', samDec: 'object' }[name]) + ' model…');
  const r = await N.readAsset('vendor/models/' + AI_FILES[name]);
  if (!r || !r.bytes) throw new Error('the model ' + AI_FILES[name] + ' is missing from this build');
  const bytes = r.bytes instanceof Uint8Array ? r.bytes : new Uint8Array(r.bytes);
  const r2 = await aimCall({ type: 'load', name, bytes, cpu: AIM.cpuOnly.has(name) }, [bytes.buffer]);
  AIM.where[name] = r2.where || 'cpu';
  AIM.loaded.add(name);
}
const where = name => AIM.where[name] === 'gpu' ? 'GPU' : AIM.cpuLabel;

/* a model this GPU couldn't run (an error, or no answer): CPU from now on */
async function aiToCpu(models, reason, hung) {
  for (const m of models) AIM.cpuOnly.add(m);
  saveCpuOnly();
  console.warn('AI masks: moving', models.join(', '), 'to the CPU:', reason);
  aiStatus(`The GPU couldn't run the ${MODEL_NAMES[models[0]] || models[0]} model here — using the CPU instead (slower).`);
  if (hung || !AIM.worker) {
    // a GPU that never answers can't be talked out of it: start the worker afresh
    if (AIM.worker) AIM.worker.terminate();
    for (const p of AIM.pending.values()) p.reject(new Error('restarted'));
    AIM.pending.clear(); AIM.worker = null; AIM.ready = null; AIM.loaded.clear(); AIM.where = {};
  } else {
    for (const m of models) { AIM.loaded.delete(m); delete AIM.where[m]; }
    await aimCall({ type: 'unload', names: models }).catch(() => { });
  }
}
/* runs a task, falling back to the CPU once if the GPU fails or stalls on it */
async function aiRun(task, payload) {
  const models = TASK_MODELS[task];
  for (let attempt = 0; ; attempt++) {
    for (const m of models) await aimModel(m);
    const gpuModels = models.filter(m => AIM.where[m] === 'gpu');
    // first runs compile shaders; a real GPU answers within seconds either way
    const limit = gpuModels.length ? (AIM.debug.limit || (gpuModels.some(m => !AIM.ran.has(m)) ? 120000 : 60000)) : 0;
    const msg = Object.assign({ type: 'run', task }, payload);
    if (AIM.debug.fail === task) msg.debugFail = true;
    if (AIM.debug.hang === task) msg.debugHang = true;
    let timer = 0;
    try {
      const call = aimCall(msg);
      const r = limit ? await Promise.race([call, new Promise((_, rej) => { timer = setTimeout(() => rej(Object.assign(new Error('the GPU did not answer'), { hung: true })), limit); })]) : await call;
      clearTimeout(timer);
      models.forEach(m => AIM.ran.add(m));
      return r;
    } catch (e) {
      clearTimeout(timer);
      const failed = e.hung ? gpuModels : (e.gpuFailed || []).filter(m => models.includes(m));
      if (attempt || !failed.length) throw e;
      await aiToCpu(failed, e.message, !!e.hung);
    }
  }
}
/* one AI job at a time; the rest wait their turn */
function aiSerial(fn) {
  const run = AIM.queue.then(fn, fn);
  AIM.queue = run.catch(() => { });
  return run;
}

/* ---------- status line under the AI chips ---------- */
function aiStatus(msg) {
  const el = document.getElementById('aiStatus'); if (!el) return;
  el.textContent = msg || '';
  el.classList.toggle('on', !!msg);
}

/* ============================================================
   what the networks see
   ============================================================ */
/* the photo, uncropped and unrotated (its source orientation), developed with
   the global edits but nothing local, brightened so dark raws read normally */
async function aiFrame(im, rect, long) {
  if (im.path && typeof ensureStage === 'function') await ensureStage(im, 'half');
  const s = im.s;
  const clean = Object.assign(JSON.parse(JSON.stringify(s)), {
    masks: [], crop: rect ? { x: rect[0], y: rect[1], w: rect[2], h: rect[3] } : { x: 0, y: 0, w: 1, h: 1 },
    rot90: 0, flipH: false, flipV: false, straighten: 0,
    vignette: 0, grain: 0, sharpen: 0, nrLum: 0, nrColor: 0, redeye: []
  });
  const cw = (rect ? rect[2] : 1) * im.w, ch = (rect ? rect[3] : 1) * im.h;
  // the whole photo at most 1024 px; a crop (one person) at 1024 px, read from the full-size source
  let sc = (long || AI_ANALYSIS) / Math.max(cw, ch);
  if (!long) sc = Math.min(1, sc);
  const w = Math.max(16, Math.round(cw * sc)), h = Math.max(16, Math.round(ch * sc));
  const saved = im.s;
  let rgba;
  try {
    im.s = clean;
    const R = develop(im, w, h, [1, 1], [.5, .5], true);
    rgba = new Uint8Array(w * h * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, R.out.fb);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
  } finally { im.s = saved; freeExport(); }
  // a black frame tells a network nothing: bring the brightest 1% near white
  const hist = new Uint32Array(256), n = w * h;
  for (let i = 0; i < rgba.length; i += 4) hist[Math.max(rgba[i], rgba[i + 1], rgba[i + 2])]++;
  let run = 0, p99 = 255;
  for (let v = 255; v >= 0; v--) { run += hist[v]; if (run > n * 0.01) { p99 = Math.max(v, 8); break; } }
  const gain = Math.min(8, Math.max(1, 0.85 * 255 / p99));
  if (gain > 1.02) for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = Math.min(255, rgba[i] * gain); rgba[i + 1] = Math.min(255, rgba[i + 1] * gain); rgba[i + 2] = Math.min(255, rgba[i + 2] * gain);
  }
  for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;
  return { rgba, w, h };
}
async function analysisFrame(im) {
  const key = im.w + 'x' + im.h + ':' + (im.path || im.name || '');
  if (im.aiFrame && im.aiFrame.key === key) return im.aiFrame;
  const f = await aiFrame(im);
  f.key = key;
  im.aiFrame = f;
  return f;
}
const aiId = im => im.aiId || (im.aiId = 'i' + Math.random().toString(36).slice(2, 10));

/* maps (0..255, w x h) into an opaque RGB bitmap: up to three per canvas */
function writeMaps(im, key, chans, w, h, rect) {
  const b = ensureBitmap(im, key, 'src', w, h);
  if (b.canvas.width !== w || b.canvas.height !== h) { b.canvas.width = w; b.canvas.height = h; }
  const id = b.ctx.createImageData(w, h), d = id.data;
  for (let i = 0, p = 0; i < w * h; i++, p += 4) {
    d[p] = chans[0] ? chans[0][i] : 0; d[p + 1] = chans[1] ? chans[1][i] : 0; d[p + 2] = chans[2] ? chans[2][i] : 0; d[p + 3] = 255;
  }
  b.ctx.putImageData(id, 0, 0);
  b.rect = rect || [0, 0, 1, 1];
  b.ai = true;
  touchBitmap(im, key);
  return b;
}
function readChannel(im, key, ch) {
  const b = im.bitmaps && im.bitmaps[key]; if (!b) return null;
  const w = b.canvas.width, h = b.canvas.height, d = b.ctx.getImageData(0, 0, w, h).data, out = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) out[i] = d[i * 4 + ch];
  return { a: out, w, h };
}
const haveMap = (im, key) => !!(im.bitmaps && im.bitmaps[key] && im.bitmaps[key].canvas && im.bitmaps[key].canvas.width > 1);

/* ============================================================
   analyses (each once per photo)
   ============================================================ */
async function ensureSubject(im) {
  if (haveMap(im, 'ai:subject')) return;
  await aiSerial(async () => {
    if (haveMap(im, 'ai:subject')) return;
    await aimModel('subject');
    aiStatus('Finding the subject… (' + where('subject') + ')');
    const f = await analysisFrame(im);
    const r = await aiRun('subject', { rgba: f.rgba.slice(), w: f.w, h: f.h });
    writeMaps(im, 'ai:subject', [r.maps.subject], f.w, f.h);
  });
}
async function ensureSeg(im) {
  if (haveMap(im, 'ai:segA') && im.aiCover) return;
  await aiSerial(async () => {
    if (haveMap(im, 'ai:segA') && im.aiCover) return;
    await aimModel('seg');
    aiStatus('Reading the scene… (' + where('seg') + ')');
    const f = await analysisFrame(im);
    const r = await aiRun('seg', { rgba: f.rgba.slice(), w: f.w, h: f.h });
    const m = r.maps;
    writeMaps(im, 'ai:segA', [m.sky, m.water, m.vegetation], f.w, f.h);
    writeMaps(im, 'ai:segB', [m.mountains, m.naturalGround, m.artificialGround], f.w, f.h);
    writeMaps(im, 'ai:segC', [m.architecture, m.person], f.w, f.h);
    im.aiCover = r.cover;
  });
  if (!im.aiCover) {                                  // maps restored from a saved edit: measure them
    im.aiCover = {};
    for (const [k, [key, ch]] of Object.entries(SEGPACK)) {
      const c = readChannel(im, key, ch); let n = 0;
      if (c) for (let i = 0; i < c.a.length; i++) if (c.a[i] > 127) n++;
      im.aiCover[k] = c ? n / c.a.length : 0;
    }
  }
}
/* depth map: bright = near (masktools.js reads it for Depth Range) */
async function estimateDepth(im) {
  im = im || IM();
  if (haveMap(im, 'depth')) return;
  try {
    await aiSerial(async () => {
      if (haveMap(im, 'depth')) return;
      await aimModel('depth');
      aiStatus('Estimating depth… (' + where('depth') + ')');
      const f = await analysisFrame(im);
      const r = await aiRun('depth', { rgba: f.rgba.slice(), w: f.w, h: f.h });
      writeMaps(im, 'depth', [r.maps.depth, r.maps.depth, r.maps.depth], f.w, f.h);
    });
  } catch (e) { aiFail('Could not estimate depth', e); }
  finally { aiStatus(null); }
}
async function ensureSamEncoded(im) {
  await aiSerial(async () => {
    await aimModel('samEnc'); await aimModel('samDec');
    const f = await analysisFrame(im);
    aiStatus('Getting ready to pick objects… (' + where('samEnc') + ')');
    await aiRun('samEncode', { imgId: aiId(im), rgba: f.rgba.slice(), w: f.w, h: f.h });
  });
}
async function decodeObject(im, c) {
  await ensureSamEncoded(im);
  const f = await analysisFrame(im);
  const r = await aiSerial(async () => {
    // after a fallback the worker may be new, without this photo's encoding
    try { return await aiRun('samDecode', { imgId: aiId(im), w: f.w, h: f.h, points: c.p.points || [], box: c.p.box || null }); }
    catch (e) { if (!/not encoded/.test(e.message)) throw e; }
    await aiRun('samEncode', { imgId: aiId(im), rgba: f.rgba.slice(), w: f.w, h: f.h });
    return aiRun('samDecode', { imgId: aiId(im), w: f.w, h: f.h, points: c.p.points || [], box: c.p.box || null });
  });
  writeMaps(im, c.p.key, [r.maps.object], f.w, f.h);
  return r;
}

/* ============================================================
   people
   ============================================================ */
const FM = {
  oval: [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109],
  lipsOut: [61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291, 409, 270, 269, 267, 0, 37, 39, 40, 185],
  lipsIn: [78, 95, 88, 178, 87, 14, 317, 402, 318, 324, 308, 415, 310, 311, 312, 13, 82, 81, 80, 191],
  eyeL: [263, 249, 390, 373, 374, 380, 381, 382, 362, 398, 384, 385, 386, 387, 388, 466],
  eyeR: [33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246],
  browL: [300, 293, 334, 296, 336, 285, 295, 282, 283, 276],
  browR: [70, 63, 105, 66, 107, 55, 65, 52, 53, 46],
  irisR: [468, 469, 470, 471, 472], irisL: [473, 474, 475, 476, 477]
};

/* MediaPipe Face Mesh (vendor/facemesh), its files handed over as blobs:
   a file:// page can't fetch them */
async function faceMesh() {
  if (AIM.fm) return AIM.fm;
  AIM.fm = (async () => {
    const dir = 'vendor/facemesh/';
    const files = ['face_mesh.binarypb', 'face_mesh_solution_packed_assets.data', 'face_mesh_solution_simd_wasm_bin.data', 'face_mesh_solution_packed_assets_loader.js',
      'face_mesh_solution_simd_wasm_bin.js', 'face_mesh_solution_simd_wasm_bin.wasm', 'face_mesh_solution_wasm_bin.js', 'face_mesh_solution_wasm_bin.wasm'];
    const urls = {};
    for (const f of files) {
      const r = await N.readAsset(dir + f);
      if (!r || !r.bytes) throw new Error('face model file ' + f + ' is missing');
      const type = f.endsWith('.js') ? 'text/javascript' : f.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream';
      urls[f] = URL.createObjectURL(new Blob([r.bytes], { type }));
    }
    if (typeof FaceMesh === 'undefined') await loadScript(dir + 'face_mesh.js');
    const fm = new FaceMesh({ locateFile: f => urls[f] || (dir + f) });
    fm.setOptions({ maxNumFaces: 6, refineLandmarks: true, minDetectionConfidence: 0.45, minTrackingConfidence: 0.45, selfieMode: false });
    let resolveRes = null;
    fm.onResults(r => { if (resolveRes) { const f = resolveRes; resolveRes = null; f(r); } });
    await fm.initialize();
    return {
      async detect(canvas) {
        if (fm.reset) fm.reset();                     // every photo is a new scene, not the next video frame
        const p = new Promise(res => { resolveRes = res; });
        await fm.send({ image: canvas });
        const r = await p;
        return (r && r.multiFaceLandmarks) || [];
      }
    };
  })();
  AIM.fm.catch(() => { AIM.fm = null; });
  return AIM.fm;
}

/* polygons and circles into a 0..1 coverage array, antialiased */
function rasterize(w, h, drawFn) {
  const c = new OffscreenCanvas(w, h), g = c.getContext('2d');
  g.fillStyle = '#fff'; drawFn(g);
  const d = g.getImageData(0, 0, w, h).data, out = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) out[i] = d[i * 4 + 3] / 255;
  return out;
}
const polyPath = (g, lm, idx, w, h) => { g.beginPath(); idx.forEach((k, i) => { const p = lm[k]; if (i) g.lineTo(p.x * w, p.y * h); else g.moveTo(p.x * w, p.y * h); }); g.closePath(); };
function blurF(a, w, h, r) {
  if (r < 1) return a;
  const t = new Float32Array(w * h), o = new Float32Array(w * h);
  for (let y = 0; y < h; y++) { let s = 0, n = 0; const row = y * w;
    for (let x = -r; x < w + r; x++) {
      if (x + r < w && x + r >= 0) { s += a[row + x + r]; n++; }
      if (x - r - 1 >= 0 && x - r - 1 < w) { s -= a[row + x - r - 1]; n--; }
      if (x >= 0 && x < w) t[row + x] = s / Math.max(1, n);
    } }
  for (let x = 0; x < w; x++) { let s = 0, n = 0;
    for (let y = -r; y < h + r; y++) {
      if (y + r < h && y + r >= 0) { s += t[(y + r) * w + x]; n++; }
      if (y - r - 1 >= 0 && y - r - 1 < h) { s -= t[(y - r - 1) * w + x]; n--; }
      if (y >= 0 && y < h) o[y * w + x] = s / Math.max(1, n);
    } }
  return o;
}
const sstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const toU8 = a => { const o = new Uint8Array(a.length); for (let i = 0; i < a.length; i++) o[i] = a[i] <= 0 ? 0 : a[i] >= 1 ? 255 : Math.round(a[i] * 255); return o; };

/* connected figures in the people map (analysis resolution) */
function figures(pm, w, h) {
  const lab = new Int32Array(w * h).fill(-1), out = [];
  const stack = new Int32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    if (lab[i] >= 0 || pm[i] < 128) continue;
    const id = out.length; let sp = 0, n = 0, x0 = w, y0 = h, x1 = 0, y1 = 0;
    stack[sp++] = i; lab[i] = id;
    while (sp) {
      const j = stack[--sp], x = j % w, y = (j / w) | 0; n++;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      const nb = [x > 0 ? j - 1 : -1, x < w - 1 ? j + 1 : -1, y > 0 ? j - w : -1, y < h - 1 ? j + w : -1];
      for (const k of nb) if (k >= 0 && lab[k] < 0 && pm[k] >= 128) { lab[k] = id; stack[sp++] = k; }
    }
    out.push({ id, n, box: [x0, y0, x1 + 1, y1 + 1] });
  }
  return { lab, figs: out };
}

/* a skin model from the cheeks of a face (YCbCr), or a generic one */
function skinModel(px, w, h, region) {
  const cb = [], cr = [], yy = [];
  if (region) for (let i = 0; i < w * h; i++) if (region[i] > 0.9) {
    const r = px[i * 4], g = px[i * 4 + 1], b = px[i * 4 + 2];
    yy.push(0.299 * r + 0.587 * g + 0.114 * b); cb.push(128 - 0.168736 * r - 0.331264 * g + 0.5 * b); cr.push(128 + 0.5 * r - 0.418688 * g - 0.081312 * b);
  }
  if (cb.length < 40) return { mcb: 102, mcr: 152, scb: 12, scr: 11, ylo: 40, yhi: 255 };
  const mean = a => a.reduce((s, v) => s + v, 0) / a.length;
  const sd = (a, m) => Math.sqrt(a.reduce((s, v) => s + (v - m) * (v - m), 0) / a.length);
  const mcb = mean(cb), mcr = mean(cr); const ys = yy.slice().sort((a, b) => a - b);
  return { mcb, mcr, scb: Math.max(4, sd(cb, mcb)), scr: Math.max(4, sd(cr, mcr)), ylo: ys[Math.floor(ys.length * 0.03)] * 0.45, yhi: 255 };
}
function skinDist(m, r, g, b) {
  const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b, cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
  return Math.hypot((cb - m.mcb) / m.scb, (cr - m.mcr) / m.scr);
}
function skinAt(m, r, g, b) {
  const y = 0.299 * r + 0.587 * g + 0.114 * b, cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b, cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
  const d = Math.hypot((cb - m.mcb) / m.scb, (cr - m.mcr) / m.scr);
  return (1 - sstep(2.2, 3.6, d)) * sstep(m.ylo * 0.8, m.ylo, y);
}

/* the parts of one person, over their crop (cw x ch) */
function personParts(px, cw, ch, member, face) {
  const P = cw * ch, z = () => new Float32Array(P);
  const part = { person: member, faceSkin: z(), bodySkin: z(), eyebrows: z(), sclera: z(), iris: z(), lips: z(), teeth: z(), hair: z(), clothes: z() };
  let ovalD = z(), skinM;
  if (face) {
    const lm = face;
    const oval = rasterize(cw, ch, g => { polyPath(g, lm, FM.oval, cw, ch); g.fill(); });
    const brows = rasterize(cw, ch, g => { polyPath(g, lm, FM.browL, cw, ch); g.fill(); polyPath(g, lm, FM.browR, cw, ch); g.fill(); });
    const eyes = rasterize(cw, ch, g => { polyPath(g, lm, FM.eyeL, cw, ch); g.fill(); polyPath(g, lm, FM.eyeR, cw, ch); g.fill(); });
    const lipsO = rasterize(cw, ch, g => { polyPath(g, lm, FM.lipsOut, cw, ch); g.fill(); });
    const lipsI = rasterize(cw, ch, g => { polyPath(g, lm, FM.lipsIn, cw, ch); g.fill(); });
    const irises = rasterize(cw, ch, g => {
      for (const ring of [FM.irisL, FM.irisR]) {
        const c0 = lm[ring[0]]; if (!c0) continue;
        let rr = 0; for (let k = 1; k < 5; k++) rr += Math.hypot((lm[ring[k]].x - c0.x) * cw, (lm[ring[k]].y - c0.y) * ch);
        g.beginPath(); g.arc(c0.x * cw, c0.y * ch, rr / 4, 0, 6.2832); g.fill();
      }
    });
    // face box, for the head region and the hair seeds
    let fx0 = 1, fy0 = 1, fx1 = 0, fy1 = 0;
    for (const k of FM.oval) { const p = lm[k]; fx0 = Math.min(fx0, p.x); fy0 = Math.min(fy0, p.y); fx1 = Math.max(fx1, p.x); fy1 = Math.max(fy1, p.y); }
    const fw = (fx1 - fx0) * cw, fh = (fy1 - fy0) * ch, fcx = (fx0 + fx1) / 2 * cw;
    // the cheeks: the face minus its features, well inside the outline
    const inner = blurF(oval, cw, ch, Math.max(1, Math.round(fw * 0.06)));
    const cheeks = new Float32Array(P);
    for (let i = 0; i < P; i++) cheeks[i] = inner[i] > 0.97 && eyes[i] < 0.01 && brows[i] < 0.01 && lipsO[i] < 0.01 && (i / cw | 0) > fy0 * ch + fh * 0.35 ? 1 : 0;
    skinM = skinModel(px, cw, ch, cheeks);
    ovalD = blurF(oval, cw, ch, Math.max(1, Math.round(fw * 0.04)));
    for (let i = 0; i < P; i++) ovalD[i] = Math.min(1, ovalD[i] * 2);
    // hair: next to the head, not skin, and like the hair above the forehead
    const seeds = [];
    for (let y = Math.max(0, Math.round(fy0 * ch - fh * 0.22)); y < Math.round(fy0 * ch + fh * 0.02); y++)
      for (let x = Math.max(0, Math.round(fcx - fw * 0.22)); x < Math.min(cw, Math.round(fcx + fw * 0.22)); x++) {
        // above the face outline is hair (or a hat) whatever its colour: fair hair
        // can sit right on the skin model, so it isn't asked
        const i = y * cw + x; if (member[i] < 0.5 || oval[i] > 0.05) continue;
        seeds.push([px[i * 4], px[i * 4 + 1], px[i * 4 + 2]]);
      }
    let hairM = null;
    if (seeds.length >= 25) {
      const m = [0, 1, 2].map(k => seeds.reduce((s, v) => s + v[k], 0) / seeds.length);
      const sd = [0, 1, 2].map(k => Math.max(10, Math.sqrt(seeds.reduce((s, v) => s + (v[k] - m[k]) ** 2, 0) / seeds.length)));
      hairM = { m, sd };
    }
    const hcy = fy0 * ch + fh * 0.3;
    for (let i = 0; i < P; i++) {
      const x = i % cw, y = (i / cw) | 0, r = px[i * 4], g = px[i * 4 + 1], b = px[i * 4 + 2];
      const sk = skinAt(skinM, r, g, b);
      // head region: an ellipse around the face, plus the sides below it for long hair
      const ex = (x - fcx) / (fw * 1.0), ey = (y - hcy) / (fh * 0.95);
      const head = Math.max(1 - sstep(0.85, 1.05, Math.hypot(ex, ey)),
        (y > hcy && y < fy1 * ch + fh * 0.7 && Math.abs(x - fcx) < fw * 0.85) ? 1 - sstep(fy1 * ch + fh * 0.35, fy1 * ch + fh * 0.7, y) : 0);
      let hair = 0;
      if (head > 0) {
        if (y < fy0 * ch + fh * 0.12) {
          // above the hairline, inside the figure, is hair (or a hat), whatever its colour
          hair = head * (1 - oval[i]);
        } else if (hairM) {
          // beside and below the face: hair and skin compete; whichever model the pixel sits closer to wins it
          const dh = Math.hypot((r - hairM.m[0]) / hairM.sd[0], (g - hairM.m[1]) / hairM.sd[1], (b - hairM.m[2]) / hairM.sd[2]) / 1.732;
          const ds = skinDist(skinM, r, g, b) / 1.6;
          const like = 1 - sstep(1.3, 2.4, dh), win = sstep(-0.4, 0.4, ds - dh);
          // under the chin only at the sides: the neck and collar sit in the middle
          const side = y > fy1 * ch ? sstep(fw * 0.3, fw * 0.45, Math.abs(x - fcx)) : 1;
          hair = head * like * win * side * (1 - oval[i] * 0.9);
        }
      }
      hair *= member[i];
      part.hair[i] = hair;
      const feat = Math.max(brows[i], eyes[i], lipsO[i]);
      part.faceSkin[i] = oval[i] * (1 - feat) * (1 - hair) * member[i];
      part.eyebrows[i] = brows[i];
      part.iris[i] = irises[i] * eyes[i];
      part.sclera[i] = eyes[i] * (1 - irises[i]);
      part.lips[i] = lipsO[i] * (1 - lipsI[i]);
      const L = 0.299 * r + 0.587 * g + 0.114 * b, mx = Math.max(r, g, b), sat = mx ? (mx - Math.min(r, g, b)) / mx : 0;
      part.teeth[i] = lipsI[i] * sstep(skinM.ylo * 1.6, skinM.ylo * 2.4, L) * (1 - sstep(0.25, 0.45, sat));
    }
  } else skinM = skinModel(px, cw, ch, null);
  for (let i = 0; i < P; i++) {
    const r = px[i * 4], g = px[i * 4 + 1], b = px[i * 4 + 2];
    const sk = skinAt(skinM, r, g, b) * (1 - part.hair[i]), rest = member[i] * (1 - ovalD[i]) * (1 - part.hair[i]);
    part.bodySkin[i] = rest * sk;
    part.clothes[i] = rest * (1 - sk);
  }
  // a little softness so edges aren't stair-stepped before refinement
  for (const k of ['bodySkin', 'clothes', 'hair']) part[k] = blurF(part[k], cw, ch, 1);
  return part;
}

async function ensurePeople(im) {
  if (im.aiPeople) return im.aiPeople;
  await ensureSeg(im);
  return aiSerial(async () => {
    if (im.aiPeople) return im.aiPeople;
    const pm = readChannel(im, 'ai:segC', 1);
    const { lab, figs } = figures(pm.a, pm.w, pm.h);
    const big = figs.filter(f => f.n > pm.w * pm.h * 0.003).sort((a, b) => b.n - a.n).slice(0, 8);
    const people = [];
    let fm = null;
    try { fm = await faceMesh(); AIM.faceIssue = ''; } catch (e) { AIM.faceIssue = 'face model: ' + (e && e.message || e); console.warn('face model unavailable; people without parts', e); }
    for (const fig of big) {
      aiStatus(`Looking at person ${people.length + 1}…`);
      // the figure's box, with room for hair, in source coordinates
      const bw = fig.box[2] - fig.box[0], bh = fig.box[3] - fig.box[1];
      const x0 = Math.max(0, fig.box[0] - bw * 0.08), x1 = Math.min(pm.w, fig.box[2] + bw * 0.08);
      const y0 = Math.max(0, fig.box[1] - bh * 0.12), y1 = Math.min(pm.h, fig.box[3] + bh * 0.05);
      const rect = [x0 / pm.w, y0 / pm.h, (x1 - x0) / pm.w, (y1 - y0) / pm.h];
      const crop = await aiFrame(im, rect, 1024);
      const cw = crop.w, ch = crop.h, P = cw * ch;
      // faces in this figure
      let faces = [];
      if (fm) {
        const cv = new OffscreenCanvas(cw, ch);
        cv.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(crop.rgba.buffer), cw, ch), 0, 0);
        const c2 = document.createElement('canvas'); c2.width = cw; c2.height = ch; c2.getContext('2d').drawImage(cv, 0, 0);
        try { faces = await fm.detect(c2); } catch (e) { AIM.faceIssue = 'face mesh: ' + (e && e.message || e); console.warn('face mesh failed', e); }
        faces = faces.filter(lm => {
          const c = lm[1]; if (!c) return false;
          const ax = Math.round((rect[0] + c.x * rect[2]) * pm.w), ay = Math.round((rect[1] + c.y * rect[3]) * pm.h);
          for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
            const x = ax + dx, y = ay + dy;
            if (x >= 0 && y >= 0 && x < pm.w && y < pm.h && lab[y * pm.w + x] === fig.id) return true;
          }
          return false;
        });
      }
      // membership: this figure (soft from the people map), split between faces when it has several
      const member0 = new Float32Array(P);
      for (let i = 0; i < P; i++) {
        const sx = (rect[0] + ((i % cw) + 0.5) / cw * rect[2]) * pm.w - 0.5, sy = (rect[1] + (((i / cw) | 0) + 0.5) / ch * rect[3]) * pm.h - 0.5;
        const xi = Math.max(0, Math.min(pm.w - 1, Math.round(sx))), yi = Math.max(0, Math.min(pm.h - 1, Math.round(sy)));
        let near = false;
        for (let dy = -2; dy <= 2 && !near; dy++) for (let dx = -2; dx <= 2 && !near; dx++) {
          const x = xi + dx, y = yi + dy;
          if (x >= 0 && y >= 0 && x < pm.w && y < pm.h && lab[y * pm.w + x] === fig.id) near = true;
        }
        if (!near) continue;
        // bilinear people probability
        const xa = Math.max(0, Math.min(pm.w - 1, Math.floor(sx))), ya = Math.max(0, Math.min(pm.h - 1, Math.floor(sy)));
        const xb = Math.min(pm.w - 1, xa + 1), yb = Math.min(pm.h - 1, ya + 1), tx = Math.min(1, Math.max(0, sx - xa)), ty = Math.min(1, Math.max(0, sy - ya));
        const v = ((pm.a[ya * pm.w + xa] * (1 - tx) + pm.a[ya * pm.w + xb] * tx) * (1 - ty) + (pm.a[yb * pm.w + xa] * (1 - tx) + pm.a[yb * pm.w + xb] * tx) * ty) / 255;
        member0[i] = sstep(0.25, 0.75, v);
      }
      const groups = faces.length > 1 ? faces : [faces[0] || null];
      for (let gi = 0; gi < groups.length && people.length < 8; gi++) {
        const face = groups[gi];
        let member = member0;
        if (groups.length > 1) {
          // each pixel goes to the nearest face, measured mostly sideways
          member = new Float32Array(P);
          const ctr = groups.map(lm => [lm[1].x * cw, lm[1].y * ch]);
          for (let i = 0; i < P; i++) {
            if (!member0[i]) continue;
            const x = i % cw, y = (i / cw) | 0;
            let best = 0, bd = Infinity;
            ctr.forEach((c, k) => { const d = Math.hypot(x - c[0], (y - c[1]) * 0.35); if (d < bd) { bd = d; best = k; } });
            if (best === gi) member[i] = member0[i];
          }
          member = blurF(member, cw, ch, 1);
        }
        const parts = personParts(crop.rgba, cw, ch, member, face);
        const n = people.length + 1, base = 'ai:p' + n;
        const P8 = {}; for (const k in parts) P8[k] = toU8(parts[k]);
        writeMaps(im, base + 'A', [P8.person, P8.faceSkin, P8.bodySkin], cw, ch, rect);
        writeMaps(im, base + 'B', [P8.eyebrows, P8.sclera, P8.iris], cw, ch, rect);
        writeMaps(im, base + 'C', [P8.lips, P8.teeth, P8.hair], cw, ch, rect);
        writeMaps(im, base + 'D', [P8.clothes], cw, ch, rect);
        // a small portrait for the picker
        const th = document.createElement('canvas'); const ts = 56 / Math.max(cw, ch);
        th.width = Math.max(8, Math.round(cw * ts)); th.height = Math.max(8, Math.round(ch * ts));
        const tc = new OffscreenCanvas(cw, ch); tc.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(crop.rgba.buffer), cw, ch), 0, 0);
        th.getContext('2d').drawImage(tc, 0, 0, th.width, th.height);
        people.push({ n, rect, face: !!face, thumb: th.toDataURL('image/jpeg', 0.8) });
      }
    }
    im.aiPeople = people;
    return people;
  });
}
/* people found in an earlier session: their maps came back with the edit */
function peopleFromMaps(im) {
  const out = [];
  for (let n = 1; n <= 8; n++) if (haveMap(im, 'ai:p' + n + 'A')) out.push({ n, rect: im.bitmaps['ai:p' + n + 'A'].rect, face: true, thumb: null });
  return out;
}

/* ============================================================
   making masks
   ============================================================ */
function aiComp(tool, op, p) {
  const c = MASKMODEL.newComp(tool, op || 'add', Object.assign({ refine: true }, p));
  c.space = 'src';
  return c;
}
function placeComps(comps, op, name) {
  const s = S();
  if (op && selMask()) {
    const m = selMask();
    comps.forEach(c => { c.op = op; m.comps.push(c); });
    A.selComp = m.comps.length - 1;
  } else {
    if (s.masks.length >= MAXM) { toast(MAXM + ' masks max per photo'); return false; }
    s.masks.push(MASKMODEL.newMask(name, comps, defMaskAdj(), s.masks.length));
    A.selMask = s.masks.length - 1; A.selComp = 0;
  }
  A.showMask = true;
  rebuildMasks(); requestRender(true);
  return true;
}
function aiFail(title, e) {
  console.error(e);
  aiStatus(null);
  if (typeof showError === 'function') showError(title, [String(e && e.message || e), 'The other mask tools still work — a brush or a gradient can do the job by hand.']);
  else toast(title + ': ' + (e && e.message || e));
}

/* kind: 'ai.subject' | 'ai.sky' | 'ai.background' | 'ai.object' | 'ai.person' | 'ai.landscape' | 'depth'
   op: absent = a new mask; 'add' / 'sub' / 'inter' = into the selected mask */
async function aiCreate(kind, op) {
  const im = IM();
  if (!im) { toast('Open a photo first'); return; }
  if (!op && S().masks.length >= MAXM) { toast(MAXM + ' masks max per photo'); return; }
  try {
    if (kind === 'ai.subject' || kind === 'ai.background' || kind === 'subject') {
      await ensureSubject(im);
      const c = readChannel(im, 'ai:subject', 0); let n = 0; for (let i = 0; i < c.a.length; i++) if (c.a[i] > 127) n++;
      if (n / c.a.length < 0.004) throw new Error('nothing stood out as a subject in this photo');
      const bg = kind === 'ai.background';
      placeComps([aiComp(bg ? 'ai.background' : 'ai.subject', op, { key: 'ai:subject', ch: 0 })], op, bg ? 'Background' : 'Subject');
    } else if (kind === 'ai.sky') {
      await ensureSeg(im);
      if ((im.aiCover.sky || 0) < 0.002) throw new Error('no sky found in this photo');
      placeComps([aiComp('ai.sky', op, { key: SEGPACK.sky[0], ch: SEGPACK.sky[1] })], op, 'Sky');
    } else if (kind === 'ai.landscape') {
      await ensureSeg(im);
      aiStatus(null);
      landscapePicker(op);
    } else if (kind === 'ai.person') {
      await ensurePeople(im);
      aiStatus(null);
      if (!im.aiPeople.length) throw new Error('no people found in this photo');
      peoplePicker(op);
    } else if (kind === 'ai.object') {
      await ensureSamEncoded(im);
      AIM.pick = { op: op || null };
      aiStatus('Click an object, or drag a box around it. Esc cancels.');
      document.getElementById('stage').classList.add('aipick');
      return;
    } else if (kind === 'depth') {
      await estimateDepth(im);
    }
    aiStatus(null);
  } catch (e) { aiFail('Could not make that mask', e); }
}

/* ---------- masks that arrive from a preset or a paste ----------
   They name the AI maps they use (ai:subject, ai:segA, ai:p1A…) but this photo
   may not have made them yet: run each analysis they need, then redraw, so the
   mask's settings land on this photo's own subject, sky or people. */
const AI_REDO = { 'ai.subject': ensureSubject, 'ai.background': ensureSubject, 'ai.sky': ensureSeg, 'ai.landscape': ensureSeg, 'ai.person': ensurePeople };
function aiMapsNeeded(im) {
  const out = [];
  for (const m of (im && im.s && im.s.masks) || []) for (const c of m.comps || [])
    if (AI_REDO[c.tool] && c.p && c.p.key && !haveMap(im, c.p.key)) out.push(c);
  return out;
}
async function aiRefreshMaps(im) {
  const need = aiMapsNeeded(im);
  if (!need.length) return { ran: 0, empty: [] };
  const fns = [...new Set(need.map(c => AI_REDO[c.tool]))];
  const failed = [];
  for (const fn of fns) {
    try { await fn(im); } catch (e) { failed.push(String(e && e.message || e)); console.warn('preset mask analysis failed', e); }
  }
  aiStatus(null);
  // what still has no map: a Person 2 in a photo of one person, or an analysis that failed
  const empty = [...new Set(aiMapsNeeded(im).map(c => (c.p && c.p.label) || AI_NAMES[c.tool] || c.tool))];
  if (im === IM()) {
    rebuildMasks(); requestRender(true);
    if (failed.length) toast('Could not redo the AI masks: ' + failed[0]);
    else if (empty.length) toast('Not in this photo: ' + empty.join(', '));
  }
  return { ran: fns.length, empty, failed };
}
const AI_NAMES = { 'ai.subject': 'Subject', 'ai.background': 'Background', 'ai.sky': 'Sky', 'ai.landscape': 'Landscape', 'ai.person': 'Person' };

/* ---------- pickers (People, Landscape) ---------- */
function pickerHost() { return document.getElementById('aiPick'); }
function closePicker() { const h = pickerHost(); if (h) { h.innerHTML = ''; h.classList.remove('on'); } }
function pickerFrame(title, body, onCreate, canSeparate) {
  const h = pickerHost(); if (!h) return;
  h.innerHTML = `<div class="aiph">${title}<span class="x" title="Close">×</span></div><div class="aipb"></div>` +
    `<div class="aipf">${canSeparate ? '<label><input type="checkbox" id="aiSep"> Separate masks</label>' : ''}<span class="sp"></span><div class="chip" id="aiCancel">Cancel</div><div class="chip on" id="aiOk">Create</div></div>`;
  h.querySelector('.aipb').append(body);
  h.classList.add('on');
  h.querySelector('.x').onclick = closePicker;
  h.querySelector('#aiCancel').onclick = closePicker;
  h.querySelector('#aiOk').onclick = () => { const sep = !!(h.querySelector('#aiSep') || {}).checked; closePicker(); onCreate(sep); };
}
function landscapePicker(op) {
  const im = IM(), cov = im.aiCover || {};
  const body = document.createElement('div');
  for (const [k, label] of LANDSCAPE) {
    const pct = (cov[k] || 0) * 100, ok = pct >= 0.2;
    const row = document.createElement('label'); row.className = 'aipr' + (ok ? '' : ' off');
    row.innerHTML = `<input type="checkbox" data-k="${k}" ${ok ? '' : 'disabled'}> ${label}<span class="pc">${ok ? pct.toFixed(pct < 10 ? 1 : 0) + '%' : 'not found'}</span>`;
    body.append(row);
  }
  pickerFrame('Landscape', body, sep => {
    const ks = [...body.querySelectorAll('input:checked')].map(i => i.dataset.k);
    if (!ks.length) return;
    const mk = k => aiComp('ai.landscape', op, { key: SEGPACK[k][0], ch: SEGPACK[k][1], cls: k, label: LANDSCAPE.find(x => x[0] === k)[1] });
    if (sep && !op) ks.forEach(k => placeComps([mk(k)], null, LANDSCAPE.find(x => x[0] === k)[1]));
    else placeComps(ks.map(mk), op, ks.length === 1 ? LANDSCAPE.find(x => x[0] === ks[0])[1] : 'Landscape');
  }, !op);
}
function peoplePicker(op) {
  const im = IM(), people = im.aiPeople || [];
  const body = document.createElement('div');
  for (const p of people) {
    const blk = document.createElement('div'); blk.className = 'aipp';
    blk.innerHTML = `<div class="aipt">${p.thumb ? `<img src="${p.thumb}">` : ''}<b>Person ${p.n}</b>${p.face ? '' : '<span class="pc">no face found</span>'}</div>`;
    const grid = document.createElement('div'); grid.className = 'aipg';
    for (const [k, label] of PERSON_PARTS) {
      const ok = p.face || !FACE_PARTS.has(k);
      const row = document.createElement('label'); row.className = 'aipr' + (ok ? '' : ' off');
      row.innerHTML = `<input type="checkbox" data-n="${p.n}" data-k="${k}" ${ok ? '' : 'disabled'}${k === 'person' && people.length === 1 ? ' checked' : ''}> ${label}`;
      grid.append(row);
    }
    blk.append(grid); body.append(blk);
  }
  pickerFrame('People', body, sep => {
    const picks = [...body.querySelectorAll('input:checked')].map(i => [+i.dataset.n, i.dataset.k]);
    if (!picks.length) return;
    const mk = ([n, k]) => {
      const [, label, sfx, ch] = PERSON_PARTS.find(x => x[0] === k);
      return aiComp('ai.person', op, { key: 'ai:p' + n + sfx, ch, person: n, part: k, label: 'Person ' + n + ' · ' + label });
    };
    const nameOf = ([n, k]) => 'Person ' + n + (k === 'person' ? '' : ' · ' + PERSON_PARTS.find(x => x[0] === k)[1]);
    if (sep && !op) picks.forEach(pk => placeComps([mk(pk)], null, nameOf(pk)));
    else placeComps(picks.map(mk), op, picks.length === 1 ? nameOf(picks[0]) : (new Set(picks.map(p => p[0])).size === 1 ? 'Person ' + picks[0][0] : 'People'));
  }, !op);
}

/* ---------- Objects: click, box, refine ---------- */
async function objectPrompt(c, f0, f1, mode) {
  const im = IM(), G = geom(im.s, im.w, im.h);
  const a = frame2src(G, im, f0), b = frame2src(G, im, f1);
  const box = Math.abs(f1[0] - f0[0]) > 0.012 || Math.abs(f1[1] - f0[1]) > 0.012;
  const p = c.p;
  if (mode === 'new') { p.points = []; p.box = null; }
  if (box && mode === 'new') p.box = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
  else p.points = (p.points || []).concat([[+a[0].toFixed(5), +a[1].toFixed(5), mode === 'remove' ? 0 : 1]]);
  try {
    aiStatus('Selecting…');
    const r = await decodeObject(im, c);
    aiStatus(null);
    if (r.cover < 0.0005) toast('Nothing much there — try a box around the object');
  } catch (e) { aiFail('Could not select that object', e); }
  rebuildMasks(); requestRender(true);
}
/* a press while picking a new object (no mask needs to be selected) */
function aiPointerDown(e, V, f) {
  if (!AIM.pick || e.button !== 0) return false;
  A.drag = { kind: 'aiobj', c: AIM.pick, f0: f, f1: f, isNew: true };
  return true;
}
function aiPointerUp() {
  const d = A.drag; if (!d || d.kind !== 'aiobj') return;
  if (d.isNew) {
    const op = AIM.pick && AIM.pick.op;
    AIM.pick = null; document.getElementById('stage').classList.remove('aipick'); aiStatus(null);
    const c = aiComp('ai.object', op, { key: 'ai:o' + Math.random().toString(36).slice(2, 9), ch: 0, points: [], box: null });
    if (!placeComps([c], op, 'Object')) return;
    objectPrompt(c, d.f0, d.f1, 'new');
  } else objectPrompt(d.c, d.f0, d.f1, d.mode);
}

const _pdMT = typeof maskPointerDownMore === 'function' ? maskPointerDownMore : null;
const _pmMT = typeof maskPointerMoveMore === 'function' ? maskPointerMoveMore : null;
const _ovMT = typeof drawMaskOverlayMore === 'function' ? drawMaskOverlayMore : null;
maskPointerDownMore = function (e, V, f, m, c) {
  if (c.tool === 'ai.object') {
    // click: select again; Shift-click: add to it; Alt-click: take away; drag: a box
    A.drag = { kind: 'aiobj', c, f0: f, f1: f, mode: e.altKey ? 'remove' : e.shiftKey ? 'add' : 'new' };
    return true;
  }
  return _pdMT ? _pdMT(e, V, f, m, c) : false;
};
maskPointerMoveMore = function (e, V, f, d) {
  if (d.kind === 'aiobj') { d.f1 = f; drawOverlay(); return true; }
  return _pmMT ? _pmMT(e, V, f, d) : false;
};
drawMaskOverlayMore = function (g, V, m, c, scr) {
  if (_ovMT) _ovMT(g, V, m, c, scr);
  if (c && c.tool === 'ai.object') {
    const im = IM(), G = V.G || geom(im.s, im.w, im.h);
    for (const p of c.p.points || []) {
      const q = scr([p[0], p[1]]);
      g.beginPath(); g.arc(q[0], q[1], 5, 0, 6.2832); g.fillStyle = p[2] ? '#5fcf80' : '#ef6b5b'; g.fill();
      g.strokeStyle = '#0a0e12'; g.lineWidth = 1.5; g.stroke();
    }
    if (c.p.box) {
      const a = img2screen(V, ...src2frame(G, im, [c.p.box[0], c.p.box[1]])), b = img2screen(V, ...src2frame(G, im, [c.p.box[2], c.p.box[3]]));
      g.setLineDash([5, 4]); g.strokeStyle = '#e9a23b'; g.strokeRect(a[0], a[1], b[0] - a[0], b[1] - a[1]); g.setLineDash([]);
    }
  }
  const d = A.drag;
  if (d && d.kind === 'aiobj') {
    const a = img2screen(V, d.f0[0], d.f0[1]), b = img2screen(V, d.f1[0], d.f1[1]);
    g.setLineDash([5, 4]); g.strokeStyle = '#e9a23b'; g.lineWidth = 1.5; g.strokeRect(a[0], a[1], b[0] - a[0], b[1] - a[1]); g.setLineDash([]);
  }
};

/* ---------- each AI component's own controls ---------- */
const _ccMT = typeof buildCompControlsMore === 'function' ? buildCompControlsMore : null;
buildCompControlsMore = function (host, m, c) {
  if (_ccMT) _ccMT(host, m, c);
  if (!c.tool.startsWith('ai.')) return;
  const im = IM(), p = c.p;
  const g = document.createElement('div'); g.className = 'grp'; host.append(g);
  if (c.tool === 'ai.landscape') {
    const sel = document.createElement('select'); sel.className = 'msel';
    sel.innerHTML = LANDSCAPE.map(([k, l]) => `<option value="${k}"${k === p.cls ? ' selected' : ''}>${l}</option>`).join('');
    sel.onchange = () => { const k = sel.value; Object.assign(p, { cls: k, key: SEGPACK[k][0], ch: SEGPACK[k][1], label: LANDSCAPE.find(x => x[0] === k)[1] }); rebuildMasks(); requestRender(true); };
    g.append(sel);
  }
  if (c.tool === 'ai.person') {
    const people = (im.aiPeople && im.aiPeople.length ? im.aiPeople : peopleFromMaps(im));
    const ps = document.createElement('select'); ps.className = 'msel';
    ps.innerHTML = people.map(q => `<option value="${q.n}"${q.n === p.person ? ' selected' : ''}>Person ${q.n}</option>`).join('');
    const pt = document.createElement('select'); pt.className = 'msel';
    pt.innerHTML = PERSON_PARTS.map(([k, l]) => `<option value="${k}"${k === p.part ? ' selected' : ''}>${l}</option>`).join('');
    const set = () => {
      const n = +ps.value, k = pt.value, [, label, sfx, ch] = PERSON_PARTS.find(x => x[0] === k);
      Object.assign(p, { person: n, part: k, key: 'ai:p' + n + sfx, ch, label: 'Person ' + n + ' · ' + label });
      rebuildMasks(); requestRender(true);
    };
    ps.onchange = set; pt.onchange = set;
    g.append(ps, pt);
  }
  const rf = document.createElement('div'); rf.className = 'chip' + (p.refine !== false ? ' on' : ''); rf.textContent = 'Refine edges';
  rf.title = 'Snap the edge to the photo at full resolution (guided filter)';
  rf.onclick = () => { p.refine = p.refine === false; rebuildMasks(); requestRender(true); };
  g.append(rf);
  if (c.tool === 'ai.object') {
    const cl = document.createElement('div'); cl.className = 'chip'; cl.textContent = 'Pick again';
    cl.onclick = () => { p.points = []; p.box = null; toast('Click the object, or drag a box around it'); };
    g.append(cl);
  } else {
    const rc = document.createElement('div'); rc.className = 'chip'; rc.textContent = 'Analyse again';
    rc.title = 'Run the model on this photo again (after denoising or big tone changes)';
    rc.onclick = async () => {
      const keys = Object.keys(im.bitmaps || {}).filter(k => /^ai:(subject|seg|p\d)/.test(k));
      keys.forEach(k => { delete im.bitmaps[k]; });
      im.aiFrame = null; im.aiCover = null; im.aiPeople = null;
      if (c.tool === 'ai.subject' || c.tool === 'ai.background') await ensureSubject(im).catch(e => aiFail('Could not analyse', e));
      else if (c.tool === 'ai.person') await ensurePeople(im).catch(e => aiFail('Could not analyse', e));
      else await ensureSeg(im).catch(e => aiFail('Could not analyse', e));
      aiStatus(null); rebuildMasks(); requestRender(true);
    };
    g.append(rc);
  }
  const hint = {
    'ai.subject': 'The most prominent subject. Subtract it from a sky or background mask to keep those edits off it.',
    'ai.background': 'Everything but the subject.',
    'ai.sky': 'The sky, edges refined against the photo.',
    'ai.landscape': 'One kind of scenery, found by the scene model.',
    'ai.person': 'One part of one person.',
    'ai.object': 'Click to select again, <b>Shift</b>-click to add to it, <b>Alt</b>-click to take away, or drag a box.'
  }[c.tool];
  host.insertAdjacentHTML('beforeend', `<div class="hint">${hint}${haveMap(im, p.key) ? '' : ' <b>Its map is missing</b> — press Analyse again.'}</div>`);
};

/* ---------- wiring ---------- */
document.addEventListener('DOMContentLoaded', () => {
  const st = document.getElementById('stage'); if (!st) return;
  st.addEventListener('pointerup', aiPointerUp, true);
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && AIM.pick) { AIM.pick = null; st.classList.remove('aipick'); aiStatus(null); A.drag = null; drawOverlay(); }
  });
});
