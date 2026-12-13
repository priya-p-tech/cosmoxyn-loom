# Spec: bundled CLI (B4/W19), workflows and release (H1/H2/W16/W20), local CI

Status: scout spec, 10 Dec 2026, written against branch `loom` at `79ce57d8f5` (tag `cap-v0.6.3` + W0).
Covers: W16 (H1, H2, INSTALL.md), W19 (B4, `scripts/loom-e2e-desktop.mjs`, LNK workflow), W20 (release
standard) and CI-LOCAL (`scripts/loom-ci-local.sh`).

Sources read in full: `docs/loom/07-release-standard.txt`, `docs/loom/06-edge-cases-e2e.txt`,
`docs/loom/05-claude-code-brief.txt`; relevant parts of 01 (29 Nov, wins on conflict), 02, 03, 04.
Code read: `apps/cli/**`, `crates/cli-install`, `scripts/bundle-gpui.mjs` (all 191 lines),
`scripts/build-gpui-binary.sh`, `scripts/build-desktop-binaries.{mjs,sh}`, `scripts/build-macos-packages.mjs`,
`scripts/sync-desktop-versions.mjs`, `scripts/setup.js` (signing parts), `.github/workflows/desktop-release.yml`
(all 1067 lines), `.github/workflows/ci.yml`, every other workflow's triggers/runners/secrets.

Draft files referenced below were validated before writing this spec:
- the three workflow drafts in Appendix A/B pass `actionlint 1.7.12` (with shellcheck) with exit 0;
- the `.github/actionlint.yaml` change in section 3.3, applied to the post-H2 set of kept workflows plus the
  three new `loom-*.yml` files, gives `actionlint` exit 0 (14 files);
- the `scripts/loom-ci-local.sh` draft in Appendix C passes `bash -n` and `shellcheck` with exit 0. Its `env`,
  `secret-scan`, `actionlint` and `server-lint` steps were run against this checkout, see section 5.6.

---

## 0. Decisions, conflicts and assumptions (read first)

