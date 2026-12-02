/* ============================================================
   maskui.js — the Masks panel and working on masks in the photo
   ------------------------------------------------------------
   The panel lists masks (show/hide, rename, duplicate, delete,
   drag to reorder, overlay colour) and, for the selected mask,
   its components: each tool added, subtracted or intersected.
   Selecting a component puts its handles on the photo.

   Painted components keep their paint in bitmaps (im.bitmaps,
   saved with the edit record). A bitmap lives in the photo's own
   coordinates ('src'), so a re-crop doesn't move it; masks from
   before 1.12 kept paint in the cropped frame and still do.
   ============================================================ */
'use strict';

const MASKUI = { menu: null };
const TOOL_LABEL = t => (MASKMODEL.TOOLS[t] || { label: t }).label;
const COMP_LABEL = c => (c.p && c.p.label) || TOOL_LABEL(c.tool === 'bitmap' ? 'brush' : c.tool);
const OP_SIGN = { add: '+', sub: '−', inter: '∩' };
const OP_WORD = { add: 'Add', sub: 'Subtract', inter: 'Intersect' };

/* ---------- coordinates ----------
   frame: 0..1 across the cropped, rotated frame (what img2screen speaks)
   src:   0..1 across the photo itself */
function geomFwd(G) { return G.fwd || (G.fwd = inv2(G.inv)); }
function frame2src(G, im, f) {
  const qx = (f[0] - .5) * G.outW, qy = (f[1] - .5) * G.outH, m = G.inv;
  return [(G.cx + m[0] * qx + m[1] * qy) / im.w, (G.cy + m[2] * qx + m[3] * qy) / im.h];
}
function src2frame(G, im, p) {
  const dx = p[0] * im.w - G.cx, dy = p[1] * im.h - G.cy, m = geomFwd(G);
  return [(m[0] * dx + m[1] * dy) / G.outW + .5, (m[2] * dx + m[3] * dy) / G.outH + .5];
}
function compToFrame(c, im, G, p) { return c.space === 'frame' ? p : src2frame(G, im, p); }
function frameToComp(c, im, G, f) { return c.space === 'frame' ? f : frame2src(G, im, f); }

function selMask() { const s = S(); return s.masks[A.selMask] || null; }
function selComp() { const m = selMask(); if (!m) return null; return m.comps[A.selComp] || m.comps[0] || null; }

/* ---------- bitmaps ---------- */
function bitmapKey() { return 'k' + idc(); }
function ensureBitmap(im, key, space, w, h) {
  im.bitmaps = im.bitmaps || {};
  let b = im.bitmaps[key];
  if (!b) {
    if (!w || !h) {
      // 1024 on the long side, in the shape of what it lives in
      const G = geom(im.s, im.w, im.h);
      const [W, H] = space === 'frame' ? [G.outW, G.outH] : [im.w, im.h];
      const sc = 1024 / Math.max(W, H);
      w = Math.max(8, Math.round(W * sc)); h = Math.max(8, Math.round(H * sc));
    }
    const canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h;
    b = im.bitmaps[key] = { canvas, ctx: canvas.getContext('2d'), ver: 1, space: space || 'src' };
  }
  return b;
}
function touchBitmap(im, key) {
  const b = im.bitmaps && im.bitmaps[key]; if (!b) return;
  b.ver = (b.ver || 0) + 1; im.bitmapDirty = true;
}
function releaseBitmaps(im) {
  for (const b of Object.values(im.bitmaps || {})) if (b && b.canvas) b.canvas.width = b.canvas.height = 1;
  im.bitmaps = {};
  if (typeof freeBitmapTextures === 'function') freeBitmapTextures(im);
}

/* paint one dab into a bitmap component at a frame position */
function paintBitmap(c, f, erase) {
  const im = IM(); if (!im) return;
  const G = geom(im.s, im.w, im.h);
  const b = ensureBitmap(im, c.p.key, c.space);
  const W = b.canvas.width, H = b.canvas.height;
  const pt = frameToComp(c, im, G, f);
  // size: % of the frame's long edge, measured in the bitmap's pixels
  const frameLong = Math.max(G.outW, G.outH);
  const perPx = c.space === 'frame' ? W / G.outW : W / im.w;
  const r = Math.max(2, (c.p.size || 12) / 100 * frameLong * perPx);
  const x = pt[0] * W, y = pt[1] * H, ctx = b.ctx;
  ctx.globalCompositeOperation = erase ? 'destination-out' : 'source-over';
  const soft = clamp((c.p.soft === undefined ? 60 : c.p.soft) / 100, 0, .98);
  const g = ctx.createRadialGradient(x, y, r * (1 - soft), x, y, r);
  const a = (c.p.flow === undefined ? 60 : c.p.flow) / 100;
  g.addColorStop(0, `rgba(255,255,255,${a})`); g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r, 0, 6.2832); ctx.fill();
  ctx.globalCompositeOperation = 'source-over';
  touchBitmap(im, c.p.key);
}

