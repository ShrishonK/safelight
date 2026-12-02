/* ============================================================
   tone.js — regional tone, clarity and dehaze
   ------------------------------------------------------------
   Highlights, Shadows, Whites and Blacks don't bend one curve
   for the whole frame: that flattens a photo, because a bright
   sky and a bright face get the same treatment as their own
   surroundings. Instead the frame's brightness is split, in
   stops (log2), into
     base   — a smooth, edge-aware layer (a guided filter of the
              log brightness against itself), and
     detail — everything the base leaves out.
   The four sliders move the base; the detail rides on top
   untouched, so local contrast survives a -100 Highlights.

   Clarity scales the band between that base and a light blur
   (wide local contrast, centred on the midtones); Texture, in
   the developer pass, scales the band below the light blur.

   Dehaze uses the dark-channel prior: in a haze-free photo
   almost every patch has some channel near black, so how far
   a patch's darkest channel sits above black, relative to the
   haze colour (the "airlight"), says how much haze is in front
   of it. The haze map is refined with the same guided filter,
   against the photo, so it follows edges.

   All of this runs at a reduced size (1/4 or smaller) and every
   radius is a fraction of the frame, so the preview and a full
   size export agree, and slider drags stay interactive.

   Pass order inside develop():
     pre     geometry + white balance + exposure  (full size)
     q0      log brightness + dark channel        (reduced)
     q1,q2   dark-channel minimum filter          (only with dehaze)
     g1,g2   light blur of the log brightness     (clarity/texture band)
     m1,m2   box means of l, t, l*t, l*l          (32-bit float)
     c1,c2   guided-filter coefficients, box mean
     base    dehaze + regional tone + clarity + contrast (full size)
   ============================================================ */
'use strict';

const TONE = { ok: false, f32: false, prog: {}, airCache: new WeakMap() };

const TONE_GLSL = `
const float LOG_MID = -2.4739312;   // log2(0.18)
const float WE = 2.4739312;         // white, in stops above middle grey
float ss(float a, float b, float x){ return smoothstep(a,b,x); }
// each curve maps stops-from-mid-grey to stops-from-mid-grey and is monotonic
// on its own at every setting, so applying them one after another never folds
float fWh(float e, float a){ if(a==0.) return e; return e + a*ss(0.9,3.0,e)*(1.-0.5*ss(WE+0.5,WE+3.,e))*(a>0.?0.85:1.0); }
float fHi(float e, float a){
  if(a==0.) return e;
  float w = ss(0.2,2.4,e);
  float s = a<0. ? 1.0+0.6*max(e-WE,0.) : 0.62*(1.-0.6*ss(WE-0.4,WE+1.0,e));
  return e + a*w*s;
}
// Shadows: strongest 4-6 stops under middle grey, reaching up into the lower midtones
// (about +1 stop at 2 stops under grey) and fading out just above grey
float fSh(float e, float a){ if(a==0.) return e; return e + a*(1.-ss(-4.5,0.8,e))*ss(-11.,-6.5,e)*(a>0.?2.0:1.4); }
// Blacks: the black point and the darkest tones, everything from ~1 stop under the
// Shadows range down; +100 lifts them about 2.4 stops, -100 sinks them about 3
float fBl(float e, float a){ if(a==0.) return e; return e + a*(1.-ss(-6.0,-1.2,e))*(a>0.?2.4:3.0); }
`;

/* reduced-size prep: log brightness and the dark channel relative to the airlight */
const FS_TQ_PREP = `#version 300 es
${'${COMMON}'}
uniform sampler2D uPre; uniform vec2 uPreTexel; uniform float uStep; uniform vec3 uAir;
in vec2 v; out vec4 o;
void main(){
  // four bilinear taps spread over this texel's footprint average ~16 source pixels
  vec2 d = uPreTexel*uStep*0.25;
  vec3 c = texture(uPre, v+vec2(-d.x,-d.y)).rgb + texture(uPre, v+vec2(d.x,-d.y)).rgb
         + texture(uPre, v+vec2(-d.x,d.y)).rgb + texture(uPre, v+vec2(d.x,d.y)).rgb;
  c = max(c*0.25, 0.);
  float l = log2(max(luma(c), 1e-6));
  vec3 r = c/max(uAir, vec3(1e-4));
  float dk = min(r.r, min(r.g, r.b));
  o = vec4(l, dk, 0., 1.);
}`;

