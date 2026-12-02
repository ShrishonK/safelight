/* ============================================================
   lrexportui.js — File > Export for Lightroom, Save as Lightroom preset
   ------------------------------------------------------------
   Each photo goes out in the form Lightroom reads edits from:
     raw (.ARW, .CR3, …)     the original, copied, with a <name>.xmp
                             sidecar beside it
     denoised .fedr, PNG,    a linear DNG (the pixels as they come into
     TIFF, WebP, HEIC        the develop pipeline, before any edit) with
                             the edits inside it
     JPEG                    the original with the edits inside it
   In Lightroom (Classic or desktop), import the folder: every photo
   opens with its edits as live sliders and masks. AI masks (Subject,
   Background, Sky) carry no pixels; Lightroom works them out again.
   The settings maths is lrexport.js; the DNG is dngwrite.js.
   ============================================================ */
'use strict';

const LRX = { last: null };

/* the raw's own white balance, colour matrix and orientation (rawworker.js) */
function rawInfoInWorker(bytes) {
  return new Promise((res, rej) => {
    const w = new Worker('rawworker.js');
    const done = () => w.terminate();
    w.onmessage = e => { done(); e.data.ok ? res(e.data.info) : rej(new Error(e.data.error)); };
    w.onerror = ev => { ev.preventDefault(); done(); rej(new Error(ev.message || 'the raw reader stopped')); };
    const copy = new Uint8Array(bytes).slice().buffer;
    w.postMessage({ id: 1, info: true, bytes: copy }, [copy]);
  });
}
const FLIP_EXIF = { 0: 1, 3: 3, 5: 8, 6: 6 };

/* legacy (pre-1.12) mask shapes live in the cropped frame: map them onto the photo */
function frameMapperFor(im) {
  const G = geom(im.s, im.w, im.h);
  return {
    frameToSrc: (fx, fy) => {
      const qx = (fx - 0.5) * G.outW, qy = (fy - 0.5) * G.outH;
      return [(G.cx + G.inv[0] * qx + G.inv[1] * qy) / im.w, (G.cy + G.inv[2] * qx + G.inv[3] * qy) / im.h];
    },
    frameScale: [G.outW / im.w, G.outH / im.h]
  };
}

/* the photo's pixels as they enter the pipeline, linear, as 16-bit RGB with a stop of headroom */
function readLinearRGB(im) {
  const w = im.w, h = im.h;
  const fb = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, im.tex, 0);
  try {
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('could not read the photo back from the GPU');
    const rows = Math.max(1, Math.floor(4e6 / w));
    // float textures read as float; 8-bit ones (JPEG/PNG) as bytes
    let float = true;
    let buf = new Float32Array(w * rows * 4);
    gl.getError();
    gl.readPixels(0, 0, w, 1, gl.RGBA, gl.FLOAT, buf);
    if (gl.getError() !== gl.NO_ERROR) { float = false; buf = new Uint8Array(w * rows * 4); }
    const stops = im.linear ? 1 : 0, scale = 65535 / Math.pow(2, stops);
    const lut = new Float32Array(256);
    for (let i = 0; i < 256; i++) { const c = i / 255; lut[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); }
    const out = new Uint16Array(w * h * 3);
    for (let y = 0; y < h; y += rows) {
      const n = Math.min(rows, h - y);
      gl.readPixels(0, y, w, n, gl.RGBA, float ? gl.FLOAT : gl.UNSIGNED_BYTE, buf);
      for (let k = 0, o = y * w * 3; k < w * n; k++, o += 3) {
        for (let c = 0; c < 3; c++) {
          let v = buf[k * 4 + c];
          v = float ? (im.linear ? v : (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4))) : lut[v];
          v *= scale;
          out[o + c] = v <= 0 ? 0 : v >= 65535 ? 65535 : Math.round(v);
        }
      }
    }
    return { rgb: out, headroomStops: stops };
  } finally {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(fb);
  }
}

