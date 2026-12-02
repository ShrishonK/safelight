'use strict';
const { app, BrowserWindow, Menu, dialog, ipcMain, shell, nativeTheme, powerSaveBlocker, net } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { extractPreview } = require('./preview');

const IS_MAC = process.platform === 'darwin';
const STORE = path.join(app.getPath('userData'), 'safelight.json');
const EDIT_DIR = path.join(app.getPath('userData'), 'edits');     // one small file per edited photo
const THUMB_DIR = path.join(app.getPath('userData'), 'thumbs');   // strip thumbnails, so folders reopen instantly
const DECODE_DIR = path.join(app.getPath('userData'), 'decoded');
const PROFILE_DIR = path.join(app.getPath('userData'), 'profiles'); // imported .cube and camera-matching profiles  // raws already demosaiced, so they open in a moment

const RAW = ['cr2', 'cr3', 'nef', 'nrw', 'arw', 'srf', 'sr2', 'raf', 'rw2', 'rwl', 'orf', 'dng', 'pef', 'srw', 'raw', '3fr', 'iiq', 'erf', 'mrw', 'mos', 'kdc', 'dcr', 'mef', 'x3f'];
const STILL = ['jpg', 'jpeg', 'png', 'webp', 'fedr'];
const PHOTO_EXT = new Set([...STILL, ...RAW]);
const isPhoto = p => PHOTO_EXT.has(path.extname(p).slice(1).toLowerCase());

let win = null;
let queued = [];          // files handed to us before the window is ready

// Neural denoise runs ONNX Runtime in WebAssembly. Its worker threads need
// SharedArrayBuffer, which Chromium withholds from file:// pages unless asked;
// without it every CPU inference runs on a single core.
app.commandLine.appendSwitch('enable-features', 'SharedArrayBuffer');
// WebGPU is still behind a flag on Linux builds of Chromium.
if (process.platform === 'linux') app.commandLine.appendSwitch('enable-unsafe-webgpu');

/* ---------- tiny persistent store ---------- */
function readStore() {
  try { return JSON.parse(fs.readFileSync(STORE, 'utf8')); } catch { return {}; }
}
function writeStore(obj) {
  try { fs.mkdirSync(path.dirname(STORE), { recursive: true }); fs.writeFileSync(STORE, JSON.stringify(obj, null, 2)); }
  catch (e) { console.error('store write failed', e); }
}

/* ---------- window ---------- */
function createWindow() {
  const st = readStore();
  const b = st.bounds || {};
  nativeTheme.themeSource = 'dark';
  win = new BrowserWindow({
    width: b.width || 1500, height: b.height || 940,
    x: b.x, y: b.y,
    minWidth: 1040, minHeight: 660,
    backgroundColor: '#0d1116',
    show: false,
    titleBarStyle: IS_MAC ? 'hiddenInset' : 'default',
    trafficLightPosition: IS_MAC ? { x: 14, y: 13 } : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false
    }
  });
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  // warnings, errors and "[safelight]" notes from the window go to a log file (Help > Show log file)
  win.webContents.on('console-message', (e, level, message, line, sourceId) => {
    const lv = typeof e.level === 'string' ? e.level : ['verbose', 'info', 'warning', 'error'][level] || 'info';
    const msg = typeof e.message === 'string' ? e.message : message;
    const src = (typeof e.sourceId === 'string' ? e.sourceId : sourceId) || '', ln = typeof e.lineNumber === 'number' ? e.lineNumber : line;
    if (/GL Driver Message|GPU stall due to ReadPixels/.test(String(msg))) return;
    if (lv === 'warning' || lv === 'error' || /^\[safelight\]/.test(String(msg))) logLine(lv, String(msg) + (src && lv === 'error' ? `  (${path.basename(src)}:${ln})` : ''));
  });
  win.webContents.on('render-process-gone', (_e, d) => logLine('error', 'window process gone: ' + JSON.stringify(d)));
  win.once('ready-to-show', () => {
    win.show();
    if (queued.length) { send('open-files', queued); queued = []; }
  });
  win.on('close', () => {
    const s = readStore(); s.bounds = win.getNormalBounds(); writeStore(s);
  });
  win.on('closed', () => { win = null; });
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
}

/* ---------- log file ---------- */
const LOG_FILE = () => path.join(app.getPath('userData'), 'logs', 'safelight.log');
function logLine(level, text) {
  try {
    const f = LOG_FILE();
    fs.mkdirSync(path.dirname(f), { recursive: true });
    try { if (fs.statSync(f).size > 2e6) fs.renameSync(f, f + '.1'); } catch { }
    fs.appendFileSync(f, `${new Date().toISOString()} ${level.padEnd(7)} ${String(text).slice(0, 4000)}\n`);
  } catch { /* logging must never get in the way */ }
}
app.whenReady().then(() => logLine('info', `Safelight ${app.getVersion()} on ${process.platform} ${process.arch}, Electron ${process.versions.electron}`));

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}
const menuSend = (cmd) => () => send('menu', cmd);

