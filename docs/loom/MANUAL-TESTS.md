# Cosmoxyn Loom — manual tests (human checklist)

Everything here needs a person: a real Google sign-in, a YouTube channel, the Render deploy, full Xcode,
macOS Screen Recording permission, the Windows PC, a signing certificate, a native speaker, or a network
monitor. Agents cannot do these steps (05 rules: no sign-in to Google, YouTube, Render or Atlas; no GitHub
settings; no tags). The automated suites that cover the same logic are listed in "Auto"; a green automated
test does not replace the manual run.

Sources: `docs/loom/specs/GAPS.md` section C (G26, the 04 test plan revised for the 29 Nov scope) and section D
(owner decisions), DSK-03/17/19/20 and MAN-01..08 from 06, WP-M1..M4 from `specs/server.md`, spikes S2..S5 from
`specs/cli-ci.md` Appendix D, the needs-human notes in `PROGRESS.md` and the specs, and the W17 test pass.

How to record results: write `Pass` or `Fail` in each machine column (`—` when the case does not apply), and in
Note anything worth keeping (build version, date, ticket). Mac A = Apple Silicon build Mac, Mac B = Intel Mac,
Windows = the Windows PC.

The phases are in the order to do them. A phase only needs the phases above it.

---

## Phase 0 — Read first: rules for running tests on the build Mac

- [ ] **Do not run two loom-server e2e runs at once.** Nothing else may run `npm run test:e2e` in
  `loom-server/` (or the `e2e-web`, `links` or `real-server` CI steps, or anything that writes
  `loom-server/e2e/.state.json` or uses port 18080) while one is running. One run's teardown can stop the
  other run's server, which shows up as random `e2e-web` failures (seen once during the W17 test pass with
  agents running in parallel). A code fix (a separate state file and port for each run) would be a separate
  task; no code was changed for it.
- [ ] **`target/debug/cap` is shared.** `scripts/loom-e2e-desktop.mjs` and the `real-server` step use it as the
  test CLI and need it built with `--features loom-test-endpoints`. Another build (for example
  `cargo build -p cap` without the feature) overwrites it. During W17 a parallel process rebuilt it without
  the feature at 07:39; it was rebuilt with the feature afterwards. Before a desktop E2E run, rebuild it:
  `cargo build --locked -p cap --features loom-test-endpoints` (or pass `--build` to the script).
- [ ] Use the repo's environment: Node 22, Bun 1.4.4, rustup with 1.88.0 (root workspace) and 1.95.0
  (`apps/desktop-gpui`; the default stable toolchain crashes its test binaries). Keep at least 10 GB free
  (`df -h /`).

---

## Phase 1 — Build Mac setup: full Xcode and Screen Recording (Mac A)

The agents ran with an `xcodebuild` stand-in and without Screen Recording permission, so these parts were
skipped (not failed).

