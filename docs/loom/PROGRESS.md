# Cosmoxyn Loom — build progress

Source of truth: the planning docs in this folder (01–07). Scope follows the 29 Nov 2026 update (watch page, timestamp comments, Recordings statuses).
Decision (10 Dec 2026, owner): CI runs **locally** (`scripts/loom-ci-local.sh`); GitHub Actions is disabled on the fork. Workflow files are still written and linted with actionlint, but not run on GitHub.

## Phase 0 — groundwork and spikes
- [x] W0: PROGRESS.md
- [x] W1: spike S1 — unmodified apps/desktop-gpui builds with cargo +1.95.0; 1874 tests pass (see specs/spike-s1.md). Human still to do: record 10 s (Screen Recording permission)
- [ ] S3: scripts/loom-spike-youtube-upload.mjs (needs a human Google sign-in + channel)
- [ ] S2: self-signed build keeps Screen Recording permission (human, needs certificate)
- [ ] S4: rendered MP4 plays on YouTube (human)
- [ ] S5: Render wake time (human, after deploy)

## Phase 1 — server (loom-server/)
- [x] W2: scaffold, config, /healthz, Vitest, in-memory MongoDB (SV-01, SV-02) — `npm run lint`, `npm run typecheck`, `npm test` green (83 tests)
- [x] W3: Google sign-in flow and API keys (SV-03..SV-11) — signed single-use state, hd + email_verified, hashed keys, auth middleware, desktop routes, /api/me, signout, /dashboard; `npm run lint`, `npm run typecheck`, `npm test` green (185 tests). Decisions D24–D27
- [x] W4: videos, comments, indexes, rate limit, log redaction, render.yaml, README (SV-12..SV-22) — POST/GET/PATCH/DELETE videos (idempotent on youtubeVideoId, minted watch ID + watchUrl, revive after delete, 409 for another owner), substring search on title or transcript with signed cursors, comments with timeSec, one-level replies, edit, delete placeholders; 120/min per key/session/IP; same-origin check for cookie writes; strict response schemas + `contract/fixtures` (CT-01..CT-04); root `render.yaml`, `loom-server/README.md` deploy steps, `scripts/ci.sh`; lint, typecheck, `npm test` green on in-memory and Docker Mongo (271 tests). Decisions D30–D32. Human: validate render.yaml in Render's blueprint screen at deploy
- [ ] W4b: watch page /v/<id>: web session (30 days), player, transcript, timestamp comments, replies, edit/delete (scope 29 Nov)

## Phase 2 — desktop (apps/desktop-gpui)
- [x] W5: A2 one APP_ID constant (DT-01); `src/app_identity.rs` holds `APP_ID = "com.cosmoxyn.loom"` only (other constants land with W6/W7 to avoid dead code); 1877 tests pass
- [x] W6: A1, A3, A4, A5 rename, link scheme, installer names, server URL from build env (DT-02, DT-03); tauri.conf.json is Cosmoxyn Loom / CosmoxynLoom / com.cosmoxyn.loom / cosmoxyn-loom://, no updater, createUpdaterArtifacts false, no .cap file association; Info.plist + 7 lproj strings renamed, .cap handler rank Alternate; only cosmoxyn-loom:// is accepted (auth, deeplink, single_instance, Windows URL handler); DEFAULT_SERVER_URL = option_env!(LOOM_SERVER_URL) or http://localhost:8080, build.rs rejects a non-origin value; catalogs renamed except message.*, hidden pages and Cap Pro/Web/CLI/project/.so; PRICING_URL now points at REPO_URL (keeps REPO_URL used on Windows/Linux); icons and window titles unchanged (D10); 1886 tests pass, bundle-gpui tests 10/10. Human: run an unsigned `node scripts/bundle-gpui.mjs aarch64-apple-darwin --bundles app` and check the plist values (desktop-a §4 A1)
- [x] W7: B1, B2, B3 updater off, Cap pages hidden, cap.so removed (DT-04); `AUTO_UPDATE_ENABLED = false` gates the startup check and the General → Updates section, Check for Update / View previous versions / bell / Help → Changelog open `RELEASES_URL` (option_env LOOM_RELEASES_URL), installer `UPDATE_ENDPOINT = None` so no metadata request; `Page::VISIBLE` hides License, Integrations, Feedback, Changelog, CLI (from_slug, sidebar, deep links); Help menu = Give Feedback… (GitHub issues), Changelog (Releases), Documentation (README); no cap.so/cap.link/openstatus/crabnebula in src outside *_tests.rs (B3 + DT-04 source-walk tests); catalogs: sign-in-required body, onboarding domain text and update dialogs no longer name Cap URLs, 6 Cap-only Help keys dropped; model downloads untouched; 1891 tests pass. Decisions D28–D29
- [x] W8: C1, C2 sign-in against our server, cold start (DT-05); `auth::wake_server` polls `GET {server}/healthz` every 2 s for up to 90 s before the browser opens (`wake_with` on tokio time, `healthz_probe`), sign-in shows "Waking the server…" (Settings button, Instant prompt; no "Open browser again" while waking) and fails with `auth.server_unreachable`; shared `authed_request` client 90 s, Cap upload client still 45 s; Sign Out sends `POST /api/auth/signout` (Bearer, fire and forget); C2 wording in all 7 catalogs; DT-05 = 15 tests (paused-clock wake 60 s / 90 s give-up, real-socket /healthz retries, end-to-end sign-in exchange against a mock using the W4 contract fixtures, 90 s vs 45 s client timeouts, revoke, waking UI); full `cargo +1.95.0 test --locked --bin cap-gpui` 1906 pass. Decisions D39–D42. Human: manual cold-start check with a stopped then restarted local loom-server (desktop-a §6 "Done when")
- [ ] W9.0: desktop scaffold (Page variants, loom_mock.rs, loom i18n test, en.toml anchors)
- [ ] W9: D1, D2, D3 YouTube OAuth, keychain, refresh, revoke, channel (DT-06..DT-09)
- [ ] W10: D4 YouTube settings page
- [ ] W11: D1, D5, D6 resumable upload in Share, retry, resume, record sent (DT-10..DT-17)
- [ ] W11b: Recordings page statuses + watch link copy (scope 29 Nov)
- [ ] W12: D7, D8 hide Instant Mode and screenshot Share
- [ ] W13: F1 transcript with each record (DT-18)
- [ ] W14: E1, E2 Team videos page and server client (DT-19)
- [ ] W15: G1 strings in locales/en.toml (DT-20)

