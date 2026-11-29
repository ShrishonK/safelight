'use strict';
const test = require('node:test');
const assert = require('node:assert');
const M = require('../../renderer/maskmodel.js');
const S = require('../../renderer/schema.js');

const old = [
  { id: 'a', type: 'linear', name: 'L', invert: false, opacity: 100, brush: -1, geo: { x0: .2, y0: .1, x1: .7, y1: .8 }, adj: { exposure: 1 }, sub: [], inter: [], helper: false },
  { id: 'b', type: 'radial', name: 'R', invert: true, opacity: 70, brush: -1, geo: { cx: .6, cy: .4, rx: .2, ry: .3, ang: 25, feather: 40 }, adj: {}, sub: ['a'], inter: [], helper: false },
  { id: 'c', type: 'brush', name: 'B', invert: false, opacity: 100, brush: 2, geo: { size: 12, soft: 60, flow: 60 }, adj: {}, sub: [], inter: ['b'], helper: true }
];

test('1.x masks become component lists that keep their behaviour', () => {
  const m = M.migrateMasks(old);
  assert.strictEqual(m.length, 3);
  assert.deepStrictEqual(m[0].comps.map(c => c.tool), ['linear']);
  // the invert moves onto the primitive, so subtracted masks still apply after it
  assert.strictEqual(m[1].invert, false);
  assert.strictEqual(m[1].comps[0].invert, true);
  assert.strictEqual(m[1].amount, 70);
  assert.deepStrictEqual(m[1].comps.map(c => c.op + ':' + c.tool), ['add:radial', 'sub:ref']);
  assert.deepStrictEqual(m[1].comps[1].p, { mask: 'a', useAmount: true, primary: true });
  // painted masks point at their slot's paint, in the frame they were painted in
  assert.strictEqual(m[2].comps[0].tool, 'bitmap');
  assert.strictEqual(m[2].comps[0].p.key, 'b2');
  assert.strictEqual(m[2].comps[0].space, 'frame');
  assert.strictEqual(m[2].helper, true);
  assert.strictEqual(m[2].id, 'c');
});

test('migration happens through the settings schema and is idempotent', () => {
  const s = S.migrateSettings({ masks: old });
  assert.strictEqual(s.v, S.SCHEMA_VERSION);
  assert.ok(Array.isArray(s.masks[0].comps));
  assert.deepStrictEqual(S.migrateSettings(s), s);
});

test('render order puts referenced masks first and cuts cycles', () => {
  const a = M.newMask('a', [M.newComp('radial')]);
  const b = M.newMask('b', [M.newComp('linear'), M.newComp('ref', 'sub', { mask: a.id })]);
  const { order } = M.maskOrder([b, a]);
  assert.deepStrictEqual(order.map(m => m.name), ['a', 'b']);
  const x = M.newMask('x', [M.newComp('radial')]), y = M.newMask('y', [M.newComp('radial')]);
  x.comps.push(M.newComp('ref', 'sub', { mask: y.id }));
  y.comps.push(M.newComp('ref', 'sub', { mask: x.id }));
  const r = M.maskOrder([x, y]);
  assert.strictEqual(r.order.length, 2);
  assert.strictEqual(r.cut.size, 1, 'exactly one link of the loop is cut');
});

test('a mask can only hold sixteen, and new components default to the photo\'s coordinates', () => {
  assert.strictEqual(M.MASK_MAX, 16);
  assert.strictEqual(M.newComp('radial').space, 'src');
  assert.strictEqual(M.migrateMasks(new Array(20).fill(0).map((_, i) => Object.assign({}, old[0], { id: 'm' + i }))).length, 16);
});

test('duplicating renames, re-ids and re-keys painted components', () => {
  const m = M.newMask('Sky', [M.newComp('bitmap', 'add', { key: 'k1' }), M.newComp('radial')]);
  const d = M.duplicateMask(m, k => k + 'x');
  assert.notStrictEqual(d.id, m.id);
  assert.strictEqual(d.name, 'Sky copy');
  assert.strictEqual(d.comps[0].p.key, 'k1x');
  assert.notStrictEqual(d.comps[1].id, m.comps[1].id);
});

test('shape key ignores adjustments and Amount, follows components', () => {
  const m = M.newMask('a', [M.newComp('radial')]);
  const k = M.shapeKey(m);
  m.adj.exposure = 2; m.amount = 30; m.name = 'b';
  assert.strictEqual(M.shapeKey(m), k);
  m.comps[0].p.rx = .4;
  assert.notStrictEqual(M.shapeKey(m), k);
});

test('v4: every mask gets the full adjustment set; old masks keep their arithmetic', () => {
  const s = S.migrateSettings({ v: 3, masks: [
    { id: 'a', name: 'a', comps: [], adj: { exposure: 0.5, highlights: -0.3, nr: 1.5 } },
    { id: 'b', name: 'b', comps: [], adj: { nr: 1, sharp: 1 } }
  ] });
  const a = s.masks[0].adj, b = s.masks[1].adj;
  for (const k of ['whites', 'blacks', 'clarity', 'dehaze', 'hue', 'moire', 'defringe', 'shHue', 'cgBal']) assert.ok(k in a, k);
  assert.strictEqual(a.exposure, 0.5);
  assert.strictEqual(a.nr, 1.5, 'the old denoise multiplier is kept');
  assert.strictEqual(a.legacyTone, true, 'a mask that used the tone sliders keeps the old arithmetic');
  assert.strictEqual(b.legacyTone, false, 'an untouched one uses the new');
  assert.deepStrictEqual(S.migrateSettings(s), s);
});

test('v4: a new mask in a preset is not mistaken for an old one', () => {
  const adj = Object.assign({}, M.ADJ_DEFAULTS, { exposure: 1, clarity: 0.4 });
  const p = S.migratePartial({ masks: [{ id: 'n', name: 'n', comps: [], adj }] });
  assert.strictEqual(p.masks[0].adj.legacyTone, false);
  assert.strictEqual(p.masks[0].adj.clarity, 0.4);
});

test('v4: the slider list covers every adjustment', () => {
  const keys = new Set([...M.ADJ_SPEC, ...M.GRADE_SPEC].map(r => r[0]));
  for (const k of Object.keys(M.ADJ_DEFAULTS)) if (!['nr', 'sharp', 'legacyTone'].includes(k)) assert.ok(keys.has(k), k);
});