| # | Step | Command | Expected | Pass/Fail | Note |
|---|---|---|---|---|---|
| 1.1 | Install full Xcode from the App Store, then select it | `sudo xcode-select -s /Applications/Xcode.app/Contents/Developer && xcodebuild -version` | Prints `Xcode 16.x` and a build number. Use a shell that does not put the `loom-tools/xcodebuild-shim` folder on `PATH` | | |
| 1.2 | Accept the licence and first-launch tasks | `sudo xcodebuild -license accept && sudo xcodebuild -runFirstLaunch` | Both exit 0 | | |
| 1.3 | Grant Screen Recording to the terminal | System Settings → Privacy & Security → Screen Recording → add Terminal (or iTerm), then quit and reopen it | The terminal is listed and switched on | | |
| 1.4 | Spike S1 human part (PROGRESS W1): record 10 s with the CLI (the installed app's `cap-cli`, else `target/debug/cap`) | `node scripts/loom-e2e-desktop.mjs --build --only DSK-01` | `DSK-01 PASS` with `10 s recording, duration ~10.0 s, mp4 … bytes` | | |
| 1.5 | Desktop E2E with real capture (DSK-01, 02, 06 and DSK-07..16) | `node scripts/loom-e2e-desktop.mjs --build --rust` | DSK-01, 02, 06 and 07..16 PASS. DSK-03/04/05 SKIP until 1.6–1.8 | | |
| 1.6 | DSK-03: unplug the microphone mid-recording | `node scripts/loom-e2e-desktop.mjs --only DSK-03 --interactive` (unplug the USB/headset mic when asked) | PASS: the recording stops normally, a mic warning is logged, the file is usable | | |
| 1.7 | DSK-04: one-hour real recording and export | `node scripts/loom-e2e-desktop.mjs --only DSK-04 --long` (about 70 min; keep the Mac awake) | PASS with `recorded project, duration ~3600` (without the permission it says `synthetic project`) | | |
| 1.8 | DSK-05: disk fills during export of a real recording | `node scripts/loom-e2e-desktop.mjs --only DSK-05 --disk` | PASS: `Error` event with `code: "disk_space"`, no output file left; detail says `recorded project` | | |
| 1.9 | Real keychain round trip (GAPS G12) | `cargo test --locked -p loom-core os_keychain_round_trip -- --ignored` | `1 passed`. If macOS asks "cap … wants to use your keychain", choose Always Allow and note it | | |
| 1.10 | Full local CI with Docker Mongo, strict | `scripts/loom-ci-local.sh --strict --mongo docker` | `PASS 15, FAIL 0, SKIP 0`, exit 0 | | |
| 1.11 | Real-server E2E (RS-01..04) | `scripts/loom-ci-local.sh --only real-server --mongo docker` | `real-server PASS` | | |

---

## Phase 2 — Owner decisions (any time before the release)

Defaults are in use until the owner answers. Write the answer in Note and, if it changes anything, add a line
to `docs/loom/DECISIONS.md`.

| # | Question | Current default | Answer | Note |
|---|---|---|---|---|
| 2.1 | **Sign-out with an empty JSON body.** Should `POST /api/auth/signout` accept `Content-Type: application/json` with an empty body? The W17 test pass found it returned 400 and the key stayed live (the desktop was not affected) | **Done in W17** (`b045379fa8`): the route accepts an empty or missing JSON body and revokes the key; malformed JSON is still 400 (`loom-server/test/auth.test.ts`). Confirm or ask to revert | | |
| 2.2 | **CLI key check before YouTube.** Should `cap upload` call `GET /api/me` before uploading to YouTube, so a stale `LOOM_API_KEY` does not spend YouTube quota? | **Done in W17** (D130, `c10ff4d01a`): a new upload checks the key first; only a 401 stops it. Confirm | | |
| 2.3 | G28: releases without GitHub Actions (build values in `.env.loom`; `scripts/loom-release-local.sh` + `scripts/loom-build-windows.ps1`); SEC-08 restated (Phase 7) | As described | | |
| 2.4 | G31: commit trailers (AGENTS.md says none; the harness adds `Co-Authored-By`) | `<task ID>: <summary>` | | |
| 2.5 | G27: repo owner/name `priya-p-tech/cosmoxyn-loom` | As is; otherwise set `LOOM_REPO_URL`, `LOOM_RELEASES_URL`, `LOOM_REPO` | | |
| 2.6 | G09: time format `h:mm:ss` only for videos over an hour | As the scope reads | | |
| 2.7 | D131: login-CSRF hardening of desktop sign-in (`state` echo) | **Done in W17** (D141): the app sends a per-attempt `state`, the server echoes it and the app refuses callbacks without it. Deploy the server before shipping an app build with this change. Confirm | | |
| 2.8 | Transcription models download from `github.com/CapSoftware/transcription-models` (Cap's org), allowed by SEC-01 | Kept | | |
| 2.9 | Personal vs shared (brand) YouTube channel per teammate (answered by spike S3, Phase 4) | Personal channels | | |

---

## Phase 3 — Google Cloud, Atlas and Render deploy

Follow `loom-server/README.md` → "Deploy". Never paste secrets into tickets, chat or commits.

| # | Step | Command / where | Expected | Pass/Fail | Note |
|---|---|---|---|---|---|
| 3.1 | Workspace admin: YouTube on for the team | admin.google.com → Apps → YouTube | On for the org unit | | |
| 3.2 | Google Cloud project: YouTube Data API v3 enabled; consent screen **Internal**; Web client "Cosmoxyn Loom server" (redirect `http://localhost:8080/auth/google/callback`) and Desktop client | console.cloud.google.com | Both clients exist; values in the password manager | | |
| 3.3 | Atlas free cluster, `loom` DB user, Network Access `0.0.0.0/0` | cloud.mongodb.com | `mongodb+srv://` string in the password manager | | |
| 3.4 | SEC-07: Atlas user role | Atlas → Database Access | The `loom` user has `readWrite` on the `loom` database only (not Atlas admin) | | |
| 3.5 | Render Blueprint from branch `loom` | Render → New → Blueprint; fill `MONGODB_URI`, `GOOGLE_WEB_CLIENT_ID`, `GOOGLE_WEB_CLIENT_SECRET`; leave `PUBLIC_BASE_URL` empty | `cosmoxyn-loom-api` deploys; Render's blueprint validator accepts `render.yaml` (server.md: the agent could not check this) | | |
| 3.6 | Add the Render callback to the Web client | `https://<name>.onrender.com/auth/google/callback` | Saved | | |
| 3.7 | Health | `curl -s https://<name>.onrender.com/healthz` | `{"ok":true}` | | |
| 3.8 | First real sign-in in a browser | open `https://<name>.onrender.com/api/desktop/session/request?type=api_key&platform=web` | Company account → browser is sent to `cosmoxyn-loom://signin?...`; personal Gmail → "Use your company account" | | |
| 3.9 | Spike S5: Render wake time (after 20 idle minutes) | `scripts/loom-spike-wake.sh https://<name>.onrender.com` | Two lines `200 <seconds>`; first under 90 s. If over 90 s the owner decides: raise the 90 s budgets or a paid instance. Tick S5 in PROGRESS.md | | |

---

## Phase 4 — Real Google sign-in and a YouTube channel

| # | Step | Command | Expected | Pass/Fail | Note |
|---|---|---|---|---|---|
| 4.1 | Each teammate: open youtube.com with the company account, create a channel, verify it by phone | youtube.com | Channel exists; "Longer videos" enabled | | |
| 4.2 | Create `.env.loom` on the build Mac (not committed; `secret-scan` fails if it is tracked) with `LOOM_SERVER_URL`, `LOOM_GOOGLE_DESKTOP_CLIENT_ID`, `LOOM_GOOGLE_DESKTOP_CLIENT_SECRET`, `MACOS_SIGNING_IDENTITY` | `node scripts/loom-release-env.mjs lint .env.loom` | `4 settings: …` (names only, no values) | | |
| 4.3 | Spike S3: real sign-in + Unlisted upload of a 10 s MP4 | `set -a; . ./.env.loom; set +a; node scripts/loom-spike-youtube-upload.mjs --file <10s.mp4> --title "Loom spike S3"` | Browser sign-in; one JSON line with `videoId`, `channelTitle`, `"privacyStatus":"unlisted"`; YouTube Studio shows it Unlisted. Tick S3 | | |
| 4.4 | Spike S4: a file exported by `cap-cli export` plays on YouTube | Repeat 4.3 with the MP4 from Phase 1.4 | Plays in full on YouTube, no re-encode errors. Tick S4 | | |
| 4.5 | Shared channel question | Repeat 4.3 while signed in as a **Manager** of a brand channel | Note whether the channel lookup/upload works without Owner (answers 2.9) | | |
| 4.6 | LNK suite against a real video | add `LOOM_TEST_VIDEO_ID=<videoId from 4.3>` to `.env.loom`, then `set -a; . ./.env.loom; set +a; scripts/loom-ci-local.sh --only links` | `links PASS` (it SKIPs without `LOOM_TEST_VIDEO_ID`) | | |
| 4.7 | MAN-06: real Google sign-in with 2-step verification from the desktop app | Run the app built against Render (Phase 5), Settings → Sign in | Works; the app waits up to 15 minutes for the browser | | |

---

## Phase 5 — Signing certificate and release builds

| # | Step | Command | Expected | Pass/Fail | Note |
|---|---|---|---|---|---|
| 5.1 | Create the self-signed code-signing certificate "Cosmoxyn Loom Self-Signed" (Keychain Access → Certificate Assistant → Create a Certificate → type Code Signing) and export a `.p12` backup | `security find-identity -v -p codesigning` | Lists `"Cosmoxyn Loom Self-Signed"` | | |
| 5.2 | Signed local bundle | `LOOM_SIGNING_IDENTITY="Cosmoxyn Loom Self-Signed" scripts/loom-ci-local.sh --only bundle` | `bundle PASS` (codesign check + `loom-smoke-cli.mjs`) | | |
| 5.3 | Tag the release commit (human only; agents never push tags) | `git tag loom-v0.1.0 <commit> && git push origin loom-v0.1.0 && git switch --detach loom-v0.1.0` | Tag on `origin` | | |
| 5.4 | Mac builds (both architectures) | `scripts/loom-release-local.sh 0.1.0 --no-publish` | Runs `--strict` CI, builds and verifies Apple Silicon and Intel; prints "Mac files are in dist/loom-0.1.0" | | |
| 5.5 | Windows build on GitHub Actions (D145): turn Actions on, set `vars.LOOM_SERVER_URL`, `vars.LOOM_GOOGLE_DESKTOP_CLIENT_ID` and `secrets.LOOM_GOOGLE_DESKTOP_CLIENT_SECRET`, then run loom-release with `tag` = `loom-v0.1.0`, `platforms` = `windows`. (Alternative without Actions: `pwsh -File scripts/loom-build-windows.ps1 -Version 0.1.0` on a Windows PC.) | `gh workflow run loom-release.yml -f tag=loom-v0.1.0 -f platforms=windows`, then `gh run download <run id> -n loom-0.1.0-windows -D dist/loom-0.1.0-windows` | Run is green; `Cosmoxyn-Loom-0.1.0-windows-x64-setup.exe` and `…-windows-x64.zip` in `dist/loom-0.1.0-windows` | | |
| 5.6 | Real keychain round trip on Windows (G12) | `cargo test --locked -p loom-core os_keychain_round_trip -- --ignored` | `1 passed` | | |
| 5.7 | DSK-18 on Windows: a project in a folder with a non-ASCII name | `cargo build --locked -p cap --features loom-test-endpoints` then `node scripts/loom-e2e-desktop.mjs --only DSK-18` | `DSK-18 PASS` (upload from `%TEMP%\Réka\…`). Then by hand: record in the app with the recordings folder under a non-ASCII path and export | | |
| 5.8 | Assemble and publish the draft | copy the two Windows files to the Mac, then `scripts/loom-release-local.sh 0.1.0 --windows-dir <folder>` (needs `gh auth login` as the owner) | Draft release with all eight files, `SHA256SUMS.txt` and notes | | |
| 5.9 | Spike S2: Screen Recording permission survives a second signed build | Install the 5.4 build, grant permission, record; build again (5.4 with a new patch version or rebuild), install over it, record | Note whether macOS asks again; record in E2E-18's note. Tick S2 | | |

---

## Phase 6 — Desktop end-to-end on Mac A, Mac B and Windows

Use the Phase 5 builds against the Render server. Two company accounts (A and B) and a personal Gmail.

### 6.1 End-to-end (04 E2E; ✎ rewritten, ✚ new)

| ID | Steps | Expected | Auto | Mac A | Mac B | Windows | Note |
|---|---|---|---|---|---|---|---|
| E2E-01 | Download `.dmg` on clean Mac B; install; open | Blocked once; opens after Open Anyway; named Cosmoxyn Loom | — |  |  |  |  |
| E2E-02 | `-setup.exe` on clean Windows PC | SmartScreen → More info → Run anyway; opens | — |  |  |  |  |
| E2E-03 | First recording on macOS | Prompts name Cosmoxyn Loom; recording works | DT-01 (plist strings) |  |  |  |  |
| E2E-04 | Sign in, company account A | Browser → Google → "You're signed in" → app shows A | DT-05, SI-01, RS-01 |  |  |  |  |
| E2E-05 | Sign in with personal Gmail | Browser shows "Use your company account"; app stays signed out (Cancel or 15-min timeout) | SV-06, SI-04 |  |  |  |  |
| E2E-06 | Settings → YouTube → Connect, channel A | Channel name, picture and Google account shown | DT-07 |  |  |  |  |
| E2E-07 ✎ | Record 10 s with speech; Share | Editor shows progress, then a watch link `https://<server>/v/<16 chars>` with Copy; the clipboard and `recording-meta.json` never contain `youtu.be` | DT-16 |  |  |  |  |
| E2E-08 ✎ | Open that watch link in a private window, signed out | Sign-in page only (no title, no player). Sign in as a company account → the video plays. YouTube Studio shows it Unlisted | WP-01, WP-20, LNK-08 |  |  |  |  |
| E2E-09 | On B's machine, Team videos | E2E-07's video with owner A, title, date, transcript | DT-19, RS-04 |  |  |  |  |
| E2E-10 | Search Team videos for a spoken word | Found | SV-16 |  |  |  |  |
| E2E-11 ✎ | B opens the watch link, pauses at 1:30, comments; A opens the same link | A sees the comment at 1:30 and a marker; clicking either jumps to 1:30; the comment also shows in A's Team videos with `1:30` | WP-24, WP-25, WP-27 |  |  |  |  |
| E2E-12 | Record 5 min; Share | Watch link in under 10 min on office Wi-Fi | — |  |  |  |  |
| E2E-13 | 20 min on a phone-verified channel | Upload succeeds; full length plays on the watch page | — |  |  |  |  |
| E2E-14 | Switch channel; Share | New video lands on the new channel | — |  |  |  |  |
| E2E-15 | Disconnect YouTube; Share | App opens Settings → YouTube; nothing uploads | DT (D5 gate) |  |  |  |  |
| E2E-16 ✎ | Copy link; paste in Slack | Unfurl reads "Cosmoxyn Loom: sign in to watch" (no title, no thumbnail); teammates click through, sign in once, play | WP-01, WP-M3 |  |  |  |  |
| E2E-17 | Owner deletes a record in Team videos | Gone on both machines; the watch link shows "doesn't exist or was deleted"; YouTube video still exists | SV-19, WP-06, RS-04 |  |  |  |  |
| E2E-18 | Install newer build over the old one | Settings, sign-in, YouTube connection and recordings kept; note whether Screen Recording is asked again (S2) | — |  |  |  |  |
| E2E-19 | Real Cap on the same machine | Both run; neither sees the other's settings, recordings or keychain item | DT-01 |  |  |  |  |
| E2E-20 | Sign out | App signed out; old API key rejected (401) | SV-11, DT (revoke) |  |  |  |  |
| E2E-21 ✚ | During E2E-12, open Settings → Recordings | Row shows Uploading with a rising %, then Saving link, then Shared with Copy link and Open (scope DoD) | DT-13/16 |  |  |  |  |
| E2E-22 ✚ | A teammate who never connected YouTube (and has no channel) opens a watch link | Watches and comments | WP-20 |  |  |  |  |
| E2E-23 ✚ | On the watch page: reply to a comment, edit and delete your own, look at someone else's | Reply nested; "(edited)" shown; delete needs confirm; no Edit/Delete on others' | WP-26 |  |  |  |  |
| E2E-24 ✚ | Click a transcript line; in Team videos click a comment | Player seeks to the line; the browser opens the watch page at that moment (`?t=`) | WP-25, DT-19c |  |  |  |  |
| E2E-25 ✚ | Close the browser; reopen the watch link the next day; then Sign out on the page | Still signed in; after Sign out the link shows the sign-in page | WP-15, WP-22 |  |  |  |  |
| E2E-26 ✚ | Delete the YouTube video in Studio, then open its watch link | Page says "This video was removed from YouTube or is private." | WP-28 |  |  |  |  |
| E2E-27 ✚ | Start a 5-min Share, close the editor, record and edit another video | Upload keeps going (Recordings %) and ends Shared | DSK-16, FE-10 |  |  |  |  |
| E2E-28 ✚ | With a model installed, Share an unshared recording from Settings → Recordings | Editor opens, transcribes, uploads; the record has a transcript (G25, W13) | `library_share_with_model…` |  |  |  |  |

### 6.2 Failure and edge cases (04 FE; ✎ rewritten)

| ID | Situation | Expected | Auto | Mac A | Mac B | Windows | Note |
|---|---|---|---|---|---|---|---|
| FE-01 | Wi-Fi off at 40%, 1 min, on | Waiting for network, then resumes from ~40% | DT-12, DSK-07 |  |  |  |  |
| FE-02 | Quit mid-upload, reopen | Resumes by itself from the saved point (Retry not needed) | DT-13 |  |  |  |  |
| FE-03 | Render asleep, sign in | "Waking the server…", then signed in | DT-05, SI-15 |  |  |  |  |
| FE-04 ✎ | Render stopped after YouTube finishes | Status "Saving link"; no link yet; after the server is back (same session or next launch) the link appears; no second YouTube upload | DT-17, DSK-15 |  |  |  |  |
| FE-05 | Revoke app access at myaccount.google.com, Share | "Reconnect YouTube"; no crash | DT-08 |  |  |  |  |
| FE-06 | YouTube off for the account | "YouTube is turned off for this account" | best effort |  |  |  |  |
| FE-07 | No channel | Message + Create a channel link | `NoChannel` |  |  |  |  |
| FE-08 | > 15 min on unverified channel | Plain message with the verify link | `VideoTooLong` |  |  |  |  |
| FE-09 | Disk nearly full during render | Clear message; nothing uploads | DSK-05, `disk_space` |  |  |  |  |
| FE-10 | Two shares at once | Second waits ("Waiting to upload"); no mixed links | `second_share_waits_in_queue` |  |  |  |  |
| FE-11 | Emoji / non-English title | Server and watch page keep it exactly (≤ 200 chars) | DSK-14, API-04 |  |  |  |  |
| FE-12 | No audio | Upload works; no transcript | DSK-06 |  |  |  |  |
| FE-13 | API key revoked while open | "Signed out. Sign in again." | DT-19 |  |  |  |  |
| FE-14 | Clock off by 1 h | Sign-in and uploads work | monotonic token expiry |  |  |  |  |

### 6.3 Desktop cases that stay manual (06)

| ID | Situation | Expected | Mac A | Mac B | Windows | Note |
|---|---|---|---|---|---|---|
| DSK-17 | macOS keychain access denied | Message "Allow Cosmoxyn Loom to use the keychain"; no crash | | | — | |
| DSK-19 | Laptop sleeps mid-upload, wakes 10 minutes later | Upload resumes by itself or on Retry | | | | |
| DSK-20 | Wi-Fi switches to a phone hotspot mid-upload | Upload continues or resumes | | | | |
| MAN-01 | Two displays; record the second one; unplug it mid-recording | Recording stops cleanly or continues on the main display; the file is usable | | | | |
| MAN-02 | Retina display plus a 1080p external display | The exported video is sharp and the right size | | | | |
| MAN-03 | macOS Screen Recording permission turned off in System Settings while the app is open | App shows how to turn it back on | | | — | |
| MAN-04 | macOS Do Not Disturb or Focus on | Recording and upload still work; no stuck notification | | | — | |
| MAN-05 | Windows display scaling at 150% | Picker and recorded area line up | — | — | | |
| MAN-07 | Real YouTube channel switch to a brand channel | Next upload lands on the brand channel | | | | |
| MAN-08 | Real Cap installed next to Cosmoxyn Loom | Separate windows, settings and recordings | | | | |
| MAN-09 | Caption model mirror (D142). (1) On huggingface.co, signed in to the Cosmoxyn account, create the public model repo `cosmoxyn/loom-models`. (2) Create a write token and run `HF_TOKEN=<token> node scripts/loom-mirror-models.mjs --dry-run`, then run it again without `--dry-run`; it needs about 6 GB of free space in the temp folder. (3) In the app, delete the Recommended model and download it again on a slow network (for example, macOS Network Link Conditioner set to 3G, or a phone hotspot) | Step 2 ends with "Done: 11 uploaded" and the repo shows 11 model files plus README.md. Step 3: the tab shows "Downloading encoder-model.onnx: NN%", and the app log has "downloaded ... from https://huggingface.co/cosmoxyn/loom-models/..." for each file, not github.com. Turning Wi-Fi off for 30 s mid-download and back on lets the download continue from the same percent. The model works for captions | | | | Run step 2 once, on any machine |

(DSK-03 is Phase 1.6; MAN-06 is Phase 4.7; DSK-18 is Phase 5.7.)

---

## Phase 7 — Watch page on the deployed server (server.md WP-M)

| ID | Check | Expected | Chrome | Safari | Note |
|---|---|---|---|---|---|
| WP-M1 | Real watch link on Render, real Unlisted video | The player loads and plays (no error 153, no CSP errors in the console); markers and seek work | | | |
| WP-M2 | Personal Gmail in a private window opens the watch link | Sign-in page only, then "Use your company account" | | | |
| WP-M3 | Slack unfurl of a watch link | Shows "Cosmoxyn Loom: sign in to watch"; no title, no thumbnail | | | |
| WP-M4 | Leave the page open more than 20 min (Render asleep), then post a comment | "Waking the server…", then posted | | | |
| HP-M1 | Open `https://cosmoxyn-loom-api.onrender.com/` signed out, sign in with a company account, then use the home page (D144) | Lands back on `/`; header shows the logo, your Google picture (initials if you have not signed in since W23, or if the picture host is not `lh3`), name, email and Sign Out; My videos lists only your videos with real YouTube thumbnails, durations, dates (hover shows the full date) and comment counts; Team videos lists everyone's with owner names; a search finds a word that is only in a transcript and keeps `?tab=team&q=` in the URL; Load More appears with more than 24 videos; a card opens the watch page; Tab and the arrow keys move through the tabs with a visible focus ring; light and dark mode both readable; no CSP errors in the console | | | |

---

## Phase 8 — Network monitor check (SEC-01, Mac A)

| # | Step | Expected | Pass/Fail | Note |
|---|---|---|---|---|
| 8.1 | Install Little Snitch or LuLu; set it to ask for every new connection of Cosmoxyn Loom and `cap-cli` | Monitor active | | |
| 8.2 | With the release build: launch, sign in, connect YouTube, record, Share, open Team videos, comment from the watch page, download a transcription model, Help → Check for updates, sign out | The app contacts only: the Render server, `accounts.google.com` / `oauth2.googleapis.com` / `www.googleapis.com` (+ the YouTube upload host), `github.com` (Releases page, transcription models from `CapSoftware/transcription-models`) and `huggingface.co` (aligner). No `cap.so`, `cap.link`, `openstatus`, `crabnebula` or other host | | |
| 8.3 | Help → Check for updates (DT-04 manual part) | Only github.com is contacted; no update metadata request | | |

---

## Phase 9 — Translation review by native speakers (DT-20)

The 98 `loom.*` strings were translated by the agent. Each reviewer reads their file, fixes wording in place and
keeps the keys and `{placeholders}` unchanged. After edits run
`cargo +1.95.0 test --locked --bin cap-gpui loom_surface` from `apps/desktop-gpui` (and `CAP_I18N_STRICT=1`
build in `gpui-check`); both must stay green.

| Language | File (`apps/desktop-gpui/locales/`, sections `[loom.*]`) | macOS strings (`apps/desktop-gpui/macos/<lang>.lproj`) | Reviewer | Pass/Fail | Note |
|---|---|---|---|---|---|
| German | `de.toml` | `de.lproj` | | | |
| Spanish | `es.toml` | `es.lproj` | | | |
| French | `fr.toml` | `fr.lproj` | | | |
| Hindi | `hi.toml` | `hi.lproj` | | | |
| Japanese | `ja.toml` | `ja.lproj` | | | |
| Chinese (Simplified) | `zh-CN.toml` | `zh-Hans.lproj` | | | |

Also check the app in each language (Settings → General → App language): YouTube page, Share errors, Recordings
statuses, Team videos, the sign-in/loopback pages. Glossary: `apps/desktop-gpui/locales/GLOSSARY.md`.

---

## Phase 10 — Security checks and release acceptance

| ID | How | Status | Pass/Fail | Note |
|---|---|---|---|---|
| SEC-01 | Phase 8 (network monitor) + DT-04 and the B3 grep | manual + auto |  |  |
| SEC-02 | `secret-scan` step (repo); `loom-smoke-cli.mjs` scans shipped binaries for test hooks, CrabNebula, Mongo URIs with credentials, PEM private keys and the exact `GOOGLE_WEB_CLIENT_SECRET` (D137) | auto |  |  |
| SEC-03 | Inspect the store file and logs after Phase 6 (no tokens, keys, transcripts); DT-09; log-capture tests (D138) | manual + auto |  |  |
| SEC-04 | SV-08 | auto |  |  |
| SEC-05 | SV-18 | auto |  |  |
| SEC-06 | SV-09, API-01 | auto |  |  |
| SEC-07 | Phase 3.4 (Atlas user role) | manual |  |  |
| SEC-08 | **Restated (G28, owner to confirm):** "The draft release was created by `scripts/loom-publish-draft.mjs` from the tagged commit on our fork; `SHA256SUMS.txt` matches (LNK-04)." Check with `shasum -a 256 -c SHA256SUMS.txt` in the downloaded folder | manual |  |  |
| SEC-09 | LICENSE kept; release notes link the source (cli-ci 4.5): `node scripts/loom-release-notes.mjs --version 0.1.0 --check` + read the draft | auto + manual |  |  |
| SEC-10 ✚ | Watch page: XSS, CSRF, cookie flags | WP-09, WP-22, WP-29 |  |  |

Release acceptance (04, adjusted by GAPS): local CI green (`scripts/loom-ci-local.sh --strict`: SV, CT, SI, API,
WP, DT, DSK-07..16, Cap regression); E2E-01..28 on all three machines; FE-01..05 pass; SEC-01..10 pass;
`INSTALL.md` followed without help by someone who did not build the app; the previous release stays on GitHub
for rollback.

- [ ] INSTALL.md walkthrough by a non-builder on Mac B and on Windows (Pass/Fail, note where they got stuck)
- [ ] Release published from draft by the owner on GitHub

---

## Appendix — W17 automated status (what is already covered)

Agent runs on the build Mac, without full Xcode, Screen Recording, real Google/YouTube or Windows:

- `scripts/loom-ci-local.sh --strict --mongo docker` on `b8bd612633`: PASS 15, FAIL 0, SKIP 0 (see
  `docs/loom/ci-baseline.md`).
- W17 final pass on `6973e2850d`: `scripts/loom-ci-local.sh --full` PASS 16, FAIL 0, SKIP 0 (default steps +
  clippy; run `target/loom-ci/20261210T031339Z/`), and `npm run test:e2e` in `loom-server/` 57 passed, run alone
  (see Phase 0).
- `scripts/loom-ci-local.sh --only real-server`: RS-01..04 PASS (fake Google, mock YouTube).
- `scripts/loom-ci-local.sh --only links`: SKIP (no `LOOM_TEST_VIDEO_ID`; Phase 4.6).
- Open manual cases from the test pass: DSK-01/03/04/05 with real capture need Screen Recording on the build Mac
  (Phase 1; DSK-04/05 already pass on a synthetic project, D139); DSK-18 needs the Windows PC (Phase 5.7); real
  Google/YouTube sign-in was not exercised, only fake Google and mock YouTube (Phases 3–4).
- Human-only test IDs added by the completeness critic in this pass: none.
