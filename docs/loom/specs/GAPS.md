# Cosmoxyn Loom — completeness check of the specs (GAPS)

Critic pass, 10 Dec 2026. Inputs read in full: `docs/loom/00-README.txt`, `01-scope.txt` (29 Nov, wins), `02`–`07` (21 Nov), `PROGRESS.md`, and `docs/loom/specs/{server,desktop-a,desktop-b,cli-ci}.md`.
Rule used everywhere: the 29 Nov scope wins over 02–07; where two specs disagree, the decision below is final and the losing spec has been edited in place (each spec ends with an "Edits by the completeness critic" log).

**Result: 33 gaps or conflicts found (G01–G33), and each one has a decision below.**
- 30 are settled by editing the specs in place.
- G29 needs the orchestrator to edit `PROGRESS.md`, which this pass is not allowed to touch.
- G28 and G31 need an owner decision. A default is stated for each.
- G09, G12, G24 and G27 are already applied, but the owner still has to confirm them or take an action (section D).

---

## A. Coverage matrix

### A.1 01-scope functional requirements (29 Nov)

| # | Requirement | Implemented in (spec § → files) | Status |
|---|---|---|---|
| 1 | Sign-in, cosmoxyn.com only, clear refusal | server.md 6.3 sign-in (`src/routes/signin.ts`, `notCompanyPage`), desktop-a §6–7 (`auth.rs`, `sign_in.rs`) | covered (SV-03..07, SI-01..15, DT-05, E2E-04/05) |
| 2 | YouTube connect/switch/disconnect, channel name + Google account, no API key field | desktop-b §5 (`youtube/{oauth,keychain,api,mod}.rs`), §10.1 (`youtube/settings_page.rs`) | covered (DT-06..09, E2E-06/14/15) |
| 3 | Share renders, uploads Unlisted + embeddable, progress, retry resumes | desktop-b §5.4, §6.2–6.4 (`youtube/upload.rs` → `youtube/job.rs`, `editor_export.rs`) | covered (DT-10..15, DSK-07..13) |
| 4 | Recordings page with all 7 statuses, Copy link/Open, open in editor/share, background uploads, resume after reopen | desktop-b §6.1 `ShareStatus`, §6.3 manager, §10.2 (`settings_window.rs` Recordings page) | covered; **G25** adds the transcript hand-off for library Share |
| 5 | Watch link `https://<server>/v/<id>`, Copy button, stored on recording, own random ID | server.md D3 (16-char base64url `watchId`), desktop-b §6.2 step 4.4 (`RecordingMeta.sharing`), cli-ci D6 | covered; **G33** fixes which URL the app trusts |
| 6 | Server record: owner, title, YouTube ID, watch ID, duration, created, transcript | server.md §5 `VideoDoc`, 6.3 `POST /api/videos`; desktop-b §7.1 `NewVideo` | covered after **G01–G04** |
| 7 | Watch page: company sign-in, title/owner/date/player/transcript, outsiders see sign-in only, plain message when YouTube won't play | server.md §6.3 watch table, §7 (`views/watch-page.ts`, `web/*.ts`) | covered (WP-01..08, WP-20..23, WP-28) |
| 8 | Timestamp comments: pause while typing, markers, ordered list, click comment/marker/transcript line seeks, replies, edit/delete own, stored in MongoDB | server.md D4/D5, 6.3 comments, §7.2 | covered (WP-11..13, WP-24..27, SV-20) |
| 9 | Team videos: list newest first, search title+transcript, open, copy, comments with timestamps, click → watch page at moment, delete own | desktop-b §7.2–7.3 (`team_api.rs`, `team_videos.rs`) | covered after **G05–G07, G09** |
| 10 | On-device transcript sent with record when a model is installed | desktop-b §8 (`transcription/share_text.rs`), §6.4 step 3 | editor path covered; library path was missing → **G25** |
| 11 | Branding: name, `com.cosmoxyn.loom`, `cosmoxyn-loom://` | desktop-a §2–4 (`app_identity.rs`, `tauri.conf.json`, Info.plist, lproj, build.rs) | covered (DT-01, DT-02) |

### A.2 01-scope non-functional requirements

