/* ============================================================
   brushgpu.js — the vector brush
   ------------------------------------------------------------
   A brush component keeps its strokes as data, never pixels:
     stroke = { id, r, feather, flow, density, erase, auto, d }
       r        dab radius, as a fraction of the photo's long edge
       feather  0..100   soft edge of each dab
       flow     1..100   how much one dab adds (paint builds up)
       density  1..100   the most a stroke can reach
       erase    removes instead of adds
       auto     Auto Mask: a dab only paints pixels that look like
                the pixel under its centre, so it stops at edges
       d        dab centres in the photo's coordinates, as Uint16
                pairs in base64 (compact in the edit record)
   So strokes undo one at a time, follow the photo through crops,
   and are redrawn at whatever size is being developed.

   Rendering: per stroke, dabs are drawn as instanced quads with
   "over" blending (flow builds up), capped at the stroke's density
   and merged into the brush coverage (or cut from it, to erase).
   While painting, everything but the stroke in progress is kept
   from the last frame, so a long session stays fast.
   ============================================================ */
'use strict';

const BRUSHGPU = { ok: false, prog: {}, vao: null, inst: null, cache: new Map(), pts: new Map() };

const VS_DAB = `#version 300 es
layout(location=0) in vec2 corner;
layout(location=1) in vec2 dab;
uniform vec2 uSrcSize, uOutSize, uCenter, uVS, uVO;
uniform mat2 uF;
uniform float uR;
out vec2 lc; out vec2 suv; flat out vec2 cuv;
void main(){
  vec2 sp = dab*uSrcSize + corner*uR;
  vec2 q = uF*(sp - uCenter);
  vec2 iuv = q/uOutSize + 0.5;
  vec2 r = (iuv - uVO)/uVS + 0.5;
  lc = corner; suv = sp/uSrcSize; cuv = dab;
  gl_Position = vec4(r*2.-1., 0., 1.);
}`;

const FS_DAB = `#version 300 es
${'${COMMON}'}
uniform sampler2D uSrc;
uniform float uHard, uFlow, uAuto, uSrcLinear;
in vec2 lc; in vec2 suv; flat in vec2 cuv;
out vec4 o;
vec3 srcD(vec2 p){
  vec3 c = texture(uSrc, p).rgb;
  return uSrcLinear>0.5 ? clamp(l2s(max(c,0.)),0.,1.) : clamp(c,0.,1.);
}
void main(){
  float d = length(lc);
  if(d>1.) discard;
  float a = 1. - smoothstep(uHard, 1., d);
  a *= uFlow;
  if(uAuto>0.5){
    // Auto Mask: only where this pixel looks like the one under the dab's centre
    vec3 c0 = srcD(cuv), c1 = srcD(suv);
    vec3 dd = c1 - c0;
    float dist = length(dd*vec3(1.0,1.25,0.8));
    a *= 1. - smoothstep(0.07, 0.17, dist);
  }
  o = vec4(a,0.,0.,a);
}`;

/* acc (brush so far) with one finished stroke merged in */
const FS_BMERGE = `#version 300 es
precision highp float; precision highp sampler2D;
uniform sampler2D uAcc, uStroke; uniform float uDensity, uErase, uFirst;
in vec2 v; out vec4 o;
void main(){
  float a = uFirst>0.5 ? 0. : texture(uAcc, v).r;
  float s = min(texture(uStroke, v).r, uDensity);
  float r = uErase>0.5 ? a*(1.-s) : a + (1.-a)*s;
  o = vec4(r,0.,0.,1.);
}`;

function brushInit() {
  try {
    BRUSHGPU.prog.dab = compile(VS_DAB, FS_DAB.replace('${COMMON}', COMMON));
    BRUSHGPU.prog.merge = compile(VS, FS_BMERGE);
    BRUSHGPU.vao = gl.createVertexArray();
    gl.bindVertexArray(BRUSHGPU.vao);
    const q = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, q);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    BRUSHGPU.inst = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, BRUSHGPU.inst);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(1, 1);
    gl.bindVertexArray(GLQ);
    BRUSHGPU.ok = true;
  } catch (e) { console.error('vector brush unavailable', e); BRUSHGPU.ok = false; }
}

