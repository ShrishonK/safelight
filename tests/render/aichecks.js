/* AI masks (Phase 4), run after checks.js inside the Safelight window.
   Uses the two NASA photos in tests/fixtures (public domain): an astronaut's
   portrait and a launch pad under a dusk sky. FIXTURES is set by main.js.
   The networks run on the CPU here, so this part takes a minute or so. */
(async () => {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const errors = [];
  const origErr = console.error;
  console.error = (...a) => { errors.push(a.map(x => x && x.stack ? x.stack : String(x)).join(' ').slice(0, 300)); origErr(...a); };
  const results = [];
  const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail: detail || '' });

  async function photo(file) {
    const img = new Image(); img.src = FIXTURES + file; await img.decode();
    const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
    const g = c.getContext('2d'); g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data, W = c.width, H = c.height, h = new Uint16Array(W * H * 4), one = toHalf(1);
    const lin = v => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    for (let i = 0; i < W * H; i++) { h[i * 4] = toHalf(lin(d[i * 4])); h[i * 4 + 1] = toHalf(lin(d[i * 4 + 1])); h[i * 4 + 2] = toHalf(lin(d[i * 4 + 2])); h[i * 4 + 3] = one; }
    const im = imageFromLinear(file, W, H, h, {});
    A.imgs.push(im); selectImage(A.imgs.length - 1); await sleep(150);
    return im;
  }
  // coverage of mask i at a frame position, from its rendered layer
  const cov = (i, fx, fy) => { renderNow(true); const V = viewInfo(); return readMaskAt('', i, V.vw * ((fx - V.VO[0]) / V.VS[0] + .5), V.vh * ((fy - V.VO[1]) / V.VS[1] + .5)); };
  // the mean of one channel of an AI map over a box (fractions of the map)
  const mapMean = (im, key, ch, x0, y0, x1, y1) => {
    const b = im.bitmaps[key]; if (!b) return -1;
    const W = b.canvas.width, H = b.canvas.height, X0 = Math.round(x0 * W), Y0 = Math.round(y0 * H), w = Math.max(1, Math.round((x1 - x0) * W)), h = Math.max(1, Math.round((y1 - y0) * H));
    const d = b.ctx.getImageData(X0, Y0, w, h).data; let s = 0;
    for (let i = 0; i < w * h; i++) s += d[i * 4 + ch];
    return s / (w * h) / 255;
  };
  const idx = name => S().masks.findIndex(m => m.name === name);

  try {
    const astro = await photo('astronaut.png');
    const t0 = performance.now();
    await aiCreate('ai.subject');
    check('Subject: one mask, made with the bundled model', S().masks.length === 1 && S().masks[0].comps[0].tool === 'ai.subject', `${Math.round(performance.now() - t0)} ms on ${where('subject')}`);
    check('Subject covers the astronaut and not the backdrop', cov(0, .45, .25) > .9 && cov(0, .92, .12) < .1 && cov(0, .05, .3) < .1);
    await aiCreate('ai.background');
    check('Background is the subject inverted', cov(1, .45, .25) < .1 && cov(1, .92, .12) > .9);

    await aiCreate('ai.person');
    const people = astro.aiPeople || [];
    check('People: finds one person, with a face', people.length === 1 && people[0].face, JSON.stringify(people.map(p => p.face)) + (AIM.faceIssue ? ' — ' + AIM.faceIssue : ''));
    const pick = document.getElementById('aiPick');
    check('People opens the part picker', pick.classList.contains('on'));
    for (const k of ['faceSkin', 'lips']) pick.querySelector(`input[data-n="1"][data-k="${k}"]`).checked = true;
    pick.querySelector(`input[data-n="1"][data-k="person"]`).checked = false;
    pick.querySelector('#aiSep').checked = true;
    pick.querySelector('#aiOk').click(); await sleep(50);
    check('Separate masks: one per part', idx('Person 1 · Face skin') >= 0 && idx('Person 1 · Lips') >= 0);
    check('Face skin covers a cheek, not the backdrop', cov(idx('Person 1 · Face skin'), .43, .27) > .8 && cov(idx('Person 1 · Face skin'), .9, .1) < .05);
    check('Hair is found above the face', mapMean(astro, 'ai:p1C', 2, .38, .1, .52, .16) > .6, mapMean(astro, 'ai:p1C', 2, .38, .1, .52, .16).toFixed(2));
    check('Lips are found, and are small', mapMean(astro, 'ai:p1C', 0, 0, 0, 1, 1) > .0005 && mapMean(astro, 'ai:p1C', 0, 0, 0, 1, 1) < .02);
    check('Person maps cover only the person\'s box', Array.isArray(astro.bitmaps['ai:p1A'].rect));

    await estimateDepth(astro);
    check('Depth: the helmet in front is nearer than the backdrop', mapMean(astro, 'depth', 0, .78, .85, .9, .95) > mapMean(astro, 'depth', 0, .85, .05, .98, .2) + .2);

    await aiCreate('ai.object');
    check('Objects waits for a click or a box', !!AIM.pick);
    aiPointerDown({ button: 0 }, viewInfo(), [.55, .72]); A.drag.f1 = [.98, .99]; aiPointerUp();
    for (let i = 0; i < 200 && !Object.keys(astro.bitmaps).some(k => k.startsWith('ai:o')); i++) await sleep(50);
    await sleep(200);
    const oi = S().masks.length - 1;
    check('A box around the helmet selects the helmet', cov(oi, .75, .87) > .8 && cov(oi, .45, .25) < .1);
    const oc = S().masks[oi].comps[0];
    await objectPrompt(oc, [.45, .25], [.45, .25], 'add');
    check('Shift-click adds a point to the object', (oc.p.points || []).length === 1 && cov(oi, .75, .87) > .5);

    // AI maps are saved with the edit, person maps with their box
    astro.bitmapDirty = true;
    const rec = recordFor(astro);
    check('AI maps are saved with the edit', rec && rec.bitmaps && rec.bitmaps['ai:subject'] && rec.bitmaps['ai:p1A'] && rec.bitmaps['ai:p1A'].rect);

    // Refine edges: the guided filter changes the layer, and stays within the map's reach
    const si = idx('Subject');
    renderNow(true); S().masks[si].comps[0].p.refine = false; renderNow(true);
    const redrawn = MGPU.lastRedrawn; S().masks[si].comps[0].p.refine = true; renderNow(true);
    check('Refine edges is part of the mask\'s shape (turning it off redraws the layer)', redrawn === true);

    // a preset carries the Subject mask as a question and asks it again of the next photo
    {
      S().masks[idx('Subject')].adj.exposure = 1;
      const pre = presetFromCurrent('Subject pop');
      const tools = pre.settings.masks.flatMap(m => m.comps.map(c => c.tool));
      check('A preset keeps the Subject mask (not Objects or paint)', tools.includes('ai.subject') && !tools.includes('ai.object') && !tools.includes('brush'), tools.join(' '));
      const two = await photo('astronaut.png');                 // the same picture, never analysed
      check('The new photo has no subject map yet', !haveMap(two, 'ai:subject'));
      const t0 = performance.now();
      applyPreset(pre);
      while (!haveMap(two, 'ai:subject') && performance.now() - t0 < 180000) await sleep(250);
      await sleep(300);
      const si2 = S().masks.findIndex(m => m.name === 'Subject');
      check('Applying it finds this photo\'s subject and applies the mask\'s settings', si2 >= 0 && S().masks[si2].fromPreset && S().masks[si2].adj.exposure === 1 && cov(si2, .45, .25) > .9 && cov(si2, .92, .12) < .1,
        `${Math.round(performance.now() - t0)} ms, mask ${si2}`);
      const n = S().masks.length;
      applyPreset(pre); await sleep(300);
      check('Applying it again replaces its masks instead of stacking them', S().masks.length === n, `${n} -> ${S().masks.length}`);
    }

    const rocket = await photo('rocket.png');
    await aiCreate('ai.sky');
    check('Sky covers the sky and not the ground', cov(0, .5, .15) > .9 && cov(0, .5, .97) < .1, `sky ${(rocket.aiCover.sky * 100).toFixed(0)}% of the frame`);
    await aiCreate('ai.landscape');
    const rows = [...document.querySelectorAll('#aiPick input[data-k]')];
    check('Landscape lists what it found', rows.find(r => r.dataset.k === 'sky' && !r.disabled) && rows.find(r => r.dataset.k === 'water' && r.disabled));
    closePicker();
  } catch (e) { check('AI masks ran without an exception', false, String(e && e.stack || e).slice(0, 300)); }
  check('No WebGL errors (AI masks)', gl.getError() === 0);
  return { results, errors };
})()
