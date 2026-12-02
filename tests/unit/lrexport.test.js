'use strict';
const test = require('node:test');
const assert = require('node:assert');
const LR = require('../../renderer/lrexport.js');
const IO = require('../../renderer/presetimport.js');

const base = () => ({
  v: 3, profile: { id: 'sl-standard', amount: 100 }, wbMode: 'asShot',
  rot90: 0, flipH: false, flipV: false, straighten: 0, crop: { x: 0, y: 0, w: 1, h: 1 }, cropAspect: 0,
  temp: 0, tint: 0, exposure: 0, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0,
  texture: 0, clarity: 0, dehaze: 0, vibrance: 0, saturation: 0,
  curve: { rgb: [[0, 0], [1, 1]], r: [[0, 0], [1, 1]], g: [[0, 0], [1, 1]], b: [[0, 0], [1, 1]] },
  hslH: new Array(8).fill(0), hslS: new Array(8).fill(0), hslL: new Array(8).fill(0),
  shHue: 220, shSat: 0, shLum: 0, miHue: 0, miSat: 0, miLum: 0, hiHue: 40, hiSat: 0, hiLum: 0, cgBal: 0, cgBlend: 50,
  sharpen: 0, sharpRadius: 1, sharpDetail: 25, nrLum: 0, nrColor: 0, nrDetail: 50,
  vignette: 0, vigFeather: 50, vigRound: 0, grain: 0, grainSize: 25, masks: [], redeye: [], redeyeDark: 50
});

test('global sliders survive a trip through Lightroom settings and back', () => {
  const s = Object.assign(base(), {
    exposure: 0.75, contrast: 0.2, highlights: -0.6, shadows: 0.45, whites: 0.1, blacks: -0.3,
    texture: 0.15, clarity: 0.25, dehaze: 0.1, vibrance: 0.3, saturation: -0.1,
    hslH: [5, 0, -10, 0, 0, 20, 0, 0], hslS: [0, -30, 0, 0, 0, 15, 0, 0], hslL: [0, 10, 0, 0, 0, -25, 0, 0],
    shHue: 200, shSat: 20, hiHue: 45, hiSat: 15, miHue: 120, miSat: 5, shLum: -5, cgBal: 10, cgBlend: 60,
    sharpen: 0.5, sharpRadius: 1.2, sharpDetail: 30, nrLum: 0.3, nrColor: 0.25, nrDetail: 40,
    vignette: -0.3, vigFeather: 60, vigRound: 0.1, grain: 0.2, grainSize: 30,
    curve: { rgb: [[0, 0], [0.25, 0.2], [0.75, 0.82], [1, 1]], r: [[0, 0], [1, 1]], g: [[0, 0], [1, 1]], b: [[0, 0], [0.5, 0.45], [1, 1]] }
  });
  const { text } = LR.photoXmp(s, {});
  const crs = IO.parseXmp(text);
  assert.ok(crs, 'the packet parses');
  const back = IO.crsToSettings(crs);
  for (const k of ['exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks', 'texture', 'clarity', 'dehaze', 'vibrance', 'saturation', 'sharpen', 'nrLum', 'nrColor', 'vignette', 'vigRound', 'grain'])
    assert.ok(Math.abs(back[k] - s[k]) < 0.011, `${k}: ${s[k]} -> ${back[k]}`);
  for (const k of ['hslH', 'hslS', 'hslL']) assert.deepStrictEqual(back[k], s[k]);
  for (const k of ['shHue', 'shSat', 'hiHue', 'hiSat', 'miHue', 'miSat', 'shLum', 'cgBal', 'cgBlend', 'sharpDetail', 'nrDetail', 'vigFeather', 'grainSize'])
    assert.strictEqual(back[k], s[k], k);
  assert.ok(Math.abs(back.curve.rgb[1][1] - 0.2) < 0.01 && Math.abs(back.curve.b[1][1] - 0.45) < 0.01, JSON.stringify(back.curve));
  assert.strictEqual(crs.WhiteBalance, 'As Shot');
  assert.strictEqual(crs.HasCrop, 'False');
});