/* grow, shrink or soften a bitmap: blur once, then re-threshold */
function morphBitmap(c, mode) {
  const im = IM(); const b = im && im.bitmaps && im.bitmaps[c.p.key]; if (!b) return;
  const cv = b.canvas, w = cv.width, h = cv.height;
  const r = Math.max(2, Math.round(Math.max(w, h) * 0.012));
  const tmp = document.createElement('canvas'); tmp.width = w; tmp.height = h;
  const tc = tmp.getContext('2d'); tc.filter = `blur(${r}px)`; tc.drawImage(cv, 0, 0); tc.filter = 'none';
  const id = tc.getImageData(0, 0, w, h), d = id.data;
  const t = mode === 'grow' ? 0.25 : mode === 'shrink' ? 0.75 : -1;
  for (let i = 0; i < d.length; i += 4) {
    let a = d[i + 3] / 255;
    if (t >= 0) a = Math.max(0, Math.min(1, (a - (t - 0.06)) / 0.12));
    d[i] = d[i + 1] = d[i + 2] = 255; d[i + 3] = Math.round(a * 255);
  }
  b.ctx.clearRect(0, 0, w, h); b.ctx.putImageData(id, 0, 0);
  touchBitmap(im, c.p.key); requestRender(true);
}

/* ---------- creating ---------- */
const CREATE_TOOLS = [['brush', 'Brush'], ['linear', 'Linear'], ['radial', 'Radial'], ['color', 'Color range'], ['lum', 'Luminance'], ['depth', 'Depth range'],
  ['ai.subject', 'Subject'], ['ai.sky', 'Sky'], ['ai.background', 'Background'], ['ai.object', 'Object…'], ['ai.person', 'People…'], ['ai.landscape', 'Landscape…']];

function makeComp(tool, op) {
  const im = IM();
  if (tool === 'brush' && !(typeof BRUSHGPU !== 'undefined' && BRUSHGPU.ok)) tool = 'paint';
  if (tool === 'paint') {
    // a painted component: its paint lives in a bitmap of its own
    const c = MASKMODEL.newComp('bitmap', op, { key: bitmapKey(), size: 12, soft: 60, flow: 60 });
    ensureBitmap(im, c.p.key, 'src');
    return c;
  }
  const c = MASKMODEL.newComp(tool, op);
  if (tool === 'color' || tool === 'lum' || tool === 'depth') MT.sampling = true;
  if (tool === 'linear' || tool === 'radial') {
    // placed in the middle of what you see, in the photo's coordinates
    const G = geom(im.s, im.w, im.h);
    if (tool === 'linear') {
      const a = frame2src(G, im, [.5, .3]), b = frame2src(G, im, [.5, .7]);
      Object.assign(c.p, { x0: a[0], y0: a[1], x1: b[0], y1: b[1] });
    } else {
      const ctr = frame2src(G, im, [.5, .5]);
      const r = 0.25 * Math.min(G.outW, G.outH);
      Object.assign(c.p, { cx: ctr[0], cy: ctr[1], rx: r / im.w, ry: r / im.h });
    }
  }
  return c;
}

function addMask(tool) {
  if (A.cur < 0) { toast('Open a photo first'); return; }
  if (tool === 'subject' || tool.startsWith('ai.')) { aiCreate(tool === 'subject' ? 'ai.subject' : tool); return; }
  const s = S();
  if (s.masks.length >= MAXM) { toast(MAXM + ' masks max per photo'); return; }
  const c = makeComp(tool, 'add');
  const m = MASKMODEL.newMask(TOOL_LABEL(c.tool === 'bitmap' ? 'brush' : c.tool) + ' ' + (s.masks.length + 1), [c], defMaskAdj(), s.masks.length);
  s.masks.push(m);
  A.selMask = s.masks.length - 1; A.selComp = 0; A.showMask = true;
  rebuildMasks(); requestRender(true);
}

function addComp(op, tool, refId) {
  const m = selMask(); if (!m) return;
  let c;
  if (tool === 'ref') c = MASKMODEL.newComp('ref', op, { mask: refId });
  else if (tool === 'subject' || tool.startsWith('ai.')) { aiCreate(tool === 'subject' ? 'ai.subject' : tool, op); return; }
  else c = makeComp(tool, op);
  m.comps.push(c);
  A.selComp = m.comps.length - 1; A.showMask = true;
  rebuildMasks(); requestRender(true);
}