/* half size log brightness, the source of the light blur */
const FS_TQ_LOGH = `#version 300 es
${'${COMMON}'}
uniform sampler2D uPre; uniform vec2 uPreTexel;
in vec2 v; out vec4 o;
void main(){
  vec2 d = uPreTexel*0.5;
  vec3 c = texture(uPre, v+vec2(-d.x,-d.y)).rgb + texture(uPre, v+vec2(d.x,-d.y)).rgb
         + texture(uPre, v+vec2(-d.x,d.y)).rgb + texture(uPre, v+vec2(d.x,d.y)).rgb;
  o = vec4(log2(max(luma(max(c*0.25,0.)),1e-6)), 0., 0., 1.);
}`;

/* separable minimum (erosion) of the dark channel, carrying l along */
const FS_TQ_MIN = `#version 300 es
precision highp float; precision highp sampler2D;
uniform sampler2D uTex; uniform ivec2 uDir; uniform int uR;
in vec2 v; out vec4 o;
void main(){
  ivec2 sz = textureSize(uTex,0), p = ivec2(v*vec2(sz));
  vec4 c = texelFetch(uTex, p, 0);
  float m = c.g;
  for(int i=1;i<=48;i++){
    if(i>uR) break;
    m = min(m, texelFetch(uTex, clamp(p+uDir*i, ivec2(0), sz-1), 0).g);
    m = min(m, texelFetch(uTex, clamp(p-uDir*i, ivec2(0), sz-1), 0).g);
  }
  o = vec4(c.r, m, 0., 1.);
}`;

/* separable gaussian on channel r (the log brightness) */
const FS_TQ_GAUSS = `#version 300 es
precision highp float; precision highp sampler2D;
uniform sampler2D uTex; uniform ivec2 uDir; uniform float uSigma;
in vec2 v; out vec4 o;
void main(){
  ivec2 sz = textureSize(uTex,0), p = ivec2(v*vec2(sz));
  float s = max(uSigma, 0.35);
  int R = int(min(ceil(s*3.), 40.));
  float acc = 0., ws = 0.;
  for(int i=-40;i<=40;i++){
    if(i<-R || i>R) continue;
    float w = exp(-0.5*float(i*i)/(s*s));
    acc += w*texelFetch(uTex, clamp(p+uDir*i, ivec2(0), sz-1), 0).r; ws += w;
  }
  o = vec4(acc/ws, 0., 0., 1.);
}`;

/* l, t, l*t, l*l for the guided filter; t is the raw haze transmission */
const FS_TQ_MOM = `#version 300 es
precision highp float; precision highp sampler2D;
uniform sampler2D uTex; uniform float uOmega;
in vec2 v; out vec4 o;
void main(){
  ivec2 p = ivec2(v*vec2(textureSize(uTex,0)));
  vec4 c = texelFetch(uTex, p, 0);
  float l = c.r - LOG_MID_C;
  float t = 1. - uOmega*clamp(c.g, 0., 1.);
  o = vec4(l, t, l*t, l*l);
}`.replace('LOG_MID_C', '(-2.4739312)');

/* separable box mean of all four channels */
const FS_TQ_BOX = `#version 300 es
precision highp float; precision highp sampler2D;
uniform sampler2D uTex; uniform ivec2 uDir; uniform int uR;
in vec2 v; out vec4 o;
void main(){
  ivec2 sz = textureSize(uTex,0), p = ivec2(v*vec2(sz));
  vec4 acc = texelFetch(uTex, p, 0);
  for(int i=1;i<=64;i++){
    if(i>uR) break;
    acc += texelFetch(uTex, clamp(p+uDir*i, ivec2(0), sz-1), 0);
    acc += texelFetch(uTex, clamp(p-uDir*i, ivec2(0), sz-1), 0);
  }
  o = acc/float(2*uR+1);
}`;

/* guided-filter coefficients from the box means:
   base:  self-guided (edge-preserving smoothing of l)
   haze:  t guided by l, so the haze map follows the photo's edges */