/* ---------- menus ---------- */
function buildMenu() {
  const template = [];
  if (IS_MAC) template.push({
    label: app.name,
    submenu: [{ role: 'about' }, { type: 'separator' },
    { role: 'services' }, { type: 'separator' },
    { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' },
    { type: 'separator' }, { role: 'quit' }]
  });
  template.push({
    label: 'File',
    submenu: [
      { label: 'Open photos…', accelerator: 'CmdOrCtrl+O', click: menuSend('open') },
      { label: 'Open folder…', accelerator: 'CmdOrCtrl+Shift+O', click: menuSend('open-folder') },
      { label: 'Go up a folder', accelerator: 'CmdOrCtrl+Up', click: menuSend('folder-up') },
      { label: 'Close folder', click: menuSend('close-folder') },
      { label: 'Reveal photo in file manager', click: menuSend('reveal') },
      { label: 'Close photo', accelerator: 'CmdOrCtrl+W', click: menuSend('close-photo') },
      { type: 'separator' },
      { label: 'Export photo…', accelerator: 'CmdOrCtrl+E', click: menuSend('export') },
      { label: 'Export all photos…', accelerator: 'CmdOrCtrl+Shift+E', click: menuSend('export-all') },
      { label: 'Export selected photos…', click: menuSend('export-selected') },
      { label: 'Export for Lightroom…', accelerator: 'CmdOrCtrl+Alt+E', click: menuSend('export-lr') },
      { type: 'separator' },
      { label: 'Convert raw to .fedr…', click: menuSend('convert-raw') },
      { label: 'Denoise every raw in this folder…', accelerator: 'CmdOrCtrl+Shift+D', click: menuSend('denoise-folder') },
      { label: 'Clear decoded raw cache', click: menuSend('clear-decoded') },
      { type: 'separator' },
      { label: 'Select subject', accelerator: 'CmdOrCtrl+Shift+S', click: menuSend('select-subject') },
      { label: 'Save as preset…', click: menuSend('new-preset') },
      { label: 'Save as Lightroom preset…', click: menuSend('save-lr-preset') },
      { label: 'Import presets…', click: menuSend('import-presets') },
      { label: 'Import preset from a link…', click: menuSend('import-preset-link') },
      { type: 'separator' },
      { label: 'Save settings sidecar…', click: menuSend('save-sidecar') },
      { label: 'Load settings sidecar…', click: menuSend('load-sidecar') },
      { type: 'separator' },
      IS_MAC ? { role: 'close' } : { role: 'quit' }
    ]
  });
  template.push({
    label: 'Edit',
    submenu: [
      { label: 'Undo', accelerator: 'CmdOrCtrl+Z', click: menuSend('undo') },
      { label: 'Redo', accelerator: 'CmdOrCtrl+Shift+Z', click: menuSend('redo') },
      { type: 'separator' },
      { label: 'Copy settings', accelerator: 'CmdOrCtrl+Alt+C', click: menuSend('copy') },
      { label: 'Paste settings', accelerator: 'CmdOrCtrl+Alt+V', click: menuSend('paste') },
      { label: 'Reset this photo', accelerator: 'CmdOrCtrl+R', click: menuSend('reset') },
      { type: 'separator' },
      { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }
    ]
  });
  template.push({
    label: 'View',
    submenu: [
      { label: 'Fit', accelerator: 'CmdOrCtrl+0', click: menuSend('fit') },
      { label: 'Actual size (1:1)', accelerator: 'CmdOrCtrl+1', click: menuSend('one') },
      { label: 'Zoom in', accelerator: 'CmdOrCtrl+Plus', click: menuSend('zoom-in') },
      { label: 'Zoom out', accelerator: 'CmdOrCtrl+-', click: menuSend('zoom-out') },
      { type: 'separator' },
      { label: 'Show original', accelerator: 'CmdOrCtrl+B', click: menuSend('before') },
      { label: 'Show mask overlay', accelerator: 'CmdOrCtrl+M', click: menuSend('overlay') },
      { type: 'separator' },
      { label: 'Cull mode', accelerator: 'CmdOrCtrl+Shift+K', click: menuSend('cull') },
      { type: 'separator' },
      { label: 'Next photo', accelerator: 'CmdOrCtrl+Right', click: menuSend('next') },
      { label: 'Previous photo', accelerator: 'CmdOrCtrl+Left', click: menuSend('prev') },
      { type: 'separator' },
      { role: 'togglefullscreen' }, { role: 'toggleDevTools' }, { role: 'reload' }
    ]
  });
  template.push({
    label: 'Window',
    submenu: IS_MAC ? [{ role: 'minimize' }, { role: 'zoom' }, { type: 'separator' }, { role: 'front' }]
      : [{ role: 'minimize' }, { role: 'close' }]
  });
  template.push({
    label: 'Help',
    submenu: [
      { label: 'Keyboard shortcuts', click: menuSend('help') },
      { label: 'Show log file', click: () => { logLine('info', 'log opened from the menu'); shell.showItemInFolder(LOG_FILE()); } },
      { label: 'Open the manual', click: () => shell.openExternal('https://github.com/') }
    ]
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/* ---------- IPC ---------- */
ipcMain.handle('dialog:open', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Open photos',
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: 'All photos', extensions: [...STILL, ...RAW] },
      { name: 'Camera raw', extensions: RAW },
      { name: 'Standard images', extensions: STILL },
      { name: 'Presets and settings', extensions: ['slpreset', 'slcar', 'json', 'xmp', 'lrtemplate', 'zip'] },
      { name: 'Neural models', extensions: ['onnx', 'data', 'onnx_data'] },
      { name: 'All files', extensions: ['*'] }
    ]
  });
  if (r.canceled) return [];
  return describeAll(r.filePaths);
});

