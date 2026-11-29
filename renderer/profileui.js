/* ============================================================
   profileui.js — profiles in the Basic panel and on the GPU
   (the colour maths and .cube handling are in profiles.js)
   ============================================================ */
'use strict';

const PROF = {
  custom: new Map(),          // id -> { id, name, text, camera, table? }
  tex: new Map(),             // id -> { tex, size, used }
  select: null
};

function profileName(id) {
  const b = PROFILES.BUILTIN.find(p => p.id === id);
  if (b) return b.name;
  const c = PROF.custom.get(id);
  return c ? c.name : 'Standard';
}

function profileTable(id) {
  const b = PROFILES.BUILTIN.find(p => p.id === id);
  if (b) {
    if (!b.fn) return null;
    return b.table || (b.table = PROFILES.tableFromFn(b.fn));
  }
  const c = PROF.custom.get(id);
  if (!c) return null;
  if (!c.table) { try { c.table = PROFILES.parseCube(c.text); } catch (e) { console.warn('bad profile', id, e.message); c.table = null; c.bad = true; } }
  return c.table;
}

/* the 3D texture for a profile, uploaded once and kept for a few profiles */
function profileTexture(id) {
  const hit = PROF.tex.get(id);
  if (hit) { hit.used = performance.now(); return hit; }
  const t = profileTable(id);
  if (!t) return null;
  const N = t.size;
  const tx = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_3D, tx);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB16F, N, N, N, 0, gl.RGB, gl.FLOAT, t.data);
  const e = { tex: tx, size: N, used: performance.now() };
  PROF.tex.set(id, e);
  if (PROF.tex.size > 6) {
    const old = [...PROF.tex.entries()].sort((a, b) => a[1].used - b[1].used)[0];
    gl.deleteTexture(old[1].tex); PROF.tex.delete(old[0]);
  }
  return e;
}

/* called from develop()'s final pass */
function bindProfile(u, s) {
  const p = s.profile || {};
  const amt = (typeof p.amount === 'number' ? p.amount : 100) / 100;
  const e = p.id && p.id !== 'sl-standard' && amt > 0 ? profileTexture(p.id) : null;
  if (!u.uProfOn) return;
  gl.uniform1f(u.uProfOn, e ? 1 : 0);
  // the 3D sampler always points at its own unit: left at unit 0 it would share
  // a unit with a 2D sampler, which WebGL refuses to draw
  gl.uniform1i(u.uProf, 9);
  if (e) {
    gl.activeTexture(gl.TEXTURE9);
    gl.bindTexture(gl.TEXTURE_3D, e.tex);
    gl.uniform1f(u.uProfSize, e.size);
    gl.uniform1f(u.uProfAmt, amt);
  }
}

async function profilesLoad() {
  if (!window.native || !N.profilesList) return;
  const list = await N.profilesList();
  const keep = new Map();
  for (const f of list) {
    let name = f.file.replace(/\.cube$/i, ''), camera = null;
    const t = /^TITLE\s+"?([^"\r\n]+)"?/im.exec(f.text); if (t) name = t[1].trim();
    const c = /^#\s*safelight-camera:\s*(.+)$/im.exec(f.text); if (c) camera = c[1].trim();
    const prev = PROF.custom.get(f.id);
    keep.set(f.id, { id: f.id, name, text: f.text, camera, table: prev && prev.text === f.text ? prev.table : null });
    if (prev && prev.text !== f.text) { const tx = PROF.tex.get(f.id); if (tx) { gl.deleteTexture(tx.tex); PROF.tex.delete(f.id); } }
  }
  PROF.custom = keep;
  fillProfileSelect();
}

function fillProfileSelect() {
  const sel = PROF.select; if (!sel) return;
  sel.innerHTML = '';
  const group = (label, items) => {
    if (!items.length) return;
    const g = document.createElement('optgroup'); g.label = label;
    for (const [v, t] of items) { const o = document.createElement('option'); o.value = v; o.textContent = t; g.append(o); }
    sel.append(g);
  };
  group('Safelight', PROFILES.BUILTIN.map(p => [p.id, p.name]));
  const custom = [...PROF.custom.values()];
  group('Camera matching', custom.filter(c => c.camera).map(c => [c.id, c.name.replace(/^Camera Matching — /, '')]));
  group('Imported', custom.filter(c => !c.camera).map(c => [c.id, c.name]));
  const cur = IM() && S().profile ? S().profile.id : 'sl-standard';
  const actions = [['__import', 'Import .cube…'], ['__cam', 'Match this camera…']];
  if (PROF.custom.has(cur)) actions.push(['__remove', 'Remove "' + profileName(cur) + '"']);
  group('—', actions);
  syncProfileSelect();
}

function syncProfileSelect() {
  const sel = PROF.select; if (!sel) return;
  const im = IM();
  const id = im && S().profile ? S().profile.id : 'sl-standard';
  // a photo can name a profile that was removed: it renders as Standard, and says so
  if (![...sel.options].some(o => o.value === id)) {
    const o = document.createElement('option'); o.value = id; o.textContent = 'Missing profile (shows Standard)'; o.disabled = true;
    sel.prepend(o);
  }
  sel.value = id;
  const b = PROFILES.BUILTIN.find(p => p.id === id), c = PROF.custom.get(id);
  sel.title = b ? b.about : c ? (c.camera ? 'Fitted to ' + c.camera + '\'s own JPEGs' : 'Imported 3D LUT') : '';
}

function setProfile(id) {
  if (A.cur < 0) return;
  const s = S();
  s.profile = { id, amount: s.profile && typeof s.profile.amount === 'number' ? s.profile.amount : 100 };
  syncAll(); requestRender(true);
  fillProfileSelect();
}

