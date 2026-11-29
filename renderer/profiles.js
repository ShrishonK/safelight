/* ============================================================
   profiles.js — the base look a photo starts from
   ------------------------------------------------------------
   A profile is a 3D colour table applied in display space, right
   after the developed frame is turned into display values and
   before the tone curve, HSL and colour grading. Amount runs
   0-200: 100 is the profile as made, 0 is no profile, above 100
   pushes further in the same direction.

   Three kinds:
     built in        made here from small colour functions
     imported .cube  any 3D LUT from the web or another app
     camera matching fitted from a raw's own embedded JPEG, so a
                     raw can start from the look the camera gave it

   Imported and camera-matching profiles live as .cube files in
   the app's data folder (main.js: profiles:*), so they are shared
   by every photo and survive reinstalling.

   The pure parts (colour functions, .cube reading/writing, the
   camera-matching fit) run under Node too, for the tests.
   ============================================================ */
'use strict';

(function (root) {
  const N3 = 33;
  const clamp01 = x => x < 0 ? 0 : x > 1 ? 1 : x;
  const lumaD = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

  /* contrast around 0.5 that stays monotonic for |k| <= 0.45 */
  const con = (x, k) => clamp01(x + k * (x - 0.5) * x * (1 - x) * 4);
  function sat(r, g, b, k) {
    const y = lumaD(r, g, b);
    return [y + (r - y) * k, y + (g - y) * k, y + (b - y) * k];
  }
  function rgb2hsv(r, g, b) {
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
    let h = 0;
    if (d > 1e-9) {
      if (mx === r) h = ((g - b) / d) % 6; else if (mx === g) h = (b - r) / d + 2; else h = (r - g) / d + 4;
      h *= 60; if (h < 0) h += 360;
    }
    return [h, mx > 1e-9 ? d / mx : 0, mx];
  }
  function hsv2rgb(h, s, v) {
    const c = v * s, x = c * (1 - Math.abs((h / 60) % 2 - 1)), m = v - c;
    const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
    return [r + m, g + m, b + m];
  }
  const hueW = (h, ctr, width) => { let d = Math.abs(h - ctr); d = Math.min(d, 360 - d); return Math.max(0, 1 - d / width); };

  /* each look maps display rgb in 0..1 to display rgb */
  const BUILTIN = [
    { id: 'sl-standard', name: 'Standard', fn: null,
      about: 'Safelight\'s own rendering, unchanged.' },
    { id: 'sl-neutral', name: 'Neutral', about: 'Flatter and quieter: a starting point for heavy grading.',
      fn: (r, g, b) => { const k = -0.22; let c = [con(r, k), con(g, k), con(b, k)]; c = sat(...c, 0.88); return c.map(x => clamp01(0.012 + x * 0.988)); } },
    { id: 'sl-vivid', name: 'Vivid', about: 'More contrast and colour.',
      fn: (r, g, b) => { const k = 0.2; let c = [con(r, k), con(g, k), con(b, k)]; return sat(...c, 1.22); } },
    { id: 'sl-portrait', name: 'Portrait', about: 'Gentle contrast, soft skin: orange hues calmed, a touch warmer.',
      fn: (r, g, b) => {
        let c = [con(r, 0.08), con(g, 0.08), con(b, 0.08)];
        let [h, s, v] = rgb2hsv(...c);
        const skin = hueW(h, 25, 30) * Math.min(1, s * 3);
        s *= 1 - 0.12 * skin; h += 3 * skin;
        c = hsv2rgb((h + 360) % 360, s, v);
        // a softer shoulder so bright skin doesn't go flat
        return c.map(x => x > 0.8 ? 0.8 + (x - 0.8) * 0.9 : x).map((x, i) => i === 0 ? x * 1.012 : i === 2 ? x * 0.99 : x);
      } },
    { id: 'sl-landscape', name: 'Landscape', about: 'Richer greens and blues, more depth.',
      fn: (r, g, b) => {
        let c = [con(r, 0.14), con(g, 0.14), con(b, 0.14)];
        let [h, s, v] = rgb2hsv(...c);
        const boost = 1 + 0.28 * Math.max(hueW(h, 110, 60), hueW(h, 215, 55)) + 0.08 * hueW(h, 50, 30);
        return hsv2rgb(h, Math.min(1, s * boost), v);
      } },
    { id: 'sl-matte', name: 'Matte', about: 'Lifted blacks, softened whites, slightly faded colour.',
      fn: (r, g, b) => { let c = sat(r, g, b, 0.9); return c.map(x => clamp01(0.06 + con(x, 0.06) * 0.9)); } },
    { id: 'sl-mono', name: 'Monochrome', about: 'Black and white with a little extra contrast.',
      fn: (r, g, b) => { const y = clamp01(0.3 * r + 0.59 * g + 0.11 * b); const z = con(y, 0.12); return [z, z, z]; } }
  ];

  /* sample a look into an N³ table, r fastest (the .cube order) */
  function tableFromFn(fn, N) {
    N = N || N3;
    const out = new Float32Array(N * N * N * 3);
    let i = 0;
    for (let bz = 0; bz < N; bz++) for (let gy = 0; gy < N; gy++) for (let rx = 0; rx < N; rx++) {
      const c = fn ? fn(rx / (N - 1), gy / (N - 1), bz / (N - 1)) : [rx / (N - 1), gy / (N - 1), bz / (N - 1)];
      out[i++] = clamp01(c[0]); out[i++] = clamp01(c[1]); out[i++] = clamp01(c[2]);
    }
    return { size: N, data: out };
  }

  /* ---------- .cube ---------- */
  function parseCube(text) {
    let size = 0, title = '', min = [0, 0, 0], max = [1, 1, 1];
    const vals = [];
    for (const raw of String(text).split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line[0] === '#') {
        const m = /^#\s*safelight-camera:\s*(.+)$/i.exec(line);
        if (m) title = title || m[1].trim();
        continue;
      }
      const parts = line.split(/\s+/);
      const key = parts[0].toUpperCase();
      if (key === 'TITLE') { title = line.replace(/^TITLE\s+/i, '').replace(/^"|"$/g, ''); continue; }
      if (key === 'LUT_3D_SIZE') { size = parseInt(parts[1], 10); continue; }
      if (key === 'LUT_1D_SIZE') throw new Error('this is a 1D LUT (a curve); profiles need a 3D LUT');
      if (key === 'DOMAIN_MIN') { min = parts.slice(1, 4).map(Number); continue; }
      if (key === 'DOMAIN_MAX') { max = parts.slice(1, 4).map(Number); continue; }
      if (/^[A-Z_]+$/.test(key)) continue;                 // other keywords (LUT_IN_VIDEO_RANGE…)
      if (parts.length >= 3) for (let k = 0; k < 3; k++) vals.push(parseFloat(parts[k]));
    }
    if (!size || size < 2 || size > 128) throw new Error('no LUT_3D_SIZE in this .cube file');
    if (vals.length !== size * size * size * 3) throw new Error(`expected ${size ** 3} colours, found ${vals.length / 3}`);
    const data = new Float32Array(vals.length);
    for (let i = 0; i < vals.length; i += 3) for (let k = 0; k < 3; k++) {
      const v = vals[i + k];
      data[i + k] = clamp01(isFinite(v) ? (v - min[k]) / ((max[k] - min[k]) || 1) : 0);
    }
    return { size, data, title };
  }

  function writeCube(t, title, comments) {
    const lines = [];
    for (const c of comments || []) lines.push('# ' + c);
    lines.push(`TITLE "${String(title || 'Safelight profile').replace(/"/g, "'")}"`);
    lines.push('LUT_3D_SIZE ' + t.size);
    lines.push('DOMAIN_MIN 0.0 0.0 0.0', 'DOMAIN_MAX 1.0 1.0 1.0');
    for (let i = 0; i < t.data.length; i += 3) lines.push(`${t.data[i].toFixed(6)} ${t.data[i + 1].toFixed(6)} ${t.data[i + 2].toFixed(6)}`);
    return lines.join('\n') + '\n';
  }

  /* trilinear lookup, for the tests and for fitting */
  function lookup(t, r, g, b) {
    const N = t.size, s = N - 1;
    const x = clamp01(r) * s, y = clamp01(g) * s, z = clamp01(b) * s;
    const x0 = Math.min(s - 1, Math.floor(x)), y0 = Math.min(s - 1, Math.floor(y)), z0 = Math.min(s - 1, Math.floor(z));
    const fx = x - x0, fy = y - y0, fz = z - z0;
    const out = [0, 0, 0];
    for (let dz = 0; dz < 2; dz++) for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
      const w = (dx ? fx : 1 - fx) * (dy ? fy : 1 - fy) * (dz ? fz : 1 - fz);
      const i = (((z0 + dz) * N + (y0 + dy)) * N + (x0 + dx)) * 3;
      out[0] += w * t.data[i]; out[1] += w * t.data[i + 1]; out[2] += w * t.data[i + 2];
    }
    return out;
  }

  /* ---------- camera matching ----------
     src, tgt: Uint8 RGBA of the same size: Safelight's neutral rendering of the
     raw, and the camera's own JPEG of it. The fit is an offset field on a
     17³ grid (target minus source), filled where pixels fall and smoothed
     into the empty cells, so colours the photo never showed stay close to
     unchanged instead of guessing. Edges are skipped: the two pictures never
     line up to the pixel (lens corrections, crop margins). */
  function fitCameraMatch(src, tgt, W, H, opts) {
    opts = opts || {};
    const G = 17, s = G - 1, cells = G * G * G;
    const acc = new Float64Array(cells * 3), wsum = new Float64Array(cells);
    const lumAt = (a, i) => (0.2126 * a[i] + 0.7152 * a[i + 1] + 0.0722 * a[i + 2]) / 255;
    let used = 0;
    for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
      const i = (y * W + x) * 4;
      // flat areas only: a steep neighbourhood in either picture means misalignment hurts
      const gs = Math.abs(lumAt(src, i + 4) - lumAt(src, i - 4)) + Math.abs(lumAt(src, i + W * 4) - lumAt(src, i - W * 4));
      const gt = Math.abs(lumAt(tgt, i + 4) - lumAt(tgt, i - 4)) + Math.abs(lumAt(tgt, i + W * 4) - lumAt(tgt, i - W * 4));
      if (gs > 0.08 || gt > 0.08) continue;
      const r = src[i] / 255, g = src[i + 1] / 255, b = src[i + 2] / 255;
      const off = [tgt[i] / 255 - r, tgt[i + 1] / 255 - g, tgt[i + 2] / 255 - b];
      // clipped pixels say nothing about the mapping
      if (Math.max(src[i], src[i + 1], src[i + 2]) >= 254 || Math.max(tgt[i], tgt[i + 1], tgt[i + 2]) >= 254) continue;
      const fx = r * s, fy = g * s, fz = b * s;
      const x0 = Math.min(s - 1, Math.floor(fx)), y0 = Math.min(s - 1, Math.floor(fy)), z0 = Math.min(s - 1, Math.floor(fz));
      const ax = fx - x0, ay = fy - y0, az = fz - z0;
      for (let dz = 0; dz < 2; dz++) for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
        const w = (dx ? ax : 1 - ax) * (dy ? ay : 1 - ay) * (dz ? az : 1 - az);
        if (w < 1e-4) continue;
        const c = ((z0 + dz) * G + (y0 + dy)) * G + (x0 + dx);
        acc[c * 3] += w * off[0]; acc[c * 3 + 1] += w * off[1]; acc[c * 3 + 2] += w * off[2];
        wsum[c] += w;
      }
      used++;
    }
    if (used < (opts.minPixels || 400)) throw new Error('not enough clean area in this photo to learn the camera\'s look');
    // smooth fill: each cell pulls toward its data (if any) and its neighbours
    let off = new Float64Array(cells * 3), next = new Float64Array(cells * 3);
    for (let c = 0; c < cells; c++) if (wsum[c] > 0) for (let k = 0; k < 3; k++) off[c * 3 + k] = acc[c * 3 + k] / wsum[c];
    const lam = opts.smooth || 0.6;
    for (let it = 0; it < 220; it++) {
      for (let z = 0; z < G; z++) for (let y = 0; y < G; y++) for (let x = 0; x < G; x++) {
        const c = (z * G + y) * G + x;
        let n = 0; const sum = [0, 0, 0];
        const nb = (xx, yy, zz) => { if (xx < 0 || yy < 0 || zz < 0 || xx >= G || yy >= G || zz >= G) return; const q = ((zz * G + yy) * G + xx) * 3; sum[0] += off[q]; sum[1] += off[q + 1]; sum[2] += off[q + 2]; n++; };
        nb(x - 1, y, z); nb(x + 1, y, z); nb(x, y - 1, z); nb(x, y + 1, z); nb(x, y, z - 1); nb(x, y, z + 1);
        const wd = Math.min(wsum[c], 50);
        for (let k = 0; k < 3; k++) {
          const data = wsum[c] > 0 ? acc[c * 3 + k] / wsum[c] : 0;
          next[c * 3 + k] = (wd * data + lam * sum[k]) / (wd + lam * n || 1);
        }
      }
      [off, next] = [next, off];
    }
    // far from any data, fade the offset out: an unseen colour should stay itself
    const near = new Float64Array(cells);
    for (let c = 0; c < cells; c++) near[c] = wsum[c] > 0 ? 1 : 0;
    for (let it = 0; it < 4; it++) {
      const nx = near.slice();
      for (let z = 0; z < G; z++) for (let y = 0; y < G; y++) for (let x = 0; x < G; x++) {
        const c = (z * G + y) * G + x; let m = near[c];
        for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
          const xx = x + dx, yy = y + dy, zz = z + dz;
          if (xx < 0 || yy < 0 || zz < 0 || xx >= G || yy >= G || zz >= G) continue;
          m = Math.max(m, near[(zz * G + yy) * G + xx] * 0.7);
        }
        nx[c] = m;
      }
      near.set(nx);
    }
    const field = { size: G, data: new Float32Array(cells * 3) };
    for (let c = 0; c < cells; c++) for (let k = 0; k < 3; k++) field.data[c * 3 + k] = off[c * 3 + k] * near[c];
    // the profile: identity plus the (interpolated) offset
    const N = opts.size || N3;
    const t = { size: N, data: new Float32Array(N * N * N * 3) };
    let i = 0;
    for (let bz = 0; bz < N; bz++) for (let gy = 0; gy < N; gy++) for (let rx = 0; rx < N; rx++) {
      const r = rx / (N - 1), g = gy / (N - 1), b = bz / (N - 1);
      const o = lookup(field, r, g, b);
      t.data[i++] = clamp01(r + o[0]); t.data[i++] = clamp01(g + o[1]); t.data[i++] = clamp01(b + o[2]);
    }
    // keep each channel's response monotonic along its own axis, so no tone inverts
    for (let bz = 0; bz < N; bz++) for (let gy = 0; gy < N; gy++) for (let rx = 1; rx < N; rx++) {
      const a = ((bz * N + gy) * N + rx) * 3, p = a - 3; if (t.data[a] < t.data[p]) t.data[a] = t.data[p];
    }
    for (let bz = 0; bz < N; bz++) for (let rx = 0; rx < N; rx++) for (let gy = 1; gy < N; gy++) {
      const a = ((bz * N + gy) * N + rx) * 3 + 1, p = a - N * 3; if (t.data[a] < t.data[p]) t.data[a] = t.data[p];
    }
    for (let gy = 0; gy < N; gy++) for (let rx = 0; rx < N; rx++) for (let bz = 1; bz < N; bz++) {
      const a = ((bz * N + gy) * N + rx) * 3 + 2, p = a - N * N * 3; if (t.data[a] < t.data[p]) t.data[a] = t.data[p];
    }
    return { table: t, used };
  }

  /* average colour error (0-255 units) between two RGBA images, flat areas only */
  function meanError(a, b, W, H, through) {
    let e = 0, n = 0;
    for (let i = 0; i < W * H * 4; i += 4) {
      if (Math.max(a[i], a[i + 1], a[i + 2]) >= 254) continue;
      let c = [a[i] / 255, a[i + 1] / 255, a[i + 2] / 255];
      if (through) c = lookup(through, ...c);
      e += Math.abs(c[0] * 255 - b[i]) + Math.abs(c[1] * 255 - b[i + 1]) + Math.abs(c[2] * 255 - b[i + 2]); n += 3;
    }
    return n ? e / n : 0;
  }

  const api = { N3, BUILTIN, tableFromFn, parseCube, writeCube, lookup, fitCameraMatch, meanError };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.PROFILES = api;
})(typeof window !== 'undefined' ? window : globalThis);
