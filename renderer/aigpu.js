/* ============================================================
   aigpu.js — AI maps refined at the size they're drawn at
   ------------------------------------------------------------
   The networks see the photo at about 1024 px, so their maps are
   soft at full size. Each AI component is drawn here first, into
   a target the size of the frame being developed (the view, or the
   full-resolution export), through a guided filter that takes its
   edges from the photo itself: the coarse map says what is selected,
   the photo says exactly where the boundary runs.

   The guide is log luminance, so the filter behaves the same on a
   dark raw as on a bright one. Its radius follows the map's own
   pixel size at this scale, so an export gets the same edge as the
   screen, only finer.

   Depth maps go through the same filter before Depth Range reads
   them, so a near/far cut follows outlines too.
   ============================================================ */
'use strict';

const AIGPU = { ok: false, prog: {} };

const FS_GF_PREP = `#version 300 es
${'${COMMON}'}
uniform sampler2D uSrc, uMap;
uniform vec2 uSrcSize, uOutSize, uCenter, uVS, uVO;
uniform mat2 uM;
uniform float uSrcLinear, uInvMap;
uniform vec4 uChan, uRect;                  // which channel; where the map sits in the source (x, y, w, h)
in vec2 v; out vec4 o;
void main(){
  vec2 iuv = (v-0.5)*uVS + uVO;
  vec2 sp = uCenter + uM*((iuv-0.5)*uOutSize);
  vec2 suv = sp/uSrcSize;
  vec3 c = texture(uSrc, suv).rgb;
  vec3 lin = uSrcLinear>0.5 ? max(c,0.) : s2l(clamp(c,0.,1.));
  float I = clamp((log2(luma(lin)+1e-4)+14.)/16., 0., 1.);
  vec2 muv = (suv - uRect.xy)/uRect.zw;
  float p = 0.;
  if(muv.x>=0. && muv.y>=0. && muv.x<=1. && muv.y<=1.) p = dot(texture(uMap, muv), uChan);
  if(uInvMap>0.5) p = 1.-p;
  if(suv.x<0. || suv.y<0. || suv.x>1. || suv.y>1.) p = 0.;
  o = vec4(I, p, I*p, I*I);
}`;

/* box mean of all four channels along one direction */
const FS_GF_BOX = `#version 300 es
precision highp float; precision highp sampler2D;
uniform sampler2D uTex; uniform vec2 uDir; uniform int uR;
in vec2 v; out vec4 o;
void main(){
  vec4 acc = vec4(0.); float n = 0.;
  for(int i=-64;i<=64;i++){
    if(i<-uR || i>uR) continue;
    acc += texture(uTex, v + uDir*float(i)); n += 1.;
  }
  o = acc/n;
}`;

const FS_GF_COEF = `#version 300 es
precision highp float; precision highp sampler2D;
uniform sampler2D uTex; uniform float uEps;
in vec2 v; out vec4 o;
void main(){
  vec4 m = texture(uTex, v);                // mean I, mean p, mean Ip, mean II
  float va = max(m.w - m.x*m.x, 0.), cv = m.z - m.x*m.y;
  float a = cv/(va + uEps);
  o = vec4(a, m.y - a*m.x, 0., 1.);
}`;

const FS_GF_OUT = `#version 300 es
precision highp float; precision highp sampler2D;
uniform sampler2D uCoef, uPrep;
in vec2 v; out vec4 o;
void main(){
  vec2 ab = texture(uCoef, v).xy;
  vec4 pr = texture(uPrep, v);
  float q = clamp(ab.x*pr.x + ab.y, 0., 1.);
  // where the map was already certain, keep it certain (no halos from the filter)
  if(pr.y > 0.985) q = max(q, pr.y); else if(pr.y < 0.015) q = min(q, pr.y + 0.02);
  o = vec4(q, 0., 0., 1.);
}`;

const FS_GF_RAW = `#version 300 es
precision highp float; precision highp sampler2D;
uniform sampler2D uPrep;
in vec2 v; out vec4 o;
void main(){ o = vec4(texture(uPrep, v).y, 0., 0., 1.); }`;

