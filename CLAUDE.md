# Prismatica

A psychedelic music visualizer (10 WebGL2 scenes that react to bass, beats and melody) by lunacrescens. MIT licensed.

It ships as:
- **The desktop app**: Electron, for Windows, macOS (Apple Silicon + Intel) and Linux.
- **A browser version**: one self-contained HTML file, generated from the app's source.
- **The Ripple Tank screensaver**: C++/OpenGL, `.scr` on Windows and `.saver` on macOS. It ships only inside the desktop download zips.
- **A website** on GitHub Pages: https://lunacrescens.github.io/prismatica/

## Layout

```
electron/            The app. Also the source of the browser version.
  main.js            Main process: window, GPU/software-rendering fallback, permissions, system-audio capture, lyrics IPC
  preload.js         window.prismatica bridge (lyrics lookups/search/sidecar .lrc, lyricsLogPath, tryGPU, keepAwake)
  lyrics-main.js     LRCLIB lookup, search, scoring, on-disk cache, log (main process)
  renderer.js        UI, keys, settings, playlist, WebGL render loop, screenshot mode (?shot=1)
  audio.js           Audio engine: analyser, element/system/mic/demo sources, gapless player (Audio.player)
  lyrics.js          Lyrics overlay, LRC parsing, tag readers (ID3/FLAC/Vorbis/MP4), search panel
  shaders.js         GLSL for all scenes + the SCENES table (name, params)
  index.html/style.css
  fonts/             Inter Variable (opsz+wght, 7 unicode-range subsets) + OFL.txt
  build/             icons, README-dist.txt (goes in the zips), add-to-menu.sh (Linux)
  scripts/package.js Builds the zips/tarball (@electron/packager); packs SCREENSAVER_DIR into them
  scripts/make-html.py  Generates the browser version (see "Browser version" below)
screensaver/         Ripple Tank screensaver: CMake, GLFW, glad. saver/core.h is the renderer (saver::Renderer)
website/             Static site: index.html, download.html, play/index.html (generated), site.webmanifest
.github/workflows/   release.yml (builds everything, releases on v* tags), pages.yml (deploys website/ on push to main)
```

## Commands

```sh
cd electron && npm ci
npm start                 # run the app
npm run dist:win          # dist/Prismatica-Electron-Windows-x64.zip
npm run dist:mac          # dist/Prismatica-Electron-Mac-*.zip (build on a Mac so the apps get ad-hoc signed)
npm run dist:linux        # dist/Prismatica-Electron-Linux-x64.tar.gz
npm run html              # regenerate website/play/index.html (the browser version)
SCREENSAVER_DIR=<dir> npm run dist:win   # include the screensaver (folder with the .scr, or the two .saver bundles)

cd screensaver && cmake -B build -DCMAKE_BUILD_TYPE=Release && cmake --build build --config Release
# macOS universal: -DCMAKE_OSX_ARCHITECTURES="arm64;x86_64". Linux builds a windowed test: prismatica_saver_test -w
```

Electron and @electron/packager are pinned to exact versions. The app has no runtime dependencies.

## Releasing

lunacrescens merges PRs on GitHub, then releases by tagging main:

```sh
git pull                  # tag the current main, not a stale local copy (this has gone wrong before)
git tag v1.2.1 && git push origin v1.2.1
```

`release.yml` builds everything and publishes the GitHub Release:
- The screensaver is built on Windows and macOS runners and handed to the Electron jobs.
- The app version comes from the tag (`npm version` from `GITHUB_REF_NAME`), so `package.json`'s version is only a fallback.
- Running the workflow by hand (workflow_dispatch) builds without releasing, which is useful for testing a branch.

**Don't rename release assets.** The website and README link to `releases/latest/download/<name>`:
- `Prismatica-Electron-Windows-x64.zip`
- `Prismatica-Electron-Mac-AppleSilicon-arm64.zip`
- `Prismatica-Electron-Mac-Intel-x64.zip`
- `Prismatica-Electron-Linux-x64.tar.gz`
- `Prismatica.html`

## Browser version

`scripts/make-html.py` builds `website/play/index.html` from the app's source:
- It inlines the JS and CSS, and embeds the fonts as data: URIs.
- It swaps the IPC lyrics backend for a fetch-based one.
- It **removes system audio and the microphone** (browser = music files + demo only).
- It adds a "Spotify, YouTube…" button that opens the download page. It's hidden while a song plays, because the duration bar needs the room.
- It adds a "needs a computer" screen that **blocks phones** (tablets and computers are fine).

It works by exact-text replacements (`must(src, old, new, what)`). If you edit a line in `index.html`, `renderer.js`, `lyrics-main.js` or `style.css` that a `must()` targets, the script fails loudly: update the script to match. After changing anything in `electron/`, run `npm run html` and commit the regenerated file. `pages.yml` also rebuilds it on deploy.

## Screensaver

- **Shaders:** `screensaver/src/shaders.h` and `scenes.h` mirror the GLSL and params in `electron/shaders.js`. Change a scene in one place, update the other. Ripple Tank is scene 7 (`SAVER_SCENE`), slowed down (`SPEED`).
- **Builds:** the macOS HD bundle defines `SAVER_RETINA`, `SAVER_SIM_CAP=100000` and `SAVER_RENDER_SCALE=0.75f`.
- **One renderer per view:** on macOS, every display (and the System Settings preview) gets its own view and GL context, so each view owns its own `saver::Renderer`. Don't share GL state between views.