async function readOne(p) {
  try { return { path: p, name: path.basename(p), bytes: await fs.promises.readFile(p) }; }
  catch (e) { console.error('read failed', p, e); return null; }
}
/* Photos travel as paths and are read one at a time by whatever needs them.
   Handing the renderer every picked raw up front meant 25-60 MB each crossing
   IPC at once. Presets, sidecars and models are small and still come with bytes. */
async function describeAll(paths) {
  const out = await Promise.all(paths.map(p => isPhoto(p) ? { path: p, name: path.basename(p) } : readOne(p)));
  return out.filter(Boolean);
}
ipcMain.handle('file:read', async (_e, paths) => (await Promise.all(paths.map(readOne))).filter(Boolean));

/* ---------- profiles (renderer/profiles.js) ----------
   Imported .cube files and camera-matching profiles are kept as .cube files
   here, so every photo can use them and they outlive a reinstall. */
const profileId = f => 'cube:' + f;
ipcMain.handle('profiles:list', async () => {
  try {
    await fs.promises.mkdir(PROFILE_DIR, { recursive: true });
    const names = (await fs.promises.readdir(PROFILE_DIR)).filter(f => /\.cube$/i.test(f)).sort();
    const out = [];
    for (const f of names) {
      try {
        const text = await fs.promises.readFile(path.join(PROFILE_DIR, f), 'utf8');
        if (text.length > 8 * 1024 * 1024) continue;
        out.push({ id: profileId(f), file: f, text });
      } catch (e) { /* unreadable: skip */ }
    }
    return out;
  } catch (e) { return []; }
});
ipcMain.handle('profiles:save', async (_e, { name, text }) => {
  await fs.promises.mkdir(PROFILE_DIR, { recursive: true });
  const stem = String(name || 'Profile').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Profile';
  const f = stem + '.cube';
  // the same name replaces (re-matching a camera updates its profile); the id stays
  await fs.promises.writeFile(path.join(PROFILE_DIR, f), text, 'utf8');
  return profileId(f);
});
ipcMain.handle('profiles:delete', async (_e, id) => {
  const f = String(id || '').replace(/^cube:/, '');
  if (!f || f.includes('/') || f.includes('\\') || f.includes('..')) return false;
  try { await fs.promises.unlink(path.join(PROFILE_DIR, f)); return true; } catch { return false; }
});
ipcMain.handle('profiles:pick', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Import profiles (.cube)',
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: '3D LUT (.cube)', extensions: ['cube'] }, { name: 'All files', extensions: ['*'] }]
  });
  if (r.canceled) return [];
  const out = [];
  for (const p of r.filePaths) {
    try {
      const st = await fs.promises.stat(p);
      if (st.size > 8 * 1024 * 1024) { out.push({ name: path.basename(p), error: 'over 8 MB — too big for a 3D LUT' }); continue; }
      out.push({ name: path.basename(p), text: await fs.promises.readFile(p, 'utf8') });
    } catch (e) { out.push({ name: path.basename(p), error: e.message }); }
  }
  return out;
});

/* ---------- presets from other editors and from the web ----------
   Presets found online come as Lightroom .xmp / .lrtemplate files, Lightroom
   mobile .dng files, or a .zip of them. These arrive in the renderer with their
   bytes, where presetimport.js reads them. */
