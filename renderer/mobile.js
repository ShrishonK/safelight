/* ============================================================
   mobile.js — the editor on a phone
   ------------------------------------------------------------
   Only does anything when platform-ios.js has set window.MOBILE
   (the iPhone app, or a browser with ?mobile=1). The desktop
   never sees it.

     - pinch to zoom, two fingers to pan, double-tap Fit <-> 1:1
     - a second finger ends whatever the first one was doing
     - Add / Subtract buttons where the desktop uses Shift / Alt
       (Objects, Colour Range, the brush)
     - a toolbar for the phone, a "more" sheet for the rest
     - section shortcuts above the panels
     - the photo's own memory limits (see loader.js / renderFull)
   ============================================================ */
'use strict';

const MOB = { on: typeof window !== 'undefined' && !!window.MOBILE, touches: new Map(), pinch: null, tap: null, mod: null, ignore: false };

/* ---------- gestures on the photo ---------- */
function mobWireStage() {
  const stage = document.getElementById('stage');
  const pts = () => [...MOB.touches.values()];
  const mid = () => { const p = pts(); return [(p[0].x + p[1].x) / 2, (p[0].y + p[1].y) / 2]; };
  const dist = () => { const p = pts(); return Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y); };

  stage.addEventListener('pointerdown', e => {
    if (e.pointerType !== 'touch') return;
    MOB.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (MOB.touches.size === 2 && A.cur >= 0) {
      // the first finger's stroke, drag or sample ends here; the two fingers zoom
      if (A.drag) stage.dispatchEvent(new PointerEvent('pointercancel', { pointerId: [...MOB.touches.keys()][0], bubbles: true }));
      A.drag = null; A.painting = false;
      const V = viewInfo(); if (!V) return;
      const m = mid();
      MOB.pinch = { d0: Math.max(10, dist()), z0: A.view.fit ? (A.view.fitZoom || A.view.zoom) : A.view.zoom, p0: screen2img(V, m[0], m[1]) };
      A.view.fit = false; A.view.zoom = MOB.pinch.z0;
      e.stopImmediatePropagation();
    } else if (MOB.touches.size > 2) e.stopImmediatePropagation();
  }, true);

  stage.addEventListener('pointermove', e => {
    if (e.pointerType !== 'touch' || !MOB.touches.has(e.pointerId)) return;
    MOB.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (MOB.pinch && MOB.touches.size >= 2) {
      e.stopImmediatePropagation();
      const P = MOB.pinch, V = viewInfo(); if (!V) return;
      A.view.zoom = clamp(P.z0 * dist() / P.d0, (A.view.fitZoom || P.z0) * .5, 16);
      const V2 = viewInfo(), m = mid(), after = screen2img(V2, m[0], m[1]);
      A.view.ox += P.p0[0] - after[0]; A.view.oy += P.p0[1] - after[1];
      requestRender(false);
    } else if (MOB.ignore) e.stopImmediatePropagation();
  }, true);

  const up = e => {
    if (e.pointerType !== 'touch') return;
    const was = MOB.touches.get(e.pointerId);
    MOB.touches.delete(e.pointerId);
    if (MOB.pinch) {
      e.stopImmediatePropagation();
      if (MOB.touches.size < 2) { MOB.pinch = null; MOB.ignore = MOB.touches.size > 0; requestRender(true); }
      return;
    }
    if (MOB.ignore) { e.stopImmediatePropagation(); if (!MOB.touches.size) MOB.ignore = false; return; }
    // double-tap on the photo (not on a tool): Fit <-> 1:1 at the finger
    if (e.type === 'pointerup' && was && A.cur >= 0 && (!A.drag || A.drag.kind === 'pan')) {
      const now = performance.now(), t = MOB.tap;
      if (t && now - t.t < 320 && Math.hypot(t.x - e.clientX, t.y - e.clientY) < 30) {
        MOB.tap = null;
        const V = viewInfo(); if (!V) return;
        if (A.view.fit || A.view.zoom < .9) {
          const p = screen2img(V, e.clientX, e.clientY);
          A.view.fit = false; A.view.zoom = 1;
          const V2 = viewInfo(), a = screen2img(V2, e.clientX, e.clientY);
          A.view.ox += p[0] - a[0]; A.view.oy += p[1] - a[1];
        } else A.view.fit = true;
        requestRender(false);
      } else MOB.tap = { t: now, x: e.clientX, y: e.clientY };
    }
  };
  stage.addEventListener('pointerup', up, true);
  stage.addEventListener('pointercancel', up, true);
  // iOS's own page gestures stay out of the photo
  for (const ev of ['gesturestart', 'gesturechange', 'gestureend']) document.addEventListener(ev, e => e.preventDefault(), { passive: false });
}