| # | Topic | Decision in this spec | Why / source |
|---|---|---|---|
| D1 | Where the YouTube code lives so both the app and `cap-cli` can use it | New crate `crates/loom-core` (pure Rust, no GPUI). `apps/desktop-gpui/src/youtube/*` becomes a thin layer over it; `apps/cli` depends on it. | `apps/cli` is in the **root** workspace (`Cargo.toml:3-7`, toolchain 1.88.0) and `apps/desktop-gpui` is a **separate** workspace (`apps/desktop-gpui/Cargo.toml:1-8`, toolchain 1.95.0, GPUI). The CLI cannot depend on the `cap-desktop-gpui` binary crate. Both already share path crates under `crates/` (`apps/desktop-gpui/Cargo.toml:26-62`). 06 requires the CLI upload to use "the same YouTube code as the Share button". |
| D2 | Brief rule "do not change shared crates/" | Adding a **new** crate is not changing an existing one; note it in the run report. No existing crate under `crates/` changes for B4. | 05 brief "Rules for the agent". |
| D3 | Ad-hoc fallback for macOS signing | Release fails if the signing secrets are missing; no ad-hoc release. Local CI bundles are ad-hoc (`-`) unless `LOOM_SIGNING_IDENTITY` is set. | 07 step 3 ("a release never ships an ad-hoc build") overrides 02/03 "fall back to ad-hoc". |
| D4 | Actions disabled | All workflow YAML is written and linted only. Every job body calls a repo script (`scripts/loom-*.mjs`, `scripts/loom-ci-local.sh`) so the local path and the YAML run identical code. | Owner decision 10 Dec. |
| D5 | How a release is actually produced while Actions is off | `scripts/loom-release-local.sh` on the build Mac (both Mac builds) + `scripts/loom-build-windows.ps1` on the Windows PC, then the same finalize/notes/draft scripts. **Needs owner sign-off** (see section 9), because 07 says "built by CI only" and SEC-08 checks the release came from the workflow. | 07 vs owner decision. |
| D6 | Copy link output of `cap-cli upload` | The CLI prints the **watch link** `https://<server>/v/<watchId>`, never the YouTube URL. JSON also carries `youtubeVideoId` (machine use only). | 01 scope (29 Nov) req. 5. |
| D7 | Rust toolchain | Root workspace (CLI, sidecars): 1.88.0 from `rust-toolchain.toml`. `apps/desktop-gpui`: **1.95.0** (`CAP_GPUI_RUST_TOOLCHAIN`, `scripts/bundle-gpui.mjs:13`, `scripts/build-gpui-binary.sh:6`, `ci.yml:399,447-452`). The task text's "Rust 1.88" is only true for the root workspace: `apps/desktop-gpui/rust-toolchain.toml:1-5` says gpui needs >= 1.89. | Code. |
| D8 | `cap update` and the install-cli scripts | `cap update` stops downloading Cap; it prints/opens our GitHub Releases page. `apps/web/app/install-cli.*` stay untouched (apps/web is not built or shipped). | 02 B4; 05 "leave apps/web untouched". |
| D9 | The `cap` shim on PATH (Settings → Command Line) | Hide `Page::Cli` in v1 (same treatment as B2's hidden pages). The shim name `cap` in `~/.cap/bin` (`crates/cli-install/src/lib.rs:19-31`) would collide with a real Cap install (MAN-08). `cap-cli` stays callable by absolute path. | MAN-08; avoids changing `crates/cli-install`. |

| D10 | `/docs/` is gitignored (`.gitignore:72`); only force-added files under `docs/` are tracked | The first commit that touches `docs/` changes line 72 from `/docs/` to `/docs/*` (git cannot re-include files under an excluded directory) and adds below it `!/docs/loom/`, `!/docs/CAP-README.md`, `!/docs/assets/`, so specs, run reports, `docs/CAP-README.md` and `docs/assets/*` are committed normally. Until then use `git add -f`. This spec file itself is currently untracked **and ignored**. | `git check-ignore -v docs/loom/specs/cli-ci.md` → `.gitignore:72:/docs/` (in the "SEO agent state" block). |
| D11 | Repo rules in `AGENTS.md` | (a) No code comments except for non-obvious context (`AGENTS.md:8`): the appendix drafts carry header comments for reviewers; strip all but the "Actions is disabled" note and the shellcheck directive when committing. (b) "Never start additional … Docker services" (`AGENTS.md:10`): `loom-ci-local.sh` therefore defaults to `MONGODB_TEST_URI` (the owner's already-running Docker Mongo) or `mongodb-memory-server`, and only starts its own container with an explicit `--mongo docker` (section 5.4). (c) JS/TS: Biome style, tab indent, double quotes (`AGENTS.md:68`); run `bun run lint` on new `scripts/loom-*.mjs`. | `AGENTS.md` (required reading via `CLAUDE.md`). |

Cross-spec dependencies (other scouts/specs own these; this spec only states the contract it needs):
- W9/W11 YouTube + upload spec (**resolved by GAPS G10**): W9–W14 build the core inside
  `apps/desktop-gpui/src/youtube/`, `team_api.rs` and `transcription/share_text.rs` under the "core file" rules of
  desktop-b.md 14.6 (no gpui/store/auth/tr/ffmpeg; Rust 1.88-compatible; desktop-only things injected through
  `JobDeps`). **W19's first commit moves those core files verbatim into `crates/loom-core`** (with their tests:
  DT-06…DT-17, DSK-07…DSK-16 then run as `cargo test --locked -p loom-core`), makes the desktop depend on it, and
  only then reroutes `apps/cli`. The module names in section 1.4 below are the post-move names.
- W5/W6 (A1/A2/A4/A5): `APP_ID`, product name, `mainBinaryName`, `createUpdaterArtifacts: false`. The release
  job depends on `createUpdaterArtifacts` being `false` (`apps/desktop-gpui/tauri.conf.json:21`), otherwise
  `tauri bundle` needs `TAURI_SIGNING_PRIVATE_KEY`, which we do not have.
- W2/W4b server spec: `loom-server/package.json` scripts `lint`, `typecheck`, `test`, `test:e2e`, `test:docker`;
  Playwright config at `loom-server/playwright.config.ts` honours `MONGODB_TEST_URI` (section 5.4) and `LOOM_LINKS=1`.
- W13 F1: the transcript **text extraction** (not Whisper itself) should live in `loom-core::transcript` so
  the CLI can send the transcript too.

---

## 1. The bundled CLI today (facts, with citations)

### 1.1 Crate, binary and how it gets into the app

- Crate `apps/cli`, package **`cap`**, version `0.6.3` (`apps/cli/Cargo.toml:1-4`), edition 2024, member of the
  root workspace (`Cargo.toml:3-7`, `members = ["apps/cli", "crates/*", ...]`). Binary name `cap`
  (clap `name = "cap"`, `apps/cli/src/main.rs:149-159`). Uses `keyring = "4.1.5"` (`apps/cli/Cargo.toml:37`),
  `reqwest 0.12.24` with default features (`:28`), `cap-cli-install` (`:20`).
- Build into a sidecar:
  - `scripts/build-desktop-binaries.sh:42-43` runs `cargo build --release -p cap --target $TARGET` in the
    **root** workspace and copies `target/$TARGET/release/cap` to
    `apps/desktop-gpui/binaries/cap-cli-$TARGET` **and** `cap-exporter-$TARGET`.
  - `scripts/build-desktop-binaries.mjs:52-68` is the cached variant (same outputs, skips if up to date;
    watch paths include `apps/cli` and `crates/cli-install`).
  - Tauri bundles it via `"externalBin": ["binaries/cap-muxer", "binaries/cap-cli"]`
    (`apps/desktop-gpui/tauri.conf.json:25`) → `<App>.app/Contents/MacOS/cap-cli`, `cap-cli.exe` next to the
    main exe on Windows. `scripts/bundle-gpui.test.mjs:93-99` asserts exactly `["cap-muxer","cap-cli"]`.
  - `scripts/bundle-gpui.mjs` does **not** build sidecars; the release pipeline runs
    `./scripts/build-desktop-binaries.sh <target>` first (`desktop-release.yml:339-344`), then
    `node scripts/bundle-gpui.mjs <target> --bundles app,dmg` (`:381-394`).
  - Version: `scripts/sync-desktop-versions.mjs:43-58` copies `apps/desktop-gpui/Cargo.toml` `[package].version`
    into `apps/cli/Cargo.toml` (run by `scripts/build-gpui-binary.sh:46`). `cap-cli --version` prints
    `cap <version>` (clap `version`).
  - The desktop app itself calls the sidecar for self-test diagnostics (`apps/desktop-gpui/src/diagnostics.rs:100-190`).
  - Windows installer hook kills `cap-cli.exe mcp serve` processes on upgrade
    (`apps/desktop-gpui/packaging/windows/installer-hooks.nsh:15-16`).

### 1.2 Commands (from `Commands`, `apps/cli/src/main.rs:191-247`)

Local, keep for E2E: `record start|stop|status` (`record.rs`, `RecordParams` at `record.rs:38-65`: `--screen/--window`,
`--mode studio|instant`, `--camera`, `--mic`, `--system-audio`, `--path`, `--fps`, `--duration`; `--detach`;
NDJSON events `started{recordingId,pid,path}`, `stopped{path,recordingMetaExists}`, `error{error}` at
`record.rs:1298-1311`), `export` (`export.rs:56-90`, NDJSON `Progress`/`Completed`/`Error`), `targets [screens|windows|cameras|mics]`
(`main.rs:714-740`; JSON `{screens,windows,cameras}` per `tests/cli.rs:309-317`), `screenshot`, `project inspect|validate|config`,
`recordings list`, `doctor`, `version` (`doctor.rs:507-531`), `guide`, `automations list`, `completions`, `selftest`.

Talk to a Cap server (`credentials::server_url()`): `upload`, `auth status|login|logout`, `caps`, `account`,
`organizations`, `library`, `notifications`, `analytics`, `developers`, `jobs`, `mcp`, `agents`.
Self-update: `update` (`update.rs`).

### 1.3 Every cap.so / Cap-identity default in `apps/cli` (B4 must handle each)

| Where | What | B4 change |
|---|---|---|
| `credentials.rs:17` | `pub const DEFAULT_SERVER: &str = "https://cap.so";` used by `server_url()` (`:131-137`) and `status()` (`:695-700`) | Replace with `loom_core::config::default_server_url()` (compile-time `LOOM_SERVER_URL`, fallback `http://localhost:8080`). Keep `CAP_SERVER_URL` env override **and** add `LOOM_SERVER_URL` (runtime) as the preferred name. |
| `credentials.rs:22`, `automation.rs:17`, `recordings.rs:14` | `so.cap.desktop` / `.dev` bundle ids used to find the desktop store (`load_desktop_store`, `credentials.rs:40-52`) and recordings | Use `loom_core::config::APP_ID` (`com.cosmoxyn.loom`) and its dev variant (whatever A2 defines). Also honour `CAP_GPUI_APP_DATA_DIR` the way `apps/desktop-gpui/src/store.rs:163-167` does, so tests can isolate. |
| `credentials.rs:18` | keyring service `so.cap.cli` for Cap agent tokens | Rename to `com.cosmoxyn.loom.cli` so it never reads/writes a real Cap install's item. |
| `update.rs:10-26, 108-121` | `cap update` downloads `https://cap.so/install-cli.sh` / `.ps1` and force-reinstalls Cap Desktop | Replace `update::run` body: JSON `{"started":false,"completed":false,"releasesUrl":"<RELEASES_URL>","message":"Download the new installer from the releases page"}`; text mode prints the URL and calls `open::that(url)` (crate `open` already a dependency, `Cargo.toml:38`). Keep the `UpdateReport` field names that exist (`started`,`completed`) and replace `installer` with `releasesUrl`. |
| `main.rs:127-147` (`AGENT_HELP`), `guide.rs:118-121`, `README.md:9-10,40-52` | text that names cap.so and the install-cli scripts | Reword to "Cosmoxyn Loom server" / releases page. `tests/cli.rs:176-204` only checks command names, so wording is free. |
| `agent_auth.rs:273` and the cloud commands (`caps`, `account`, `organizations`, `library`, `notifications`, `analytics`, `developers`, `jobs`, `mcp`, `agents`, `auth login/logout`) | call `/api/v1/...` on the server | Keep compiled (their tests run against local mocks, e.g. `tests/cli.rs:47`, `:1636-1652`), but with `DEFAULT_SERVER` changed they can never reach cap.so. Optional, low priority: mark them `#[command(hide = true)]` — **not** possible without breaking `help_succeeds_and_lists_commands` (`tests/cli.rs:176-204`), so leave visible in v1 and note in the run report. |
| `caps.rs:1919-1924`, `credentials.rs:759-770` | cap.so in unit-test strings only | Leave (tests only; W7's grep rule allows tests). |

`apps/web/app/install-cli.{sh,ps1,cmd}/route.ts` (served by cap.so; `install-cli.sh/route.ts:149-150,214` download
Cap from `https://cap.so/download/...`) are web-app routes, not shipped: **do not edit**. B4's "remove the
install-cli scripts' download of Cap" is satisfied by the `update.rs` change, because that is the only place
the shipped binary fetches those scripts.

### 1.4 How `cap upload` works today and what replaces it

Today (`apps/cli/src/upload.rs`):
- `UploadArgs` (`:12-27`): `file`, `--name`, `--video-id`, `--export`, `--format`.
- `run_inner` (`:116-193`): resolves an MP4 (`resolve_upload_file`, `:195-233`; `.cap` → `RecordingMeta::output_path()`,
  `--export` → `export::export_project_default`), probes it (`probe_video_meta`, `:373-428`), then either the
  agent API (`upload_file_with_agent`, `:298-336`, `POST /uploads`) or the legacy desktop flow
  (`create_video` `GET /api/desktop/video/create` `:430-480` → `presign_put` `POST /api/upload/signed` `:482-529`
  → `upload_file` S3 PUT `:531-561`), link `"{server}/s/{video_id}"` (`:155`). Then
  `automation::run_upload_completed` (`:181`, defined `automation.rs:613`). Output
  `{"type":"uploaded","id","link"}` (`:29-33`, `:184-190`).
- `upload_video_path` (`:236-271`) is the same flow for automation rules (`automation.rs:211`).

New flow (B4). All network logic comes from `crates/loom-core`; `upload.rs` only parses args and prints.

```
cap upload <file.mp4 | project.cap> [--name <title>] [--export] [--progress] [--json]
  1. path   = resolve_upload_file()                  (keep :195-233 unchanged)
  2. meta   = probe_video_meta(path)                 (keep :373-428)
     if meta.duration_in_secs < 1.0 → error "Recording is too short to share" (DSK-02)
  3. creds  = credentials::resolve()                 (our API key: LOOM_API_KEY / CAP_API_KEY env, else the
                                                      desktop store auth.secret.api_key, credentials.rs:440-475)
  4. tokens = loom_core::youtube::TokenSource::for_cli(APP_ID)
                 (keychain refresh token written by the app; test override under feature, section 2.3)
  5. outcome = loom_core::share::upload_and_record(ShareRequest {
                 video_path, project_dir: Option<&Path>, title, duration_secs: meta.duration_in_secs,
                 transcript: project_dir.and_then(loom_core::transcript::share_transcript_for_project),
                 server_url: creds.server, api_key: creds.api_key, tokens,
                 progress: if --progress { Some(ndjson_progress) } else { None } }).await
       - resumable upload (same code as Share), state in <project>/loom-upload.json (D6 format),
         exclusive lock on that file so the app and the CLI never upload the same project at once;
       - POST /api/videos once (record status kept pending and retried on the next run, as DT-17);
       - writes the watch link to the recording's sharing metadata (same as the app, D6).
  6. automation::run_upload_completed(project, &outcome.watch_url, &outcome.watch_id)  (keep)
  7. print  JSON: {"type":"uploaded","id":"<watchId>","link":"https://<server>/v/<watchId>",
                   "youtubeVideoId":"<11 chars>","recordStatus":"saved"|"pending"}
            text: the watch link only
```

Error mapping (stderr `error: <msg>`, JSON `{"error": "<msg>"}`, exit 1; keep `UploadArgs::run`, `:103-114`):

| Condition | Message |
|---|---|
| no API key | `Not signed in to Cosmoxyn Loom. Open the app and click Sign in.` |
| no YouTube refresh token / revoked (`invalid_grant`) | `YouTube is not connected. Open Cosmoxyn Loom → Settings → YouTube → Connect.` |
| keychain access denied (macOS) | `Allow Cosmoxyn Loom to use the keychain, then try again.` (DSK-17 text) |
| 403 `quotaExceeded` / `uploadLimitExceeded` | `YouTube daily limit reached. Try again tomorrow.` (no retry, DSK-11) |
| bare `.mp4` | allowed; resume state only lives in memory (no project folder). |

Removed/changed: `--video-id` → error `--video-id is not supported in Cosmoxyn Loom`; delete
`prefer_agent_upload*`, `AgentUploadTarget`, `agent_upload_payload`, `upload_file_with_agent`,
`upload_agent_target`, `create_video`, `presign_put`, `upload_file` and their tests (`upload.rs:563-699`, all
Cap-cloud upload tests; none are in `ci.yml`'s regression list). Record the removed test names in the run
report (brief rule). `upload_video_path` (`:236-271`) keeps its signature and calls the same
`loom_core::share::upload_and_record`, returning the watch link.

Minimum `crates/loom-core` surface the CLI needs (the W9/W11 spec owns the internals):

```rust
// crates/loom-core/Cargo.toml: package "loom-core", edition 2024, [lints] workspace = true,
//   deps: reqwest 0.12 (default-features = false, ["json","stream","rustls-tls"]), serde, serde_json,
//   tokio, sha2, base64, rand, url, thiserror, keyring = "4.1.5" (same major/backends as apps/cli:37),
//   fs2 (file lock), getrandom, bytes, flume, chrono, cap-project (path; the only cap-* crate allowed, GAPS G10). No gpui, no other cap-* crates. Do NOT depend on workspace-hack (it must also build
//   inside the apps/desktop-gpui workspace).
//   [features] test-endpoints = []
pub mod config {
    pub const APP_ID: &str = "com.cosmoxyn.loom";
    pub const KEYCHAIN_SERVICE: &str = "com.cosmoxyn.loom.youtube"; // GAPS G11: same item the app writes (desktop-b 5.1)
    pub const KEYCHAIN_YOUTUBE_ACCOUNT: &str = "refresh_token";
    pub fn default_server_url() -> &'static str;               // option_env!("LOOM_SERVER_URL")
    pub fn releases_url() -> &'static str;                     // option_env!("LOOM_RELEASES_URL"),
                                                               // default https://github.com/<owner>/<repo>/releases/latest
    pub struct GoogleEndpoints { pub token_url: String, pub api_base: String, pub upload_base: String }
    impl GoogleEndpoints { pub fn production() -> Self; #[cfg(feature = "test-endpoints")] pub fn from_test_env() -> Option<Self>; }
}
pub mod youtube { pub struct TokenSource; pub async fn refresh(...); pub async fn resumable_upload(...); }
pub mod upload_state { /* loom-upload.json read/write + exclusive lock */ }
pub mod server { /* POST /api/videos with the desktop-b 7.1 NewVideo body; parses server VideoJson: watch_id = json.id, watch_url = json.watchUrl */ }
pub mod transcript { /* = desktop-b share_text.rs moved here: share_transcript_for_project(&Path) -> Option<ShareTranscript> (segments) */ }
pub mod share { pub struct ShareRequest<'a>; pub struct ShareOutcome { pub watch_id: String, pub watch_url: String,
                pub youtube_video_id: String, pub record_saved: bool }; pub async fn upload_and_record(..) -> Result<ShareOutcome, ShareError>; }
```

Wiring:
- `apps/cli/Cargo.toml`: `loom-core = { path = "../../crates/loom-core" }` and
  `[features] loom-test-endpoints = ["loom-core/test-endpoints"]`.
- `apps/desktop-gpui/Cargo.toml`: `loom-core = { path = "../../crates/loom-core" }` (same pattern as
  `cap-cli-install`, `:28`). Commit **both** `Cargo.lock` files (root and `apps/desktop-gpui/Cargo.lock`);
  every CI command uses `--locked`.
- `crates/*` is globbed into the root workspace (`Cargo.toml:5`), so `cargo test --locked -p loom-core` works
  from the root. `cargo clippy --workspace --all-features` (`ci.yml:292`) will compile `test-endpoints`; that is fine.
- Root `.config/hakari.toml` manages `workspace-hack`. If `cargo hakari verify` complains about the new
  crate, run `cargo hakari generate` and commit, or add `loom-core` to hakari's `traversal-excludes`.

### 1.5 Keychain caveat (macOS) — must be tested on the build Mac

The app stores the YouTube refresh token with `keyring` under `KEYCHAIN_SERVICE`. On macOS a generic-password
item's access list trusts the creating executable. `cap-cli` is a different executable (different code
identifier), so the first `cap-cli upload` will show "cap-cli wants to use … in your keychain" (Allow /
Always Allow). With the steady self-signed identity, "Always Allow" should survive updates; with ad-hoc
builds it will not. This is acceptable for v1 (the CLI is an automation handle; teammates use Share). Windows
Credential Manager has no per-app ACL. Tests never touch the real keychain (section 2.3). If the prompt is
unacceptable, the fallback is to have `cap-cli upload` hand the job to the running app via the deep link
`cosmoxyn-loom://share?path=…` — **not** in v1 scope; note in run report if hit.

---

## 2. W19 — B4 implementation plan, mock setting, E2E script, LNK

### 2.1 Files to change (B4)

| File | Change |
|---|---|
| `crates/loom-core/**` (new) | as in 1.4 (shared with W9/W11) |
| `apps/cli/Cargo.toml` | add `loom-core` dep and `loom-test-endpoints` feature |
| `apps/cli/src/upload.rs` | rewrite `run_inner` and `upload_video_path` per 1.4; delete Cap-cloud helpers + tests |
| `apps/cli/src/credentials.rs` | `DEFAULT_SERVER` → `loom_core::config::default_server_url()`; `LOOM_SERVER_URL`/`LOOM_API_KEY` env (keep `CAP_*` as aliases); `DESKTOP_BUNDLE_IDS` → Loom ids; `AGENT_KEYRING_SERVICE` rename; `CAP_GPUI_APP_DATA_DIR` support in `load_desktop_store` |
| `apps/cli/src/automation.rs:17`, `apps/cli/src/recordings.rs:14` | Loom bundle ids |
| `apps/cli/src/update.rs` | releases page instead of download (1.3) |
| `apps/cli/src/main.rs:127-147`, `apps/cli/src/guide.rs:118-121`, `apps/cli/README.md` | wording |
| `apps/desktop-gpui/src/settings_window.rs:90-121` | hide `Page::Cli` (D9) — coordinate with the W7 B2 change that hides License/Integrations/Feedback/Changelog in the same `Page::ALL` list |

Do not rename the sidecar: it stays `cap-cli` (07 step 4 and the checklist call it by that name).

### 2.2 Tests for B4 (Rust)

In `apps/cli` (run as `cargo test --locked -p cap`):
- `upload::tests::short_recording_is_refused` — 0.5 s probe meta → error text (DSK-02).
- `upload::tests::video_id_flag_is_rejected`.
- `credentials::tests::default_server_is_never_cap_so` — `assert!(!DEFAULT_SERVER_URL.contains("cap.so"))`.
- `update::tests::update_reports_releases_url_without_downloading` — JSON has `releasesUrl`, never `cap.so`.
- `tests/cli.rs::upload_against_mock_youtube_prints_watch_link` (only with `--features loom-test-endpoints`;
  gate the test with `#[cfg(feature = "loom-test-endpoints")]`): spawn an in-process mock (tokio
  `TcpListener`, the pattern of `upload.rs:604-666`) that serves the YouTube resumable endpoints and
  `POST /api/videos`; run the `cap` binary with the test env; assert stdout JSON `link` ends with `/v/<watchId>`
  and contains no `youtu`.
- Existing upload error test `tests/cli.rs:1473` (`upload_missing_file_emits_json_error`) must still pass.

In `crates/loom-core` (`cargo test --locked -p loom-core`): DSK-07 … DSK-16 and DT-10 … DT-17 live here
(owned by the W11 spec) so both binaries are covered by one test suite. `apps/desktop-gpui` keeps its UI-level
tests (`cargo +1.95.0 test ... --bin cap-gpui youtube`).

### 2.3 Test-only mock-YouTube setting

"A build setting points it at a mock YouTube server" (06, CLI section) is implemented as a **Cargo feature**,
so release binaries cannot be redirected:

- `loom-core` feature `test-endpoints`; `apps/cli` feature `loom-test-endpoints`; optionally
  `apps/desktop-gpui` feature `loom-test-endpoints` for manual app runs against mocks.
- Only when compiled with the feature, `GoogleEndpoints::from_test_env()` reads:
  - `LOOM_TEST_YOUTUBE_API_BASE` — replaces `https://www.googleapis.com` for `/youtube/v3/*` and `/upload/youtube/v3/*`;
  - `LOOM_TEST_GOOGLE_TOKEN_URL` — replaces `https://oauth2.googleapis.com/token`;
  - `LOOM_TEST_YOUTUBE_ACCESS_TOKEN` — use this bearer token and skip the keychain (or
    `LOOM_TEST_YOUTUBE_REFRESH_TOKEN` to exercise the refresh path against the mock token URL).
  - Each URL must be `http://127.0.0.1:<port>` or `http://localhost:<port>`; anything else is an error.
- Rust unit/integration tests do not use env at all: they construct `GoogleEndpoints { .. }` with the mock's
  address (no global state, tests can run in parallel).
- Release guard: the release smoke step fails if the string `LOOM_TEST_YOUTUBE_API_BASE` appears in any
  shipped binary (`scripts/loom-smoke-cli.mjs`, section 4.5). Unit test in loom-core:
  `#[cfg(not(feature = "test-endpoints"))] fn production_endpoints_are_google()`.

Build the test CLI with: `cargo build --locked -p cap --features loom-test-endpoints` → `target/debug/cap`.

### 2.4 `scripts/loom-e2e-desktop.mjs` (DSK-01 … DSK-06, DSK-18)

Node 22 ESM, no dependencies. Runs on the build Mac (needs Screen Recording permission for the terminal —
human step) and on the Windows PC.

```
node scripts/loom-e2e-desktop.mjs [--cli <path>] [--test-cli <path>] [--json] [--out <file>] [--only DSK-01,...]
  --cli       default: /Applications/Cosmoxyn Loom.app/Contents/MacOS/cap-cli (mac),
              %LOCALAPPDATA%\Programs\Cosmoxyn Loom\cap-cli.exe (win), else target/debug/cap
  --test-cli  binary built with --features loom-test-endpoints (upload cases); default target/debug/cap
```

| Case | Commands (all with `--json`) | Pass when |
|---|---|---|
| DSK-01 | `targets --json` → primary screen id; `record start --screen <id> --duration 10 --path <tmp>/dsk01.cap`; `project validate <p>`; `export <p> --output <tmp>/dsk01.mp4` | NDJSON has `started` then `stopped` with `recordingMetaExists:true`; validate `valid`; export emits `Completed`; mp4 size > 0; `project inspect` duration 9–11 s |
| DSK-02 | `record start ... --duration 0.5`; then `upload <p> --export` with `--test-cli` | record exits 0 with a valid tiny project **or** a JSON `error`; upload exits 1 with `Recording is too short to share`; no crash (exit code not >= 128) |
| DSK-03 | interactive: prompt operator to unplug the mic during `record start --mic <name> --duration 20` | manual confirm; recording finishes; stderr has a mic warning |
| DSK-04 | `--long` flag only: `record ... --duration 3600` then export | export `Completed`; duration ≈ 3600 s |
| DSK-05 | macOS only, `--disk` flag: `hdiutil create -size 700m -fs APFS -volname LoomDisk <tmp>/d.dmg`, attach, fill to < 500 MB free, export into it | JSON `error` mentioning disk space; no `.mp4` left in the volume. If Cap's export has no free-space check, this case reports `KNOWN-GAP` (not PASS) and the run report says so |
| DSK-06 | fixture projects under `scripts/fixtures/loom-transcripts/` (silence, English, Hindi, none) → `upload --export` against the mock with `--test-cli` | mock `POST /api/videos` body has no transcript field (silence: no line survives), `transcriptSegments` with English text, `transcriptSegments` with Hindi text, no transcript field (no captions); never a `transcript` field (GAPS G32); upload succeeds in all four |
| DSK-18 | Windows only: copy a fixture project into `%TEMP%\Réka\` and run export + mock upload | both succeed |
| CLI-UP | `--test-cli upload <p> --export` against `scripts/loom-mock-youtube.mjs` + mock server | JSON `link` = `http://127.0.0.1:<port>/v/<id>`; mock saw `uploadType=resumable`, `privacyStatus:"unlisted"` |

`scripts/loom-mock-youtube.mjs` (exported `startMockYouTube()` and CLI entry): plain `node:http` server with
`POST /upload/youtube/v3/videos?uploadType=resumable` → `200` + `Location: <base>/upload/session/<id>`;
`PUT /upload/session/<id>` honouring `Content-Range` (`308` + `Range: bytes=0-N` until complete, then `200`
`{"id":"<11 chars>"}`); `GET /youtube/v3/channels?mine=true`; `POST /token`; and a minimal
`POST /api/videos` → `201` with server.md `VideoJson` (`{"id":"<16 chars>","watchUrl":"<base>/v/<id>","youtubeVideoId":…,"title":…,"durationSec":…,"owner":{…},"isOwner":true,"hasTranscript":…,"commentCount":0,"recordedAt":…,"createdAt":…,"updatedAt":…}`; GAPS G15) with a fixed bearer key, and it validates the body like the real server (requires `link`, integer `durationSec`, rejects `transcript` + `transcriptSegments` together). Output:
one JSON object `{cases:[{id,status:"PASS"|"FAIL"|"SKIP"|"KNOWN-GAP",ms,detail}]}`; exit 1 on any FAIL.

Note: the CLI has no transcription command (Whisper runs only in `apps/desktop-gpui/src/transcription.rs`),
so DSK-06 checks transcript **text handling and upload**, not on-device transcription. Write that in the
run report.

### 2.5 LNK workflow

`.github/workflows/loom-links.yml` (Appendix B; linted, not run). Local equivalent:
`LOOM_TEST_VIDEO_ID=<id> scripts/loom-ci-local.sh --only links` → `cd loom-server && LOOM_LINKS=1 npx playwright test links`. Test content: section 2.6.

### 2.6 `loom-server/e2e/links.spec.ts` — LNK-01 … LNK-08 (added by GAPS G23; W19)

Read-only checks of public pages. No Mongo, fake Google or server (server.md global setup returns early when
`LOOM_LINKS=1`). Inputs (env; never secrets): `LOOM_TEST_VIDEO_ID` (required, 11 chars), `LOOM_TEST_VIDEO_TITLE`
(optional, for LNK-02), `LOOM_REPO` (default `priya-p-tech/cosmoxyn-loom`, owner to confirm), `LOOM_BRANCH`
(default `loom`), `LOOM_WATCH_URL` (optional, a real `https://<render>/v/<id>` link, for LNK-08), `GITHUB_TOKEN`
(optional, only raises the API rate limit; sent as `Authorization: Bearer` to `api.github.com` only). Each test
uses `test.setTimeout(120_000)`; LNK-04 uses `600_000`. A missing optional input makes that test `test.skip(...)`
with the reason, never a pass.

| ID | Implementation | Pass when |
|---|---|---|
| LNK-01 | New context (signed out), `page.goto("https://youtu.be/" + id)`. If redirected to `consent.youtube.com`, click the button whose name matches `/Accept all|Reject all/` and wait for `youtube.com/watch`. Wait for `#movie_player` (30 s). | `#movie_player` visible and page text matches neither `/Video unavailable/` nor `/Private video/` |
| LNK-02 | `request.get("https://www.youtube.com/oembed?format=json&url=" + encodeURIComponent("https://youtu.be/" + id))` | 200 and, if `LOOM_TEST_VIDEO_TITLE` is set, `json.title === it`. 401/403/404 → `test.skip("oEmbed refused for Unlisted; LNK-01 counts")` (06 allows this) |
| LNK-03 | `GET https://api.github.com/repos/${LOOM_REPO}/releases/latest` (`Accept: application/vnd.github+json`). `version = tag_name.replace(/^loom-v/, "")`. | `name === "Cosmoxyn Loom " + version`; `assets.map(a => a.name).sort()` equals the 8 names from `loom-package-release.mjs` (`Cosmoxyn-Loom-${v}-mac-apple-silicon.dmg`, `-mac-intel.dmg`, `-windows-x64-setup.exe`, `-mac-apple-silicon.zip`, `-mac-intel.zip`, `-windows-x64.zip`, `-all-platforms.zip`, `SHA256SUMS.txt`) |
| LNK-04 | Download `SHA256SUMS.txt` and every other asset (`browser_download_url`, follow redirects) with `fetch` streamed through `crypto.createHash("sha256")` | every line `<hex>  <name>` matches the asset's digest, and every non-SHA256SUMS asset has a line |
| LNK-05 | Release `body` from LNK-03 | headings appear in this order: `# Cosmoxyn Loom ${v}`, (`## Highlights` optional), `## New`, `## Improved`, `## Fixed`, `## Known issues`, `## Download`, `## Install or update`, `## Checksums`; no match for `/TODO|TBD|XXX|<placeholder>/i` (same rule as `loom-release-notes.mjs --check`) |
| LNK-06 | `GET https://raw.githubusercontent.com/${LOOM_REPO}/${LOOM_BRANCH}/README.md` and `/INSTALL.md`; extract Markdown links `](url)` and `href="url"`; skip `#anchors` and `mailto:`; resolve relative links to `https://github.com/${LOOM_REPO}/blob/${LOOM_BRANCH}/<path>`; `request.head` each (fall back to `get` on 405), max 4 in parallel | every status < 400; every link whose text contains "Download" points at `.../releases/latest` |
| LNK-07 | Find the README badge URL matching `img.shields.io/github/v/release/`; `GET` it (SVG text) | SVG text contains `v${version}` or `${version}` from LNK-03 |
| LNK-08 (new, 29 Nov scope) | Only if `LOOM_WATCH_URL` is set: new signed-out context, `page.goto(LOOM_WATCH_URL)` (Render may take ~60 s to wake: timeout 120 s) | 200; page shows the "Sign in with Google" button; HTML contains neither `youtube.com/embed` nor the string `LOOM_TEST_VIDEO_ID`'s value; `<meta property="og:title">` is `Cosmoxyn Loom: sign in to watch` |

`.github/workflows/loom-links.yml` passes `LOOM_TEST_VIDEO_ID`, `LOOM_TEST_VIDEO_TITLE`, `LOOM_REPO`
(`${{ github.repository }}`), `LOOM_WATCH_URL` from repo variables and `GITHUB_TOKEN` from `secrets.GITHUB_TOKEN`.
07 step 10 ("after publishing, run LNK-01…LNK-07") runs it locally: `scripts/loom-ci-local.sh --only links`.

---

## 3. H2 — classification of every workflow in `.github/workflows/` (32 files)

Mechanics:
- **keep**: leave the file unmodified in `.github/workflows/`. It tests code `apps/desktop-gpui` depends on.
  (Nothing runs while Actions is disabled; its commands are mirrored in `scripts/loom-ci-local.sh` where they
  apply to macOS.) If Actions is ever re-enabled, these still need runner changes (Blacksmith labels are paid).
- **disable**: `git mv .github/workflows/<f> .github/upstream-workflows/<f>` (GitHub only runs files directly in
  `.github/workflows/`; actionlint only scans that folder). Add `.github/upstream-workflows/README.md`
  ("Cap workflows kept for reference; not run by GitHub; do not move back without review").
  Git rename detection keeps upstream merges workable.
- **delete**: `git rm`. Publishes, deploys or tests products we never build. On an upstream merge a
  modify/delete conflict on these is resolved with `git rm <file>` again.

| File | Trigger / runners / secrets (today) | Class | Reason |
|---|---|---|---|
| `ci.yml` | push main, PR; Blacksmith + `macos-26`; no secrets | keep | Its `rust-tests` (`:309-357`), `clippy` (`:250-292`) and `build-gpui` (`:360-452`) jobs are Cap's regression suite for the CLI and `apps/desktop-gpui` (DT-21). Web/iOS jobs are inert. |
| `engine-verify.yml` | PR, merge_group, nightly cron, push; Blacksmith; `vars.ENGINE_VERIFY_*` | keep | Recording engine (`crates/recording`, `crates/verify`) used by the app |
| `engine-verify-os.yml` | `workflow_call` from engine-verify | keep | reusable part of the above |
| `engine-verify-label.yml` | PR labeled `verify-full` | keep | calls engine-verify |
| `verify-crash.yml` | push `ci/fixproof-crash*`, dispatch | keep | engine crash-safety suite |
| `verify-recording.yml` | dispatch; Blacksmith + `windows-2022` | keep | real-capture recording verification |
| `sync-tests.yml` | nightly cron, PR on recording/encoder crates | keep | A/V sync of the recording/export crates |
| `glass-probe.yml` | PR on `apps/desktop-gpui/glass/**` | keep | tests `apps/desktop-gpui` |
| `picker-smoke.yml` | PR on `apps/desktop-gpui/src/*picker*` etc. | keep | tests `apps/desktop-gpui` |
| `windows-targets.yml` | PR on `crates/scap-targets`, `apps/cli/src/targets.rs`, `record.rs` | keep | CLI `targets`/`record` on Windows (our E2E handle) |
| `windows-recording-encoder.yml` | PR/push on `crates/enc-ffmpeg` | keep | Windows encoder used by the app |
| `desktop-release.yml` | `workflow_call`; Apple notarization, CrabNebula, SignPath, Tauri updater key, Discord | disable | Needs Cap's secrets and publishes to CrabNebula; kept as the reference `loom-release.yml` was derived from |
| `instant-reliability.yml` | PR on upload/instant paths; Blacksmith | disable | Instant Mode hidden in v1 (D7); may return in v1.1 |
| `gpui-bench.yml` | PR on patches, push `gpui-perf/**` | disable | benchmarks, not tests |
| `gpui-app-bench.yml` | same | disable | benchmarks |
| `gpui-profile.yml` | push `gpui-profile/**` | disable | profiling |
| `perf-budget.yml` | every PR; Blacksmith macOS | disable | perf budget vs Cap main |
| `performance-regressions.yml` | weekly cron; checks out a fixture repo | disable | perf |
| `baseline-diff.yml` | `workflow_run` of engine verify on main, weekly cron | disable | compares against Cap's `scratch/prod-baseline` runs |
| `linux-desktop-reliability.yml` | PR on `apps/desktop-gpui/**`; Linux + docker | disable | Linux not shipped; Cap's test |
| `publish.yml` | dispatch → desktop-release (stable) | delete | publishes Cap |
| `publish-nightly.yml` | nightly cron → desktop-release | delete | publishes Cap nightlies |
| `promote-nightly.yml` | dispatch | delete | publishes Cap |
| `publish-chrome-extension.yml` | dispatch; `CHROME_*` secrets | delete | Chrome Web Store publish |
| `docker-build-web.yml` | dispatch; pushes images to GHCR | delete | deploys apps/web |
| `docker-build-media-server.yml` | push main, PR; pushes to GHCR | delete | deploys apps/media-server |
| `test-self-hosting.yml` | push/PR on docker-compose | delete | Cap self-hosting stack |
| `recording-reliability.yml` | PR on apps/web, media-server, database | delete | web/media-server |
| `database-profile-reliability.yml` | PR on `packages/database` | delete | web DB |
| `validate-migration-journal.yml` | PR on `packages/database/migrations` | delete | web DB |
| `status.yml` | PR on `apps/status` | delete | Cap status page |
| `arch-package.yml` | PR on Arch packaging | delete | Linux packaging |

New files: `loom-release.yml` (H1, Appendix A), `loom-ci.yml` and `loom-links.yml` (Appendix B).

### 3.3 actionlint configuration

Baseline today (`actionlint -no-color`, 1.7.12): 21 findings in 13 upstream files (11 `runner-label` for
`blacksmith-2vcpu-ubuntu-2404`, 10 shellcheck style/warnings). After H2 the kept set still has findings only in
`glass-probe.yml` (label + SC2155) and `picker-smoke.yml` (label + 2× SC2155). Change `.github/actionlint.yaml`
to (verified: 14 files → exit 0):

```yaml
self-hosted-runner:
  labels:
    - blacksmith-2vcpu-ubuntu-2404
    - blacksmith-8vcpu-ubuntu-2404
    - blacksmith-6vcpu-macos-15
    - blacksmith-6vcpu-macos-26
    - blacksmith-8vcpu-windows-2025
# Upstream Cap files kept unmodified (H2); Loom files get no ignores.
paths:
  .github/workflows/glass-probe.yml:
    ignore:
      - 'SC2155'
  .github/workflows/picker-smoke.yml:
    ignore:
      - 'SC2155'
```

Rule: `loom-*.yml` must lint clean with no `ignore` entries.

---

## 4. H1/W16/W20 — `loom-release.yml` and its scripts

The YAML (Appendix A) is a thin shell; all logic is in scripts that the local release path also runs.

**Superseded in part by D147 (14 Dec 2026):** the workflow is `workflow_dispatch` only (no `push: tags`), with a
`platforms` input (`windows` default, or `all`). With `windows` only `validate` and `build-windows` run and the
Windows files are uploaded as `loom-<version>-windows` for `loom-release-local.sh --windows-dir`. Appendix A shows
the original draft.

### 4.1 Jobs

| Job | Runner | What | Fails when |
|---|---|---|---|
| `validate` | `ubuntu-latest`, no secrets | checkout `refs/tags/$LOOM_TAG` (fetch-depth 0); `node scripts/loom-release-validate.mjs`; `node scripts/loom-release-notes.mjs --check` | tag not `^loom-v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$`; tag commit not an ancestor of `origin/loom` (`git merge-base --is-ancestor`); `apps/desktop-gpui/Cargo.toml` `[package].version` ≠ tag version; `apps/cli/Cargo.toml` version ≠ it; `Cargo.lock` / `apps/desktop-gpui/Cargo.lock` entries for `cap` / `cap-desktop-gpui` ≠ it; no dated `## [X.Y.Z] - YYYY-MM-DD` section in `CHANGELOG.md`; notes contain `TODO`, `TBD`, `XXX`, `<placeholder>` or an empty summary; a **published** release for the tag already exists. Outputs `version`, `sha`. |
| `build-macos` | `macos-latest` × matrix `{aarch64-apple-darwin, apple-silicon, arm64}`, `{x86_64-apple-darwin, intel, x86_64}` | check config + secrets; free disk; rustup 1.88.0 + 1.95.0 with target; Node 22; Bun 1.4.4; `bun install --frozen-lockfile`; rust-cache (both workspaces); temp keychain import; `node scripts/setup.js`; `./scripts/build-desktop-binaries.sh $TARGET`; `node scripts/bundle-gpui.mjs $TARGET --bundles app,dmg`; sign DMG; verify; smoke; package; upload artifact; always delete keychain | any of `LOOM_SERVER_URL`, `LOOM_GOOGLE_DESKTOP_CLIENT_ID`, `LOOM_GOOGLE_DESKTOP_CLIENT_SECRET`, `MACOS_SIGNING_IDENTITY`, `MACOS_SIGNING_CERT_P12`, `MACOS_SIGNING_CERT_PASSWORD` empty; identity not valid in the temp keychain; verify/smoke fails |
| `build-windows` | `windows-2022` (D149) | `git config --global core.longpaths true`; pagefile 16–24 GB (`al-cheb/configure-pagefile-action`, as `desktop-release.yml:370-376`); same toolchain/JS/cache; `setup.js`; sidecars; `bundle-gpui.mjs x86_64-pc-windows-msvc --bundles nsis` (unsigned, one step, no SignPath split); verify installer; silent-install smoke; package | config empty; installer missing files; smoke fails |
| `release` | `ubuntu-latest`, `permissions: contents: write` | download artifacts; `loom-release-notes.mjs`; `loom-package-release.mjs finalize`; `loom-publish-draft.mjs` | any of the 8 files missing; release already published |

Both Mac targets build on `macos-latest` (Apple Silicon), like Cap builds its Intel app on an arm runner
(`desktop-release.yml:203-208`); two matrix jobs instead of one sequential job because the standard runner's
~14 GB free disk cannot hold two release `target/` trees of `apps/desktop-gpui` (~6.4 GB each, 02 "Build machines").
No `macos-latest-xlarge` (always billed, 02).

Differences from `desktop-release.yml` (why each upstream step is dropped): no `draft` CrabNebula/Discord job
(`:47-190`); no Linux matrix entry (`:212-214`) and Linux verify/Arch steps (`:591-782`); no Apple notarization
(`:549-589`), API key file (`:240-242`), Developer ID checks (`:523-529`); no Tauri updater signing
(`:406-407`, `:895-918`) — requires `createUpdaterArtifacts: false`; no SignPath (`:442-478`, `:817-893`); no
CrabNebula uploads (`:975-1022`); no pigz/zopfli shrink (`:410-438`, it needs the updater key). Kept ideas:
sidecar build with stripped symbols (`:339-344`), pagefile (`:370-376`), single-asset location (`:940-971`),
installer content check (`:784-815`), bundle verification (`:489-547`, rewritten for a self-signed identity).

### 4.2 Signing (temporary keychain)

Exactly as Appendix A step "Import self-signed certificate into a temporary keychain":
`security create-keychain` (random password, masked with `::add-mask::`), `set-keychain-settings -lut 21600`,
`unlock-keychain`, decode `MACOS_SIGNING_CERT_P12` to `$RUNNER_TEMP/loom-signing.p12`, `security import … -T
/usr/bin/codesign -T /usr/bin/security`, extract the certificate PEM and
`sudo security add-trusted-cert -d -r trustRoot -p codeSign` (a self-signed root is otherwise "not trusted"
and `find-identity -v` does not list it), `set-key-partition-list -S apple-tool:,apple:,codesign:`, prepend
the keychain to the user search list, then require
`security find-identity -v -p codesigning "$keychain" | grep "\"$MACOS_SIGNING_IDENTITY\""`. The keychain
path goes to `$GITHUB_ENV` as `LOOM_KEYCHAIN`. Signing env for the build steps: `APPLE_SIGNING_IDENTITY` (read
by Tauri and by `scripts/setup.js:389-391,691-700` for the native-deps dylibs) and `APPLE_KEYCHAIN`. Cleanup
step `if: always()` deletes the keychain, the `.p12`/`.pem` files and resets the search list.

`scripts/loom-verify-macos-bundle.mjs --app <.app> --dmg <.dmg> --identity <name> --arch arm64|x86_64` must:
1. `codesign --verify --deep --strict --verbose=2 <app>` and `codesign --verify <dmg>`;
2. `codesign -dv --verbose=4` output has `Authority=<identity>` and `Identifier=` the `identifier` from
   `apps/desktop-gpui/tauri.conf.json` (read the file; do not hard-code, so W6's rename flows through);
3. `Contents/Info.plist` `CFBundleIdentifier` equals that identifier and `CFBundleExecutable` equals
   `mainBinaryName`;
4. executables `Contents/MacOS/<main>`, `cap-cli`, `cap-muxer` exist, are executable and each
   `codesign --verify --strict`; `cap-gpui` and `cap-exporter` are absent (as `desktop-release.yml:514-517,544-547`);
5. `lipo -archs` of every executable equals `--arch`;
6. print the `Authority`, `Identifier`, `TeamIdentifier`, `Timestamp`, `Runtime` lines to the log (07 step 3).
Do **not** run `spctl --assess` or `stapler` (they fail by design without notarization).

### 4.3 Smoke tests (07 step 4)

`scripts/loom-smoke-cli.mjs`:
- `--cli <path> --version X.Y.Z --arch arm64|x86_64` (macOS): if the binary's arch is runnable
  (`arm64` always; `x86_64` only when `arch -x86_64 /usr/bin/true` succeeds, i.e. Rosetta is present), run
  `cap-cli --version` → must equal `cap X.Y.Z`; `cap-cli targets --json` (60 s timeout) → JSON with arrays
  `screens`, `windows`, `cameras`. If Rosetta is absent, print `::notice::Intel build is smoke-tested by hand
  on the Intel Mac before Publish` and pass.
- `--windows-installer <exe> --version X.Y.Z`: run `<exe> /S` (Tauri NSIS, per-user install), find
  `cap-cli.exe` under `%LOCALAPPDATA%\Programs\<productName>\`, run the same two checks, then run the
  uninstaller `uninstall.exe /S`.
- Both: fail if any shipped binary contains the bytes `LOOM_TEST_YOUTUBE_API_BASE` (section 2.3) or
  `cdn.crabnebula.app`; report (do not fail) the count of `https://cap.so` occurrences in the job summary.

### 4.4 Packaging and standard names (07 "What every release contains")

`scripts/loom-package-release.mjs` subcommands (pure Node 22; shells out to `ditto` on macOS, `7z` on
Windows, `zip -X -j` on Linux):

- `mac --version V --arch apple-silicon|intel --app <.app> --dmg <.dmg> --out dist`:
  copy DMG → `dist/Cosmoxyn-Loom-V-mac-<arch>.dmg`; `ditto -c -k --keepParent <app> dist/Cosmoxyn-Loom-V-mac-<arch>.zip`;
  re-extract the zip with `ditto -x -k` into a temp dir and `codesign --verify --deep --strict` the result.
- `windows --version V --installer <exe> --install-txt packaging/loom/INSTALL.txt --out dist`:
  copy → `dist/Cosmoxyn-Loom-V-windows-x64-setup.exe`; zip `{setup.exe, INSTALL.txt}` →
  `dist/Cosmoxyn-Loom-V-windows-x64.zip`.
- `finalize --version V --dist dist --install-md INSTALL.md --notes dist/RELEASE_NOTES.md`:
  1. require exactly these six files: `-mac-apple-silicon.dmg`, `-mac-intel.dmg`, `-windows-x64-setup.exe`,
     `-mac-apple-silicon.zip`, `-mac-intel.zip`, `-windows-x64.zip`;
  2. write `SHA256SUMS.txt` lines `<sha256>  <name>` (two spaces, `shasum -a 256` format) for the six;
  3. `Cosmoxyn-Loom-V-all-platforms.zip` = the three installers + `INSTALL.md` + `RELEASE_NOTES.md` +
     that `SHA256SUMS.txt`;
  4. append the all-platforms zip's line to `SHA256SUMS.txt`, so the published file covers all seven files
     (the copy inside the zip covers the six it can know about; the checksum file cannot contain its own hash);
  5. end state: exactly the **eight** release files in `dist/` plus `RELEASE_NOTES.md` (body only, not attached).
- Unit tests `scripts/loom-package-release.test.mjs` (`node --test`): name mapping, missing-file errors,
  SHA256SUMS format and order, finalize ordering.

`packaging/loom/INSTALL.txt` (new, plain text, CRLF line endings): the Windows install steps from INSTALL.md
(Run anyway, sign in, connect YouTube).

### 4.5 Release notes (`scripts/loom-release-notes.mjs`, 07 "Release notes template")

**D146 (14 Dec 2026):** when `docs/releases/v<version>.md` exists it is the release text and the script appends only
Download, Checksums and the source link; the CHANGELOG template below is the fallback.

```
node scripts/loom-release-notes.mjs --version X.Y.Z [--tag loom-vX.Y.Z] [--repo owner/repo] [--out file] [--check]
```
- Reads `CHANGELOG.md`, section `## [X.Y.Z] - YYYY-MM-DD` up to the next `## `.
- Section format (W20, see 6.2): first paragraph line `Summary: <one sentence>`, optional `### Highlights`,
  then `### New`, `### Improved`, `### Fixed`, `### Known issues`.
- Output exactly the 07 template order: `# Cosmoxyn Loom X.Y.Z`, summary sentence, `## Highlights`
  (omitted if none), `## New`, `## Improved`, `## Fixed` (each `- None.` if empty), `## Known issues`
  (`- None.` if empty), `## Download` table with the four rows and computed file names, the "Not sure which
  Mac" line, `## Install or update` (Mac/Windows/Updating text verbatim from 07), `## Checksums`, and
  `**Full changelog:** https://github.com/<repo>/compare/<prev>...loom-vX.Y.Z` where `<prev>` is the highest
  `loom-v*` tag below X.Y.Z (`git tag --list 'loom-v*' --sort=-v:refname`); for the first release write
  `**Full changelog:** first release` and link the source tree (AGPL note, SEC-09).
- `--check` renders to memory and fails on: missing section, missing summary, `TODO|TBD|XXX|<[a-z ]+>`
  placeholders (LNK-05), unknown `###` headings.
- Unit tests `scripts/loom-release-notes.test.mjs` with a fixture CHANGELOG.

### 4.6 Draft release (`scripts/loom-publish-draft.mjs`)

Uses the `gh` CLI (preinstalled on runners; on the build Mac `gh auth status` must pass) — no third-party
release action:
1. `gh release view <tag> --json isDraft,assets` → if published: fail; if draft exists:
   `gh release upload <tag> <8 files> --clobber` + `gh release edit <tag> --title "Cosmoxyn Loom X.Y.Z"
   --notes-file RELEASE_NOTES.md --draft`; else
   `gh release create <tag> --draft --verify-tag --title "Cosmoxyn Loom X.Y.Z" --notes-file RELEASE_NOTES.md <8 files>`.
2. Re-read with `gh release view --json assets,name,isDraft`; require exactly the eight names, non-zero sizes,
   `isDraft: true`, title `Cosmoxyn Loom X.Y.Z`.
3. Append a markdown table `| File | Size (MB) |` to `--summary` (`$GITHUB_STEP_SUMMARY`, or stdout locally)
   (03 "job summary lists file names and sizes").

### 4.7 Pinned action SHAs (resolved 10 Dec 2026 with `git ls-remote --tags`; re-check before committing)

| Action | Tag | SHA |
|---|---|---|
| `actions/checkout` | v7.0.1 | `3d3c42e5aac5ba805825da76410c181273ba90b1` |
| `actions/setup-node` | v7.2.0 | `8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce` |
| `oven-sh/setup-bun` | v2.2.0 | `0c5077e51419868618aeaa5fe8019c62421857d6` (already used in `.github/actions/setup-js/action.yml`) |
| `Swatinem/rust-cache` | v2.9.3 | `d1527c8f67ef9af357290475d4af4b0fab8f12e0` (dereferenced annotated tag) |
| `actions/upload-artifact` | v4.6.2 | `ea165f8d65b6e75b540449e92b4886f43607fa02` (already used 14× in the repo) |
| `actions/download-artifact` | v4.3.0 | `d3f86a106a0bac45b974a628896c90dbdf5c8093` (pairs with upload v4) |
| `al-cheb/configure-pagefile-action` | v1.4 | `a3b6ebd6b634da88790d9c58d4b37a7f4a7b8708` (from `desktop-release.yml:372`) |

Rust is installed with `rustup` (preinstalled on hosted runners) rather than `dtolnay/rust-toolchain`; the
draft release uses `gh`, not `softprops/action-gh-release`. Verify a SHA with
`git ls-remote --tags https://github.com/<owner>/<action>.git | grep '<tag>'`.

### 4.8 Build-time configuration

| Name | Kind | Used by |
|---|---|---|
| `LOOM_SERVER_URL` | repo variable | compile-time default server (app A5 and `loom-core::config::default_server_url`) |
| `LOOM_GOOGLE_DESKTOP_CLIENT_ID` | repo variable | app D1 + loom-core token refresh |
| `LOOM_GOOGLE_DESKTOP_CLIENT_SECRET` | secret (public client) | same |
| `LOOM_RELEASES_URL` | optional variable | `loom-core::config::releases_url`; default `https://github.com/<owner>/<repo>/releases/latest` (origin today: `priya-p-tech/cosmoxyn-loom`) |
| `MACOS_SIGNING_IDENTITY` | variable, e.g. `Cosmoxyn Loom Self-Signed` | Tauri, setup.js, DMG signing |
| `MACOS_SIGNING_CERT_P12`, `MACOS_SIGNING_CERT_PASSWORD` | secrets | temp keychain |
| `LOOM_TEST_VIDEO_ID` | variable | LNK suite |

Locally the same names come from `.env.loom` (gitignored, `.gitignore:85`), loaded with `set -a; . .env.loom; set +a`
and never echoed.

---

## 5. CI-LOCAL — `scripts/loom-ci-local.sh`

Full draft in Appendix C (shellcheck-clean). Bash, macOS (build Mac, Apple Silicon); the same script is what
`loom-ci.yml` would call with `--ci`.

### 5.1 Interface

```
scripts/loom-ci-local.sh [--quick|--full] [--only a,b] [--skip a,b] [--mongo auto|docker|memory]
                         [--strict] [--fail-fast] [--install-missing] [--ci]
```
- default = all default steps below; `--quick` = `env secret-scan actionlint release-scripts server-lint
  server-typecheck server-test gpui-check`; `--full` = default + `clippy`. Opt-in only: `clippy`,
  `desktop-e2e` (needs Screen Recording permission), `links` (needs network + `LOOM_TEST_VIDEO_ID`).
- Exit 0 when no step FAILs. SKIP is allowed unless `--strict` (use `--strict` before tagging a release).
- Logs: `target/loom-ci/<UTC timestamp>/<NN>-<step>.log`; `summary.md` (paste into the run report),
  `summary.json`, `summary.tsv`. On FAIL the last 40 log lines are printed.
- Never runs `set -x`, never prints env; `.env.loom` is sourced silently only for steps that compile the app.

### 5.2 Steps and exact commands

| Step | Commands | SKIP when |
|---|---|---|
| `env` | `nvm use 22`; checks `node -v` = v22, `bun`, `cargo`, `rustup`, `git`, `actionlint` 1.7.x; toolchains `1.88.0` (+ `rustfmt`,`clippy`) and `1.95.0` present (`--install-missing` runs `rustup toolchain install 1.95.0 --profile minimal --component rustfmt,clippy` / `rustup component add rustfmt clippy --toolchain 1.88.0`); ≥ 10 GB free (05 stop condition); warns if the repo path contains a space | — |
| `secret-scan` | `git grep -nI -E '<mongodb+srv with password>|GOCSPX-…|BEGIN … PRIVATE KEY|AIza…' -- . ':!*.pdf' ':!docs/loom/*.txt' \| cut -d: -f1,2` (prints file:line only); fails if `.env`, `.env.loom` or `loom-server/.env` is tracked (SEC-02) | — |
| `actionlint` | `actionlint -no-color` (all of `.github/workflows/`, config `.github/actionlint.yaml`) | — |
| `release-scripts` | `node --test scripts/prepare-gpui-dependency.test.mjs scripts/build-macos-packages.test.mjs scripts/bundle-gpui.test.mjs scripts/finalize-macos-packages.test.mjs scripts/loom-*.test.mjs` (Cap's list from `ci.yml:388`) | — |
| `server-lint` / `server-typecheck` / `server-test` | `cd loom-server && npm ci` (once), `npm run lint`, `npm run typecheck`, `npm test` (Vitest) with `MONGODB_TEST_URI` when docker Mongo is used | `loom-server/package.json` absent (before W2) |
| `e2e-web` | `cd loom-server && npx playwright install chromium && npm run test:e2e` (builds, then runs `signin.spec.ts`, `api.spec.ts`, `watch.spec.ts`; the global setup in server.md sets `NODE_ENV=test ALLOW_FAKE_GOOGLE=1` on the spawned server itself; GAPS G17) | `loom-server/playwright.config.ts` absent (before W4b) |
| `native-deps` | `RUST_TARGET_TRIPLE=aarch64-apple-darwin node scripts/setup.js` (FFmpeg, Spacedrive.framework, ONNX runtime into `target/`) | non-macOS |
| `cap-regression-root` | `cargo fmt --check`; then the macOS-applicable subset of `ci.yml:340-357`: `cargo test --locked -p cap-utils -p cap-cli-install --lib`; `cargo test --locked -p cap --bin cap automation::tests::studio_recording_duration_conditions_use_recorded_media`; `… record::tests`; `… recordings::tests`; `… automation::tests::cli_save_to_location`; `… export::tests::instant_export_preserves_a_hard_link_to_the_recording`; `cargo test --locked -p cap --test cli recordings_list`; `… project_config_get_without_file_returns_default`; `cargo test --locked -p cap-recording --lib -- --test-threads=1`; `cargo test --locked -p cap-enc-ffmpeg -p cap-camera-ffmpeg`. (Linux-only `x11_shm_capture` and `linux_targets` are left out.) | — |
| `cli-tests` | `cargo test --locked -p cap [-p loom-core]` (full CLI suite incl. `tests/cli.rs`); then `cargo test --locked -p cap --features loom-test-endpoints --test cli -- upload test_endpoints` once the feature exists (D124) | — |
| `gpui-check` | `node scripts/sync-desktop-versions.mjs && ./scripts/prepare-gpui-dependency.sh` (clones/patches zed into `../zed-cap`, i.e. a sibling of the repo); `cargo +1.95.0 check --manifest-path apps/desktop-gpui/Cargo.toml --locked --target aarch64-apple-darwin --all-targets` | — |
| `gpui-test` | Frameworks symlink as `ci.yml:432-435` (`apps/desktop-gpui/target/aarch64-apple-darwin/debug/Frameworks/Spacedrive.framework → target/Frameworks/Spacedrive.framework`); then `ci.yml:446-452`: `cargo +1.95.0 test --manifest-path apps/desktop-gpui/Cargo.toml --locked --target aarch64-apple-darwin --bin cap-gpui`, `… -p cap-gpui-kernels`, `… -p cap-glass`, `… -p cap-i18n-build`. These include the Loom DT tests and the Cap regression tests (DT-21). | — |
| `bundle` | `CARGO_PROFILE_RELEASE_DEBUG=0 CARGO_PROFILE_RELEASE_STRIP=symbols ./scripts/build-desktop-binaries.sh aarch64-apple-darwin`; `APPLE_SIGNING_IDENTITY=${LOOM_SIGNING_IDENTITY:--} CI=false node scripts/bundle-gpui.mjs aarch64-apple-darwin --bundles app,dmg`; `codesign --verify --deep --strict` on the `.app`; `scripts/loom-smoke-cli.mjs` (or `cap-cli --version` and `targets --json` until it exists) | non-macOS |
| `clippy` (opt-in) | `cargo clippy --workspace --all-features --locked -- -D warnings` (`ci.yml:292`) | — |
| `desktop-e2e` (opt-in) | `node scripts/loom-e2e-desktop.mjs --json --out <run dir>/desktop-e2e.json` | script absent (before W19) |
| `links` (opt-in) | `cd loom-server && npx playwright install chromium && LOOM_LINKS=1 npx playwright test links` (GAPS G18) | `LOOM_TEST_VIDEO_ID` unset |

### 5.3 First-run baseline

Several commands have never run on this machine (`target/` holds only `setup.js` output, 382 MB; no
`apps/desktop-gpui/target`). The first full run (W1/S1) establishes the baseline. Any **upstream** test that
fails on unmodified `cap-v0.6.3` on macOS is recorded in `docs/loom/ci-baseline.md` with the exact test name
and log excerpt, and added to an explicit `KNOWN_UPSTREAM_FAILURES` list inside the script (printed as
`KNOWN` in the summary, never silently skipped). Same for `cargo fmt --check` if upstream is not
fmt-clean under 1.88.0 rustfmt.

### 5.4 MongoDB for server tests and Playwright

Order of preference (respects `AGENTS.md:10`, "never start Docker services"):
1. `MONGODB_TEST_URI` already set (the owner's running local Docker Mongo, e.g.
   `mongodb://127.0.0.1:27017/?directConnection=true`) → use it.
2. `--mongo auto` / `memory` (default) → `mongodb-memory-server`.
3. `--mongo docker` (explicit, human-run only) → the script starts its own container as below.
The Appendix C draft's `auto` mode still starts Docker when the daemon is reachable; change `auto` to mean
"URI if set, else memory" when implementing.
Docker mode (**changed by GAPS G16**): use the server's compose file, never a second container definition:
`docker compose -f loom-server/docker-compose.test.yml up -d --wait` (`mongo:8.0`, project `loom-server-test`,
`127.0.0.1:27018`, tmpfs), export `MONGODB_TEST_URI=mongodb://127.0.0.1:27018/?directConnection=true`, and an EXIT
trap runs `docker compose -f loom-server/docker-compose.test.yml down -v`. (`npm run test:docker` in
`loom-server/` does the same for the server suites alone.)
Contract for the server spec: when `MONGODB_TEST_URI` is set, Vitest and Playwright fixtures use it with a
fresh database name per test file (`loom_test_<file>_<random>`) and drop it afterwards; otherwise they start
`mongodb-memory-server` (06 "Test harness"). Port 27018 avoids clashing with a developer Mongo on 27017.
Docker is installed (server 29.1.3); no `mongo` image is pulled yet (first run needs network).

### 5.5 Toolchain notes for the build Mac

- `rustup` has `1.88.0` (default) and `stable`; **1.95.0 is not installed**; `rustfmt`/`clippy` are not
  installed for 1.88.0; no `x86_64-apple-darwin` target. `env --install-missing` fixes the first two.
- Running any `rustc`/`cargo` inside `apps/desktop-gpui` resolves `channel = "stable"`
  (`apps/desktop-gpui/rust-toolchain.toml:5`); rustup auto-syncs that channel (it moved from 1.92.0 to
  1.100.1 during this scout run). Always call `cargo +1.95.0` for that workspace, as Cap's CI does.
- `nvm` default alias is 22 but an interactive shell may still be on v20; the script runs `nvm use 22`.
- `pnpm` on PATH belongs to Node 20; the server uses `npm` (05 brief), so the script does not use pnpm.
- `scripts/setup.js` writes one `target/native-deps` for one arch (`setup.js:79-84`). Building both Mac arches on
  one machine needs `rm -rf target/native-deps target/Frameworks` and a re-run with the other
  `RUST_TARGET_TRIPLE` between builds.
- The repo lives under a path with a space (`OPERATIONS -PROJECTS`). cmake/pkg-config based build scripts
  (e.g. whisper-rs) can break on spaces; if W1 hits that, clone to a path without spaces (`../zed-cap` is
  created next to the repo by `scripts/prepare-gpui-dependency.sh:5`).

### 5.6 What was already observed with the draft

`LOOM_CI_OUT_DIR=<scratch> scripts/loom-ci-local.sh --only env,secret-scan,actionlint,server-lint` against this
checkout: `env` FAIL (1.95.0 missing; rustfmt/clippy missing for 1.88.0; path-with-space warning),
`secret-scan` PASS, `actionlint` FAIL (the 21 upstream findings, fixed by H2 + 3.3), `server-lint` SKIP
(`loom-server/` not scaffolded). Summary/exit code behaved as designed (exit 1).

---

## 6. W20 — release standard pieces in the repo

### 6.1 Version

- Source of truth: `apps/desktop-gpui/Cargo.toml:12` (`version = "0.6.3"` today). First internal tag is
  `loom-v0.1.0` (03 Phase 3, 07 table), so set `0.1.0`.
- New `scripts/loom-bump-version.mjs <X.Y.Z>`: (1) replace the `[package]` version in
  `apps/desktop-gpui/Cargo.toml` (reuse the regex approach of `sync-desktop-versions.mjs:17-41`);
  (2) `node scripts/sync-desktop-versions.mjs` (updates `apps/cli/Cargo.toml`);
  (3) refresh both lockfiles without upgrading anything: `cargo +1.88.0 metadata --format-version 1 >/dev/null`
  at the root and `cargo +1.95.0 metadata --manifest-path apps/desktop-gpui/Cargo.toml --format-version 1 >/dev/null`
  (otherwise every `--locked` command fails); (4) in `CHANGELOG.md` rename `## Unreleased` to
  `## [X.Y.Z] - <today>` and insert a fresh empty `## Unreleased` with the four `###` headings above it.
  `node --test scripts/loom-bump-version.test.mjs`.
- The release commit is `W20: release X.Y.Z` (or `release: X.Y.Z` later) containing those four files only.

### 6.2 `CHANGELOG.md` (new, repo root)

```markdown
# Changelog

All notable changes to Cosmoxyn Loom. Newest first. Every pull request that changes behaviour adds a line
under "Unreleased"; the release commit renames that heading to the version and date (see
docs/loom/07-release-standard). Write for the user, not about code.

## Unreleased

### New
### Improved
### Fixed
### Known issues

## [0.1.0] - 2026-12-DD

Summary: First internal build of Cosmoxyn Loom for testing on Apple Silicon, Intel and Windows.

### Highlights
- **Share to YouTube.** Record, click Share, and get a company-only watch link to paste in Slack.

### New
- Sign in with your cosmoxyn.com Google account.
- Connect your YouTube channel in Settings → YouTube.
- Watch page with transcript and comments pinned to moments in the video.
- Settings → Recordings shows every recording and its upload status.

### Improved
### Fixed
### Known issues
- macOS asks to "Open Anyway" the first time (no Apple notarization).
```

### 6.3 README replacement (07 "README and download section")

1. `git mv README.md docs/CAP-README.md`; fix its two relative links: `docs/trusted-proxy-auth.md` →
   `trusted-proxy-auth.md` (README line 114) and `CONTRIBUTING.md` → `../CONTRIBUTING.md` (line 195). Add one
   line at the top: "This is the original Cap README, kept for reference. Cosmoxyn Loom is a fork of Cap."
2. New `README.md`, centred HTML like Cap's current header, sections in 07 order:
   banner `docs/assets/banner.png` (1720×600; placeholder PNG until the owner supplies one); badges
   (`https://img.shields.io/github/v/release/<owner>/<repo>?label=version`, licence `AGPL-3.0`, platforms
   "Mac (Apple Silicon · Intel) · Windows (x64)"); links row Download · How it works · Install guide
   (`INSTALL.md`) · Changelog (`CHANGELOG.md`); hero GIF `docs/assets/hero.gif` (< 10 MB, placeholder);
   two download buttons to `https://github.com/<owner>/<repo>/releases/latest` with "Free · Videos on your own
   YouTube channel · cosmoxyn.com accounts only"; How it works (3 steps: Record → Share → Paste the watch link);
   Install (Mac Open Anyway, Windows Run anyway — same text as the notes); Questions (the three from 07);
   Credits and licence ("Built on Cap, the open source Loom alternative. AGPL-3.0." + link to
   `docs/CAP-README.md` and `LICENSE`); For developers (`docs/loom/`, `loom-server/README.md`,
   `scripts/loom-ci-local.sh`).
3. LNK-06/LNK-07 check every README/INSTALL link and the version badge; keep all links absolute to
   `releases/latest` or relative to files that exist.
4. Repo settings (description, website, topics `screen-recorder`, `loom-alternative`, `youtube`, social preview
   1280×640) are **human** steps (agents never change GitHub settings, 05 rules).

### 6.4 `INSTALL.md` outline (W16, 03 Phase 3; repo root)

```
# Install Cosmoxyn Loom
Short intro: who it is for, cosmoxyn.com accounts only, 10 minutes.
## 1. Download                   table: which file for which computer; "Not sure which Mac?" line; link releases/latest
## 2. Install on a Mac           drag to Applications → first open is blocked → System Settings › Privacy & Security
                                 › Open Anyway (macOS 15+ has no Control-click) [screenshot placeholder]
## 3. Install on Windows         run -setup.exe → SmartScreen "Windows protected your PC" → More info → Run anyway
## 4. Give permissions (Mac)     Screen Recording, Microphone, Camera; how to re-enable later (MAN-03);
                                 note: may be asked again after an update if the signature changed
## 5. Sign in                    Sign in → browser → cosmoxyn.com Google account → back in the app;
                                 "Waking the server…" can take up to a minute
## 6. Connect YouTube            Settings → YouTube → Connect; create/verify channel first (youtube.com/verify
                                 for videos over 15 min); Workspace YouTube must be on
## 7. Your first share           record 1 min → Share → Settings → Recordings shows Uploading % → Copy link → paste in Slack
## 8. Updating                   download the new installer and install over the old one; sign-in, settings, recordings stay
## 9. Check your download        shasum -a 256 / certutil -hashfile against SHA256SUMS.txt
## Troubleshooting               "Why does my computer warn me?", quota reached, YouTube not connected, keychain prompt
## Rule                          no passwords, keys, customer data or private messages on screen (Unlisted = anyone with the YouTube link)
```
Screenshots: `docs/assets/install/*.png` placeholders. `packaging/loom/INSTALL.txt` is the Windows subset.

---

## 7. Commit plan (each commit `<Task>: <summary>`, tests in the same commit)

1. `W16: classify upstream workflows (H2)` — git mv / git rm per section 3; `.github/upstream-workflows/README.md`;
   `.github/actionlint.yaml` per 3.3. Done when `actionlint` exits 0.
2. `CI-LOCAL: scripts/loom-ci-local.sh` — Appendix C + `docs/loom/ci-baseline.md` after the first run.
3. `W16: loom-release.yml, packaging scripts, INSTALL.md` — Appendix A, `scripts/loom-release-validate.mjs`,
   `loom-package-release.mjs`, `loom-verify-macos-bundle.mjs`, `loom-verify-windows-installer.mjs`,
   `loom-smoke-cli.mjs`, `loom-publish-draft.mjs` (+ `*.test.mjs`), `packaging/loom/INSTALL.txt`, `INSTALL.md`.
4. `W19: B4 CLI upload rerouted to YouTube via loom-core` — section 2.1 files, tests 2.2.
5. `W19: loom-e2e-desktop.mjs, mock YouTube, LNK workflow` — 2.4, 2.5, `loom-ci.yml`, `loom-links.yml`.
6. `W20: release standard` — `loom-release-notes.mjs` (+test), `loom-bump-version.mjs` (+test), `CHANGELOG.md`,
   README swap, `docs/assets/` placeholders, `scripts/loom-release-local.sh`, `scripts/loom-build-windows.ps1`,
   version 0.1.0.

Done-when (adjusted for Actions being off; owner to confirm, section 9):
- W16: `actionlint` clean; `scripts/loom-release-local.sh 0.1.0 --no-publish` produces both Mac installers on the
  build Mac and `scripts/loom-build-windows.ps1` produces the Windows installer on the Windows PC.
- W19: DSK-07…16 pass in `cargo test -p loom-core`; `loom-e2e-desktop.mjs` DSK-01…06 pass on the build Mac
  (human grants Screen Recording); `loom-links.yml` lints clean.
- W20: `scripts/loom-release-local.sh 0.1.0` creates a draft with all eight files and notes matching the template.

## 8. Local release path (D5) — `scripts/loom-release-local.sh` and `scripts/loom-build-windows.ps1`

`scripts/loom-release-local.sh <X.Y.Z> [--no-publish] [--windows-dir <dir>]` on the build Mac:
1. `node scripts/loom-release-validate.mjs --tag loom-vX.Y.Z --branch origin/loom` (tag must exist locally and be
   pushed by the human — agents never push tags, 05 rules) and `loom-release-notes.mjs --check`.
2. `scripts/loom-ci-local.sh --strict` must pass on the tag's commit.
3. Signing: identity `MACOS_SIGNING_IDENTITY` from the login keychain (created once in Keychain Access, 05
   prerequisite 9); fail if `security find-identity -p codesigning` does not list it (D3).
4. For `aarch64-apple-darwin` then `x86_64-apple-darwin`: `rm -rf target/native-deps target/Frameworks`;
   `rustup target add <t> --toolchain 1.88.0 && rustup target add <t> --toolchain 1.95.0`;
   `RUST_TARGET_TRIPLE=<t> APPLE_SIGNING_IDENTITY=… node scripts/setup.js`;
   `./scripts/build-desktop-binaries.sh <t>`; `node scripts/bundle-gpui.mjs <t> --bundles app,dmg`;
   sign DMG; `loom-verify-macos-bundle.mjs`; `loom-smoke-cli.mjs`; `loom-package-release.mjs mac …`.
5. Windows files: copied by the human from the Windows PC into `dist/loom-X.Y.Z/` (`--windows-dir`).
6. `loom-release-notes.mjs`, `loom-package-release.mjs finalize`, then (unless `--no-publish`)
   `loom-publish-draft.mjs` (`gh` authenticated as the owner).

`scripts/loom-build-windows.ps1 -Version X.Y.Z` on the Windows PC (VS 2022 Build Tools, rustup, Node 22, Bun
1.4.4, Git): checkout the tag; `node scripts/setup.js` with `RUST_TARGET_TRIPLE=x86_64-pc-windows-msvc`;
`bash ./scripts/build-desktop-binaries.sh x86_64-pc-windows-msvc`;
`node scripts/bundle-gpui.mjs x86_64-pc-windows-msvc --bundles nsis`; `loom-verify-windows-installer.mjs`;
`loom-smoke-cli.mjs --windows-installer`; `loom-package-release.mjs windows …` → two files to hand over.

## 9. Risks and open questions (also in the structured summary)

See the structured output of this scout run; the main ones: D5 release path vs 07/SEC-08; macOS standard
runner disk/RAM for release builds; self-signed identity trust + `--timestamp` behaviour with Tauri; keychain
prompt for `cap-cli upload`; cross-spec dependency on `crates/loom-core`; first-run Cap regression baseline on
macOS; repo path with a space.

---

## Appendix A — `.github/workflows/loom-release.yml` (draft, actionlint 1.7.12 clean)

```yaml
name: loom-release

# Cosmoxyn Loom release (docs/loom/07-release-standard). GitHub Actions is
# disabled on the fork (owner decision, 10 Dec 2026): this file is kept
# linted with actionlint and mirrors scripts/loom-release-local.sh, which
# calls the same scripts/loom-*.mjs helpers.

on:
  push:
    tags:
      - "loom-v*"
  workflow_dispatch:
    inputs:
      tag:
        description: "Existing tag to build, e.g. loom-v0.1.0"
        required: true
        type: string

permissions:
  contents: read

concurrency:
  group: loom-release-${{ inputs.tag || github.ref_name }}
  cancel-in-progress: false

env:
  LOOM_TAG: ${{ inputs.tag || github.ref_name }}
  ROOT_TOOLCHAIN: "1.88.0"
  CAP_GPUI_RUST_TOOLCHAIN: "1.95.0"

jobs:
  validate:
    name: Validate tag, version and changelog
    runs-on: ubuntu-latest
    timeout-minutes: 10
    outputs:
      version: ${{ steps.validate.outputs.version }}
      sha: ${{ steps.validate.outputs.sha }}
    steps:
      - name: Checkout tag
        uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          ref: refs/tags/${{ env.LOOM_TAG }}
          fetch-depth: 0
          persist-credentials: false

      - name: Setup Node
        uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0
        with:
          node-version: 22

      - name: Validate release inputs
        id: validate
        run: node scripts/loom-release-validate.mjs --tag "$LOOM_TAG" --branch origin/loom --github-output "$GITHUB_OUTPUT"

      - name: Check release notes render
        run: node scripts/loom-release-notes.mjs --version "${{ steps.validate.outputs.version }}" --check

  build-macos:
    name: macOS ${{ matrix.arch }}
    needs: validate
    runs-on: macos-latest
    timeout-minutes: 300
    strategy:
      fail-fast: false
      matrix:
        include:
          - target: aarch64-apple-darwin
            arch: apple-silicon
            lipo: arm64
          - target: x86_64-apple-darwin
            arch: intel
            lipo: x86_64
    env:
      TARGET: ${{ matrix.target }}
      LOOM_VERSION: ${{ needs.validate.outputs.version }}
      LOOM_SERVER_URL: ${{ vars.LOOM_SERVER_URL }}
      LOOM_GOOGLE_DESKTOP_CLIENT_ID: ${{ vars.LOOM_GOOGLE_DESKTOP_CLIENT_ID }}
      LOOM_GOOGLE_DESKTOP_CLIENT_SECRET: ${{ secrets.LOOM_GOOGLE_DESKTOP_CLIENT_SECRET }}
      MACOS_SIGNING_IDENTITY: ${{ vars.MACOS_SIGNING_IDENTITY }}
      BUNDLE_DIR: apps/desktop-gpui/target/${{ matrix.target }}/release/bundle
    steps:
      - name: Checkout release commit
        uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          ref: ${{ needs.validate.outputs.sha }}
          persist-credentials: false

      - name: Check build configuration and signing secrets
        env:
          MACOS_SIGNING_CERT_P12: ${{ secrets.MACOS_SIGNING_CERT_P12 }}
          MACOS_SIGNING_CERT_PASSWORD: ${{ secrets.MACOS_SIGNING_CERT_PASSWORD }}
        run: |
          missing=0
          for name in LOOM_SERVER_URL LOOM_GOOGLE_DESKTOP_CLIENT_ID LOOM_GOOGLE_DESKTOP_CLIENT_SECRET MACOS_SIGNING_IDENTITY MACOS_SIGNING_CERT_P12 MACOS_SIGNING_CERT_PASSWORD; do
            if [[ -z "${!name:-}" ]]; then
              echo "::error::$name is not set. A release never ships an ad-hoc or unconfigured build."
              missing=1
            fi
          done
          exit "$missing"

      - name: Free disk space
        run: |
          df -h /
          sudo rm -rf "$HOME/Library/Android" /usr/local/share/dotnet /usr/local/lib/node_modules || true
          df -h /

      - name: Install Rust toolchains
        run: |
          rustup toolchain install "$ROOT_TOOLCHAIN" --profile minimal --target "$TARGET"
          rustup toolchain install "$CAP_GPUI_RUST_TOOLCHAIN" --profile minimal --target "$TARGET"

      - name: Setup Node
        uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0
        with:
          node-version: 22

      - name: Setup Bun
        uses: oven-sh/setup-bun@0c5077e51419868618aeaa5fe8019c62421857d6 # v2.2.0
        with:
          bun-version: 1.4.4

      - name: Install JS dependencies
        run: bun install --frozen-lockfile

      - name: Cache Rust targets
        uses: Swatinem/rust-cache@d1527c8f67ef9af357290475d4af4b0fab8f12e0 # v2.9.3
        with:
          prefix-key: v1-loom-release
          shared-key: ${{ matrix.target }}
          cache-on-failure: "true"
          cache-bin: "false"
          workspaces: |
            . -> target
            apps/desktop-gpui -> target

      - name: Import self-signed certificate into a temporary keychain
        env:
          MACOS_SIGNING_CERT_P12: ${{ secrets.MACOS_SIGNING_CERT_P12 }}
          MACOS_SIGNING_CERT_PASSWORD: ${{ secrets.MACOS_SIGNING_CERT_PASSWORD }}
        run: |
          set -euo pipefail
          keychain="$RUNNER_TEMP/loom-signing.keychain-db"
          cert="$RUNNER_TEMP/loom-signing.p12"
          keychain_password="$(openssl rand -base64 24)"
          echo "::add-mask::$keychain_password"
          security create-keychain -p "$keychain_password" "$keychain"
          security set-keychain-settings -lut 21600 "$keychain"
          security unlock-keychain -p "$keychain_password" "$keychain"
          printf '%s' "$MACOS_SIGNING_CERT_P12" | base64 --decode > "$cert"
          security import "$cert" -k "$keychain" -P "$MACOS_SIGNING_CERT_PASSWORD" -T /usr/bin/codesign -T /usr/bin/security
          openssl pkcs12 -in "$cert" -passin env:MACOS_SIGNING_CERT_PASSWORD -nokeys -legacy -out "$RUNNER_TEMP/loom-signing.pem" 2>/dev/null \
            || openssl pkcs12 -in "$cert" -passin env:MACOS_SIGNING_CERT_PASSWORD -nokeys -out "$RUNNER_TEMP/loom-signing.pem"
          sudo security add-trusted-cert -d -r trustRoot -p codeSign -k "$keychain" "$RUNNER_TEMP/loom-signing.pem"
          rm -f "$cert" "$RUNNER_TEMP/loom-signing.pem"
          security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$keychain_password" "$keychain" > /dev/null
          existing="$(security list-keychains -d user | tr -d '"' | xargs)"
          # shellcheck disable=SC2086
          security list-keychains -d user -s "$keychain" $existing
          if ! security find-identity -v -p codesigning "$keychain" | grep -Fq "\"$MACOS_SIGNING_IDENTITY\""; then
            echo "::error::Identity '$MACOS_SIGNING_IDENTITY' is not a valid code-signing identity in the imported certificate."
            exit 1
          fi
          echo "LOOM_KEYCHAIN=$keychain" >> "$GITHUB_ENV"

      - name: Native dependencies
        env:
          RUST_TARGET_TRIPLE: ${{ matrix.target }}
          APPLE_SIGNING_IDENTITY: ${{ vars.MACOS_SIGNING_IDENTITY }}
        run: APPLE_KEYCHAIN="$LOOM_KEYCHAIN" node scripts/setup.js

      - name: Build sidecars (cap-cli, cap-muxer)
        env:
          CARGO_PROFILE_RELEASE_DEBUG: "0"
          CARGO_PROFILE_RELEASE_STRIP: symbols
        run: ./scripts/build-desktop-binaries.sh "$TARGET"

      - name: Build and bundle the app
        env:
          CI: "false"
          RUST_TARGET_TRIPLE: ${{ matrix.target }}
          APPLE_SIGNING_IDENTITY: ${{ vars.MACOS_SIGNING_IDENTITY }}
        run: APPLE_KEYCHAIN="$LOOM_KEYCHAIN" node scripts/bundle-gpui.mjs "$TARGET" --bundles app,dmg

      - name: Sign disk image and verify signatures
        run: |
          set -euo pipefail
          shopt -s nullglob
          apps=("$BUNDLE_DIR"/macos/*.app)
          dmgs=("$BUNDLE_DIR"/dmg/*.dmg)
          [[ ${#apps[@]} -eq 1 && ${#dmgs[@]} -eq 1 ]] || { echo "::error::Expected one .app and one .dmg"; exit 1; }
          codesign --force --sign "$MACOS_SIGNING_IDENTITY" --keychain "$LOOM_KEYCHAIN" "${dmgs[0]}"
          node scripts/loom-verify-macos-bundle.mjs --app "${apps[0]}" --dmg "${dmgs[0]}" --identity "$MACOS_SIGNING_IDENTITY" --arch "${{ matrix.lipo }}"
          codesign -dv --verbose=4 "${apps[0]}" 2>&1 | grep -E '^(Identifier|Authority|TeamIdentifier|Signature|Timestamp|Runtime)' || true
          echo "LOOM_APP=${apps[0]}" >> "$GITHUB_ENV"
          echo "LOOM_DMG=${dmgs[0]}" >> "$GITHUB_ENV"

      - name: Smoke-test the bundled cap-cli
        run: node scripts/loom-smoke-cli.mjs --cli "$LOOM_APP/Contents/MacOS/cap-cli" --version "$LOOM_VERSION" --arch "${{ matrix.lipo }}"

      - name: Package with standard names
        run: node scripts/loom-package-release.mjs mac --version "$LOOM_VERSION" --arch "${{ matrix.arch }}" --app "$LOOM_APP" --dmg "$LOOM_DMG" --out dist

      - name: Upload packaged files
        uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02 # v4.6.2
        with:
          name: loom-mac-${{ matrix.arch }}
          path: dist/*
          if-no-files-found: error
          retention-days: 7
          compression-level: 0

      - name: Delete temporary keychain and certificate
        if: always()
        run: |
          if [[ -n "${LOOM_KEYCHAIN:-}" ]]; then security delete-keychain "$LOOM_KEYCHAIN" || true; fi
          rm -f "$RUNNER_TEMP/loom-signing.p12" "$RUNNER_TEMP/loom-signing.pem"
          security list-keychains -d user -s "$HOME/Library/Keychains/login.keychain-db" || true

  build-windows:
    name: Windows x64
    needs: validate
    runs-on: windows-2022
    timeout-minutes: 300
    defaults:
      run:
        shell: bash
    env:
      TARGET: x86_64-pc-windows-msvc
      LOOM_VERSION: ${{ needs.validate.outputs.version }}
      LOOM_SERVER_URL: ${{ vars.LOOM_SERVER_URL }}
      LOOM_GOOGLE_DESKTOP_CLIENT_ID: ${{ vars.LOOM_GOOGLE_DESKTOP_CLIENT_ID }}
      LOOM_GOOGLE_DESKTOP_CLIENT_SECRET: ${{ secrets.LOOM_GOOGLE_DESKTOP_CLIENT_SECRET }}
      BUNDLE_DIR: apps/desktop-gpui/target/x86_64-pc-windows-msvc/release/bundle
    steps:
      - name: Allow long paths
        run: git config --global core.longpaths true

      - name: Checkout release commit
        uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          ref: ${{ needs.validate.outputs.sha }}
          persist-credentials: false

      - name: Check build configuration
        run: |
          missing=0
          for name in LOOM_SERVER_URL LOOM_GOOGLE_DESKTOP_CLIENT_ID LOOM_GOOGLE_DESKTOP_CLIENT_SECRET; do
            if [[ -z "${!name:-}" ]]; then echo "::error::$name is not set"; missing=1; fi
          done
          exit "$missing"

      - name: Increase pagefile size
        uses: al-cheb/configure-pagefile-action@a3b6ebd6b634da88790d9c58d4b37a7f4a7b8708 # v1.4
        with:
          minimum-size: 16GB
          maximum-size: 24GB
          disk-root: "D:"

      - name: Install Rust toolchains
        run: |
          rustup toolchain install "$ROOT_TOOLCHAIN" --profile minimal --target "$TARGET"
          rustup toolchain install "$CAP_GPUI_RUST_TOOLCHAIN" --profile minimal --target "$TARGET"

      - name: Setup Node
        uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0
        with:
          node-version: 22

      - name: Setup Bun
        uses: oven-sh/setup-bun@0c5077e51419868618aeaa5fe8019c62421857d6 # v2.2.0
        with:
          bun-version: 1.4.4

      - name: Install JS dependencies
        run: bun install --frozen-lockfile

      - name: Cache Rust targets
        uses: Swatinem/rust-cache@d1527c8f67ef9af357290475d4af4b0fab8f12e0 # v2.9.3
        with:
          prefix-key: v1-loom-release
          shared-key: x86_64-pc-windows-msvc
          cache-on-failure: "true"
          cache-bin: "false"
          workspaces: |
            . -> target
            apps/desktop-gpui -> target

      - name: Native dependencies
        env:
          RUST_TARGET_TRIPLE: x86_64-pc-windows-msvc
        run: node scripts/setup.js

      - name: Build sidecars (cap-cli, cap-muxer)
        env:
          CARGO_PROFILE_RELEASE_DEBUG: "0"
          CARGO_PROFILE_RELEASE_STRIP: symbols
        run: ./scripts/build-desktop-binaries.sh "$TARGET"

      - name: Build and bundle the installer (unsigned NSIS)
        env:
          RUST_TARGET_TRIPLE: x86_64-pc-windows-msvc
        run: node scripts/bundle-gpui.mjs "$TARGET" --bundles nsis

      - name: Locate installer
        run: |
          shopt -s nullglob
          installers=("$BUNDLE_DIR"/nsis/*-setup.exe)
          [[ ${#installers[@]} -eq 1 && -s "${installers[0]}" ]] || { echo "::error::Expected one NSIS installer"; exit 1; }
          echo "LOOM_INSTALLER=${installers[0]}" >> "$GITHUB_ENV"

      - name: Verify installer contents
        shell: pwsh
        run: node scripts/loom-verify-windows-installer.mjs --installer "$env:LOOM_INSTALLER"

      - name: Smoke-test installed cap-cli
        shell: pwsh
        run: node scripts/loom-smoke-cli.mjs --windows-installer "$env:LOOM_INSTALLER" --version "$env:LOOM_VERSION"

      - name: Package with standard names
        run: node scripts/loom-package-release.mjs windows --version "$LOOM_VERSION" --installer "$LOOM_INSTALLER" --install-txt packaging/loom/INSTALL.txt --out dist

      - name: Upload packaged files
        uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02 # v4.6.2
        with:
          name: loom-windows-x64
          path: dist/*
          if-no-files-found: error
          retention-days: 7
          compression-level: 0

  release:
    name: Draft GitHub release
    needs: [validate, build-macos, build-windows]
    runs-on: ubuntu-latest
    timeout-minutes: 30
    permissions:
      contents: write
    env:
      GH_TOKEN: ${{ github.token }}
      LOOM_VERSION: ${{ needs.validate.outputs.version }}
    steps:
      - name: Checkout release commit
        uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          ref: ${{ needs.validate.outputs.sha }}
          fetch-depth: 0
          persist-credentials: false

      - name: Setup Node
        uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0
        with:
          node-version: 22

      - name: Download packaged files
        uses: actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093 # v4.3.0
        with:
          pattern: loom-*
          merge-multiple: true
          path: dist

      - name: Write release notes
        run: node scripts/loom-release-notes.mjs --version "$LOOM_VERSION" --tag "$LOOM_TAG" --repo "$GITHUB_REPOSITORY" --out dist/RELEASE_NOTES.md

      - name: All-platforms zip and SHA256SUMS
        run: node scripts/loom-package-release.mjs finalize --version "$LOOM_VERSION" --dist dist --install-md INSTALL.md --notes dist/RELEASE_NOTES.md

      - name: Create or update the draft release
        run: node scripts/loom-publish-draft.mjs --tag "$LOOM_TAG" --version "$LOOM_VERSION" --dist dist --notes dist/RELEASE_NOTES.md --summary "$GITHUB_STEP_SUMMARY"
```

`scripts/loom-verify-windows-installer.mjs --installer <exe>`: `7z l -slt <exe>`; require main exe (name from
`tauri.conf.json` `mainBinaryName` + `.exe`), `cap-muxer.exe`, `cap-cli.exe`, the FFmpeg/DXC/ONNX DLLs listed in
`desktop-release.yml:793-798`; forbid `cap-gpui.exe`, `cap-exporter.exe` (`:799`).

## Appendix B — `loom-ci.yml` and `loom-links.yml` (drafts, actionlint clean)

```yaml
name: loom-ci

# Mirror of scripts/loom-ci-local.sh. GitHub Actions is disabled on the fork
# (owner decision, 10 Dec 2026): CI runs locally; this file is linted only.

on:
  push:
    branches: [loom]
  pull_request:
    branches: [loom]
  workflow_dispatch:

permissions:
  contents: read

concurrency:
  group: loom-ci-${{ github.ref }}
  cancel-in-progress: true

jobs:
  server:
    name: Server (lint, typecheck, vitest, Playwright SI + API)
    runs-on: ubuntu-latest
    timeout-minutes: 30
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0
        with:
          node-version: 22
      - name: Run server steps
        run: ./scripts/loom-ci-local.sh --ci --mongo memory --only env,secret-scan,server-lint,server-typecheck,server-test,e2e-web
      - name: Upload Playwright report and traces
        if: failure()
        uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02 # v4.6.2
        with:
          name: playwright-report
          path: |
            loom-server/playwright-report
            loom-server/test-results
          retention-days: 14

  workflows:
    name: actionlint and release scripts
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0
        with:
          node-version: 22
      - name: Install actionlint 1.7.12
        run: |
          curl -fsSL -o "$RUNNER_TEMP/actionlint.tgz" https://github.com/rhysd/actionlint/releases/download/v1.7.12/actionlint_1.7.12_linux_amd64.tar.gz
          tar -xzf "$RUNNER_TEMP/actionlint.tgz" -C "$RUNNER_TEMP" actionlint
          echo "$RUNNER_TEMP" >> "$GITHUB_PATH"
      - run: ./scripts/loom-ci-local.sh --ci --only actionlint,release-scripts

  desktop:
    name: Desktop (cargo check/test, Cap regression, CLI)
    runs-on: macos-latest
    timeout-minutes: 240
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0
        with:
          node-version: 22
      - uses: Swatinem/rust-cache@d1527c8f67ef9af357290475d4af4b0fab8f12e0 # v2.9.3
        with:
          prefix-key: v1-loom-ci
          cache-bin: "false"
          workspaces: |
            . -> target
            apps/desktop-gpui -> target
      - run: ./scripts/loom-ci-local.sh --ci --only native-deps,cap-regression-root,cli-tests,gpui-check,gpui-test
```

Note: the `env` step fails on Linux (`df -g` is BSD; Node check passes), so the Linux job must either skip the
disk check when `uname` is Linux (use `df -Pk` and divide) — fix in the implementation.

```yaml
name: loom-links

# Playwright LNK-01..LNK-07 (docs/loom/06-edge-cases-e2e). Nightly and after
# each published release. Actions is disabled on the fork; run locally with
# scripts/loom-ci-local.sh --only links.

on:
  schedule:
    - cron: "30 1 * * *"
  release:
    types: [published]
  workflow_dispatch:

permissions:
  contents: read

jobs:
  links:
    name: YouTube, release page and README links
    runs-on: ubuntu-latest
    timeout-minutes: 20
    env:
      LOOM_TEST_VIDEO_ID: ${{ vars.LOOM_TEST_VIDEO_ID }}
      LOOM_REPO: ${{ github.repository }}
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0
        with:
          node-version: 22
      - run: ./scripts/loom-ci-local.sh --ci --only links
      - name: Upload traces
        if: failure()
        uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02 # v4.6.2
        with:
          name: playwright-links-report
          path: |
            loom-server/playwright-report
            loom-server/test-results
          retention-days: 14
```

## Appendix C — `scripts/loom-ci-local.sh` (draft, `bash -n` + shellcheck clean)

Known follow-ups for the implementer: make the `env` disk check portable (`df -Pk`), add the
`KNOWN_UPSTREAM_FAILURES` mechanism from 5.3, and add `desktop-e2e`/`links` to `--full` only on request.
`LOOM_CI_REPO_ROOT` / `LOOM_CI_OUT_DIR` exist so the script can be exercised from a scratch directory.

```bash
#!/usr/bin/env bash
# Step functions are called indirectly through run_step.
# shellcheck disable=SC2329
# Cosmoxyn Loom local CI (owner decision 10 Dec 2026: Actions is disabled on
# the fork, so this script is the CI of record). Usage:
#   scripts/loom-ci-local.sh [--quick|--full] [--only a,b] [--skip a,b]
#                            [--mongo auto|docker|memory] [--strict]
#                            [--keep-going] [--install-missing] [--ci]
set -uo pipefail

repo_root="${LOOM_CI_REPO_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
cd "$repo_root" || exit 2

DEFAULT_STEPS=(env secret-scan actionlint release-scripts server-lint server-typecheck server-test e2e-web native-deps cap-regression-root cli-tests gpui-check gpui-test bundle)
QUICK_STEPS=(env secret-scan actionlint release-scripts server-lint server-typecheck server-test gpui-check)
OPT_IN_STEPS=(clippy desktop-e2e links)

steps=("${DEFAULT_STEPS[@]}")
skip_list=""
mongo_mode="auto"
strict=0
keep_going=1
install_missing=0
ci_mode=0
gpui_toolchain="${CAP_GPUI_RUST_TOOLCHAIN:-1.95.0}"
root_toolchain="1.88.0"
host_target="aarch64-apple-darwin"

while [[ $# -gt 0 ]]; do
	case "$1" in
	--quick) steps=("${QUICK_STEPS[@]}") ;;
	--full) steps=("${DEFAULT_STEPS[@]}" clippy) ;;
	--only) IFS=',' read -r -a steps <<<"$2"; shift ;;
	--skip) skip_list=",$2," ; shift ;;
	--mongo) mongo_mode="$2"; shift ;;
	--strict) strict=1 ;;
	--fail-fast) keep_going=0 ;;
	--keep-going) keep_going=1 ;;
	--install-missing) install_missing=1 ;;
	--ci) ci_mode=1 ;;
	-h | --help) sed -n '2,8p' "$0"; echo "default steps: ${DEFAULT_STEPS[*]}"; echo "opt-in steps: ${OPT_IN_STEPS[*]}"; exit 0 ;;
	*) echo "unknown option: $1" >&2; exit 2 ;;
	esac
	shift
done

run_id="$(date -u +%Y%m%dT%H%M%SZ)"
out_dir="${LOOM_CI_OUT_DIR:-$repo_root/target/loom-ci}/$run_id"
mkdir -p "$out_dir"
summary_tsv="$out_dir/summary.tsv"
: >"$summary_tsv"
failures=0
skips=0

# Node 22 from nvm unless --ci (runner already provides it).
if [[ "$ci_mode" -eq 0 && -s "${NVM_DIR:-$HOME/.nvm}/nvm.sh" ]]; then
	export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
	# shellcheck disable=SC1091
	. "$NVM_DIR/nvm.sh" >/dev/null
	nvm use 22 >/dev/null || { echo "nvm: Node 22 is not installed (nvm install 22)" >&2; exit 2; }
fi
if [[ -s "$HOME/.cargo/env" ]]; then
	# shellcheck disable=SC1091
	. "$HOME/.cargo/env"
fi

# Build-time values for the app and cap-cli. Loaded silently, never echoed.
load_build_env() {
	if [[ -f "$repo_root/.env.loom" ]]; then
		set -a
		# shellcheck disable=SC1091
		. "$repo_root/.env.loom"
		set +a
	fi
	export LOOM_SERVER_URL="${LOOM_SERVER_URL:-http://localhost:8080}"
}

skip() { echo "SKIP: $*" >&2; return 77; }

mongo_container=""
cleanup() {
	if [[ -n "$mongo_container" ]]; then docker compose -f "$mongo_container" down -v >/dev/null 2>&1 || true; fi
}
trap cleanup EXIT

start_mongo() {
	[[ -n "${MONGODB_TEST_URI:-}" ]] && return 0
	local mode="$mongo_mode"
	[[ "$mode" == auto ]] && mode=memory
	[[ "$mode" == memory ]] && return 0
	mongo_container="loom-server/docker-compose.test.yml"
	docker compose -f "$mongo_container" up -d --wait >/dev/null || return 1
	export MONGODB_TEST_URI="mongodb://127.0.0.1:27018/?directConnection=true"
	return 0
}

need_server() { [[ -f loom-server/package.json ]] || skip "loom-server/ not scaffolded yet (W2)"; }
server_deps() { [[ -d loom-server/node_modules ]] || (cd loom-server && npm ci); }

step_env() {
	local ok=0
	[[ "$repo_root" == *" "* ]] && echo "WARN: repo path contains a space; native build scripts (cmake, pkg-config) may fail: $repo_root"
	node -v | grep -q '^v22\.' || { echo "Node 22 required, found $(node -v)"; ok=1; }
	for tool in bun cargo rustup actionlint git; do command -v "$tool" >/dev/null || { echo "missing: $tool"; ok=1; }; done
	actionlint --version | head -1 | grep -q '^1\.7\.' || { echo "actionlint 1.7.x required"; ok=1; }
	for tc in "$root_toolchain" "$gpui_toolchain"; do
		if ! rustup run "$tc" rustc --version >/dev/null 2>&1; then
			if [[ "$install_missing" -eq 1 ]]; then rustup toolchain install "$tc" --profile minimal --component rustfmt,clippy || ok=1
			else echo "missing toolchain $tc: rustup toolchain install $tc --profile minimal --component rustfmt,clippy"; ok=1; fi
		fi
	done
	if ! rustup component list --installed --toolchain "$root_toolchain" 2>/dev/null | grep -q '^rustfmt'; then
		if [[ "$install_missing" -eq 1 ]]; then rustup component add rustfmt clippy --toolchain "$root_toolchain" || ok=1
		else echo "missing rustfmt/clippy for $root_toolchain: rustup component add rustfmt clippy --toolchain $root_toolchain"; ok=1; fi
	fi
	local free_gb
	free_gb="$(df -g "$repo_root" | awk 'NR==2 {print $4}')"
	[[ "${free_gb:-0}" -ge 10 ]] || { echo "less than 10 GB free (${free_gb} GB): stop condition in 05 brief"; ok=1; }
	return "$ok"
}

step_secret_scan() {
	# Prints file:line only, never the matched text.
	local hits
	hits="$(git grep -nI -E 'mongodb\+srv://[A-Za-z0-9._-]+:[^<@[:space:]]+@|GOCSPX-[A-Za-z0-9_-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|AIza[0-9A-Za-z_-]{35}' -- . ':!*.pdf' ':!docs/loom/*.txt' | cut -d: -f1,2)"
	[[ -z "$hits" ]] || { echo "possible secrets at:"; echo "$hits"; return 1; }
	git ls-files --error-unmatch .env .env.loom loom-server/.env >/dev/null 2>&1 && { echo ".env file is tracked"; return 1; }
	return 0
}

step_actionlint() { actionlint -no-color; }

step_release_scripts() {
	shopt -s nullglob
	local loom_tests=(scripts/loom-*.test.mjs)
	node --test scripts/prepare-gpui-dependency.test.mjs scripts/build-macos-packages.test.mjs scripts/bundle-gpui.test.mjs scripts/finalize-macos-packages.test.mjs "${loom_tests[@]}"
}

step_server_lint() { need_server || return; server_deps && (cd loom-server && npm run lint); }
step_server_typecheck() { need_server || return; server_deps && (cd loom-server && npm run typecheck); }
step_server_test() { need_server || return; server_deps && start_mongo && (cd loom-server && npm test); }
step_e2e_web() {
	need_server || return
	[[ -f loom-server/playwright.config.ts ]] || skip "Playwright harness not written yet (W4b)" || return
	server_deps && start_mongo || return 1
	(cd loom-server && npx playwright install chromium && npm run test:e2e)
}
step_links() {
	need_server || return
	[[ -n "${LOOM_TEST_VIDEO_ID:-}" ]] || skip "LOOM_TEST_VIDEO_ID not set" || return
	server_deps && (cd loom-server && npx playwright install chromium && LOOM_LINKS=1 npx playwright test links)
}

step_native_deps() {
	[[ "$(uname -s)" == Darwin ]] || skip "macOS only" || return
	RUST_TARGET_TRIPLE="$host_target" node scripts/setup.js
}

step_cap_regression_root() {
	cargo fmt --check &&
		cargo test --locked -p cap-utils -p cap-cli-install --lib &&
		cargo test --locked -p cap --bin cap automation::tests::studio_recording_duration_conditions_use_recorded_media &&
		cargo test --locked -p cap --bin cap record::tests &&
		cargo test --locked -p cap --bin cap recordings::tests &&
		cargo test --locked -p cap --bin cap automation::tests::cli_save_to_location &&
		cargo test --locked -p cap --bin cap export::tests::instant_export_preserves_a_hard_link_to_the_recording &&
		cargo test --locked -p cap --test cli recordings_list &&
		cargo test --locked -p cap --test cli project_config_get_without_file_returns_default &&
		cargo test --locked -p cap-recording --lib -- --test-threads=1 &&
		cargo test --locked -p cap-enc-ffmpeg -p cap-camera-ffmpeg
}

step_cli_tests() {
	local pkgs=(-p cap)
	[[ -d crates/loom-core ]] && pkgs+=(-p loom-core)
	cargo test --locked "${pkgs[@]}" &&
		if grep -q 'loom-test-endpoints' apps/cli/Cargo.toml; then cargo build --locked -p cap --features loom-test-endpoints; fi
}

prepare_gpui() { node scripts/sync-desktop-versions.mjs && ./scripts/prepare-gpui-dependency.sh; }

step_gpui_check() {
	load_build_env
	prepare_gpui && cargo +"$gpui_toolchain" check --manifest-path apps/desktop-gpui/Cargo.toml --locked --target "$host_target" --all-targets
}

step_gpui_test() {
	load_build_env
	prepare_gpui || return 1
	local frameworks="$repo_root/apps/desktop-gpui/target/$host_target/debug/Frameworks"
	mkdir -p "$frameworks" && ln -sfn "$repo_root/target/Frameworks/Spacedrive.framework" "$frameworks/Spacedrive.framework"
	local m=(--manifest-path apps/desktop-gpui/Cargo.toml --locked --target "$host_target")
	cargo +"$gpui_toolchain" test "${m[@]}" --bin cap-gpui &&
		cargo +"$gpui_toolchain" test "${m[@]}" -p cap-gpui-kernels &&
		cargo +"$gpui_toolchain" test "${m[@]}" -p cap-glass &&
		cargo +"$gpui_toolchain" test "${m[@]}" -p cap-i18n-build
}

step_clippy() { cargo clippy --workspace --all-features --locked -- -D warnings; }

step_bundle() {
	[[ "$(uname -s)" == Darwin ]] || skip "macOS only" || return
	load_build_env
	local identity="${LOOM_SIGNING_IDENTITY:--}"
	CARGO_PROFILE_RELEASE_DEBUG=0 CARGO_PROFILE_RELEASE_STRIP=symbols ./scripts/build-desktop-binaries.sh "$host_target" || return 1
	APPLE_SIGNING_IDENTITY="$identity" CI=false node scripts/bundle-gpui.mjs "$host_target" --bundles app,dmg || return 1
	local bundle="apps/desktop-gpui/target/$host_target/release/bundle"
	local apps=("$bundle"/macos/*.app)
	[[ ${#apps[@]} -eq 1 && -d "${apps[0]}" ]] || { echo "expected one .app in $bundle/macos"; return 1; }
	codesign --verify --deep --strict --verbose=2 "${apps[0]}" || return 1
	if [[ -f scripts/loom-smoke-cli.mjs ]]; then
		node scripts/loom-smoke-cli.mjs --cli "${apps[0]}/Contents/MacOS/cap-cli" --arch arm64
	else
		"${apps[0]}/Contents/MacOS/cap-cli" --version && "${apps[0]}/Contents/MacOS/cap-cli" targets --json >/dev/null
	fi
}

step_desktop_e2e() {
	[[ -f scripts/loom-e2e-desktop.mjs ]] || skip "scripts/loom-e2e-desktop.mjs not written yet (W19)" || return
	node scripts/loom-e2e-desktop.mjs --json --out "$out_dir/desktop-e2e.json"
}

run_step() {
	local name="$1" fn="step_${1//-/_}" log start status label
	log="$out_dir/$(printf '%02d' "$2")-$1.log"
	if [[ "$skip_list" == *",$name,"* ]]; then printf '%s\tSKIP\t0\t--skip\n' "$name" >>"$summary_tsv"; skips=$((skips + 1)); return; fi
	declare -F "$fn" >/dev/null || { echo "unknown step: $name" >&2; exit 2; }
	printf '==> %-22s' "$name"
	start=$SECONDS
	"$fn" >"$log" 2>&1
	status=$?
	case "$status" in
	0) label=PASS ;;
	77) label=SKIP; skips=$((skips + 1)) ;;
	*) label=FAIL; failures=$((failures + 1)) ;;
	esac
	printf '%s (%ss)\n' "$label" "$((SECONDS - start))"
	printf '%s\t%s\t%s\t%s\n' "$name" "$label" "$((SECONDS - start))" "$(tail -1 "$log" | tr '\t' ' ' | cut -c1-160)" >>"$summary_tsv"
	if [[ "$label" == FAIL ]]; then
		tail -40 "$log" | sed 's/^/    /'
		[[ "$keep_going" -eq 1 ]] || finish
	fi
}

finish() {
	{
		echo "# Local CI $run_id"
		echo
		echo "Commit: $(git rev-parse --short HEAD)$(git diff --quiet || echo ' (dirty)')"
		echo
		echo "| Step | Result | Seconds | Last log line |"
		echo "| --- | --- | --- | --- |"
		awk -F'\t' '{printf "| %s | %s | %s | %s |\n", $1, $2, $3, $4}' "$summary_tsv"
		echo
		echo "Logs: $out_dir/"
	} >"$out_dir/summary.md"
	node -e 'const fs=require("fs");const [tsv,out]=process.argv.slice(1);const rows=fs.readFileSync(tsv,"utf8").trim().split("\n").filter(Boolean).map(l=>{const [step,result,seconds,last]=l.split("\t");return {step,result,seconds:Number(seconds),last};});fs.writeFileSync(out,JSON.stringify({rows},null,2)+"\n");' "$summary_tsv" "$out_dir/summary.json"
	cat "$out_dir/summary.md"
	if [[ "$failures" -gt 0 ]]; then exit 1; fi
	if [[ "$strict" -eq 1 && "$skips" -gt 0 ]]; then echo "strict: $skips step(s) skipped" >&2; exit 1; fi
	exit 0
}

index=0
for step in "${steps[@]}"; do
	index=$((index + 1))
	run_step "$step" "$index"
done
finish
```

---

## Appendix D — spike scripts S3 and S5 (added by GAPS G24; Phase 0, before W9)

### `scripts/loom-spike-youtube-upload.mjs` (S3; also used for S4 and the shared-channel question)

Node 22 ESM, no dependencies (`node:http`, `node:crypto`, `node:fs`, global `fetch`). Run by the **human** on the
build Mac (the Google sign-in cannot be automated, 05 rules):

```
set -a; . ./.env.loom; set +a          # LOOM_GOOGLE_DESKTOP_CLIENT_ID / _SECRET, never echoed
node scripts/loom-spike-youtube-upload.mjs --file <video.mp4> [--title "Loom spike S3"] [--keep-token]
```
1. `http.createServer` on `127.0.0.1:0`; `redirect_uri = http://127.0.0.1:<port>`.
2. PKCE: verifier = 64 random bytes base64url (86 chars), challenge = base64url(sha256(verifier)); `state` = 32
   random bytes base64url.
3. Print (and `open`/`start`) `https://accounts.google.com/o/oauth2/v2/auth?client_id=…&redirect_uri=…&response_type=code&scope=openid%20email%20https://www.googleapis.com/auth/youtube.upload%20https://www.googleapis.com/auth/youtube.readonly&code_challenge=…&code_challenge_method=S256&state=…&access_type=offline&prompt=consent%20select_account`
   (identical to desktop-b `oauth::authorization_url`).
4. On the callback: reject a wrong `state` (400) and keep waiting; on `error=` print it and exit 1; else exchange the
   code at `https://oauth2.googleapis.com/token` (form: code, client_id, client_secret, redirect_uri,
   grant_type=authorization_code, code_verifier).
5. `GET https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true` → print channel id and title (or the
   Google error `reason`, e.g. `youtubeSignupRequired`).
6. Resumable upload exactly as desktop-b 5.4 (`uploadType=resumable&part=snippet,status`, `privacyStatus:"unlisted"`,
   `selfDeclaredMadeForKids:false`, `embeddable:true`, 8 MiB chunks), printing percent.
7. Print `{"videoId","channelId","channelTitle","privacyStatus","uploadStatus"}` as one JSON line. Never print the
   access token, refresh token, code, verifier or session URL.
8. Unless `--keep-token`, revoke the refresh token at `https://oauth2.googleapis.com/revoke`.

Human follow-ups recorded in the run report: the video shows as Unlisted in YouTube Studio (S3); a file exported by
`cap-cli export` from the unmodified app plays on YouTube without re-encode problems (S4); repeat step 5 while signed
in as a **Manager** of a shared brand channel to answer the scope's "shared channel needs Owner" question.
The resulting video ID becomes the repo variable / `.env.loom` value `LOOM_TEST_VIDEO_ID` for LNK-01/02.

### `scripts/loom-spike-wake.sh <base-url>` (S5)

`curl -s -o /dev/null -w '%{http_code} %{time_total}\n' --max-time 180 "$1/healthz"` once after the Render service has
been idle for 20 minutes, then once more immediately. Record both lines in the run report; if the first is > 90 s,
the owner decides between raising the desktop/web 90 s budgets and a paid Render instance (02 S5).

S2 (Screen Recording permission survives a second self-signed build) is a manual check after the first two
`scripts/loom-release-local.sh --no-publish` builds; record the result in the run report and E2E-18's note.

---

## Edits by the completeness critic (10 Dec 2026, see `GAPS.md`)

- **G10:** `crates/loom-core` is created in W19 by moving desktop-b's core files (rules in desktop-b 14.6), not
  written from scratch; the cross-spec dependency paragraph in section 0 is rewritten. loom-core may depend on
  `cap-project` (path crate) and must not depend on any other `cap-*` crate or `workspace-hack`.
  Post-move type names follow desktop-b (`Endpoints { auth, token, revoke, api, upload }`, `ClientConfig`,
  `YouTubeEnv`, `run_job`, `LoomUpload`); section 1.4's `GoogleEndpoints`/`TokenSource`/`upload_and_record` are
  thin wrappers W19 may add for the CLI.
- **G11:** keychain item is service `com.cosmoxyn.loom.youtube`, account `refresh_token` (desktop-b 5.1).
- **G13:** mock switch names unified: Cargo feature `loom-test-endpoints` (`apps/cli`, `apps/desktop-gpui`) →
  `loom-core/test-endpoints`; env `LOOM_TEST_YOUTUBE_API_BASE`, `LOOM_TEST_GOOGLE_TOKEN_URL`,
  `LOOM_TEST_YOUTUBE_ACCESS_TOKEN` (CLI only).
- **G14:** the "exclusive lock on that file" is `<project>/.loom-upload.lock` via `fs2` (`state::try_lock`), and
  the CLI writes `origin: "cli"` in `loom-upload.json`.
- **G15:** `scripts/loom-mock-youtube.mjs` answers `POST /api/videos` with server.md `VideoJson` (`id`, not `watchId`)
  and validates the body like the real server.
- **G16:** `LOOM_TEST_MONGODB_URI` renamed to `MONGODB_TEST_URI` everywhere (server.md's name); Docker mode uses
  `loom-server/docker-compose.test.yml` (`mongo:8.0`), not `docker run mongo:7.0`; `--mongo auto` = URI if set,
  else memory (the Appendix C draft was updated).
- **G17:** step `e2e-web` runs `npm run test:e2e` (SI + API + WP suites) and checks `loom-server/playwright.config.ts`.
- **G18/G23:** step `links` sets `LOOM_LINKS=1`; LNK-01…LNK-08 specified in section 2.6.
- **G19:** `loom-ci.yml` job `server` is the only server workflow (server.md's `loom-server.yml` is dropped).
- **G24:** Appendix D specifies spikes S3/S4/S5 (and S2's manual check).
- **G32:** DSK-06 expects `transcriptSegments` (or no transcript field), never `transcript: ""`.
- **G28 (needs owner):** the scope's setup step 5 ("turn on Actions, add GitHub secrets") is replaced by `.env.loom`
  on the build Mac/Windows PC plus D5's local release scripts; SEC-08 ("release created by our workflow run") cannot
  pass while Actions is off and must be restated by the owner (proposal in GAPS.md).
