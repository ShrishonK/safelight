# Phase 3 — Manual mask tools: hand test checklist

Windows first (desktop with the RTX 3060, then the Iris Xe laptop), then macOS. `npm start` from `main`.

## Automated
- [ ] `npm test` passes
- [ ] `npm run test:render` passes (includes the brush, colour, luminance and depth checks)

## Old edits
- [ ] Brush masks painted in 1.11 or earlier still show their paint, and you can paint more on them

## Brush
- [ ] *Brush* creates a mask; the cursor shows the brush size and feather as two rings
- [ ] Size, Feather, Flow, Density sliders change the next stroke, not earlier ones
- [ ] Flow 30: one click paints faintly, scrubbing over the same spot builds up
- [ ] Density 40: however long you scrub, the stroke never goes past ~40 %
- [ ] *Eraser* chip, or holding Alt, removes paint
- [ ] `[` and `]` resize the brush
- [ ] *Auto Mask*: paint along a sharp edge (a roofline against sky) — the paint stays on the side you started
- [ ] Each stroke is one undo step (Ctrl+Z takes back one stroke)
- [ ] Zoom to 1:1 after painting at Fit: the stroke edges are still smooth (strokes are vectors)
- [ ] A painted mask saves and reloads (close the folder, reopen), and survives a re-crop
- [ ] On a 45 MP+ raw, painting a long stroke stays smooth on the 3060; acceptable on the Iris Xe

## Colour Range
- [ ] Create it with Colour Range: the next click on the photo picks a colour (a marker appears)
- [ ] Shift-click adds colours, up to 5 swatches; a sixth Shift-click says the limit
- [ ] Alt-click near a marker removes that colour
- [ ] Drag a box over a mottled area (foliage): the selection covers that whole range
- [ ] Refine: lower is stricter, higher takes in more
- [ ] *Pick from photo* turns sampling back on for an existing colour range

## Luminance Range
- [ ] Range bar: drag the two inner handles to set the range, the outer ones to set the falloff
- [ ] Click the photo: the range centres on that tone
- [ ] *Show luminance map* shows a greyscale version while you adjust

## Depth Range
- [ ] Without a depth map the panel offers *Estimate depth* (Phase 4 fills this in)
- [ ] With one: range bar works like luminance (near on the left, far on the right); *Show depth map* overlays it
- [ ] Click a near object: the range centres on its distance

## Shortcuts and overlay
- [ ] **O** toggles the mask overlay for the selected mask; its colour and opacity follow the mask settings