test('white balance becomes Kelvin and tint around the as-shot white', () => {
  const a = LR.tempTint([1.09850, 1, 0.35585]);                    // CIE illuminant A
  assert.ok(Math.abs(a.temp - 2856) < 30, JSON.stringify(a));
  const shot = LR.whiteBalance(0, 0, null), warm = LR.whiteBalance(40, 0, null), cool = LR.whiteBalance(-40, 0, null);
  assert.ok(Math.abs(shot.temp - 6504) < 60, JSON.stringify(shot));
  assert.ok(warm.temp > shot.temp + 800 && cool.temp < shot.temp - 600, `${cool.temp} ${shot.temp} ${warm.temp}`);
  const mag = LR.whiteBalance(0, 40, null), grn = LR.whiteBalance(0, -40, null);
  assert.ok(mag.tint > shot.tint + 15 && grn.tint < shot.tint - 15, `${grn.tint} ${shot.tint} ${mag.tint}`);
  const s = Object.assign(base(), { temp: 25, tint: 5, wbMode: 'custom' });
  const crs = IO.parseXmp(LR.photoXmp(s, {}).text);
  assert.strictEqual(crs.WhiteBalance, 'Custom');
  assert.ok(+crs.Temperature > 6600, crs.Temperature);
});

test('orientation: Safelight turns sit on the file\'s own, crops move to the stored frame', () => {
  assert.deepStrictEqual([0, 1, 2, 3].map(r => LR.orientation({ rot90: r }, 1)), [1, 6, 3, 8]);
  assert.strictEqual(LR.orientation({ rot90: 1 }, 6), 3);
  assert.strictEqual(LR.orientation({ rot90: 3 }, 6), 1);
  assert.strictEqual(LR.orientation({ flipH: true }, 1), 2);
  // a portrait raw (EXIF 6): the upright top strip is the stored left strip... of the bottom-left corner
  const s = Object.assign(base(), { crop: { x: 0, y: 0, w: 1, h: 0.5 } });
  const crs = IO.parseXmp(LR.photoXmp(s, { fileOrient: 6 }).text);
  assert.strictEqual(crs.HasCrop, 'True');
  assert.deepStrictEqual([+crs.CropLeft, +crs.CropTop, +crs.CropRight, +crs.CropBottom], [0, 0, 0.5, 1]);
  assert.ok(!/tiff:Orientation/.test(LR.photoXmp(base(), { fileOrient: 1 }).text.replace('tiff:Orientation="1"', '')));
});

test('masks: gradients, a brush, a range and AI selections become Lightroom masks', () => {
  const s = base();
  s.masks = [
    { id: 'a', name: 'Sky darken', visible: true, amount: 80, comps: [{ tool: 'linear', op: 'add', space: 'src', p: { x0: .5, y0: .6, x1: .5, y1: .1 } }], adj: { exposure: -1, dehaze: .2 } },
    { id: 'b', name: 'Glow', visible: true, amount: 100, comps: [{ tool: 'radial', op: 'add', space: 'src', p: { cx: .4, cy: .5, rx: .2, ry: .3, ang: 0, feather: 40 } }], adj: { exposure: .5, temp: 20 } },
    { id: 'c', name: 'Subject pop', visible: true, amount: 100, comps: [{ tool: 'ai.subject', op: 'add', space: 'src', p: { key: 'ai:subject' } }, { tool: 'radial', op: 'sub', space: 'src', p: { cx: .1, cy: .1, rx: .05, ry: .05, ang: 0, feather: 50 } }], adj: { clarity: .3, shadows: .2 } },
    { id: 'd', name: 'Shadows', visible: true, amount: 100, comps: [{ tool: 'lum', op: 'add', space: 'src', p: { lo: 0, hi: .3, feather: .1 } }], adj: { blacks: .2 } },
    { id: 'e', name: 'Dodge', visible: true, amount: 100, comps: [{ tool: 'brush', op: 'add', space: 'src', p: { strokes: [{ id: 's', r: .02, feather: 60, flow: 50, density: 100, d: 'x' }] } }], adj: { exposure: .3 } },
    { id: 'f', name: 'Left arm', visible: true, amount: 100, comps: [{ tool: 'ai.person', op: 'add', space: 'src', p: { key: 'ai:p1A' } }], adj: { exposure: .3 } }
  ];
  const decodeDabs = () => new Float32Array([0.1, 0.2, 0.15, 0.25, 0.2, 0.3]);
  const { text, skipped } = LR.photoXmp(s, { decodeDabs });
  const n = re => (text.match(re) || []).length;
  assert.strictEqual(n(/crs:What="Correction"/g), 5, 'five masks carried, the People one left out');
  assert.ok(/crs:What="Mask\/Gradient"[\s\S]*?crs:ZeroY="0.6"[\s\S]*?crs:FullY="0.1"/.test(text), 'linear gradient');
  assert.ok(/crs:LocalExposure2012="-0.25"/.test(text), 'exposure stored as a quarter of 4 EV');
  assert.ok(/crs:CorrectionAmount="0.8"/.test(text));
  assert.ok(/crs:What="Mask\/CircularGradient"[\s\S]*?crs:Top="0.2"[\s\S]*?crs:Left="0.2"[\s\S]*?crs:Bottom="0.8"[\s\S]*?crs:Right="0.6"/.test(text), 'radial box');
  assert.ok(/crs:What="Mask\/Image"[\s\S]*?crs:MaskSubType="1"/.test(text), 'subject');
  assert.ok(/crs:MaskBlendMode="1"/.test(text), 'the subtracted radial');
  assert.ok(/crs:What="Mask\/RangeMask"/.test(text) && /crs:LumRange="0 0.1 0.2 0.4"/.test(text), 'luminance range');
  assert.ok(/crs:What="Mask\/Paint"/.test(text) && /<rdf:li>d 0.1 0.2<\/rdf:li>/.test(text), 'brush dabs');
  assert.ok(skipped.some(x => /Left arm: left out \(People\)/.test(x)), skipped.join(' | '));
  // the global settings still read back cleanly with all that inside
  const crs = IO.parseXmp(text);
  assert.strictEqual(crs.LocalExposure2012, undefined, 'mask values stay inside their masks');
  // and it is well-formed XML
  let depth = 0;
  for (const m of text.matchAll(/<(\/?)([A-Za-z:]+)[^>]*?(\/?)>/g)) { if (m[2].startsWith('?')) continue; if (m[1]) depth--; else if (!m[3]) depth++; }
  assert.strictEqual(depth, 0, 'tags balance');
});

