# Desktop spec B: YouTube, share, Recordings statuses, Team videos, transcript, strings

**Covers:** W9, W10, W11, W11b, W12, W13, W14, W15 (plan IDs D1–D8, E1, E2, F1, G1) in `apps/desktop-gpui`.
**Read at:** branch `loom`, `cap-v0.6.3-1-g79ce57d8f5` (10 Dec 2026).
**Paths:** relative to `apps/desktop-gpui/` unless they start with `/` (repo root) or `crates/`.
**Precedence:** `01-scope` (29 Nov) wins over 02–07 (21 Nov). Where this spec departs from 02/04/06, it says so and why.

---

## Repo rules every implementer must follow (from `/AGENTS.md`, via `/CLAUDE.md`)

- **No code comments by default.** The comments inside this spec's code blocks explain the spec. **Do not copy them into source.** A comment is allowed only for non-obvious context found while fixing a bug. This applies to Rust and TOML.
- **Write the clippy-clean form the first time** (AGENTS.md table):
  - no `dbg!`;
  - no `let _ = unit_fn();`;
  - use `Instant`/`Duration` `saturating_sub`, never `a - b` (this matters for token expiry);
  - collapse nested ifs;
  - use `.is_empty()`, `clamp` and `&[T]`/`&str` parameters;
  - handle every `Result` (`let _ = result_fn();` is the allowed escape for `Result` only).
  - Never silence a lint with `#[allow(..)]`. This is why section 10.3 uses `const` flags instead of dead-code allowances.
- **After every Rust edit:** `cargo fmt --all` and `cargo check --locked --bin cap-gpui` in `apps/desktop-gpui`.
- **Never start dev servers or Docker services** (`bun run dev*`). The tests use in-process mocks only.
- **Commit trailers conflict, so resolve it before the run.** AGENTS.md says "never add Co-authored-by trailers" and asks for conventional commit prefixes. The 05 brief asks for `"<task ID>: <summary>"`. The harness asks for a Co-Authored-By trailer. The orchestrator or owner must pick one convention.

---

## 0. Facts that differ from the planning docs (read first)

