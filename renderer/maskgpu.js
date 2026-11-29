/* ============================================================
   maskgpu.js — masks as textures
   ------------------------------------------------------------
   Each mask is rendered into one layer of a texture array, at the
   size of the frame being developed (the view, a drag preview or
   a full export). One pass per component reads the coverage so
   far and writes it combined with the component's own; then the
   result is feathered, given an edge and inverted into its layer.
   The developer pass (FS_FINAL) only samples the layers.

   A layer is redrawn only when something that shapes it changes:
   its components, feather, edge or invert, the masks it borrows
   from, the view, the crop, or the paint in a bitmap. Changing a
   mask's adjustments or Amount never redraws it, so those sliders
   stay as cheap as the global ones.
   ============================================================ */
'use strict';

const MGPU = { ok: false, prog: {}, sets: {}, bitmapTex: new WeakMap() };

const FS_MCOMP = `#version 300 es
${'${COMMON}'}
precision highp sampler2DArray;
uniform sampler2D uAcc, uSrc, uBitmap, uBase, uRT;
uniform sampler2DArray uMasks;
uniform vec2 uSrcSize, uOutSize, uCenter, uVS, uVO, uPX;
uniform mat2 uM;
uniform float uSrcLinear, uInv, uRefAmt, uScale;
uniform int uTool, uOp, uFirst, uSpace, uRefLayer, uRefFrom, uDepthRT;
uniform vec4 uP0, uP1, uP2;
uniform vec3 uSamp[5]; uniform int uSampN;
in vec2 v; out vec4 o;

vec3 srcLinear(vec2 suv){
  vec3 c = texture(uSrc, suv).rgb;
  return uSrcLinear>0.5 ? max(c,0.) : s2l(clamp(c,0.,1.));
}

float cover(vec2 iuv, vec2 suv){
  vec2 P = uSpace==1 ? suv : iuv;
  if(uTool==1){                                   // linear gradient
    vec2 a = uP0.xy*uPX, b = uP0.zw*uPX, d = b-a;
    float l2 = max(dot(d,d), 1e-9);
    return smoothstep(0.,1.,clamp(dot(P*uPX-a, d)/l2, 0., 1.));
  }
  if(uTool==2){                                   // radial gradient
    vec2 p = (P-uP0.xy)*uPX;
    float ca = cos(uP1.x), sa = sin(uP1.x);
    vec2 q = vec2(p.x*ca+p.y*sa, -p.x*sa+p.y*ca);
    float d = length(q/max(uP0.zw*uPX, vec2(1e-4)));
    float f = clamp(uP1.y, 0.02, 1.);
    return 1.-smoothstep(1.-f, 1., d);
  }
  if(uTool==3 || uTool==4){                       // luminance / colour range
    vec3 lin = uRefFrom==1 ? max(texture(uBase, v).rgb,0.) : srcLinear(suv);
    if(uTool==3){
      float L = l2s(vec3(luma(lin))).r;
      float f = max(uP0.z, 0.004);
      return smoothstep(uP0.x-f, uP0.x+f, L)*(1.-smoothstep(uP0.y-f, uP0.y+f, L));
    }
    vec3 dsp = clamp(l2s(lin),0.,1.);
    if(uSampN>0){
      // sampled colours: the nearest sample decides, in a perceptual-ish space
      vec3 hs = rgb2hsv(dsp);
      float best = 1e9;
      for(int i=0;i<5;i++){
        if(i>=uSampN) break;
        vec3 sm = uSamp[i];
        float dh = abs(hs.x-sm.x); dh = min(dh, 1.-dh);
        float ds = hs.y-sm.y, dv = hs.z-sm.z;
        // hue counts for less where there is little colour to have a hue
        float hw = smoothstep(0.04, 0.25, min(hs.y, sm.y));
        best = min(best, sqrt((dh*3.2*hw)*(dh*3.2*hw) + ds*ds*1.2 + dv*dv*0.5));
      }
      float r = mix(0.05, 0.45, uP1.x);           // Refine 0..1: tight .. loose
      return 1.-smoothstep(r*0.55, r, best);
    }
    vec3 hs = rgb2hsv(dsp);
    float dh = abs(hs.x*360.-uP0.x); dh = min(dh, 360.-dh);
    return (1.-smoothstep(uP0.y*0.55, uP0.y, dh))*smoothstep(uP0.z*0.4, uP0.z, hs.y);
  }
  if(uTool==5) return texture(uBitmap, P).a;      // painted / AI bitmap
  if(uTool==6) return texture(uMasks, vec3(v, float(uRefLayer))).r*uRefAmt;   // another mask
  if(uTool==7) return texture(uRT, v).r;          // vector brush or AI map, drawn into a render target
  if(uTool==8){                                   // depth range (1 = near)
    // the map is bright near; the range runs near (0) to far (1). Refined (aigpu.js) when it can be.
    float dp = 1. - (uDepthRT==1 ? texture(uRT, v).r : texture(uBitmap, P).r);
    float f = max(uP0.z, 0.004);
    return smoothstep(uP0.x-f, uP0.x+f, dp)*(1.-smoothstep(uP0.y-f, uP0.y+f, dp));
  }
  return 0.;
}

void main(){
  vec2 iuv = (v-0.5)*uVS + uVO;
  vec2 sp = uCenter + uM*((iuv-0.5)*uOutSize);
  vec2 suv = sp/uSrcSize;
  float c = clamp(cover(iuv, suv), 0., 1.);
  // outside the photo there is nothing to select
  if(uSpace==1 && (suv.x<0. || suv.y<0. || suv.x>1. || suv.y>1.) && uTool!=6) c = 0.;
  if(uInv>0.5) c = 1.-c;
  c *= uScale;
  float a = uFirst==1 ? 0. : texture(uAcc, v).r;
  float r = uOp==0 ? (uFirst==1 ? c : max(a,c)) : uOp==1 ? a*(1.-c) : a*c;
  o = vec4(r,0.,0.,1.);
}`;

