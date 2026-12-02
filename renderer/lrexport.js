/* ============================================================
   lrexport.js — Safelight edits as Lightroom / Camera Raw settings
   ------------------------------------------------------------
   The other direction to presetimport.js: a photo's settings become
   the crs: (Camera Raw settings) properties Lightroom keeps in an
   .xmp sidecar, inside a DNG, or in a preset file, so someone in
   Lightroom opens the photo with every edit as a live slider.

   What carries over
     global sliders, white balance, tone curve, colour mixer, colour
     grading, detail, vignette, grain, crop, rotation, monochrome
     masks: linear and radial gradients, brush strokes, luminance
     ranges, Subject / Background / Sky (Lightroom recomputes those
     with its own AI when the photo opens), with each mask's
     Temperature, Tint, Exposure, Contrast, Highlights, Shadows,
     Whites, Blacks, Texture, Clarity, Dehaze, Hue, Saturation,
     Sharpness, Noise, Moiré, Defringe and Color
   What doesn't (listed in .skipped so the export can say so)
     People parts, Objects, Landscape classes, colour and depth
     ranges, painted bitmaps, a mask's colour grading, red eye

   The slider maths differ between the two apps, so the look is close,
   not pixel-identical. Nothing here touches the page: it runs (and is
   tested) under Node as well.
   ============================================================ */
'use strict';

