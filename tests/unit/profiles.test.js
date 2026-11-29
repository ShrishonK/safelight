'use strict';
const test = require('node:test');
const assert = require('node:assert');
const P = require('../../renderer/profiles.js');

test('every built-in look keeps the grey axis in order', () => {
  for (const b of P.BUILTIN) {
    if (!b.fn) continue;
    let prev = -1;
    for (let i = 0; i <= 64; i++) {
      const x = i / 64, c = b.fn(x, x, x), y = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
      assert.ok(y >= prev - 1e-6, `${b.id} inverts near ${x}`);
      prev = y;
    }
  }
});

test('Standard is the identity, Monochrome has no colour', () => {
  const id = P.tableFromFn(null, 9);
  assert.deepStrictEqual(P.lookup(id, 0.25, 0.5, 0.75).map(v => +v.toFixed(5)), [0.25, 0.5, 0.75]);
  const mono = P.tableFromFn(P.BUILTIN.find(b => b.id === 'sl-mono').fn, 17);
  const c = P.lookup(mono, 0.8, 0.2, 0.4);
  assert.ok(Math.abs(c[0] - c[1]) < 1e-6 && Math.abs(c[1] - c[2]) < 1e-6);
});

test('.cube files round-trip, honour DOMAIN_MAX and reject 1D LUTs', () => {
  const t = P.tableFromFn(P.BUILTIN.find(b => b.id === 'sl-vivid').fn, 17);
  const back = P.parseCube(P.writeCube(t, 'Vivid'));
  assert.strictEqual(back.title, 'Vivid');
  for (let i = 0; i < t.data.length; i++) assert.ok(Math.abs(t.data[i] - back.data[i]) < 1e-5);
  const scaled = 'LUT_3D_SIZE 2\nDOMAIN_MAX 2 2 2\n' + Array.from({ length: 8 }, (_, i) => `${(i & 1) * 2} ${((i >> 1) & 1) * 2} ${((i >> 2) & 1) * 2}`).join('\n');
  assert.strictEqual(P.parseCube(scaled).data[3], 1);
  assert.throws(() => P.parseCube('LUT_1D_SIZE 4\n0 0 0'), /1D/);
  assert.throws(() => P.parseCube('LUT_3D_SIZE 2\n0 0 0'), /expected/);
});

test('camera matching recovers a known look', () => {
  const W = 200, H = 150, src = new Uint8Array(W * H * 4), tgt = new Uint8Array(W * H * 4);
  const truth = P.BUILTIN.find(b => b.id === 'sl-landscape').fn;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    src[i] = Math.floor(x / 20) * 25; src[i + 1] = Math.floor(y / 15) * 25; src[i + 2] = ((x * 7 + y * 3) % 200) * 1.1; src[i + 3] = 255;
    const o = truth(src[i] / 255, src[i + 1] / 255, src[i + 2] / 255);
    tgt[i] = Math.round(o[0] * 255); tgt[i + 1] = Math.round(o[1] * 255); tgt[i + 2] = Math.round(o[2] * 255); tgt[i + 3] = 255;
  }
  const fit = P.fitCameraMatch(src, tgt, W, H, { minPixels: 100 });
  const before = P.meanError(src, tgt, W, H), after = P.meanError(src, tgt, W, H, fit.table);
  assert.ok(after < before / 5, `${before} -> ${after}`);
});

test('camera matching refuses a photo with no clean area', () => {
  const W = 32, H = 32, a = new Uint8Array(W * H * 4).fill(255);
  assert.throws(() => P.fitCameraMatch(a, a, W, H), /not enough/);
});