| NFR | Where | Status |
|---|---|---|
| No video/audio to our server | desktop-b §6 (uploads go to YouTube only); server bodyLimit 1 MiB | covered |
| YouTube token only in OS keychain | desktop-b §5.2, DT-09, SEC-03 | covered (G11/G12 align app + CLI) |
| Watch page + API cosmoxyn.com only; 30-day web sign-in | server.md D6, 6.4, WP-03/22 | covered |
| Watch link uses our ID; known gap (YouTube ID visible in page) | server.md D3, 6.3 (`link` never returned) | covered; known gap stays documented |
| 90 s waiting state while Render wakes (app + watch page) | desktop-a C1 (`wake_server`), desktop-b `WakePolicy`/`RetryPolicy.server_window`, server.md §7.2 `api.ts` | covered (DT-05, DT-19, WP-30, SI-15) |
| Comment times whole seconds, m:ss / h:mm:ss for videos over an hour | server.md `formatTime`, desktop-b `format_timestamp` | was per-value in both specs → **G09** (per video) |
| 256 GB / 15-minute verification | desktop-b `VideoTooLong` (FE-08) | covered |
| Free tiers (Render, Atlas, YouTube quota) | server.md §8 `render.yaml` (plan free), quota errors DT-15 | covered |
| New strings English | desktop-a C2, desktop-b §9 | covered |

### A.3 02 change list

