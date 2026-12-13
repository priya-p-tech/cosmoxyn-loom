# Cosmoxyn Loom v0.1.0 launch video

A 78.4-second, 1920x1080, 30 fps video with a voiceover and burned-in captions, plus a 13-second GIF teaser for the
README. It follows the workflow of the product-launch-video skill
([EveryInc/product-launch-video](https://github.com/EveryInc/product-launch-video), MIT): brief, storyboard,
build, render audit, multi-agent review, iterate. One change from the skill: no Remotion. The scenes are plain
HTML/CSS/JS, and Playwright renders them frame by frame.

The shot list is in [storyboard.md](storyboard.md), the narration in [voiceover.md](voiceover.md). The MP4 is not in git: it goes on the GitHub release as an
asset. The teaser is committed as `docs/assets/launch-teaser.gif`.

## What is real and what is a mock

- **Web pages are real.** `capture/capture.ts` starts `loom-server` (its built `dist/`) against MongoDB with the
  demo data of `loom-server/e2e/media` (fake Google sign-in, fake YouTube player, made-up people Priya Patel,
  Arjun Mehta and Sara Khan), clicks through the home page, Team videos search, the watch page, the transcript,
  the comment box and a reply, and saves PNG stills plus the boxes of the elements the video points at. The
  video only moves a camera over those stills and draws a cursor, highlight rings and the dimming around a
  control. The seeded copy of the 1:12 comment is removed before capture, because the video types it.
  The same demo data feeds the README screenshots and GIFs (`npm run media:capture` in `loom-server`).
- **Desktop screens are HTML mocks**, because the app cannot be captured automatically. Every string is from
  `apps/desktop-gpui/locales/en.toml`, the layout and colours from `main_window.rs`, `target_overlay.rs`,
  `controls_window.rs`, `editor_export.rs` and `theme.rs`, and the icons are the app's own SVGs from
  `apps/desktop-gpui/assets/icons`, loaded at render time.
- **Numbers** are from the README's "The proof" section.

## Layout

| Path | What |
| -- | -- |
| `storyboard.md` | Brief, string sources and the shot table |
| `capture/capture.ts` | Captures the real web pages into `out/captures/` |
| `scenes/index.html` | The whole video as one page; `window.__setTime(t)` draws the frame at `t` seconds |
| `scenes/theme.css` | Brand tokens (logo gradient, `site.css` dark, the desktop editor palette), captions, cursor |
| `scenes/lib.js` | Easing, springs, keyframes, the camera over captures (`Shot`) and mocks (`Stage`), the cursor |
| `scenes/timeline.js` | Scene order, root-level crossfades (scenes never fade themselves out), captions |
| `scenes/s1-hook.js` … `s8-endcard.js` | One file per beat |
| `render/render.mjs` | Stills, review frames, chosen frames and the MP4 |
| `render/gif.sh` | The GIF teaser (silent), with the skill's ffmpeg GIF command |
| `voiceover.md` | The narration script: one line per beat with its start and window |
| `render/voiceover.py` | Kokoro TTS per line, timing check, mix, loudness, mux |
| `out/` | Everything generated (gitignored) |

## Re-render

Needs Node 22, ffmpeg, and `loom-server` installed and built (`npm ci && npm run build` in `loom-server/`).
Playwright, tsx and the MongoDB driver come from `loom-server/node_modules`; this folder has no dependencies of its
own and stays outside the bun workspace. MongoDB: `MONGODB_TEST_URI` if set (the `loom-tools/env.sh` Docker
`mongo:8.0`), otherwise mongodb-memory-server. The capture uses its own database and drops it at the end.

```sh
source "<loom-tools>/env.sh" && cd "$LOOM_REPO/media/launch-video"
npm run capture        # real web pages -> out/captures/ (about 1 minute)
npm run stills         # one or more stills per scene -> out/stills/
npm run review         # 25 peak and transition frames -> out/review/ + index.txt
npm run frames -- 37.6 44.5          # any times -> out/frames/
npm run render         # the silent MP4 -> out/cosmoxyn-loom-launch-silent.mp4 (h264, crf 18, yuv420p, +faststart)
npm run voiceover      # adds the narration -> out/cosmoxyn-loom-launch.mp4 (see Voiceover)
npm run probe          # both MP4s: duration, size, streams
npm run gif            # out/launch-teaser.gif (12.9 s, 800 px wide, 10 fps, must be under 6 MB)
cp out/launch-teaser.gif ../../docs/assets/launch-teaser.gif
```

Open `http://<server>/media/launch-video/scenes/index.html?t=37.6` (any static server rooted at the repo, as
`render.mjs` starts) to look at one frame in a browser.

## Voiceover

The narration is made locally with **Kokoro-82M** (hexgrad, Apache-2.0 weights) through **kokoro-onnx 0.6.1**
(MIT) on onnxruntime 1.32.0. No paid API, no account.

- **Voice:** `af_heart`, US English. Tried against `af_bella`, `am_michael` and `am_fenrir` on the same line:
  `af_heart` is Kokoro's top-graded voice, and it peaked cleanly (-3.9 dBFS) at a natural 2.75 words per
  second (165 wpm). `am_fenrir` clipped (+1.4 dBFS), and `af_bella` and `am_michael` were slower and less
  even. All lines are at speed 1.00.
- **Model files** (gitignored, in `tts-models/`), from the kokoro-onnx release `model-files-v1.0`:
  `kokoro-v1.0.onnx` (sha256 `7d5df8ecf7d4b1878015a32686053fd0eebe2bc377234608764cc0ef3636a6c5`) and
  `voices-v1.0.bin` (sha256 `bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d`).
- **Pinned Python packages:** [render/requirements-voiceover.txt](render/requirements-voiceover.txt), in a
  Python 3.12 venv at `.venv/` (gitignored). The phonemizer and espeak-ng (via espeakng-loader) are GPL-3.0
  build tools; they turn the text into phonemes on this machine and are not shipped with anything.
- **Mix:** `render/voiceover.py` makes one 48 kHz WAV per line in `out/vo/`, prints each line's start, end
  and window and stops if one does not fit, places the lines with `adelay` + `amix`, normalises with
  two-pass `loudnorm` to -16 LUFS integrated and a true peak of at most -1.5 dB, and muxes AAC 192 kbps
  stereo into the silent MP4 with `-c:v copy` (the video is not re-encoded and stays 78.4 s).

```sh
cd "$LOOM_REPO/media/launch-video"
/opt/homebrew/bin/python3.12 -m venv .venv
.venv/bin/pip install -r render/requirements-voiceover.txt
mkdir -p tts-models && for f in kokoro-v1.0.onnx voices-v1.0.bin; do
  curl -sSL -o "tts-models/$f" "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/$f"
done
shasum -a 256 tts-models/*            # compare with the sums above
npm run voiceover   # out/cosmoxyn-loom-launch-silent.mp4 -> out/cosmoxyn-loom-launch.mp4
npm run loudness    # EBU R128 summary of the voiced file
```

## How the frame-exact render works

Nothing in the scenes reads a clock or uses CSS animations: each frame is a pure function of `t`. The renderer
opens six pages, gives each every sixth frame, calls `__setTime(frame / 30)`, takes a PNG screenshot and pipes
the frames, in order, into one ffmpeg process (`-c:v libx264 -crf 18 -pix_fmt yuv420p -movflags +faststart`)
for the silent MP4; the voiceover is added afterwards without touching the video stream.
Rendering twice gives the same frames.

## Changing the video

- Timing: each scene file has its `start`/`end` and named click times at the top; captions are scene-local
  `[from, to, html]`, always at the bottom, so keep each shot's action above y 880.
- New copy must come from the README, the release notes or `en.toml`. Do not invent UI labels.
- After a change: `npm run stills`, look at every still, then `npm run render`.
