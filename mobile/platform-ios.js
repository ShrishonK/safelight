/* ============================================================
   platform-ios.js — Safelight's window.native for iPhone
   ------------------------------------------------------------
   On the desktop, Electron's preload gives the editor window.native:
   files, folders, saved edits, thumbnails, settings. This is the
   same interface for the iPhone app (Capacitor), so the editor runs
   unchanged:

     - Photos you import are copied into the app's own library
       (Library/Safelight/photos), so they and their edits stay put
       whatever happens to the original in Photos.
     - Edits, thumbnails, settings, profiles: files beside them.
     - Exports go straight into Photos (the Media plugin), or out
       through the share sheet when that isn't possible.

   Outside the app (a desktop browser with ?mobile=1, for testing
   the phone layout) the same calls are kept in IndexedDB.
   Loaded before every other script; does nothing under Electron.
   ============================================================ */
(function () {
  'use strict';
  const cap = window.Capacitor;
  const isNative = !!(cap && cap.isNativePlatform && cap.isNativePlatform());
  const forced = /[?&]mobile=1/.test(location.search);
  if (window.native || (!isNative && !forced)) return;

  window.MOBILE = true;
  document.documentElement.classList.add('mobile');
  if (isNative) document.documentElement.classList.add('ios');

  const LIB = '/Library';                                // the one folder the editor sees
  const STILL = /\.(jpe?g|heic|heif|png|webp|tiff?|avif)$/i;
  const RAW = /\.(dng|cr2|cr3|nef|arw|raf|rw2|orf|pef|srw)$/i;
  const call = (plugin, method, opts) => cap.nativePromise(plugin, method, opts || {});

  /* ---------- storage: the app's files, or IndexedDB in a browser ---------- */
  const B64 = 3 * 1024 * 1024;                           // base64 in pieces: one 40 MB string would be slow
  function toB64(u8) {
    let s = '';
    for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(s);
  }
  const capStore = {
    dir: 'LIBRARY', root: 'Safelight/',
    async put(rel, bytes) {
      const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      const path = this.root + rel;
      await call('Filesystem', 'writeFile', { path, data: toB64(u8.subarray(0, B64)), directory: this.dir, recursive: true });
      for (let i = B64; i < u8.length; i += B64) await call('Filesystem', 'appendFile', { path, data: toB64(u8.subarray(i, i + B64)), directory: this.dir });
    },
    async get(rel) {
      try {
        const { uri } = await call('Filesystem', 'getUri', { path: this.root + rel, directory: this.dir });
        const r = await fetch(cap.convertFileSrc(uri));
        if (!r.ok) return null;
        return new Uint8Array(await r.arrayBuffer());
      } catch { return null; }
    },
    async uri(rel) { return (await call('Filesystem', 'getUri', { path: this.root + rel, directory: this.dir })).uri; },
    async putText(rel, text) { await call('Filesystem', 'writeFile', { path: this.root + rel, data: text, directory: this.dir, encoding: 'utf8', recursive: true }); },
    async getText(rel) { try { return (await call('Filesystem', 'readFile', { path: this.root + rel, directory: this.dir, encoding: 'utf8' })).data; } catch { return null; } },
    async list(dir) {
      try { return ((await call('Filesystem', 'readdir', { path: this.root + dir, directory: this.dir })).files || []).map(f => typeof f === 'string' ? f : f.name); }
      catch { return []; }
    },
    async del(rel) { try { await call('Filesystem', 'deleteFile', { path: this.root + rel, directory: this.dir }); } catch { } }
  };
  const idbStore = {
    db: null,
    open() {
      return this.db || (this.db = new Promise((res, rej) => {
        const r = indexedDB.open('safelight-mobile', 1);
        r.onupgradeneeded = () => r.result.createObjectStore('f');
        r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
      }));
    },
    async tx(mode, fn) {
      const db = await this.open();
      return new Promise((res, rej) => { const t = db.transaction('f', mode), q = fn(t.objectStore('f')); t.oncomplete = () => res(q && q.result); t.onerror = () => rej(t.error); });
    },
    put(rel, bytes) { return this.tx('readwrite', s => s.put(bytes instanceof Uint8Array ? bytes.slice() : new Uint8Array(bytes), rel)); },
    async get(rel) { const v = await this.tx('readonly', s => s.get(rel)); return v == null ? null : (typeof v === 'string' ? new TextEncoder().encode(v) : new Uint8Array(v)); },
    async uri(rel) { const b = await this.get(rel); return b ? URL.createObjectURL(new Blob([b])) : null; },
    putText(rel, text) { return this.tx('readwrite', s => s.put(text, rel)); },
    async getText(rel) { const v = await this.tx('readonly', s => s.get(rel)); return v == null ? null : (typeof v === 'string' ? v : new TextDecoder().decode(v)); },
    async list(dir) { const keys = await this.tx('readonly', s => s.getAllKeys()); return keys.filter(k => k.startsWith(dir + '/')).map(k => k.slice(dir.length + 1)).filter(k => !k.includes('/')); },
    del(rel) { return this.tx('readwrite', s => s.delete(rel)); }
  };
  const FS = isNative ? capStore : idbStore;

  /* ---------- the library ----------
     A photo's path is /Library/<id>__<its name>; the id keeps two IMG_0001.JPG apart
     and sorts newest first. */
  const newId = () => (9e12 - Date.now()).toString(36).padStart(9, '0') + Math.random().toString(36).slice(2, 6);
  const keyOf = p => String(p).replace(/^\/Library\//, '');
  const nameOf = p => { const k = keyOf(p); const i = k.indexOf('__'); return i >= 0 ? k.slice(i + 2) : k; };
  const idOf = p => keyOf(p).split('__')[0];

  // the picker: an <input type=file> opened from the tap itself (iOS insists on the gesture)
  function pick(accept, multiple) {
    return new Promise(resolve => {
      const inp = document.createElement('input');
      inp.type = 'file'; inp.accept = accept; inp.multiple = !!multiple;
      inp.style.display = 'none';
      document.body.append(inp);
      let done = false;
      const finish = files => { if (done) return; done = true; inp.remove(); resolve(files); };
      inp.addEventListener('change', () => finish([...inp.files]));
      inp.addEventListener('cancel', () => finish([]));
      inp.click();
    });
  }
  // a small thumbnail made while the photo is in hand, so the library never decodes a full file to show it
  async function makeThumb(file) {
    try {
      const bmp = await createImageBitmap(file);
      const k = 360 / Math.max(bmp.width, bmp.height);
      const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(bmp.width * Math.min(1, k))); c.height = Math.max(1, Math.round(bmp.height * Math.min(1, k)));
      c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height); bmp.close && bmp.close();
      const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.8));
      c.width = c.height = 1;
      return blob ? new Uint8Array(await blob.arrayBuffer()) : null;
    } catch { return null; }
  }
  async function importFiles(files, onProgress) {
    const out = [];
    let i = 0;
    for (const f of files) {
      i++;
      if (onProgress) onProgress(i, files.length, f.name);
      const name = (f.name || 'photo.jpg').replace(/[\\/:*?"<>|]+/g, '_');
      if (!STILL.test(name) && !RAW.test(name)) {
        // presets, sidecars, profiles: handed over with their bytes, not kept in the library
        out.push({ name, path: '', bytes: new Uint8Array(await f.arrayBuffer()) });
        continue;
      }
      const key = newId() + '__' + name;
      await FS.put('photos/' + key, new Uint8Array(await f.arrayBuffer()));
      if (STILL.test(name)) { const t = await makeThumb(f); if (t) await FS.put('thumbs/' + key + '.jpg', t); }
      out.push({ name, path: LIB + '/' + key });
    }
    return out;
  }
  const progress = (i, n, name) => { if (typeof toast === 'function' && n > 1) toast(`Importing ${i} of ${n}…`); };

  /* ---------- exports: into Photos ---------- */
  const shareQueue = [];
  async function savePhoto(name, bytes) {
    const rel = 'exports/' + Date.now().toString(36) + '_' + name;
    await FS.put(rel, bytes);
    if (!isNative) {                                   // browser testing: a download
      const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([bytes])); a.download = name; a.click();
      return name;
    }
    const uri = await FS.uri(rel);
    const isImage = /\.(jpe?g|png|tiff?|heic|webp)$/i.test(name);
    if (isImage) {
      try {
        await call('Media', 'savePhoto', { path: uri, fileName: name.replace(/\.[^.]+$/, '') });
        FS.del(rel);
        if (typeof toast === 'function') toast('Saved to Photos');
        return name;
      } catch (e) { console.warn('Photos refused the export; using the share sheet', e); }
    }
    await call('Share', 'share', { title: name, files: [uri] }).catch(e => { if (!/cancel/i.test(String(e && e.message))) throw e; });
    return name;
  }

  /* ---------- settings ---------- */
  let store = null;
  async function readStore() {
    if (store) return store;
    const t = await FS.getText('store.json');
    try { store = t ? JSON.parse(t) : {}; } catch { store = {}; }
    if (!t) { try { store = JSON.parse(localStorage.getItem('safelight.store') || '{}'); } catch { } }
    return store;
  }
  let storeTimer = 0;
  function writeStore() {
    // the settings as they are now, not as they are when the timer fires
    const text = JSON.stringify(store);
    try { localStorage.setItem('safelight.store', text); } catch { }
    clearTimeout(storeTimer);
    storeTimer = setTimeout(() => FS.putText('store.json', text).catch(e => console.warn('settings not saved', e)), 300);
  }

  const menuCbs = [], openCbs = [];
  const editKey = p => 'edits/' + idOf(p) + '.json';

  window.native = {
    isIOS: isNative, mobile: true,
    info: async () => ({ version: '1.12.1', platform: isNative ? 'ios' : 'web', mobile: true }),
    storeGet: async () => Object.assign({ lastFolder: LIB }, await readStore()),
    storeSet: async obj => { await readStore(); Object.assign(store, obj); writeStore(); return true; },
    readAsset: async rel => {
      try { const r = await fetch(rel); return r.ok ? { bytes: new Uint8Array(await r.arrayBuffer()) } : null; } catch { return null; }
    },

    // opening = importing into the library
    openDialog: async () => importFiles(await pick('image/*,.dng,.DNG,.cr2,.cr3,.nef,.arw,.raf,.rw2,.orf,.xmp,.lrtemplate,.slpreset,.slcar,.zip,.cube', true), progress),
    pickFolder: async () => LIB,
    scanFolder: async dir => {
      const names = (await FS.list('photos')).filter(n => n.includes('__')).sort();
      return { dir: LIB, name: 'Library', parent: null, folders: [], files: names.map(k => ({ name: nameOf(k), path: LIB + '/' + k })) };
    },
    pathForFile: () => '',
    readFiles: async paths => (await Promise.all(paths.map(async p => {
      const bytes = await FS.get('photos/' + keyOf(p));
      return bytes ? { path: p, name: nameOf(p), bytes } : null;
    }))).filter(Boolean),

    // a still photo needs no separate preview. A raw does: iOS's own decoder
    // (ImageIO, through the web view) shows it at once while ours develops it properly
    previewGet: async p => {
      if (!RAW.test(nameOf(p))) return null;
      const bytes = await FS.get('photos/' + keyOf(p));
      return bytes ? { bytes, orientation: 1 } : null;
    },
    thumbGet: async p => { const b = await FS.get('thumbs/' + keyOf(p) + '.jpg'); return b ? { bytes: b, cached: true } : null; },
    thumbPut: async (p, bytes) => { await FS.put('thumbs/' + keyOf(p) + '.jpg', bytes).catch(() => { }); return true; },

    editsGet: async paths => {
      const out = {};
      await Promise.all(paths.map(async p => {
        const t = await FS.getText(editKey(p));
        if (t) { try { const r = JSON.parse(t); if (r && r.path === p) out[p] = r; } catch { } }
      }));
      return out;
    },
    editsSet: async (p, record) => {
      try {
        if (record) await FS.putText(editKey(p), JSON.stringify(Object.assign({}, record, { path: p })));
        else await FS.del(editKey(p));
        return true;
      } catch (e) { console.error('edit write failed', e); return false; }
    },
    // there is no synchronous file write here: start the writes, the app keeps running long enough
    editsFlushSync: list => { for (const { path, record } of list || []) window.native.editsSet(path, record); return true; },

    saveAs: async (defaultName, _filters, bytes) => savePhoto(defaultName, bytes),
    chooseFolder: async () => '/Photos',
    writeInto: async (_dir, name, bytes) => savePhoto(name, bytes),
    reveal: async () => { if (typeof toast === 'function') toast('Exports are in the Photos app'); },

    pickPresets: async () => (await Promise.all((await pick('.xmp,.lrtemplate,.slpreset,.zip,.json,.dng', true)).map(async f => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) })))),
    fetchPreset: async url => {
      try {
        const r = await call('CapacitorHttp', 'request', { url, method: 'GET', responseType: 'arraybuffer' });
        if (r.status >= 400) return { error: `the site answered ${r.status}` };
        const bin = atob(r.data), bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const name = decodeURIComponent(new URL(r.url || url).pathname.split('/').pop() || 'preset');
        return { name: /\.[a-z0-9]{2,10}$/i.test(name) ? name : name + (bytes[0] === 0x50 ? '.zip' : '.xmp'), bytes };
      } catch (e) { return { error: 'could not download it — ' + (e && e.message || e) }; }
    },
    profilesList: async () => {
      const out = [];
      for (const f of (await FS.list('profiles')).filter(n => /\.cube$/i.test(n)).sort()) {
        const text = await FS.getText('profiles/' + f);
        if (text) out.push({ id: 'cube:' + f, name: f.replace(/\.cube$/i, ''), text });
      }
      return out;
    },
    profilesSave: async (name, text) => {
      const stem = String(name || 'Profile').replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 80) || 'Profile';
      await FS.putText('profiles/' + stem + '.cube', text);
      return 'cube:' + stem + '.cube';
    },
    profilesDelete: async id => { const f = String(id).replace(/^cube:/, ''); if (!f || /[\\/]|\.\./.test(f)) return false; await FS.del('profiles/' + f); return true; },
    profilesPick: async () => Promise.all((await pick('.cube', true)).map(async f => ({ name: f.name, text: await f.text() }))),

    // not on the phone: neural denoise, moving culled files, the decoded-raw cache
    denoiseCommit: async () => { throw new Error('neural denoise runs on the desktop app'); },
    pickCullOut: async () => null,
    cullMove: async () => [],
    keepAwake: async () => true,
    decodedHas: async () => ({}), decodedGet: async () => null, decodedPut: async () => true,
    decodedUsage: async () => ({ bytes: 0, files: 0, cap: 0 }), decodedClear: async () => true,

    onMenu: cb => menuCbs.push(cb),
    onOpenFiles: cb => openCbs.push(cb),
    onOpenFolder: () => { },

    // iPhone only: what the phone's own toolbar uses
    menu: cmd => menuCbs.forEach(cb => cb(cmd)),
    importFiles: files => importFiles(files, progress),
    removeFromLibrary: async p => {
      const k = keyOf(p);
      await Promise.all([FS.del('photos/' + k), FS.del('thumbs/' + k + '.jpg'), FS.del(editKey(p))]);
      return true;
    },
    _fs: FS
  };

  /* the bridge's own checks, run by the self-test build (mobile/selftest.js) */
  window.bridgeSelfTest = async function (check) {
    const N_ = window.native;
    const bytes = new Uint8Array(5 * 1024 * 1024 + 7).map((_, i) => (i * 31) & 255);
    const f = new File([bytes], 'big test.dng');
    const [r] = await importFiles([f]);
    check('A photo is copied into the library', r && r.path.startsWith(LIB + '/') && r.name === 'big test.dng');
    const [back] = await N_.readFiles([r.path]);
    let same = back && back.bytes.length === bytes.length;
    if (same) for (let i = 0; i < bytes.length; i += 9973) if (back.bytes[i] !== bytes[i]) { same = false; break; }
    check('…and reads back byte for byte (5 MB, written in pieces)', same, back ? back.bytes.length + ' bytes' : 'nothing');
    const scan = await N_.scanFolder(LIB);
    check('The library lists it', scan.files.some(x => x.path === r.path));
    await N_.editsSet(r.path, { settings: { exposure: 1 } });
    const ed = await N_.editsGet([r.path]);
    check('Edits are saved and read back', ed[r.path] && ed[r.path].settings.exposure === 1);
    await N_.storeSet({ selftest: 42 });
    await new Promise(res => setTimeout(res, 800));   // past the write's debounce
    store = null;
    check('Settings survive a reload', (await N_.storeGet()).selftest === 42);
    await N_.removeFromLibrary(r.path);
    check('A photo can be removed from the library', !(await N_.scanFolder(LIB)).files.some(x => x.path === r.path));
  };
})();
