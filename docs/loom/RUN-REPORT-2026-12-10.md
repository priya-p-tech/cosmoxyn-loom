# Cosmoxyn Loom: overnight run report (10 Dec 2026)

## Bottom line

**The build is complete and every automated test passes.** Every build task in `PROGRESS.md` (W0–W20, W4b, W9.0, W11b, CI-LOCAL, W17) is done, committed and pushed to `loom` on github.com/priya-p-tech/cosmoxyn-loom. The four spikes S2–S5 are still open; they need your accounts, the certificate or the deployed server.

The release gate `scripts/loom-ci-local.sh --strict --mongo docker` passes with **PASS 15, FAIL 0, SKIP 0**. The full run (`--full`, which adds clippy) passes with **PASS 16, FAIL 0, SKIP 0**.

Not yet tested, because it needs you: anything that uses real Google or YouTube accounts, the deployed Render server, full Xcode, the Screen Recording permission, the Windows PC, or the signing certificate. The ordered checklist is `docs/loom/MANUAL-TESTS.md`.

GitHub Actions was **not** used. Every CI run was local, Actions is still off, and no tags were pushed.

## What was built

| Area | What it does |
|---|---|
| **loom-server** (`loom-server/`, Node 22, Fastify, MongoDB) | <ul><li>Google sign-in, limited to your Workspace domain (the `hd` claim and verified email are checked).</li><li>Desktop sign-in that keeps Cap's `/api/desktop/session/request` contract.</li><li>Hashed API keys and a 30-day web session cookie.</li><li>Video records with our own 16-character watch ID.</li><li>Team video list and search.</li><li>Comments: timestamped, with replies, edit and delete, and idempotent posting.</li><li>Rate limiting (120 requests/min) and `/healthz` that copes with Render waking from sleep.</li><li>`render.yaml` and the README deploy steps.</li></ul> |
| **Watch page** (`/v/<id>`) | <ul><li>Company sign-in only.</li><li>YouTube player, transcript with click-to-seek, timestamp comments, replies, edit and delete.</li><li>Strict CSP, CSRF origin checks, and an XSS-safe page.</li></ul> |
| **Desktop app** (`apps/desktop-gpui`) | <ul><li>Renamed: app ID `com.cosmoxyn.loom`, binary `CosmoxynLoom`, link scheme `cosmoxyn-loom://`.</li><li>Cap's updater, Cap-only pages and cap.so removed.</li><li>Sign-in waits for a sleeping Render server.</li><li>**Settings → YouTube:** connect, switch and disconnect, using loopback + PKCE, with the refresh token kept in the keychain.</li><li>**Share:** a resumable YouTube Unlisted upload, then a server record and watch link (shows "Saving link" until the server answers).</li><li>**Settings → Recordings:** share statuses, plus Copy and Open link, Retry and Cancel.</li><li>**Team videos** page: list, search, transcript, comments, and delete by the owner.</li><li>Instant Mode and screenshot Share hidden.</li><li>Transcript sent in exported-video time.</li><li>All Loom strings in 7 languages.</li></ul> |
| **CLI** (`apps/cli`, `crates/loom-core`) | <ul><li>The YouTube core is shared in `crates/loom-core`.</li><li>`cap upload` goes to YouTube and the Loom server, and checks the key before spending YouTube quota.</li><li>`cap export` checks free disk space.</li></ul> |
| **CI and release** (`scripts/`, `.github/workflows/loom-*.yml`) | <ul><li>`scripts/loom-ci-local.sh` runs all CI locally.</li><li>Release scripts: package, verify, checksums, notes, draft publish, version bump.</li><li>`loom-release.yml` and `loom-ci.yml` are manual-trigger only, so nothing runs when Actions is turned on.</li><li>INSTALL.md, README, CHANGELOG, version 0.1.0.</li></ul> |

The diff from `cap-v0.6.3` touches 342 files (+68.7k / −4.1k lines). Commits follow the format `W<n>: …`.

## Test results (final runs, this morning)