/* ---------- Add / Subtract instead of Shift / Alt ---------- */
function mobModKeys(e) {
  if (!MOB.mod || e.shiftKey || e.altKey) return e;
  // the handlers only read these; a plain object stands in for the event
  return { button: e.button || 0, pointerId: e.pointerId, pointerType: e.pointerType, clientX: e.clientX, clientY: e.clientY,
    shiftKey: MOB.mod === 'add', altKey: MOB.mod === 'sub', ctrlKey: false, metaKey: false, preventDefault() { }, stopPropagation() { } };
}
function mobModChips(host, c, before) {
  const kinds = { 'ai.object': ['Select', 'Add', 'Subtract'], color: ['Pick', 'Add', 'Remove'], brush: ['Paint', null, 'Erase'], bitmap: ['Paint', null, 'Erase'] };
  const k = kinds[c.tool]; if (!k) return;
  const g = document.createElement('div'); g.className = 'grp mobmods';
  [[null, k[0]], ['add', k[1]], ['sub', k[2]]].forEach(([m, label]) => {
    if (!label) return;
    const b = document.createElement('div'); b.className = 'chip' + (MOB.mod === m ? ' on' : ''); b.textContent = label;
    b.onclick = () => { MOB.mod = m; [...g.children].forEach(x => x.classList.toggle('on', x === b)); };
    g.append(b);
  });
  host.insertBefore(g, before);
}