function duplicateMask(i) {
  const s = S(), src = s.masks[i], im = IM();
  if (!src) return;
  if (s.masks.length >= MAXM) { toast(MAXM + ' masks max'); return; }
  const copy = MASKMODEL.duplicateMask(src, old => {
    if (/^ai:|^depth$/.test(old)) return old;          // analysis maps are shared, never painted
    const nk = bitmapKey(), from = im.bitmaps && im.bitmaps[old];
    if (from) {
      const to = ensureBitmap(im, nk, from.space, from.canvas.width, from.canvas.height);
      to.ctx.drawImage(from.canvas, 0, 0);
      touchBitmap(im, nk);
    }
    return nk;
  });
  copy.overlay = { color: MASKMODEL.OVERLAY_COLORS[(i + 1) % MASKMODEL.OVERLAY_COLORS.length], opacity: copy.overlay ? copy.overlay.opacity : 55 };
  s.masks.splice(i + 1, 0, copy);
  A.selMask = i + 1; A.selComp = 0;
  rebuildMasks(); requestRender(true);
  toast('Duplicated — trim this copy to the part you want');
}

function deleteMask(i) {
  const s = S(), gone = s.masks[i]; if (!gone) return;
  s.masks.splice(i, 1);
  // other masks that borrowed from it lose that component
  for (const m of s.masks) m.comps = m.comps.filter(c => !(c.tool === 'ref' && c.p.mask === gone.id));
  if (A.selMask >= s.masks.length) A.selMask = s.masks.length - 1;
  A.selComp = 0;
  rebuildMasks(); requestRender(true);
}