| Suite | Result |
|---|---|
| Server unit and integration tests (Vitest), on Docker MongoDB 8.0 and on the in-memory MongoDB | **475 / 475 pass.** Earlier, 3 back-to-back runs at 435 tests found no flaky tests |
| Browser tests (Playwright: SI, API and WP suites, sign-in, watch page, comments, rate limit, PKCE) | **61 / 61 pass** |
| Desktop app tests (`cap-gpui`) | **2,105 pass**, 0 fail, 43 ignored (they need hardware or real accounts). One timing-sensitive upload-manager test (`busy_project_is_left_alone_until_the_next_reconcile`) failed once in 12 full runs and passed 10 times out of 10 on its own; it is worth watching |
| Desktop support crates (kernels, glass, i18n) | **111 pass** |
| Cap regression suite (13 commands) | **1,184 pass**, 0 fail |
| CLI and loom-core tests | **413 pass** |
| Release and CI script tests (Node) | **235 pass**, 2 skipped (Linux-only and updater fixtures) |
| Real-server E2E: the Rust clients against a live local loom-server (RS-01..04) | **PASS** |
| E2E flow simulation (sign-in → share → watch page → comments → team list → sign-out) | 120 of 121 checks passed. The failure (sign-out with an empty JSON body) is fixed and has a test |
| clippy `-D warnings`, rustfmt, biome, typecheck, actionlint, secret scan | **clean** |
| Security audit of the whole diff | No high or medium findings. The fixable low findings were fixed (see below) |

Logs are in `target/loom-ci/20261210T031339Z/` (full run) and `target/loom-ci/20261210T030452Z/` (strict run).

## Fixed during the final test pass (W17)

- Signing out with an empty JSON body now revokes the key.
- The web Google sign-in now uses PKCE.
- Rate-limited IPs no longer reach MongoDB.
- Health checks share one ping, and static files are served from memory.
- `cap upload` with a revoked key stops before uploading to YouTube.
- `cap export` checks free disk space and cleans up a half-written file.
- The release workflow exposes the desktop client secret only to the steps that need it.
- The actionlint download is checked against its checksum.
- Shipped binaries are scanned for leaked secrets.
- Tests check that logs never contain tokens or keys.
- Spike scripts for S3 and S5 are written, with mock tests.
- A Playwright run can no longer kill another run's test server (that caused the one flaky result overnight).
- MANUAL-TESTS.md and the list of changed Cap tests (DT-21) are written.
- **Desktop sign-in `state` check (login-CSRF, D141):**
  - Each desktop sign-in now sends a random per-attempt `state`.
  - The server echoes it back.
  - The app refuses loopback and deep-link callbacks that don't carry the matching `state`.
  - Older apps still work against the new server.
  - **Deploy the server before shipping a desktop build:** a new app talking to an old server would hang at sign-in.

## Decisions

I made 141 decisions and recorded each one with its reason in `docs/loom/DECISIONS.md`. The defaults below are in place, but they are product calls you may want to change:

| # | What I chose | My recommendation |
|---|---|---|
| D24 | Signing in from the desktop also signs that browser in to the watch page, so a first link opens without a second sign-in | Keep |
| D52 | A web sign-in must finish in the same browser that started it (login-CSRF protection) | Keep |
| D29 | Exported videos that use the browser-frame style still show "Cap.so" in the fake URL bar by default | Change the default to empty in v1.1 |
| D96 | A tampered `loom-upload.json` planted in a recordings folder could start an Unlisted upload of that folder's file to the user's own channel | Accept for v1 (it needs local file access) |
| D107 | After a 401, Team videos shows "Sign in required" without a button | Add a "Sign in again" button in v1.1 |
| D122 | A CLI share stopped before the link is saved shows "Sign in to finish sharing" in the app | Accept |
| G28 | Releases are built locally (`scripts/loom-release-local.sh` on the Mac, `scripts/loom-build-windows.ps1` on Windows) until you turn Actions on | Either works. Turn Actions on just before the release, as you planned |
| — | Translations in de, es, fr, hi, ja and zh-CN are machine-quality | Ask a native speaker to skim them (MANUAL-TESTS Phase 9) |