const PRESET_EXT = ['xmp', 'lrtemplate', 'dng', 'zip', 'slpreset', 'json'];
ipcMain.handle('presets:pick', async () => {
  const st = readStore();
  const r = await dialog.showOpenDialog(win, {
    title: 'Import presets',
    defaultPath: st.lastPresetDir || app.getPath('downloads'),
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: 'Presets (Lightroom, Lightroom mobile, Safelight, zip packs)', extensions: PRESET_EXT },
      { name: 'All files', extensions: ['*'] }
    ]
  });
  if (r.canceled || !r.filePaths.length) return [];
  st.lastPresetDir = path.dirname(r.filePaths[0]); writeStore(st);
  const out = [];
  for (const p of r.filePaths) {
    try {
      const s = await fs.promises.stat(p);
      if (s.size > 200 * 1024 * 1024) { out.push({ name: path.basename(p), error: 'over 200 MB — too big to be a preset' }); continue; }
      out.push({ name: path.basename(p), bytes: await fs.promises.readFile(p) });
    } catch (e) { out.push({ name: path.basename(p), error: e.message }); }
  }
  return out;
});

/* share links that open a web page are rewritten to the file they point at */
function directLink(u) {
  const url = new URL(u);
  const h = url.hostname.replace(/^www\./, '');
  if (h === 'dropbox.com' || h.endsWith('.dropbox.com')) { url.searchParams.set('dl', '1'); return url.href; }
  if (h === 'drive.google.com') {
    const m = /\/file\/d\/([^/]+)/.exec(url.pathname);
    const id = m ? m[1] : url.searchParams.get('id');
    if (id) return 'https://drive.usercontent.google.com/download?export=download&confirm=t&id=' + encodeURIComponent(id);
  }
  if (h === 'github.com' && /\/blob\//.test(url.pathname)) {
    return 'https://raw.githubusercontent.com' + url.pathname.replace('/blob/', '/');
  }
  return url.href;
}

ipcMain.handle('presets:fetch', async (_e, link) => {
  let u;
  try { u = new URL(String(link).trim()); } catch { return { error: 'that is not a web address' }; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return { error: 'only http and https links can be downloaded' };
  try {
    const href = directLink(u.href);
    const res = await net.fetch(href, { redirect: 'follow', headers: { 'User-Agent': 'Safelight/' + app.getVersion() } });
    if (!res.ok) return { error: `the site answered ${res.status} ${res.statusText || ''}`.trim() };
    const len = parseInt(res.headers.get('content-length') || '0', 10);
    if (len > 200 * 1024 * 1024) return { error: 'that file is over 200 MB — too big to be a preset' };
    const bytes = Buffer.from(await res.arrayBuffer());
    const type = (res.headers.get('content-type') || '').toLowerCase();
    const head = bytes.subarray(0, 512).toString('latin1').trimStart().toLowerCase();
    if (type.includes('text/html') || head.startsWith('<!doctype html') || head.startsWith('<html')) {
      return { error: 'that link opens a web page, not a file. Use the download button on the page, then choose Import… and pick the file you downloaded.' };
    }
    // a name from the server if it gave one, otherwise from the address
    let name = '';
    const cd = res.headers.get('content-disposition') || '';
    const m = /filename\*=(?:UTF-8'')?([^;]+)/i.exec(cd) || /filename="?([^";]+)"?/i.exec(cd);
    if (m) { try { name = decodeURIComponent(m[1].trim()); } catch { name = m[1].trim(); } }
    if (!name) name = decodeURIComponent(path.basename(new URL(res.url || href).pathname)) || 'preset';
    if (!/\.[a-z0-9]{2,10}$/i.test(name)) {
      // no extension: sniff a zip or an XMP packet
      if (bytes[0] === 0x50 && bytes[1] === 0x4b) name += '.zip';
      else if (/<x:xmpmeta|camera-raw-settings/.test(bytes.subarray(0, 4096).toString('latin1'))) name += '.xmp';
    }
    return { name, bytes };
  } catch (e) {
    return { error: 'could not download it — ' + (e && e.message || e) };
  }
});

ipcMain.handle('dialog:save', async (_e, { defaultName, filters, bytes }) => {
  const st = readStore();
  const r = await dialog.showSaveDialog(win, {
    title: 'Export photo',
    defaultPath: path.join(st.lastExportDir || app.getPath('pictures'), defaultName),
    filters
  });
  if (r.canceled || !r.filePath) return null;
  await fs.promises.writeFile(r.filePath, Buffer.from(bytes));
  st.lastExportDir = path.dirname(r.filePath); writeStore(st);
  return r.filePath;
});

