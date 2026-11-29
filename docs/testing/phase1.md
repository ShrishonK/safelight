# Phase 1 — Basic panel: hand test checklist

Run on **Windows** first (desktop with the RTX 3060, then the Iris Xe laptop), then **macOS**.
Start the app from the branch with `npm start`. Tick each box; note anything odd next to it.

## Automated (run these first)
- [ ] `npm test` — 18 unit tests pass
- [ ] `npm run test:render` — 25 render checks pass (a window flashes up and closes)

## Profile
- [ ] Basic panel opens with **Profile** at the top, set to *Standard*
- [ ] Each built-in profile (Neutral, Vivid, Portrait, Landscape, Matte, Monochrome) changes the look; Standard looks exactly like before this update
- [ ] **Amount** 0 = no change, 100 = the profile, 200 = stronger; double-click resets to 100
- [ ] *Import .cube…*: import any 3D LUT `.cube` (free ones are easy to find); it appears under *Imported* and applies
- [ ] *Match this camera…* on one of your Sony ARW files: a "Camera Matching — …" profile appears and the photo moves toward the camera's own JPEG look (compare with the JPEG if you shot RAW+JPEG)
- [ ] *Remove "…"* deletes an imported profile; a photo that used it falls back to Standard and the menu says the profile is missing
- [ ] Restart the app: imported and camera-matching profiles are still there

## White balance
- [ ] **As Shot** sets Temp and Tint to 0
- [ ] **Auto** gives a sensible result on: an indoor tungsten shot, an overcast shot, a sunset (sunset should stay warm-ish, not go grey)
- [ ] **Pick** (or press **W**), click something white or grey: it turns neutral. **Esc** cancels picking
- [ ] Dragging Temperature or Tint switches the chip to **Custom**

## Tone (regional)
- [ ] **Highlights −100** on a bright sky: the sky darkens *and keeps its cloud detail*; the foreground barely changes
- [ ] **Shadows +100** on a backlit subject: the subject lifts without a grey halo around it
- [ ] **Whites** / **Blacks** move the top and bottom ends
- [ ] Highlights −100, Shadows +100, Whites −100, Blacks −100 together: no tone inversions (bright things never end up darker than slightly less bright ones), no banding
- [ ] Look closely at high-contrast edges (a dark tree against sky) with strong Highlights/Shadows: no halos wider than a few pixels

## Presence
- [ ] **Texture +100** brings out surface detail (skin pores, fabric) without big halos; −100 smooths skin
- [ ] **Clarity +100** adds punch to midtone shapes; −100 gives a soft glow
- [ ] **Dehaze +100** on a hazy landscape cuts the haze; −100 adds fog. On a bright white wall it may roughen texture (expected)
- [ ] **Vibrance +100** on a portrait: clothes and background get richer, skin stays natural. **Saturation +100** boosts everything equally

## Sliders
- [ ] Tone and presence sliders read **−100 … +100**; Exposure still reads in stops (e.g. 1.25)
- [ ] Type a value into the number box (e.g. `-35`) → applies
- [ ] Hover a slider and use the scroll wheel: it moves 4 steps a notch; **Shift** for single steps
- [ ] Scrolling the panel past sliders scrolls the panel (doesn't grab sliders)
- [ ] Drag a slider, then **Ctrl+Z** once: the whole drag undoes in one step. Same for a burst of scrolling
- [ ] Double-click a slider or its label: resets

## Speed
- [ ] Desktop (3060): dragging any tone slider on a full-size raw stays smooth
- [ ] Laptop (Iris Xe): dragging stays usable; the preview may turn slightly softer *while* dragging and sharpens when you let go
- [ ] Export a full-size JPEG with strong Highlights/Shadows/Clarity/Dehaze: it matches the preview

## Old edits
- [ ] Photos edited in 1.10 open looking exactly the same (they get the Standard profile)
- [ ] Presets made before this update still apply correctly