/* ---------- the panel ---------- */
function rebuildMasks() {
  const list = $('#maskList'), host = $('#maskHost'); if (!list) return;
  clearGroup('mask'); list.innerHTML = ''; host.innerHTML = '';
  const s = S(), ms = s.masks;
  $('#maskBadge').textContent = ms.length ? ms.length + '/' + MAXM : '';
  if (!ms.length) {
    list.innerHTML = '<div class="empty">No masks. Create one above — each carries its own adjustments, and can be built from several tools added, subtracted or intersected.</div>';
    drawOverlay(); return;
  }
  ms.forEach((m, i) => {
    const d = document.createElement('div');
    d.className = 'mitem mrow' + (i === A.selMask ? ' sel' : '') + (m.visible === false ? ' off' : '');
    d.draggable = true;
    const col = (m.overlay && m.overlay.color) || '#ff3b30';
    d.innerHTML = `<span class="cdot" style="background:${escP(col)}"></span><span class="nm"></span>` +
      `<span class="ic eye" title="Show or hide this mask's adjustments">${m.visible === false ? '◌' : '●'}</span>` +
      `<span class="ic dup" title="Duplicate">⧉</span><span class="x" title="Delete">×</span>`;
    d.querySelector('.nm').textContent = m.name + (m.helper ? ' · helper' : '');
    d.onclick = e => {
      const t = e.target.classList;
      if (t.contains('x')) { deleteMask(i); return; }
      if (t.contains('dup')) { duplicateMask(i); return; }
      if (t.contains('eye')) { m.visible = m.visible === false; rebuildMasks(); requestRender(true); return; }
      if (A.selMask !== i) { A.selMask = i; A.selComp = 0; }
      A.showMask = true; rebuildMasks(); requestRender(true);
    };
    d.querySelector('.nm').ondblclick = e => { e.stopPropagation(); renameMask(i); };
    // drag to reorder
    d.ondragstart = e => { e.dataTransfer.setData('text/x-mask', String(i)); d.classList.add('dragging'); };
    d.ondragend = () => d.classList.remove('dragging');
    d.ondragover = e => { if (e.dataTransfer.types.includes('text/x-mask')) { e.preventDefault(); d.classList.add('dropat'); } };
    d.ondragleave = () => d.classList.remove('dropat');
    d.ondrop = e => {
      e.preventDefault(); d.classList.remove('dropat');
      const from = parseInt(e.dataTransfer.getData('text/x-mask'), 10);
      if (isNaN(from) || from === i) return;
      const sel = ms[A.selMask];
      const [mv] = ms.splice(from, 1); ms.splice(i, 0, mv);
      A.selMask = ms.indexOf(sel);
      rebuildMasks(); requestRender(true);
    };
    list.append(d);
  });
  const m = ms[A.selMask]; if (!m) { drawOverlay(); return; }
  if (A.selComp >= m.comps.length) A.selComp = Math.max(0, m.comps.length - 1);

  // components
  host.insertAdjacentHTML('beforeend', '<div class="hint mhead">Components</div>');
  const cl = document.createElement('div'); cl.className = 'mlist comps'; host.append(cl);
  m.comps.forEach((c, k) => {
    const r = document.createElement('div'); r.className = 'mitem crow' + (k === A.selComp ? ' sel' : '');
    let label = COMP_LABEL(c);
    if (c.tool === 'ref') { const o = ms.find(x => x.id === c.p.mask); label = o ? 'Mask: ' + o.name : 'Missing mask'; }
    r.innerHTML = `<span class="op op-${c.op}" title="${OP_WORD[c.op]} — click to change">${OP_SIGN[c.op]}</span><span class="nm"></span>` +
      `<span class="ic inv${c.invert ? ' on' : ''}" title="Invert this component">⊘</span><span class="x" title="Remove">×</span>`;
    r.querySelector('.nm').textContent = label;
    r.onclick = e => {
      const t = e.target.classList;
      if (t.contains('x')) {
        m.comps.splice(k, 1); if (A.selComp >= m.comps.length) A.selComp = m.comps.length - 1;
        rebuildMasks(); requestRender(true); return;
      }
      if (t.contains('inv')) { c.invert = !c.invert; rebuildMasks(); requestRender(true); return; }
      if (t.contains('op')) {
        if (k === 0 && c.op === 'add') { toast('The first component starts the mask: add the next one to subtract or intersect'); return; }
        c.op = c.op === 'add' ? 'sub' : c.op === 'sub' ? 'inter' : 'add';
        rebuildMasks(); requestRender(true); return;
      }
      A.selComp = k; A.showMask = true; rebuildMasks(); requestRender(false);
    };
    cl.append(r);
  });
  // add / subtract / intersect: a menu of tools (and the other masks)
  const ops = document.createElement('div'); ops.className = 'grp'; host.append(ops);
  for (const op of ['add', 'sub', 'inter']) {
    const sel = document.createElement('select'); sel.className = 'chipsel';
    sel.innerHTML = `<option value="">${OP_SIGN[op]} ${OP_WORD[op]}…</option>` +
      CREATE_TOOLS.map(([t, n]) => `<option value="${t}">${n}</option>`).join('') +
      ms.filter(o => o.id !== m.id).map(o => `<option value="ref:${escP(o.id)}">Mask: ${escP(o.name)}</option>`).join('');
    sel.onchange = () => {
      const v = sel.value; sel.value = '';
      if (!v) return;
      if (v.startsWith('ref:')) addComp(op, 'ref', v.slice(4)); else addComp(op, v);
    };
    ops.append(sel);
  }
  host.insertAdjacentHTML('beforeend', '<div class="hint">Subtract <b>Subject</b> from a sky or gradient mask so its adjustments stay off the person.</div>');

  // the selected component's own settings
  const c = m.comps[A.selComp];
  if (c) buildCompControls(host, m, c);

  // the mask as a whole
  host.insertAdjacentHTML('beforeend', '<div class="divline"></div><div class="hint mhead">Mask</div>');
  const nameRow = document.createElement('div'); nameRow.className = 'field'; nameRow.style.margin = '2px 0 6px';
  const nameIn = document.createElement('input'); nameIn.type = 'text'; nameIn.value = m.name; nameIn.style.flex = '1'; nameIn.style.minWidth = '0';
  nameIn.oninput = () => { m.name = nameIn.value; };
  nameIn.onchange = () => { rebuildMasks(); requestRender(true); };
  nameRow.append(nameIn); host.append(nameRow);
  sl(host, 'amount', 'Amount', 0, 200, 1, 100, 'int', () => m, 'mask');
  sl(host, 'feather', 'Feather', 0, 100, 1, 0, 'int', () => m, 'mask');
  sl(host, 'edge', 'Edge', -100, 100, 1, 0, 'int', () => m, 'mask');
  const opts = document.createElement('div'); opts.className = 'grp'; host.append(opts);
  const chip = (label, on, title, fn) => { const x = document.createElement('div'); x.className = 'chip' + (on ? ' on' : ''); x.textContent = label; x.title = title || ''; x.onclick = fn; opts.append(x); return x; };
  chip('Invert', m.invert, 'Invert the whole mask', () => { m.invert = !m.invert; rebuildMasks(); requestRender(true); });
  chip('Helper only', m.helper, 'Shape other masks without applying its own adjustments', () => { m.helper = !m.helper; rebuildMasks(); requestRender(true); });
  chip('Overlay (O)', A.showMask, 'Show this mask as a colour overlay', () => { A.showMask = !A.showMask; rebuildMasks(); requestRender(true); });
  const ovr = document.createElement('div'); ovr.className = 'field';
  ovr.innerHTML = '<span>Overlay colour</span>';
  const ci = document.createElement('input'); ci.type = 'color'; ci.value = (m.overlay && m.overlay.color) || '#ff3b30';
  ci.oninput = () => { m.overlay = Object.assign({ opacity: 55 }, m.overlay, { color: ci.value }); requestRender(false); const dot = list.children[A.selMask] && list.children[A.selMask].querySelector('.cdot'); if (dot) dot.style.background = ci.value; };
  ci.onchange = () => requestRender(true);
  ovr.append(ci); host.append(ovr);
  if (!m.overlay) m.overlay = { color: ci.value, opacity: 55 };
  sl(host, 'opacity', 'Overlay opacity', 0, 100, 1, 55, 'int', () => m.overlay, 'mask');

  // local adjustments
  host.insertAdjacentHTML('beforeend', '<div class="divline"></div><div class="hint mhead">Adjustments</div>');
  buildMaskAdjust(host, m);
  drawOverlay();
}