(function (root) {
  const BANDS = ['Red', 'Orange', 'Yellow', 'Green', 'Aqua', 'Blue', 'Purple', 'Magenta'];
  const clampN = (v, a, b) => v < a ? a : v > b ? b : v;
  const num = (v, d) => {
    const x = Math.round((+v || 0) * Math.pow(10, d === undefined ? 6 : d)) / Math.pow(10, d === undefined ? 6 : d);
    return (Object.is(x, -0) ? 0 : x).toString();
  };
  const signed = v => { const s = num(v, 0); return +s > 0 ? '+' + s : s; };   // Lightroom writes +25 / -25
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const uuid = () => 'xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'.replace(/x/g, () => '0123456789ABCDEF'[Math.floor(Math.random() * 16)]);

  /* ---------- colour: white balance as Kelvin and Tint ----------
     Safelight keeps Temperature/Tint relative to the camera's white
     balance. Lightroom wants the light's colour temperature and tint.
     The as-shot white is known as XYZ (from the raw's camera matrix
     and multipliers, or D65 for a linear DNG in sRGB primaries); the
     sliders move it by the inverse of the gains the shader applies. */
  const SRGB_XYZ = [0.4124564, 0.3575761, 0.1804375, 0.2126729, 0.7151522, 0.0721750, 0.0193339, 0.1191920, 0.9503041];
  const XYZ_SRGB = [3.2404542, -1.5371385, -0.4985314, -0.9692660, 1.8760108, 0.0415560, 0.0556434, -0.2040259, 1.0572252];
  const D65 = [0.95047, 1, 1.08883];
  const mul3 = (M, v) => [M[0] * v[0] + M[1] * v[1] + M[2] * v[2], M[3] * v[0] + M[4] * v[1] + M[5] * v[2], M[6] * v[0] + M[7] * v[1] + M[8] * v[2]];
  function inv3(m) {
    const [a, b, c, d, e, f, g, h, i] = m;
    const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
    const det = a * A + b * B + c * C;
    if (!det) return null;
    return [A / det, -(b * i - c * h) / det, (b * f - c * e) / det, B / det, (a * i - c * g) / det, -(a * f - c * d) / det, C / det, -(a * h - b * g) / det, (a * e - b * d) / det];
  }
  function gains(tp, tn) {                    // the same gains as wb.js / the shaders
    tp /= 100; tn /= 100;
    return [1 + tp * 0.42 + tn * 0.06, 1 - tn * 0.34 - Math.abs(tp) * 0.015, 1 - tp * 0.42 + tn * 0.06];
  }
  // Planckian locus in CIE 1960 uv (Krystek)
  function planckUV(T) {
    const u = (0.860117757 + 1.54118254e-4 * T + 1.28641212e-7 * T * T) / (1 + 8.42420235e-4 * T + 7.08145163e-7 * T * T);
    const v = (0.317398726 + 4.22806245e-5 * T + 4.20481691e-8 * T * T) / (1 - 2.89741816e-5 * T + 1.61456053e-7 * T * T);
    return [u, v];
  }
  /* XYZ of a white -> { temp (K), tint } on Lightroom's scales: the nearest
     point of the Planckian locus, and the signed distance from it (above the
     locus is green, negative tint; DNG SDK's scale is 3000 per unit of uv) */
  function tempTint(xyz) {
    const s = xyz[0] + 15 * xyz[1] + 3 * xyz[2];
    if (!(s > 0)) return { temp: 5500, tint: 0 };
    const u = 4 * xyz[0] / s, v = 6 * xyz[1] / s;
    let lo = Math.log(1667), hi = Math.log(50000);
    const d2 = lt => { const [pu, pv] = planckUV(Math.exp(lt)); return (u - pu) ** 2 + (v - pv) ** 2; };
    for (let k = 0; k < 80; k++) {                 // golden-section search along the locus
      const a = lo + (hi - lo) * 0.382, b = lo + (hi - lo) * 0.618;
      if (d2(a) < d2(b)) hi = b; else lo = a;
    }
    const T = Math.exp((lo + hi) / 2);
    const [pu, pv] = planckUV(T), [qu, qv] = planckUV(T * 1.01);
    // the side of the locus: positive cross product = above (green)
    const side = Math.sign((qu - pu) * (v - pv) - (qv - pv) * (u - pu)) || 1;
    const duv = Math.sqrt((u - pu) ** 2 + (v - pv) ** 2) * side;
    return { temp: Math.round(clampN(T, 2000, 50000)), tint: Math.round(clampN(-duv * 3000, -150, 150)) };
  }
  /* the as-shot white of a raw, from LibRaw's camera multipliers and its
     XYZ -> camera matrix; null when the file doesn't give them */
  function rawWhiteXYZ(camMul, camXyz) {
    if (!camMul || !camXyz || camXyz.length < 3) return null;
    const m = [].concat(camXyz[0].slice(0, 3), camXyz[1].slice(0, 3), camXyz[2].slice(0, 3)).map(Number);
    if (m.some(x => !isFinite(x)) || m.every(x => x === 0)) return null;
    const inv = inv3(m);
    if (!inv || !(camMul[0] > 0 && camMul[1] > 0 && camMul[2] > 0)) return null;
    const n = [1 / camMul[0], 1 / camMul[1], 1 / camMul[2]];
    const g = n[1]; for (let i = 0; i < 3; i++) n[i] /= g;
    const xyz = mul3(inv, n);
    return xyz.every(x => x > 0) ? xyz : null;
  }
  /* Safelight's relative sliders on top of an as-shot white (XYZ, default D65) */
  function whiteBalance(temp, tint, whiteXYZ) {
    const w0 = whiteXYZ || D65;
    const g = gains(temp || 0, tint || 0);
    // what the sliders render grey, in linear sRGB relative to as-shot white
    const nw = mul3(SRGB_XYZ, [1 / g[0], 1 / g[1], 1 / g[2]]);
    // carried onto the as-shot white channel by channel (von Kries in XYZ, close enough here)
    const xyz = [nw[0] / D65[0] * w0[0], nw[1] / D65[1] * w0[1], nw[2] / D65[2] * w0[2]];
    return tempTint(xyz);
  }

  /* ---------- geometry ----------
     An orientation is { m, r }: mirror left-right (m), then turn r quarter turns
     clockwise. Safelight's own turns and mirrors sit on top of the file's EXIF
     orientation; Lightroom keeps one orientation for both, and measures crops and
     mask shapes on the photo as stored, before that orientation turns it. */
  const EXIF_OF = [[1, 6, 3, 8], [2, 7, 4, 5]];
  const exifOf = o => EXIF_OF[o.m ? 1 : 0][((o.r % 4) + 4) % 4];
  function fromExif(code) {
    for (let m = 0; m < 2; m++) { const r = EXIF_OF[m].indexOf(+code); if (r >= 0) return { m, r }; }
    return { m: 0, r: 0 };
  }
  // a after b: R(ra) F^ma R(rb) F^mb = R(ra ± rb) F^(ma xor mb), since F R(k) = R(-k) F
  const compose = (a, b) => ({ m: (a.m ^ b.m), r: ((a.r + (a.m ? -b.r : b.r)) % 4 + 4) % 4 });
  // Safelight: mirror(s) first, then rot90 quarter turns clockwise (geom() in app.js)
  function userOrient(s) {
    const mirror = !!s.flipH !== !!s.flipV;
    return { m: mirror ? 1 : 0, r: (((s.rot90 | 0) + (s.flipV ? 2 : 0)) % 4 + 4) % 4 };
  }
  function orientation(s, fileExif) { return exifOf(compose(userOrient(s), fromExif(fileExif || 1))); }
  /* upright (as Safelight shows the file) normalized point -> the stored frame */
  function storedMap(fileExif) {
    const o = fromExif(fileExif || 1);
    // stored = F^m R(-r) upright
    return (x, y) => {
      for (let k = 0; k < o.r; k++) { const t = x; x = y; y = 1 - t; }   // a quarter turn back (counter-clockwise)
      if (o.m) x = 1 - x;
      return [x, y];
    };
  }

  /* ---------- curves ---------- */
  function curveSeq(pts) {
    if (!Array.isArray(pts) || pts.length < 2) return null;
    const out = pts.map(([x, y]) => [Math.round(clampN(x, 0, 1) * 255), Math.round(clampN(y, 0, 1) * 255)]);
    if (out.every(([x, y]) => x === y) && out.length === 2) return null;
    // Lightroom wants strictly increasing x
    const seen = new Set(), clean = [];
    for (const p of out.sort((a, b) => a[0] - b[0])) if (!seen.has(p[0])) { seen.add(p[0]); clean.push(p[0] + ', ' + p[1]); }
    return clean.length >= 2 ? clean : null;
  }

  /* ---------- global settings ---------- */
  function globalCrs(s, ctx) {
    const a = {}, seqs = {}, skipped = [];
    a.ProcessVersion = '15.4';
    a.Version = '16.0';
    // white balance
    if (Math.abs(s.temp || 0) < 0.5 && Math.abs(s.tint || 0) < 0.5 && s.wbMode !== 'auto') a.WhiteBalance = 'As Shot';
    else if (ctx.rendered) {
      // a JPEG has no camera white balance to start from: Lightroom shifts it relatively, like Safelight
      a.WhiteBalance = 'Custom';
      a.IncrementalTemperature = signed(clampN(s.temp || 0, -100, 100));
      a.IncrementalTint = signed(clampN(s.tint || 0, -100, 100));
    } else {
      const wb = whiteBalance(s.temp, s.tint, ctx.whiteXYZ);
      a.WhiteBalance = 'Custom';
      a.Temperature = String(wb.temp);
      a.Tint = signed(wb.tint);
    }
    // tone
    a.Exposure2012 = (s.exposure >= 0 ? '+' : '') + num(clampN(s.exposure || 0, -5, 5), 2);
    for (const [k, to] of [['contrast', 'Contrast2012'], ['highlights', 'Highlights2012'], ['shadows', 'Shadows2012'],
      ['whites', 'Whites2012'], ['blacks', 'Blacks2012'], ['texture', 'Texture'], ['clarity', 'Clarity2012'],
      ['dehaze', 'Dehaze'], ['vibrance', 'Vibrance'], ['saturation', 'Saturation']]) a[to] = signed(clampN((s[k] || 0) * 100, -100, 100));
    // profile: monochrome looks become Lightroom's black & white; the others keep Lightroom's default profile
    const prof = s.profile && s.profile.id;
    if (prof === 'sl-mono' || (s.saturation || 0) <= -0.999) a.ConvertToGrayscale = 'True';
    else a.ConvertToGrayscale = 'False';
    if (prof && prof !== 'sl-standard' && prof !== 'sl-mono') skipped.push('Profile "' + prof.replace(/^sl-/, '') + '" (Lightroom uses its own)');
    // curves
    const c = s.curve || {};
    for (const [k, to] of [['rgb', 'ToneCurvePV2012'], ['r', 'ToneCurvePV2012Red'], ['g', 'ToneCurvePV2012Green'], ['b', 'ToneCurvePV2012Blue']]) {
      const sq = curveSeq(c[k]);
      seqs[to] = sq || ['0, 0', '255, 255'];
    }
    a.ToneCurveName2012 = (seqs.ToneCurvePV2012.length === 2 && seqs.ToneCurvePV2012[0] === '0, 0' && seqs.ToneCurvePV2012[1] === '255, 255') ? 'Linear' : 'Custom';
    // colour mixer
    for (const [k, pre] of [['hslH', 'HueAdjustment'], ['hslS', 'SaturationAdjustment'], ['hslL', 'LuminanceAdjustment']]) {
      const arr = s[k] || [];
      BANDS.forEach((b, i) => { a[pre + b] = signed(clampN(arr[i] || 0, -100, 100)); });
    }
    // colour grading (Lightroom keeps the shadow/highlight wheels under their split-toning names)
    a.SplitToningShadowHue = num(clampN(s.shHue || 0, 0, 360), 0);
    a.SplitToningShadowSaturation = num(clampN(s.shSat || 0, 0, 100), 0);
    a.SplitToningHighlightHue = num(clampN(s.hiHue || 0, 0, 360), 0);
    a.SplitToningHighlightSaturation = num(clampN(s.hiSat || 0, 0, 100), 0);
    a.SplitToningBalance = signed(clampN(s.cgBal || 0, -100, 100));
    a.ColorGradeMidtoneHue = num(clampN(s.miHue || 0, 0, 360), 0);
    a.ColorGradeMidtoneSat = num(clampN(s.miSat || 0, 0, 100), 0);
    a.ColorGradeShadowLum = signed(clampN(s.shLum || 0, -100, 100));
    a.ColorGradeMidtoneLum = signed(clampN(s.miLum || 0, -100, 100));
    a.ColorGradeHighlightLum = signed(clampN(s.hiLum || 0, -100, 100));
    a.ColorGradeBlending = num(clampN(s.cgBlend === undefined ? 50 : s.cgBlend, 0, 100), 0);
    a.ColorGradeGlobalHue = '0'; a.ColorGradeGlobalSat = '0'; a.ColorGradeGlobalLum = '0';
    // detail
    a.Sharpness = num(clampN((s.sharpen || 0) * 100, 0, 150), 0);
    a.SharpenRadius = '+' + num(clampN(s.sharpRadius || 1, 0.5, 3), 1);
    a.SharpenDetail = num(clampN(s.sharpDetail === undefined ? 25 : s.sharpDetail, 0, 100), 0);
    a.SharpenEdgeMasking = '0';
    a.LuminanceSmoothing = num(clampN((s.nrLum || 0) * 100, 0, 100), 0);
    a.LuminanceNoiseReductionDetail = num(clampN(s.nrDetail === undefined ? 50 : s.nrDetail, 0, 100), 0);
    a.LuminanceNoiseReductionContrast = '0';
    a.ColorNoiseReduction = num(clampN((s.nrColor || 0) * 100, 0, 100), 0);
    a.ColorNoiseReductionDetail = '50';
    a.ColorNoiseReductionSmoothness = '50';
    // effects
    a.PostCropVignetteAmount = signed(clampN((s.vignette || 0) * 100, -100, 100));
    a.PostCropVignetteMidpoint = '50';
    a.PostCropVignetteFeather = num(clampN(s.vigFeather === undefined ? 50 : s.vigFeather, 0, 100), 0);
    a.PostCropVignetteRoundness = signed(clampN((s.vigRound || 0) * 100, -100, 100));
    a.PostCropVignetteStyle = '1';
    a.PostCropVignetteHighlightContrast = '0';
    a.GrainAmount = num(clampN((s.grain || 0) * 100, 0, 100), 0);
    if (s.grain) { a.GrainSize = num(clampN(s.grainSize === undefined ? 25 : s.grainSize, 0, 100), 0); a.GrainFrequency = '50'; }
    if (Array.isArray(s.redeye) && s.redeye.length) skipped.push('Red eye');
    return { a, seqs, skipped };
  }

  /* crop and straighten, in the photo's own (unrotated) frame */
  function cropCrs(s, ctx) {
    const cr = s.crop || { x: 0, y: 0, w: 1, h: 1 };
    const full = cr.x <= 1e-4 && cr.y <= 1e-4 && cr.w >= 0.9999 && cr.h >= 0.9999 && !s.straighten;
    if (full) return { HasCrop: 'False', CropTop: '0', CropLeft: '0', CropBottom: '1', CropRight: '1', CropAngle: '0' };
    const st = ctx.toStored;
    const a = st(cr.x, cr.y), b = st(cr.x + cr.w, cr.y + cr.h);
    const mirrored = fromExif(ctx.fileOrient || 1).m;
    return {
      HasCrop: 'True',
      CropTop: num(clampN(Math.min(a[1], b[1]), 0, 1)), CropLeft: num(clampN(Math.min(a[0], b[0]), 0, 1)),
      CropBottom: num(clampN(Math.max(a[1], b[1]), 0, 1)), CropRight: num(clampN(Math.max(a[0], b[0]), 0, 1)),
      CropAngle: num((mirrored ? -1 : 1) * (s.straighten || 0), 3),
      CropConstrainToWarp: '0'
    };
  }

  /* ---------- masks ---------- */
  // Safelight mask sliders -> Lightroom's Local* (exposure in quarters of 4 EV, the rest -1..1)
  function localAdj(adj) {
    const a = adj || {}, o = {}, skipped = [];
    const v = k => +a[k] || 0;
    o.LocalExposure2012 = num(clampN(v('exposure') / 4, -1, 1));
    o.LocalContrast2012 = num(clampN(v('contrast'), -1, 1));
    o.LocalHighlights2012 = num(clampN(v('highlights'), -1, 1));
    o.LocalShadows2012 = num(clampN(v('shadows'), -1, 1));
    o.LocalWhites2012 = num(clampN(v('whites'), -1, 1));
    o.LocalBlacks2012 = num(clampN(v('blacks'), -1, 1));
    o.LocalTexture = num(clampN(v('texture'), -1, 1));
    o.LocalClarity2012 = num(clampN(v('clarity'), -1, 1));
    o.LocalDehaze = num(clampN(v('dehaze'), -1, 1));
    o.LocalTemperature = num(clampN(v('temp') / 100, -1, 1));
    o.LocalTint = num(clampN(v('tint') / 100, -1, 1));
    o.LocalHue = num(clampN(v('hue') / 180, -1, 1));
    o.LocalSaturation = num(clampN(v('saturation'), -1, 1));
    o.LocalSharpness = num(clampN(v('sharpness'), -1, 1));
    o.LocalLuminanceNoise = num(clampN(v('noise'), -1, 1));
    o.LocalMoire = num(clampN(v('moire'), -1, 1));
    o.LocalDefringe = num(clampN(v('defringe'), -1, 1));
    o.LocalToningHue = num(clampN(v('colorH'), 0, 360), 0);
    o.LocalToningSaturation = num(clampN(v('colorS') / 100, 0, 1));
    o.LocalCurveRefineSaturation = '100';
    // what a Lightroom mask has no slider for
    if (['shSat', 'miSat', 'hiSat', 'shLum', 'miLum', 'hiLum'].some(k => Math.abs(v(k)) > 1e-6)) skipped.push('colour grading');
    if (['mixH', 'mixS', 'mixL'].some(k => Array.isArray(a[k]) && a[k].some(x => Math.abs(+x || 0) > 1e-6))) skipped.push('color mixer (Lightroom masks have none)');
    if (Math.abs(v('nr') - 1) > 1e-6 && a.nr !== undefined) skipped.push('noise (1.11 multiplier)');
    return { o, skipped };
  }

  /* one Safelight mask component -> a Lightroom correction mask, or { skip } */
  function compToMask(c, m, ctx) {
    const op = c.op === 'sub' || c.op === 'subtract' ? 1 : c.op === 'int' || c.op === 'intersect' ? 2 : 0;
    const base = { MaskActive: 'true', MaskBlendMode: String(op), MaskInverted: c.invert ? 'true' : 'false', MaskValue: '1' };
    const p = c.p || {};
    const toSrc = (x, y) => { const q = c.space === 'frame' && ctx.frameToSrc ? ctx.frameToSrc(x, y) : [x, y]; return ctx.toStored(q[0], q[1]); };
    const turned = fromExif(ctx.fileOrient || 1).r % 2 === 1, mirrored = fromExif(ctx.fileOrient || 1).m;
    const name = { linear: 'Linear Gradient', radial: 'Radial Gradient', brush: 'Brush', lum: 'Luminance Range' }[c.tool];
    if (c.tool === 'linear') {
      const [zx, zy] = toSrc(p.x0, p.y0), [fx, fy] = toSrc(p.x1, p.y1);
      return Object.assign({ What: 'Mask/Gradient', MaskName: name }, base, { ZeroX: num(zx), ZeroY: num(zy), FullX: num(fx), FullY: num(fy) });
    }
    if (c.tool === 'radial') {
      const [cx, cy] = toSrc(p.cx, p.cy);
      let rx = p.rx, ry = p.ry;
      if (c.space === 'frame' && ctx.frameScale) { rx *= ctx.frameScale[0]; ry *= ctx.frameScale[1]; }
      if (turned) { const t = rx; rx = ry; ry = t; }
      return Object.assign({ What: 'Mask/CircularGradient', MaskName: name }, base, {
        Top: num(cy - ry), Left: num(cx - rx), Bottom: num(cy + ry), Right: num(cx + rx),
        Angle: num((mirrored ? 1 : -1) * (p.ang || 0), 3), Midpoint: '50', Roundness: '0',
        Feather: num(clampN(p.feather === undefined ? 50 : p.feather, 0, 100), 0), Flipped: 'true', Version: '2'
      });
    }
    if (c.tool === 'brush') {
      const strokes = (p.strokes || []).filter(st => st && st.d);
      if (!strokes.length || !ctx.decodeDabs) return { skip: 'brush strokes' };
      // Lightroom keeps one paint entry per stroke: dab centres, a radius, flow and density
      return strokes.map((st, i) => {
        const f = ctx.decodeDabs(st.d), dabs = [];
        const step = Math.max(1, Math.floor(f.length / 2 / 2000));        // Lightroom chokes on very long strokes
        for (let k = 0; k + 1 < f.length; k += 2 * step) { const q = ctx.toStored(f[k], f[k + 1]); dabs.push('d ' + num(q[0]) + ' ' + num(q[1])); }
        return Object.assign({ What: 'Mask/Paint', MaskName: 'Brush ' + (i + 1) }, base, {
          MaskBlendMode: st.erase ? '1' : base.MaskBlendMode,
          MaskValue: num(clampN((st.density === undefined ? 100 : st.density) / 100, 0, 1)),
          Radius: num(clampN(st.r || 0.02, 0.001, 1)),
          Flow: num(clampN((st.flow === undefined ? 100 : st.flow) / 100, 0, 1)),
          CenterWeight: num(clampN(1 - (st.feather === undefined ? 50 : st.feather) / 100, 0, 1)),
          Dabs: dabs
        });
      });
    }
    if (c.tool === 'lum') {
      const f = Math.max(p.feather || 0, 0.004), lo = p.lo || 0, hi = p.hi === undefined ? 1 : p.hi;
      const r = [lo - f, lo + f, hi - f, hi + f].map(x => num(clampN(x, 0, 1)));
      return Object.assign({ What: 'Mask/RangeMask', MaskName: name }, base, {
        CorrectionRangeMask: { Version: '3', Type: '2', Invert: 'false', SampleType: '0', LumRange: r.join(' '), LuminanceDepthSampleInfo: '0 0 0 0' }
      });
    }
    if (c.tool === 'ai.subject' || c.tool === 'ai.background' || c.tool === 'ai.sky') {
      // no MaskDigest: Lightroom works the selection out again on its side, as it does for an adaptive preset
      const sky = c.tool === 'ai.sky', bg = c.tool === 'ai.background';
      return Object.assign({ What: 'Mask/Image', MaskName: sky ? 'Sky' : bg ? 'Background' : 'Subject' }, base, {
        MaskInverted: (bg !== !!c.invert) ? 'true' : 'false',
        MaskSyncID: uuid(), MaskVersion: '1', MaskSubType: sky ? '2' : '1'
      });
    }
    if (c.tool === 'ref') return { skip: 'another mask used inside a mask' };
    const what = { 'ai.person': 'People', 'ai.object': 'Object', 'ai.landscape': 'Landscape', color: 'Color range', depth: 'Depth range', bitmap: 'painted area' }[c.tool] || c.tool;
    return { skip: what };
  }

  /* a whole mask -> one Lightroom correction (or null when nothing in it carries over) */
  function maskToCorrection(m, ctx, all) {
    const masks = [], skipped = [];
    let comps = (m.comps || []).slice();
    // "another mask" components: when the other mask is a single shape, use that shape
    comps = comps.flatMap(c => {
      if (c.tool !== 'ref') return [c];
      const other = (all || []).find(x => x.id === (c.p && c.p.mask));
      if (other && (other.comps || []).length === 1 && other.comps[0].tool !== 'ref') {
        const o = other.comps[0];
        return [Object.assign({}, o, { op: c.op, invert: !!c.invert !== !!o.invert })];
      }
      return [c];
    });
    for (const c of comps) {
      const r = compToMask(c, m, ctx);
      if (!r) continue;
      if (r.skip) { skipped.push(r.skip); continue; }
      masks.push(...(Array.isArray(r) ? r : [r]));
    }
    // the first shape adds; a mask that starts by subtracting has nothing to subtract from in Lightroom
    if (masks.length && masks[0].MaskBlendMode !== '0') masks[0].MaskBlendMode = '0';
    if (!masks.length) return { correction: null, skipped };
    if (m.invert) {
      if (masks.length === 1) masks[0].MaskInverted = masks[0].MaskInverted === 'true' ? 'false' : 'true';
      else skipped.push('Invert on a mask of several parts');
    }
    const { o, skipped: s2 } = localAdj(m.adj);
    skipped.push(...s2);
    if (m.feather || m.edge) skipped.push('mask feather/edge');
    const correction = Object.assign({
      What: 'Correction', CorrectionAmount: num(clampN((m.amount === undefined ? 100 : m.amount) / 100, 0, 1)),
      CorrectionActive: m.visible === false ? 'false' : 'true', CorrectionName: m.name || 'Mask', CorrectionSyncID: uuid()
    }, o);
    correction._masks = masks;
    return { correction, skipped };
  }

  /* ---------- the whole thing ---------- */
  /* s: Safelight settings. ctx: { whiteXYZ, fileOrient (the file's EXIF orientation, 1-8),
     decodeDabs, frameToSrc, frameScale, forPreset }
     -> { attrs, seqs, corrections, orientation, skipped } */
  function toCrs(s, ctx) {
    ctx = Object.assign({}, ctx || {});
    ctx.toStored = storedMap(ctx.fileOrient || 1);
    const g = globalCrs(s, ctx);
    const attrs = Object.assign({}, g.a);
    if (!ctx.forPreset) Object.assign(attrs, cropCrs(s, ctx));
    const skipped = g.skipped.slice();
    const corrections = [];
    for (const m of (s.masks || [])) {
      if (m.helper) continue;
      const r = maskToCorrection(m, ctx, s.masks);
      if (r.correction) { corrections.push(r.correction); for (const k of r.skipped) skipped.push((m.name || 'Mask') + ': ' + k); }
      else if (r.skipped.length) skipped.push(`${m.name || 'Mask'}: left out (${[...new Set(r.skipped)].join(', ')})`);
    }
    return { attrs, seqs: g.seqs, corrections, orientation: ctx.forPreset ? null : orientation(s, ctx.fileOrient), skipped: [...new Set(skipped)] };
  }

  /* ---------- XMP text ---------- */
  function attrLines(obj, indent) {
    return Object.entries(obj).filter(([k, v]) => k[0] !== '_' && typeof v !== 'object' && v !== undefined && v !== null)
      .map(([k, v]) => `${indent}crs:${k}="${esc(v)}"`).join('\n');
  }
  function seqXml(name, list, indent) {
    return `${indent}<crs:${name}>\n${indent} <rdf:Seq>\n` + list.map(x => `${indent}  <rdf:li>${esc(x)}</rdf:li>`).join('\n') + `\n${indent} </rdf:Seq>\n${indent}</crs:${name}>`;
  }
  function maskXml(mk, indent) {
    const parts = [];
    const simple = {}, nested = [];
    for (const [k, v] of Object.entries(mk)) {
      if (k === 'Dabs') nested.push(seqXml('Dabs', v, indent + ' '));
      else if (k === 'CorrectionRangeMask') nested.push(`${indent} <crs:CorrectionRangeMask\n${attrLines(v, indent + '  ')}/>`);
      else simple[k] = v;
    }
    if (!nested.length) return `${indent}<rdf:li\n${attrLines(simple, indent + ' ')}/>`;
    parts.push(`${indent}<rdf:li>\n${indent} <rdf:Description\n${attrLines(simple, indent + '  ')}>`);
    parts.push(nested.map(n => n.replace(/^/gm, ' ')).join('\n'));
    parts.push(`${indent} </rdf:Description>\n${indent}</rdf:li>`);
    return parts.join('\n');
  }
  function correctionsXml(corrections, indent) {
    if (!corrections.length) return '';
    const items = corrections.map(c => {
      const masks = c._masks.map(mk => maskXml(mk, indent + '      ')).join('\n');
      return `${indent}  <rdf:li>\n${indent}   <rdf:Description\n${attrLines(c, indent + '    ')}>\n` +
        `${indent}    <crs:CorrectionMasks>\n${indent}     <rdf:Seq>\n${masks}\n${indent}     </rdf:Seq>\n${indent}    </crs:CorrectionMasks>\n` +
        `${indent}   </rdf:Description>\n${indent}  </rdf:li>`;
    }).join('\n');
    return `${indent}<crs:MaskGroupBasedCorrections>\n${indent} <rdf:Seq>\n${items}\n${indent} </rdf:Seq>\n${indent}</crs:MaskGroupBasedCorrections>`;
  }

  /* r: toCrs() result. extra: more crs attributes (preset name etc.) and other
     namespaces' attributes. -> a complete x:xmpmeta packet */
  function xmpPacket(r, extra) {
    extra = extra || {};
    const attrs = Object.assign({}, extra.crs || {}, r.attrs);
    const head = [
      '   xmlns:tiff="http://ns.adobe.com/tiff/1.0/"',
      '   xmlns:xmp="http://ns.adobe.com/xap/1.0/"',
      '   xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/"',
      extra.dc ? '   xmlns:dc="http://purl.org/dc/elements/1.1/"' : null
    ].filter(Boolean).join('\n');
    const other = [];
    if (r.orientation) other.push(`   tiff:Orientation="${r.orientation}"`);
    other.push(`   xmp:CreatorTool="Safelight"`);
    if (extra.modify) other.push(`   xmp:ModifyDate="${esc(extra.modify)}"`);
    const body = [];
    for (const [k, list] of Object.entries(r.seqs || {})) body.push(seqXml(k, list, '   '));
    if (extra.alt) for (const [k, v] of Object.entries(extra.alt)) body.push(`   <crs:${k}>\n    <rdf:Alt>\n     <rdf:li xml:lang="x-default">${esc(v)}</rdf:li>\n    </rdf:Alt>\n   </crs:${k}>`);
    const corr = correctionsXml(r.corrections || [], '   ');
    if (corr) body.push(corr);
    return `<x:xmpmeta xmlns:x="adobe:ns:meta/" x:xmptk="Safelight">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about=""
${head}
${other.join('\n')}
${attrLines(attrs, '   ')}>
${body.join('\n')}
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
`;
  }

  /* a sidecar / DNG packet for one photo */
  function photoXmp(s, ctx) {
    const r = toCrs(s, ctx);
    const text = '<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?>\n' + xmpPacket(r, { crs: { HasSettings: 'True' }, modify: ctx && ctx.now }) +
      ' '.repeat(2048) + '\n<?xpacket end="w"?>';
    return { text, skipped: r.skipped };
  }

  /* a Lightroom / Camera Raw preset (.xmp) */
  function presetXmp(s, name, group, ctx) {
    const r = toCrs(s, Object.assign({}, ctx, { forPreset: true }));
    // a raw's white balance can't be stored relative to the camera's in a preset: leave it to the photo
    delete r.attrs.WhiteBalance; delete r.attrs.Temperature; delete r.attrs.Tint;
    if (Math.abs(s.temp || 0) >= 0.5 || Math.abs(s.tint || 0) >= 0.5) r.skipped.push('White balance (Lightroom presets set it in Kelvin, which depends on the photo)');
    const extra = {
      crs: { PresetType: 'Normal', Cluster: '', UUID: uuid(), SupportsAmount: 'False', SupportsAmount2: 'True', SupportsColor: 'True', SupportsMonochrome: 'True', SupportsHighDynamicRange: 'True', SupportsNormalDynamicRange: 'True', SupportsSceneReferred: 'True', SupportsOutputReferred: 'True', RequiresRGBTables: 'False', CameraModelRestriction: '', Copyright: '', ContactInfo: '', HasSettings: 'True' },
      alt: { Name: name || 'Safelight preset', ShortName: '', SortName: '', Group: group || 'Safelight', Description: 'Made in Safelight' }
    };
    return { text: xmpPacket(r, extra), skipped: r.skipped };
  }

  /* ---------- embedding XMP in a JPEG (APP1, replacing any XMP already there) ---------- */
  function jpegWithXmp(bytes, xmpText) {
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (u8[0] !== 0xFF || u8[1] !== 0xD8) throw new Error('not a JPEG');
    const ns = 'http://ns.adobe.com/xap/1.0/\0';
    const payload = new TextEncoder().encode(xmpText);
    if (payload.length + ns.length + 2 > 65535) throw new Error('these edits are too large to fit in a JPEG');
    const seg = new Uint8Array(4 + ns.length + payload.length);
    seg[0] = 0xFF; seg[1] = 0xE1;
    const len = 2 + ns.length + payload.length;
    seg[2] = len >> 8; seg[3] = len & 255;
    for (let i = 0; i < ns.length; i++) seg[4 + i] = ns.charCodeAt(i);
    seg.set(payload, 4 + ns.length);
    // walk the header segments: keep all but an existing XMP APP1, put ours after APP0/APP1 Exif
    const out = [u8.subarray(0, 2)];
    let p = 2, placed = false;
    while (p + 4 <= u8.length && u8[p] === 0xFF) {
      const mk = u8[p + 1];
      if (mk === 0xDA || mk === 0xD9) break;                                  // image data starts
      const L = (u8[p + 2] << 8) | u8[p + 3];
      const chunk = u8.subarray(p, p + 2 + L);
      const isXmp = mk === 0xE1 && L > ns.length && String.fromCharCode.apply(null, u8.subarray(p + 4, p + 4 + ns.length - 1)) === ns.slice(0, -1);
      if (!placed && !(mk === 0xE0 || mk === 0xE1)) { out.push(seg); placed = true; }
      if (!isXmp) out.push(chunk);
      p += 2 + L;
    }
    if (!placed) out.push(seg);
    out.push(u8.subarray(p));
    const total = out.reduce((n, a) => n + a.length, 0), res = new Uint8Array(total);
    let o = 0; for (const a of out) { res.set(a, o); o += a.length; }
    return res;
  }

  const api = { toCrs, xmpPacket, photoXmp, presetXmp, jpegWithXmp, whiteBalance, tempTint, rawWhiteXYZ, orientation, storedMap, fromExif, D65 };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.LREXPORT = api;
})(typeof window !== 'undefined' ? window : globalThis);