const lrStem = n => String(n).replace(/\.[^.]+$/, '');
const lrIsJpeg = n => /\.(jpe?g)$/i.test(n);
const lrEsc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/* one photo -> files written into dir; returns { files, skipped } */
async function exportOneForLightroom(f, dir) {
  const image = f.path ? photoEntrySync(f.path, f.name) : A.imgs.find(x => x.name === f.name);
  if (!image) throw new Error('not found');
  const s = image.s;
  const ctxBase = { decodeDabs: typeof decodeDabs === 'function' ? decodeDabs : null, now: new Date().toISOString() };
  Object.assign(ctxBase, frameMapperFor(image));
  const files = [];
  if (image.path && image.kind === 'raw') {
    const [file] = await N.readFiles([image.path]);
    if (!file) throw new Error('could not read the original');
    let info = null;
    try { info = await rawInfoInWorker(file.bytes); } catch (e) { console.warn('raw info', e); }
    const ctx = Object.assign({}, ctxBase, {
      whiteXYZ: info ? LREXPORT.rawWhiteXYZ(info.camMul, info.camXyz) : null,
      fileOrient: info ? (FLIP_EXIF[info.flip] || 1) : 1
    });
    // Safelight works on the photo as LibRaw turns it; Lightroom measures on the stored frame
    const { text, skipped } = LREXPORT.photoXmp(s, ctx);
    if (!ctx.whiteXYZ && (s.temp || s.tint)) skipped.push('White balance (this camera\'s colour data is missing: set As Shot)');
    files.push(await N.writeInto(dir, image.name, new Uint8Array(file.bytes)));
    files.push(await N.writeInto(dir, lrStem(image.name) + '.xmp', new TextEncoder().encode(text)));
    return { files, skipped };
  }
  if (image.path && lrIsJpeg(image.name)) {
    const [file] = await N.readFiles([image.path]);
    if (!file) throw new Error('could not read the original');
    const ex = (typeof parseExif === 'function' && parseExif(new Uint8Array(file.bytes).subarray(0, 256 * 1024))) || {};
    const ctx = Object.assign({}, ctxBase, { rendered: true, fileOrient: +ex.orientation || 1 });
    const { text, skipped } = LREXPORT.photoXmp(s, ctx);
    files.push(await N.writeInto(dir, image.name, LREXPORT.jpegWithXmp(new Uint8Array(file.bytes), text)));
    return { files, skipped };
  }
  // a denoised .fedr, a PNG, TIFF…: a linear DNG of the photo as it enters the pipeline
  const wasLoaded = image.stage !== 'cold';
  image.pin = (image.pin || 0) + 1;
  try {
    await ensureStage(image, 'full');
    const { rgb, headroomStops } = readLinearRGB(image);
    const ctx = Object.assign({}, ctxBase, { fileOrient: 1 });
    const { text, skipped } = LREXPORT.photoXmp(s, ctx);
    const cam = (image.meta && image.meta.camera) || '';
    const bytes = DNGWRITE.linearDng({
      w: image.w, h: image.h, rgb, headroomStops, xmp: text,
      orientation: LREXPORT.orientation(s, 1),
      make: 'Safelight', model: cam ? cam + ' (linear)' : 'Linear DNG',
      software: 'Safelight ' + (LRX.version || '')
    });
    if (image.kind === 'fedr' && image.meta && image.meta.denoised) skipped.unshift('Denoise is baked into the DNG (Lightroom sees the denoised pixels)');
    files.push(await N.writeInto(dir, lrStem(image.name) + '.dng', bytes));
    return { files, skipped };
  } finally {
    image.pin--;
    if (!wasLoaded && image !== IM()) unloadPhoto(image);
    trimMemory();
  }
}

async function exportForLightroom(scope) {
  const targets = exportTargets(scope);
  if (!targets.length) { toast(scope === 'selected' ? 'Nothing selected' : 'Open a photo first'); return; }
  const dir = await N.chooseFolder();
  if (!dir) return;
  // never write next to the originals: a sidecar there would replace Lightroom's own
  const sep = /\\/.test(dir) ? '\\' : '/';
  if (targets.some(t => t.path && t.path.slice(0, t.path.lastIndexOf(sep)) === dir)) {
    toast('Choose a different folder from the photos\' own'); return;
  }
  await loadRecords(targets.map(t => t.path).filter(Boolean));
  if (!LRX.version) try { LRX.version = (await N.info()).version; } catch { }
  const notes = new Map(), failed = [];
  let ok = 0, last = null;
  for (let n = 0; n < targets.length; n++) {
    const f = targets[n];
    await busy(`For Lightroom ${n + 1} of ${targets.length} — ${f.name}`);
    try {
      const r = await exportOneForLightroom(f, dir);
      ok++; last = r.files[r.files.length - 1];
      for (const k of r.skipped) notes.set(k, (notes.get(k) || 0) + 1);
    } catch (e) {
      console.error('Lightroom export', f.name, e);
      failed.push(f.name + ': ' + (e && e.message || e));
    } finally { busy(null); }
  }
  requestRender(false);
  lightroomReport(ok, dir, notes, failed);
  if (last) N.reveal(last);
}