const FS_TQ_COEF = `#version 300 es
precision highp float; precision highp sampler2D;
uniform sampler2D uTex; uniform float uEps1, uEps2;
in vec2 v; out vec4 o;
void main(){
  vec4 m = texelFetch(uTex, ivec2(v*vec2(textureSize(uTex,0))), 0);
  float ml = m.r, mt = m.g;
  float var = max(m.a - ml*ml, 0.);
  float cov = m.b - ml*mt;
  float a1 = var/(var+uEps1), b1 = ml - a1*ml;
  float a2 = cov/(var+uEps2), b2 = mt - a2*ml;
  o = vec4(a1, b1, a2, b2);
}`;

/* full size: dehaze, regional tone on the base layer, clarity, contrast */
const FS_TONE = `#version 300 es
${'${COMMON}'}
${'${TONE_GLSL}'}
uniform sampler2D uPre, uCoef;
uniform vec3 uAir; uniform vec2 uTexel; uniform float uFineR;
uniform float uDehaze, uHi, uSh, uWh, uBl, uCon, uClarity, uRegional;
in vec2 v; out vec4 o;
void main(){
  vec3 c0 = max(texture(uPre, v).rgb, 0.), c = c0;
  float l = log2(max(luma(c),1e-6)) - LOG_MID;          // stops from middle grey
  float l0 = l;
  vec4 k = texture(uCoef, v);
  float B = k.x*l + k.y;                                  // edge-aware base layer
  float t = clamp(k.z*l + k.w, 0., 1.);                   // refined haze transmission

  if(uDehaze>0.){
    // at most ~4x gain: bright neutral walls read as haze, and stronger
    // removal only turns their texture into blotches
    float tt = max(t, mix(0.5, 0.24, uDehaze));
    c = max((c - uAir)/tt + uAir, 0.);
  } else if(uDehaze<0.){
    // add haze where the photo already suggests distance (a raised dark channel)
    // a veil of the haze colour, capped below its own brightness so a dark frame
    // isn't flooded with it; denser where the dark channel suggests distance
    float w = mix(0.2, 1., clamp(1.-t, 0., 1.));
    vec3 veil = uAir*min(1., 0.6*max(luma(c),0.02)/max(luma(uAir),1e-4) + 0.25);
    c = mix(c, veil, -uDehaze*0.5*w);
  }
  float lJ = log2(max(luma(c),1e-6)) - LOG_MID;
  if(uDehaze!=0.){ B += lJ - l; l = lJ; }                 // the haze change is smooth: it lives in the base

  float D = l - B;                                        // detail, untouched by the tone sliders
  float Bn = B;
  if(uRegional>0.5){
    Bn = fWh(Bn, uWh); Bn = fHi(Bn, uHi); Bn = fSh(Bn, uSh); Bn = fBl(Bn, uBl);
  } else {
    // no float render targets: the same curves, applied per pixel
    float e = l; e = fWh(e,uWh); e = fHi(e,uHi); e = fSh(e,uSh); e = fBl(e,uBl);
    Bn = B + (e - l);
  }
  float ln = Bn + D;
  if(uClarity!=0. && uRegional>0.5){
    // local contrast: the photo, very lightly smoothed so pixel noise stays out,
    // against the edge-aware base. Strong edges live in the base, so they
    // don't halo; shapes and surface relief are what get stretched.
    vec2 r = uTexel*uFineR;
    vec3 f = c0*0.4 + (texture(uPre,v+vec2(r.x,0.)).rgb + texture(uPre,v-vec2(r.x,0.)).rgb
                     + texture(uPre,v+vec2(0.,r.y)).rgb + texture(uPre,v-vec2(0.,r.y)).rgb)*0.15;
    float lf = log2(max(luma(max(f,0.)),1e-6)) - LOG_MID + (l - l0);   // carried through dehaze
    float band = clamp(lf - B, -1.5, 1.5);
    float quiet = smoothstep(0.02, 0.08, abs(band));       // below that it is grain
    float mid = 1. - smoothstep(1.2, 4.0, abs(B + 0.4));   // centred on the midtones
    ln += uClarity*(uClarity>0. ? 0.75 : 0.6)*band*mid*quiet;
  }
  c *= exp2(ln - l);
  if(uCon!=0.) c = 0.18*pow(max(c,1e-5)/0.18, vec3(1.+uCon*0.7));
  // alpha: the toned frame's base layer (its brightness without the fine detail),
  // which the developer's local tone sliders work on the way these did
  float lo = log2(max(luma(max(c,0.)),1e-6)) - LOG_MID;
  o = vec4(max(c,0.), uRegional>0.5 ? lo - D : lo);
}`;

