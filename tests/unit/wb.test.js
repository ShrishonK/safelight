'use strict';
const test = require('node:test');
const assert = require('node:assert');
const W = require('../../renderer/wb.js');

const neutral = rgb => { const r = W.solveWB(rgb); const g = W.gains(r.temp, r.tint); return { r, out: rgb.map((x, i) => x * g[i]) }; };

test('solveWB turns coloured greys neutral through the shader gains', () => {
  for (const rgb of [[0.5, 0.4, 0.25], [0.2, 0.25, 0.3], [0.4, 0.3, 0.4], [0.1, 0.12, 0.09]]) {
    const { out } = neutral(rgb);
    const spread = (Math.max(...out) - Math.min(...out)) / Math.max(...out);
    assert.ok(spread < 0.01, `${rgb} -> ${out}`);
  }
});

test('a grey already neutral needs no change', () => {
  const { r } = neutral([0.3, 0.3, 0.3]);
  assert.strictEqual(r.temp, 0); assert.strictEqual(r.tint, 0);
});

test('warm light is cooled, cool light is warmed', () => {
  assert.ok(W.solveWB([0.5, 0.4, 0.25]).temp < -20);
  assert.ok(W.solveWB([0.25, 0.35, 0.5]).temp > 20);
});

test('auto white balance recovers a colour cast past a large saturated wall', () => {
  // half the frame a flat painted wall, half a neutral stone texture; all under a blue cast
  const Wd = 128, H = 128, px = new Float32Array(Wd * H * 4), cast = [0.75, 1, 1.35];
  let seed = 11; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const g = new Float32Array(Wd * H); for (let i = 0; i < g.length; i++) g[i] = rnd();
  for (let k = 0; k < 3; k++) { const t = g.slice(); for (let y = 1; y < H - 1; y++) for (let x = 1; x < Wd - 1; x++) { const i = y * Wd + x; g[i] = (t[i] * 4 + t[i - 1] + t[i + 1] + t[i - Wd] + t[i + Wd]) / 8; } }
  for (let y = 0; y < H; y++) for (let x = 0; x < Wd; x++) {
    const i = (y * Wd + x) * 4;
    let base;
    if (x < Wd * 0.55) base = [0.42, 0.2, 0.07];
    else { const v = 0.05 + g[y * Wd + x] * 0.6, j = 0.04 * (rnd() - 0.5); base = [v * (1 + j), v, v * (1 - j)]; }
    for (let c = 0; c < 3; c++) px[i + c] = base[c] * cast[c];
    px[i + 3] = 1;
  }
  const auto = W.solveWB(W.autoNeutral(px, Wd, H)), truth = W.solveWB(cast);
  assert.ok(Math.abs(auto.temp - truth.temp) < 15, `temp ${auto.temp} vs ${truth.temp}`);
  assert.ok(Math.abs(auto.tint - truth.tint) < 15, `tint ${auto.tint} vs ${truth.tint}`);
});