ipcMain.handle('dialog:folder', async () => {
  const st = readStore();
  const r = await dialog.showOpenDialog(win, {
    title: 'Choose an export folder', properties: ['openDirectory', 'createDirectory'],
    defaultPath: st.lastExportDir || app.getPath('pictures')
  });
  if (r.canceled || !r.filePaths[0]) return null;
  st.lastExportDir = r.filePaths[0]; writeStore(st);
  return r.filePaths[0];
});

ipcMain.handle('file:write', async (_e, { dir, name, bytes }) => {
  const p = path.join(dir, name);
  await fs.promises.writeFile(p, Buffer.from(bytes));
  return p;
});

ipcMain.handle('folder:scan', (_e, dir) => {
  const exts = new Set([...STILL, ...RAW]);
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
  catch (e) { return { error: e.message, dir }; }
  const folders = entries
    .filter(e => e.isDirectory() && !e.name.startsWith('.'))
    .map(e => ({ name: e.name, path: path.join(dir, e.name) }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const files = entries
    .filter(e => e.isFile() && exts.has(path.extname(e.name).slice(1).toLowerCase()))
    .map(e => ({ name: e.name, path: path.join(dir, e.name) }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const parent = path.dirname(dir);
  return { dir, name: path.basename(dir) || dir, parent: parent === dir ? null : parent, folders, files };
});

ipcMain.handle('folder:pick', async () => {
  const st = readStore();
  const r = await dialog.showOpenDialog(win, {
    title: 'Open a folder of photos',
    properties: ['openDirectory'],
    defaultPath: st.lastFolder || app.getPath('pictures')
  });
  if (r.canceled || !r.filePaths[0]) return null;
  st.lastFolder = r.filePaths[0]; writeStore(st);
  return r.filePaths[0];
});

/* ---------- culling: keepers move to a folder of their own ----------
   Nothing is ever overwritten, a move across drives copies before it deletes,
   and a photo's edits follow it to its new path. */
ipcMain.handle('dialog:cullOut', async () => {
  const st = readStore();
  const r = await dialog.showOpenDialog(win, {
    title: 'Choose a folder for the photos you keep',
    properties: ['openDirectory', 'createDirectory'],
    defaultPath: st.cullOut || app.getPath('pictures')
  });
  if (r.canceled || !r.filePaths[0]) return null;
  st.cullOut = r.filePaths[0]; writeStore(st);
  return r.filePaths[0];
});

async function freeName(dir, name) {
  const ext = path.extname(name), base = name.slice(0, name.length - ext.length);
  for (let n = 1; n < 1000; n++) {
    const dest = path.join(dir, n === 1 ? name : `${base} (${n})${ext}`);
    try { await fs.promises.access(dest); } catch { return dest; }
  }
  throw new Error('too many files by that name in the destination');
}

async function moveOne(from, toDir, toName) {
  await fs.promises.mkdir(toDir, { recursive: true });
  const dest = await freeName(toDir, toName || path.basename(from));
  try {
    await fs.promises.rename(from, dest);
  } catch (e) {
    if (e.code !== 'EXDEV') throw e;
    // a different drive: copy, check it arrived whole, and only then remove the original
    const st = await fs.promises.stat(from);
    await fs.promises.copyFile(from, dest, fs.constants.COPYFILE_EXCL);
    const got = await fs.promises.stat(dest);
    if (got.size !== st.size) {
      await fs.promises.unlink(dest).catch(() => { });
      throw new Error('the copy came out a different size, so the original was left alone');
    }
    await fs.promises.utimes(dest, st.atime, st.mtime).catch(() => { });   // keeps its cached thumbnail
    await fs.promises.unlink(from);
  }
  return dest;
}

function moveEditRecord(from, to) {
  try {
    const src = editFile(from);
    if (!fs.existsSync(src)) return;
    const rec = JSON.parse(fs.readFileSync(src, 'utf8'));
    writeEditSync(to, rec);
    fs.unlinkSync(src);
  } catch (e) { console.error('could not move the edit record', e); }
}

/* system error codes, said plainly */
function moveTrouble(e) {
  const by = {
    ENOENT: 'the file is not there any more',
    EPERM: 'Windows would not let go of the file — is it open somewhere else?',
    EACCES: 'no permission to move that file',
    EBUSY: 'the file is in use by another program',
    ENOSPC: 'the destination drive is full',
    EROFS: 'the destination is read-only'
  }[e.code];
  return by || e.message;
}

/* sidecars written by Lightroom/Capture One (.xmp) and by us (.slcar) travel with their photo,
   renamed to match if the photo had to take a numbered name */
async function moveSidecars(from, to) {
  const ext = path.extname(from), base = from.slice(0, from.length - ext.length);
  const toExt = path.extname(to), toBase = to.slice(0, to.length - toExt.length);
  const seen = new Set();
  for (const [stem, target] of [[base, toBase], [from, to]]) {
    for (const sx of ['.xmp', '.XMP', '.slcar']) {
      const sp = stem + sx;
      if (seen.has(sp.toLowerCase())) continue;
      seen.add(sp.toLowerCase());
      try { await fs.promises.access(sp); } catch { continue; }
      try { await moveOne(sp, path.dirname(to), path.basename(target + sx)); }
      catch (e) { console.warn('sidecar move failed', sp, e.message); }
    }
  }
}

ipcMain.handle('cull:move', async (_e, items) => {
  const out = [];
  for (const it of items) {
    try {
      const to = await moveOne(it.from, it.toDir, it.toName);
      moveEditRecord(it.from, to);
      await moveSidecars(it.from, to);
      out.push({ from: it.from, to });
    } catch (e) {
      out.push({ from: it.from, error: moveTrouble(e) });
    }
  }
  return out;
});

/* ---------- batch denoise: a raw is replaced by its denoised .fedr ----------
   The new file is written beside the raw under a temporary name and only
   renamed into place once it is complete. The raw itself is never deleted:
   it moves into an "Originals" folder next to it, with its sidecars, so the
   swap can always be undone by hand. The photo's edits move to the new file. */
ipcMain.handle('denoise:commit', async (_e, { raw, bytes }) => {
  const dir = path.dirname(raw);
  const stem = path.basename(raw, path.extname(raw));
  let tmp = null;
  try {
    await fs.promises.access(raw);                      // moved or culled away meanwhile: nothing to replace
    tmp = path.join(dir, '.' + stem + '.fedr.' + process.pid + '.part');
    await fs.promises.writeFile(tmp, Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    const dest = await freeName(dir, stem + '.fedr');
    await fs.promises.rename(tmp, dest);
    tmp = null;
    let original = null;
    try {
      original = await moveOne(raw, path.join(dir, 'Originals'));
      await moveSidecars(raw, original);
    } catch (e) {
      // the denoised file is in place but the raw could not move: take the new file back out
      await fs.promises.unlink(dest).catch(() => { });
      throw e;
    }
    moveEditRecord(raw, dest);
    return { ok: true, fedr: dest, original };
  } catch (e) {
    if (tmp) await fs.promises.unlink(tmp).catch(() => { });
    return { ok: false, error: moveTrouble(e) };
  }
});

/* a batch denoise keeps the computer from sleeping: sleep stops the GPU and can lose it */
let _awake = null;
ipcMain.handle('power:keepAwake', (_e, on) => {
  if (on && _awake == null) _awake = powerSaveBlocker.start('prevent-app-suspension');
  if (!on && _awake != null) { powerSaveBlocker.stop(_awake); _awake = null; }
  return _awake != null;
});

ipcMain.handle('asset:read', (_e, rel) => {
  // only ever from the app's own renderer directory
  const base = path.join(__dirname, '..', 'renderer');
  const p = path.normalize(path.join(base, rel));
  if (!p.startsWith(base)) return null;
  try { return { bytes: fs.readFileSync(p) }; } catch (e) { return null; }
});

ipcMain.handle('store:get', () => readStore());
ipcMain.handle('store:set', (_e, obj) => { writeStore(Object.assign(readStore(), obj)); return true; });

/* ---------- embedded previews and the thumbnail cache ---------- */
const sha1 = s => crypto.createHash('sha1').update(s).digest('hex');

ipcMain.handle('preview:get', async (_e, { path: p, want }) => {
  const ext = path.extname(p).slice(1).toLowerCase();
  if (ext === 'fedr') return null;
  if (ext === 'png' || ext === 'webp') {
    const f = await readOne(p);
    return f && { bytes: f.bytes, orientation: 0 };
  }
  return extractPreview(p, want === 'thumb' ? 'thumb' : 'large');
});

async function thumbKey(p) {
  const st = await fs.promises.stat(p);
  return sha1(`${p}|${st.size}|${st.mtimeMs}`);     // a re-saved file gets a fresh thumbnail
}
ipcMain.handle('thumb:get', async (_e, p) => {
  try {
    const key = await thumbKey(p);
    try { return { bytes: await fs.promises.readFile(path.join(THUMB_DIR, key + '.jpg')), cached: true }; }
    catch { /* not cached yet */ }
    const ext = path.extname(p).slice(1).toLowerCase();
    if (ext === 'fedr') return null;
    if (ext === 'png' || ext === 'webp') { const f = await readOne(p); return f && { bytes: f.bytes, orientation: 0 }; }
    return await extractPreview(p, 'thumb');
  } catch (e) { return null; }
});
ipcMain.handle('thumb:put', async (_e, { path: p, bytes }) => {
  try {
    await fs.promises.mkdir(THUMB_DIR, { recursive: true });
    await fs.promises.writeFile(path.join(THUMB_DIR, (await thumbKey(p)) + '.jpg'), Buffer.from(bytes));
  } catch (e) { /* the cache is an optimisation */ }
  return true;
});
async function pruneThumbs(keep) {
  try {
    const names = await fs.promises.readdir(THUMB_DIR);
    if (names.length <= keep) return;
    const stats = await Promise.all(names.map(async n => {
      try { return { n, t: (await fs.promises.stat(path.join(THUMB_DIR, n))).mtimeMs }; } catch { return null; }
    }));
    const old = stats.filter(Boolean).sort((a, b) => a.t - b.t).slice(0, names.length - keep);
    for (const o of old) await fs.promises.unlink(path.join(THUMB_DIR, o.n)).catch(() => { });
  } catch (e) { /* nothing cached yet */ }
}

/* ---------- decoded raws ----------
   Demosaicing a raw takes 20-30 s. Once a raw has been decoded its linear pixels
   are kept here as a compressed .fedr, keyed by path, size and modification time
   (a changed file is decoded afresh), so opening it again takes a moment. The
   cache trims itself, least recently opened first, to at most 25 GB and never
   more than a quarter of the free space on its drive. */
const DECODE_CAP = 25 * 1024 ** 3;
async function decodedFile(p) {
  const st = await fs.promises.stat(p);
  return path.join(DECODE_DIR, sha1(`${p}|${st.size}|${st.mtimeMs}`) + '.fedr');
}
ipcMain.handle('decoded:has', async (_e, paths) => {
  let have;
  try { have = new Set(await fs.promises.readdir(DECODE_DIR)); } catch { return {}; }
  const out = {};
  await Promise.all(paths.map(async p => {
    try { if (have.has(path.basename(await decodedFile(p)))) out[p] = true; } catch { /* gone */ }
  }));
  return out;
});
ipcMain.handle('decoded:get', async (_e, p) => {
  try {
    const f = await decodedFile(p);
    const bytes = await fs.promises.readFile(f);
    const now = new Date();
    fs.promises.utimes(f, now, now).catch(() => { });     // recently opened stays longest
    return { bytes };
  } catch { return null; }
});
ipcMain.handle('decoded:put', async (_e, { path: p, bytes }) => {
  try {
    await fs.promises.mkdir(DECODE_DIR, { recursive: true });
    const f = await decodedFile(p);
    const tmp = f + '.' + process.pid + '.' + Date.now() + '.part';
    await fs.promises.writeFile(tmp, Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    await fs.promises.rename(tmp, f);
    scheduleDecodedPrune();
    return true;
  } catch (e) { console.error('decoded cache write failed', e); return false; }
});
ipcMain.handle('decoded:usage', async () => {
  try {
    let total = 0, n = 0;
    for (const name of await fs.promises.readdir(DECODE_DIR)) {
      try { total += (await fs.promises.stat(path.join(DECODE_DIR, name))).size; n++; } catch { }
    }
    return { bytes: total, files: n, cap: await decodedCap() };
  } catch { return { bytes: 0, files: 0, cap: await decodedCap() }; }
});
ipcMain.handle('decoded:clear', async () => {
  try { for (const name of await fs.promises.readdir(DECODE_DIR)) await fs.promises.unlink(path.join(DECODE_DIR, name)).catch(() => { }); }
  catch { }
  return true;
});
async function decodedCap() {
  try {
    await fs.promises.mkdir(DECODE_DIR, { recursive: true });
    const sf = await fs.promises.statfs(DECODE_DIR);
    const free = sf.bavail * sf.bsize;
    return Math.min(DECODE_CAP, Math.max(2 * 1024 ** 3, free * 0.25));
  } catch { return 8 * 1024 ** 3; }
}
let _pruneTimer = null, _pruning = false;
function scheduleDecodedPrune() {
  clearTimeout(_pruneTimer);
  _pruneTimer = setTimeout(pruneDecoded, 3000);
}
async function pruneDecoded() {
  if (_pruning) return;
  _pruning = true;
  try {
    const names = await fs.promises.readdir(DECODE_DIR);
    const stats = (await Promise.all(names.map(async n => {
      try { const st = await fs.promises.stat(path.join(DECODE_DIR, n)); return { n, size: st.size, t: st.mtimeMs }; } catch { return null; }
    }))).filter(Boolean);
    // leftovers of a write that never finished
    for (const s of stats) if (s.n.endsWith('.part') && Date.now() - s.t > 3600e3) await fs.promises.unlink(path.join(DECODE_DIR, s.n)).catch(() => { });
    const cap = await decodedCap();
    let total = stats.reduce((a, s) => a + s.size, 0);
    for (const s of stats.filter(s => s.n.endsWith('.fedr')).sort((a, b) => a.t - b.t)) {
      if (total <= cap) break;
      await fs.promises.unlink(path.join(DECODE_DIR, s.n)).catch(() => { });
      total -= s.size;
    }
  } catch (e) { /* nothing cached yet */ }
  finally { _pruning = false; }
}

/* ---------- per-photo edits ----------
   Edits never touch the original file. Each edited photo gets a small record here,
   keyed by its absolute path, so a look survives switching photos, closing the
   folder and quitting — and is only ever baked into pixels by an export. */
const editFile = p => path.join(EDIT_DIR, sha1(p) + '.json');

function writeEditSync(p, record) {
  const f = editFile(p);
  if (!record) { try { fs.unlinkSync(f); } catch { } return; }
  fs.mkdirSync(EDIT_DIR, { recursive: true });
  fs.writeFileSync(f + '.tmp', JSON.stringify(Object.assign({}, record, { path: p })));
  fs.renameSync(f + '.tmp', f);
}
async function writeEdit(p, record) {
  const f = editFile(p);
  if (!record) { await fs.promises.unlink(f).catch(() => { }); return; }
  await fs.promises.mkdir(EDIT_DIR, { recursive: true });
  // write-then-rename, so a crash mid-write never leaves a half record behind
  const tmp = f + '.' + process.pid + '.' + Date.now() + '.tmp';
  await fs.promises.writeFile(tmp, JSON.stringify(Object.assign({}, record, { path: p })));
  await fs.promises.rename(tmp, f);
}

ipcMain.handle('edits:get', async (_e, paths) => {
  let have;
  try { have = new Set(await fs.promises.readdir(EDIT_DIR)); } catch { return {}; }
  const out = {};
  const want = paths.filter(p => have.has(sha1(p) + '.json'));
  for (let i = 0; i < want.length; i += 32) {
    await Promise.all(want.slice(i, i + 32).map(async p => {
      try {
        const r = JSON.parse(await fs.promises.readFile(editFile(p), 'utf8'));
        if (r && r.path === p) out[p] = r;
      } catch (e) { /* unreadable record: treat the photo as unedited */ }
    }));
  }
  return out;
});
ipcMain.handle('edits:set', (_e, { path: p, record }) => writeEdit(p, record).then(() => true, e => { console.error('edit write failed', e); return false; }));
// used while the window is closing, when an async write might not finish
ipcMain.on('edits:flushSync', (e, list) => {
  try { for (const { path: p, record } of list) writeEditSync(p, record); } catch (err) { console.error('edit flush failed', err); }
  e.returnValue = true;
});

/* edits used to live inside safelight.json, rewritten whole on every change */
function migrateEdits() {
  const st = readStore();
  if (!st.edits) return;
  try {
    for (const p of Object.keys(st.edits)) {
      if (!fs.existsSync(editFile(p))) writeEditSync(p, { settings: st.edits[p] });
    }
    delete st.edits;
    writeStore(st);
  } catch (e) { console.error('edit migration failed', e); }
}
ipcMain.handle('app:info', () => ({ version: app.getVersion(), platform: process.platform, electron: process.versions.electron }));
// sizes how many raw decoders may run at once (renderer/loader.js)
ipcMain.handle('app:memory', () => ({ total: require('os').totalmem(), free: require('os').freemem() }));
ipcMain.handle('shell:reveal', (_e, p) => { shell.showItemInFolder(p); });

/* ---------- app lifecycle ---------- */
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();
else {
  app.on('second-instance', async (_e, argv) => {
    const files = argv.slice(1).filter(a => !a.startsWith('-') && fs.existsSync(a));
    if (files.length) send('open-files', await describeAll(files));
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
  });
  app.on('open-file', async (e, p) => {    // macOS: double-click / drop on the dock icon
    e.preventDefault();
    try {
      if (fs.statSync(p).isDirectory()) { send('open-folder', p); return; }
    } catch (err) { return; }
    const [f] = await describeAll([p]); if (!f) return;
    if (win && !win.isDestroyed()) send('open-files', [f]); else queued.push(f);
  });
  app.whenReady().then(async () => {
    migrateEdits();
    buildMenu();
    createWindow();
    pruneThumbs(8000);
    pruneDecoded();
    const files = process.argv.slice(1).filter(a => !a.startsWith('-') && fs.existsSync(a) && fs.statSync(a).isFile());
    if (files.length) queued.push(...await describeAll(files));
    app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
  });
  app.on('window-all-closed', () => { if (!IS_MAC) app.quit(); });
}