function toneInit() {
  try {
    TONE.f32 = !!gl.getExtension('EXT_color_buffer_float');
    gl.getExtension('OES_texture_float_linear');
    const C = s => s.replace('${COMMON}', COMMON).replace('${TONE_GLSL}', TONE_GLSL);
    TONE.prog.prep = compile(VS, C(FS_TQ_PREP));
    TONE.prog.logh = compile(VS, C(FS_TQ_LOGH));
    TONE.prog.min = compile(VS, FS_TQ_MIN);
    TONE.prog.gauss = compile(VS, FS_TQ_GAUSS);
    TONE.prog.mom = compile(VS, FS_TQ_MOM);
    TONE.prog.box = compile(VS, FS_TQ_BOX);
    TONE.prog.coef = compile(VS, FS_TQ_COEF);
    TONE.prog.tone = compile(VS, C(FS_TONE));
    TONE.ok = true;
  } catch (e) {
    console.error('tone pipeline unavailable', e);
    TONE.ok = false;
  }
}

/* a render target with 32-bit float storage (point-sampled), for the moment sums:
   variance from means of l and l*l cancels catastrophically in half floats */
function fbo32(name, w, h) {
  w = Math.max(1, Math.round(w)); h = Math.max(1, Math.round(h));
  const f = FBO[name];
  if (f && f.w === w && f.h === h && f.f32) return f;
  if (f) { gl.deleteTexture(f.tex); gl.deleteFramebuffer(f.fb); }
  const t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, w, h);
  const fb = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
  return FBO[name] = { tex: t, fb, w, h, float: true, f32: true };
}

function wbGainJS(tp, tn) {
  tp /= 100; tn /= 100;
  return [1 + tp * 0.42 + tn * 0.06, 1 - tn * 0.34 - Math.abs(tp) * 0.015, 1 - tp * 0.42 + tn * 0.06];
}

/* The haze colour, measured once per photo on a small render with neutral white
   balance and exposure; for any settings it is then that colour times the white
   balance gains and the exposure (both are plain multipliers on the light). */
function airlightRef(im) {
  const key = im.tex;
  const hit = TONE.airCache.get(im);
  if (hit && hit.key === key) return hit.air;
  let air = [1, 1, 1];
  try {
    const G = geom(Object.assign({}, im.s, { crop: { x: 0, y: 0, w: 1, h: 1 }, straighten: 0 }), im.w, im.h);
    const W = 96, H = Math.max(8, Math.round(96 * G.outH / G.outW));
    const f = TONE.f32 ? fbo32('air', W, H) : fbo('air', W, H, true);
    const u = use(PROG.base);
    bindTarget(f);
    gl.uniform1i(u.uSrc, tex(0, im.texLo || im.tex));
    gl.uniform2f(u.uSrcSize, im.w, im.h);
    gl.uniform2f(u.uOutSize, G.outW, G.outH);
    gl.uniform2f(u.uVS, 1, 1); gl.uniform2f(u.uVO, .5, .5);
    gl.uniform2f(u.uCenter, G.cx, G.cy);
    gl.uniformMatrix2fv(u.uM, false, new Float32Array([G.inv[0], G.inv[2], G.inv[1], G.inv[3]]));
    gl.uniform1f(u.uSrcLinear, im.linear ? 1 : 0);
    gl.uniform1f(u.uTemp, 0); gl.uniform1f(u.uTint, 0); gl.uniform1f(u.uExp, 0);
    draw();
    const px = new Float32Array(W * H * 4);
    gl.readPixels(0, 0, W, H, gl.RGBA, gl.FLOAT, px);
    // brightest 0.3% of the dark channel; of those, the brightest pixels give the colour
    const n = W * H, dk = new Float32Array(n);
    for (let i = 0; i < n; i++) dk[i] = Math.min(px[i * 4], px[i * 4 + 1], px[i * 4 + 2]);
    const order = Array.from(dk.keys()).sort((a, b) => dk[b] - dk[a]).slice(0, Math.max(4, Math.round(n * 0.003)));
    order.sort((a, b) => (px[b * 4] + px[b * 4 + 1] + px[b * 4 + 2]) - (px[a * 4] + px[a * 4 + 1] + px[a * 4 + 2]));
    const top = order.slice(0, Math.max(2, Math.round(order.length / 3)));
    let r = 0, g = 0, b = 0;
    for (const i of top) { r += px[i * 4]; g += px[i * 4 + 1]; b += px[i * 4 + 2]; }
    air = [r / top.length, g / top.length, b / top.length].map(x => isFinite(x) ? Math.max(0.02, x) : 1);
  } catch (e) { console.warn('airlight estimate failed', e); }
  TONE.airCache.set(im, { key, air });
  return air;
}