function renameMask(i) {
  const m = S().masks[i]; if (!m) return;
  const row = $('#maskList').children[i]; if (!row) return;
  const nm = row.querySelector('.nm');
  const inp = document.createElement('input'); inp.type = 'text'; inp.value = m.name; inp.className = 'rename';
  nm.replaceWith(inp); inp.focus(); inp.select();
  const done = ok => { if (ok && inp.value.trim()) m.name = inp.value.trim(); rebuildMasks(); requestRender(true); };
  inp.onkeydown = e => { if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false); e.stopPropagation(); };
  inp.onblur = () => done(true);
}

function buildCompControls(host, m, c) {
  const P_ = () => c.p;
  host.insertAdjacentHTML('beforeend', '<div class="divline"></div>');
  if (c.tool === 'radial') {
    sl(host, 'feather', 'Feather', 2, 100, 1, 50, 'int', P_, 'mask');
    sl(host, 'ang', 'Rotation', -180, 180, 1, 0, 'int', P_, 'mask');
    host.insertAdjacentHTML('beforeend', '<div class="hint">Drag the centre to move, drag elsewhere to size (Shift for a circle). Use ⊘ to affect the outside instead.</div>');
  } else if (c.tool === 'linear') {
    host.insertAdjacentHTML('beforeend', '<div class="hint">Drag the two handles: the effect starts at the first and is full from the second on. Drag between them to move both.</div>');
  } else if (c.tool === 'lum') {
    if (typeof buildLumRange === 'function') buildLumRange(host, m, c);
    else {
      sl(host, 'lo', 'Range start', 0, 1, .005, 0, 'f2', P_, 'mask');
      sl(host, 'hi', 'Range end', 0, 1, .005, .35, 'f2', P_, 'mask');
      sl(host, 'feather', 'Falloff', .005, .4, .005, .12, 'f2', P_, 'mask');
    }
  } else if (c.tool === 'color') {
    if (typeof buildColorRange === 'function') buildColorRange(host, m, c);
    else {
      sl(host, 'hue', 'Target hue', 0, 360, 1, 210, 'int', P_, 'mask');
      sl(host, 'tol', 'Hue range', 5, 120, 1, 30, 'int', P_, 'mask');
      sl(host, 'satMin', 'Min saturation', 0, .5, .005, .08, 'f2', P_, 'mask');
    }
  } else if (c.tool === 'bitmap') {
    sl(host, 'size', 'Brush size', 1, 60, .5, 12, 'f2', P_, 'mask');
    sl(host, 'soft', 'Feather', 0, 100, 1, 60, 'int', P_, 'mask');
    sl(host, 'flow', 'Flow', 5, 100, 1, 60, 'int', P_, 'mask');
    const g = document.createElement('div'); g.className = 'grp'; host.append(g);
    [['Grow', 'grow'], ['Shrink', 'shrink'], ['Soften', 'feather']].forEach(([l, mode]) => {
      const x = document.createElement('div'); x.className = 'chip'; x.textContent = l; x.onclick = () => morphBitmap(c, mode); g.append(x);
    });
    const clr = document.createElement('div'); clr.className = 'chip'; clr.textContent = 'Clear paint';
    clr.onclick = () => { const im = IM(), b = im.bitmaps && im.bitmaps[c.p.key]; if (b) { b.ctx.clearRect(0, 0, b.canvas.width, b.canvas.height); touchBitmap(im, c.p.key); requestRender(true); } };
    g.append(clr);
    host.insertAdjacentHTML('beforeend', '<div class="hint">Paint on the photo. Hold <b>Alt</b> to erase, <b>[</b> / <b>]</b> resize.</div>');
  } else if (c.tool === 'ref') {
    host.insertAdjacentHTML('beforeend', '<div class="hint">Uses another mask\'s shape. Change that mask and this one follows.</div>');
  }
  if (typeof buildCompControlsMore === 'function') buildCompControlsMore(host, m, c);
}