function lightroomReport(ok, dir, notes, failed) {
  const card = document.getElementById('card');
  const li = [...notes.entries()].map(([k, n]) => `<li>${lrEsc(k)}${n > 1 ? ` <span class="dim">(${n} photos)</span>` : ''}</li>`).join('');
  card.innerHTML = `
    <h4>Ready for Lightroom</h4>
    <div class="cbody">
      <p>${ok} photo${ok === 1 ? '' : 's'} in <b>${lrEsc(dir)}</b>. In Lightroom, import that folder (Classic: <i>Add</i>; Lightroom: <i>Add photos</i>) and the edits open as live sliders and masks.
      Subject, Background and Sky masks are worked out again by Lightroom's own AI.</p>
      ${li ? `<p>Not carried over:</p><ul class="lrnotes">${li}</ul>` : ''}
      ${failed.length ? `<p>Failed:</p><ul class="lrnotes">${failed.map(x => `<li>${lrEsc(x)}</li>`).join('')}</ul>` : ''}
      <p class="dim">The two apps' slider maths differ, so the look is close rather than identical.</p>
    </div>
    <div class="foot"><button class="tb primary" id="lrOk">OK</button></div>`;
  document.getElementById('modal').classList.add('open');
  document.getElementById('lrOk').onclick = () => document.getElementById('modal').classList.remove('open');
}

function exportForLightroomDialog() {
  const sel = (typeof FOLDER !== 'undefined' && FOLDER.selected) ? FOLDER.selected.size : 0;
  const all = (typeof FOLDER !== 'undefined' && FOLDER.dir) ? FOLDER.files.length : A.imgs.length;
  const card = document.getElementById('card');
  card.innerHTML = `
    <h4>Export for Lightroom</h4>
    <div class="cbody">
      <div class="field"><span>Photos</span><select id="lrScope">
        ${A.cur >= 0 ? '<option value="current">This photo</option>' : ''}
        ${sel ? `<option value="selected">Selected (${sel})</option>` : ''}
        ${all ? `<option value="all">All in this folder (${all})</option>` : ''}
      </select></div>
      <div class="hint">Raws go out as the original plus an .xmp sidecar; denoised photos, PNGs and TIFFs as a linear DNG with the edits inside; JPEGs with the edits inside.</div>
    </div>
    <div class="foot"><button class="tb" id="lrCancel">Cancel</button><button class="tb primary" id="lrGo">Choose folder…</button></div>`;
  document.getElementById('modal').classList.add('open');
  document.getElementById('lrCancel').onclick = () => document.getElementById('modal').classList.remove('open');
  document.getElementById('lrGo').onclick = () => {
    const scope = document.getElementById('lrScope').value;
    document.getElementById('modal').classList.remove('open');
    if (scope) exportForLightroom(scope);
  };
}

function lrNameDialog(title, value) {
  return new Promise(res => {
    const card = document.getElementById('card');
    card.innerHTML = `
      <h4>${lrEsc(title)}</h4>
      <div class="cbody">
        <div class="field"><span>Name</span><input type="text" id="lrName"></div>
        <div class="hint">Masks travel too: Subject, Background and Sky ones are worked out again on each photo Lightroom applies it to.</div>
      </div>
      <div class="foot"><button class="tb" id="lrNo">Cancel</button><button class="tb primary" id="lrYes">Save…</button></div>`;
    const inp = document.getElementById('lrName');
    inp.value = value || '';
    document.getElementById('modal').classList.add('open');
    const close = v => { document.getElementById('modal').classList.remove('open'); res(v); };
    document.getElementById('lrNo').onclick = () => close(null);
    document.getElementById('lrYes').onclick = () => close(inp.value.trim() || null);
    inp.onkeydown = e => { if (e.key === 'Enter') close(inp.value.trim() || null); if (e.key === 'Escape') close(null); };
    setTimeout(() => { inp.focus(); inp.select(); }, 30);
  });
}

/* the current look as a Lightroom / Camera Raw preset */
async function saveLightroomPreset() {
  const im = IM();
  if (!im) { toast('Open a photo first'); return; }
  const name = await lrNameDialog('Save as Lightroom preset', lrStem(im.name) + ' look');
  if (!name) return;
  const { text, skipped } = LREXPORT.presetXmp(im.s, name, 'Safelight', { decodeDabs: typeof decodeDabs === 'function' ? decodeDabs : null });
  const file = name.replace(/[\\/:*?"<>|]+/g, '').trim() || 'Safelight preset';
  const saved = await N.saveAs(file + '.xmp', [{ name: 'Lightroom preset', extensions: ['xmp'] }], new TextEncoder().encode(text));
  if (!saved) return;
  toast(skipped.length ? `Saved — not carried over: ${skipped.slice(0, 3).join('; ')}${skipped.length > 3 ? '…' : ''}` : 'Saved — in Lightroom: Presets ▸ ⋯ ▸ Import Presets');
}