| Planning docs say | Code at cap-v0.6.3 actually has | Consequence |
|---|---|---|
| `src/recordings_overlay.rs::share_recording` renders, then calls `upload::upload_exported_video` | **No such file.** Studio Share is `EditorWindow::start_link_export` in `src/editor_export.rs:1179`. It renders, then calls `crate::upload::upload_exported_video` at `src/editor_export.rs:1333`. | W11 edits `editor_export.rs`. |
| `src/automation.rs` runs the Upload automation | **No automation runner in the GPUI app** (`src/screenshot.rs:12`: "no automation runner here"). The Automations page only edits rules (`src/settings_pages.rs:5676` `enum ActionType`). The Upload action runs in the bundled CLI: `/apps/cli/src/automation.rs:181` → `crate::upload::upload_video_path` (Cap's server). | Nothing to do in the desktop app for D5. The CLI reroute is B4/W19 (spec C). Flag: the YouTube core must stay free of gpui types so W19 can move it into a crate (section 13). |
| `upload/queue.rs` is the share queue with retry/cancel | `src/upload/queue.rs` is the **Instant Mode** segment-upload queue (`STATE_FILE = "instant-upload.json"`, `queue.rs:13`; `status()` returns `None` for Studio recordings, `queue.rs:1186-1189`). Studio Share has no queue: the editor's export task owns the upload and closing the export cancels it (`editor_export.rs:660-675`). | Build a separate YouTube job manager (`src/youtube/upload.rs`). Copy queue.rs patterns (atomic state file, reconcile loop, UI refresh loop). Do not reuse its types. |
| Copy link uses `https://youtu.be/<id>` written to sharing metadata (02 D6, 04 DT-16) | Scope (29 Nov): Copy link gives `https://<server>/v/<id>` (our random ID). It never gives the YouTube URL. | `RecordingMeta.sharing.link` = **watch URL**. The YouTube video ID lives only in `loom-upload.json`. DT-16 is restated in section 10. |
| "Settings → Recordings" is new | **It already exists:** `Page::Recordings` (`src/settings_window.rs:94`), `render_recordings` (`:2408`), rows `render_recording_row` (`:2895`), actions `render_recording_actions` (`:3083`). | W11b extends the existing page with a status pill and actions. It does not add a new page. |
| auto-transcribe setting | **No auto-transcribe setting exists** (grep finds none). Models: `transcription::models_dir()`; selection lives in store section `"gpui"`, key `"selectedTranscriptionModel"` (`src/transcription.rs:128-130`). | Scope req. 10 ("if a model is installed, transcript is generated") applies: generate before upload when a model is installed. No new toggle. |
| Build with Rust 1.88 | `rust-toolchain.toml` uses `channel = "stable"` and needs ≥1.89 (gpui deps). CI pins **1.95.0** (`/.github/workflows/ci.yml:399`). This machine has `stable` = rustc **1.100.1**, which the toolchain file selects automatically. | Use the toolchain file. Never pass `+1.88.0` for this app. |
| — | `Cargo.toml:303-310` patches gpui to **`../../../zed-cap`** (a sibling of the repo). **It is not present.** `/scripts/prepare-gpui-dependency.sh` clones it. No `target/` exists yet, and `/target/native-deps` (ffmpeg) is missing. | Nothing in this app compiles until W1 has run (section 2.1). |

---

## 1. The existing code you will touch

### 1.1 Share path (Studio) – `src/editor_export.rs`

- `pub enum ExportDestination { File, Clipboard, Link }` (`:59-63`). `Link` is "Share".
- `pub enum ExportPhase { Idle, ChoosingFile, Starting, Rendering, Copying, Uploading, Done, Failed }` (`:215-224`). `is_busy()` is at `:227`.
- `pub struct ExportUi` (`:241-287`). Share fields: `phase`, `cancel: Arc<AtomicBool>`, `export_task`, `share_link: Option<String>`, `upload_progress: f32`, `copy_link_pressed`, `reuploading`, `auth_rejected`, `organization_id`.
- `ExportUi::complete_share_export(link, copy_link)` (`:454-464`). It sets `phase = Done` and `share_link`, then calls `copy_link(link)`. The caller writes the link to the clipboard and plays a sound (`:1375-1381`).
- `EditorWindow::copy_share_link` (`:687-706`) copies the link with `cx.write_to_clipboard(gpui::ClipboardItem::new_string(link))` and shows "Copied" for 2 s.
- `EditorWindow::close_export` (`:660-675`). **If busy, it sets `cancel = true`.** The upload dies with the window.
- `EditorWindow::start_link_export` (`:1179-1468`) runs these steps in order:
  1. Cap Pro gate: `!upgraded && duration >= 300` → `PRICING_URL` (`:1187-1191`).
  2. Disk budget: `confirm_export_resources` (`:1243`, fn at `:2982`).
  3. `run_export(...)` on gpui_tokio, with progress through a `flume` channel polled every 50 ms (`:1258-1307`).
  4. `crate::upload::upload_exported_video(project, org, |p| tx.send(p), cancel)` (`:1333`). Progress is polled the same way.
  5. `UploadResult::Success(link)` → reload `RecordingMeta.sharing` → `complete_share_export` (`:1367-1384`). The other arms handle NotAuthenticated, UpgradeRequired and errors, using `show_upload_failure` (`:3101`).
- `async fn run_export(project_path, project, format, cursor_only, fps, width, height, compression, custom_bpp, gif_quality, optimize, turbo, force, save_path, progress_tx, cancel) -> Result<PathBuf, String>` (`:3226-3318`). It is private. W11 makes it `pub(crate)` for background renders.
- `render_export_overlay` (`:2684-2965`) shows the progress, then **Copy link** (`"export-copy-link"`, about `:2909-2938`) and **Open link** (`"export-open-link"`).
- `render_reupload_button` (`:595-631`) is shown in the editor header when `self.sharing.is_some()` (`src/editor_window.rs:10816-10818`). `EditorWindow.sharing: Option<cap_project::SharingMeta>` is at `src/editor_window.rs:1663`.

### 1.2 Cap's uploader – `src/upload.rs` (leave it in place)

- `pub enum UploadResult { Success(String), NotAuthenticated, UpgradeRequired }` (`:54-58`).
- `pub async fn upload_exported_video(project_path, organization_id, progress: impl Fn(f64), cancel: Arc<AtomicBool>) -> Result<UploadResult, String>` (`:1366-1390`), with the body at `:1392-1546`. It writes `RecordingMeta.upload = UploadMeta::SinglePartUpload{..}` and then `meta.sharing = Some(SharingMeta { link, id, content_hash: None })` + `meta.save_for_project()` (`:1500-1507`). **This is how the link reaches the recording.**
- Useful patterns to copy (do not call them; they are private):
  - Google resumable-upload handling: `put_presigned_part` (`:2308-2402`) sends `Content-Range: bytes {offset}-{end}/{total}` and accepts `308` (`upload_status_ok`, `:2722-2733`).
  - `read_chunk` (`:2687`).
  - `is_network_error` (`:2735`).
  - Cancel race: `tokio::select! { biased; () = wait_for_export_cancel(cancel) => .., result = .. }` (`:2218-2234`).
  - `upload_client()` (`:2552`): connect timeout 15 s, keepalive 30 s, pool idle 30 s.
- Do **not** delete Cap's upload code or its tests (DT-21; B4 owns the CLI).

### 1.3 Queue (Instant) – `src/upload/queue.rs` (pattern source only)

- State file: `read_state` (`:192-209`) and `write_state` (`:211-247`). The write goes to temp file `.instant-upload-<uuid>.tmp`, then `sync_all`, `rename`, a directory fsync on unix, and `STATE_CHANGED.notify_one()`. Reads reject symlinks and reparse points (`regular_file`, `:155-168`) and cap the size at 64 KiB.
- `UploadState::fail` (`:125-142`) backs off at 30 s × 2^n, with at most 5 automatic attempts.
- `Manager<B: UploadBackend>` (`:567`) uses `reconcile()` (`:1034`) to scan `crate::library::known_recordings_dirs()` and resume pending uploads, with at most 2 jobs.
- `init(cx)` (`:1148-1184`) does three things:
  - spawns `manager().run()` on gpui_tokio;
  - starts a UI refresh loop that waits on `STATE_CHANGED`, sleeps 2 s, then calls `main.refresh_open_library` and `settings.refresh_recordings`;
  - registers `on_app_quit` shutdown.
- `main.rs:513` calls `upload::queue::init(cx)`.
- Retry and cancel UI today exist only for Instant rows. Settings → Recordings shows `"recording-reupload"` → `queue::retry` (`settings_window.rs:3122-3150`). Main window Recents shows `"lib-rec-retry"` (`main_window.rs:5016-5040`).

### 1.4 Sharing metadata on the recording

- `crates/project/src/meta.rs:82` defines `pub struct SharingMeta { id: String, link: String, content_hash: Option<String> }`. It is stored in `<project>.cap/recording-meta.json` as `"sharing"`.
- `RecordingMeta { pretty_name, sharing: Option<SharingMeta>, inner, upload: Option<UploadMeta>, .. }` (`meta.rs:110-122`). Use `RecordingMeta::load_for_project(&Path)` and `meta.save_for_project()`. `output_path()` (`meta.rs:354`) gives `<project>/output/result.mp4` for Studio.
- How the link is read:
  - `library::RecordingItem.sharing: Option<String>` = `meta.sharing.link` (`src/library.rs:253`, filled at `:364`).
  - Settings → Recordings shows **Open link** for Studio rows with `sharing` (`settings_window.rs:3097-3107`).
  - Main Recents shows `"lib-rec-link"` (`main_window.rs:5008-5015`).
  - The editor shows the Reupload button.
- **Writing `SharingMeta { id: <watchId>, link: <watchUrl> }` makes every existing "Open link" affordance open our watch page with no other change.**

### 1.5 Auth helpers – `src/auth.rs`

- `pub enum AuthApiError { InvalidAuthentication, UpgradeRequired, Timeout, Status(StatusCode, String), Other(String) }` (`:78-84`).
- `pub fn server_url() -> String` (`:258`) returns `general_settings.serverUrl`, or `DEFAULT_SERVER_URL` (`store.rs:944`, which W6 changes).
- `pub async fn authed_request(method, path, body: Option<Value>) -> Result<reqwest::Response, AuthApiError>` (`:391`). It adds the Bearer token from the store, maps 401 to `InvalidAuthentication`, and uses a shared client with a 45 s timeout (`:338-341`; W8 raises it to 90 s).
- `UploadRequestContext` (`:274-332`) pins server and user for the length of an upload.
- Loopback listener pattern (copy it for YouTube OAuth; do not make these `pub` because W8 owns `auth.rs`):
  - `start_local_callback` (`:543`): std `TcpListener::bind("127.0.0.1:0")`, non-blocking, on a thread.
  - `handle_callback_connection` (`:608`).
  - `read_request_target` (`:648`): reads the whole header block before replying.
  - `SIGN_IN_TIMEOUT` = 15 min (`:45`).
  - `CALLBACK_HTML` (`:17`).

### 1.6 Store – `src/store.rs`

- Use `store_section(name) -> Map` (`:437`), `set_store_setting(section, key, value) -> bool` (`:470`), `set_store_value(section, Value|Null) -> bool` (`:489`) and `update_store_section(section, FnOnce(&mut Map)->bool) -> bool` (`:503`).
- Use `auth_snapshot() -> AuthSnapshot { server_url, token, .. }` (`:1731`). `store_section("auth")["user_id"]` is the signed-in user ID.
- Tests: `store::set_test_tauri_store_path(Some(path))` (`:288`) is a **thread-local** override. Tests that touch the store must run on a current-thread tokio runtime and must not read the store inside `spawn_blocking`.
- `store::new_uuid_v4()` (`:1846`) is **not a CSPRNG** (its own comment says so). Never use it for PKCE or OAuth state.

### 1.7 Mock HTTP test pattern – `src/upload/verify_tests.rs`

- **No mock crate.** `MockCap` (`:375-560`) is a hand-written HTTP/1.1 server on **`tokio::net::TcpListener::bind("127.0.0.1:0")`** (`:392-421`).
  - `read_head` (`:1031`) parses requests and `respond` (`:1061`) writes replies.
  - Fault rules: `Fault::{Status, Reset(frac), Outage, Delay, Hang, Trip}` (`:141-157`).
  - Request log with `count(method, fragment)` and a `timeline()`.
- `virtual_time(fut)` (`:87-121`) runs on a **current-thread** runtime with `start_paused(true)` plus an activity ticker. This is complex, and you do not need it if retry delays are injectable (section 6.7).
- `Scratch::new(tag)` + `Scratch::sign_in(server_url)` (`:1097-1138`) write a temporary store file with `general_settings.serverUrl` and `auth.secret.api_key`, then call `set_test_tauri_store_path`.
- `studio_project(root)` (`:1150-1168`) builds a fake `.cap` bundle: `recording-meta.json` plus `output/result.mp4`. The MP4 is the `SAMPLE_MP4` fixture padded with a `free` box. The fixture is `include_bytes!("../../../media-server/src/__tests__/fixtures/test-with-audio.mp4")` (it exists, 12,431 bytes). Tests that probe media call `ffmpeg::init().unwrap()` first.
- Dev-deps already present (`Cargo.toml:185-202`): tokio with `rt-multi-thread, time, test-util, net, io-util, macros`, plus `tempfile`.
- All its items are `pub(super)`, so **`crate::youtube` cannot reuse them**. Use the new generic `src/loom_mock.rs` (section 4.1, item 7).

### 1.8 Settings window and pages

- `src/settings_window.rs:89-104` has `pub enum Page { General, Quality, Shortcuts, Cli, Recordings, Screenshots, Automations, Transcription, Integrations, License, Experimental, Feedback, Changelog }`.
  - `Page::ALL` (`:106-121`) sets the sidebar order.
  - `label()` (`:125`) uses `tr::settings::nav::*`.
  - `slug()` (`:144`) and `icon()` (`:166`) give the slug and the `"icons/*.svg"` icon.
  - `from_slug()` (`:184`).
  - Test `assert_eq!(Page::ALL.len(), 13)` (`:5119`).
- Render dispatch is the `match self.page` at `:2383-2397`. Per-page loading on navigation goes through `page_shown` (`:984`) → `self.pages_shown(window, cx)` (`settings_pages.rs:490`).
- `SettingsWindow` fields (`:714-765`): `pub(crate) theme`, `pub(crate) page`, `pub(crate) pages: settings_pages::PagesState`, `recordings: Recordings`, and so on.
- Helpers usable from other modules (all `pub(crate)`):
  - `section(title: &'static str, description: Option<&'static str>, right: Option<AnyElement>, children: Vec<AnyElement>)` (`:4729`);
  - `card(padded)` (`:4740`);
  - `rows(..)`;
  - `setting_row(..)`;
  - `button(id, (ButtonVariant, Option<icon>), label, disabled, cx, on_click: Fn(&mut Self, &mut Window, &mut Context<Self>))` (`:4839`).
- **Private, and needed by new pages:** `spawn_tokio` (`settings_pages.rs:861`), `info_dialog` (`:889`) and `render_sign_in_required` (`:5123`). The scaffold makes them `pub(crate)`.
- **Page to copy (small, async, buttons, error, retry): the CLI page.**
  - `cli_refresh` (`settings_pages.rs:2211-2226`): set state to `None`, call `cx.spawn_in(window, ..)` → background work → `this.update_in(cx, |this, window, cx| { ..; cx.notify(); window.refresh(); })`.
  - `render_cli` (`:2266-2313`): `None` → skeleton block, `Some(Err)` → red text + Retry button, `Some(Ok)` → content, all inside `self.section(..)` → `self.card(true)`.
- **Page to copy (connect / waiting / disconnect / error over HTTP): the Google Drive page.**
  - `gdrive_connect` (`settings_pages.rs:4700`) calls `spawn_tokio(window, cx, future, |this, result, window, cx| ..)`.
  - `gdrive_wait_for_connection` (`:4747`) polls.
  - `gdrive_disconnect` (`:4922`).
  - `render_gdrive_config` (`:5323-5508`) builds the card with Primary / Gray / Destructive buttons and a red error line.
- **Text input with events:** `PagesState::new` (`settings_pages.rs:375-401`).
  - Create the field with `cx.new(|cx| ui::TextInputState::single_line(window, cx))`, then `cx.subscribe(&input, |this, input, event, cx| ..)`.
  - The handler matches `ui::TextInputEvent::{Changed, Confirmed, Cancelled}` (`:528-552`).
  - The search field is drawn with `ui::TextInput::search(&theme, "id", &input)` (`settings_window.rs:2800`).
- **List with paging:** the Recordings page (`settings_window.rs:2825-2893`) builds rows into a `Vec<AnyElement>` first, then the bordered card and a "Load more" button.
- Icons: use only icons that are already embedded (`src/assets.rs`). Useful ones: `video.svg`, `user-round.svg`, `link.svg`, `copy.svg`, `message-bubble.svg`, `trash.svg`, `rotate-ccw.svg`, `cloud-upload.svg`, `refresh-cw.svg`, `search.svg`, `play-circle.svg`. `assets.rs:315 ICON_SOURCES` lists the files scanned for icon references. Add new UI files there.

### 1.9 Recordings listing

- `library::list_recordings() -> Vec<RecordingItem>` (`src/library.rs:~437`) scans `library::known_recordings_dirs()` (`:100`), newest first.
- `RecordingItem { path, mode, status, upload: Option<queue::UploadState>, clip_count, pretty_name, sharing: Option<String>, sort_time_millis, thumbnail, thumbnail_version }` (`:239-258`).
- In Settings, `Recordings` (`settings_window.rs:383`) holds `items: Option<Vec<RecordingRow>>`, a tab, a search field, paging, and these tasks: `scan`, `decode` and `tick`.
- `refresh_recordings` (`:1019`) scans on the background executor. `arm_recordings_poll` (`:1165`) re-scans every 2 s while any row `is_active()`.

### 1.10 Transcript APIs

- Captions live in `<project>/project-config.json` and load with `cap_project::ProjectConfiguration::load(project_path)` (`crates/project/src/configuration.rs:3467`).
  - `project.captions: Option<CaptionsData { segments: Vec<CaptionSegment{ id, start: f32, end: f32, text, words }>, settings, source_timed }>` (`:3062`, `:2811`, `:2667`) is in **source time**.
  - `project.timeline.caption_segments: Vec<CaptionTrackSegment{ id, start: f64, end: f64, text, .. }>` (`:2203`, `:2253`) is the **output-time** track after cuts. It is derived by `transcription::derive_caption_track_segments` (`src/transcription.rs:2437`).
- Generation:
  - `transcription::transcribe_blocking(project_path, model, language, timeline, recording_durations) -> Result<Transcript, String>` (`:2192`); `NO_SPEECH` (`:2354`).
  - The editor flow is `EditorWindow::generate_transcript(show_captions: bool, window, cx)` (`src/editor_tabs.rs:3687`). It uses `begin_generation`/`finish_generation` (`transcription.rs:443-480`) and `apply_generated_captions` (`editor_tabs.rs:3881`). With `show_captions = false`, it keeps `captions.settings.enabled` unchanged, so captions are **not burned into the render**.
  - Progress is readable with `transcription::ui_snapshot(path).generating`.
- Model state:
  - `refresh_downloaded_models()` (`:323`) refreshes the list.
  - `ui_snapshot(path).downloaded: HashSet<String>` holds downloaded models.
  - The editor's selected model and language are `EditorWindow::selected_caption_model().name` (`editor_tabs.rs:3564`) and `self.sidebar.caption_language`.

### 1.11 Instant Mode and screenshot Share

- `main_window::Mode { Instant, Studio, Screenshot }` (`src/main_window.rs:104`). `Mode::from_store()` defaults to **Instant** (`:140-145`).
- Places that offer Instant:
  - Mode pill buttons (`main_window.rs:6798-6800`).
  - Mode info cards (`:6214`, focus array `:2997`).
  - Mode-select window card (`src/mode_select_window.rs:315`).
  - Tray item (`src/tray.rs:510`, handler `:752`).
  - Hotkeys `StartInstantRecording` (`src/hotkeys.rs:995`) and the cycle Studio→Instant→Screenshot (`:1005-1011`).
  - Fallback `.unwrap_or(Mode::Instant)` (`src/app_windows.rs:1652`).
  - CLI and deeplink slugs (`src/main.rs:139`, `:721`).
  - Settings → Recordings "Instant" tab (`settings_window.rs:329-366`).
- Screenshot Share is the `"screenshot-share"` button (`src/screenshot_editor.rs:2988-2997`), which calls `share_screenshot` (`:2178`). Copy and Save sit just above it.

### 1.12 i18n

- `build.rs` calls `cap_i18n_build::build("locales")`. This generates `tr::a::b::c()` from `locales/en.toml` at compile time, so **a missing key is a compile error**.
- Placeholders such as `{name}` become function arguments, in order of first appearance. Plurals use `one` and `other`.
- Other locales fall back to English with a build *warning* (an error only with `CAP_I18N_STRICT=1`; `i18n-build/src/lib.rs:205,857`).
- Tests that constrain new keys:
  - `src/i18n/tests.rs:855 every_key_is_used_outside_the_catalog`: every en.toml key must appear as `tr::…` somewhere in `src/`. **Do not add a key before the code that uses it.**
  - `src/i18n/tests.rs:11 english_matches_the_literals_it_replaced` is a **catch-all**. Every key not claimed by a surface test prefix (`surface_tests.rs:16`, `settings_surface_tests.rs:6-22`, `dialogs_surface_tests.rs:3-14`, which includes `"upload."`, and the editor ones) must have a literal pair in that file. The count check is at `:507-526`. **New keys under existing prefixes break these counts.** All Loom keys therefore go under a new top-level `loom.` prefix with its own test file (section 9).
  - `translations_fit_their_width_budgets` (`tests.rs:744`) measures keys with `max_px`.

---

## 2. Build and test

### 2.1 One-time prerequisites (W1, from the repo root; outside this spec's file rules)

```sh
source "$HOME/.cargo/env"
export NVM_DIR="$HOME/.nvm"; . "$NVM_DIR/nvm.sh"            # Node 22
node scripts/setup.js                                        # downloads ffmpeg/native deps into /target/native-deps, writes /.cargo/config.toml (FFMPEG_DIR)
./scripts/prepare-gpui-dependency.sh                         # clones wingleeio/zed@5d1f83d9 into ../zed-cap and applies apps/desktop-gpui/patches/*.patch
# macOS: test binaries load ffmpeg via @executable_path/../Frameworks
mkdir -p apps/desktop-gpui/target/debug/Frameworks
ln -sfn "$PWD/target/Frameworks/Spacedrive.framework" apps/desktop-gpui/target/debug/Frameworks/Spacedrive.framework
```

`../zed-cap` resolves to `/Users/smeetpatel/COSMOXYN/OPERATIONS -PROJECTS/Cosmoxyn-Loom-Docs/zed-cap`, outside the repo. Keep 40 GB of disk free.

### 2.2 Commands (the same ones CI runs; `/.github/workflows/ci.yml:440-446`)

```sh
cd apps/desktop-gpui
cargo test --locked --bin cap-gpui                     # the whole app suite (DT-21 regression)
cargo test --locked --bin cap-gpui youtube::           # W9/W10/W11 (DSK-07..16 too)
cargo test --locked --bin cap-gpui team_api::          # W14 client (DT-19)
cargo test --locked --bin cap-gpui team_videos::
cargo test --locked --bin cap-gpui transcription::share_text   # W13 (DT-18)
cargo test --locked --bin cap-gpui i18n::              # W15 (DT-20) + Cap's i18n tests
cargo test --locked -p cap-i18n-build                  # catalogue builder
cargo check --locked --bin cap-gpui                    # after every edit
```

- **No cargo features** are needed. `--bin cap-gpui` matters: it avoids building `tests/editor_frame0.rs`, which needs a GPU. If W6 renames the `[[bin]]`, substitute the new name everywhere.
- After a dependency change (section 3), run **one** `cargo check` *without* `--locked` to update `apps/desktop-gpui/Cargo.lock`, and commit the lock file.
- Real-app tests stay ignored (`src/upload/real_app_tests.rs`). Do not run them with `--ignored`.

### 2.3 Time (not measured: nothing builds yet)

These are estimates from README `:23-28` and the suite size (2,117 test functions, 44 `#[ignore]`):

| Step | Estimate |
|---|---|
| First test build | 12–20 min, 7–10 GB `target/` |
| Incremental app-crate rebuild + link | ~30–90 s |
| Full `--bin cap-gpui` run | a few minutes |
| Filtered module run | seconds |

W1 must record the real numbers in the run report.

---

## 3. Crates in the workspace and proposed additions

`apps/desktop-gpui` is a **standalone workspace** (`Cargo.toml:1-8`). The root `[patch.crates-io]` reqwest fork does not apply.

| Need | Present? | Use |
|---|---|---|
| HTTP | `reqwest 0.12` (`json, multipart, stream, rustls-tls`; `Cargo.toml:167-172`) | Everything. `.form(&[..])` is available (serde_urlencoded is built in). |
| JSON | `serde 1 (derive)` and `serde_json 1` | yes |
| SHA-256 | `sha2 0.10` (`Cargo.toml:153`) | PKCE: `sha2::Sha256::digest(verifier.as_bytes())` |
| base64 | `base64 0.22` | `base64::engine::general_purpose::URL_SAFE_NO_PAD` |
| URL | no direct `url`; `reqwest::Url` re-exports url 2.5.8 | `reqwest::Url::parse_with_params`, `query_pairs()` |
| tokio | `tokio 1` (`rt, time`; more features unified from other crates) plus dev features `net, io-util, macros, test-util` | `tokio::time::sleep`, `tokio::sync::{watch, Mutex, Notify}`, `tokio::select!` (already used in non-test `upload.rs`) |
| time | `chrono 0.4` | `recordedAt` ISO strings and date labels |
| channels | `flume 0.11` | Loopback callback channel (same as auth.rs) |
| bytes | `bytes 1` | Chunk bodies |
| random | **No CSPRNG direct dep.** `rand` 0.8/0.9 and `getrandom` 0.2/0.3/0.4 are in the lock transitively. | **Add `getrandom`.** |
| keychain | **Not present** (no `keyring` in Cargo.lock) | **Add `keyring`.** |

**Cargo.toml additions** (in `[dependencies]`, after `sha2 = "0.10"` at `:153`):

```toml
keyring = "4.1.5"
getrandom = "0.3"
fs2 = "0.4"
```

**Changed by GAPS G12:** use keyring **4.1.5**, the version `apps/cli` already uses (`apps/cli/Cargo.toml:37`; root `Cargo.lock` has 4.1.5 with `apple-native-keyring-store` and `windows-native-keyring-store`). Its API is the one `apps/cli/src/credentials.rs:209-213` already calls: `keyring::Entry::new(service, user)`, `.get_password()`, `.set_password(..)`, `.delete_credential()`. One major version everywhere means the app and `cap-cli` (via `crates/loom-core`, W19) read the same keychain item. W9 adds one `#[ignore]` test `os_keychain_round_trip` (set/get/delete a throwaway account `loom-selftest`) that the human runs once on the build Mac and once on Windows: `cargo +1.95.0 test --locked --bin cap-gpui os_keychain_round_trip -- --ignored`. If 4.1.5 needs a store to be selected before `Entry::new` on either OS, do exactly what `apps/cli` does. `fs2` is for the cross-process upload lock (G14).

Why these two (this is for the commit message, not for comments in the file, per AGENTS.md):

- keyring stores the refresh token in the macOS Keychain or Windows Credential Manager. On Linux, with no native feature, it falls back to its in-memory mock.
- getrandom is the CSPRNG. `store::new_uuid_v4` is hash-seeded, not cryptographic. getrandom 0.3.4 is already in Cargo.lock.

- Pin keyring **3.6** (3.6.3 is the latest 3.x), not 4.2.0. 4.x moved to `keyring-core` with a different `Entry` setup, and nothing here has verified that API.
- The keyring 3 API: `keyring::Entry::new(service, user)?`, then `.set_password(&str)`, `.get_password()` and `.delete_credential()`. Errors are `keyring::Error::NoEntry`, `NoStorageAccess(_)`, `PlatformFailure(_)`, and so on.
- The getrandom 0.3 API is `getrandom::fill(&mut [u8]) -> Result<(), getrandom::Error>`.
- Nothing new is needed in `[dev-dependencies]`.

---

## 4. Shared scaffold (do this first, serially): task **W9.0 "loom scaffold"**

One small commit, `W9.0: loom desktop scaffold`, so that the later tasks never edit the same lines. Every function below is a compiling stub that returns `Err(..)`, `None` or empty. Section 13 has the sequencing.

### 4.1 Edits

1. **`Cargo.toml` + `Cargo.lock`:** the two dependencies from section 3.
2. **`src/main.rs`:** after `mod updates;` / `mod upload;` (`:111-112`), add:
   ```rust
   mod team_api;
   mod team_videos;
   mod youtube;
   #[cfg(test)]
   mod loom_mock;
   ```
3. **`src/youtube/mod.rs`** declares:
   ```rust
   pub(crate) mod api;
   pub(crate) mod keychain;
   pub(crate) mod oauth;
   pub(crate) mod settings_page;
   pub(crate) mod state;
   pub(crate) mod upload;
   #[cfg(test)]
   pub(crate) mod fake;
   ```
   It also holds the shared types (section 5.1, stubbed). Create the other files as stubs with the signatures from sections 5 and 6.
4. **`src/settings_window.rs`:**
   - Add `Page::YouTube` and `Page::TeamVideos`.
   - Order in `ALL`: …, `Recordings`, `YouTube`, `TeamVideos`, `Screenshots`, …. **Also insert both, in the same place, into `Page::VISIBLE`** (added by desktop-a W7; `from_slug` and the sidebar read `VISIBLE`, GAPS G21). `ALL.len()` becomes 15; `VISIBLE` (without `Cli`, `License`, `Integrations`, `Feedback`, `Changelog`) has 10 entries.
   - `label()` → `tr::loom::nav::youtube()` / `tr::loom::nav::team_videos()`.
   - `slug()` → `"youtube"` / `"team-videos"`.
   - `icon()` → `"icons/video.svg"` / `"icons/user-round.svg"`.
   - Add the fields `pub(crate) youtube_page: crate::youtube::settings_page::YouTubePageState` and `pub(crate) team_videos: crate::team_videos::TeamVideosState`, initialised in `new_with_theme` (`:772-876`) with `YouTubePageState::new()` and `TeamVideosState::new(window, cx)`.
   - In the render match (`:2383`) add `Page::YouTube => self.render_youtube(cx)` and `Page::TeamVideos => self.render_team_videos(cx)`.
   - In `page_shown` (`:984`), before the Recordings branch, add `if self.page == Page::YouTube { self.youtube_page_shown(window, cx); }` and `if self.page == Page::TeamVideos { self.team_videos_shown(window, cx); }`.
   - Update the `Page::ALL.len()` assert (`:5119`).
5. **`src/settings_pages.rs`:** change `fn spawn_tokio` (`:861`), `fn info_dialog` (`:889`) and `fn render_sign_in_required` (`:5123`) to `pub(crate) fn`. Make no other change.
6. **i18n (section 9.1):**
   - Create `src/i18n/loom_surface_tests.rs`.
   - Register it in `src/i18n/mod.rs` after `:163` with `#[cfg(test)] mod loom_surface_tests;`.
   - Add one clause to the catch-all filter in `src/i18n/tests.rs:509-517`: `&& !super::loom_surface_tests::is_loom_surface_key(key)`.
   - In `locales/en.toml`, append the Loom block with anchors (section 9.2) and the two `loom.nav.*` keys.
7. **`src/loom_mock.rs`** (`#[cfg(test)]`): a generic mock HTTP server (spec below). Every Loom test uses it.
8. **`src/assets.rs:315` `ICON_SOURCES`:** add `include_str!("youtube/settings_page.rs")`, `include_str!("team_videos.rs")`.

### 4.2 `src/loom_mock.rs` (test-only)

```rust
//! Generic in-process HTTP/1.1 mock for Loom tests, after `upload/verify_tests.rs`'s
//! MockCap but scripted by a closure. tokio::net on 127.0.0.1:0, keep-alive,
//! Content-Length bodies only (reqwest never chunks Vec/Bytes/json/form bodies).
pub(crate) struct Request { pub method: String, pub target: String, pub headers: Vec<(String, String)>, pub body: Vec<u8> }
impl Request {
    pub fn path(&self) -> &str;                          // target without "?query"
    pub fn query(&self, key: &str) -> Option<String>;    // percent-decoded
    pub fn header(&self, name: &str) -> Option<&str>;    // case-insensitive
    pub fn json(&self) -> serde_json::Value;
    pub fn form(&self) -> std::collections::HashMap<String, String>;
}
pub(crate) enum Reply {
    Http { status: u16, headers: Vec<(String, String)>, body: Vec<u8> },
    Reset,                          // drop the socket after reading the request, no answer
    Hang,                           // never answer (client timeout path)
    Delay(std::time::Duration, Box<Reply>),
}
impl Reply {
    pub fn status(status: u16) -> Self;
    pub fn json(status: u16, value: serde_json::Value) -> Self;
    pub fn text(status: u16, body: &str) -> Self;
    pub fn header(self, name: &str, value: &str) -> Self;
}
pub(crate) struct MockHttp { pub url: String /* "http://127.0.0.1:PORT" */, /* log, accept handle, connection handles */ }
impl MockHttp {
    pub async fn start(handler: impl Fn(&Request) -> Reply + Send + Sync + 'static) -> Self;
    pub fn requests(&self) -> Vec<Request>;
    pub fn count(&self, method: &str, path_prefix: &str) -> usize;
    pub fn body_bytes(&self, method: &str, path_prefix: &str) -> u64;
}
impl Drop for MockHttp { /* abort accept + all connection tasks */ }
```

- Copy the header parsing and reply writing from `verify_tests.rs:1031-1080`.
- Run tests on `tokio::runtime::Builder::new_current_thread().enable_all().build()` (real clock). This lets `store::set_test_tauri_store_path` work.
- Add `pub(crate) fn rt() -> tokio::runtime::Runtime` as that helper.
- Add `pub(crate) struct TempStore(tempfile::TempDir)` with `TempStore::signed_in(server_url, api_key, user_id)`, after `verify_tests::Scratch::sign_in`. It resets the store override on `Drop`.

---

## 5. W9: `src/youtube/{mod,keychain,oauth,api}.rs` (D1, D2, D3)

### 5.1 `src/youtube/mod.rs`: shared types

```rust
pub(crate) const STORE_SECTION: &str = "youtube";
pub(crate) const KEYCHAIN_SERVICE: &str = "com.cosmoxyn.loom.youtube";   // use the APP_ID const from W5 if it exists: format!("{APP_ID}.youtube")
pub(crate) const KEYCHAIN_ACCOUNT: &str = "refresh_token";

#[derive(Clone, Debug)]
pub(crate) struct Endpoints { pub auth: String, pub token: String, pub revoke: String, pub api: String, pub upload: String }
impl Endpoints {
    pub fn google() -> Self {
        // auth   https://accounts.google.com/o/oauth2/v2/auth
        // token  https://oauth2.googleapis.com/token
        // revoke https://oauth2.googleapis.com/revoke
        // api    https://www.googleapis.com/youtube/v3
        // upload https://www.googleapis.com/upload/youtube/v3
    }
    pub fn with_base(base: &str) -> Self; // {base}/o/oauth2/v2/auth, {base}/token, {base}/revoke, {base}/youtube/v3, {base}/upload/youtube/v3
    /// GAPS G13: google(), unless the crate was compiled with the Cargo feature `loom-test-endpoints`
    /// AND the runtime env LOOM_TEST_YOUTUBE_API_BASE is set -> with_base(that); LOOM_TEST_GOOGLE_TOKEN_URL
    /// (optional) overrides `token`. Both must be http://127.0.0.1:<port> or http://localhost:<port>,
    /// else Err/NotConfigured. Release builds never enable the feature; loom-smoke-cli.mjs fails if the
    /// bytes "LOOM_TEST_YOUTUBE_API_BASE" appear in a shipped binary. (Replaces LOOM_ALLOW_YOUTUBE_MOCK /
    /// LOOM_YOUTUBE_MOCK_BASE.) Add `[features] loom-test-endpoints = []` to apps/desktop-gpui/Cargo.toml.
    pub fn current() -> Self;
}

#[derive(Clone, Debug)]
pub(crate) struct ClientConfig { pub client_id: String, pub client_secret: String }
impl ClientConfig {
    /// option_env!("LOOM_GOOGLE_DESKTOP_CLIENT_ID") / ("LOOM_GOOGLE_DESKTOP_CLIENT_SECRET").
    /// None (or empty id) => the YouTube page shows "not configured in this build". rustc tracks
    /// option_env! dependencies, so no build.rs change is needed.
    pub fn from_build() -> Option<Self>;
}

/// The store's `youtube` section (D3). Never holds a token.
#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Connection {
    pub channel_id: String,
    pub channel_title: String,
    pub channel_thumbnail_url: Option<String>,
    pub account_email: Option<String>,
    pub connected_at: i64,            // unix millis
    #[serde(default)] pub needs_reconnect: bool,
}
pub(crate) fn connection() -> Option<Connection>;           // serde_json::from_value(Value::Object(store::store_section(STORE_SECTION))).ok()
pub(crate) fn save_connection(c: &Connection) -> bool;      // store::set_store_value(STORE_SECTION, to_value(c))
pub(crate) fn clear_connection() -> bool;                   // store::set_store_value(STORE_SECTION, Value::Null)
pub(crate) fn mark_needs_reconnect() -> bool;               // store::update_store_section(.., |m| { m.insert("needsReconnect", true); true })

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum YouTubeError {
    NotConfigured,                  // no client id in this build
    NotConnected,                   // no refresh token / no store section
    ReconnectRequired,              // invalid_grant, revoked, 401 after refresh
    Keychain(keychain::KeychainError),
    StateMismatch,                  // OAuth state differs (DT-07)
    AccessDenied,                   // ?error=access_denied at the loopback
    TimedOut,                       // 15 min without a callback
    Cancelled,
    NoChannel,                      // channels.list empty / youtubeSignupRequired (FE-07)
    YouTubeOff,                     // 403 forbidden on channels/insert for a Workspace user with YouTube off (FE-06; best effort)
    QuotaExceeded,                  // 403 reason quotaExceeded (DSK-11)
    UploadLimitExceeded,            // 403 reason uploadLimitExceeded (DSK-11)
    VideoTooLong,                   // completed resource has status.uploadStatus "rejected", rejectionReason "length" (FE-08)
    SessionExpired,                 // 404/410 on a resumable session (DSK-12)
    Network(String),                // connect/timeout/reset; retryable
    Http { status: u16, reason: Option<String>, message: String }, // 5xx retryable, others not
    Io(String),
}
impl YouTubeError {
    pub fn is_retryable(&self) -> bool;          // Network | Http{500..=599} | Http{429}
    pub fn user_message(&self) -> String;        // tr::loom::youtube::error::* (section 9.3)
    pub fn code(&self) -> &'static str;          // persisted in loom-upload.json lastError.code
}

/// Injectable environment so tests never touch Google, the real keychain or the real store token cache.
pub(crate) struct YouTubeEnv {
    pub endpoints: Endpoints,
    pub client: ClientConfig,
    pub http: reqwest::Client,                       // connect 15 s, keepalive 30 s (copy upload::upload_client); per-request timeouts set per call
    pub secrets: std::sync::Arc<dyn keychain::SecretStore>,
    tokens: tokio::sync::Mutex<Option<(String, std::time::Instant)>>, // access token + monotonic expiry (FE-14: never wall clock)
}
impl YouTubeEnv {
    pub fn new(endpoints: Endpoints, client: ClientConfig, secrets: Arc<dyn keychain::SecretStore>) -> Self;
    /// Shared live env: Endpoints::current(), ClientConfig::from_build(), keychain::OsKeychain. OnceLock.
    pub fn live() -> Result<std::sync::Arc<Self>, YouTubeError>;
    /// Cached token if >60 s left; else refresh with the keychain refresh token. Holds `tokens`
    /// across the refresh, so concurrent callers refresh once (DT-08). invalid_grant ->
    /// secrets.delete(), mark_needs_reconnect(), Err(ReconnectRequired).
    pub async fn access_token(&self) -> Result<String, YouTubeError>;
    /// After a 401: drop the cached token, refresh once.
    pub async fn force_refresh(&self) -> Result<String, YouTubeError>;
    pub async fn forget_cached_token(&self);
}
```

### 5.2 `src/youtube/keychain.rs` (D2, DT-09, DSK-17)

```rust
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum KeychainError { AccessDenied, Unavailable(String) }
pub(crate) trait SecretStore: Send + Sync {
    fn get(&self) -> Result<Option<String>, KeychainError>;
    fn set(&self, secret: &str) -> Result<(), KeychainError>;
    fn delete(&self) -> Result<(), KeychainError>;   // Ok if absent
}
pub(crate) struct OsKeychain;    // keyring::Entry::new(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT)
// NoEntry -> Ok(None) / Ok(()) on delete; NoStorageAccess(_) -> AccessDenied; PlatformFailure(e) -> Unavailable(e.to_string());
// never include the secret in an error or a log line.
#[cfg(test)]
pub(crate) struct MemoryKeychain(std::sync::Mutex<Option<String>>);   // + fn deny() to simulate AccessDenied
```

- Calls into `keyring` are blocking. Call them through `tokio::task::spawn_blocking` from async code. The calls never read the store, so the thread-local override does not matter here.
- Show `KeychainError::AccessDenied` as `tr::loom::youtube::error::keychain_denied()`: "Allow Cosmoxyn Loom to use the keychain, then try again."

### 5.3 `src/youtube/oauth.rs` (D1, DT-06, DT-07, DT-08)

```rust
pub(crate) const SCOPES: &str = "openid email https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly";
pub(crate) const CONNECT_TIMEOUT: Duration = Duration::from_secs(15 * 60);   // = auth::SIGN_IN_TIMEOUT

pub(crate) fn random_urlsafe(bytes: usize) -> String;      // getrandom::fill + URL_SAFE_NO_PAD
pub(crate) struct Pkce { pub verifier: String, pub challenge: String }
pub(crate) fn pkce() -> Pkce;                              // verifier = random_urlsafe(64) => 86 chars (43..=128)
pub(crate) fn pkce_challenge(verifier: &str) -> String;    // URL_SAFE_NO_PAD(sha256(verifier))
pub(crate) fn authorization_url(e: &Endpoints, c: &ClientConfig, redirect_uri: &str, state: &str, challenge: &str, login_hint: Option<&str>) -> String;
// query: client_id, redirect_uri, response_type=code, scope=SCOPES, code_challenge, code_challenge_method=S256,
//        state, access_type=offline, prompt="consent select_account", include_granted_scopes=true, [login_hint]

/// Bind 127.0.0.1:0 (std TcpListener on a thread, copy auth.rs:543-668), redirect_uri = "http://127.0.0.1:{port}".
pub(crate) struct ConnectAttempt { pub browser_url: String, pub redirect_uri: String, state: String, pkce: Pkce, rx: flume::Receiver<Callback>, stop: Arc<AtomicBool> }
pub(crate) enum Callback { Code { code: String, state: String }, Error { error: String, state: Option<String> } }
pub(crate) fn begin_connect(env: &YouTubeEnv, login_hint: Option<&str>) -> Result<ConnectAttempt, YouTubeError>;
impl Drop for ConnectAttempt { /* stop listener */ }

/// Wait (CONNECT_TIMEOUT or cancel) -> verify state (constant-time eq) -> exchange -> keychain set ->
/// channels.list -> save_connection(). A callback whose state differs is answered 400 with
/// tr::loom::youtube::callback::state_mismatch() HTML and the wait continues; the attempt fails with
/// StateMismatch only if no valid callback arrives (DT-07: wrong state never completes sign-in).
pub(crate) async fn finish_connect(env: &YouTubeEnv, attempt: ConnectAttempt, cancel: Arc<AtomicBool>) -> Result<Connection, YouTubeError>;

pub(crate) struct Tokens { pub access_token: String, pub expires_in: Duration, pub refresh_token: Option<String>, pub id_token: Option<String> }
pub(crate) async fn exchange_code(env: &YouTubeEnv, code: &str, verifier: &str, redirect_uri: &str) -> Result<Tokens, YouTubeError>;
// POST token, form: code, client_id, client_secret, redirect_uri, grant_type=authorization_code, code_verifier
pub(crate) async fn refresh(env: &YouTubeEnv, refresh_token: &str) -> Result<Tokens, YouTubeError>;
// POST token, form: client_id, client_secret, refresh_token, grant_type=refresh_token. 400 {"error":"invalid_grant"} -> ReconnectRequired
pub(crate) async fn revoke(env: &YouTubeEnv, token: &str) -> Result<(), YouTubeError>;
// POST revoke, form: token=<refresh token>. Any HTTP answer is Ok; network error is Err.
pub(crate) fn email_from_id_token(id_token: &str) -> Option<String>;  // base64url-decode middle segment, read "email" (display only; token came straight from Google over TLS)
/// Disconnect (D1): revoke (best effort, 10 s), secrets.delete(), clear_connection(), forget cached token. Local delete always happens.
pub(crate) async fn disconnect(env: &YouTubeEnv) -> Result<(), YouTubeError>;
```

- The callback page is HTML in the style of `auth.rs:17 CALLBACK_HTML`. Its title is `tr::loom::youtube::callback::title()` ("YouTube connected"). Its body is "You can close this tab and return to Cosmoxyn Loom."
- Never log `code`, `state`, `verifier` or tokens.
- Switch channel calls `begin_connect` and `finish_connect` again. On success the keychain secret and the store section are **replaced**. The old token is revoked (best effort).
- A missing `refresh_token` in the exchange reply is an error, `Http{status:200, reason:Some("no_refresh_token")}`. `prompt=consent` makes it present.

### 5.4 `src/youtube/api.rs` (channels and the resumable protocol)

```rust
pub(crate) struct Channel { pub id: String, pub title: String, pub thumbnail_url: Option<String> }
/// GET {api}/channels?part=snippet&mine=true, Bearer. items[0].id / snippet.title / snippet.thumbnails.default.url.
/// Empty items -> NoChannel. 401 -> force_refresh once, retry once, then ReconnectRequired.
pub(crate) async fn my_channel(env: &YouTubeEnv) -> Result<Channel, YouTubeError>;

/// Map a Google error body {"error":{"code":403,"message":"..","errors":[{"reason":"quotaExceeded",..}]}}:
/// quotaExceeded -> QuotaExceeded; uploadLimitExceeded -> UploadLimitExceeded; youtubeSignupRequired -> NoChannel;
/// forbidden (on channels/insert) -> YouTubeOff; authError/invalidCredentials -> ReconnectRequired (after refresh);
/// else Http{status, reason, message}.
pub(crate) fn parse_google_error(status: u16, body: &str) -> YouTubeError;

/// DSK-14: strip '<' and '>', collapse whitespace, trim, cut to 100 chars (char count, not bytes),
/// empty -> "Untitled recording". The server always gets the full original title.
pub(crate) fn youtube_title(title: &str) -> String;
pub(crate) fn insert_body(title: &str) -> serde_json::Value;
// {"snippet":{"title":youtube_title(title),"description":""},
//  "status":{"privacyStatus":"unlisted","selfDeclaredMadeForKids":false,"embeddable":true}}

/// DT-10. POST {upload}/videos?uploadType=resumable&part=snippet,status
/// Headers: Authorization: Bearer, Content-Type: application/json; charset=UTF-8,
///          X-Upload-Content-Length: <size>, X-Upload-Content-Type: video/mp4. Body: insert_body.
/// 200 + Location header -> session URL. 401 -> force_refresh + retry once.
pub(crate) async fn start_session(env: &YouTubeEnv, title: &str, size: u64) -> Result<String, YouTubeError>;

pub(crate) enum PutOutcome { Incomplete { next_offset: u64 }, Complete { video_id: String } }
/// PUT session_url, Authorization: Bearer, Content-Length, Content-Range: bytes {offset}-{offset+len-1}/{total}.
/// 308 -> Incomplete{ parse_range(Range header) }; 200/201 -> Complete{id} (and VideoTooLong if status.uploadStatus=="rejected" && rejectionReason=="length");
/// 404/410 -> SessionExpired; 401 -> caller refreshes; 5xx/network -> retryable error.
pub(crate) async fn put_chunk(env: &YouTubeEnv, session_url: &str, offset: u64, bytes: bytes::Bytes, total: u64) -> Result<PutOutcome, YouTubeError>;
/// PUT session_url, Content-Length: 0, Content-Range: bytes */{total}. Same outcome mapping.
pub(crate) async fn query_status(env: &YouTubeEnv, session_url: &str, total: u64) -> Result<PutOutcome, YouTubeError>;
/// "bytes=0-N" -> N+1; header absent -> 0. (DSK-08: any N, not chunk aligned.)
pub(crate) fn next_offset_from_range(range: Option<&str>) -> u64;
```

Request timeouts: 30 s for API and token calls, and 5 min per chunk PUT (as in `upload.rs:2325`).

---

## 6. W11: share → YouTube → our server (D1 upload, D5, D6)

### 6.1 State file `<project>.cap/loom-upload.json` – `src/youtube/state.rs`

```rust
pub(crate) const STATE_FILE: &str = "loom-upload.json";
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Phase { Rendering, Queued, Uploading, WaitingForNetwork, Paused, Failed, SavingLink, Shared }

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct LoomUpload {
    pub version: u32,                       // 1
    pub phase: Phase,
    pub origin: Origin,                     // "editor" | "library"
    pub title: String,                      // full pretty_name at enqueue (server gets this; YouTube gets youtube_title())
    pub file: Option<FileIdentity>,         // None while Rendering
    pub duration_sec: Option<f64>,
    pub recorded_at: Option<String>,        // RFC 3339, from library sort time / recording-meta
    pub youtube: YouTubePart,
    pub server: ServerPart,
    pub attempts: u32,                      // consecutive failed attempts of the current step
    pub last_error: Option<StoredError>,
    pub queued_at: i64,                     // unix millis; FIFO order
    pub updated_at: i64,
}
pub(crate) struct FileIdentity { pub relative_path: String /* "output/result.mp4" */, pub size: u64, pub modified_ms: i64 }
pub(crate) struct YouTubePart {
    pub channel_id: String, pub channel_title: String,  // from youtube::connection() at enqueue (E2E-14: switch => next upload goes to new channel)
    pub session_url: Option<String>,        // resumable session; treat as a secret: never log it
    pub session_started_at: Option<i64>,
    pub bytes_confirmed: u64,               // last offset YouTube acknowledged
    pub video_id: Option<String>,           // set exactly once, on completion
}
pub(crate) struct ServerPart {
    pub server_url: String, pub owner_id: String,   // captured at enqueue (like auth::UploadRequestContext)
    pub watch_id: Option<String>, pub watch_url: Option<String>,
}
pub(crate) struct StoredError { pub code: String /* YouTubeError::code / TeamApiError::code */, pub message: String }
pub(crate) enum Origin { Editor, Library, Cli }   // Cli: written by `cap-cli upload` after W19 (GAPS G14)

/// GAPS G14: cross-process lock so the app and cap-cli never run the same project at once.
/// fs2::FileExt::try_lock_exclusive on "<project>/.loom-upload.lock" (created if missing, never deleted).
/// run_job takes it first; Err(Busy) -> the manager leaves the project alone until the next reconcile,
/// the CLI prints "This recording is already uploading in Cosmoxyn Loom." and exits 1.
pub(crate) struct UploadLock(std::fs::File);
pub(crate) fn try_lock(project: &Path) -> Result<UploadLock, LockError>;   // LockError::{Busy, Io(String)}

pub(crate) fn read(project: &Path) -> Result<Option<LoomUpload>, String>;   // copy queue.rs:192 checks (regular file, ≤64 KiB, version==1)
pub(crate) fn write(project: &Path, state: &LoomUpload) -> Result<(), String>; // copy queue.rs:211 (temp ".loom-upload-<uuid>.tmp", sync, rename, dir fsync) + CHANGED.notify_one()
pub(crate) static CHANGED: tokio::sync::Notify;
pub(crate) fn file_identity(path: &Path, project: &Path) -> Result<FileIdentity, String>;
pub(crate) fn probe_duration_secs(path: &Path) -> Option<f64>;  // ffmpeg::format::input(path)?.duration() / AV_TIME_BASE (copy upload.rs:2663)
pub(crate) fn recording_length_secs(project: &Path) -> Option<f64>; // ProjectConfiguration::load -> timeline segments Σ (end-start)/timescale; None if no timeline
```

**Status enum for the UI** (Recordings page, editor overlay, Recents):

```rust
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum ShareStatus {
    NotShared,
    Rendering { fraction: Option<f32> },
    Queued,
    Uploading { percent: u8 },
    WaitingForNetwork { percent: u8 },
    Paused { percent: u8 },
    Failed { code: String, message: String },  // message already user-facing (localized at write time is NOT ok; localize at render from code)
    SavingLink,
    Shared { watch_url: String },
}
/// LoomUpload + live progress (youtube::upload::snapshot) -> ShareStatus. No state file -> NotShared,
/// unless RecordingMeta.sharing is Some (a legacy/imported link) -> Shared{link}.
pub(crate) fn share_status(project: &Path, meta_sharing: Option<&str>) -> ShareStatus;
impl ShareStatus {
    pub fn label(&self) -> String;            // tr::loom::recordings::status::*
    pub fn can_retry(&self) -> bool;          // Failed | Paused
    pub fn can_cancel(&self) -> bool;         // Queued | Uploading | WaitingForNetwork
    pub fn can_share(&self) -> bool;          // NotShared | Failed (code render_*) 
    pub fn link(&self) -> Option<&str>;
}
```

The scope's list (req. 4) maps to these variants:

| Scope status | Variant |
|---|---|
| Not shared | `NotShared` |
| Rendering | `Rendering` |
| Uploading (with %) | `Uploading`; also `Queued`, shown as "Waiting to upload" for FE-10 |
| Waiting for network | `WaitingForNetwork` |
| Upload failed (reason + Retry) | `Failed` and `Paused`; Paused is DT-14's "Paused" |
| Saving link | `SavingLink` |
| Shared | `Shared` |

### 6.2 Job core: `src/youtube/upload.rs` (pure async, gpui-free; tests drive this directly)

```rust
pub(crate) const CHUNK_SIZE: u64 = 8 * 1024 * 1024;     // DT-11: multiple of CHUNK_ALIGN
pub(crate) const CHUNK_ALIGN: u64 = 256 * 1024;
pub(crate) const SHARE_FPS: u32 = 30;                   // background (library) renders only
pub(crate) const SHARE_SIZE: (u32, u32) = (1920, 1080);
pub(crate) const SHARE_COMPRESSION: cap_export::mp4::ExportCompression = ExportCompression::Web;

#[derive(Clone, Copy, Debug)]
pub(crate) struct RetryPolicy {
    pub first_delay: Duration,          // LIVE 1 s
    pub max_delay: Duration,            // LIVE 32 s
    pub attempts_before_waiting: u32,   // LIVE 5: then phase WaitingForNetwork
    pub network_probe: Duration,        // LIVE 15 s between status queries while WaitingForNetwork (forever while app runs)
    pub server_window: Duration,        // LIVE 90 s of retries for POST /api/videos (Render cold start)
}
impl RetryPolicy { pub const LIVE: Self; #[cfg(test)] pub const FAST: Self /* 1ms, 4ms, 3, 2ms, 50ms */; }

pub(crate) struct JobDeps {
    pub youtube: Arc<YouTubeEnv>,
    pub team: crate::team_api::TeamApi,     // base + key from state.server (must equal current sign-in, else pending "sign in as before")
    pub policy: RetryPolicy,
    pub chunk_size: u64,                    // CHUNK_SIZE live; tests may use 512 KiB
}
pub(crate) enum StopReason { User, Shutdown }
pub(crate) struct Stop(AtomicU8);           // 0 run, 1 user cancel, 2 app quit
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Progress { pub phase: Phase, pub bytes: u64, pub total: u64 }
pub(crate) enum JobError { Stopped(StopReason), Failed(StoredError), ServerPending(StoredError) }

/// Runs one project from whatever phase its loom-upload.json is in, to Shared. Steps below.
pub(crate) async fn run_job(deps: &JobDeps, project: &Path, stop: &Stop, progress: &(dyn Fn(Progress) + Send + Sync)) -> Result<String /* watch url */, JobError>;
```

**The steps of `run_job`.** Persist the state after every numbered step and after every acknowledged chunk.

1. `state::read(project)`.
   - Missing → `Failed{code:"no_state"}`.
   - `Shared` → return `watch_url`.
   - `Rendering` with no live render → `Failed{code:"render_interrupted"}`.
2. **File check (DSK-13).** Compute `file_identity(meta.output_path())`.
   - Missing → `Failed{"file_missing"}`.
   - If size or mtime differs from `state.file`, drop the old session (`session_url=None`, `bytes_confirmed=0`). Never send another request to the old session URL. Store the new identity.
3. If `youtube.video_id` is `None`:
   1. `session_url` is None → `api::start_session(title, size)` → store the URL and `session_started_at`.
   2. If not, run `api::query_status`.
      - `Complete{id}` → go to step 3.5.
      - `Incomplete{next}` → `offset = next`.
      - `SessionExpired` → clear the session and go to 3.1. Allow this **once** per run (DSK-12).
   3. Chunk loop: `len = min(chunk_size, total - offset)`. Read with `read_chunk(file, offset, len)`, a copy of `upload.rs:2687`, run in `spawn_blocking`. Then `api::put_chunk`, raced against `stop` (copy `upload.rs:2218-2234`).
      - `Incomplete{next}` → `bytes_confirmed = next`, `offset = next`, `progress(Uploading)`, `attempts = 0`.
      - `Complete{id}` → step 3.5.
   4. Errors inside the loop:
      - **401** → `force_refresh()` once for this chunk, then retry the same chunk (DSK-10). A second 401 → `ReconnectRequired`.
      - **Retryable** (network, 5xx, 429) → `attempts += 1`, sleep `min(first_delay × 2^(attempts-1), max_delay)`, then `query_status` to learn the true offset and continue from it (DT-12, DSK-07, DSK-08, DSK-09).
        - When `attempts ≥ attempts_before_waiting`, set phase `WaitingForNetwork` and keep probing every `network_probe` until it succeeds or `stop` (FE-01, DSK-19, DSK-20).
      - **`QuotaExceeded`, `UploadLimitExceeded`, `ReconnectRequired`, `NoChannel`, `YouTubeOff`, `VideoTooLong`, other 4xx** → phase `Failed` and return `JobError::Failed`, with no retry loop (DT-15, DSK-11).
      - **`ReconnectRequired`** → also call `youtube::mark_needs_reconnect()` (FE-05).
   5. `Complete{id}` → `youtube.video_id = Some(id)`, phase `SavingLink`. **This is the single point after which no YouTube request is ever made for this project again** (DT-17, DSK-15).
4. **Server record.** Runs if `server.watch_url` is `None`.
   1. Build `NewVideo` (section 7.3). Take `transcript` from `transcription::share_transcript_for_project(project)` (section 8).
   2. `deps.team.create_video(&new)`. The server is idempotent on `youtubeVideoId` (SV-13).
   3. Retry retryable errors (connect, timeout, 502/503/504) with backoff for up to `server_window`.
   4. On success, store `watch_id` and `watch_url`. Then load `RecordingMeta`, set `meta.sharing = Some(SharingMeta { id: watch_id, link: watch_url, content_hash: None })`, and call `save_for_project()` (DT-16). Set phase `Shared` and return the watch URL.
   5. On failure, keep phase `SavingLink` and set `last_error`. Return `JobError::ServerPending`. The manager retries every 5 min and on every launch. **No YouTube re-upload** (FE-04).
   6. `TeamApiError::SignedOut` → pending with code `signed_out`. The UI says "Sign in again to finish sharing."
5. **Stop.** `Stop::User` → phase `Paused` (DT-14). `Stop::Shutdown` → leave the phase as it is (`Uploading` or `WaitingForNetwork`), so the next launch resumes by itself (DT-13, FE-02). The session URL and `bytes_confirmed` are already on disk.

**Progress rules** (as in `verify_tests.rs:1298-1325`): it is monotonic in 0..=1, and only the final `Shared` reports 1.0. Report `bytes / total` capped at 0.99 while uploading.

### 6.3 Manager (gpui glue, also in `src/youtube/upload.rs`)

```rust
pub(crate) fn init(cx: &mut gpui::App);  // main.rs: right after `upload::queue::init(cx);` (main.rs:513)
// spawns run() on gpui_tokio; UI refresh loop: state::CHANGED.notified() -> 500 ms debounce ->
//   AppWindows.settings?.update(|v,w,cx| v.refresh_recordings(w,cx)); main.update(|v,w,cx| v.refresh_open_library(w,cx))
//   (copy queue.rs:1150-1166); on_app_quit: stop all jobs with StopReason::Shutdown and await them (≤2 s).
pub(crate) async fn begin_render(project: PathBuf, origin: Origin) -> Result<(), String>; // write state phase Rendering (title, channel, server/owner captured now)
pub(crate) async fn render_failed(project: PathBuf, error: String) -> Result<(), String>; // phase Failed{code:"render_failed"}
pub(crate) async fn enqueue(project: PathBuf) -> Result<(), String>;  // after render: file identity + duration, phase Queued, wake
pub(crate) async fn share_from_library(project: PathBuf) -> Result<(), String>; // begin_render(Library) + background render (6.5) + enqueue
pub(crate) async fn retry(project: PathBuf) -> Result<(), String>;    // Failed/Paused -> Queued (attempts=0, last_error=None); render_* codes -> share_from_library
pub(crate) async fn cancel(project: PathBuf) -> Result<(), String>;   // Stop::User on the running job, or Queued -> Paused
pub(crate) fn snapshot(project: &Path) -> Option<Progress>;          // in-memory, for UI percent without re-reading the file
pub(crate) fn subscribe(project: &Path) -> tokio::sync::watch::Receiver<Option<Progress>>;
```

- **Concurrency:** one YouTube upload at a time, FIFO by `queued_at` (FE-10). Server-record retries for `SavingLink` projects can run beside it.
- **Lock:** an in-process `Mutex<HashSet<PathBuf>>` of canonical project paths, so a project never has two jobs. `single_instance.rs` already guarantees one app process.
- **Reconcile** at start, every 60 s, and on `wake`:
  - The scan goes through `reconcile_in(dirs: &[PathBuf])` so tests can pass explicit directories. The live call uses `library::known_recordings_dirs()`.
  - `Queued`, `Uploading` and `WaitingForNetwork` → run.
  - `SavingLink` → server step only, at most every 5 min.
  - `Rendering` without a live render → `Failed{"render_interrupted"}`.
  - `Paused`, `Failed` and `Shared` → leave as is.
- `Arc<JobDeps>` is built from `YouTubeEnv::live()` and `TeamApi::for_state(&state.server)` (section 7.2).
- If YouTube is not connected or needs reconnect → `Failed{"youtube_not_connected"}`. The UI offers "Connect YouTube", which calls `app_windows::open_settings(Page::YouTube, cx)` (`src/app_windows.rs:1310`).

### 6.4 Editor wiring: `src/editor_export.rs` (W11 owns this file)

Changes to `start_link_export` (`:1179`):

1. Remove the Cap Pro gate (`:1187-1191`). Remove `organization_id` use.
2. **D5 gate.** If `ClientConfig::from_build().is_none()` → `show_upload_failure(.., tr::loom::youtube::error::not_configured(), true)`. If `youtube::connection()` is `None` or `needs_reconnect` → `cx.defer(|cx| app_windows::open_settings(Page::YouTube, cx))`, then return (E2E-15: nothing uploads).
3. **F1 pre-step (W13's hook, implemented here).**
   1. If `transcription::share_transcript_for_project(&project_path).is_none()`, call `transcription::refresh_downloaded_models()`.
   2. If `transcription::ui_snapshot(&project_path).downloaded.contains(self.selected_caption_model().name)`: set `ui.phase = ExportPhase::Transcribing` (**new variant**; add it to `is_busy` and to the overlay heading `tr::loom::share::phase::transcribing()`).
   3. Call `self.generate_transcript(false, window, cx)`. Await by polling `transcription::ui_snapshot(&project_path).generating` every 200 ms until it is false.
   4. A failure or no speech continues without a transcript (DSK-06).
4. Before rendering, call `youtube::upload::begin_render(project_path.clone(), Origin::Editor)` on gpui_tokio. On a render error, call `render_failed`.
5. After `Ok(path)` from `run_export`:
   - Call `youtube::upload::enqueue(project_path)` and set `ui.handed_off = true`. This is a **new `ExportUi` field**.
   - Replace the `upload_exported_video` block (`:1316-1430`) with a loop over `youtube::upload::subscribe(&project_path)` (or a `snapshot` poll every 100 ms). It mirrors `Progress` into `ui.upload_progress` and `ui.phase = Uploading`.
   - Terminal states:
     - `Shared{watch_url}` → `this.sharing = RecordingMeta::load_for_project(..).sharing`, then `ui.complete_share_export(watch_url, |l| { cx.write_to_clipboard(ClipboardItem::new_string(l)); app_sounds::play_notification(); })`.
     - `Failed{code,..}` → `show_upload_failure(.., &localized(code), true)`.
     - `Paused` → `phase = Idle`.
6. **`close_export` (`:660`).** When `ui.handed_off`, **do not set `cancel`**: the upload continues in the background, which scope journey step 4 requires. Add an overlay button `"export-cancel-upload"` → `youtube::upload::cancel(project)` while `phase == Uploading`.
7. **Editor header (`src/editor_window.rs:10816-10818`).** Replace `.child(self.render_reupload_button(cx))` with `.child(self.render_copy_watch_link_button(cx))`. This is a new fn in `editor_export.rs` that copies `self.sharing.link` ("Copy link", scope journey step 6) and has a secondary "Share again" entry, which reuses the old reupload click.
   - "Share again" on a Shared project shows `platform::confirm_dialog` with `tr::loom::share::reshare_confirm()`: "Upload a new copy? The current link keeps the current video."
   - On confirm it deletes `loom-upload.json` and continues. The result is a new YouTube video, a new record and a new link (re-share policy; section 14).
8. Make `run_export` `pub(crate)` for section 6.5.

### 6.5 Library share (background render)

`share_from_library(project)` runs on gpui_tokio:

1. Load `ProjectConfiguration::load(&project)` and `RecordingMeta`.
2. Run the disk check, `ExportResources::new(vec![DiskBudget{..}])` as at `editor_export.rs:1236-1242`, without a dialog. If there is not enough space → `Failed{"disk_space"}` (FE-09).
3. Call `crate::editor_export::run_export(project, config, ExportFormatKind::Mp4, false, SHARE_FPS, SHARE_SIZE.0, SHARE_SIZE.1, SHARE_COMPRESSION, None, None, false, false, false, Some(meta.output_path()), tx, cancel)`. Map progress into `Rendering{fraction}` through `snapshot`.
4. Then call `enqueue`.

No transcript is generated on this path, because generation needs the editor's clip durations. An existing transcript is still sent.

**Transcript hand-off (GAPS G25, scope req. 10).** Before step 1, the Recordings-page Share action checks: `transcription::share_transcript_for_project(&project).is_none()` **and** at least one model is downloaded (`transcription::refresh_downloaded_models()` then `!transcription::ui_snapshot(&project).downloaded.is_empty()`). If both hold, do **not** call `share_from_library`. Instead call `youtube::upload::request_editor_share(project.clone())` (inserts into a `static EDITOR_SHARE: Mutex<HashSet<PathBuf>>`) and open the project with `app_windows::open_editor(project, cx)` (`src/app_windows.rs:5221`). When the editor has finished loading the project (the first frame after its `ProjectConfiguration` is ready; W11 picks the exact hook in `editor_window.rs` and edits only that one line), it calls `if youtube::upload::take_editor_share(&self.project_path) { /* the exact call the Share button makes to start_link_export, editor_export.rs:1179 */ }`, so the editor's Share flow generates the transcript (section 6.4 step 3) and uploads. `Retry` of a `render_*` failure follows the same rule. Test: `library_share_with_model_and_no_transcript_requests_editor_share` (pure: the decision function `fn library_share_route(has_transcript: bool, has_model: bool) -> LibraryShareRoute { Background, Editor }`).

### 6.6 Recordings page and Recents: see W11b (section 10.2).

### 6.7 Why not `virtual_time`

Every delay comes from `RetryPolicy`, and tests use `RetryPolicy::FAST` on a real clock, so the cases finish in milliseconds. This avoids the paused-clock and real-socket problems that `verify_tests.rs:1-14` had to solve.

---

## 7. W14: `src/team_api.rs` (E1) and `src/team_videos.rs` (E2)

### 7.1 Contract (**final; reconciled with `server.md` section 6.3 by GAPS G01–G07, G33**)

`server.md` 6.3 is the source of truth. All bodies are JSON, with `Authorization: Bearer <api_key>`. Error bodies are `{"error": "<code>", "message"?: string, "field"?: string}` (codes: `invalid_request`, `invalid_json`, `invalid_content_type`, `invalid_cursor`, `unauthorized`, `forbidden`, `not_found`, `conflict`, `payload_too_large`, `rate_limited`, `unavailable`, `internal`). Map them: 401 → `SignedOut`; 403 → `Forbidden`; 404 → `NotFound`; 400 → `Validation(message.or(field).or(error))`; 409 → `Validation(message)` (code `conflict`); 429 → `RateLimited`; 502/503/504 or connect error/timeout → retry inside the wake window, then `ServerWaking`; other 5xx → `Server(status, error)`. Never deserialize structs with `deny_unknown_fields` (the server may add fields).

| Call | Request | Success |
|---|---|---|
| `POST /api/videos` | `NewVideo` below | `201` new / `200` existing (idempotent on `youtubeVideoId`) → `Video`. `409 conflict` = the YouTube ID belongs to another user (never happens from a real upload; treat as `Failed{code:"conflict"}`, not retryable) |
| `GET /api/videos?q=&owner=me&cursor=&limit=50` | `q` trimmed, ≤ 100 chars (else the server answers 400; cut it client-side) | `{"items":[Video without transcript fields], "nextCursor": string\|null}` newest first |
| `GET /api/videos/:id` | — | `Video` + `"transcript": string\|null` + `"transcriptSegments": [{startSec,endSec,text}]\|null` |
| `PATCH /api/videos/:id` | `{"title"}` | `Video` (owner only, else 403) |
| `DELETE /api/videos/:id` | — | `204` (owner only) |
| `GET /api/videos/:id/comments` | — | `{"items":[Comment]}` **flat, `createdAt` ascending** (server D5). The client groups replies under `parentId` and sorts top-level comments by `(timeSec == null ? -1 : timeSec, createdAt)`, replies by `createdAt` |
| `GET /api/me` | — | `{"id","email","name","pictureUrl"}` |

**`NewVideo`** (`#[serde(rename_all = "camelCase")]`, every field below is sent exactly as named):

| Field | Rule the desktop must apply before sending |
|---|---|
| `youtubeVideoId` | the 11-char ID YouTube returned |
| `link` | **required by the server (SV-14/API-05)**: `format!("https://youtu.be/{youtube_video_id}")`. It is stored server-side only and never written to `recording-meta.json`, the clipboard or the UI (G01) |
| `title` | `state.title` unchanged (no trimming), cut to **200 chars** (`chars().take(200)`); if it is blank after `trim()`, send `"Untitled recording"` (G03). YouTube still gets `youtube_title()` (≤ 100) |
| `durationSec` | **required** (G02): `state.duration_sec` (ffprobe of the uploaded file), else `recording_length_secs(project)`, else `0`; clamp to `0..=43200` and round to an integer |
| `channelId`, `channelTitle` | from `state.youtube` (omit when empty) |
| `recordedAt` | RFC 3339 UTC, from the recording; omit if unknown |
| `transcriptSegments` | (G04) sent **instead of** `transcript`, never both: one item per `TranscriptLine` `{startSec, endSec, text}`, times rounded to 2 decimals and clamped to `0..=43200` with `startSec <= endSec`; each `text` cut to 2,000 chars; at most 20,000 items; joined text (lines + `\n`) ≤ 200,000 chars (`share_transcript` already enforces this). Omit the field when there are no lines |
| `transcript` | never sent by the desktop (kept in the server for other clients) |

- `Video` = server `VideoJson`: `{"id"` (**our 16-char random watch ID**, also used in `/v/<id>` and `/api/videos/:id`), `"watchUrl"`, `"youtubeVideoId"`, `"title"`, `"durationSec"`, `"channelId"|null`, `"channelTitle"|null`, `"owner":{"id","email","name"|null,"pictureUrl"|null}`, `"isOwner": bool`, `"hasTranscript": bool`, `"commentCount"`, `"recordedAt"`, `"createdAt"`, `"updatedAt"}`. Use `isOwner` for the Delete button (no `/api/me` round trip needed; keep `me()` for the signed-in check).
- `Comment` = server `CommentJson`: `{"id","videoId","parentId":string|null,"timeSec":int|null,"body","author":{"id","email","name"|null,"pictureUrl"|null}|null,"isAuthor":bool,"createdAt","editedAt":string|null,"deleted":bool}`. A `deleted: true` item (body `""`, author `null`) is a placeholder parent: show "Comment deleted" in grey and still show its replies.
- **Watch link at a moment:** `{watchUrl}?t=<timeSec>`; when `timeSec` is `null` (replies, general comments) open `{watchUrl}` without `t`.
- The desktop **never** reads or shows `youtubeVideoId` as a link.
- **Watch URL (G33):** use the server's `watchUrl` verbatim when it parses as an `http(s)` URL whose path is `/v/<id>` (the server may run behind a custom domain that differs from `auth::server_url()`). Only when it is missing or malformed build `format!("{server}/v/{id}")`.
- **Contract fixtures (G07):** DT-19 tests deserialize the server's fixtures with `include_str!("../../../loom-server/contract/fixtures/<name>.json")` from `src/team_api.rs` (`video.json`, `video-list.json`, `comment-list.json`, `error-unauthorized.json`, `error-validation.json`, `me.json`), so both sides break together. Until W4 lands those files, W14 keeps local copies under `src/team_api/fixtures/` with the same names and switches to the server files in the same commit that lands after W4.

### 7.2 `src/team_api.rs`

```rust
#[derive(Clone)]
pub(crate) struct TeamApi { base: String, key: String, http: reqwest::Client, wake: WakePolicy }
#[derive(Clone, Copy)] pub(crate) struct WakePolicy { pub window: Duration /* 90 s */, pub first_delay: Duration /* 1 s */, pub max_delay: Duration /* 10 s */, pub request_timeout: Duration /* 30 s */ }
impl WakePolicy { pub const LIVE: Self; #[cfg(test)] pub const FAST: Self; }
impl TeamApi {
    pub fn new(base: &str, key: &str, wake: WakePolicy) -> Self;
    /// auth::server_url() + store::auth_snapshot().token; None token -> Err(SignedOut).
    pub fn from_store() -> Result<Self, TeamApiError>;
    /// For a job: the state's server_url/owner_id must equal the current sign-in (copy auth.rs:288-317 check), else Err(SignedOut).
    pub fn for_state(server: &crate::youtube::state::ServerPart) -> Result<Self, TeamApiError>;
    pub async fn me(&self) -> Result<Me, TeamApiError>;
    pub async fn create_video(&self, video: &NewVideo) -> Result<Video, TeamApiError>;
    pub async fn list_videos(&self, query: &ListQuery) -> Result<VideoPage, TeamApiError>;
    pub async fn get_video(&self, id: &str) -> Result<Video, TeamApiError>;
    pub async fn rename_video(&self, id: &str, title: &str) -> Result<Video, TeamApiError>;
    pub async fn delete_video(&self, id: &str) -> Result<(), TeamApiError>;
    pub async fn list_comments(&self, video_id: &str) -> Result<Vec<Comment>, TeamApiError>;
}
pub(crate) struct ListQuery { pub q: Option<String>, pub owner_me: bool, pub cursor: Option<String> }
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum TeamApiError {
    SignedOut,                 // 401 (FE-13 "Signed out, sign in again"); also clear nothing here -- SignIn owns the store
    Forbidden, NotFound, Validation(String) /* 400 error text */, RateLimited /* 429 */,
    ServerWaking,              // wake window spent on connect errors / 502-504 / timeouts
    Network(String), Server(u16, String), Decode(String),
}
impl TeamApiError { pub fn code(&self) -> &'static str; pub fn user_message(&self) -> String; pub fn is_retryable(&self) -> bool; }
```

- Wake handling: inside the wake window, connect errors, timeouts and 502/503/504 retry with backoff. GET calls always retry. `create_video` retries too, because it is idempotent. Delete and patch retry only on connect errors (the request was not sent).
- Never log `key` or the transcript; log only method, path and status. URL paths escape IDs with `reqwest::Url` path segments.
- `NewVideo` is `#[serde(rename_all="camelCase")]`, with `transcript` and `transcript_segments` set to `skip_serializing_if = "Option::is_none"`.

### 7.3 `src/team_videos.rs`: the Team videos page

```rust
pub(crate) struct TeamVideosState {
    search_input: Entity<ui::TextInputState>, query: String,
    items: Vec<VideoSummary>, next_cursor: Option<String>,
    load: Load /* Idle | First | More */, waking: bool, error: Option<String>,
    me: Option<String>,                                   // /api/me id, for delete-own
    expanded: Option<String>,                             // video id
    details: HashMap<String, Detail /* comments: Option<Result<Vec<Comment>, String>>, transcript: Option<String> */>,
    copied: Option<String>, debounce: Option<gpui::Task<()>>, fetch: Option<gpui::Task<()>>, waking_timer: Option<gpui::Task<()>>,
    _subscriptions: Vec<gpui::Subscription>,
}
impl TeamVideosState { pub(crate) fn new(window: &mut Window, cx: &mut Context<SettingsWindow>) -> Self; }
impl SettingsWindow {
    pub(crate) fn team_videos_shown(&mut self, window: &mut Window, cx: &mut Context<Self>);   // fetch first page + me
    pub(crate) fn render_team_videos(&self, cx: &mut Context<Self>) -> Vec<gpui::AnyElement>;
}
pub(crate) fn format_timestamp(secs: u32, duration_secs: u32) -> String;  // GAPS G09: h:mm:ss when max(secs, duration_secs) >= 3600 (scope NFR "h:mm:ss for videos over an hour"), else m:ss; same rule as server web/format.ts
```

Behaviour (copy the structures from the CLI page and the GDrive page, section 1.8):

- **Signed out** (`store::auth_snapshot().signed_in() == false` or `SignedOut`) → `self.render_sign_in_required()`.
- **Search.** `ui::TextInput::search(&theme, "team-videos-search", &state.search_input)`. On `Changed`, debounce 300 ms, then run `list_videos{q}`. `Cancelled` with text clears it, as at `settings_window.rs:4910-4917`.
- **Loading.** If the first request has no answer after 3 s, show `tr::loom::team_videos::waking()` ("Waking the server…").
- **Rows** (bordered card as in `render_recordings_list`):
  - Content: title, `owner.name · date · format_timestamp(duration)`.
  - Open (`icons/link.svg`) → `cx.open_url(watch_url)`.
  - Copy link (`icons/copy.svg`) → clipboard, then "Copied" for 2 s.
  - Comments (`icons/message-bubble.svg`) toggles `expanded`, which loads comments and `get_video` for the transcript.
  - Delete (`icons/trash.svg`) appears only when `owner.id == me`. It shows `crate::platform::confirm_dialog(APP_NAME, tr::loom::team_videos::delete_confirm(), yes, no, true)` in a spawned task (as at `settings_window.rs:1189-1196`), then `delete_video` and removes the row (E2E-17).
- **Expanded row.**
  - Comments in time order, with replies indented under the parent.
  - Each comment: `m:ss`, author, body. Click → `cx.open_url(format!("{watch_url}?t={time_sec}"))`.
  - The first 1,000 characters of the transcript and an "Open watch page" link.
  - Empty states come from `tr::loom::team_videos::*`.
- **Paging.** When `next_cursor` is set, show "Load more", which calls `list_videos{cursor}` and appends.
- **Errors.** A red line plus Retry, as on the CLI page.

---

## 8. W13: transcript text (F1) – `src/transcription/share_text.rs`

Declare it in `src/transcription.rs` beside the other submodules (`:57-59`) as `pub(crate) mod share_text;`, and re-export it with `pub(crate) use share_text::{share_transcript, share_transcript_for_project, ShareTranscript, TranscriptLine, MAX_TRANSCRIPT_CHARS};`.

```rust
pub(crate) const MAX_TRANSCRIPT_CHARS: usize = 200_000;     // server limit (SV-14)
#[derive(Debug, Clone, PartialEq)] pub(crate) struct TranscriptLine { pub start_sec: f64, pub end_sec: f64, pub text: String }
#[derive(Debug, Clone, PartialEq)] pub(crate) struct ShareTranscript { pub text: String, pub lines: Vec<TranscriptLine> }
/// Output time first: project.timeline.caption_segments (after cuts) when non-empty; else
/// project.captions.segments (source time). Skip blank text, collapse inner whitespace, trim,
/// sort by start (stable), text = lines joined with "\n". None when no line survives.
/// Truncate to MAX_TRANSCRIPT_CHARS on a char boundary by dropping whole trailing lines.
pub(crate) fn share_transcript(project: &cap_project::ProjectConfiguration) -> Option<ShareTranscript>;
pub(crate) fn share_transcript_for_project(project_path: &Path) -> Option<ShareTranscript>; // ProjectConfiguration::load(..).ok()?
```

The generation hook (run before upload when a model is installed) is in `editor_export.rs` (section 6.4, step 3). It is implemented in W11 so that W13 never edits `editor_export.rs`.

---

## 9. W15: strings (G1) and DT-20

### 9.1 `src/i18n/loom_surface_tests.rs`

The scaffold creates this file. W15 completes it.

```rust
use super::*;
pub(super) fn is_loom_surface_key(key: &str) -> bool { key.starts_with("loom.") }

#[test] fn loom_keys_exist_and_are_used() // KEYS has ≥1 loom.* key; each is non-empty (every_key_is_used_outside_the_catalog covers "used")
#[test] fn loom_strings_never_name_cap()  // read include_str!("../../locales/en.toml"); within the
       // "# === Cosmoxyn Loom" block assert no "Cap " / "Cap." / "Cap," / "Cap\"" / "cap.so" / "Cap's"
#[test] fn loom_english_matches_literals() // W15: (tr::loom::..(), "literal") pairs for every plain loom key,
       // + count check like settings_surface_tests.rs:1456-1466; formatted keys asserted with sample args
```

### 9.2 `locales/en.toml` layout (append at the end of the file)

Each task inserts its keys **only below its own anchor**, so parallel branches merge cleanly. The anchors are temporary coordination aids. AGENTS.md defaults to no comments, so **W15 deletes the `# ---` anchor lines** and keeps only the `# === Cosmoxyn Loom` marker, which `loom_strings_never_name_cap` needs. If you would rather keep no marker either, that test can scan `[loom.` tables instead.

```toml
# === Cosmoxyn Loom (desktop-b). Keys under [loom.*]; other locales fall back to English. ===
[loom.nav]
youtube = { text = "YouTube", max_px = 171, size = 13 }
team_videos = { text = "Team videos", max_px = 171, size = 13 }
# --- W9/W10: [loom.youtube] [loom.youtube.error] [loom.youtube.callback] ---
# --- W11: [loom.share] [loom.share.phase] ---
# --- W11b: [loom.recordings.status] [loom.recordings.action] ---
# --- W14: [loom.team_videos] [loom.team_api.error] ---
```

### 9.3 Initial key set (names are binding; the English text may be polished in W15)

- **`loom.youtube`:**
  - `title` "YouTube"
  - `description` "Videos you share upload to this channel as Unlisted."
  - `connect` "Connect YouTube"
  - `connecting` "Opening Google…"
  - `waiting` "Finish in your browser…"
  - `cancel` "Cancel"
  - `switch` "Switch channel"
  - `disconnect` "Disconnect"
  - `disconnect_confirm` "Disconnect YouTube? You can connect again any time."
  - `open_studio` "Open YouTube Studio"
  - `connected_as` "{email}"
  - `connected_since` "Connected {date}"
  - `not_connected` "Not connected"
  - `reconnect` "Reconnect YouTube"
  - `create_channel` "Create a channel"
- **`loom.youtube.error`:**
  - `not_configured` "This build has no YouTube sign-in configured."
  - `reconnect` "YouTube access was removed. Reconnect YouTube."
  - `keychain_denied` "Allow Cosmoxyn Loom to use the keychain, then try again."
  - `state_mismatch` "That sign-in did not come from this app. Try again."
  - `access_denied` "Google sign-in was cancelled."
  - `timed_out` "Google sign-in took too long. Try again."
  - `no_channel` "This Google account has no YouTube channel yet."
  - `youtube_off` "YouTube is turned off for this account. Ask your admin."
  - `quota` "YouTube's daily upload limit is reached. Try again tomorrow."
  - `upload_limit` "YouTube's upload limit for this channel is reached."
  - `too_long` "Videos over 15 minutes need a verified YouTube channel."
  - `network` "No connection to YouTube. Waiting to retry…"
  - `generic` "YouTube said: {message}"
- **`loom.youtube.callback`:**
  - `title` "YouTube connected"
  - `body` "You can close this tab and return to Cosmoxyn Loom."
  - `state_mismatch` "This sign-in link is not valid."
- **`loom.share`:**
  - `reshare_confirm` "Upload a new copy? The current link keeps the current video."
  - `copy_link` "Copy link"
  - `share_again` "Share again"
  - `cancel_upload` "Cancel upload"
  - `keeps_running` "The upload keeps going if you close this."
- **`loom.share.phase`:** `transcribing` "Transcribing…", `saving_link` "Saving link…"
- **`loom.recordings.status`:**
  - `not_shared` "Not shared"
  - `rendering` "Rendering"
  - `queued` "Waiting to upload"
  - `uploading` "Uploading {percent}%"
  - `waiting_for_network` "Waiting for network"
  - `paused` "Paused"
  - `failed` "Upload failed"
  - `saving_link` "Saving link"
  - `shared` "Shared"
- **`loom.recordings.action`:**
  - `share` "Share"
  - `copy_link` "Copy link"
  - `open` "Open"
  - `retry` "Retry"
  - `cancel` "Cancel upload"
  - `connect_youtube` "Connect YouTube"
  - `sign_in` "Sign in to finish sharing"
- **`loom.team_videos`:**
  - `title` "Team videos"
  - `description` "Everything your team has shared."
  - `search` "Search titles and transcripts"
  - `empty` "No videos yet."
  - `empty_matching` "No videos match."
  - `waking` "Waking the server…"
  - `load_more` "Load more"
  - `open` "Open"
  - `copy_link` "Copy link"
  - `copied` "Copied"
  - `comments` "Comments"
  - `no_comments` "No comments yet."
  - `transcript` "Transcript"
  - `no_transcript` "No transcript."
  - `delete` "Delete"
  - `delete_confirm` "Delete this video from Team videos? The YouTube video stays on your channel."
  - `retry` "Retry"
- **`loom.team_api.error`:**
  - `signed_out` "Signed out. Sign in again."
  - `forbidden` "You can only change your own videos."
  - `not_found` "This video was deleted."
  - `rate_limited` "Too many requests. Wait a minute."
  - `server` "The server had a problem ({status})."
  - `network` "Can't reach the server."

Rule from `tests.rs:855`: add a key only in the same commit as the `tr::loom::…` call that uses it.

---

## 10. W10, W11b, W12 UI specifics

### 10.1 W10: YouTube page – `src/youtube/settings_page.rs`

```rust
pub(crate) struct YouTubePageState { phase: PagePhase /* Idle|Opening|Waiting|Disconnecting */, cancel: Option<Arc<AtomicBool>>,
                                     error: Option<YouTubeError>, avatar: Option<Arc<gpui::RenderImage>>, task: Option<gpui::Task<()>> }
impl YouTubePageState { pub(crate) fn new() -> Self; }
impl SettingsWindow {
    pub(crate) fn youtube_page_shown(&mut self, window: &mut Window, cx: &mut Context<Self>); // refresh avatar if connected
    pub(crate) fn render_youtube(&self, cx: &mut Context<Self>) -> Vec<gpui::AnyElement>;
    fn youtube_connect(&mut self, window: &mut Window, cx: &mut Context<Self>);
    fn youtube_cancel(&mut self, cx: &mut Context<Self>);
    fn youtube_disconnect(&mut self, window: &mut Window, cx: &mut Context<Self>);
}
```

- **Connect** runs `oauth::begin_connect(&env, login_hint)` on the UI thread. `login_hint` is the signed-in company email, from the cached `user_profile` store section if it is present.
  - Then `cx.open_url(&attempt.browser_url)`, `phase = Waiting`, and `self.spawn_tokio(window, cx, oauth::finish_connect(env, attempt, cancel), |this, result, window, cx| ..)`.
  - On Ok → `phase = Idle` and fetch the avatar. Copy `fetch_profile_image`, `settings_window.rs:668-711`, with the size cap.
  - On Err → `error = Some(e)`.
- **Disconnected card.**
  - Shows "Not connected" and a Connect button (Primary; disabled when `ClientConfig::from_build()` is `None`, with `not_configured` text).
  - While waiting it shows `waiting` and a Cancel button.
  - For `NoChannel` it also shows "Create a channel", which opens `https://www.youtube.com/create_channel`.
- **Connected card.**
  - Shows a 32 px avatar, the channel title, the account email and "Connected <date>".
  - Buttons: Open YouTube Studio (`https://studio.youtube.com/channel/{channel_id}`), Switch channel, Disconnect (Destructive, confirm through `info`/`confirm` dialog).
- **`needs_reconnect`.** A red line with `error::reconnect` and a Reconnect button.
- Errors render in red: `theme.red_9`, size 12, as at `settings_pages.rs:5487-5494`.
- The page has no API key field (scope req. 2).

### 10.2 W11b: Settings → Recordings statuses – `src/settings_window.rs`

- **Data.**
  - `RecordingRow` (`:371`) gains `share: ShareStatus` and `length_secs: Option<f64>`.
  - `refresh_recordings` (`:1019`) maps the scan inside the background closure: `library::list_recordings().into_iter().map(|item| { let share = youtube::state::share_status(&item.path, item.sharing.as_deref()); let len = youtube::state::recording_length_secs(&item.path); (item, share, len) })`.
  - `set_recordings` (`:1111`) takes the tuples.
  - `library.rs` is unchanged.
- **Live percent.** In `render_recording_badges`, when `share` is Uploading, Queued or WaitingForNetwork, read `youtube::upload::snapshot(&path)` for the current percent.
  - `arm_recordings_poll` (`:1165`): also arm when any row's `share` is in progress. It then uses a 500 ms `cx.notify()` ticker, with no rescan. Phase changes arrive through the manager's `CHANGED` refresh loop (section 6.3).
- **Row** (scope req. 4): title; `date · length` (date from `sort_time_millis` via chrono; length as `m:ss`); a status pill `share.label()`. For `Failed`, the tooltip is the localized reason (copy `:3036-3049`).
- **Actions** in `render_recording_actions` (`:3083`):
  - `Shared` → Copy link (`icons/copy.svg`) and Open (`icons/link.svg`). This replaces the existing open-link block at `:3097-3107`.
  - `NotShared` → Share (`icons/cloud-upload.svg`) → `youtube::upload::share_from_library(path)`.
  - `Failed` or `Paused` → Retry (`icons/rotate-ccw.svg`) → `youtube::upload::retry(path)`.
    - Code `youtube_not_connected` or `reconnect` → "Connect YouTube" → `app_windows::open_settings(Page::YouTube, cx)`.
    - Code `signed_out` → "Sign in to finish sharing".
  - `Queued`, `Uploading` or `WaitingForNetwork` → Cancel → `youtube::upload::cancel(path)`.
  - Keep Edit, Open bundle and Delete.
  - Run every action with the `cx.spawn_in` + `gpui_tokio::Tokio::spawn` pattern at `:3127-3149`.
- **Instant tab.** Hide it: set `RecordingsTab::ALL` (`:328`) to `&[Self::All, Self::Studio]`. Keep `Instant` reachable through `.mode()` only for old recordings.
- Recents in the main window need no change. "Open link" already reads `sharing`.

### 10.3 W12: hide Instant Mode (D7) and screenshot Share (D8)

Use **constant flags, not deletions**, so code and string references stay alive. This keeps `every_key_is_used_outside_the_catalog` and `assets.rs` icon tests green.

- `src/main_window.rs`: add `pub(crate) const INSTANT_MODE_ENABLED: bool = false;`.
  - `Mode::from_store()` (`:140-145`): map `Instant` to `Studio` when the flag is off, and use the default `Studio`.
  - Pill (`:6798`): wrap the Instant button in `.when(INSTANT_MODE_ENABLED, ..)`.
  - Info cards (`:6214`) and the focus array (`:2997`): filter out `Mode::Instant` when the flag is off. Keep the indices stable: `index` is the position in the original `[Instant, Studio, Screenshot]` array, so the hover and focus arrays keep length 3.
- `src/mode_select_window.rs:315`: `.when(INSTANT_MODE_ENABLED, |this| this.child(self.render_card(Mode::Instant, cx)))`.
- `src/tray.rs:510`: skip the Instant item when the flag is off. `:752` still handles it.
- `src/hotkeys.rs:995`: `StartInstantRecording` → `start_from_hotkey(Mode::Studio, cx)`. `:1005-1011` cycles `Studio → Screenshot → Studio` when the flag is off.
- `src/app_windows.rs:1652`: `.unwrap_or(Mode::Studio)`.
- `src/main.rs:139` and `:721`: `"instant"` maps to Studio when the flag is off.
- `src/screenshot_editor.rs`: add `const SCREENSHOT_SHARE_ENABLED: bool = false;`, then `.when(SCREENSHOT_SHARE_ENABLED, |h| h.child(/* "screenshot-share" button, :2988-2997 */))`. Copy and Save stay.
- Tests that assert Instant UI (`tray.rs:~2432`, `main_window.rs:~7685`): change them to assert it is **absent** while the flag is off. List each change in the run report (DT-21 rule).
- **Settings → Quality "Instant" section (decided by GAPS G22, W12 owns it):** in `render_quality` the array entry `self.render_instant_quality(cx).into_any_element(),` (`src/settings_window.rs:3438`) is pushed only when `crate::main_window::INSTANT_MODE_ENABLED` is true (split the array as desktop-a does for `render_updates`). `render_instant_quality` (`:3485`) and its helpers stay compiled. Add `settings_window.rs` (Quality page only) to W12's file list in section 12.

---

## 11. Test list: DT-06..DT-20 and DSK-07..DSK-16 mapped to files

All are `#[test]` functions that build `loom_mock::rt()` and call `block_on`. Each test uses its own `TempStore`, `MemoryKeychain` and temporary project directory. **Never** touch the real keychain, store, Google or our server.

**Fake Google** (`src/youtube/fake.rs`, `#[cfg(test)]`). `FakeGoogle::start(script) -> (MockHttp, Arc<Mutex<FakeState>>)` serves:
- `/token` (authorization_code and refresh_token; `invalid_grant` when scripted);
- `/revoke`;
- `/youtube/v3/channels` (empty when scripted);
- `POST /upload/youtube/v3/videos?uploadType=resumable` → `200` + `Location: {url}/upload/session/{n}`;
- `PUT /upload/session/{n}`, which stores bytes by Content-Range, answers `308` + `Range: bytes=0-{last}` or `200 {"id":"vid{n}","status":{"uploadStatus":"uploaded"}}`, and supports `*/{total}` status queries.

Fault script entries: `ChunkFault::{Reset, Status(u16, Option<reason>), KeepOnly(u64), Unauthorized, Gone}` keyed by PUT index, plus `InsertFault`, `TokenFault` and `ChannelsEmpty`.

**Fake server.** A `MockHttp` handler that stores `POST /api/videos` bodies, returns `{"id":"w{n}","watchUrl":"{url}/v/w{n}",...}`, and can be scripted to answer 503 or 401.

**Project fixture** `fixture_project(root, size)`: Studio `recording-meta.json` as at `verify_tests.rs:1150-1168`; `output/result.mp4` = `SAMPLE_MP4` padded with a `free` box to `size`; optional `project-config.json` with captions. Call `ffmpeg::init()` first. Use `chunk_size = 512 KiB` and `size = 2 MiB + 12_345` unless the test says otherwise.

| ID | Test fn | File | Asserts |
|---|---|---|---|
| DT-06 | `pkce_verifier_is_43_to_128_urlsafe_chars`, `pkce_challenge_matches_rfc7636_vector` | `youtube/oauth.rs` | Length 86 and charset `[A-Za-z0-9-_]`. `pkce_challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk") == "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"`. Two calls differ. |
| DT-06b | `authorization_url_has_pkce_offline_consent_and_scopes` | `youtube/oauth.rs` | Query has `code_challenge_method=S256`, `access_type=offline`, `prompt=consent select_account`, all 4 scopes, and `redirect_uri=http://127.0.0.1:{port}`. |
| DT-07 | `loopback_with_correct_state_connects`, `loopback_with_wrong_state_is_refused` | `youtube/oauth.rs` | The test plays the browser: `reqwest::get("{redirect_uri}/?code=c&state=..")`. Correct → token POST carries `code_verifier`; keychain holds the refresh token; store `youtube.channelTitle` is set. Wrong state → 400 page, no token request, then `TimedOut` (short timeout) and no keychain write. `?error=access_denied` → `AccessDenied`. |
| DT-08 | `expired_access_token_refreshes_once`, `concurrent_callers_share_one_refresh`, `revoked_refresh_token_marks_reconnect` | `youtube/mod.rs` (env tests) | 1 refresh POST for 2 concurrent `access_token()` calls. `invalid_grant` → `ReconnectRequired`, keychain empty, `connection().needs_reconnect == true`. |
| DT-09 | `memory_keychain_round_trip`, `connect_never_writes_tokens_to_store`, `keychain_denied_is_reported` | `youtube/keychain.rs`, `youtube/oauth.rs` | set/get/delete works. The store file bytes do not contain the refresh or access token. `deny()` → `Keychain(AccessDenied)` and a user message mentioning the keychain. |
| DT-10 | `upload_start_is_resumable_unlisted_not_for_kids` | `youtube/upload.rs` tests | Insert request has `uploadType=resumable`, `part=snippet,status`, `X-Upload-Content-Length == size`, `X-Upload-Content-Type: video/mp4`, body `privacyStatus=="unlisted"`, `selfDeclaredMadeForKids==false`, `embeddable==true`. |
| DT-11 | `chunks_are_256k_multiples_with_correct_content_range` (+ pure `chunk_plan` test with `CHUNK_SIZE` and an 8 MiB×2+odd file) | `youtube/upload.rs` | Every PUT but the last has a length that is a multiple of 262,144. Content-Range ranges are contiguous and end at `total-1`. |
| DT-12 / DSK-07 | `network_reset_at_40_percent_resumes_from_reported_byte` | `youtube/upload.rs` | Reset on PUT #2 → a status query → resume. Received body bytes ≤ size + chunk. Final bytes == file. |
| DSK-08 | `odd_308_range_resumes_from_exact_next_byte` | `youtube/upload.rs` | `KeepOnly(300_001)` → next PUT `Content-Range` starts at the persisted offset, which is not chunk aligned. |
| DSK-09 | `five_hundreds_three_times_then_ok_backs_off_and_finishes` | `youtube/upload.rs` | 3×503 then success. Delays grow (record them through an injected sleep hook or check `attempts`). Done. |
| DSK-10 | `unauthorized_mid_upload_refreshes_once_and_continues` | `youtube/upload.rs` | One refresh POST. No new session (insert count == 1). |
| DT-13 | `quit_mid_upload_then_relaunch_resumes_from_saved_session` | `youtube/upload.rs` | `Stop::Shutdown` after PUT #2. Phase stays `Uploading`. A **new** `JobDeps`/manager `reconcile_in(&[dir])` makes its first request a status query on the same session URL. Insert count stays 1. |
| DT-14 | `cancel_pauses_and_retry_continues` | `youtube/upload.rs` | `Stop::User` → phase `Paused`, `ShareStatus::Paused`. `retry` → finishes, with no restart from byte 0. |
| DT-15 / DSK-11 | `quota_exceeded_fails_without_retry`, `upload_limit_exceeded_fails_without_retry` | `youtube/upload.rs` | One 403 → `Failed{code:"quota_exceeded"}`. No further PUTs. The message matches `tr::loom::youtube::error::quota()`. |
| DSK-12 | `expired_session_404_starts_one_fresh_session` | `youtube/upload.rs` | After the 404, a new insert. Exactly one completed video and one `POST /api/videos`. |
| DSK-13 | `reexport_after_start_drops_old_session` | `youtube/upload.rs` | Rewrite `output/result.mp4` with a different size between runs. No request to the old session URL. The new session receives the new bytes. |
| DSK-14 | `youtube_title_strips_angle_brackets_and_cuts_to_100`, `server_keeps_full_title` | `youtube/api.rs`, `youtube/upload.rs` | Insert title ≤100 chars with no `<>`. `POST /api/videos` has the original title, including emoji and non-Latin text (FE-11). |
| DT-16 | `success_saves_watch_link_and_posts_record_once` | `youtube/upload.rs` | `RecordingMeta.sharing.link == "{server}/v/w1"`, `sharing.id == "w1"`. No `youtu.be` string anywhere in `recording-meta.json`. `POST /api/videos` count == 1, with body `youtubeVideoId == "vid1"`. State phase `Shared`. |
| DT-17 / DSK-15 | `server_down_after_youtube_keeps_record_pending_then_sends_once` | `youtube/upload.rs` | Server 503 for longer than `server_window` → `ServerPending`, phase `SavingLink`, `video_id` set. Relaunch with the server OK → exactly 1 POST and **0** requests to the fake YouTube. |
| DSK-16 | `two_uploads_interrupted_both_resume_without_mixing_links` | `youtube/upload.rs` | Two projects. Shutdown during #1 while #2 is queued → reconcile → both are Shared, each with its own video ID and watch ID. Bytes per video equal that project's file. |
| FE-10 | `second_share_waits_in_queue` | `youtube/upload.rs` | The second project's state is `Queued` while the first uploads. They run in FIFO order. |
| DT-18 | `transcript_lines_in_time_order`, `prefers_output_time_track`, `no_captions_gives_none`, `blank_segments_give_none`, `truncates_at_200k_chars` | `transcription/share_text.rs` | Exact `text` string; `lines[i].start_sec` ascending. |
| DT-19 | `lists_paginates_with_cursor`, `search_sends_q`, `parses_comments_and_replies`, `maps_401_403_404_400_429`, `retries_through_cold_start_then_succeeds`, `gives_up_after_wake_window`, `create_video_is_idempotent_on_retry` | `team_api.rs` | Decoded structs. `Authorization: Bearer k` on every request. Error enum mapping. `WakePolicy::FAST`. |
| DT-19b | `format_timestamp_m_ss_and_h_mm_ss` | `team_videos.rs` | Same table as server WP-14: `(0,600)`→"0:00", `(134,600)`→"2:14", `(3599,3599)`→"59:59", `(134,3725)`→"0:02:14", `(3600,3725)`→"1:00:00", `(3725,3725)`→"1:02:05", `(134,0)`→"2:14". |
| DT-19c | `deserializes_server_contract_fixtures`, `groups_flat_comments_into_threads`, `deleted_parent_keeps_replies`, `null_time_comment_opens_watch_url_without_t` | `team_api.rs`, `team_videos.rs` | Server fixtures parse (G07); flat `createdAt`-ordered list → top-level sorted by `timeSec` (null first) with replies nested; `deleted:true` parent rendered as placeholder; `?t=` only when `timeSec` is set. |
| DT-19d | `new_video_body_matches_server_contract` | `youtube/upload.rs` | `POST /api/videos` body has `link == "https://youtu.be/vid1"`, integer `durationSec`, `title` ≤ 200 chars, `transcriptSegments` present and `transcript` absent when lines exist, neither when none (G01–G04). |
| DT-20 | `loom_keys_exist_and_are_used`, `loom_strings_never_name_cap`, `loom_english_matches_literals` + Cap's `i18n::` tests | `i18n/loom_surface_tests.rs` | Section 9.1. |
| DT-21 | the whole `cargo test --bin cap-gpui` | — | Cap's existing tests pass. Changed or removed ones are listed in the run report. |

DSK-17 (real keychain denied), DSK-19 and DSK-20 (sleep, Wi-Fi switch), FE-06/07/08 against real Google, and E2E-06/07/14/15 stay **manual**.

---

## 12. Who owns which file (no two parallel tasks share a file)

| Task | Creates | Edits |
|---|---|---|
| W9.0 scaffold | `youtube/{mod,api,keychain,oauth,settings_page,state,upload,fake}.rs` (stubs), `team_api.rs`, `team_videos.rs` (stubs), `loom_mock.rs`, `i18n/loom_surface_tests.rs` | `Cargo.toml`, `Cargo.lock`, `main.rs`, `settings_window.rs` (Page + fields + dispatch only), `settings_pages.rs` (3 visibility words), `i18n/mod.rs`, `i18n/tests.rs` (1 clause), `locales/en.toml` (block + anchors), `assets.rs` (ICON_SOURCES) |
| W9 | — | `youtube/mod.rs`, `youtube/keychain.rs`, `youtube/oauth.rs`, `youtube/api.rs`, `youtube/fake.rs` (Google parts), en.toml under the W9/W10 anchor |
| W10 | — | `youtube/settings_page.rs`, en.toml under the W9/W10 anchor |
| W13 | `transcription/share_text.rs` | `transcription.rs` (1 `mod` line + 1 `use`) |
| W14 | — | `team_api.rs`, `team_videos.rs`, en.toml under the W14 anchor |
| W11 | — | `youtube/state.rs`, `youtube/upload.rs`, `youtube/fake.rs` (upload routes), `editor_export.rs`, `editor_window.rs` (1 line, `:10816-10818`), `main.rs` (1 line after `:513`), en.toml under the W11 anchor |
| W11b | — | `settings_window.rs` (Recordings page only), en.toml under the W11b anchor |
| W12 | — | `main_window.rs`, `mode_select_window.rs`, `tray.rs`, `hotkeys.rs`, `app_windows.rs` (1 line), `main.rs` (`:139`, `:721`), `screenshot_editor.rs` |
| W15 | — | `i18n/loom_surface_tests.rs` (literal table), `locales/en.toml` (wording polish only) |

---

## 13. Sequence and parallelism

```
desktop-a W5..W8 (APP_ID, rename, server URL, Cap pages hidden, sign-in)  ── must be merged first:
        they edit store.rs, auth.rs, settings_window.rs Page::ALL, main.rs, en.toml, build.rs
                │
                ▼
        W9.0 scaffold (serial, 1 agent, ~1-2 h; must compile + full i18n tests green)
                │
   ┌────────────┼──────────────┬───────────────┬──────────────┐
   ▼            ▼              ▼               ▼              │
  W9 (A)      W14 (B)        W13 (C)         W12 (D)          │   wave 1: 4 agents in parallel,
 youtube core team api+page  share_text      hide Instant/    │   separate git worktrees,
 DT-06..09    DT-19          DT-18           screenshot share │   merge in any order
   │            │ (create_video ready)        │               │
   ├──► W10 (A) │                             │               │   wave 2: W10 ∥ W11
   │   YT page  │                             │               │
   └────────────┴──────────────┬──────────────┘               │
                               ▼                              │
                         W11 (E) upload manager + editor share │  needs W9 env, W14 create_video,
                         DT-10..17, DSK-07..16                 │  W13 share_transcript
                               │                              │
                               ▼                              │
                         W11b (E) Recordings statuses ◄───────┘  after W12 (both touch Instant UI)
                               │
                               ▼
                         W15 strings audit + DT-20 literal table, then full `cargo test --bin cap-gpui` (DT-21)
```

- **Parallel safely:**
  - Wave 1: W9, W14, W13 and W12.
  - Wave 2: W10 and W11.
  - The en.toml anchors keep merges conflict-free.
  - Use one git worktree per agent. Merge into `loom` one at a time, and run `cargo test --bin cap-gpui` after each merge. A shared target dir is fine if merges are serial.
- **Serial:**
  - The scaffold comes before everything else.
  - W11 comes after W9, W14 and W13. To start early, W11 can code against the stub signatures, but it cannot finish without the other three.
  - W11b comes after W11 and W12.
  - W15 comes last.
- **Do not** run two agents in one working tree. The test build locks `target/`, and Edit-tool replacements in shared files (`main.rs`, `en.toml`) race.
- **Commits:** `"<Task>: <summary>"`. Tick each task in `docs/loom/PROGRESS.md` as it lands. W9.0 is not in PROGRESS.md: add it under Phase 2 as "W9.0: desktop scaffold for W9-W15".

---

## 14. Decisions and dependencies an implementer must not guess

1. **Watch ID generation: the server mints it.** The app sends `youtubeVideoId` and receives `id` and `watchUrl`. Until then the status is "Saving link".
   - This follows scope journey step 5 ("server … returns the watch link").
   - The 04 test plan's FE-04 ("link still copyable when the server is stopped") cannot hold under the 29 Nov scope. It becomes: "status Saving link; link appears once the server answers; no second YouTube upload".
2. **Server contract (section 7.1) is final** (reconciled with server.md by GAPS.md). The server provides all of these:
   - `transcriptSegments`, for click-to-seek transcript lines on the watch page;
   - `?t=<sec>` on `/v/<id>`;
   - `owner.id`, for delete-own;
   - `parentId` and `timeSec` on comments.
3. **Re-share policy.** "Share again" on a shared recording makes a new YouTube video, a new record and a new link, after a confirm. The old link keeps working.
4. **Scopes `openid email`** are added so the page can show the Google account (scope req. 2). The consent screen in the 05 doc already lists them.
5. **Uploads stop when the app quits** (scope: out of scope to keep running). They resume on the next launch on their own (`Stop::Shutdown` keeps the phase).
6. **B4/W19 reuse (tightened by GAPS G10).** The core is built here in W9–W14 and **moved verbatim into `crates/loom-core` in W19** (cli-ci.md D1). To make that move mechanical, the following files are *core files* and obey these rules from their first commit:
   - Core files: `youtube/api.rs`, `youtube/oauth.rs`, `youtube/keychain.rs`, `youtube/state.rs` (only `LoomUpload` and its parts, `read`, `write`, `file_identity`, `try_lock`, `CHANGED`), a new `youtube/job.rs` holding `run_job`, `RetryPolicy`, `JobDeps`, `Stop`, `Progress`, `JobError`, `CHUNK_*` (split out of `youtube/upload.rs`, which keeps only the gpui manager glue), the `YouTubeEnv`/`Endpoints`/`ClientConfig`/`Connection`/`YouTubeError` types in `youtube/mod.rs` (move them to `youtube/core_types.rs`), `team_api.rs` minus `from_store`/`for_state`, and `transcription/share_text.rs`.
   - Core files may use only: `std`, `reqwest`, `serde`, `serde_json`, `tokio`, `bytes`, `flume`, `sha2`, `base64`, `getrandom`, `keyring` 4.1.5, `fs2`, `chrono`, `cap-project` (for `RecordingMeta`, `SharingMeta`, `ProjectConfiguration`). They must **not** use `gpui`, `gpui_tokio`, `crate::store`, `crate::auth`, `crate::transcription` (except `share_text`), `tr::`, `ffmpeg`, or anything `pub(super)` from Cap modules.
   - Desktop-only things are injected: `JobDeps` gains `transcript: Arc<dyn Fn(&Path) -> Option<ShareTranscript> + Send + Sync>` and `on_reconnect_required: Arc<dyn Fn() + Send + Sync>` (the desktop passes `share_transcript_for_project` and `youtube::mark_needs_reconnect`); `connection()`/`save_connection()` (store) and `probe_duration_secs`/`recording_length_secs`/`share_status` (ffmpeg, UI) live in a desktop-only `youtube/status.rs`; `YouTubeError::user_message` and `TeamApiError::user_message` become a desktop-only trait `LoomUserMessage` in `youtube/messages.rs` (they use `tr::`); `TeamApi::from_store`/`for_state` become free functions in desktop `team_videos.rs`/`youtube/upload.rs`.
   - Core code must compile on **Rust 1.88** (the root workspace toolchain), so W19 can build it for `apps/cli`. Edition 2024 let-chains are fine (stable since 1.88).
   - Keychain item: `KEYCHAIN_SERVICE = "com.cosmoxyn.loom.youtube"`, `KEYCHAIN_ACCOUNT = "refresh_token"` (G11). cli-ci.md uses the same names.
   `/apps/cli` is a different binary in the root workspace and cannot call the GPUI crate; after W19 both depend on `crates/loom-core`.
7. **Logging.** Never log access or refresh tokens, `code`, `state`, the PKCE verifier, resumable session URLs (they carry `upload_id`), our API key, or transcript text. Log only project path, offsets, sizes, status codes and error codes (SEC-03).

---

## Edits by the completeness critic (10 Dec 2026, see `GAPS.md`)

- **G01–G06, G33 (contract):** section 7.1 rewritten to the server's exact shapes: `NewVideo` now sends the required `link` (`https://youtu.be/<id>`, server-side only) and an integer `durationSec`, cuts `title` to 200 chars, and sends `transcriptSegments` only (never `transcript`); error bodies are `{error, message?, field?}`; comments come back flat in `createdAt` order with nullable `timeSec`/`author` and a `deleted` flag, and the desktop groups and sorts them; `isOwner` drives Delete; the server's `watchUrl` is used verbatim.
- **G07:** DT-19 loads `loom-server/contract/fixtures/*.json` via `include_str!`; new rows DT-19c and DT-19d.
- **G09:** `format_timestamp(secs, duration_secs)` chooses `h:mm:ss` per video (scope NFR); DT-19b uses the server's WP-14 table.
- **G10/G11:** core-file boundary rules added to section 14.6 so W19 can move the core into `crates/loom-core` without rewriting; keychain service/account fixed to `com.cosmoxyn.loom.youtube` / `refresh_token`.
- **G12:** keyring **4.1.5** (as `apps/cli`), not 3.6; `fs2 = "0.4"` added; an `#[ignore]` real-keychain round-trip test is run by the human.
- **G13:** the mock switch is the Cargo feature `loom-test-endpoints` + `LOOM_TEST_YOUTUBE_API_BASE` / `LOOM_TEST_GOOGLE_TOKEN_URL` (same names as cli-ci.md), replacing `LOOM_ALLOW_YOUTUBE_MOCK` / `LOOM_YOUTUBE_MOCK_BASE`.
- **G14:** `Origin::Cli` and a cross-process `.loom-upload.lock` (`fs2`) added to `state.rs`; `run_job` takes the lock first.
- **G21:** `Page::YouTube` and `Page::TeamVideos` go into both `ALL` and `VISIBLE`.
- **G22:** W12 also hides the Quality page's Instant section (`settings_window.rs:3438`).
- **G25:** library Share of a project with no transcript while a model is installed hands off to the editor (`request_editor_share` / `take_editor_share`), so scope req. 10 holds for every share path.
- **G20 (toolchain):** CI-LOCAL runs every command in this spec as `cargo +1.95.0 … --target aarch64-apple-darwin` (cli-ci.md 5.2 `gpui-test`). "Use the toolchain file" in section 0 is for interactive dev only; a task is done when the 1.95.0 run passes.
- **G26:** FE-04 and DT-16 restatements in this spec are adopted; the full revised manual table is in `GAPS.md` section C and goes to `docs/loom/MANUAL-TESTS.md` in W17.