/* the local sliders (Phase 5 widens this list) */
/* ---------- a mask's adjustments ----------
   The full list (maskmodel.js ADJ_SPEC). Star a slider to keep it in Favorites;
   in Reorder, drag sliders into the order you work in. Both are remembered for
   every mask and every photo. */
const ADJUI = {
  view: 'all', reorder: false, cg: 'sh',
  load(k, d) { try { const v = JSON.parse(localStorage.getItem('safelight.maskAdj.' + k)); return v == null ? d : v; } catch { return d; } },
  save(k, v) { try { localStorage.setItem('safelight.maskAdj.' + k, JSON.stringify(v)); } catch { } }
};
function adjOrder() {
  const keys = MASKMODEL.ADJ_SPEC.map(r => r[0]);
  const saved = ADJUI.load('order', []).filter(k => keys.includes(k));
  return saved.concat(keys.filter(k => !saved.includes(k)));
}
function buildMaskAdjust(host, m) {
  m.adj = MASKMODEL.upgradeAdj(m.adj);
  const A_ = () => m.adj;
  const favs = new Set(ADJUI.load('fav', []));
  const bar = document.createElement('div'); bar.className = 'grp adjbar'; host.append(bar);
  const chip = (t, on, fn, title) => { const c = document.createElement('div'); c.className = 'chip' + (on ? ' on' : ''); c.textContent = t; if (title) c.title = title; c.onclick = fn; bar.append(c); return c; };
  chip('All', ADJUI.view === 'all', () => { ADJUI.view = 'all'; rebuildMasks(); });
  chip('★ Favorites', ADJUI.view === 'fav', () => { ADJUI.view = 'fav'; rebuildMasks(); }, 'Only the sliders you starred');
  chip('Reorder', ADJUI.reorder, () => { ADJUI.reorder = !ADJUI.reorder; rebuildMasks(); }, 'Drag sliders into the order you use them');
  if (m.adj.legacyTone) {
    host.insertAdjacentHTML('beforeend', '<div class="hint">Made before Safelight 1.12: its tone sliders use the older, flatter arithmetic so the photo looks as it did.</div>');
    const g = document.createElement('div'); g.className = 'grp'; host.append(g);
    const up = document.createElement('div'); up.className = 'chip'; up.textContent = 'Use the new tone';
    up.title = 'Regional Highlights/Shadows like the global sliders (the photo may change a little)';
    up.onclick = () => { m.adj.legacyTone = false; rebuildMasks(); requestRender(true); };
    g.append(up);
  }
  const list = document.createElement('div'); list.className = 'adjlist'; host.append(list);
  const spec = Object.fromEntries(MASKMODEL.ADJ_SPEC.map(r => [r[0], r]));
  let shown = 0;
  for (const k of adjOrder()) {
    if (ADJUI.view === 'fav' && !favs.has(k)) continue;
    const [, label, min, max, step, def, fmt] = spec[k];
    const wrap = document.createElement('div'); wrap.className = 'adjrow'; wrap.dataset.k = k;
    sl(wrap, k, label, min, max, step, def, fmt, A_, 'mask');
    const st = document.createElement('span'); st.className = 'star' + (favs.has(k) ? ' on' : '');
    st.textContent = favs.has(k) ? '★' : '☆'; st.title = favs.has(k) ? 'Remove from Favorites' : 'Add to Favorites';
    st.onclick = e => { e.stopPropagation(); if (favs.has(k)) favs.delete(k); else favs.add(k); ADJUI.save('fav', [...favs]); rebuildMasks(); };
    wrap.firstChild.insertBefore(st, wrap.firstChild.firstChild);
    if (ADJUI.reorder) {
      wrap.draggable = true; wrap.classList.add('drag');
      wrap.addEventListener('dragstart', e => { e.dataTransfer.setData('text/adj', k); wrap.classList.add('lift'); });
      wrap.addEventListener('dragend', () => wrap.classList.remove('lift'));
      wrap.addEventListener('dragover', e => { e.preventDefault(); wrap.classList.add('over'); });
      wrap.addEventListener('dragleave', () => wrap.classList.remove('over'));
      wrap.addEventListener('drop', e => {
        e.preventDefault(); wrap.classList.remove('over');
        const from = e.dataTransfer.getData('text/adj'); if (!from || from === k) return;
        const o = adjOrder().filter(x => x !== from); o.splice(o.indexOf(k), 0, from);
        ADJUI.save('order', o); rebuildMasks();
      });
    }
    list.append(wrap); shown++;
  }
  if (!shown) host.insertAdjacentHTML('beforeend', '<div class="hint">No favourites yet — show All and click ☆ next to the sliders you use most.</div>');
  if (ADJUI.view === 'all') {
    // colour grading, one range at a time
    host.insertAdjacentHTML('beforeend', '<div class="hint mhead">Color grading</div>');
    const tabs = document.createElement('div'); tabs.className = 'grp'; host.append(tabs);
    const cgHost = document.createElement('div'); host.append(cgHost);
    const G = MASKMODEL.GRADE_SPEC;
    const showRange = () => {
      cgHost.innerHTML = '';
      for (const r of G.filter(r => r[0].startsWith(ADJUI.cg))) { const lb = r[1].replace(/^\S+ /, ''); sl(cgHost, r[0], lb[0].toUpperCase() + lb.slice(1), r[2], r[3], r[4], r[5], r[6], A_, 'mask'); }
    };
    [['sh', 'Shadows'], ['mi', 'Midtones'], ['hi', 'Highlights']].forEach(([k, l]) => {
      const c = document.createElement('div'); c.className = 'chip' + (ADJUI.cg === k ? ' on' : ''); c.textContent = l;
      c.onclick = () => { ADJUI.cg = k; rebuildMasks(); };
      tabs.append(c);
    });
    showRange();
    const bal = G.find(r => r[0] === 'cgBal');
    sl(host, bal[0], bal[1], bal[2], bal[3], bal[4], bal[5], bal[6], A_, 'mask');
    // colour mixer: the photo's eight colours, inside this mask only
    host.insertAdjacentHTML('beforeend', '<div class="hint mhead">Color mixer</div>');
    const mixHost = document.createElement('div'); host.append(mixHost);
    const arr = k => () => m.adj[k] || (m.adj[k] = new Array(8).fill(0));
    mixerUI(mixHost, { H: arr('mixH'), S: arr('mixS'), L: arr('mixL') }, 'mask', MIXUI.mask, () => rebuildMasks());
  }
  // the 1.11 multipliers, only where an old edit set them
  if (m.adj.nr !== 1 || m.adj.sharp !== 1) {
    host.insertAdjacentHTML('beforeend', '<div class="hint mhead">From an older version</div>');
    sl(host, 'nr', 'Denoise ×', 0, 2, .05, 1, 'f2', A_, 'mask');
    sl(host, 'sharp', 'Sharpen ×', 0, 2, .05, 1, 'f2', A_, 'mask');
  }
}