/* ---------- dab data ---------- */
function encodeDabs(pts) {
  const u = new Uint16Array(pts.length);
  for (let i = 0; i < pts.length; i++) u[i] = Math.max(0, Math.min(65535, Math.round(pts[i] * 32768 + 16384)));
  let s = '';
  const b = new Uint8Array(u.buffer);
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
  return btoa(s);
}
/* centres are stored with headroom (-0.5..1.5) so dabs just off the photo still count */
function decodeDabs(d) {
  if (!d) return new Float32Array(0);
  const bin = atob(d), b = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i);
  const u = new Uint16Array(b.buffer, 0, b.length >> 1), f = new Float32Array(u.length);
  for (let i = 0; i < u.length; i++) f[i] = (u[i] - 16384) / 32768;
  return f;
}
/* the live points of a stroke (while painting it), else decoded and cached */
function strokePoints(st) {
  const live = BRUSHGPU.pts.get(st.id);
  if (live && (live.d === st.d || live.live)) return live.f;
  const f = decodeDabs(st.d);
  BRUSHGPU.pts.set(st.id, { d: st.d, f });
  return f;
}

/* ---------- rendering ---------- */
function drawStrokeDabs(im, st, vw, vh, VS_, VO_, G, srcTex) {
  const pts = strokePoints(st);
  const n = pts.length >> 1;
  if (!n) return;
  const u = use(BRUSHGPU.prog.dab);
  const F = geomFwd(G);
  gl.uniform2f(u.uSrcSize, im.w, im.h);
  gl.uniform2f(u.uOutSize, G.outW, G.outH);
  gl.uniform2f(u.uCenter, G.cx, G.cy);
  gl.uniform2f(u.uVS, VS_[0], VS_[1]); gl.uniform2f(u.uVO, VO_[0], VO_[1]);
  gl.uniformMatrix2fv(u.uF, false, new Float32Array([F[0], F[2], F[1], F[3]]));
  gl.uniform1f(u.uR, Math.max(0.5, st.r * Math.max(im.w, im.h)));
  gl.uniform1f(u.uHard, 1 - Math.max(0.02, Math.min(1, (st.feather === undefined ? 50 : st.feather) / 100)));
  gl.uniform1f(u.uFlow, Math.max(0.01, (st.flow === undefined ? 100 : st.flow) / 100));
  gl.uniform1f(u.uAuto, st.auto ? 1 : 0);
  gl.uniform1f(u.uSrcLinear, im.linear ? 1 : 0);
  gl.uniform1i(u.uSrc, tex(0, srcTex));
  gl.bindVertexArray(BRUSHGPU.vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, BRUSHGPU.inst);
  gl.bufferData(gl.ARRAY_BUFFER, pts, gl.STREAM_DRAW);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, n);
  gl.disable(gl.BLEND);
  gl.bindVertexArray(GLQ);
}

/* coverage of a brush component at this render size; called by renderMasks */
function renderBrushComp(im, c, vw, vh, VS_, VO_, G, P, srcTex) {
  if (!BRUSHGPU.ok) return null;
  const strokes = (c.p && c.p.strokes) || [];
  const tag = P + 'br';
  const a = fbo(tag + 'A', vw, vh, true), b = fbo(tag + 'B', vw, vh, true), st = fbo(tag + 'S', vw, vh, true);
  const view = [vw, vh, VS_.join(), VO_.join(), JSON.stringify([im.s.crop, im.s.rot90, im.s.flipH, im.s.flipV, im.s.straighten]), im.w, im.h].join('|');
  // everything but the last stroke, kept from the previous frame while you paint
  const keyOf = k => view + '|' + strokes.slice(0, k).map(s => s.id + ':' + (s.d ? s.d.length : 0) + ':' + (s.erase ? 1 : 0) + ':' + s.density).join(',');
  const cacheKey = c.id + '|' + P;
  const hit = BRUSHGPU.cache.get(cacheKey);
  let start = 0, cur = a, other = b;
  if (strokes.length > 1 && hit && hit.key === keyOf(strokes.length - 1) && hit.fbo && FBO[hit.name] === hit.fbo) {
    start = strokes.length - 1;
    // copy the cached prefix into the working target
    const um = use(BRUSHGPU.prog.merge);
    bindTarget(cur);
    gl.uniform1i(um.uAcc, tex(0, hit.fbo.tex)); gl.uniform1i(um.uStroke, tex(1, emptyTex()));
    gl.uniform1f(um.uDensity, 0); gl.uniform1f(um.uErase, 0); gl.uniform1f(um.uFirst, 0);
    draw();
  } else {
    bindTarget(cur); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
  }
  for (let k = start; k < strokes.length; k++) {
    const s = strokes[k];
    if (k === strokes.length - 1 && strokes.length > 1) {
      // remember the prefix for the next frame of this stroke
      const pn = tag + 'P' + c.id.slice(-6);
      const pf = fbo(pn, vw, vh, true);
      const um = use(BRUSHGPU.prog.merge);
      bindTarget(pf);
      gl.uniform1i(um.uAcc, tex(0, cur.tex)); gl.uniform1i(um.uStroke, tex(1, emptyTex()));
      gl.uniform1f(um.uDensity, 0); gl.uniform1f(um.uErase, 0); gl.uniform1f(um.uFirst, 0);
      draw();
      BRUSHGPU.cache.set(cacheKey, { key: keyOf(k), fbo: pf, name: pn });
    }
    bindTarget(st); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    drawStrokeDabs(im, s, vw, vh, VS_, VO_, G, srcTex);
    const um = use(BRUSHGPU.prog.merge);
    bindTarget(other);
    gl.uniform1i(um.uAcc, tex(0, cur.tex)); gl.uniform1i(um.uStroke, tex(1, st.tex));
    gl.uniform1f(um.uDensity, Math.max(0.01, (s.density === undefined ? 100 : s.density) / 100));
    gl.uniform1f(um.uErase, s.erase ? 1 : 0); gl.uniform1f(um.uFirst, 0);
    draw();
    [cur, other] = [other, cur];
  }
  return cur.tex;
}

