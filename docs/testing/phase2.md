# Phase 2 — Masking framework: hand test checklist

Windows first (desktop with the RTX 3060, then the Iris Xe laptop), then macOS. `npm start` from `main`.

## Automated
- [ ] `npm test` passes
- [ ] `npm run test:render` passes (includes the mask checks)

## Old edits (do these first, on photos you masked in 1.11 or earlier)
- [ ] Every photo with masks opens looking exactly as before
- [ ] Old brush masks still show their paint and can be painted on
- [ ] Old masks that subtracted or intersected another mask still do (they show a "Mask: …" component)

## The list
- [ ] Create masks with each button (Linear, Radial, Brush, Luminance, Color, Subject); each gets its own overlay colour dot
- [ ] Up to 16 masks per photo; the 17th says so
- [ ] Double-click a mask's name to rename it (Enter keeps, Esc cancels); the name box under *Mask* works too
- [ ] ● / ◌ hides and shows a mask's adjustments; a hidden mask's name is dimmed
- [ ] ⧉ duplicates (painted masks get their own copy of the paint); × deletes
- [ ] Drag a mask row onto another to reorder
- [ ] Deleting a mask that another mask subtracts removes that component from the other mask

## Components
- [ ] *+ Add…*, *− Subtract…*, *∩ Intersect…* each offer every tool and every other mask
- [ ] Radial mask → *Subtract… Subject*: the edit stays off the person
- [ ] Click a component's +/−/∩ sign to cycle it (the first component stays *add*)
- [ ] ⊘ inverts a single component; *Invert* under *Mask* inverts the whole mask
- [ ] Selecting a component shows its handles on the photo; gradients move and resize; brushes paint (Alt erases, [ ] resize)

## Mask settings
- [ ] **Amount** scales all of the mask's adjustments together (0 = off)
- [ ] **Feather** softens the mask's edge (try on a radial or a subject mask)
- [ ] **Edge** + hardens the boundary, − softens it
- [ ] **Overlay (O)** shows the mask in its colour; change the colour and the opacity; **O** toggles it
- [ ] **Helper only**: the mask stops changing the photo but can still be subtracted from others

## Coordinates
- [ ] Make a radial and a brush mask, then re-crop and rotate the photo: they stay on the same part of the photo
- [ ] Old (1.11) masks keep their old behaviour (they were tied to the frame)

## Undo and speed
- [ ] Ctrl+Z undoes adding, deleting, reordering and editing masks
- [ ] With 6+ masks, dragging a mask's Exposure stays as smooth as a global slider (the mask itself isn't recomputed)
- [ ] Export matches the preview with several masks