/* separable blur of channel r (feather / soft edge) */
const FS_MBLUR = `#version 300 es
precision highp float; precision highp sampler2D;
uniform sampler2D uTex; uniform vec2 uDir; uniform float uSigma;
in vec2 v; out vec4 o;
void main(){
  float s = max(uSigma, 0.3);
  int R = int(min(ceil(s*2.5), 48.));
  float acc = 0., ws = 0.;
  for(int i=-48;i<=48;i++){
    if(i<-R || i>R) continue;
    float w = exp(-0.5*float(i*i)/(s*s));
    acc += w*texture(uTex, v + uDir*float(i)).r; ws += w;
  }
  o = vec4(acc/ws,0.,0.,1.);
}`;

/* into the mask's layer: edge, invert */
const FS_MSTORE = `#version 300 es
precision highp float; precision highp sampler2D;
uniform sampler2D uTex; uniform float uEdge, uInv;
in vec2 v; out vec4 o;
void main(){
  float w = clamp(texture(uTex, v).r, 0., 1.);
  if(uEdge>0.){ float h = 0.5*(1.-uEdge*0.96); w = smoothstep(0.5-h, 0.5+h, w); }
  if(uInv>0.5) w = 1.-w;
  o = vec4(w,0.,0.,1.);
}`;

const TOOL_ID = { linear: 1, radial: 2, lum: 3, color: 4, bitmap: 5, 'ai.subject': 5, 'ai.background': 5, 'ai.sky': 5, 'ai.object': 5, 'ai.person': 5, 'ai.landscape': 5, ref: 6, brush: 7, depth: 8 };
const OP_ID = { add: 0, sub: 1, inter: 2 };

function maskGpuInit() {
  try {
    const C = s => s.replace('${COMMON}', COMMON);
    MGPU.prog.comp = compile(VS, C(FS_MCOMP));
    MGPU.prog.blur = compile(VS, FS_MBLUR);
    MGPU.prog.store = compile(VS, FS_MSTORE);
    MGPU.ok = true;
  } catch (e) { console.error('mask pipeline unavailable', e); MGPU.ok = false; }
}

