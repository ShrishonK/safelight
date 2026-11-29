/* ============================================================
   maskmodel.js — what a mask is, as data
   ------------------------------------------------------------
   A mask is a list of components, each a tool with its own
   parameters, combined in order:
     add        union      (the larger of the two)
     subtract   cut away   (acc × (1 − c))
     intersect  keep both  (acc × c)
   The combined result is inverted if asked, then feathered and
   given an edge, and finally scaled by Amount when the photo is
   developed. Nothing here is pixels: every component can be
   edited later, and the same definition renders at preview size
   or full export size.

     mask = { id, name, visible, amount, feather, edge, invert,
              helper, overlay: { color, opacity },
              comps: [ { id, tool, op, invert, space, p } ],
              adj: { …local adjustments… } }

   space: where a component's coordinates live.
     'src'    the photo itself, before crop and rotation: masks
              stay on the subject when you re-crop. New components.
     'frame'  the cropped, rotated frame: what masks made before
              Safelight 1.12 used, kept so they render the same.

   Settings schema 3 (schema.js) is when masks took this shape.
   ============================================================ */
'use strict';

(function (root) {
  const MASK_MAX = 16;
  let _n = 0;
  const id = () => Date.now().toString(36) + (_n++).toString(36) + Math.random().toString(36).slice(2, 5);
  const clone = o => JSON.parse(JSON.stringify(o));

  const OVERLAY_COLORS = ['#ff3b30', '#34c759', '#0a84ff', '#ffcc00', '#bf5af2', '#ff9f0a', '#64d2ff', '#ff375f'];

  /* tools and the parameters a new one starts with */
  const TOOLS = {
    linear: { label: 'Linear gradient', p: () => ({ x0: .5, y0: .3, x1: .5, y1: .7 }) },
    radial: { label: 'Radial gradient', p: () => ({ cx: .5, cy: .5, rx: .25, ry: .25, ang: 0, feather: 50 }) },
    brush: { label: 'Brush', p: () => ({ strokes: [] }) },
    bitmap: { label: 'Painted', p: () => ({ key: '' }) },
    lum: { label: 'Luminance range', p: () => ({ lo: 0, hi: .35, feather: .12 }) },
    color: { label: 'Color range', p: () => ({ hue: 210, tol: 30, satMin: .08, samples: [], refine: 50 }) },
    depth: { label: 'Depth range', p: () => ({ lo: 0, hi: .4, feather: .1, key: 'depth' }) },
    ref: { label: 'Another mask', p: () => ({ mask: '' }) },
    'ai.subject': { label: 'Subject', p: () => ({ key: 'ai:subject', ch: 0, refine: true }) },
    'ai.background': { label: 'Background', p: () => ({ key: 'ai:subject', ch: 0, refine: true }) },
    'ai.sky': { label: 'Sky', p: () => ({ key: 'ai:segA', ch: 0, refine: true }) },
    'ai.object': { label: 'Object', p: () => ({ key: '', ch: 0, box: null, points: [], refine: true }) },
    'ai.person': { label: 'Person', p: () => ({ key: 'ai:p1A', ch: 0, person: 1, part: 'person', refine: true }) },
    'ai.landscape': { label: 'Landscape', p: () => ({ key: 'ai:segA', ch: 0, cls: 'sky', refine: true }) }
  };

  function newComp(tool, op, p) {
    const t = TOOLS[tool];
    if (!t) throw new Error('unknown mask tool ' + tool);
    return { id: id(), tool, op: op || 'add', invert: false, space: 'src', p: Object.assign(t.p(), p || {}) };
  }

  /* ---------- a mask's adjustments (Phase 5) ----------
     Tone and presence keep the global sliders' stored scale (-1..1, shown as
     -100..+100), exposure is in EV, temperature/tint -100..100, hue in degrees.
     Colour grading uses the global grading's keys. nr / sharp are the 1.11
     multipliers (×), kept so old edits render as they did; new masks use the
     additive Noise / Sharpness. legacyTone marks masks made before 1.12: their
     first eight sliders keep the old per-mask arithmetic. */
  const ADJ_DEFAULTS = {
    temp: 0, tint: 0, exposure: 0, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0,
    texture: 0, clarity: 0, dehaze: 0, hue: 0, saturation: 0, sharpness: 0, noise: 0, moire: 0, defringe: 0,
    colorH: 0, colorS: 0,
    shHue: 220, shSat: 0, shLum: 0, miHue: 0, miSat: 0, miLum: 0, hiHue: 40, hiSat: 0, hiLum: 0, cgBal: 0,
    nr: 1, sharp: 1, legacyTone: false
  };
  /* the sliders, in their default order: [key, label, min, max, step, default, format] */
  const ADJ_SPEC = [
    ['temp', 'Temperature', -100, 100, 1, 0, 'int'],
    ['tint', 'Tint', -100, 100, 1, 0, 'int'],
    ['exposure', 'Exposure', -4, 4, .01, 0, 'f2'],
    ['contrast', 'Contrast', -1, 1, .01, 0, 'pct'],
    ['highlights', 'Highlights', -1, 1, .01, 0, 'pct'],
    ['shadows', 'Shadows', -1, 1, .01, 0, 'pct'],
    ['whites', 'Whites', -1, 1, .01, 0, 'pct'],
    ['blacks', 'Blacks', -1, 1, .01, 0, 'pct'],
    ['texture', 'Texture', -1, 1, .01, 0, 'pct'],
    ['clarity', 'Clarity', -1, 1, .01, 0, 'pct'],
    ['dehaze', 'Dehaze', -1, 1, .01, 0, 'pct'],
    ['hue', 'Hue', -180, 180, 1, 0, 'int'],
    ['saturation', 'Saturation', -1, 1, .01, 0, 'pct'],
    ['colorH', 'Color', 0, 360, 1, 0, 'int'],
    ['colorS', 'Color strength', 0, 100, 1, 0, 'int'],
    ['sharpness', 'Sharpness', -1, 1, .01, 0, 'pct'],
    ['noise', 'Noise', -1, 1, .01, 0, 'pct'],
    ['moire', 'Moiré', 0, 1, .01, 0, 'pct'],
    ['defringe', 'Defringe', 0, 1, .01, 0, 'pct']
  ];
  const GRADE_SPEC = [
    ['shHue', 'Shadows hue', 0, 360, 1, 220, 'int'], ['shSat', 'Shadows saturation', 0, 100, 1, 0, 'int'], ['shLum', 'Shadows luminance', -100, 100, 1, 0, 'int'],
    ['miHue', 'Midtones hue', 0, 360, 1, 0, 'int'], ['miSat', 'Midtones saturation', 0, 100, 1, 0, 'int'], ['miLum', 'Midtones luminance', -100, 100, 1, 0, 'int'],
    ['hiHue', 'Highlights hue', 0, 360, 1, 40, 'int'], ['hiSat', 'Highlights saturation', 0, 100, 1, 0, 'int'], ['hiLum', 'Highlights luminance', -100, 100, 1, 0, 'int'],
    ['cgBal', 'Balance', -100, 100, 1, 0, 'int']
  ];
  /* an adjustment object in the current shape; masks from before 1.12 are told apart
     by the keys they lack (presets and the clipboard carry no version) */
  function upgradeAdj(adj) {
    const a = Object.assign({}, adj || {});
    const old = !('whites' in a) && !('clarity' in a);
    const out = Object.assign({}, ADJ_DEFAULTS, a);
    if (old) {
      const toneUsed = ['temp', 'tint', 'exposure', 'contrast', 'highlights', 'shadows', 'saturation', 'texture'].some(k => Math.abs(+a[k] || 0) > 1e-9);
      out.legacyTone = toneUsed;
    }
    return out;
  }

  function newMask(name, comps, adj, index) {
    return {
      id: id(), name: name || 'Mask', visible: true, amount: 100, feather: 0, edge: 0, invert: false, helper: false,
      overlay: { color: OVERLAY_COLORS[(index || 0) % OVERLAY_COLORS.length], opacity: 55 },
      comps: comps || [], adj: adj || {}
    };
  }

  /* ---------- migration from the Safelight 1.x mask shape ----------
     old: { id, type, name, invert, opacity, brush, geo, adj, sub[], inter[], helper }
     Old masks combined like this: the primitive (inverted if set), times
     (1 − each subtracted mask), times each intersected mask, then times opacity —
     where the other masks' weights already included their own opacity. The new
     shape reproduces that exactly: the primitive carries the invert, and the
     reference components use the other mask's Amount. */
  function isOldMask(m) { return m && typeof m === 'object' && !Array.isArray(m.comps) && typeof m.type === 'string'; }

  function migrateMask(m, index) {
    if (!isOldMask(m)) return m;
    const g = m.geo || {};
    let first;
    switch (m.type) {
      case 'linear': first = { tool: 'linear', p: { x0: g.x0, y0: g.y0, x1: g.x1, y1: g.y1 } }; break;
      case 'radial': first = { tool: 'radial', p: { cx: g.cx, cy: g.cy, rx: g.rx, ry: g.ry, ang: g.ang || 0, feather: g.feather === undefined ? 50 : g.feather } }; break;
      case 'lum': first = { tool: 'lum', p: { lo: g.lo, hi: g.hi, feather: g.feather } }; break;
      case 'color': first = { tool: 'color', p: { hue: g.hue, tol: g.tol, satMin: g.satMin, samples: [], refine: 50 } }; break;
      case 'brush': first = { tool: 'bitmap', p: { key: m.brush >= 0 ? 'b' + m.brush : '', size: g.size, soft: g.soft, flow: g.flow } }; break;
      default: first = { tool: 'radial', p: TOOLS.radial.p() };
    }
    const comps = [Object.assign({ id: id(), op: 'add', invert: !!m.invert, space: 'frame' }, first)];
    // 1.x combined with the other mask's own shape (not what that mask had
    // subtracted or intersected itself), scaled by its opacity: primary + useAmount
    for (const rid of m.sub || []) comps.push({ id: id(), tool: 'ref', op: 'sub', invert: false, space: 'frame', p: { mask: rid, useAmount: true, primary: true } });
    for (const rid of m.inter || []) comps.push({ id: id(), tool: 'ref', op: 'inter', invert: false, space: 'frame', p: { mask: rid, useAmount: true, primary: true } });
    const out = newMask(m.name || TOOLS[first.tool].label, comps, clone(m.adj || {}), index);
    out.id = m.id || out.id;
    out.amount = typeof m.opacity === 'number' ? m.opacity : 100;
    out.helper = !!m.helper;
    return out;
  }

  function migrateMasks(list) {
    if (!Array.isArray(list)) return [];
    return list.map((m, i) => migrateMask(m, i)).slice(0, MASK_MAX);
  }

  /* render order: a mask after every mask it references; references that loop
     back on themselves are cut (they render as empty) */
  function maskOrder(masks) {
    const byId = new Map(masks.map(m => [m.id, m]));
    const order = [], state = new Map(), cut = new Set();
    const visit = m => {
      const st = state.get(m.id);
      if (st === 2) return true;
      if (st === 1) return false;                 // a cycle
      state.set(m.id, 1);
      for (const c of m.comps || []) {
        if (c.tool !== 'ref') continue;
        const r = byId.get(c.p && c.p.mask);
        if (!r || r === m || !visit(r)) cut.add(c.id);
      }
      state.set(m.id, 2);
      order.push(m);
      return true;
    };
    masks.forEach(visit);
    return { order, cut };
  }

  /* bitmap keys a mask list uses (painted masks, AI results) */
  function bitmapKeys(masks) {
    const keys = new Set();
    for (const m of masks || []) for (const c of m.comps || []) if (c.p && c.p.key) keys.add(c.p.key);
    return keys;
  }

  /* the part of a mask definition that decides its pixels (not its adjustments,
     name, Amount or overlay colour, which change without re-rendering it) */
  function shapeKey(m) {
    return JSON.stringify([m.comps, m.invert, m.feather, m.edge]);
  }

  /* a copy with new ids, references inside the copy pointing at the copy */
  function duplicateMask(m, newKey) {
    const c = clone(m);
    c.id = id();
    c.name = (m.name || 'Mask') + ' copy';
    for (const k of c.comps) {
      k.id = id();
      if (k.p && k.p.key && newKey) k.p.key = newKey(k.p.key);
    }
    return c;
  }

  const api = { MASK_MAX, TOOLS, OVERLAY_COLORS, ADJ_DEFAULTS, ADJ_SPEC, GRADE_SPEC, upgradeAdj, newComp, newMask, isOldMask, migrateMask, migrateMasks, maskOrder, bitmapKeys, shapeKey, duplicateMask };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.MASKMODEL = api;
})(typeof window !== 'undefined' ? window : globalThis);