/* Runs the reduced-size passes and the full-size tone pass.
   pre: the linear frame after white balance and exposure (an fbo)
   returns the fbo holding the toned frame, and the light-blur texture */
function toneStage(im, s, pre, vw, vh, VS_, P) {
  // the frame's long edge, measured in this render's pixels (zoomed views see part of it)
  const Lt = Math.max(vw / VS_[0], vh / VS_[1]);
  const regional = TONE.ok && TONE.f32;
  // pick the reduction so the guided filter's radius stays near 24 texels at any size
  const BASE_R = 0.022;                                   // base radius: 2.2% of the long edge
  const f = Math.max(4, Math.ceil(BASE_R * Lt / 24));
  const qw = Math.max(4, Math.ceil(vw / f)), qh = Math.max(4, Math.ceil(vh / f));
  const Lq = Lt / f;
  const rBox = Math.max(1, Math.min(64, Math.round(BASE_R * Lq)));
  const dehaze = s.dehaze || 0;
  const airR = dehaze !== 0 ? airlightRef(im) : [1, 1, 1];
  const g = wbGainJS(s.temp, s.tint), ex = Math.pow(2, s.exposure || 0);
  const air = [airR[0] * g[0] * ex, airR[1] * g[1] * ex, airR[2] * g[2] * ex];
  const out = fbo(P + 'base', vw, vh, true);
  let coefTex = null, lblurTex = null;

  if (regional) {
    let u;
    // q0: log brightness + dark channel
    const q0 = fbo(P + 'tq0', qw, qh, true);
    u = use(TONE.prog.prep); bindTarget(q0);
    gl.uniform1i(u.uPre, tex(0, pre.tex));
    gl.uniform2f(u.uPreTexel, 1 / vw, 1 / vh);
    gl.uniform1f(u.uStep, f);
    gl.uniform3f(u.uAir, air[0], air[1], air[2]);
    draw();
    let src = q0;
    if (dehaze !== 0) {
      const rMin = Math.max(1, Math.min(48, Math.round(0.011 * Lq)));
      const q1 = fbo(P + 'tq1', qw, qh, true), q2 = fbo(P + 'tq2', qw, qh, true);
      u = use(TONE.prog.min);
      bindTarget(q1); gl.uniform1i(u.uTex, tex(0, q0.tex)); gl.uniform2i(u.uDir, 1, 0); gl.uniform1i(u.uR, rMin); draw();
      bindTarget(q2); gl.uniform1i(u.uTex, tex(0, q1.tex)); gl.uniform2i(u.uDir, 0, 1); gl.uniform1i(u.uR, rMin); draw();
      src = q2;
    }
    // light blur of l for Texture's band: 0.25% of the long edge, at half size so it
    // covers the same share of the frame in the preview and a full-size export
    const hw = Math.max(4, Math.ceil(vw / 2)), hh = Math.max(4, Math.ceil(vh / 2));
    const h0 = fbo(P + 'th0', hw, hh, true), g1 = fbo(P + 'tg1', hw, hh, true), g2 = fbo(P + 'tg2', hw, hh, true);
    u = use(TONE.prog.logh); bindTarget(h0);
    gl.uniform1i(u.uPre, tex(0, pre.tex)); gl.uniform2f(u.uPreTexel, 1 / vw, 1 / vh); draw();
    const sig = Math.min(13, 0.0025 * Lt / 2);
    u = use(TONE.prog.gauss);
    bindTarget(g1); gl.uniform1i(u.uTex, tex(0, h0.tex)); gl.uniform2i(u.uDir, 1, 0); gl.uniform1f(u.uSigma, sig); draw();
    bindTarget(g2); gl.uniform1i(u.uTex, tex(0, g1.tex)); gl.uniform2i(u.uDir, 0, 1); gl.uniform1f(u.uSigma, sig); draw();
    lblurTex = g2.tex;
    // moments and their box means (32-bit)
    const m0 = fbo32(P + 'tm0', qw, qh), m1 = fbo32(P + 'tm1', qw, qh), m2 = fbo32(P + 'tm2', qw, qh);
    u = use(TONE.prog.mom); bindTarget(m0);
    gl.uniform1i(u.uTex, tex(0, src.tex));
    // omega: how much of the dark channel counts as haze; for negative dehaze the map
    // is only used to decide where added haze goes
    gl.uniform1f(u.uOmega, dehaze > 0 ? 0.85 * dehaze : dehaze < 0 ? 0.95 : 0);
    draw();
    u = use(TONE.prog.box);
    bindTarget(m1); gl.uniform1i(u.uTex, tex(0, m0.tex)); gl.uniform2i(u.uDir, 1, 0); gl.uniform1i(u.uR, rBox); draw();
    bindTarget(m2); gl.uniform1i(u.uTex, tex(0, m1.tex)); gl.uniform2i(u.uDir, 0, 1); gl.uniform1i(u.uR, rBox); draw();
    // coefficients, then their box means (the guided filter's second averaging)
    const k0 = fbo32(P + 'tk0', qw, qh), k1 = fbo32(P + 'tk1', qw, qh);
    const k2 = fbo(P + 'tk2', qw, qh, true);              // half float: sampled with filtering below
    u = use(TONE.prog.coef); bindTarget(k0);
    gl.uniform1i(u.uTex, tex(0, m2.tex));
    gl.uniform1f(u.uEps1, 0.35 * 0.35);                   // edges stronger than ~1/3 stop survive in the base
    gl.uniform1f(u.uEps2, 0.08);
    draw();
    u = use(TONE.prog.box);
    bindTarget(k1); gl.uniform1i(u.uTex, tex(0, k0.tex)); gl.uniform2i(u.uDir, 1, 0); gl.uniform1i(u.uR, rBox); draw();
    bindTarget(k2); gl.uniform1i(u.uTex, tex(0, k1.tex)); gl.uniform2i(u.uDir, 0, 1); gl.uniform1i(u.uR, rBox); draw();
    coefTex = k2.tex;
  }

  // full size
  if (!TONE.ok) return { base: null, lblur: null };
  const u = use(TONE.prog.tone);
  bindTarget(out);
  gl.uniform1i(u.uPre, tex(0, pre.tex));
  if (!coefTex) {
    // identity coefficients: base = l, no haze map
    const k = fbo(P + 'tkid', 1, 1, true);
    bindTarget(k); gl.clearColor(1, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT); gl.clearColor(0, 0, 0, 0);
    coefTex = k.tex;
    bindTarget(out);
  }
  gl.uniform1i(u.uCoef, tex(1, coefTex));
  gl.uniform2f(u.uTexel, 1 / vw, 1 / vh);
  gl.uniform1f(u.uFineR, Math.max(0.6, 0.0004 * Lt));
  gl.uniform3f(u.uAir, air[0], air[1], air[2]);
  gl.uniform1f(u.uDehaze, dehaze);
  gl.uniform1f(u.uHi, s.highlights); gl.uniform1f(u.uSh, s.shadows);
  gl.uniform1f(u.uWh, s.whites); gl.uniform1f(u.uBl, s.blacks);
  gl.uniform1f(u.uCon, s.contrast);
  gl.uniform1f(u.uClarity, s.clarity);
  gl.uniform1f(u.uRegional, regional ? 1 : 0);
  draw();
  return { base: out, lblur: lblurTex, Lt };
}
