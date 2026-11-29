# Phase 5 — Local adjustments: hand test checklist

Windows first (desktop with the RTX 3060, then the Iris Xe laptop), then macOS. `npm start` from `main`.

## Automated
- [ ] `npm test` passes (includes the v4 adjustment migration)
- [ ] `npm run test:render` passes (local vs global equivalence, Amount, overlap, colour, favourites)

## Old edits (open photos you masked in 1.11 first)
- [ ] They look exactly as before
- [ ] Their masks show the "Made before Safelight 1.12" note; **Use the new tone** changes Highlights/Shadows to the regional kind (detail kept)
- [ ] A 1.11 mask with Denoise × / Sharpen × set still shows those two under "From an older version"

## Every slider, on a radial mask over part of the photo
- [ ] Temperature, Tint, Exposure, Contrast
- [ ] Highlights, Shadows, Whites, Blacks: same feel as the global sliders, detail kept in the highlights
- [ ] Texture, Clarity, Dehaze (+ clears haze without going black; − adds haze)
- [ ] Hue (shifts colours), Saturation, Color + Color strength (tints but keeps brightness)
- [ ] Sharpness (+ crisper, − softer), Noise (+ smoother), Moiré (smooths colour patterns: try a fabric or screen), Defringe (purple/green edges on a backlit branch go grey)
- [ ] Color grading: Shadows / Midtones / Highlights tabs (hue, saturation, luminance), Balance
- [ ] Every slider: double-click resets, the number box takes typed values, hover + scroll adjusts (Shift for fine steps), the photo updates while dragging, letting go is one undo step

## Amount and overlap
- [ ] Amount 0 → no effect, 100 → as set, 200 → twice every slider
- [ ] Two overlapping masks with Exposure +0.5 each: the overlap is +1 EV
- [ ] A subject mask with Clarity and a sky mask with Dehaze: each stays in its own area

## Favorites and order
- [ ] ☆ next to a slider stars it; **★ Favorites** shows only starred sliders; **All** shows everything
- [ ] **Reorder**: drag sliders into a new order; the order holds for other masks, other photos and after a restart

## Speed
- [ ] On a 45 MP+ raw with 5+ masks, dragging any local slider is as smooth as a global one (3060 and Iris Xe)