test('a Lightroom preset has a name, no crop, and AI masks Lightroom recomputes', () => {
  const s = Object.assign(base(), { exposure: .3, crop: { x: .1, y: .1, w: .5, h: .5 }, temp: 10 });
  s.masks = [{ id: 'a', name: 'Subject', visible: true, amount: 100, comps: [{ tool: 'ai.subject', op: 'add', space: 'src', p: { key: 'ai:subject' } }], adj: { exposure: 1 } }];
  const { text, skipped } = LR.presetXmp(s, 'Golden hour', 'Safelight');
  const crs = IO.parseXmp(text);
  assert.strictEqual(crs.PresetType, 'Normal');
  assert.strictEqual(crs.Name, 'Golden hour');
  assert.strictEqual(crs.HasCrop, undefined);
  assert.strictEqual(crs.Temperature, undefined);
  assert.ok(skipped.some(x => /White balance/.test(x)));
  assert.ok(/crs:MaskSubType="1"/.test(text) && !/MaskDigest/.test(text));
  // Safelight reads its own export back as a preset
  const p = IO.crsToSettings(crs);
  assert.ok(Math.abs(p.exposure - .3) < 1e-6);
});

test('XMP goes into a JPEG and comes back out', () => {
  const jpeg = new Uint8Array([0xFF, 0xD8, 0xFF, 0xE0, 0, 16, 74, 70, 73, 70, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xFF, 0xDB, 0, 3, 0, 0xFF, 0xDA, 0, 2, 1, 2, 3, 0xFF, 0xD9]);
  const s = Object.assign(base(), { exposure: 1.25 });
  const out = LR.jpegWithXmp(jpeg, LR.photoXmp(s, {}).text);
  assert.ok(out[0] === 0xFF && out[1] === 0xD8);
  const x = IO.xmpFromBinary(out);
  assert.ok(x, 'packet found');
  assert.ok(Math.abs(IO.crsToSettings(IO.parseXmp(x)).exposure - 1.25) < 1e-6);
  // a second export replaces the first packet instead of adding another
  const again = LR.jpegWithXmp(out, LR.photoXmp(Object.assign(base(), { exposure: -0.5 }), {}).text);
  const s2 = String.fromCharCode.apply(null, again);
  assert.strictEqual(s2.split('http://ns.adobe.com/xap/1.0/\0').length - 1, 1);
  assert.ok(Math.abs(IO.crsToSettings(IO.parseXmp(IO.xmpFromBinary(again))).exposure + 0.5) < 1e-6);
  // the image data is untouched
  assert.deepStrictEqual(Array.from(again.slice(-8)), Array.from(jpeg.slice(-8)));
});