/* ---------- the phone's toolbar and "more" sheet ---------- */
function mobSheet(items) {
  let sh = document.getElementById('mobSheet');
  if (!sh) { sh = document.createElement('div'); sh.id = 'mobSheet'; document.body.append(sh); }
  sh.innerHTML = '';
  const box = document.createElement('div'); box.className = 'box';
  for (const [label, fn, danger] of items) {
    if (!label) { box.append(Object.assign(document.createElement('div'), { className: 'sep' })); continue; }
    const b = document.createElement('button'); b.textContent = label; if (danger) b.className = 'danger';
    b.onclick = () => { sh.classList.remove('on'); fn(); };
    box.append(b);
  }
  const x = document.createElement('button'); x.textContent = 'Cancel'; x.className = 'cancel'; x.onclick = () => sh.classList.remove('on');
  box.append(x);
  sh.append(box);
  sh.onclick = e => { if (e.target === sh) sh.classList.remove('on'); };
  requestAnimationFrame(() => sh.classList.add('on'));
}
function mobMore() {
  const N_ = window.native, has = A.cur >= 0, im = has ? IM() : null;
  const cmd = c => N_ && N_.menu ? N_.menu(c) : null;
  mobSheet([
    ['Fit', () => cmd('fit')], ['1:1', () => cmd('one')],
    [''],
    ['Copy settings', () => cmd('copy')], ['Paste settings', () => cmd('paste')], ['Reset all edits', () => cmd('reset')],
    [''],
    ['Save as preset…', () => cmd('new-preset')], ['Import presets…', () => cmd('import-presets')], ['Preset from a link…', () => cmd('import-preset-link')],
    [''],
    ['Export all to Photos', () => cmd('export-all')],
    ...(has && im.path ? [['Remove from Safelight', async () => {
      if (!confirm(`Remove ${im.name} and its edits from Safelight? (The copy in your Photos isn't touched.)`)) return;
      cmd('close-photo');
      await N_.removeFromLibrary(im.path);
      if (typeof openFolder === 'function') openFolder('/Library');
    }, true]] : [])
  ]);
}
function mobToolbar() {
  const hdr = document.querySelector('header');
  const bar = document.createElement('div'); bar.id = 'mobBar';
  const btn = (label, title, fn, cls) => { const b = document.createElement('button'); b.className = 'tb' + (cls ? ' ' + cls : ''); b.textContent = label; b.title = title; b.onclick = fn; bar.append(b); return b; };
  btn('+', 'Add photos', () => document.getElementById('btnOpen').click(), 'add');
  btn('↶', 'Undo', () => undo(-1));
  btn('↷', 'Redo', () => undo(1));
  const bf = btn('◐', 'Hold to see the original', () => { });
  const hold = on => { A.before = on; bf.classList.toggle('on', on); requestRender(false); };
  bf.addEventListener('pointerdown', () => hold(true)); for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) bf.addEventListener(ev, () => hold(false));
  bar.append(Object.assign(document.createElement('div'), { className: 'spacer' }));
  btn('Export', 'Save to Photos', () => document.getElementById('btnExport').click(), 'primary');
  btn('•••', 'More', mobMore);
  hdr.append(bar);
}
/* chips that jump to a panel section */
function mobSectionBar() {
  const insp = document.getElementById('insp');
  const bar = document.createElement('div'); bar.id = 'mobSecs';
  const want = [['Presets', 'Presets'], ['Basic', 'Basic'], ['Masks', 'Masks'], ['Curve', 'Tone curve'], ['HSL', 'Color mixer'], ['Grading', 'Color grading'], ['Detail', 'Detail'], ['Effects', 'Effects'], ['Crop', 'Crop & rotate'], ['Red eye', 'Red eye']];
  const secs = [...insp.querySelectorAll('.sect')];
  const titleOf = s => { const h = s.querySelector('h3'); return h ? h.firstChild && h.firstChild.nodeType === 3 ? h.firstChild.textContent.trim() : h.textContent.trim() : ''; };
  for (const [label, name] of want) {
    const s = secs.find(x => titleOf(x).toLowerCase().startsWith(name.toLowerCase()));
    if (!s) continue;
    const c = document.createElement('div'); c.className = 'chip'; c.textContent = label;
    c.onclick = () => {
      s.classList.remove('closed');
      insp.scrollTo({ top: s.offsetTop - bar.offsetHeight - 4, behavior: 'smooth' });
    };
    bar.append(c);
  }
  insp.prepend(bar);
  // on a phone the screen is the photo: the readouts start folded
  for (const x of secs) if (/^(capture|scope)/i.test(titleOf(x))) x.classList.add('closed');
}

/* ---------- boot ---------- */
document.addEventListener('DOMContentLoaded', () => {
  if (!MOB.on) return;
  document.body.classList.add('mobile');
  mobWireStage();
  // Shift / Alt from the Add / Subtract buttons
  if (typeof maskPointerDown === 'function') {
    const pd = maskPointerDown;
    maskPointerDown = (e, V, f) => pd(mobModKeys(e), V, f);
  }
  if (typeof buildCompControls === 'function') {
    // the buttons go just above the selected tool's own controls
    const bc = buildCompControls;
    buildCompControls = (host, m, c) => { const n = host.children.length; bc(host, m, c); mobModChips(host, c, host.children[n] || null); };
  }
  setTimeout(mobToolbar, 0);
  setTimeout(() => {
    mobSectionBar();
    const drop = document.querySelector('#drop > div');
    if (drop) drop.innerHTML = '<b>Add photos to start</b>Tap <b>+</b> to bring photos in from your library.<br>They stay in Safelight, edits and all, until you remove them.<br><br>Pinch to zoom · two fingers to pan · double-tap for 1:1';
  }, 1500);
  // iOS suspends a backgrounded app without warning: save pending edits as it goes
  const save = () => { try { if (typeof flushEdits === 'function') flushEdits(); } catch (e) { console.error(e); } };
  addEventListener('pagehide', save);
  document.addEventListener('visibilitychange', () => { if (document.hidden) save(); });
});
