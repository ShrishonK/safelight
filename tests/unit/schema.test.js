'use strict';
const test = require('node:test');
const assert = require('node:assert');
const S = require('../../renderer/schema.js');

test('v1 settings gain a version, the Standard profile and a white-balance mode', () => {
  const v1 = { exposure: 0.5, contrast: 0.2, masks: [] };
  const v2 = S.migrateSettings(v1);
  assert.strictEqual(v2.v, S.SCHEMA_VERSION);
  assert.deepStrictEqual(v2.profile, { id: 'sl-standard', amount: 100 });
  assert.strictEqual(v2.wbMode, 'asShot');
  assert.strictEqual(v2.exposure, 0.5);
  assert.strictEqual(v1.v, undefined, 'the input is not mutated');
});

test('a v1 edit with a white-balance change becomes custom', () => {
  assert.strictEqual(S.migrateSettings({ temp: -12 }).wbMode, 'custom');
  assert.strictEqual(S.migrateSettings({ tint: 3 }).wbMode, 'custom');
});

test('profile amount is clamped and a missing id falls back to Standard', () => {
  const s = S.migrateSettings({ v: 2, profile: { amount: 999 }, wbMode: 'auto' });
  assert.strictEqual(s.profile.amount, 200);
  assert.strictEqual(s.profile.id, 'sl-standard');
  assert.strictEqual(s.wbMode, 'auto');
});

test('migration is idempotent', () => {
  const once = S.migrateSettings({ exposure: 1, temp: 5 });
  assert.deepStrictEqual(S.migrateSettings(once), once);
});

test('settings from a newer Safelight are kept as they are', () => {
  const future = { v: 99, something: [1, 2], exposure: 1 };
  assert.deepStrictEqual(S.migrateSettings(future), future);
});

test('partial (preset) migration does not invent a profile', () => {
  const p = S.migratePartial({ exposure: 0.3 });
  assert.strictEqual(p.profile, undefined);
  assert.strictEqual(p.v, undefined);
});