## How the app works (things that aren't obvious)

- **GPU fallback:** if WebGL2 fails, the renderer sets `#nogl` and the main process relaunches with software rendering. It remembers this in `<userData>/software-rendering`.
  - A lost WebGL context is rebuilt in place (`initGL()`); it only falls back if the context stays lost for 8s.
  - A GPU-process crash only falls back the second time within 2 minutes (or once during startup).
  - Settings has "Try the graphics card again"; `--force-gpu` and `--software-rendering` flags exist too.
- **System audio** uses `getDisplayMedia` with `audio: 'loopback'` (Windows, macOS 14.2+, Linux via PulseAudio/PipeWire). Voice processing must stay **off**: on Linux, auto gain drops the system-audio input to ~8%.
- **Gapless playback** (Settings, off by default) lives in `Audio.player`:
  - It has the `<audio>` element's interface, so `renderer.js` uses it like the element.
  - When it's on, songs are decoded into memory and the next one starts sample-exact via `AudioBufferSourceNode.start(at)`.
  - Files over 200 MB, or that fail to decode, use the element.
- **Play order:** `order` in `renderer.js` holds track numbers, shuffled or not. `upNext()` is what plays by itself (repeat one/off apply), `step(±1)` is next/previous by hand. Anything that changes the order must call `queueNext()`, or gapless playback starts the old next song.
- **Song list** (U) shows `order`, so it's the shuffled order when shuffle is on. Dragging a song changes only `order` then; with shuffle off it rearranges `playlist` itself, so the new order survives a shuffle.
- **Scene picker:** `S.skip` holds the *names* of unticked scenes, so new scenes start ticked. Auto-cycle and R skip them; arrows and number keys reach every scene.
- **Keeping the screen on:** the render loop asks for it until there's been a minute of silence (`Audio.L.silent`), whatever the source. The app uses `powerSaveBlocker` in `main.js`, because `backgroundThrottling: false` makes the page think a minimized window is visible. The browser version uses `navigator.wakeLock`.
- **Media keys / now playing** use `navigator.mediaSession`, for music files only:
  - In system-audio mode the keys must stay with the app being listened to, so leaving files mode unloads the `<audio>` element (a paused one would keep the keys).
  - The system ignores Web Audio, so gapless playback loops a silent `<audio>` element alongside (`hush` in `audio.js`).
- **Reduce flashing** (Settings, off by default) is all in `renderer.js`, so the shaders still match the screensaver's. `soften()` calms the levels sent to the shaders, and the final picture is averaged over time in the `steady` target (`STEADY` seconds). Calming the levels alone isn't enough: the waveform and spectrum still flicker.
- **Lyrics:** sources are checked in order:
  1. a `.lrc` picked or dropped with the song;
  2. a `.lrc` next to the file (desktop only);
  3. embedded tags;
  4. LRCLIB (online lookup can be turned off).
  Only synced lyrics are shown. S opens the manual search; a chosen result is remembered per file.
- **Layout:** the control bar wraps to two rows under 1240px. The CSS var `--bar` (kept current by a ResizeObserver) positions the lyrics and the panels above it.
- **Icons and fonts:**
  - Bar icons are Material Symbols (Rounded, filled) as inline SVG in `index.html`; the play button toggles a `playing` class.
  - The font is bundled Inter; lyrics use Inter Display (`font-variation-settings: 'opsz' 32`).
  - Nothing loads from the network at runtime except LRCLIB.
- **Keys:** shortcuts ignore Ctrl/Cmd/Alt combos. Keys that move focus (S, comma, O) call `preventDefault` so they don't type into the newly focused field.
- **Settings** live in localStorage (`prismatica.settings`, lyrics keys in `lyrics.js`).

## Testing

There's no test suite. Changes are verified by running the app and driving it.

- **Headless:** Xvfb plus Chromium's software GL (`--use-angle=swiftshader --enable-unsafe-swiftshader --ignore-gpu-blocklist`). Then drive the page over the DevTools protocol (`--remote-debugging-port`), e.g. `DOM.setFileInputFiles` to open audio files.
- **Environment variables:**
  - `PRISMATICA_W` / `PRISMATICA_H`: window size.
  - `PRISMATICA_LRCLIB_URL`: point lyrics at a mock server.
  - `PRISMATICA_SHOTS` + `PRISMATICA_PLAN`: render screenshots and exit.
- **Screenshot mode:** `index.html?shot=1` renders frames offline with the demo track via `window.__shot(scene, secs, ui)`.
- **Known limits of headless rendering:**
  - Software rendering is slow, and it fails (renders black) at very large canvas sizes.
  - `capturePage` can hang on big windows.
  - Keep renders around 1280×540, or read the canvas directly.
- **Not available headless:** Firefox and Safari can't be tested here. lunacrescens uses Windows (GTX 1060), a 2020 M1 MacBook Air, Firefox and an iPhone.

## Working with lunacrescens

- **Changes go on a branch with a PR;** lunacrescens merges. Commit messages explain what was wrong and why.
- **Be quick and direct.** Deliver the simple part first instead of chasing a perfect version. Don't pad shell commands with `sleep`/`timeout` waits.
- **Be clear about what you couldn't test** (Firefox/Safari, real GPUs, macOS builds outside CI).
- **Third-party assets** need their license credited in `THIRD_PARTY_NOTICES.md`.