/* ---------- painting ---------- */
const BRUSH = { stroke: null, last: null, cursor: null };

function brushSettings(c) {
  return Object.assign({ size: 10, feather: 60, flow: 60, density: 100, auto: false, erase: false }, c.p.brush || {});
}

/* start a stroke at frame position f */
function brushBegin(c, f, erase) {
  const im = IM(), G = geom(im.s, im.w, im.h);
  const bs = brushSettings(c);
  const zoom = Math.sqrt(Math.abs(geomFwd(G)[0] * geomFwd(G)[3] - geomFwd(G)[1] * geomFwd(G)[2])) || 1;
  // size: % of the frame's long edge, stored as a fraction of the photo's long edge
  const r = (bs.size / 100) * Math.max(G.outW, G.outH) / zoom / Math.max(im.w, im.h);
  const st = { id: idc(), r, feather: bs.feather, flow: bs.flow, density: bs.density, erase: !!(erase || bs.erase), auto: !!bs.auto, d: '' };
  c.p.strokes = c.p.strokes || [];
  c.p.strokes.push(st);
  BRUSH.stroke = { c, st, pts: [], G, im };
  BRUSHGPU.pts.set(st.id, { live: true, f: new Float32Array(0) });
  brushTo(f, true);
}

/* add dabs from the last point to f, spaced at a fifth of the radius */
function brushTo(f, first) {
  const B = BRUSH.stroke; if (!B) return;
  const p = frame2src(B.G, B.im, f);
  const st = B.st, im = B.im;
  const spacing = Math.max(1e-5, st.r * 0.2 * Math.max(im.w, im.h));
  const add = (x, y) => B.pts.push(x, y);
  if (first || !BRUSH.last) add(p[0], p[1]);
  else {
    const [lx, ly] = BRUSH.last;
    const dx = (p[0] - lx) * im.w, dy = (p[1] - ly) * im.h, L = Math.hypot(dx, dy);
    if (L < spacing) return;
    const n = Math.floor(L / spacing);
    for (let k = 1; k <= n; k++) add(lx + (p[0] - lx) * k * spacing / L, ly + (p[1] - ly) * k * spacing / L);
    BRUSH.last = [lx + (p[0] - lx) * n * spacing / L, ly + (p[1] - ly) * n * spacing / L];
    BRUSHGPU.pts.set(st.id, { live: true, f: new Float32Array(B.pts) });
    B.c.p.v = (B.c.p.v || 0) + 1;                       // a new shape: redraw this mask
    return;
  }
  BRUSH.last = p;
  BRUSHGPU.pts.set(st.id, { live: true, f: new Float32Array(B.pts) });
  B.c.p.v = (B.c.p.v || 0) + 1;
}

function brushEnd() {
  const B = BRUSH.stroke; if (!B) return;
  B.st.d = encodeDabs(B.pts);
  BRUSHGPU.pts.set(B.st.id, { d: B.st.d, f: new Float32Array(B.pts) });
  if (!B.pts.length) B.c.p.strokes.pop();
  BRUSH.stroke = null; BRUSH.last = null;
}