## What you need to do (in order)

0. **Deploy order (from now on):** deploy loom-server first, then ship desktop builds (D141).
1. **Fill the env files.** Both are already created, gitignored, and contain placeholders only:
   - `loom-server/.env`: the Atlas password in `MONGODB_URI` (the host is filled in), `GOOGLE_WEB_CLIENT_ID`, `GOOGLE_WEB_CLIENT_SECRET`, `STATE_SIGNING_SECRET` (the one you generated), and `WORKSPACE_DOMAIN` (your company email domain).
   - `.env.loom`: `LOOM_GOOGLE_DESKTOP_CLIENT_ID` and `LOOM_GOOGLE_DESKTOP_CLIENT_SECRET`. Keep `LOOM_SERVER_URL=http://localhost:8080` for now.
2. **Atlas cleanup:**
   - Drop the `sample_*` databases.
   - Rotate the database user's password: a password was visible in a screenshot during setup.
3. **Run it locally:**
   - Server: `cd loom-server && npm ci && npm run dev`, then open http://localhost:8080/healthz.
   - App: `source ../loom-tools/env.sh && set -a && . ./.env.loom && set +a && cd apps/desktop-gpui && cargo +1.95.0 run`.
   - Sign in with your company account.
4. **Install full Xcode** from the App Store (needed for release builds). **Grant Screen Recording** to your terminal and to the app. This is MANUAL-TESTS Phase 1.
5. **Create your YouTube channel** (phone verification), then connect it in Settings → YouTube.
   - Share a 10-second recording and open the watch link (spikes S3/S4).
   - `node scripts/loom-spike-youtube-upload.mjs` checks the same flow from the command line.
6. **Deploy to Render** (Free plan) as a Blueprint from branch `loom`.
   - Add `https://<name>.onrender.com/auth/google/callback` to the Web OAuth client.
   - Then run `scripts/loom-spike-wake.sh https://<name>.onrender.com` (spike S5).
   - This is MANUAL-TESTS Phase 3.
7. **Before the release:**
   - Make the Mac self-signed certificate (S2).
   - Set `LOOM_SERVER_URL` to the https Render URL in `.env.loom`.
   - Run `scripts/loom-build-windows.ps1` once on the Windows PC.
   - Replace the placeholder images in `docs/assets/`.
   - Turn Actions on only if you want to release from GitHub.
   - Walk through MANUAL-TESTS Phases 6–10 on Mac A, Mac B and Windows.

## Known limits and leftovers

- Window titles still say "Cap …" (D10). Renaming them affects capture exclusion, so it is listed for v1.1.
- App icons, the DMG background and the Windows installer images are still Cap's art.
- Speech-to-text models still download from Cap's GitHub organisation (allowed by SEC-01).
- The search box allows up to 120 searches per minute per signed-in user. Each search is capped at 1.5 s, which is acceptable for an internal tool.
- Nothing was run on Windows or with real capture. Those cases are SKIP or MANUAL in the scripts, not failures.

## Where things are

| What | Where |
|---|---|
| Repo and branch | github.com/priya-p-tech/cosmoxyn-loom, branch `loom` (the default) |
| Task list | `docs/loom/PROGRESS.md` |
| Decisions | `docs/loom/DECISIONS.md` |
| Specs | `docs/loom/specs/` |
| Manual checklist | `docs/loom/MANUAL-TESTS.md` |
| CI baseline | `docs/loom/ci-baseline.md` |
| Local CI | `scripts/loom-ci-local.sh --help` |
| Toolchain helpers (outside the repo) | `../loom-tools/env.sh` |
| Vetted skills from skills.sh (outside the repo) | `../loom-skills/` |
| Test database | Docker container `loom-mongo-test` on 127.0.0.1:27018. It has no persistent storage. Stop it with `docker rm -f loom-mongo-test` |
