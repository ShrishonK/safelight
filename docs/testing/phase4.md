# Phase 4 — AI masks: hand test checklist

Windows first (desktop with the RTX 3060, then the Iris Xe laptop), then macOS. `npm start` from `main`.
Every model is bundled (`renderer/vendor/models`, `renderer/vendor/facemesh`): unplug the network
for the first run to be sure nothing is downloaded.

## Automated
- [ ] `npm test` passes
- [ ] `npm run test:render` passes (includes the AI checks; they take a minute on the CPU)

## Speed (note the times the status line shows; first use of each model includes loading it)
| | 3060 | Iris Xe |
|---|---|---|
| Subject | | |
| Sky | | |
| People (one person) | | |
| Depth | | |
| Objects: first click / later clicks | | |

- [ ] While a model runs, sliders, painting and scrolling the filmstrip still respond
- [ ] The status line under the AI chips says what's running, and whether it's on the GPU or CPU

## Subject / Background / Sky
- [ ] *+ Subject* on a portrait: the person, hair edges following the hair at 1:1
- [ ] *+ Background*: everything else
- [ ] *+ Sky* on a landscape with trees against the sky: sky between branches selected after a moment at 1:1
- [ ] On a photo with no sky, *+ Sky* says so instead of making an empty mask
- [ ] *Refine edges* off/on: off is softer and blockier at 1:1
- [ ] Export at full size: the mask edge is as sharp as on screen at 1:1
- [ ] Re-crop and rotate: the masks stay on the subject/sky
- [ ] Close the folder and reopen: the masks are still there and the models don't run again

## Objects
- [ ] *+ Objects*, then click a thing: it's selected (the status line asks for the click)
- [ ] Drag a box around a thing instead: it's selected
- [ ] With the object component selected: Shift-click adds a part, Alt-click removes one; green/red dots show the clicks
- [ ] *Pick again*, then click elsewhere: a new selection
- [ ] Esc while waiting for a click cancels

## People
- [ ] A group photo (2–5 people): *+ People* lists each person with a small portrait
- [ ] Each part: Entire person, Face skin, Body skin, Eyebrows, Eye sclera, Iris and pupil, Lips, Teeth, Hair, Clothes
- [ ] *Separate masks* makes one mask per ticked part; unticked makes one mask with all of them
- [ ] Someone facing away: their face parts are greyed out, Entire person/Body skin/Clothes still work
- [ ] The Person / Part menus on a person component switch it to another person or part

## Landscape
- [ ] *+ Landscape* lists the seven kinds with how much of the frame each covers; absent ones are greyed out
- [ ] Water, Vegetation, Mountains, Natural ground, Artificial ground, Architecture each select the right thing on a suitable photo

## Depth
- [ ] *+ Depth* → *Estimate depth*: the map appears (Show depth map), near is bright
- [ ] Depth Range edges follow outlines, not blocks

## Combining
- [ ] Sky mask → *Subtract… Subject*: a person against the sky is left out of the sky edit
- [ ] Subject → *Intersect… Luminance*: only the bright parts of the subject
