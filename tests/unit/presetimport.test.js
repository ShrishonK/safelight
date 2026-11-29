'use strict';
const test = require('node:test');
const assert = require('node:assert');
const P = require('../../renderer/presetimport.js');

const XMP = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
<rdf:Description xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/" crs:PresetType="Normal"
 crs:Exposure2012="+0.35" crs:Highlights2012="-60" crs:SaturationAdjustmentBlue="-30">
<crs:Name><rdf:Alt><rdf:li xml:lang="x-default">Test &amp; Look</rdf:li></rdf:Alt></crs:Name>
<crs:ToneCurvePV2012><rdf:Seq><rdf:li>0, 20</rdf:li><rdf:li>255, 250</rdf:li></rdf:Seq></crs:ToneCurvePV2012>
<crs:MaskGroupBasedCorrections><rdf:Seq><rdf:li><rdf:Description crs:Exposure2012="+3"/></rdf:li></rdf:Seq></crs:MaskGroupBasedCorrections>
</rdf:Description></rdf:RDF></x:xmpmeta>`;

test('a Lightroom .xmp preset is translated, ignoring its local adjustments', async () => {
  const r = await P.readPresetFiles([{ name: 'a.xmp', bytes: new TextEncoder().encode(XMP) }]);
  assert.strictEqual(r.presets.length, 1);
  const p = r.presets[0];
  assert.strictEqual(p.name, 'Test & Look');
  assert.strictEqual(p.settings.exposure, 0.35);
  assert.strictEqual(p.settings.highlights, -0.6);
  assert.strictEqual(p.settings.hslS[5], -30);
  assert.strictEqual(p.settings.hslS[0], null);
  assert.deepStrictEqual(p.settings.curve.rgb[0], [0, 0.078]);
  assert.ok(p.partial);
});

test('.lrtemplate presets are read', async () => {
  const lua = 's = { title = "Golden", value = { settings = { Exposure2012 = 0.2, ToneCurvePV2012 = { 0, 12, 255, 255, }, }, }, }';
  const r = await P.readPresetFiles([{ name: 'g.lrtemplate', bytes: new TextEncoder().encode(lua) }]);
  assert.strictEqual(r.presets[0].name, 'Golden');
  assert.strictEqual(r.presets[0].settings.exposure, 0.2);
});

test('creative profiles are refused with a reason', async () => {
  const look = '<x:xmpmeta><rdf:Description xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/" crs:PresetType="Look" crs:RGBTable="x"/></x:xmpmeta>';
  const r = await P.readPresetFiles([{ name: 'p.xmp', bytes: new TextEncoder().encode(look) }]);
  assert.strictEqual(r.presets.length, 0);
  assert.match(r.skipped[0].why, /profile/);
});