| ID | Spec location | Task |
|---|---|---|
| A1 | desktop-a §4 "A1" (`tauri.conf.json` lines 3–49) | W6 |
| A2 | desktop-a §3 (`app_identity::APP_ID`, 8 path sites) | W5 |
| A3 | desktop-a §4 "A3" (`is_app_link` gates in `auth.rs`, `deeplink.rs`, `single_instance.rs`, `url_scheme.rs`) | W6 |
| A4 | desktop-a §4 "A4" (Info.plist, lproj, build.rs, bundle-gpui.mjs, binary-name sites, catalogs) | W6 |
| A5 | desktop-a §2 + §4 "A5" (`option_env!("LOOM_SERVER_URL")`, build.rs check) | W6 |
| B1 | desktop-a §5 "B1" (`AUTO_UPDATE_ENABLED`, `installer.rs` endpoint `None`) | W7 |
| B2 | desktop-a §5 "B2" (`Page::VISIBLE`; **G21** adds `Cli`) | W7 |
| B3 | desktop-a §5 "B3" | W7 |
| B4 | cli-ci §1.3–2.4 (+ **G10** move to `crates/loom-core`) | W19 |
| C1 | desktop-a §6 "C1" (`wake_with`, `wake_server`, `revoke_api_key`, 90 s client) | W8 |
| C2 | desktop-a §6 "C2" | W8 |
| D1 | desktop-b §5.3–5.4, §6.2 | W9, W11 |
| D2 | desktop-b §3 (keyring **4.1.5** per G12, getrandom, fs2) | W9.0 |
| D3 | desktop-b §5.1 `Connection` (store section `youtube`) | W9 |
| D4 | desktop-b §10.1 | W10 |
| D5 | desktop-b §6.4 (`editor_export.rs::start_link_export`; 02's `recordings_overlay.rs`/`automation.rs` do not exist) | W11 |
| D6 | desktop-b §6.1–6.3 (`loom-upload.json`, manager) | W11 |
| D7 | desktop-b §10.3 (`INSTANT_MODE_ENABLED`; **G22** Quality section) | W12 |
| D8 | desktop-b §10.3 (`SCREENSHOT_SHARE_ENABLED`) | W12 |
| E1 | desktop-b §7.1–7.2 | W14 |
| E2 | desktop-b §7.3 | W14 |
| F1 | desktop-b §8 + §6.4 step 3 (+ **G25**) | W13 (+ W11 hook) |
| G1 | desktop-b §9; desktop-a C2 keys | W15 (+ W8) |
| H1 | cli-ci §4, Appendix A, §8 local release | W16, W20 |
| H2 | cli-ci §3 | W16 |
| T1 | desktop-a §8, desktop-b §11, cli-ci §2.2 | W17 |

### A.4 Tasks (PROGRESS.md + specs)

W0 done. W1/S1: desktop-b §2.1 + cli-ci §5.3. S2–S5: **G24** (cli-ci Appendix D). W2–W4, W4b: server.md §15. W5–W8: desktop-a. W9.0 (new), W9–W15, W11b: desktop-b §12–13. W16, W19, W20, CI-LOCAL: cli-ci §7–8. W17: desktop-b §11 DT-21 + **G26** manual list. W18: server.md §15 (suites on the W4b harness).

### A.5 Test IDs

| Group | Spec location | Runner |
|---|---|---|
| SV-01..22 | server.md §10.1 | Vitest (`npm test`) |
| CT-01..04 | server.md §10.5 | Vitest |
| SI-01..15, SI-LOG | server.md §10.2 | Playwright `signin.spec.ts` |
| API-01..18 | server.md §10.3 | Playwright `api.spec.ts` |
| WP-01..16 / WP-20..35 / WP-M1..M4 | server.md §10.4 | Vitest / Playwright `watch.spec.ts` / manual |
| DT-01..05 | desktop-a §8 | `cargo +1.95.0 test --bin cap-gpui dt0` |
| DT-06..20, DT-19b/c/d | desktop-b §11 | `cargo +1.95.0 test --bin cap-gpui youtube:: team_api:: …` (→ `-p loom-core` after W19) |
| DT-21 | desktop-a §8, desktop-b §11 | full `--bin cap-gpui` |
| DSK-01..06, DSK-18 | cli-ci §2.4 | `node scripts/loom-e2e-desktop.mjs` |
| DSK-07..16 | desktop-b §11 | Rust mocks (→ `loom-core` after W19) |
| DSK-17, 19, 20 | manual (section C) | human |
| LNK-01..08 | cli-ci §2.6 (**G23**) | `LOOM_LINKS=1 npx playwright test links` |
| E2E-01..28, FE-01..14 | section C below (**G26**) | human, plus the automated proxies listed there |
| SEC-01..09 | section C.3 | mixed |
| MAN-01..08 | 06 table, unchanged, copied into MANUAL-TESTS.md | human |

---

## B. Gaps and conflicts, with the decision taken

Format: **ID — problem → decision (where it was applied).**

### Contract between desktop and server

- **G01 — `POST /api/videos` `link`.** server.md requires `link` (SV-14, API-05); desktop-b's body omitted it → the desktop sends `link = "https://youtu.be/<youtubeVideoId>"`; it is stored server-side only and never returned, copied or shown (scope req. 5 still holds). *desktop-b §7.1.*
- **G02 — `durationSec` required.** Server requires a number; desktop had `Option<f64>` → always send an integer: probed file duration, else timeline length, else 0, clamped 0–43200. *desktop-b §7.1.*
- **G03 — Title length.** Server caps titles at 200 code points; desktop-b promised "the full title" → send `chars().take(200)`; blank → "Untitled recording". YouTube still gets the ≤100-char `youtube_title()`. *desktop-b §7.1.*
- **G04 — Transcript field.** Server accepts `transcript` XOR `transcriptSegments` with per-item limits; desktop allowed both → desktop sends only `transcriptSegments` (2-decimal times, clamped, text ≤ 2,000 chars, ≤ 20,000 items, joined ≤ 200,000), or neither. *desktop-b §7.1; cli-ci DSK-06 (G32).*
- **G05 — Error body.** desktop-b assumed `{"error": "<message>"}`; server sends `{"error": "<code>", "message"?, "field"?}` → desktop maps by status and shows `message` or `field`. *desktop-b §7.1.*
- **G06 — Comment list shape.** desktop-b expected server ordering by `timeSec` and non-null `timeSec`/`author`; server returns a flat `createdAt`-ascending list with nullable `timeSec`, nullable `author`, `deleted`, `isAuthor` → the desktop groups and sorts on the client, renders deleted parents as placeholders and opens `watchUrl` without `?t=` for null times. *desktop-b §7.1, DT-19c.*
- **G07 — Contract fixtures unused by desktop.** server.md CT tests produce `loom-server/contract/fixtures/*.json`, but desktop-b never loaded them → DT-19c deserializes them via `include_str!("../../../loom-server/contract/fixtures/…")`. *desktop-b §7.1, §11.*
- **G08 — `/dashboard`.** desktop-a 7.7: the account card opens `{server}/dashboard`; server had no route → `GET /dashboard` → `302 /`. *server.md §6.3.*
- **G33 — Which watch URL the app trusts.** desktop-b rebuilt `{server}/v/{id}` when `watchUrl`'s origin differed from the app's server URL, which would hide a custom `PUBLIC_BASE_URL` → use the server's `watchUrl` verbatim when it is a valid `http(s)` URL with path `/v/<id>`; fall back to building it only when it is missing or malformed. *desktop-b §7.1.*

### Scope wording

- **G09 — Time format.** Scope NFR: "m:ss (h:mm:ss for videos over an hour)". server.md decided per value; desktop-b per value → per **video**: `h:mm:ss` when `max(sec, durationSec) >= 3600`. `formatTime(sec, durationSec)` / `format_timestamp(secs, duration_secs)`; WP-14 and DT-19b share one table. *server.md §7.2, §10.4; desktop-b §7.3, §11.*
- **G25 — Transcript on library Share (req. 10).** desktop-b's Recordings-page Share rendered in the background and never generated a transcript → if the project has no transcript and a model is installed, the row's Share opens the project in the editor and triggers the editor's Share (which generates the transcript); otherwise it renders in the background. *desktop-b §6.5.*

### Shared YouTube code (app ↔ CLI)

- **G10 — Where the YouTube core lives.** cli-ci required `crates/loom-core` from W9 ("else B4 blocked"); desktop-b built it inside the app and suggested moving it later → the core is built in the app in W9–W14 under strict "core file" rules (no gpui/store/auth/`tr::`/ffmpeg, compiles on Rust 1.88, desktop-only parts injected via `JobDeps`), and W19's first commit moves it verbatim into `crates/loom-core` (allowed dependency: `cap-project`). *desktop-b §14.6; cli-ci §0, edit log.*
- **G11 — Keychain item name.** desktop-b: service `com.cosmoxyn.loom.youtube`, account `refresh_token`; cli-ci: service `com.cosmoxyn.loom`, account `youtube-refresh-token`. The CLI must read the app's item → use desktop-b's names. *cli-ci §1.4.*
- **G12 — keyring version.** desktop-b pinned 3.6 ("4.x unverified"); `apps/cli` already uses 4.1.5 with `keyring::Entry::new` (`apps/cli/src/credentials.rs:209-213`) → 4.1.5 everywhere, with one `#[ignore]` real-keychain test the human runs. *desktop-b §3.*
- **G13 — Mock switch.** desktop-b: `LOOM_ALLOW_YOUTUBE_MOCK` (compile) + `LOOM_YOUTUBE_MOCK_BASE`; cli-ci: Cargo feature + `LOOM_TEST_YOUTUBE_API_BASE`, `LOOM_TEST_GOOGLE_TOKEN_URL` → use the Cargo feature `loom-test-endpoints` and the `LOOM_TEST_*` names (the release smoke test already looks for those bytes). *desktop-b §5.1; cli-ci edit log.*
- **G14 — App and CLI uploading the same project.** cli-ci wanted an exclusive lock; desktop-b had only an in-process mutex → `<project>/.loom-upload.lock` via `fs2::try_lock_exclusive` in `state::try_lock`, taken first by `run_job`; `Origin::Cli` added. *desktop-b §6.1.*
- **G15 — CLI mock server response.** `scripts/loom-mock-youtube.mjs` returned `{"watchId"}` → it returns server `VideoJson` (`id`, `watchUrl`, …) and validates the body like the server. *cli-ci §2.4.*
- **G32 — DSK-06 expectation.** It expected `transcript: ""` for silence → expects no transcript field (silence/no captions) or `transcriptSegments` (English/Hindi). *cli-ci §2.4.*

### Local CI and harness

- **G16 — Test Mongo variable and image.** server.md: `MONGODB_TEST_URI`, compose `mongo:8.0` on 27018; cli-ci: `LOOM_TEST_MONGODB_URI`, `docker run mongo:7.0` on 27018 → one name, `MONGODB_TEST_URI`; one container definition, `loom-server/docker-compose.test.yml`; `--mongo auto` means "URI if set, else memory". *cli-ci §5.4, Appendix C.*
- **G17 — `e2e-web` step.** cli-ci looked for `loom-server/e2e/playwright.config.ts` (server puts it at the package root, D12), ran only `signin api` (missing `watch.spec.ts`), and set env on the wrong process → `npm run test:e2e`, SKIP only while `loom-server/playwright.config.ts` is absent. *cli-ci §5.2, Appendix C.*
- **G18 — LNK run selection.** server's Playwright config runs `links.spec.ts` only when `LOOM_LINKS=1`; cli-ci didn't set it, and global setup would start Mongo + server for nothing → `LOOM_LINKS=1 npx playwright test links`; global setup returns early in that mode. *server.md §9.2; cli-ci §2.5, §5.2.*
- **G19 — Two server workflows.** server.md `loom-server.yml` duplicated cli-ci `loom-ci.yml` job `server` → keep `loom-ci.yml` only. *server.md §11, §14, §15.*
- **G20 — Desktop toolchain.** desktop-a/b said "use rust-toolchain.toml (stable, 1.100.1 here)"; cli-ci and Cap CI pin 1.95.0 → the gate is `cargo +1.95.0 … --target aarch64-apple-darwin` in CI-LOCAL; interactive dev may use stable. *desktop-a and desktop-b edit logs.*
- **G30 — Frameworks symlink path.** It differs with and without `--target` → create both `apps/desktop-gpui/target/debug/Frameworks/…` and `apps/desktop-gpui/target/aarch64-apple-darwin/debug/Frameworks/…`. *desktop-a edit log.*

### Desktop UI ownership

- **G21 — Settings page visibility.** desktop-a introduces `Page::VISIBLE` and left hiding `Page::Cli` to the owner; cli-ci D9 hides it; desktop-b added new pages only to `ALL` → hide `Cli` (MAN-08 collision with real Cap's `cap` shim); `YouTube` and `TeamVideos` go into `ALL` (15) and `VISIBLE` (10). *desktop-a §5 B2; desktop-b §4.1.*
- **G22 — Quality page "Instant" section.** desktop-b deferred it to desktop-a, which does not mention it → W12 gates `render_instant_quality` (`settings_window.rs:3438`) behind `INSTANT_MODE_ENABLED`. *desktop-b §10.3.*

### Missing specs

- **G23 — LNK-01..07 had no test content.** → specified in cli-ci §2.6, plus new **LNK-08**: a real watch link shows only the sign-in page to a signed-out browser (29 Nov scope).
- **G24 — Spikes S2–S5 unspecified (S3 is an Agent item in 03).** → cli-ci Appendix D: `scripts/loom-spike-youtube-upload.mjs` (S3/S4 and the shared-channel role question; human signs in), `scripts/loom-spike-wake.sh` (S5), S2 manual procedure.
- **G26 — Manual test tables predate the 29 Nov scope.** E2E-07/08/11/16 and FE-04 expect YouTube links; there were no manual cases for the Recordings statuses, viewers without YouTube, replies, edits or the transcript → section C below is the revised manual list. W17 copies it to `docs/loom/MANUAL-TESTS.md` (Pass/Fail/Note columns), and the run report links it.
- **G27 — Releases URL.** desktop-a `…/releases`, cli-ci `…/releases/latest` → `https://github.com/priya-p-tech/cosmoxyn-loom/releases/latest` in both (overridable; owner confirms the repo, see D).
- **G29 — PROGRESS.md is missing tasks.** It lacks W9.0 (desktop scaffold), S2, S4, S5, and "MANUAL-TESTS.md" → the orchestrator adds under Phase 0: `- [ ] S2`, `- [ ] S4`, `- [ ] S5`; under Phase 2 before W9: `- [ ] W9.0: desktop scaffold for W9-W15 (desktop-b §4)`; under Phase 3 in W17: "MANUAL-TESTS.md from GAPS §C". (Not edited here: this pass may only write under `docs/loom/specs/`.)

### Owner decisions (defaults stated, see D)

- **G28 — GitHub Actions vs scope setup step 5 and SEC-08.** Covered in section D.
- **G31 — Commit message trailer conflict.** Covered in section D.

---

## C. Revised manual tests (W17 copies this to `docs/loom/MANUAL-TESTS.md`)

Run on Mac A (Apple Silicon), Mac B (Intel) and the Windows PC unless noted. "Auto" lists the automated test that covers the same logic.

### C.1 End-to-end (04 E2E, rewritten where marked ✎; new ones marked ✚)

| ID | Steps | Expected | Auto |
|---|---|---|---|
| E2E-01 | Download `.dmg` on clean Mac B; install; open | Blocked once; opens after Open Anyway; named Cosmoxyn Loom | — |
| E2E-02 | `-setup.exe` on clean Windows PC | SmartScreen → More info → Run anyway; opens | — |
| E2E-03 | First recording on macOS | Prompts name Cosmoxyn Loom; recording works | DT-01 (plist strings) |
| E2E-04 | Sign in, company account A | Browser → Google → "You're signed in" → app shows A | DT-05, SI-01 |
| E2E-05 | Sign in with personal Gmail | Browser shows "Use your company account"; app stays signed out (Cancel or 15-min timeout) | SV-06, SI-04 |
| E2E-06 | Settings → YouTube → Connect, channel A | Channel name, picture and Google account shown | DT-07 |
| E2E-07 ✎ | Record 10 s with speech; Share | Editor shows progress, then a watch link `https://<server>/v/<16 chars>` with Copy; the clipboard and `recording-meta.json` never contain `youtu.be` | DT-16 |
| E2E-08 ✎ | Open that watch link in a private window, signed out | Sign-in page only (no title, no player). Sign in as a company account → the video plays. YouTube Studio shows it Unlisted | WP-01, WP-20, LNK-08 |
| E2E-09 | On B's machine, Team videos | E2E-07's video with owner A, title, date, transcript | DT-19 |
| E2E-10 | Search Team videos for a spoken word | Found | SV-16 |
| E2E-11 ✎ | B opens the watch link, pauses at 1:30, comments; A opens the same link | A sees the comment at 1:30 and a marker; clicking either jumps to 1:30; the comment also shows in A's Team videos with `1:30` | WP-24, WP-25, WP-27 |
| E2E-12 | Record 5 min; Share | Watch link in under 10 min on office Wi-Fi | — |
| E2E-13 | 20 min on a phone-verified channel | Upload succeeds; full length plays on the watch page | — |
| E2E-14 | Switch channel; Share | New video lands on the new channel | — |
| E2E-15 | Disconnect YouTube; Share | App opens Settings → YouTube; nothing uploads | DT (D5 gate) |
| E2E-16 ✎ | Copy link; paste in Slack | Unfurl reads "Cosmoxyn Loom: sign in to watch" (no title, no thumbnail); teammates click through, sign in once, play | WP-01, WP-M3 |
| E2E-17 | Owner deletes a record in Team videos | Gone on both machines; the watch link shows "doesn't exist or was deleted"; YouTube video still exists | SV-19, WP-06 |
| E2E-18 | Install newer build over the old one | Settings, sign-in, YouTube connection and recordings kept; note whether Screen Recording is asked again (S2) | — |
| E2E-19 | Real Cap on the same machine | Both run; neither sees the other's settings, recordings or keychain item | DT-01 |
| E2E-20 | Sign out | App signed out; old API key rejected (401) | SV-11, DT (revoke) |
| E2E-21 ✚ | During E2E-12, open Settings → Recordings | Row shows Uploading with a rising %, then Saving link, then Shared with Copy link and Open (scope DoD) | DT-13/16 |
| E2E-22 ✚ | A teammate who never connected YouTube (and has no channel) opens a watch link | Watches and comments | WP-20 |
| E2E-23 ✚ | On the watch page: reply to a comment, edit and delete your own, look at someone else's | Reply nested; "(edited)" shown; delete needs confirm; no Edit/Delete on others' | WP-26 |
| E2E-24 ✚ | Click a transcript line; in Team videos click a comment | Player seeks to the line; the browser opens the watch page at that moment (`?t=`) | WP-25, DT-19c |
| E2E-25 ✚ | Close the browser; reopen the watch link the next day; then Sign out on the page | Still signed in; after Sign out the link shows the sign-in page | WP-15, WP-22 |
| E2E-26 ✚ | Delete the YouTube video in Studio, then open its watch link | Page says "This video was removed from YouTube or is private." | WP-28 |
| E2E-27 ✚ | Start a 5-min Share, close the editor, record and edit another video | Upload keeps going (Recordings %) and ends Shared | DSK-16, FE-10 |
| E2E-28 ✚ | With a model installed, Share an unshared recording from Settings → Recordings | Editor opens, transcribes, uploads; the record has a transcript (G25) | `library_share_with_model…` |

### C.2 Failure and edge cases (04 FE, FE-04 rewritten ✎)

| ID | Situation | Expected | Auto |
|---|---|---|---|
| FE-01 | Wi-Fi off at 40%, 1 min, on | Waiting for network, then resumes from ~40% | DT-12, DSK-07 |
| FE-02 | Quit mid-upload, reopen | Resumes by itself from the saved point (Retry not needed) | DT-13 |
| FE-03 | Render asleep, sign in | "Waking the server…", then signed in | DT-05, SI-15 |
| FE-04 ✎ | Render stopped after YouTube finishes | Status "Saving link"; no link yet; after the server is back (same session or next launch) the link appears; no second YouTube upload | DT-17, DSK-15 |
| FE-05 | Revoke app access at myaccount.google.com, Share | "Reconnect YouTube"; no crash | DT-08 |
| FE-06 | YouTube off for the account | "YouTube is turned off for this account" | best effort |
| FE-07 | No channel | Message + Create a channel link | `NoChannel` |
| FE-08 | > 15 min on unverified channel | Plain message with the verify link | `VideoTooLong` |
| FE-09 | Disk nearly full during render | Clear message; nothing uploads | DSK-05, `disk_space` |
| FE-10 | Two shares at once | Second waits ("Waiting to upload"); no mixed links | `second_share_waits_in_queue` |
| FE-11 | Emoji / non-English title | Server and watch page keep it exactly (≤ 200 chars) | DSK-14, API-04 |
| FE-12 | No audio | Upload works; no transcript | DSK-06 |
| FE-13 | API key revoked while open | "Signed out. Sign in again." | DT-19 |
| FE-14 | Clock off by 1 h | Sign-in and uploads work | monotonic token expiry |

Also run DSK-03, DSK-17, DSK-19, DSK-20, MAN-01..08 and WP-M1..M4 as written in 06 and server.md.

### C.3 Security checks (04 SEC)

| ID | How | Status |
|---|---|---|
| SEC-01 | Network monitor over a full session; DT-04 and the B3 grep | manual + auto |
| SEC-02 | `scripts/loom-ci-local.sh` step `secret-scan`; `loom-smoke-cli.mjs` byte checks | auto |
| SEC-03 | Inspect store file and logs; DT-09 | manual + auto |
| SEC-04 | SV-08 | auto |
| SEC-05 | SV-18 | auto |
| SEC-06 | SV-09, API-01 | auto |
| SEC-07 | Atlas user role check | manual |
| SEC-08 | **Restated (G28, owner to confirm):** "The draft release was created by `scripts/loom-publish-draft.mjs` from the tagged commit on our fork; `SHA256SUMS.txt` matches (LNK-04)." | manual |
| SEC-09 | LICENSE kept; release notes link the source (cli-ci 4.5) | auto (`--check`) + manual |
| SEC-10 ✚ | Watch page: XSS, CSRF, cookie flags | WP-09, WP-22, WP-29 |

Release acceptance (04, adjusted): local CI green (`scripts/loom-ci-local.sh --strict`: SV, CT, SI, API, WP, DT, DSK-07..16, Cap regression); E2E-01..28 on all three machines; FE-01..05 pass; SEC-01..10 pass.

---

## D. Needs the owner (defaults used until answered)

1. **G28 — Release without GitHub Actions.** Scope setup step 5 says "turn on Actions and add the build secrets"; the 10 Dec decision disables Actions. Default: build values live in `.env.loom` on the build Mac and Windows PC; releases come from `scripts/loom-release-local.sh` + `scripts/loom-build-windows.ps1` (cli-ci D5), and SEC-08 is restated as in C.3. 07's "built by CI only" becomes "built only by the release scripts".
2. **G31 — Commit trailers.** AGENTS.md forbids attribution trailers; the session harness asks for a `Co-Authored-By` trailer; 05 asks for `<task ID>: <summary>` messages. Default for implementer agents: `<task ID>: <summary>` with no trailer (AGENTS.md), unless the owner says otherwise.
3. **G27 — Repo owner/name.** Specs default to `priya-p-tech/cosmoxyn-loom` (git `origin`). Confirm, or set `LOOM_REPO_URL` / `LOOM_RELEASES_URL` / `LOOM_REPO`.
4. **G09 — Time format per video.** Applied as the scope reads ("h:mm:ss for videos over an hour"). If per-value chips (YouTube style) are preferred, change both `formatTime` and `format_timestamp` and their shared test table.
5. **G12 — Real keychain check.** Run the `#[ignore]` `os_keychain_round_trip` test once on the build Mac and once on Windows; also accept or reject the macOS "cap-cli wants to use your keychain" prompt (cli-ci 1.5).
6. **G24 — Spikes.** Run `scripts/loom-spike-youtube-upload.mjs` (Google sign-in), decide personal vs shared channel, and set `LOOM_TEST_VIDEO_ID`.
7. **desktop-a §1 row 9 (carried over).** Transcription models download from `github.com/CapSoftware/transcription-models` releases; SEC-01 allows GitHub, but the owner should know they come from Cap's org.