## Phase 3 — tests, CLI, release
- [x] W16: H1, H2 loom-release.yml, upstream workflows disabled, INSTALL.md — H2: 11 workflows kept, 9 moved to `.github/upstream-workflows/`, 12 deleted. H1: `.github/workflows/loom-release.yml` (validate on ubuntu; macos-latest aarch64 + x86_64; windows-latest; temp-keychain self-signed signing that fails without secrets; bundle verify; cap-cli smoke; standard names, ditto zips, all-platforms zip, SHA256SUMS; notes; draft via `gh`; every action SHA-pinned, triggers only `loom-v*` tags + dispatch), `actionlint` exit 0, never run on GitHub. Helpers `scripts/loom-release-{lib,validate,notes}.mjs`, `loom-package-release.mjs`, `loom-verify-{macos-bundle,windows-installer}.mjs`, `loom-smoke-cli.mjs`, `loom-publish-draft.mjs`, `loom-release-local.sh`, `loom-build-windows.ps1` (untested, no pwsh), `packaging/loom/INSTALL.txt` (CRLF), `INSTALL.md` with screenshot placeholders. Decisions D33–D38. Human: add the repo secrets/variables, real screenshots, run `loom-build-windows.ps1` once on the Windows PC
- [ ] W17: T1 full test pass (DT-21) + docs/loom/MANUAL-TESTS.md
- [ ] W18: Playwright harness, SI + API suites
- [ ] W19: B4 CLI upload rerouted, scripts/loom-e2e-desktop.mjs, LNK suite
- [x] W20: release standard (version, CHANGELOG, notes script, names, zips, SHA256SUMS, README) — version 0.1.0 in both Cargo.toml + both Cargo.lock (`scripts/loom-bump-version.mjs`); `CHANGELOG.md` (0.1.0 notes under Unreleased until the release commit dates them, D33); `scripts/loom-release-notes.mjs` (07 template, `--check`); README replaced per 07 (Cap's at `docs/CAP-README.md`), placeholder `docs/assets/{banner.png,hero.gif,social-preview.png,how-it-works,install}`; `node --test scripts/loom-*.test.mjs` 85/85 (release-scripts step 132 pass, 1 skip). Full `cargo +1.95.0 test --locked --bin cap-gpui`: 1902 pass, 3 fail — the three i18n `*_surfaces_match_the_literals_they_replaced` tests, caused by another agent's uncommitted W8 locale keys (`waking_server`, …), not by this change. Human: real banner/hero/social preview, repo description/website/topics, release checklist
- [x] CI-LOCAL: scripts/loom-ci-local.sh runs every suite locally (replaces GitHub Actions runs); 14 script tests pass; full default run on committed code: PASS 13, SKIP 1 (e2e-web, no Playwright yet), FAIL 0 (see ci-baseline.md). Human: `docker pull mongo:8.0` hangs on this Mac, server tests fall back to mongodb-memory-server
