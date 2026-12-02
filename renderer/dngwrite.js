/* ============================================================
   dngwrite.js — a linear DNG from developed-before pixels
   ------------------------------------------------------------
   Lightroom can't open a .fedr (a denoised photo) or edit a PNG with
   raw-style sliders. A linear DNG it can: demosaiced pixels in linear
   light, with the colour matrix that says what they mean, so Lightroom
   treats it like a raw — white balance, highlight recovery and all —
   and the edits ride inside it as an XMP packet.

   The pixels are linear sRGB primaries, white balanced (Safelight's
   own working space), stored as 16-bit integers. Anything brighter
   than white is kept: the white level sits a whole number of stops
   above 1.0 and BaselineExposure tells Lightroom to brighten it back.
   Nothing here touches the page: it runs (and is tested) under Node.
   ============================================================ */
'use strict';

(function (root) {
  const T = { BYTE: 1, ASCII: 2, SHORT: 3, LONG: 4, RATIONAL: 5, UNDEFINED: 7, SRATIONAL: 10 };
  const SIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 10: 8 };
  // XYZ (D65) -> linear sRGB: what ColorMatrix1 means when the "camera" sees in sRGB primaries
  const XYZ_SRGB = [3.2404542, -1.5371385, -0.4985314, -0.9692660, 1.8760108, 0.0415560, 0.0556434, -0.2040259, 1.0572252];

  function rational(v, signed) {
    const d = 1000000;
    let n = Math.round(v * d);
    if (!signed && n < 0) n = 0;
    return [n, d];
  }

  /* opts: { w, h, rgb (Uint16Array w*h*3), headroomStops, orientation, make, model, xmp (string), software }
     -> Uint8Array */
  function linearDng(opts) {
    const { w, h, rgb } = opts;
    if (!(w > 0 && h > 0) || !rgb || rgb.length < w * h * 3) throw new Error('linearDng: no pixels');
    const enc = new TextEncoder();
    const ascii = s => { const b = enc.encode(String(s || '') + '\0'); return b; };
    const entries = [];
    const add = (tag, type, values) => entries.push({ tag, type, values });

    const rowsPerStrip = Math.max(1, Math.floor((1 << 20) / (w * 6)));   // about a megabyte a strip
    const strips = Math.ceil(h / rowsPerStrip);
    const stripBytes = [];
    for (let k = 0; k < strips; k++) stripBytes.push(Math.min(rowsPerStrip, h - k * rowsPerStrip) * w * 6);

    add(254, T.LONG, [0]);                                  // NewSubfileType: the main image
    add(256, T.LONG, [w]);
    add(257, T.LONG, [h]);
    add(258, T.SHORT, [16, 16, 16]);
    add(259, T.SHORT, [1]);                                 // uncompressed
    add(262, T.SHORT, [34892]);                             // LinearRaw
    add(271, T.ASCII, ascii(opts.make || 'Safelight'));
    add(272, T.ASCII, ascii(opts.model || 'Linear DNG'));
    add(273, T.LONG, new Array(strips).fill(0));            // StripOffsets, filled in below
    add(274, T.SHORT, [opts.orientation || 1]);
    add(277, T.SHORT, [3]);
    add(278, T.LONG, [rowsPerStrip]);
    add(279, T.LONG, stripBytes);
    add(284, T.SHORT, [1]);                                 // chunky
    add(305, T.ASCII, ascii(opts.software || 'Safelight'));
    add(339, T.SHORT, [1, 1, 1]);                           // unsigned integers
    if (opts.xmp) add(700, T.BYTE, enc.encode(opts.xmp));
    add(50706, T.BYTE, [1, 4, 0, 0]);                       // DNGVersion
    add(50707, T.BYTE, [1, 1, 0, 0]);                       // DNGBackwardVersion
    add(50708, T.ASCII, ascii(opts.uniqueModel || ((opts.make || 'Safelight') + ' ' + (opts.model || 'Linear DNG'))));
    add(50714, T.SHORT, [0, 0, 0]);                         // BlackLevel
    add(50717, T.LONG, [65535, 65535, 65535]);              // WhiteLevel
    add(50721, T.SRATIONAL, XYZ_SRGB.flatMap(v => rational(v, true)));   // ColorMatrix1
    add(50728, T.RATIONAL, [1, 1, 1, 1, 1, 1]);             // AsShotNeutral: already balanced
    add(50730, T.SRATIONAL, rational(opts.headroomStops || 0, true));   // BaselineExposure
    add(50778, T.SHORT, [21]);                              // CalibrationIlluminant1: D65
    // RawDataUniqueID: Lightroom keys its caches on it, so every file gets its own
    const uid = new Uint8Array(16);
    for (let i = 0; i < 16; i++) uid[i] = Math.floor(Math.random() * 256);
    add(50781, T.BYTE, uid);
    entries.sort((a, b) => a.tag - b.tag);

    // layout: header, IFD, out-of-line values, pixel strips
    const ifdSize = 2 + entries.length * 12 + 4;
    let extra = 0;
    const valueBytes = e => (e.type === T.BYTE || e.type === T.ASCII || e.type === T.UNDEFINED ? e.values.length : e.values.length / ((e.type === T.RATIONAL || e.type === T.SRATIONAL) ? 2 : 1)) * SIZE[e.type];
    for (const e of entries) { const n = valueBytes(e); e.bytes = n; if (n > 4) { e.off = 8 + ifdSize + extra; extra += n + (n & 1); } }
    const dataStart = 8 + ifdSize + extra;
    const pixelBytes = stripBytes.reduce((a, b) => a + b, 0);
    const out = new Uint8Array(dataStart + pixelBytes);
    const dv = new DataView(out.buffer);
    // strip offsets
    const so = entries.find(e => e.tag === 273);
    let p = dataStart; for (let k = 0; k < strips; k++) { so.values[k] = p; p += stripBytes[k]; }

    out.set([0x49, 0x49, 42, 0]);                           // "II*\0"
    dv.setUint32(4, 8, true);
    dv.setUint16(8, entries.length, true);
    const writeVals = (e, at) => {
      let o = at;
      if (e.type === T.BYTE || e.type === T.ASCII || e.type === T.UNDEFINED) { out.set(e.values instanceof Uint8Array ? e.values : Uint8Array.from(e.values), o); return; }
      for (const v of e.values) {
        if (e.type === T.SHORT) { dv.setUint16(o, v, true); o += 2; }
        else if (e.type === T.LONG) { dv.setUint32(o, v, true); o += 4; }
        else if (e.type === T.RATIONAL) { dv.setUint32(o, v, true); o += 4; }
        else if (e.type === T.SRATIONAL) { dv.setInt32(o, v, true); o += 4; }
      }
    };
    entries.forEach((e, i) => {
      const at = 10 + i * 12;
      dv.setUint16(at, e.tag, true);
      dv.setUint16(at + 2, e.type, true);
      const count = (e.type === T.RATIONAL || e.type === T.SRATIONAL) ? e.values.length / 2 : e.values.length;
      dv.setUint32(at + 4, count, true);
      if (e.bytes <= 4) writeVals(e, at + 8); else { dv.setUint32(at + 8, e.off, true); writeVals(e, e.off); }
    });
    dv.setUint32(10 + entries.length * 12, 0, true);       // no next IFD

    // pixels, little-endian
    const px = new Uint16Array(out.buffer, dataStart, pixelBytes / 2);
    px.set(rgb.subarray(0, w * h * 3));
    return out;
  }

  /* linear float values (1.0 = white) -> the 16-bit samples and the headroom they need.
     get(i) reads channel value i (of w*h*3). */
  function quantize(w, h, get) {
    let max = 0;
    const n = w * h * 3;
    for (let i = 0; i < n; i += 7) { const v = get(i); if (v > max) max = v; }
    const stops = Math.max(0, Math.min(4, Math.ceil(Math.log2(Math.max(1, max * 1.02)))));
    const scale = 65535 / Math.pow(2, stops);
    const out = new Uint16Array(n);
    for (let i = 0; i < n; i++) { const v = get(i) * scale; out[i] = v <= 0 ? 0 : v >= 65535 ? 65535 : Math.round(v); }
    return { rgb: out, headroomStops: stops };
  }

  const api = { linearDng, quantize };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.DNGWRITE = api;
})(typeof window !== 'undefined' ? window : globalThis);
