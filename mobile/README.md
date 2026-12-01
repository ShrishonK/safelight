# Safelight for iPhone

The same editor as the desktop app, in a native iOS shell
([Capacitor](https://capacitorjs.com)). Everything runs on the phone:
developing, masks, the AI models. Nothing is uploaded anywhere.

## How it's built (no Mac needed)

GitHub builds it on its own Macs whenever `renderer/`, `mobile/` or the
tests change on `main` or a `feature/ios…` branch. The workflow is
`.github/workflows/ios.yml`. You can also start it by hand: **Actions → iOS →
Run workflow**.

Each run:

1. **Builds the app for the iOS Simulator and runs a self-test in it.**
   - The test covers every render, mask and AI check from the desktop's
     `npm run test:render`, plus the iPhone storage and tiled export.
   - It runs in the real iPhone web engine, not a desktop browser.
   - The run fails if any check fails.
   - It keeps a screenshot of the app running in the Simulator.
2. **Builds `Safelight-unsigned.ipa`** for installing on an iPhone.

Download both from the run's page, under **Artifacts → safelight-ios**.

## Putting it on your iPhone

Apple only lets apps from outside the App Store onto an iPhone once they've
been signed with an Apple ID. Two ways to do that without a Mac:

### Free: Sideloadly on Windows (re-sign every 7 days)

1. On the PC, install **iTunes and iCloud from apple.com**. The Microsoft Store
   versions don't work with Sideloadly.
2. Install **Sideloadly** from <https://sideloadly.io>.
3. On the iPhone, turn on **Settings → Privacy & Security → Developer Mode**.
   The phone restarts.
4. Plug the iPhone into the PC and unlock it. If it asks, tap **Trust**.
5. In Sideloadly:
   - Drop in `Safelight-unsigned.ipa`.
   - Enter your Apple ID.
   - Click **Start**. Your password goes only to Apple.
6. On the iPhone, open **Settings → General → VPN & Device Management**, tap
   your Apple ID, then tap **Trust**.

With a free Apple ID the app stops opening after 7 days. To refresh it, repeat
step 5 with the same file (or a newer build). **Don't delete the app first.**
Re-signing over it keeps your library and edits; deleting it removes them.
A free Apple ID can have 3 such apps at a time.

### Paid: Apple Developer Program, $99/year (TestFlight, no cable)

Builds go to TestFlight and install from the TestFlight app. They last 90 days
and update themselves. This needs:

- an App Store Connect API key, and
- signing set up as secrets in this repo.

Ask for it to be added to the workflow when you have the account.

## Using it

- **+** brings in photos from your library. They're copied into Safelight, so
  your edits stay with them even if the original changes.
- **Export** saves the finished photo to Photos.
- **•••** has Fit / 1:1, copy and paste settings, presets, Export all, and
  removing a photo from Safelight. Removing it doesn't touch the copy in Photos.
- **Gestures:** pinch to zoom, two fingers to pan, double-tap for 1:1. Hold ◐ to
  see the original.
- **Instead of Shift / Alt:** Objects, Colour Range and the brush have
  **Add / Subtract** (or Erase) buttons above their controls.
- **Formats:**
  - JPEG and HEIC (what the iPhone shoots) open at full size.
  - DNG (including Apple ProRAW) and other camera raws are developed on the
    phone. That's slower than on the desktop.
- **Not on the phone:** neural denoise (too heavy for a phone's memory: use the
  desktop app) and moving culled files between folders.

## Working on it locally

```
cd mobile
npm install
node scripts/build-www.mjs      # packs ../renderer into www/ with the iPhone bridge
```

To check the phone layout in any browser, serve `mobile/www` and open
`index.html?mobile=1`. In a browser it keeps its library in IndexedDB instead
of the app's files.

- `platform-ios.js`: `window.native` for iPhone (library, edits, exports)
- `../renderer/mobile.js`: gestures, phone toolbar, Add / Subtract
- `selftest.js`: the checks the Simulator run performs