/* the texture array for one kind of render (view, drag, export) */
function maskSet(P, w, h, layers) {
  let S_ = MGPU.sets[P];
  layers = Math.max(1, layers);
  if (S_ && S_.w === w && S_.h === h && S_.layers >= layers) return S_;
  if (S_) { gl.deleteTexture(S_.tex); gl.deleteFramebuffer(S_.fb); }
  const tx = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D_ARRAY, tx);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.R8, w, h, layers);
  S_ = MGPU.sets[P] = { tex: tx, fb: gl.createFramebuffer(), w, h, layers, keys: [] };
  return S_;
}
function maskSetFree(P) {
  const S_ = MGPU.sets[P]; if (!S_) return;
  gl.deleteTexture(S_.tex); gl.deleteFramebuffer(S_.fb); delete MGPU.sets[P];
}

/* a painted or AI bitmap as a texture, re-uploaded when its paint changes */
function bitmapTexture(im, key) {
  const b = im.bitmaps && im.bitmaps[key];
  if (!b || !b.canvas) return null;
  let map = MGPU.bitmapTex.get(im);
  if (!map) { map = new Map(); MGPU.bitmapTex.set(im, map); }
  let t = map.get(key);
  if (t && t.ver === b.ver && t.canvas === b.canvas) return t.tex;
  if (!t) {
    const tx = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tx);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    t = { tex: tx };
    map.set(key, t);
  }
  gl.bindTexture(gl.TEXTURE_2D, t.tex);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, b.canvas);
  t.ver = b.ver; t.canvas = b.canvas;
  return t.tex;
}
function freeBitmapTextures(im) {
  const map = MGPU.bitmapTex.get(im); if (!map) return;
  for (const t of map.values()) gl.deleteTexture(t.tex);
  MGPU.bitmapTex.delete(im);
}

let _emptyTex = null;
function emptyTex() {
  if (_emptyTex) return _emptyTex;
  _emptyTex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, _emptyTex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 0]));
  return _emptyTex;
}

/* Renders every mask of s into the set for P. base: the developed base texture,
   read by range masks made before 1.12 (they followed the edits then). */
