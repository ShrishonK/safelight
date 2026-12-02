# Safelight

A raw and photo developer that runs as a real desktop app on macOS, Windows and Linux.
GPU processing, live tone curves, five kinds of mask, camera raw decoded in place.

---

## Getting an installer

I can't hand you a signed `.dmg` from a Linux sandbox — a Mac app has to be built on a Mac,
and an unsigned installer from a stranger is exactly the thing you shouldn't double-click.
So here are the two honest paths. Both end with a normal install wizard.

### Path A — build it yourself (5 minutes, one time)

Install [Node.js 20+](https://nodejs.org) (the .pkg installer from that page), then in Terminal:

```bash
cd safelight-desktop
npm install
npm run dist:mac      # or: dist:win  /  dist:linux  /  dist  for everything buildable here
```

You get `dist/Safelight-1.0.0-arm64.dmg` (plus an Intel one). Open it, drag Safelight to
Applications, done. On Windows the same steps produce `dist/Safelight Setup 1.0.0.exe` —
a normal NSIS wizard with a "choose install location" step, Start-menu and desktop shortcuts.

**First launch on macOS.** The app isn't signed with an Apple Developer certificate ($99/year),
so Gatekeeper will complain the first time. Either right-click the app → **Open** → **Open**,
or run this once:

```bash
xattr -dr com.apple.quarantine /Applications/Safelight.app
```

If you ever want to hand this to someone else, get a Developer ID certificate and set
`CSC_LINK` / `CSC_KEY_PASSWORD` before `npm run dist:mac`; electron-builder signs and
notarizes from there.

### Path B — let GitHub build all three (no toolchain on your machine)

Push this folder to a GitHub repo and tag it:

```bash
git init && git add . && git commit -m "Safelight"
git tag v1.0.0 && git push origin main --tags
```

`.github/workflows/build.yml` runs on real macOS, Windows and Ubuntu machines and attaches
the `.dmg`, `.exe`, `.AppImage` and `.deb` to the run. Download and install like any other app.
This is also how you'd ship it to anyone else.

### While you're deciding

`npm start` runs the app immediately from source — same app, no installer.

---

## What it does

**Develops camera raw in place.** CR2, CR3, NEF, ARW, RAF, RW2, ORF, DNG and friends are
demosaiced inside the app (LibRaw 0.22 compiled to WebAssembly, bundled) into linear 16-bit
float and handed straight to the GPU with full highlight headroom. LibRaw reads every Sony body
through the a7R V, a6700, FX30 and a9 III, including lossless and lossy compressed ARW, and Canon
CR3; a 24 MP frame takes about 4 seconds. dcraw is kept as a fallback. However many photos are
decoding at once (opening a folder, the background cache, a batch denoise), they share one
memory budget sized from the computer's RAM, and a decode that fails is tried again on its own. Clicking a raw shows the camera's embedded JPEG
immediately, a half-size linear develop a couple of seconds later, and the full-resolution
demosaic finishes in the background — sliders work the whole time. The neighbouring frames
are developed ahead of you, so stepping through a shoot rarely waits. JPEG, PNG and WebP
open instantly.

**The panel, top to bottom**

- **Scope** — live RGB histogram with clipping readout.
- **Crop & rotate** — crop tool with aspect presets, straighten, 90° rotation, flips.
- **Basic** — temperature, tint, exposure, contrast, highlights, shadows, whites, blacks,
  texture, clarity, dehaze, vibrance, saturation.
- **Tone curve** — RGB plus per-channel R/G/B, click to add points, monotone spline so it
  never overshoots, histogram behind the grid, updates as you drag.
- **Color mixer** — change only certain colours: hue, saturation and luminance for eight colour
  bands (red, orange, yellow, green, aqua, blue, purple, magenta), one colour at a time (**By
  color**) or one property across all eight (**Hue**, **Saturation**, **Luminance**). Separate from
  colour grading, which tints by brightness rather than by colour. Every mask has one too.
- **Sliders show their colours** — Temperature runs blue to yellow, Tint green to magenta, the mixer's
  sliders through each colour's hues, from grey to that colour, and from dark to light; colour
  grading's saturation takes the colour of its hue.
- **Color grading** — separate hue/saturation for shadows, midtones, highlights, plus balance.
- **Detail** — sharpening with radius and a detail threshold that protects stars, luminance
  and colour noise reduction.
- **Effects** — vignette with feather and roundness, grain with size.
- **Masks** — linear gradient, radial, brush, luminance range, colour range. Up to six per
  photo, each invertible, each with its own exposure, contrast, highlights, shadows,
  saturation, temperature, tint and texture.

**Red eye** — press `E` (or **Fix red eye** in the Red eye panel) and click each red pupil. The
circle finds the pupil, centres itself on it and sizes itself to fit; drag while placing to size
it by hand, drag a circle to move it, Alt-click to remove it. Only strongly red pixels change, so
the catchlight, iris and eyelid are left alone, and **Pupil darkness** sets how deep the fixed
pupil goes. Like a crop, red-eye fixes stay with their photo: copy/paste and presets skip them.

**Cull** — the **Edit | Cull** toggle in the header swaps the editor for a viewer: panels out of
the way, the photo filling the window with arrows either side, and a ribbon along the bottom
showing the seven frames before and after it. Arrow keys (or the side arrows, or a click in the
ribbon) walk the shoot, and `K` flags what is worth editing — a flagged frame carries a
translucent green bar across the bottom of its preview. A dropdown narrows the shoot to one kind
of file (raw only, say, when a card holds raw and JPEG of every frame). **Move to new workspace…**
moves — not copies — the flagged photos into a new folder (a "Selects" folder beside them unless
you pick elsewhere) and opens it in its own tab, back in Edit. Nothing is overwritten, a name
already in use gets a number, moving across drives copies before it deletes, `.xmp` / `.slcar`
sidecars and your edits go with each photo, and **Move back** undoes the last move while the app
is open. Flags belong to the folder and survive a restart. While culling, the full-resolution
decode waits until you zoom in, so stepping through stays quick.

**Workspaces** — each tab above the panels is a folder. `+` opens another; tabs, and the photo you
were on in each, come back after a restart. Both modes can sort a folder by name or by file type.

**Neural denoise** — runs on the GPU through WebGPU where it can, otherwise on several CPU
threads; the Device setting in its dialog forces one or the other, and the finished message says
which ran. An fp16 export of a model runs about twice as fast on a GPU.

**Every raw in a folder decoded ahead of you** — opening a folder starts a background pass that
decodes its raws one after another, from the photo you're on outwards, and keeps each result on disk
(a compressed linear `.fedr` in the app's data folder). After that a raw opens at full resolution in a
second or two instead of waiting 20–30 s for the demosaic, and the batch denoiser reads from the same
cache. A small "Decoding 12/83" note above the filmstrip shows the pass while it runs. Raws you open
yourself are cached by their own decode. The cache is keyed by path, size and date, so an edited or
replaced file is decoded afresh; it trims itself, least recently opened first, to at most 25 GB and
never more than a quarter of the drive's free space. File → Clear decoded raw cache empties it.

**Denoise a whole folder in the background** — **Denoise all** (above the filmstrip, in the Cull bar,
or `Ctrl+Shift+D`) runs the neural denoiser over every raw in the workspace while you keep working.
Each raw is replaced in the folder by a denoised linear raw — a `.fedr` with the same name — and the
original raw moves into an **Originals** folder beside it, never deleted. Edits carry over: the
denoised file sits at the raw's own exposure, so a look you made on the raw fits it unchanged, and a
photo you are editing when its turn comes just gets cleaner pixels under your sliders. A small pill
in the corner of the photo shows which frame is running, how far along it is and roughly how long is
left, with pause and stop; queued frames carry a **DN** badge in the filmstrip. Stopping keeps
whatever is already finished. While a batch runs the computer is kept from sleeping, and if the
GPU stops answering (a driver reset, a lost device) the GPU runtime is rebuilt and the photo in
progress starts again — hover the pill to see which GPU it's on and whether that has happened. Pressing the button again later picks up the raws still left. Before a
frame goes through the network it is lifted to the exposure you edit it at (or to a typical
mid-grey if it is unedited), so the model sees the noise as you will; highlights that lift would clip
keep their original pixels. On a machine with two GPUs WebGPU picks the high-performance one.

**Basic panel** — **Profile** sets the starting look: Safelight's Standard rendering or a built-in
look (Neutral, Vivid, Portrait, Landscape, Matte, Monochrome), any 3D LUT you import as a `.cube`,
or a **Camera Matching** profile fitted to your camera's own JPEG look from one of its raws.
**Amount** runs 0–200. White balance has **As Shot**, **Auto** and an eyedropper (**W**).
Highlights, Shadows, Whites and Blacks are regional: they move a smooth, edge-aware base layer
and leave fine detail alone, so a −100 Highlights keeps the clouds. Shadows +100 lifts a tone two
stops under middle grey by about a stop and barely moves grey itself; Blacks reaches from the
black point up into the lower shadows (+100 lifts the darkest tones about 2.4 stops, −100 sinks
them about 3). A mask's sliders use the same curves on the area it covers. Texture works on fine
detail, Clarity on larger shapes, Dehaze uses a dark-channel haze model, and Vibrance protects
skin. Tone and presence sliders read −100 to +100; hover a slider and scroll to adjust it.

**Masks** — up to 16 per photo. Each mask is a list of components — brush, linear or radial
gradient, colour or luminance range, the AI subject, or another mask — combined by adding,
subtracting or intersecting, so a sky gradient can have the subject cut out of it. Masks can be
renamed, hidden, duplicated, reordered and shown as a coloured overlay (**O**); **Amount**,
**Feather** and **Edge** shape the whole mask. Masks live in the photo's own coordinates, so they
stay put when you re-crop; each is rendered once into its own layer, so moving its sliders costs
no more than a global slider.

**Brush** strokes are stored as strokes, not pixels, so they're sharp at any size and cost almost
nothing on disk: **Size**, **Feather**, **Flow** (how much each dab adds) and **Density** (the most a
stroke can build up to); **Eraser** or Alt to remove, **Auto Mask** to stop at edges, `[` `]` to
resize. **Colour Range**: click a colour, Shift-click to add up to five, Alt-click to remove one, or
drag a box to sample an area; **Refine** tightens it. **Luminance Range** and **Depth Range** have a
range bar with falloff handles — click the photo to centre the range on that tone or distance —
and **Show luminance/depth map** to see what they're reading.

**Local adjustments** — each mask has the full set: Temperature, Tint, Exposure, Contrast, Highlights,
Shadows, Whites, Blacks, Texture, Clarity, Dehaze, Hue, Saturation, Color (a tint that keeps the
brightness), Sharpness, Noise, Moiré and Defringe, plus its own colour grading (shadows, midtones,
highlights, balance) and its own **colour mixer** (darken only the blues of a sky, or calm only the
reds and oranges of a face). They work as per-pixel parameters: each mask's sliders are weighted by its
coverage and **Amount** (0–200%, scaling every slider at once) and summed, so overlapping masks add
up, and a local Highlights or Clarity is the same edge-aware operation as the global one. Star (☆)
the sliders you use to see only them under **★ Favorites**; **Reorder** lets you drag them into your
own order. Masks made before 1.12 keep their old arithmetic until you press **Use the new tone**.

**AI masks** — **Subject**, **Sky**, **Background**, **Objects** (click, or drag a box; Shift-click to add,
Alt-click to take away), **People** (each person, and their face skin, body skin, eyebrows, eye sclera,
iris and pupil, lips, teeth, hair and clothes), **Landscape** (sky, water, vegetation, mountains,
natural ground, artificial ground, architecture) and **Depth**. Every model ships with the app and runs
on your machine — on the GPU (WebGPU) when there is one — in a background worker, so editing never
waits. Each photo is analysed once; the maps are saved with the edit, in the photo's own coordinates,
and refined against the photo at full resolution when they're drawn, so edges hold up at 1:1 and in
exports. Models, sources and licences: `renderer/vendor/models/MODELS.md`.

**Neural denoise on one photo** — **Neural denoise…** in Detail denoises the photo on screen the same
way Denoise all does, in the background: the denoised file (`.fedr`) takes the photo's place in its
folder with your edits still live on top, and the original (raw or JPEG) moves into **Originals**,
never deleted. Moving to another photo and back, closing the folder or restarting all show it
denoised. If a folder batch is already running, the photo goes to the front of its queue.

**Presets** — the Presets panel sits under the histogram. **+ Save current…** saves the look (name,
group, an optional `1`–`9` key, and a `.slpreset` file to share if you want one); ✎ renames,
regroups or updates a preset from the photo on screen. Hover any preset to preview it on the photo,
click to apply. **Import…** and **From link…** bring in presets made for Lightroom, which is how they
are shared online: Lightroom Classic / Camera Raw `.xmp`, older `.lrtemplate`, Lightroom mobile
`.dng` presets, and `.zip` packs of any of those (folders inside a pack become groups; a look that
ships as both `.xmp` and `.dng` installs once). Dropbox, Google Drive and GitHub share links work.
Lightroom presets only change what they list, so they land on top of your current look; their
values are translated to Safelight's sliders, so the result is close to the original, not
identical. Creative profiles (LUT-based `.xmp`) can't be used. Dragging preset files onto the window
installs them too.

Masks travel in presets. Gradients and range masks go as they are; **Subject**, **Background**,
**Sky**, **Landscape** and **People** masks go as the question ("the subject"), so when the preset
lands on another photo Safelight finds that photo's own subject (or sky, or people) and applies the
mask's settings to it straight away. Pasting settings does the same. Brushed masks and Objects
(picked with a click on one photo) stay with their photo. Applying a second preset replaces the
masks the first one brought; masks you made yourself are kept.

**Handing edits to someone in Lightroom** — `File → Export for Lightroom…` (`Ctrl+Alt+E`) writes
each photo the way Lightroom (Classic or desktop) reads edits, into a folder you choose:

| photo | goes out as |
| --- | --- |
| raw (ARW, CR3, NEF…) | the original, copied, with a `<name>.xmp` sidecar beside it |
| denoised `.fedr`, PNG, TIFF, WebP | a linear DNG (the pixels before any edit, denoise included) with the edits inside |
| JPEG | the original with the edits inside |

Import that folder in Lightroom and every edit is a live slider: white balance (as Kelvin and tint,
worked out from the camera's own as-shot white), the Basic and Presence sliders, tone curve,
colour mixer, colour grading, detail, vignette, grain, crop and rotation, and masks — linear and
radial gradients, brush strokes, luminance ranges, and Subject / Background / Sky, which carry no
pixels: Lightroom works them out again with its own AI. People parts, Objects, colour and depth
ranges and a mask's colour grading or colour mixer have no Lightroom equivalent Safelight can write; the export
says which masks it left out. The two apps' slider maths differ, so the look is close rather than
identical. `File → Save as Lightroom preset…` saves the current look as a Camera Raw preset `.xmp`
(without crop and white balance, which belong to a photo).

**Getting through a shoot** — filmstrip on the left, arrow keys to move, `⌥⌘C` / `⌥⌘V` to copy
settings between frames, `⇧1`–`⇧9` to save a look and `1`–`9` to apply it. Presets survive
restarts. Export one photo with a save dialog, or the whole roll into a folder.

## Shortcuts

| | |
|---|---|
| `⌘O` | open photos |
| `⇧⌘K` | Edit / Cull |
| `E` | red-eye tool on / off |
| `K` | flag this photo (in Cull) |
| `\` (hold) | show the original |
| `⌘B` | toggle original |
| `Z` | fit / 100% |
| `C` | crop tool |
| `G` `M` `B` | add linear, radial, brush mask |
| `L` `K` | add luminance, colour mask |
| `O` | mask overlay on/off |
| `[` `]` | brush size |
| `⌘Z` / `⇧⌘Z` | undo / redo |
| `←` `→` | previous / next photo |
| `⌘E` / `⇧⌘E` | export photo / all photos |
| `⇧⌘D` | denoise every raw in the folder (background) |

Drag any slider's **label** to scrub it; hold shift for fine steps; double-click to reset.

## Notes on the picture

- Everything downstream of the curve happens in linear light at half-float precision, so
  pushing exposure on a night frame recovers real highlight detail rather than grey mush.
- Sharpening and noise reduction are resolution-dependent, as in Lightroom — judge them at
  1:1, not fit.
- Edits are never written to your originals. Each edited photo gets a small record (settings,
  brush paint, a developed thumbnail) in the app's data folder, so leaving a photo, closing the
  folder or quitting never loses a look — it's only baked into pixels when you export.
  `File → Save settings sidecar` writes a portable `.slcar` you can re-apply elsewhere.
- Zoomed out, each screen pixel averages the photo pixels it covers (a 24 MP frame at fit size
  is about six to one), so fine detail and grain don't alias into a pixelated look. Photos that
  only exist at full size (a denoised `.fedr`, a JPEG) get a half-size copy for the fit view.
- If a Subject, Sky or People mask comes back without its map, the photo is analysed again
  when it opens, so the mask and anything subtracting it keep working.
- `Help → Show log file` opens the folder with `safelight.log`: warnings, errors and a note
  of each photo opened and each denoise swap. Attach it when something goes wrong.

## Layout

```
main/main.js         window, menus, dialogs, file associations, edit records, thumbnail cache
main/preview.js      pulls the embedded JPEG out of a raw without decoding it
main/preload.js      the only bridge between the app and the OS
renderer/index.html  interface
renderer/app.js      the developer: WebGL2 pipeline, curves, masks, export
renderer/native.js   desktop layer: native dialogs, menus, preferences, export
renderer/loader.js   photos in memory: preview → half → full, worker pool, memory budget, edits
renderer/rawworker.js  raw decoding off the interface thread
renderer/folder.js   folder browser, filmstrip, thumbnails
renderer/cull.js     Cull mode: flags, file-type filter, moving the keepers to a new workspace
renderer/rawcache.js      decoding a folder's raws in the background, and the on-disk cache of decodes
renderer/batchdenoise.js  Denoise all: the background queue, the status pill, swapping raws for .fedr
renderer/presetimport.js  reads Lightroom .xmp / .lrtemplate / mobile .dng presets and .zip packs
renderer/schema.js        settings version and migration of older edits
renderer/tone.js          regional tone, clarity and dehaze (guided filter, dark channel)
renderer/profiles.js      profile looks, .cube reading/writing, camera-matching fit
renderer/profileui.js     profiles in the panel and on the GPU
renderer/wb.js            white balance: As Shot, Auto, eyedropper
renderer/maskmodel.js     masks as data: components, migration from 1.x masks, render order
renderer/maskgpu.js       masks into texture layers (one pass per component)
renderer/maskui.js        the Masks panel and on-photo handles
renderer/brushgpu.js      vector brush strokes, painted on the GPU (flow, density, auto mask)
renderer/masktools.js     colour sampling, luminance and depth range bars
renderer/aimasks.js       AI masks: analysis, people and their parts, pickers, objects
renderer/aiworker.js      the AI masks' networks, in a worker
renderer/aigpu.js         AI maps refined against the photo at full resolution (guided filter)
renderer/vendor/models/   bundled networks and MODELS.md (sources, licences)
tests/                    npm test (unit) and npm run test:render (headless render checks)
renderer/denoisecore.js   the tiled network pass, shared by the page (GPU) and the denoise worker
renderer/gpuhost.js       the batch's GPU runtime in a frame of its own, rebuilt if the GPU is lost
renderer/denoiseworker.js the neural denoiser in a worker, so a long batch never blocks the interface
renderer/fedrworker.js    unpacks compressed .fedr files off the interface thread
renderer/rawdecode.js     raw -> linear half floats with LibRaw (dcraw as fallback), for the worker and the page
renderer/lrexport.js      Safelight settings -> Lightroom / Camera Raw crs: XMP (sidecars, presets, JPEG APP1)
renderer/dngwrite.js      linear DNG writer (16-bit, sRGB-primaries colour matrix, XMP inside)
renderer/lrexportui.js    File > Export for Lightroom and Save as Lightroom preset
renderer/vendor/libraw/   LibRaw 0.22.1 as WebAssembly (libraw-wasm-nothread), its licences; tools/vendor-libraw.mjs rebuilds it
renderer/vendor/     dcraw compiled to JavaScript (patched; see the note at the top of dcraw.js), the fallback decoder
tools/rawprep.py     fallback converter if a camera the bundled decoder doesn't know shows up
build/               icon and macOS entitlements
```

`.fedr` files written by the batch denoiser are compressed (header `"version": 2,
"compression": "deflate-shuffle"`) — about half the size of an uncompressed one — and carry the raw's
capture data. Safelight 1.8 and earlier can't open these.

`tools/rawprep.py` (needs `pip install rawpy numpy pillow`) writes `.fedr` files — the same
linear format the app uses internally — for any raw the built-in decoder chokes on:

```bash
python tools/rawprep.py ~/shoot/*.ARW --max-dim 4000
```

## Requirements

macOS 11+, Windows 10+, or a modern Linux. Any GPU from the last decade. Safelight sizes its
photo cache to the machine (about 512 MB of textures on an 8 GB computer, less on smaller ones)
and decodes raws in background workers that return their memory as soon as they finish.
