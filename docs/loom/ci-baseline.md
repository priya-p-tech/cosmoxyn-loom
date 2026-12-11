# Local CI baseline (`scripts/loom-ci-local.sh`)

First run: 10 Dec 2026 on the build Mac (Apple M4, macOS 15.3.1), branch `loom` at `24f4712f15` to `5835c4dd1a`
(cap-v0.6.3 + W0, W1, H2, W5, W2).
Source spec: `docs/loom/specs/cli-ci.md` section 5. GitHub Actions is off; this script is the CI of record.

## How to run

```sh
source "<loom-tools>/env.sh"          # Node 22, bun 1.4.4, xcodebuild stand-in, MONGODB_TEST_URI
scripts/loom-ci-local.sh              # default steps
scripts/loom-ci-local.sh --quick      # no native deps, root regression or desktop tests
scripts/loom-ci-local.sh --strict     # before tagging a release: any SKIP fails the run
scripts/loom-ci-local.sh --only biome,actionlint
scripts/loom-ci-local.sh --help
```

Logs: `target/loom-ci/<UTC timestamp>/NN-<step>.log`, plus `summary.md`, `summary.json` and `summary.tsv`.
`target/loom-ci/latest` points at the newest run. Exit 0 when no step FAILs; SKIP fails only with `--strict`.
Tests for the script itself: `node --test scripts/loom-ci-local.test.mjs` (also run by the `release-scripts` step).

## Steps

