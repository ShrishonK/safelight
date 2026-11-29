/* ============================================================
   schema.js — the shape of a photo's settings, and moving old
   saved edits forward to it
   ------------------------------------------------------------
   Every settings object carries a version number "v". Anything
   that reads settings from outside the running app (saved edit
   records, .slcar sidecars, presets, the clipboard) passes them
   through migrateSettings() first, so the rest of the code only
   ever sees the current shape.

   Versions
     1  (no "v" field) everything up to Safelight 1.10
     2  Phase 1: profile { id, amount }, wbMode, v
     3  Phase 2: masks are component lists (maskmodel.js)
     4  Phase 5: a mask's full adjustment set (maskmodel.js ADJ_DEFAULTS);
        masks from before keep their old arithmetic (adj.legacyTone)

   Global sliders keep their stored scale (-1..1 for tone and
   presence, EV for exposure); only their on-screen display is
   -100..+100. So presets, the Lightroom importer and old edits
   keep their meaning without conversion.

   Train-model logging (planned) reads these objects as they are:
   every key is explicit and stable, the version says how to read
   it, and wbMode / profile record the starting point a person
   chose, not just the numbers.
   ============================================================ */
'use strict';

(function (root) {
  const SCHEMA_VERSION = 4;
  const PROFILE_DEFAULT = { id: 'sl-standard', amount: 100 };
  const WB_MODES = ['asShot', 'auto', 'custom'];

  const clone = o => JSON.parse(JSON.stringify(o));
  const MMod = () => root.MASKMODEL || (typeof require === 'function' ? require('./maskmodel.js') : null);
  /* v3 -> v4: every mask gets the full adjustment set (see maskmodel.upgradeAdj) */
  function upgradeMaskAdj(masks) {
    const MM = MMod(); if (!MM || !MM.upgradeAdj) return;
    for (const m of masks) if (m && typeof m === 'object') m.adj = MM.upgradeAdj(m.adj);
  }

  /* returns a new object in the current shape; never mutates its input */
  function migrateSettings(input) {
    if (!input || typeof input !== 'object') return input;
    const s = clone(input);
    const from = typeof s.v === 'number' ? s.v : 1;
    if (from > SCHEMA_VERSION) {
      // written by a newer Safelight: keep everything, read what we know
      return s;
    }
    if (from < 2) {
      // v1 -> v2: a profile and a white-balance mode. Old edits rendered with
      // what is now the Standard profile, so they look exactly as before.
      if (!s.profile || typeof s.profile !== 'object') s.profile = clone(PROFILE_DEFAULT);
      if (!WB_MODES.includes(s.wbMode)) {
        s.wbMode = (Math.abs(s.temp || 0) > 1e-6 || Math.abs(s.tint || 0) > 1e-6) ? 'custom' : 'asShot';
      }
    }
    if (from < 3 && Array.isArray(s.masks)) {
      // v2 -> v3: one primitive per mask becomes a list of components
      const MM = root.MASKMODEL || (typeof require === 'function' ? require('./maskmodel.js') : null);
      if (MM) s.masks = MM.migrateMasks(s.masks);
    }
    if (from < 4 && Array.isArray(s.masks)) upgradeMaskAdj(s.masks);
    // tidy whatever is there, whichever version it came from
    if (s.profile) {
      if (typeof s.profile.id !== 'string' || !s.profile.id) s.profile.id = PROFILE_DEFAULT.id;
      const a = Number(s.profile.amount);
      s.profile.amount = isFinite(a) ? Math.max(0, Math.min(200, a)) : 100;
    }
    s.v = SCHEMA_VERSION;
    return s;
  }

  /* a preset or clipboard blob may hold only some keys: migrate without inventing
     a profile or WB mode the preset never set */
  function migratePartial(input) {
    if (!input || typeof input !== 'object') return input;
    const s = clone(input);
    const from = typeof s.v === 'number' ? s.v : 1;
    if (from < 3 && Array.isArray(s.masks)) {
      const MM = root.MASKMODEL || (typeof require === 'function' ? require('./maskmodel.js') : null);
      if (MM) s.masks = MM.migrateMasks(s.masks);
    }
    if (Array.isArray(s.masks)) upgradeMaskAdj(s.masks);
    if (from < 2 && s.profile && typeof s.profile === 'object') {
      const a = Number(s.profile.amount);
      s.profile = { id: String(s.profile.id || PROFILE_DEFAULT.id), amount: isFinite(a) ? Math.max(0, Math.min(200, a)) : 100 };
    }
    delete s.v;
    return s;
  }

  const api = { SCHEMA_VERSION, PROFILE_DEFAULT, WB_MODES, migrateSettings, migratePartial };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.SCHEMA = api;
})(typeof window !== 'undefined' ? window : globalThis);
