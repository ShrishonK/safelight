/* ============================================================
   rawworker.js — camera raw decoding off the interface thread
   ------------------------------------------------------------
   The decoder (rawdecode.js: LibRaw in WebAssembly, with dcraw as a
   fallback) needs several hundred megabytes while it demosaics.
   Running it here keeps sliders, the filmstrip and scrolling
   responsive during a decode, and the page closes this worker after
   every job so all of that memory goes straight back to the system.
   ============================================================ */
'use strict';

importScripts('rawdecode.js');

const load = async u => { importScripts(u); };

self.onmessage = async e => {
  const { id, bytes, half, maxTex } = e.data;
  if (e.data.info) {
    try { self.postMessage({ id, ok: true, info: await self.RAWDEC.info(new Uint8Array(bytes), load) }); }
    catch (err) { self.postMessage({ id, ok: false, error: String(err && err.message || err) }); }
    return;
  }
  try {
    const r = await self.RAWDEC.decode(new Uint8Array(bytes), { half, maxTex }, load);
    self.postMessage({ id, ok: true, w: r.w, h: r.h, rgba: r.rgba, reduced: r.reduced, meta: r.meta }, [r.rgba.buffer]);
  } catch (err) {
    self.postMessage({ id, ok: false, error: String(err && err.message || err), memory: !!(err && err.memory) });
  }
};