| Step | What it runs | Default |
| --- | --- | --- |
| `env` | Node 22, bun 1.4.4, cargo, rustup, git, docker, actionlint 1.7.x, toolchains 1.88.0 and 1.95.0 with rustfmt, at least 10 GB free | yes |
| `secret-scan` | `git grep --untracked` (tracked and new files, `.gitignore` honoured) for Mongo URIs with passwords, Google client secrets, private keys, Google API keys (prints file:line only); fails if `.env`, `.env.loom` or `loom-server/.env` is tracked | yes |
| `actionlint` | `actionlint -no-color` on `.github/workflows/` with `.github/actionlint.yaml` | yes |
| `biome` | `biome ci . --linter-enabled=false` (Cap's `format-biome` job), then Biome lint on `scripts/loom-*` | yes |
| `release-scripts` | `node --test` on Cap's packaging tests from `ci.yml` (`build-gpui` job), `scripts/setup.test.mjs` and every `scripts/loom-*.test.mjs` | yes |
| `server-lint`, `server-typecheck`, `server-test` | `npm run lint`, `npm run typecheck`, `npm test` in `loom-server/` (`npm ci` first when `node_modules` is missing) | yes, SKIP before `loom-server/package.json` or the npm script exists |
| `e2e-web` | `npx playwright install chromium && npm run test:e2e` in `loom-server/` | yes, SKIP before `loom-server/playwright.config.ts` exists |
| `native-deps` | `scripts/setup.js` when `target/native-deps` or `.cargo/config.toml` is missing | yes |
| `rust-fmt` | `cargo fmt --check` in the root workspace (Cap's `format-rust` job) | yes |
| `cap-regression-root` | the macOS-applicable commands of Cap's `rust-tests` job in `ci.yml` (13 `cargo test --locked` commands; the Linux-only `x11_shm_capture` and `linux_targets` are left out) | yes |
| `cli-tests` | full `cargo test --locked -p cap` (and `-p loom-core` once `crates/loom-core` exists), then `cargo build --locked -p cap --features loom-test-endpoints` once the feature exists | yes (release acceptance: DSK-07..16 live in `loom-core` after W19) |
| `gpui-check` | `scripts/prepare-gpui-dependency.sh`, then `cargo +1.95.0 check --locked --all-targets` for `apps/desktop-gpui` | yes |
| `gpui-test` | `cargo +1.95.0 test --locked` for `--bin cap-gpui`, `-p cap-gpui-kernels`, `-p cap-glass`, `-p cap-i18n-build` (Cap's `build-gpui` job) | yes |
| `gpui-fmt` | `rustfmt +1.95.0 --check` on Rust files added to `apps/desktop-gpui` since `cap-v0.6.3` | opt-in |
| `clippy` | `cargo clippy --workspace --all-features -D warnings` | `--full` |
| `bundle`, `desktop-e2e`, `links` | release bundle + codesign check + `scripts/loom-smoke-cli.mjs` (version from `apps/desktop-gpui/Cargo.toml`, `aarch64`/`x86_64` triple mapped to `arm64`/`x86_64`); `scripts/loom-e2e-desktop.mjs`; Playwright LNK suite | opt-in |

MongoDB (owner decision D13: Docker `mongo:8.0` on 127.0.0.1:27018, plus mongodb-memory-server):
- `MONGODB_TEST_URI` set (env.sh sets `mongodb://127.0.0.1:27018`): used as is. When it points at
  127.0.0.1:27018 and nothing answers, the script starts the existing `loom-mongo-test` container. In the
  default `--mongo auto` it never pulls an image: if there is no container and no `mongo:8.0` image it prints a
  WARN and falls back to mongodb-memory-server.
- `--mongo docker`: starts `loom-mongo-test`, else `loom-server/docker-compose.test.yml` (stopped again on exit),
  else creates `loom-mongo-test` (`mongo:8.0`, tmpfs, 127.0.0.1:27018, left running). The image pull is limited
  to `LOOM_CI_DOCKER_PULL_TIMEOUT` seconds (default 300) so a stuck pull fails the step instead of hanging.
- `--mongo memory`, or `auto` without a URI: mongodb-memory-server.

## W17 re-baseline (10 Dec 2026)

`scripts/loom-ci-local.sh --strict --mongo docker` on committed `b8bd612633` (W0 to W20 plus the W17 fixes),
Docker `mongo:8.0` on 127.0.0.1:27018, run `target/loom-ci/20261210T030452Z/`:
**PASS 15, FAIL 0, SKIP 0 (strict), exit 0.**

| Step | Result | Time | Counts |
| --- | --- | --- | --- |
| env | PASS | 1 s | 25 GB free |
| secret-scan | PASS | 0 s | |
| actionlint | PASS | 1 s | |
| biome | PASS | 0 s | |
| release-scripts | PASS | 9 s | 237 tests: 235 pass, 2 skip by design (Cap's updater re-sign test, Cap's Linux setup fixture) |
| server-lint / server-typecheck | PASS | 0 s / 3 s | |
| server-test | PASS | 11 s | Vitest 456 passed |
| e2e-web | PASS | 150 s | Playwright 57 passed (SI, API, WP) |
| native-deps | PASS | 0 s | |
| rust-fmt | PASS | 3 s | |
| cap-regression-root | PASS | 112 s | 13/13 commands, 1,184 passed, 12 ignored |
| cli-tests | PASS | 30 s | `-p cap -p loom-core` plus the loom-test-endpoints upload tests: 413 passed, 4 ignored |
| gpui-check | PASS | 14 s | |
| gpui-test | PASS | 57 s | `cap-gpui` 2,098 passed (43 ignored), kernels 74, glass 2 + 9, i18n-build 19 |

Opt-in steps run the same day:

| Step | Result | Notes |
| --- | --- | --- |
| `links` | SKIP | `LOOM_TEST_VIDEO_ID` not set; needs the first release and a public test video (D117) |
| `real-server` | PASS | RS-01..04 against a real local loom-server (D136) |
| `desktop-e2e` DSK-05 (`--disk`) | PASS | synthetic Studio project; `disk_space` error, no file left |

The first-run notes below are kept for history: `e2e-web` is no longer skipped, and `docker pull mongo:8.0`
works now (the `loom-mongo-test` container exists).

## First-run results

| Step | Result | Time | Notes |
| --- | --- | --- | --- |
| env | PASS | 1 s | needed `rustup component add rustfmt clippy --toolchain 1.88.0` once (now installed) |
| secret-scan | PASS | 2 s | |
| actionlint | PASS | 1 s | 11 kept workflows after H2 |
| biome | PASS | 1 s | on committed files; see "Shared working tree" below |
| release-scripts | PASS | 7 to 19 s | |
| server-lint / server-typecheck / server-test | PASS | 0 s / 1 s / 12 s | at `5835c4dd1a` (W2 scaffold), mongodb-memory-server |
| e2e-web | SKIP | 0 s | `loom-server/playwright.config.ts` not written yet (W4b/W18) |
| native-deps | PASS | 0 s (12 s when `scripts/setup.js` has to run) | checks what `setup.js` checks: `.cargo/config.toml`, `target/Frameworks`, every `target/native-deps/lib` dylib copied to `target/debug` |
| rust-fmt | PASS | 9 s | |
| cap-regression-root | PASS | 92 to 229 s warm (first compile of the root workspace test binaries: about 5 min) | 13/13 commands; 1,184 tests |
| gpui-check | PASS | 25 s warm, 322 s cold | |
| gpui-test | PASS | 519 s cold | 4/4 commands: `cap-gpui` 1877 passed (42 ignored), kernels 74, glass 2 + 9, i18n-build 19 + 6 + 1 |
| gpui-fmt (opt-in) | PASS | 0 s | `src/app_identity.rs` (W5) |

Final full default run on committed code (`5835c4dd1a`) in a clean worktree (`git worktree add --detach`):
**PASS 13, FAIL 0, SKIP 1** (`e2e-web`), exit 0. `--strict` fails until the Playwright harness exists, as intended.
The root workspace tests load FFmpeg from `target/debug` (copied there by `scripts/setup.js`); a checkout where
`setup.js` never ran fails them with `dyld: Library not loaded ... libavcodec`, which is why `native-deps` runs first.

Known upstream failures: none. The `KNOWN_UPSTREAM_FAILURES` list from spec 5.3 was therefore not added; add it
the first time an unmodified upstream test fails on this Mac.

## Decisions taken while implementing (owner can reverse)

1. **Desktop builds use the host target by default, not `--target aarch64-apple-darwin`.** Cap's CI passes
   `--target`, which moves the build to `apps/desktop-gpui/target/aarch64-apple-darwin/` and recompiles every
   dependency (about 9 minutes and about 10 GB more on this Mac). The default reuses the warm `target/debug`
   cache that every other task already uses. `--target <triple>` or `LOOM_CI_TARGET` restores CI's layout.
2. **`node scripts/sync-desktop-versions.mjs` is not run** (Cap's CI runs it before the desktop build). It can
   rewrite tracked `Cargo.toml` versions (spike S1, section 2); the versions already match.
3. **`gpui-fmt` is opt-in and checks only Rust files Loom added.** `cargo +1.95.0 fmt --check` (and
   `+stable`) report diffs in 15 unmodified upstream files under `apps/desktop-gpui` (Cap's CI never
   format-checks that workspace), so a full check would always fail and formatting them would create
   upstream merge noise.
4. **`biome` runs on the working tree**, like Cap's CI. Untracked scratch files left by another task show up
   as FAILs; that is intended.
5. **Opt-in, not default:** `clippy` (`--full`), `bundle` (needs full Xcode for release
   builds, spike S1), `desktop-e2e` and `links`. `cli-tests` was opt-in at first and is now a default step
   (CI hardening): GAPS release acceptance says `--strict` covers DSK-07..16, which run only as
   `cargo test -p loom-core` after W19.

## Shared working tree

During the overnight build several tasks edit the same checkout. A run there reports their unfinished work
(for example an untracked `loom-server/probe-tmp.mjs` failed `biome`, and a half-scaffolded `loom-server/`
failed `server-typecheck`). To check only committed work, run the script in a clean worktree:
`git worktree add --detach <dir> HEAD`, link `node_modules`, run `scripts/loom-ci-local.sh --quick`, then
`git worktree remove <dir>`.

## Needs a person

- **`docker pull mongo:8.0` hangs on this Mac** (10 Dec 2026, about 02:00 IST: several pulls started from
  01:34 by different tasks never finished, and no `loom-mongo-test` container exists yet). Docker Hub is
  probably unreachable or needs a sign-in in Docker Desktop. Until someone runs `docker pull mongo:8.0`
  successfully, server tests use mongodb-memory-server (the default `--mongo auto` falls back to it with a WARN).

## DT-21: Cap tests changed or removed by Loom (W17)

Found by comparing every `#[test]`, `#[tokio::test]` and `#[gpui::test]` under `apps/` and `crates/` at
`cap-v0.6.3` with `HEAD` (body text, whitespace ignored). Loom's own new tests are not listed. Every changed
test passes in the run below.

### Removed (10)

| Test | Task | Why |
| --- | --- | --- |
| `apps/cli/src/upload.rs::agent_upload_payload_only_includes_a_requested_title` | W19 | cap.so agent upload removed (cli-ci 1.4, B4) |
| `apps/cli/src/upload.rs::agent_upload_payload_preserves_the_requested_organization` | W19 | same |
| `apps/cli/src/upload.rs::desktop_video_creation_preserves_the_requested_organization` | W19 | cap.so `/api/desktop/video/create` flow removed |
| `apps/cli/src/upload.rs::explicit_agent_environment_credential_has_highest_upload_priority` | W19 | agent/legacy upload credential ordering removed with the cap.so uploader |
| `apps/cli/src/upload.rs::explicit_legacy_environment_credential_precedes_stored_agent_credential` | W19 | same |
| `apps/cli/src/upload.rs::legacy_agent_resolution_uses_legacy_upload` | W19 | same |
| `apps/cli/src/upload.rs::stored_agent_credential_precedes_desktop_credential` | W19 | same |
| `apps/desktop-gpui/src/menus.rs::dashboard_menu_uses_the_current_server` | W7 | Cap dashboard menu item removed (B2/B3) |
| `apps/desktop-gpui/src/settings_window.rs::the_three_tabs_are_all_instant_studio` | W11b | renamed `the_tabs_are_all_and_studio_with_instant_hidden` (D82) |
| `apps/desktop-gpui/src/single_instance.rs::forwarded_deep_links_only_accept_cap_schemes` | W6 | only `cosmoxyn-loom://` is accepted (A3); replaced by the Loom scheme test |

### Changed (77), by file and reason

| File | Tests | Task | Reason |
| --- | --- | --- | --- |
| `apps/cli/tests/cli.rs` | `agent_installer_dry_run_is_machine_readable` | W19 | planned-change count follows the bundled `cap-demo` skill (D124) |
| `apps/cli/tests/cli.rs` | `recordings_list_follows_desktop_storage_unless_dir_is_explicit` | W19 | app data under `com.cosmoxyn.loom` (D114) |
| `apps/desktop-gpui/src/deeplink.rs` | 16 (`authority_decorations_match_tauri`, `hostile_json_does_not_panic`, `parses_*` ×10, `private_reopen_is_not_a_public_deep_link_action`, `rejects_foreign_hosts`, `rejects_malformed_urls`, `rejects_non_action_host`) | W6, W12 | `cap-desktop://` → `cosmoxyn-loom://`; Instant actions map to Studio |
| `apps/desktop-gpui/src/single_instance.rs` | 11 (`action_payload_bounds_…`, `argv_filter_…`, `duplicate_forwards_…`, `forwarded_deep_links_require_…`, `forwarded_project_actions_…`, `forwarding_refuses_…`, `gpui_process_image_must_match_exactly`, `live_legacy_instance_…`, `malformed_action_packets_…`, `reopen_uses_real_tcp_…`, `unreadable_owner_metadata_…`) | W6, DESK-1 | link scheme and app identity renamed |
| `apps/desktop-gpui/src/auth.rs` | `a_finished_session_only_clears_its_own_deep_link_slot`, `local_session_for_custom_origin`, `parses_session_deep_link`, `sign_in_url_omits_a_missing_port` | W6, W8 | Loom scheme; sign-in binds after the wake (D56) |
| `apps/desktop-gpui/src/platform/windows/url_scheme.rs`, `platform.rs` | `only_installed_builds_claim_the_link_scheme`, `ambiguous_dispatch_failure_requires_restart` | W6 | Loom scheme and product name |
| `apps/desktop-gpui/src/i18n/*` | 11 surface/literal tests (`dialogs_…` ×2, `editor_panels_…`, `editor_shell_…`, `settings_…`, `main_surface_…` ×2, `recovery_errors_…`, `english_…` ×2, `language_picker_english`) | W6, W7, W8, W11 | catalogs renamed to Cosmoxyn Loom, Cap URLs dropped, six reupload strings removed (D76) |
| `apps/desktop-gpui/src/settings_window.rs`, `settings_window/server_change_tests.rs` | `account_name_matches_the_tauri_profile_fallbacks`, `every_page_round_trips_through_its_slug`, `server_url_is_normalised_to_its_origin`, `cancelling_a_server_change_keeps_the_account`, `server_change_cancels_a_pending_browser_sign_in`, `server_change_signs_out_before_using_the_new_server`, `server_change_stops_when_sign_out_cannot_be_saved` | W7, W8, W9.0, W11b | hidden pages, YouTube/Team videos pages, default server URL, signout revoke |
| `apps/desktop-gpui/src/tray.rs`, `target_overlay.rs`, `onboarding_window.rs` | `menu_matches_build_tray_menu`, `onboarding_menu_is_permissions_only`, `the_current_mode_is_ticked`, `unimplemented_rows_are_present_but_disabled`, `mode_menu_matches_menu_modes`, `first_run_visits_every_platform_stage…` | W6, W7, W12 | renamed menus; Instant hidden, flag-on variants kept (D84) |
| `apps/desktop-gpui/src/menus.rs`, `installer.rs` | `menu_bar_includes_native_and_cap_destinations`, `endpoints_name_the_platform_version_and_channel`, `release_metadata_requires_https_and_a_signature` | W7 | Help menu points at GitHub; updater off (B1) |
| `apps/desktop-gpui/src/library.rs` | 6 (`a_full_disk_inside_a_track_rebuild_…`, `bounded_recordings_…`, `bounded_screenshots_…`, `every_meta_shape_…`, `lean_recovery_…`, `recovery_scan_benchmark`) | W5, W6 | app data directory and product name |
| `apps/desktop-gpui/src/editor_export.rs`, `upload.rs` | `cancellation_or_close_ignores_a_completed_share_export`, `completed_share_export_copies_the_link_and_shows_success`, `reusable_video_id_prefers_sharing_state` | W7, W11, W19 | Share hands off to the YouTube job; Cap uploader test-only (D119) |
| others | `app_windows.rs::rules_that_need_more_than_a_title_never_match_our_windows`, `diagnostics.rs::unparseable_progress_lines_…`, `diagnostics.rs::urls_keep_their_host_…`, `editor_panels.rs::a_preset_adopts_its_sample_…`, `settings_pages.rs::markdown_reduces_to_clean_paragraphs`, `transcription.rs::model_paths_match_the_tauri_layout` | W5, W6, W12 | product name, bundle ID and app data paths |

### Changed in W22 (branding, D143)

| File | Test | Reason |
| --- | --- | --- |
| `apps/desktop-gpui/src/i18n/surface_tests.rs` | `main_surfaces_match_the_literals_they_replaced` | onboarding modes subtitle no longer mentions speed (Instant hidden); the two `main.plan.*` pairs removed with the plan badge |
| `apps/desktop-gpui/src/i18n/editor_shell_surface_tests.rs` | `editor_shell_surfaces_match_the_literals_they_replaced` | export destination "YouTube" and button "Share to YouTube"; `editor.export.reupload`, `cta.reupload`, `existing_link_title`, `existing_link_description` removed (D3, D76); clip-import errors say "Cosmoxyn Loom project" / "Source project" |
| `apps/desktop-gpui/src/i18n/editor_shell_surface_tests.rs` | `editor_shell_messages_format_like_the_code_they_replaced` | `editor.clips.error.source_failed` wording |
| `apps/desktop-gpui/src/i18n/settings_surface_tests.rs` | `settings_surfaces_match_the_literals_they_replaced` | Automations: "the Cap CLI" became "the command-line tool" |
| `apps/desktop-gpui/src/i18n/messages/tests.rs` | `messages_follow_the_language` | permission and low-storage messages name Cosmoxyn Loom |
| `apps/desktop-gpui/src/editor_export.rs` | `export_names_sanitize_titles_and_preserve_the_format_extension` | fallback export name "Cosmoxyn Loom Recording" |
