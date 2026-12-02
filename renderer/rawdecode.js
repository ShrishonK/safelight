/* ============================================================
   rawdecode.js — camera raw -> linear RGBA half floats
   ------------------------------------------------------------
   Shared by rawworker.js (importScripts) and, where workers can't
   start, by loader.js on the page itself.

   LibRaw 0.22 (WebAssembly) does the decoding. It knows every Sony
   body up to the a7R V, a6700, FX30 and a9 III, including the lossless
   and lossy compressed ARW 4.0/5.0 files dcraw never learnt to read,
   and it decodes a 24 MP frame four to five times faster than the old
   asm.js dcraw build (about 4 s instead of 20 s). dcraw is still here
   as a second opinion for anything LibRaw turns down.

   Settings match what dcraw -4 -w gave before (camera white balance,
   linear 16-bit sRGB primaries, no auto-brightening, AHD), so edits
   made on earlier versions look the same.
   ============================================================ */
'use strict';

(function (G) {
  const BASE = (G.document && G.document.baseURI) || G.location.href;
  const url = p => new URL(p, BASE).href;

  /* ---------- half-float helpers ---------- */
  const _f32 = new Float32Array(1), _i32 = new Int32Array(_f32.buffer);
  function toHalf(v) {
    _f32[0] = v; const x = _i32[0];
    let bits = (x >> 16) & 0x8000, m = (x >> 12) & 0x07ff;
    const e = (x >> 23) & 0xff;
    if (e < 103) return bits;
    if (e > 142) return bits | 0x7c00;
    if (e < 113) { m |= 0x0800; return bits + (m >> (114 - e)) + ((m >> (113 - e)) & 1); }
    bits |= ((e - 112) << 10) | (m >> 1);
    return bits + (m & 1);
  }
  let LUT = null;
  function halfLUT() {                       // 16-bit code value -> half float of value/65535
    if (LUT) return LUT;
    LUT = new Uint16Array(65536);
    for (let i = 0; i < 65536; i++) LUT[i] = toHalf(i / 65535);
    return LUT;
  }

  /* interleaved 16-bit samples -> RGBA half floats, box-reduced by powers of two
     until the frame fits the GPU. get(p) reads one sample at index p. */
  function packRGBA(w, h, stride, get, maxTex) {
    const L = halfLUT(), ONE = toHalf(1);
    let k = 1;
    while (maxTex && (Math.ceil(w / k) > maxTex || Math.ceil(h / k) > maxTex)) k *= 2;
    const tw = Math.floor(w / k), th = Math.floor(h / k);
    const rgba = new Uint16Array(tw * th * 4);
    const gi = stride >= 3 ? 1 : 0, bi = stride >= 3 ? 2 : 0;
    if (k === 1) {
      for (let n = tw * th, p = 0, o = 0; o < n * 4; o += 4, p += stride) {
        rgba[o] = L[get(p)]; rgba[o + 1] = L[get(p + gi)]; rgba[o + 2] = L[get(p + bi)]; rgba[o + 3] = ONE;
      }
    } else {
      const kk = k * k;
      for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) {
        let r = 0, g = 0, b = 0;
        for (let dy = 0; dy < k; dy++) {
          let p = ((y * k + dy) * w + x * k) * stride;
          for (let dx = 0; dx < k; dx++, p += stride) { r += get(p); g += get(p + gi); b += get(p + bi); }
        }
        const o = (y * tw + x) * 4;
        rgba[o] = L[Math.min(65535, Math.round(r / kk))];
        rgba[o + 1] = L[Math.min(65535, Math.round(g / kk))];
        rgba[o + 2] = L[Math.min(65535, Math.round(b / kk))];
        rgba[o + 3] = ONE;
      }
    }
    return { w: tw, h: th, rgba, reduced: k };
  }

  /* ---------- LibRaw ---------- */
  let modP = null;
  function libraw(load) {
    if (modP) return modP;
    modP = (async () => {
      if (!G.LibRawFactory) await load(url('vendor/libraw/libraw.js'));
      const bin = await (await fetch(url('vendor/libraw/libraw.wasm'))).arrayBuffer();
      let fail;
      const failed = new Promise((_, rej) => { fail = rej; });
      return Promise.race([failed, G.LibRawFactory({
        instantiateWasm(imports, done) {
          WebAssembly.instantiate(bin, imports).then(r => done(r.instance), fail);
          return {};
        },
        print() { }, printErr() { }
      })]);
    })();
    modP.catch(() => { modP = null; });
    return modP;
  }

  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const p2 = n => String(n).padStart(2, '0');
  // the same strings dcraw -i -v printed, so older code and caches read them alike
  function metaFrom(md) {
    if (!md) return {};
    const make = String(md.camera_make || '').trim(), model = String(md.camera_model || '').trim();
    const s = +md.shutter || 0, f = +md.aperture || 0, fl = +md.focal_len || 0;
    let timestamp = '';
    if (md.timestamp > 0) {
      const d = new Date(md.timestamp * 1000);   // LibRaw built the time with this runtime's clock
      timestamp = `${DAYS[d.getDay()]} ${MONTHS[d.getMonth()]} ${String(d.getDate()).padStart(2, ' ')} ` +
        `${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())} ${d.getFullYear()}`;
    }
    const sideways = (md.flip | 0) & 4;
    return {
      camera: [make, model].filter(Boolean).join(' '),
      iso: md.iso_speed ? String(Math.round(md.iso_speed)) : '',
      shutter: !s ? '' : s >= 0.3 ? (Math.round(s * 10) / 10) + ' sec' : '1/' + Math.round(1 / s) + ' sec',
      aperture: f ? 'f/' + f.toFixed(1) : '',
      focal: fl ? fl.toFixed(1) + ' mm' : '',
      timestamp,
      outW: sideways ? md.height : md.width, outH: sideways ? md.width : md.height,
      decoder: 'LibRaw 0.22'
    };
  }

  function errText(e) {
    if (e && typeof e === 'object' && !(e instanceof Error)) return 'unsupported file';   // a C++ exception from LibRaw
    return String(e && e.message || e);
  }
  const isMemory = m => /memory|OOM|allocat|out of bounds|Array buffer/i.test(m);

  async function viaLibRaw(bytes, o, load) {
    const M = await libraw(load);
    const lr = new M.LibRaw();
    try {
      lr.open(bytes, {
        useCameraWb: true, useCameraMatrix: 1, outputColor: 1, outputBps: 16,
        // linear output: the wrapper only takes all six of LibRaw's gamm[] values
        gamm: [1, 1, 0, 0, 0, 0], noAutoBright: true, userQual: 3, highlight: 0,
        // dcraw had no "adjust maximum"; without this LibRaw brightens some frames by up to a third
        adjustMaximumThr: 0,
        halfSize: !!o.half
      });
      const meta = metaFrom(lr.metadata(false));
      const im = lr.imageData();
      if (!im || !im.data || !im.width || !im.height) throw new Error('decoder gave an empty frame');
      const d = im.data, c = im.colors || 3;
      const get = im.bits === 8 ? (p => d[p] * 257) : (p => d[p]);
      const r = packRGBA(im.width, im.height, c, get, o.maxTex);
      r.meta = meta;
      return r;
    } finally {
      try { lr.free && lr.free(); } catch (e) { }
      try { lr.delete && lr.delete(); } catch (e) { }
    }
  }

  /* ---------- dcraw (asm.js), the second opinion ---------- */
  function parsePPM(b) {
    let i = 0;
    const token = () => {
      while (i < b.length && (b[i] === 32 || b[i] === 10 || b[i] === 13 || b[i] === 9)) i++;
      if (b[i] === 35) { while (i < b.length && b[i] !== 10) i++; return token(); }
      let s = '';
      while (i < b.length && b[i] > 32) { s += String.fromCharCode(b[i]); i++; }
      return s;
    };
    if (token() !== 'P6') throw new Error('unexpected decoder output');
    const w = parseInt(token()), h = parseInt(token()), maxv = parseInt(token());
    i++;
    if (!w || !h) throw new Error('decoder gave an empty frame');
    return { w, h, maxv, off: i };
  }
  async function viaDcraw(bytes, o, load) {
    if (!G.dcraw) await load(url('vendor/dcraw.js'));
    let meta = {};
    try {
      const txt = G.dcraw(bytes, { verbose: true, identify: true });
      if (typeof txt === 'string') {
        const g = k => (txt.match(new RegExp(k + ':\\s*(.+)')) || [, ''])[1].trim();
        const size = /Output size:\s*(\d+)\s*x\s*(\d+)/.exec(txt);
        meta = {
          camera: g('Camera'), iso: g('ISO speed'), shutter: g('Shutter'), aperture: g('Aperture'),
          focal: g('Focal length'), timestamp: g('Timestamp'), outW: size ? +size[1] : 0, outH: size ? +size[2] : 0,
          decoder: 'dcraw'
        };
      }
    } catch (e) { /* metadata is a nicety */ }
    const opts = { useCameraWhiteBalance: true, use16BitLinearMode: true };
    if (o.half) opts.setHalfSizeMode = true;
    let out = G.dcraw(bytes, opts);
    if (out && typeof out === 'object' && !(out instanceof Uint8Array)) out = Object.values(out)[0];
    if (!out || typeof out === 'string' || out.length < 64) throw new Error('not recognised');
    const { w, h, maxv, off } = parsePPM(out);
    const get = maxv === 255 ? (p => out[off + p] * 257) : (p => (out[off + 2 * p] << 8) | out[off + 2 * p + 1]);
    const r = packRGBA(w, h, 3, get, o.maxTex);
    r.meta = meta;
    return r;
  }

  /* bytes: Uint8Array. o: { half, maxTex }. load(url): runs a classic script.
     -> { w, h, rgba, reduced, meta } or throws an Error whose .memory says
        whether a second attempt with more room might succeed */
  async function decode(bytes, o, load) {
    let first;
    try {
      return await viaLibRaw(bytes, o, load);
    } catch (e) { first = errText(e); }
    if (isMemory(first)) {
      const err = new Error('the decoder ran out of memory on this frame');
      err.memory = true;
      throw err;
    }
    try {
      return await viaDcraw(bytes, o, load);
    } catch (e) {
      const m = errText(e);
      const err = new Error(isMemory(m) || /^abort/i.test(m)
        ? 'the decoder ran out of memory on this frame'
        : 'this file is not a raw image the decoder recognises (' + first + ')');
      err.memory = isMemory(m) || /^abort/i.test(m);
      throw err;
    }
  }

  /* what a Lightroom export needs to know about a raw without decoding it:
     the camera's as-shot white balance and colour matrix, and how it's turned */
  async function info(bytes, load) {
    const M = await libraw(load);
    const lr = new M.LibRaw();
    try {
      lr.open(bytes, { useCameraWb: true });
      const md = lr.metadata(true) || {};
      const cd = md.color_data || {};
      const arr = v => v ? Array.from(v, x => (x && typeof x === 'object') ? Array.from(x, Number) : Number(x)) : null;
      return { camMul: arr(cd.cam_mul), camXyz: arr(cd.cam_xyz), flip: md.flip | 0, width: md.width, height: md.height, make: md.camera_make, model: md.camera_model };
    } finally {
      try { lr.free && lr.free(); } catch (e) { }
      try { lr.delete && lr.delete(); } catch (e) { }
    }
  }

  G.RAWDEC = { decode, info, toHalf, metaFrom };
})(self);