function aiGpuInit() {
  try {
    const C = s => s.replace('${COMMON}', COMMON);
    AIGPU.prog.prep = compile(VS, C(FS_GF_PREP));
    AIGPU.prog.box = compile(VS, FS_GF_BOX);
    AIGPU.prog.coef = compile(VS, FS_GF_COEF);
    AIGPU.prog.out = compile(VS, FS_GF_OUT);
    AIGPU.prog.raw = compile(VS, FS_GF_RAW);
    AIGPU.ok = true;
  } catch (e) { console.error('AI mask refinement unavailable', e); AIGPU.ok = false; }
}

/* which bitmap, channel and inversion an AI component reads */
function aiSource(c) {
  const p = c.p || {};
  if (c.tool === 'depth') return { key: 'depth', ch: 0, inv: false };
  return { key: p.key, ch: p.ch || 0, inv: c.tool === 'ai.background' };
}

/* Draws one AI (or depth) component into a target of the frame's size and
   returns its texture (r = coverage), or null when its map isn't there yet. */
function renderAIComp(im, c, vw, vh, VS_, VO_, G, P, srcTex) {
  const src = aiSource(c);
  const b = src.key && im.bitmaps && im.bitmaps[src.key];
  if (!b || !b.canvas || b.canvas.width < 2) return null;
  const mapTex = bitmapTexture(im, src.key);
  if (!mapTex) return null;
  const rect = b.rect || [0, 0, 1, 1];
  const chan = [0, 0, 0, 0]; chan[src.ch] = 1;
  const pr = AIGPU.prog;
  const prep = fbo32(P + 'gP', vw, vh), t1 = fbo32(P + 'gT', vw, vh), t2 = fbo32(P + 'gU', vw, vh);

  let u = use(pr.prep);
  bindTarget(prep);
  gl.uniform1i(u.uSrc, tex(0, srcTex || im.tex));
  gl.uniform1i(u.uMap, tex(1, mapTex));
  gl.uniform2f(u.uSrcSize, im.w, im.h);
  gl.uniform2f(u.uOutSize, G.outW, G.outH);
  gl.uniform2f(u.uCenter, G.cx, G.cy);
  gl.uniformMatrix2fv(u.uM, false, new Float32Array([G.inv[0], G.inv[2], G.inv[1], G.inv[3]]));
  gl.uniform2f(u.uVS, VS_[0], VS_[1]); gl.uniform2f(u.uVO, VO_[0], VO_[1]);
  gl.uniform1f(u.uSrcLinear, im.linear ? 1 : 0);
  gl.uniform1f(u.uInvMap, src.inv ? 1 : 0);
  gl.uniform4f(u.uChan, chan[0], chan[1], chan[2], chan[3]);
  gl.uniform4f(u.uRect, rect[0], rect[1], rect[2], rect[3]);
  draw();

  const outQ = fbo(P + 'gQ', vw, vh, true);
  const refine = c.p && c.p.refine === false ? false : true;
  // output pixels per map pixel decides how far the filter has to look
  const srcPerOut = (VS_[0] * G.outW) / vw;            // source pixels per output pixel
  const srcPerMap = (rect[2] * im.w) / b.canvas.width;
  const outPerMap = srcPerMap / Math.max(1e-6, srcPerOut);
  const R = Math.max(2, Math.min(64, Math.round(outPerMap * 1.6)));

  if (!refine) {
    // the map as it is, smoothly upsampled
    const ur = use(pr.raw);
    bindTarget(outQ); gl.uniform1i(ur.uPrep, tex(0, prep.tex)); draw();
    return outQ.tex;
  }

  const box = (from, to, dx, dy) => {
    const ub = use(pr.box);
    bindTarget(to); gl.uniform1i(ub.uTex, tex(0, from.tex)); gl.uniform2f(ub.uDir, dx / vw, dy / vh); gl.uniform1i(ub.uR, R); draw();
  };
  box(prep, t1, 1, 0); box(t1, t2, 0, 1);              // means of I, p, Ip, II
  const uc = use(pr.coef);
  bindTarget(t1); gl.uniform1i(uc.uTex, tex(0, t2.tex));
  gl.uniform1f(uc.uEps, c.tool === 'depth' ? 4e-4 : 1.2e-4);
  draw();
  box(t1, t2, 1, 0); box(t2, t1, 0, 1);                 // mean a, b
  const uo = use(pr.out);
  bindTarget(outQ);
  gl.uniform1i(uo.uCoef, tex(0, t1.tex));
  gl.uniform1i(uo.uPrep, tex(1, prep.tex));
  draw();
  return outQ.tex;
}