function renderMasks(im, s, vw, vh, VS_, VO_, G, P, baseTex, srcTex) {
  const masks = s.masks || [];
  if (!MGPU.ok || !masks.length) return { tex: null, count: 0 };
  const set = maskSet(P, vw, vh, masks.length);
  const { order, cut } = MASKMODEL.maskOrder(masks);
  const index = new Map(masks.map((m, i) => [m.id, i]));
  const Lt = Math.max(vw / VS_[0], vh / VS_[1]);
  const view = [vw, vh, VS_[0].toFixed(6), VS_[1].toFixed(6), VO_[0].toFixed(6), VO_[1].toFixed(6),
    JSON.stringify([s.crop, s.rot90, s.flipH, s.flipV, s.straighten]), im.w, im.h].join('|');
  // range masks from before 1.12 read the developed image, so they follow global edits
  const devKey = JSON.stringify([s.temp, s.tint, s.exposure, s.contrast, s.highlights, s.shadows, s.whites, s.blacks, s.dehaze, s.clarity]);
  const keyOf = new Map();
  const acc = [fbo(P + 'mA', vw, vh, true), fbo(P + 'mB', vw, vh, true)];
  let any = false;

  for (const m of order) {
    const i = index.get(m.id);
    const parts = [MASKMODEL.shapeKey(m), view, im.tex ? (im.tex.__id || (im.tex.__id = Math.random())) : 0];
    for (const c of m.comps) {
      if (c.p && c.p.key && im.bitmaps && im.bitmaps[c.p.key]) parts.push(c.p.key + ':' + im.bitmaps[c.p.key].ver);
      if (c.tool === 'ref') {
        const r = masks[index.get(c.p.mask)];
        parts.push(r ? keyOf.get(r.id) + ':' + (c.p.useAmount ? r.amount : '') : 'none');
      }
      if ((c.tool === 'lum' || c.tool === 'color') && c.space === 'frame') parts.push(devKey);
    }
    const key = parts.join('#');
    keyOf.set(m.id, key);
    if (set.keys[i] === key) continue;
    set.keys[i] = key;
    any = true;

    // components, ping-ponging between two scratch targets
    let src = 0, first = true;
    const u = use(MGPU.prog.comp);
    gl.uniform2f(u.uSrcSize, im.w, im.h);
    gl.uniform2f(u.uOutSize, G.outW, G.outH);
    gl.uniform2f(u.uCenter, G.cx, G.cy);
    gl.uniformMatrix2fv(u.uM, false, new Float32Array([G.inv[0], G.inv[2], G.inv[1], G.inv[3]]));
    gl.uniform2f(u.uVS, VS_[0], VS_[1]); gl.uniform2f(u.uVO, VO_[0], VO_[1]);
    gl.uniform1f(u.uSrcLinear, im.linear ? 1 : 0);
    gl.uniform1i(u.uSrc, tex(1, srcTex || im.tex));
    gl.uniform1i(u.uBase, tex(2, baseTex || emptyTex()));
    gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_2D_ARRAY, set.tex); gl.uniform1i(u.uMasks, 4);
    gl.uniform1i(u.uRT, tex(5, emptyTex()));
    const comps = m.comps.filter(c => !cut.has(c.id));
    if (!comps.length) {
      bindTarget(acc[0]); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    }
    for (const c0 of comps) {
      // a reference to "the other mask's own shape" draws that mask's first
      // component here, scaled by its Amount (how 1.x combined masks)
      let c = c0, scale = 1;
      if (c0.tool === 'ref' && c0.p && c0.p.primary) {
        const r = masks[index.get(c0.p.mask)];
        const first = r && r.comps && r.comps[0];
        if (first && first.tool !== 'ref') {
          c = Object.assign({}, first, { op: c0.op, invert: !!first.invert !== !!c0.invert });
          scale = c0.p.useAmount ? (r.amount === undefined ? 100 : r.amount) / 100 : 1;
        }
      }
      let tid = TOOL_ID[c.tool] || 0;
      // a vector brush or an AI map is drawn first, into its own target (brushgpu.js, aigpu.js)
      let rt = null, depthRT = 0;
      if (c.tool === 'brush' && typeof renderBrushComp === 'function') rt = renderBrushComp(im, c, vw, vh, VS_, VO_, G, P, srcTex || im.tex);
      const isAI = c.tool.startsWith('ai.');
      if ((isAI || c.tool === 'depth') && typeof renderAIComp === 'function' && AIGPU.ok) {
        rt = renderAIComp(im, c, vw, vh, VS_, VO_, G, P, srcTex || im.tex);
        if (c.tool === 'depth') depthRT = rt ? 1 : 0;
      }
      if (isAI) tid = 7;                               // no map yet reads as nothing selected
      const uu = use(MGPU.prog.comp);
      bindTarget(acc[1 - src]);
      gl.uniform1i(uu.uAcc, tex(0, acc[src].tex));
      gl.uniform1i(uu.uSrc, tex(1, srcTex || im.tex));
      gl.uniform1i(uu.uBase, tex(2, baseTex || emptyTex()));
      gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_2D_ARRAY, set.tex); gl.uniform1i(uu.uMasks, 4);
      gl.uniform1i(uu.uRT, tex(5, rt || emptyTex()));
      gl.uniform1i(uu.uTool, tid);
      gl.uniform1i(uu.uDepthRT, depthRT);
      gl.uniform1i(uu.uOp, OP_ID[c.op] || 0);
      gl.uniform1i(uu.uFirst, first ? 1 : 0);
      gl.uniform1i(uu.uSpace, c.space === 'frame' ? 0 : 1);
      gl.uniform1f(uu.uInv, c.invert ? 1 : 0);
      gl.uniform1f(uu.uScale, scale);
      gl.uniform1i(uu.uRefFrom, c.space === 'frame' ? 1 : 0);
      const p = c.p || {};
      // pixel scale of the space the component lives in; a legacy linear gradient
      // measured in plain frame fractions, so it keeps doing that
      if (c.space === 'frame') {
        if (c.tool === 'linear') gl.uniform2f(uu.uPX, 1, 1); else gl.uniform2f(uu.uPX, G.outW / G.outH, 1);
      } else gl.uniform2f(uu.uPX, im.w / im.h, 1);
      let p0 = [0, 0, 0, 0], p1 = [0, 0, 0, 0];
      if (c.tool === 'linear') p0 = [p.x0, p.y0, p.x1, p.y1];
      else if (c.tool === 'radial') { p0 = [p.cx, p.cy, p.rx, p.ry]; p1 = [(p.ang || 0) * Math.PI / 180, (p.feather === undefined ? 50 : p.feather) / 100, 0, 0]; }
      else if (c.tool === 'lum' || c.tool === 'depth') p0 = [p.lo, p.hi, p.feather, 0];
      else if (c.tool === 'color') { p0 = [p.hue, p.tol, p.satMin, 0]; p1 = [(p.refine === undefined ? 50 : p.refine) / 100, 0, 0, 0]; }
      gl.uniform4f(uu.uP0, p0[0] || 0, p0[1] || 0, p0[2] || 0, p0[3] || 0);
      gl.uniform4f(uu.uP1, p1[0] || 0, p1[1] || 0, p1[2] || 0, p1[3] || 0);
      const samp = (c.tool === 'color' && Array.isArray(p.samples)) ? p.samples.slice(0, 5) : [];
      const sv = new Float32Array(15);
      samp.forEach((q, k) => sv.set([q[0], q[1], q[2]], k * 3));
      gl.uniform3fv(uu.uSamp, sv); gl.uniform1i(uu.uSampN, samp.length);
      if (c.tool === 'ref') {
        const r = index.get(p.mask);
        gl.uniform1i(uu.uRefLayer, r === undefined ? 0 : r);
        gl.uniform1f(uu.uRefAmt, r === undefined ? 0 : (p.useAmount ? (masks[r].amount === undefined ? 100 : masks[r].amount) / 100 : 1));
      }
      const bt = p.key ? bitmapTexture(im, p.key) : null;
      gl.uniform1i(uu.uBitmap, tex(3, bt || emptyTex()));
      draw();
      src = 1 - src; first = false;
    }

    // feather (and a negative edge, which softens) as a blur in frame units
    const sigma = ((m.feather || 0) / 100) * 0.035 * Lt + Math.max(0, -(m.edge || 0)) / 100 * 0.008 * Lt;
    if (sigma > 0.3) {
      const ub = use(MGPU.prog.blur);
      bindTarget(acc[1 - src]); gl.uniform1i(ub.uTex, tex(0, acc[src].tex)); gl.uniform2f(ub.uDir, 1 / vw, 0); gl.uniform1f(ub.uSigma, Math.min(sigma, 19)); draw();
      bindTarget(acc[src]); gl.uniform1i(ub.uTex, tex(0, acc[1 - src].tex)); gl.uniform2f(ub.uDir, 0, 1 / vh); gl.uniform1f(ub.uSigma, Math.min(sigma, 19)); draw();
    }
    // into the layer
    const us = use(MGPU.prog.store);
    gl.bindFramebuffer(gl.FRAMEBUFFER, set.fb);
    gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, set.tex, 0, i);
    gl.viewport(0, 0, vw, vh);
    gl.uniform1i(us.uTex, tex(0, acc[src].tex));
    gl.uniform1f(us.uEdge, Math.max(0, (m.edge || 0) / 100));
    gl.uniform1f(us.uInv, m.invert ? 1 : 0);
    draw();
  }
  MGPU.lastRedrawn = any;
  return { tex: set.tex, count: masks.length, redrawn: any };
}

/* the coverage of one mask at a point, read back (for tests and the UI) */
function readMaskAt(P, layer, x, y) {
  const S_ = MGPU.sets[P]; if (!S_) return null;
  gl.bindFramebuffer(gl.FRAMEBUFFER, S_.fb);
  gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, S_.tex, 0, layer);
  const px = new Uint8Array(4);
  gl.readPixels(Math.round(x), Math.round(y), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
  return px[0] / 255;
}