/* ---------- hooks into maskui.js ---------- */
function maskPointerDownMore(e, V, f, m, c) {
  if (c.tool !== 'brush') return false;
  brushBegin(c, f, e.altKey);
  A.painting = true;
  A.drag = { kind: 'brush', c };
  requestRender(false);
  return true;
}
function maskPointerMoveMore(e, V, f, d) {
  if (d.kind !== 'brush') return false;
  brushTo(f);
  BRUSH.cursor = [e.clientX, e.clientY];
  requestRender(false);
  return true;
}
function brushPointerUp() {
  if (BRUSH.stroke) { brushEnd(); requestRender(true); }
}

function drawMaskOverlayMore(g, V, m, c, scr) {
  if (c.tool !== 'brush' || !BRUSH.cursor) return;
  const im = IM(), G = V.G || geom(im.s, im.w, im.h);
  const bs = brushSettings(c);
  const st = $('#stage').getBoundingClientRect();
  const rpx = (bs.size / 100) * Math.max(G.outW, G.outH) * (V.cssW / (V.VS[0] * G.outW));
  const x = BRUSH.cursor[0] - st.left, y = BRUSH.cursor[1] - st.top;
  g.save();
  g.strokeStyle = 'rgba(10,14,18,.7)'; g.lineWidth = 3;
  g.beginPath(); g.arc(x, y, rpx, 0, 6.2832); g.stroke();
  g.strokeStyle = bs.erase || BRUSH.alt ? '#ef6b5b' : '#e9a23b'; g.lineWidth = 1.2; g.stroke();
  const inner = rpx * (1 - Math.max(.02, bs.feather / 100));
  g.setLineDash([3, 3]); g.strokeStyle = 'rgba(233,162,59,.45)';
  g.beginPath(); g.arc(x, y, inner, 0, 6.2832); g.stroke();
  if (bs.auto) { g.setLineDash([]); g.fillStyle = '#e9a23b'; g.fillRect(x - 1, y - 1, 3, 3); }
  g.restore();
}

function buildBrushControls(host, m, c) {
  c.p.brush = brushSettings(c);
  const B_ = () => c.p.brush;
  sl(host, 'size', 'Size', 0.3, 60, .1, 10, 'f2', B_, 'mask');
  sl(host, 'feather', 'Feather', 0, 100, 1, 60, 'int', B_, 'mask');
  sl(host, 'flow', 'Flow', 1, 100, 1, 60, 'int', B_, 'mask');
  sl(host, 'density', 'Density', 1, 100, 1, 100, 'int', B_, 'mask');
  const g = document.createElement('div'); g.className = 'grp'; host.append(g);
  const chip = (label, key, title) => {
    const x = document.createElement('div'); x.className = 'chip' + (c.p.brush[key] ? ' on' : ''); x.textContent = label; x.title = title;
    x.onclick = () => { c.p.brush[key] = !c.p.brush[key]; x.classList.toggle('on', c.p.brush[key]); drawOverlay(); };
    g.append(x);
  };
  chip('Auto Mask', 'auto', 'Paint only where the colour matches the pixel under the brush centre, so the stroke stops at edges');
  chip('Erase', 'erase', 'Strokes remove instead of add (or hold Alt)');
  const und = document.createElement('div'); und.className = 'chip'; und.textContent = 'Undo stroke';
  und.onclick = () => { if ((c.p.strokes || []).length) { c.p.strokes.pop(); rebuildMasks(); requestRender(true); } };
  g.append(und);
  const clr = document.createElement('div'); clr.className = 'chip'; clr.textContent = 'Clear';
  clr.onclick = () => { c.p.strokes = []; rebuildMasks(); requestRender(true); };
  g.append(clr);
  host.insertAdjacentHTML('beforeend', `<div class="hint">${(c.p.strokes || []).length} stroke${(c.p.strokes || []).length === 1 ? '' : 's'}. Paint on the photo; hold <b>Alt</b> to erase, <b>[</b> / <b>]</b> to resize. Flow builds up within a stroke; Density caps it.</div>`);
}

document.addEventListener('DOMContentLoaded', () => {
  const stage = document.getElementById('stage');
  // the brush outline follows the pointer
  stage.addEventListener('pointermove', e => {
    const c = typeof selComp === 'function' && A.cur >= 0 ? selComp() : null;
    if (!c || c.tool !== 'brush' || !A.showMask) { if (BRUSH.cursor) { BRUSH.cursor = null; drawOverlay(); } return; }
    BRUSH.cursor = [e.clientX, e.clientY]; BRUSH.alt = e.altKey;
    if (!A.drag) drawOverlay();
  });
  stage.addEventListener('pointerleave', () => { BRUSH.cursor = null; drawOverlay(); });
});