/* ---------- on the photo ---------- */
function drawMaskOverlay(g, V) {
  const im = IM(), m = selMask(), c = selComp();
  if (!im || !m || !c || !A.showMask) return;
  const G = V.G || geom(im.s, im.w, im.h);
  const scr = p => { const f = compToFrame(c, im, G, p); return img2screen(V, f[0], f[1]); };
  const dot = (x, y, f) => {
    g.beginPath(); g.arc(x, y, f ? 7 : 5, 0, 6.2832);
    g.fillStyle = f ? '#e9a23b' : 'rgba(20,26,33,.85)'; g.strokeStyle = '#e9a23b'; g.lineWidth = 1.5; g.fill(); g.stroke();
  };
  g.strokeStyle = '#e9a23b'; g.lineWidth = 1.4;
  const p = c.p;
  if (c.tool === 'linear') {
    const a = scr([p.x0, p.y0]), b = scr([p.x1, p.y1]);
    g.setLineDash([5, 4]); g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke(); g.setLineDash([]);
    const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) || 1, nx = -dy / L * 2000, ny = dx / L * 2000;
    g.strokeStyle = 'rgba(233,162,59,.5)';
    [a, b].forEach(q => { g.beginPath(); g.moveTo(q[0] - nx, q[1] - ny); g.lineTo(q[0] + nx, q[1] + ny); g.stroke(); });
    dot(a[0], a[1], true); dot(b[0], b[1], true);
  } else if (c.tool === 'radial') {
    // traced through the geometry, so it sits right on a rotated or straightened photo
    const ring = k => {
      const asp = c.space === 'frame' ? G.outW / G.outH : im.w / im.h;
      const ang = (p.ang || 0) * Math.PI / 180, ca = Math.cos(ang), sa = Math.sin(ang);
      g.beginPath();
      for (let t = 0; t <= 64; t++) {
        const th = t / 64 * 6.2832;
        const ex = Math.cos(th) * p.rx * asp * k, ey = Math.sin(th) * p.ry * k;
        const x = p.cx + (ex * ca - ey * sa) / asp, y = p.cy + (ex * sa + ey * ca);
        const q = scr([x, y]);
        if (t === 0) g.moveTo(q[0], q[1]); else g.lineTo(q[0], q[1]);
      }
      g.stroke();
    };
    ring(1);
    g.setLineDash([4, 4]); g.strokeStyle = 'rgba(233,162,59,.4)';
    ring(1 - clamp((p.feather === undefined ? 50 : p.feather) / 100, .02, 1)); g.setLineDash([]);
    const ctr = scr([p.cx, p.cy]); dot(ctr[0], ctr[1], true);
  }
  if (typeof drawMaskOverlayMore === 'function') drawMaskOverlayMore(g, V, m, c, scr);
}