async function importProfiles() {
  const picked = await N.profilesPick();
  if (!picked || !picked.length) return;
  const bad = [];
  let last = null;
  for (const f of picked) {
    if (f.error) { bad.push(f.name + ' — ' + f.error); continue; }
    try {
      const t = PROFILES.parseCube(f.text);
      const name = t.title || f.name.replace(/\.cube$/i, '');
      // stored with our own header so the name survives; the colours are exactly as read
      last = await N.profilesSave(name, PROFILES.writeCube(t, name, ['imported from ' + f.name]));
    } catch (e) { bad.push(f.name + ' — ' + e.message); }
  }
  await profilesLoad();
  if (last) setProfile(last);
  if (bad.length) showError('Some profiles could not be imported', bad);
  else toast(picked.length === 1 ? 'Profile imported' : picked.length + ' profiles imported');
}

/* Fit a profile to the camera's own rendering of this raw: Safelight's neutral
   development (Standard, as-shot white balance, nothing else) against the JPEG
   the camera embedded in the file. */
async function matchCamera() {
  const im = IM();
  if (!im || !im.path || im.kind !== 'raw') { toast('Open a camera raw to match its camera'); return; }
  try {
    await busy('Learning this camera\'s look');
    await ensureStage(im, 'half');
    const r = await N.previewGet(im.path, 'large');
    if (!r || !r.bytes) throw new Error('this raw has no embedded JPEG to learn from');
    const G = geom(defaults(), im.w, im.h);
    const W = 384, H = Math.max(16, Math.round(384 * G.outH / G.outW));
    const src = await jpegToCanvasSource(r.bytes, r.orientation, 1024);
    const jc = document.createElement('canvas'); jc.width = W; jc.height = H;
    const jg = jc.getContext('2d', { willReadFrequently: true });
    jg.imageSmoothingQuality = 'high';
    jg.drawImage(src, 0, 0, W, H);
    const ja = src.width / src.height;
    if (src.close) src.close();
    const tgt = jg.getImageData(0, 0, W, H).data;
    const saved = im.s;
    let raw;
    try {
      im.s = defaults();
      uploadLUT();
      const R = develop(im, W, H, [1, 1], [.5, .5], true);
      raw = new Uint8Array(W * H * 4);
      gl.bindFramebuffer(gl.FRAMEBUFFER, R.out.fb);
      gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, raw);
    } finally { im.s = saved; uploadLUT(); freeExport(); }
    // the two pictures must show the same thing: a camera JPEG of a different
    // aspect, or a rotated one, would teach nonsense
    const ra = G.outW / G.outH;
    if (Math.abs(Math.log(ja / ra)) > 0.08) throw new Error('the embedded JPEG is framed differently from the raw');
    const before = PROFILES.meanError(raw, tgt, W, H);
    const fit = PROFILES.fitCameraMatch(raw, tgt, W, H);
    const after = PROFILES.meanError(raw, tgt, W, H, fit.table);
    const cam = (captureInfo(im) || {}).camera || 'this camera';
    const name = 'Camera Matching — ' + cam;
    const id = await N.profilesSave(name, PROFILES.writeCube(fit.table, name, ['safelight-camera: ' + cam, 'fitted from ' + im.name]));
    // a re-fit replaces the same file: drop the old texture
    const old = PROF.tex.get(id); if (old) { gl.deleteTexture(old.tex); PROF.tex.delete(id); }
    await profilesLoad();
    setProfile(id);
    toast(`Matched ${cam}: average difference ${before.toFixed(1)} → ${after.toFixed(1)} levels`);
    return { before, after, id };
  } catch (e) {
    console.error(e);
    showError('Could not match this camera', [String(e.message || e)]);
  } finally { busy(null); }
}

function removeProfile(id) {
  const c = PROF.custom.get(id); if (!c) return;
  confirmCard('Remove ' + c.name + '?', 'Photos using it will show the Standard profile until you pick another. The file is deleted from Safelight\'s profile folder.', 'Remove', async () => {
    await N.profilesDelete(id);
    const t = PROF.tex.get(id); if (t) { gl.deleteTexture(t.tex); PROF.tex.delete(id); }
    await profilesLoad();
    if (A.cur >= 0 && S().profile && S().profile.id === id) setProfile('sl-standard');
    toast('Profile removed');
  });
}

/* ---------- panel ---------- */
function buildProfileRow(basicBody) {
  const box = document.createElement('div');
  basicBody.prepend(box);
  const row = document.createElement('div'); row.className = 'field profrow';
  const lab = document.createElement('span'); lab.textContent = 'Profile';
  const sel = document.createElement('select'); sel.id = 'profileSel';
  row.append(lab, sel); box.append(row);
  PROF.select = sel;
  sel.onchange = () => {
    const v = sel.value;
    if (v === '__import') { syncProfileSelect(); importProfiles(); return; }
    if (v === '__cam') { syncProfileSelect(); matchCamera(); return; }
    if (v === '__remove') { const cur = S().profile.id; syncProfileSelect(); removeProfile(cur); return; }
    setProfile(v);
  };
  sl(box, 'amount', 'Amount', 0, 200, 1, 100, 'int', () => (IM() ? (S().profile || (S().profile = { id: 'sl-standard', amount: 100 })) : null));
  box.insertAdjacentHTML('beforeend', '<div class="divline"></div>');
  ctrls.push({ sync: syncProfileSelect });
  fillProfileSelect();
}

document.addEventListener('DOMContentLoaded', () => {
  const basic = [...document.querySelectorAll('#insp > .sect > h3')].find(h => h.textContent.startsWith('Basic'));
  if (basic) buildProfileRow(basic.parentElement.querySelector('.body'));
  profilesLoad();
});