/* returns true when the press belongs to the mask tools */
function maskPointerDown(e, V, f) {
  if (typeof aiPointerDown === 'function' && aiPointerDown(e, V, f)) return true;   // picking a new object
  const m = selMask(), c = selComp();
  if (!m || !c || e.button !== 0) return false;
  if (e.shiftKey && !['radial', 'color', 'ai.object'].includes(c.tool)) return false;   // Shift-drag pans
  const im = IM(), G = V.G || geom(im.s, im.w, im.h);
  if (typeof maskPointerDownMore === 'function' && maskPointerDownMore(e, V, f, m, c)) return true;
  if (c.tool === 'bitmap') {
    A.painting = true; paintBitmap(c, f, e.altKey); requestRender(false);
    A.drag = { kind: 'paint', c, erase: e.altKey }; return true;
  }
  if (c.tool !== 'linear' && c.tool !== 'radial') return false;
  const near = (pt) => { const a = img2screen(V, ...compToFrame(c, im, G, pt)), b = img2screen(V, f[0], f[1]); return Math.hypot(a[0] - b[0], a[1] - b[1]) < 16; };
  const pt = frameToComp(c, im, G, f), p = c.p;
  if (c.tool === 'linear') {
    if (near([p.x0, p.y0])) { A.drag = { kind: 'lin0', c }; return true; }
    if (near([p.x1, p.y1])) { A.drag = { kind: 'lin1', c }; return true; }
    A.drag = { kind: 'linmove', c, o: pt, g: { ...p } }; return true;
  }
  if (near([p.cx, p.cy])) { A.drag = { kind: 'radmove', c, o: pt, g: { ...p } }; return true; }
  A.drag = { kind: 'radsize', c, o: pt, g: { ...p } }; return true;
}

function maskPointerMove(e, V, f) {
  const d = A.drag; if (!d || !d.c) return false;
  const im = IM(), G = V.G || geom(im.s, im.w, im.h), c = d.c, p = c.p;
  if (d.kind === 'paint') { paintBitmap(c, f, d.erase); requestRender(false); return true; }
  if (typeof maskPointerMoveMore === 'function' && maskPointerMoveMore(e, V, f, d)) return true;
  const pt = frameToComp(c, im, G, f);
  if (d.kind === 'lin0') { p.x0 = pt[0]; p.y0 = pt[1]; }
  else if (d.kind === 'lin1') { p.x1 = pt[0]; p.y1 = pt[1]; }
  else if (d.kind === 'linmove') { const dx = pt[0] - d.o[0], dy = pt[1] - d.o[1]; p.x0 = d.g.x0 + dx; p.y0 = d.g.y0 + dy; p.x1 = d.g.x1 + dx; p.y1 = d.g.y1 + dy; }
  else if (d.kind === 'radmove') { p.cx = d.g.cx + pt[0] - d.o[0]; p.cy = d.g.cy + pt[1] - d.o[1]; }
  else if (d.kind === 'radsize') {
    // in the component's pixel space, undoing its rotation
    const asp = c.space === 'frame' ? G.outW / G.outH : im.w / im.h;
    const ang = (p.ang || 0) * Math.PI / 180;
    const dx = (pt[0] - p.cx) * asp, dy = pt[1] - p.cy;
    const qx = dx * Math.cos(ang) + dy * Math.sin(ang), qy = -dx * Math.sin(ang) + dy * Math.cos(ang);
    p.rx = Math.max(.005, Math.abs(qx) / asp); p.ry = Math.max(.005, Math.abs(qy));
    if (e.shiftKey) p.ry = p.rx * asp;
  } else return false;
  requestRender(false);
  return true;
}

/* [ and ] size the brush */
function maskBrushResize(bigger) {
  const c = selComp(); if (!c || (c.tool !== 'bitmap' && c.tool !== 'brush')) return false;
  const o = c.tool === 'brush' ? (c.p.brush = c.p.brush || { size: 10 }) : c.p;
  o.size = clamp((o.size || 12) * (bigger ? 1.25 : .8), .3, 60);
  rebuildMasks(); drawOverlay();
  return true;
}
