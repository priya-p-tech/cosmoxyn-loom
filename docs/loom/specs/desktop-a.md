# Desktop spec A: W5 to W8 (A1 to A5, B1 to B3, C1, C2)

Scope: `apps/desktop-gpui` plus `scripts/bundle-gpui.mjs`, `scripts/bundle-gpui.test.mjs`,
`apps/desktop-gpui/{tauri.conf.json,Info.plist,macos/*.lproj,build.rs,packaging/}`.
Written against branch `loom` at `79ce57d8f5` (= tag `cap-v0.6.3` + the W0 docs commit).
All line numbers below are at that commit. Re-grep before editing; lines drift as soon as
the first edit lands, so edit bottom-up within a file or search by the quoted code.

Scope precedence: 01-scope (29 Nov) wins over 02/03/04/05 (21 Nov). Nothing in W5 to W8
conflicts with the 29 Nov additions (watch page, `/v/<id>`, Recordings statuses); those land
in W4b/W11b. One knock-on: `Copy link` must never show a YouTube URL, which is W11b's job.

---

## 0. Repo rules that bind this work (AGENTS.md, CLAUDE.md, apps/desktop-gpui/README.md)

`CLAUDE.md` only says "read AGENTS.md". The rules that matter here:

1. **No code comments** unless they record non-obvious context found while fixing a bug
   (an upstream bug, a platform quirk, a trade-off). No narration, no "TODO", no comments
   that describe the change being made. This applies to Rust, JS, TOML and shell too.
2. **Clippy-clean on the first try.** These are `deny` in the workspace and fail
   `cargo clippy -D warnings`: `dbg!`; `let _ = async_fn();`; `a - b` on
   `Duration`/`Instant` (use `saturating_sub` / `saturating_duration_since`);
   nested `if a { if b {} }` (use `if a && b` / let-chains); `.clone()` on `Copy`;
   redundant closures; `&Vec<T>`/`&String` params; `len() == 0`; `let _ = unit_fn();`;
   `unwrap_or_else(|| cheap)`; index loops; `min().max()` instead of `clamp`.
   `unused_must_use` is deny: handle every `Result`. `let _ = x;` is allowed only to discard
   a `Result` on purpose.
3. **Dead code is a warning, and warnings fail clippy.** Disabling a feature must keep its
   code reachable (gate at runtime with a `const bool`, do not delete the callers). This is
   why B1/B2 below gate instead of delete.
4. **JS/JSON: Biome.** Tabs, double quotes, organized imports. After editing
   `scripts/*.mjs` or JSON run `bun run biome check --write <files>`.
5. **Post-edit checks** (run before saying done): `cargo fmt --all` and `cargo check` in
   `apps/desktop-gpui` (it is its own Cargo workspace, crate `cap-desktop-gpui`, binary
   `cap-gpui`). Do not run full-repo checks by default.
6. **Do not start dev servers or Docker services** unless the task owns them.
7. **Commits:** AGENTS.md says conventional style and "never add Co-authored-by or other
   attribution trailers". The 05 brief overrides the message format for this project:
   `<task ID>: <summary>` (for example `W5: one APP_ID constant`). Keep AGENTS.md's no-trailer
   rule unless the human says otherwise.
8. **Do not change `crates/*`** unless unavoidable (05 brief). Two `crates/` and `apps/cli`
   hits are listed in section 9 and deliberately left for later tasks.
9. **Do not delete Cap tests to make the suite pass.** A test for a feature we remove may be
   rewritten or deleted with a note in the run report. Every test change below is listed.
10. README facts that matter:
    - `apps/desktop-gpui` is a **separate Cargo workspace** with its own
      `rust-toolchain.toml` = `stable` (here `rustc 1.100.1`). The root's Rust 1.88 does not
      apply. Cap's CI and `scripts/build-gpui-binary.sh` use `1.95.0`
      (`CAP_GPUI_RUST_TOOLCHAIN`), which is not installed yet.
    - It needs the patched gpui checkout at `<repo>/../zed-cap`
      (`scripts/prepare-gpui-dependency.sh`, `Cargo.toml:307-308`). At the time of writing
      only `Cosmoxyn-Loom-Docs/zed-cap.tmp.rVnOjO` exists, so W1 has not finished; no
      desktop test in this spec can run before W1.
    - First build about 11 minutes and 6.4 GB; then about 22 s per app-crate rebuild.
    - Pixel/sample loops go in `kernels/` (not relevant to W5 to W8).
    - Log filter is `RUST_LOG=cap_gpui=debug` (binary name), not the package name.
    - Test/sandbox overrides already exist and are useful for running next to a real Cap:
      `CAP_GPUI_APP_DATA_DIR`, `CAP_GPUI_TAURI_STORE`, `CAP_GPUI_LOG_DIR`,
      `CAP_GPUI_RESOURCES_DIR`, `CAP_GPUI_UPDATE_STAGING_DIR`.
    - **Store contract** (`src/store.rs:1-17`, README "The store contract"): the `store` file
      is raw JSON shared with older apps; every write is a read-modify-write of one key or one
      section (`set_store_setting`, `set_store_value`, `update_store_section`). Never
      serialize a typed struct over it.
    - `tauri.conf.json` is packaging only; `scripts/bundle-gpui.mjs` stages the binary and
      runs `tauri bundle`.

How Cap's own CI runs these tests (`.github/workflows/ci.yml:410-446`), to copy into
`scripts/loom-ci-local.sh`:

```sh
node scripts/setup.js
node scripts/sync-desktop-versions.mjs && ./scripts/prepare-gpui-dependency.sh
# macOS only: tests link Spacedrive.framework from the debug Frameworks dir
mkdir -p apps/desktop-gpui/target/debug/Frameworks
ln -sfn "$PWD/target/Frameworks/Spacedrive.framework" apps/desktop-gpui/target/debug/Frameworks/Spacedrive.framework
cargo test --manifest-path apps/desktop-gpui/Cargo.toml --locked --bin cap-gpui
cargo test --manifest-path apps/desktop-gpui/Cargo.toml --locked -p cap-i18n-build
node --test scripts/bundle-gpui.test.mjs scripts/build-macos-packages.test.mjs
```

(Cap's CI passes `--target <triple>`, which puts artifacts under `target/<triple>/debug`; the
Frameworks link must match whichever layout is used.)

---

## 1. Where the 02 technical plan is wrong at this tag

| # | 02 plan says | Actual code at `cap-v0.6.3` | Consequence |
|---|---|---|---|
| 1 | A2 files include `src/notifications.rs` | No such file. `so.cap.desktop` lives in `store.rs`, `diagnostics.rs`, `transcription.rs`, `installer.rs`, `library.rs`, `platform/windows/url_scheme.rs`, `app_windows.rs` (a test only); `main.rs:190` is a comment only | Use the list in section 3 |
| 2 | D5 edits `src/recordings_overlay.rs::share_recording` and `src/automation.rs`; Share runs `render_for_project` | None of these exist. Share is `editor_export.rs:1179 start_link_export`, which calls `crate::upload::upload_exported_video` at `editor_export.rs:1333` (`upload.rs:1366`) | W11 must target `editor_export.rs` |
| 3 | "`auth::begin_sign_in()` starts a loopback listener and opens the browser" | `begin_sign_in` (`auth.rs:129`) only binds the listener and builds the URL; the browser is opened by `SignIn::start` in `sign_in.rs:138` (`cx.open_url`) | C1 changes go in `sign_in.rs` as well as `auth.rs` |
| 4 | "Today the app opens `...?type=api_key&port=<port>&platform=desktop`" | `platform=desktop` only in a **release** build whose server equals `DEFAULT_SERVER_URL`. Debug builds (`cfg!(debug_assertions)`) and any custom server URL send `platform=web` (`auth.rs:674-679`). `port` is omitted when the loopback bind fails (`auth.rs:166-169`) | Server must treat `web` and `desktop` the same: 302 to loopback when `port` is present |
| 5 | Sign-out "calls `POST /api/auth/signout` ... then clears the store as the app already does" | The app never calls the server on sign-out: `auth::sign_out()` (`auth.rs:242`) only clears the store; `settings_window.rs:2228 clear_local_auth` | W8 adds the revoke call (section 6) |
| 6 | App calls only `/plan` and `/organizations` after sign-in | Settings also calls `GET /api/desktop/user/profile` (`settings_window.rs:650-664`) and `GET /api/desktop/user/profile/image` (`settings_window.rs:666-709`). **A 401 from either signs the app out** (`settings_window.rs:2264-2270`, `2337-2343`). The account card opens `{server}/dashboard` (`settings_window.rs:2006-2010`) | Server must implement both profile routes and should answer `/dashboard`. See section 7 |
| 7 | C1: "raise request timeouts to 90 s" | Current: connect 10 s, total 45 s (`auth.rs:338-342`), shared by `authed_request` and the Cap multipart upload client `api_client()`. Sign-in wait is already 15 min (`auth.rs:45`) | Raise only the shared `authed_request` client (section 6), to keep `upload/verify_tests.rs` budgets intact |
| 8 | C2 text lives in `src/sign_in.rs` | `sign_in.rs` has no user text. Strings are in `locales/en.toml` (`[settings.sidebar]` 274-287, `[main.sign_in]` 1121-1130, `[auth]` 1350-1351) and the loopback page `CALLBACK_HTML` in `auth.rs:17-43` ("Signed in — Cap", "return to Cap") | Section 6 |
| 9 | B3: "Keep model downloads from Hugging Face in `transcription.rs`" | Whisper/Parakeet models download from **github.com/CapSoftware/transcription-models** releases (`transcription.rs:530-699`); only the aligner is on huggingface.co (`transcription.rs:947`) | Keep both (SEC-01 allows GitHub and Hugging Face) but the human should know models come from Cap's GitHub org. Listed in needs_human |
| 10 | A1: "remove the updater endpoint and key" | Also `bundle.createUpdaterArtifacts: true` (`tauri.conf.json:21`) makes `tauri bundle` demand `TAURI_SIGNING_PRIVATE_KEY`; and `scripts/bundle-gpui.test.mjs:42-64` asserts Cap's identity, updater endpoint and key | Set it to `false` and rewrite that test (section 4) |
| 11 | B2: only `settings_window.rs` and `settings_pages.rs` | Hidden pages are also reachable from the Help menu (`menus.rs:205-219`, items at `menus.rs:440-442`), the main window bell (`main_window.rs:3938-3944`), the `open_settings` deep-link action (`deeplink.rs:578-584`) and dev restore (`dev_restore.rs:159`) | All go through `Page::from_slug` or are listed in section 5 |
| 12 | B1: one "Check for updates" | Three entry points: menu `CheckForUpdate` (`menus.rs:175-177`), sidebar footer (`settings_window.rs:2138-2155`), "View previous versions" (`settings_window.rs:2130-2136`, opens `https://cap.so/download/versions`); plus General → Updates section (`settings_window.rs:3249`, `render_updates` at 4452) | Section 5 |
| 13 | Not mentioned | Single-instance detection checks the running binary's file name against `"Cap"`/`"cap-gpui"` (`single_instance.rs:124-139`). Renaming the main binary without updating it lets a second instance start | Section 4 (A4) |
| 14 | Not mentioned | `Settings → CLI` installs a shim named `cap` (`crates/cli-install/src/lib.rs:26`), the same one a real Cap install uses | Recommend hiding the CLI page (section 5, needs human) |
| 15 | Not mentioned | The bundled `cap-cli` reads the desktop app's data by bundle id `so.cap.desktop` (`apps/cli/src/credentials.rs:22`, `automation.rs:17`, `recordings.rs:14`) and defaults to `https://cap.so` (`credentials.rs:17`) | W19/B4 must switch these to `com.cosmoxyn.loom` and our server, or the CLI-driven E2E tests read real Cap's data |
| 16 | Not mentioned | `crates/recording/src/sources/screen_capture/mod.rs:735,745` treats bundle ids starting with `so.cap.desktop` as "ours" when listing capturable macOS windows | Low impact (our panels are at levels above 3); leave unless the window picker shows our own windows. See section 9 |
| 17 | Plan cites commit `adc4ddc` (21 Nov) | Branch is at `cap-v0.6.3` = `029aa29a4c` + `79ce57d8f5` | Re-verify all D/E/F paths before W9+ |

---

## 2. The identity module (new file `src/app_identity.rs`)

One place for every product constant. Register it in `src/main.rs` next to the other
modules (alphabetical: after `mod app_sounds;` at line 6 add `mod app_identity;`).

```rust
pub const APP_ID: &str = "com.cosmoxyn.loom";
pub const APP_NAME: &str = "Cosmoxyn Loom";
pub const MAIN_BINARY_NAME: &str = "CosmoxynLoom";
pub const LINK_SCHEME: &str = "cosmoxyn-loom";
pub const AUTO_UPDATE_ENABLED: bool = false;

pub const DEFAULT_SERVER_URL: &str = match option_env!("LOOM_SERVER_URL") {
    Some(url) => url,
    None => "http://localhost:8080",
};

pub const REPO_URL: &str = match option_env!("LOOM_REPO_URL") {
    Some(url) => url,
    None => "https://github.com/priya-p-tech/cosmoxyn-loom",
};

pub const RELEASES_URL: &str = match option_env!("LOOM_RELEASES_URL") {
    Some(url) => url,
    None => "https://github.com/priya-p-tech/cosmoxyn-loom/releases/latest",
};

pub fn is_app_link(raw: &str) -> bool {
    reqwest::Url::parse(raw).is_ok_and(|url| url.scheme() == LINK_SCHEME)
}
```

Decisions and why:

- `APP_ID`, `APP_NAME`, `LINK_SCHEME` are the 21 Nov decisions (01 req 11).
- `MAIN_BINARY_NAME = "CosmoxynLoom"`: the executable inside `Cosmoxyn Loom.app/Contents/MacOS/`
  and `CosmoxynLoom.exe` on Windows. No space, so no quoting risk in the bundler, NSIS, the
  Windows URL-handler command (`url_scheme.rs:93`) or scripts. Users see `productName`
  ("Cosmoxyn Loom") in the Dock, Start menu, install folder and permission prompts, and
  `FileDescription` in Task Manager. If the human prefers `"Cosmoxyn Loom"`, change it here,
  in `tauri.conf.json` and in `bundle-gpui.mjs` together; DT-01's config test catches drift.
- `DEFAULT_SERVER_URL` is read at **compile time** with `option_env!`. Cargo records env vars
  read by `option_env!` in the crate's dep-info, so changing `LOOM_SERVER_URL` rebuilds the
  app crate (about 22 s), not the world. `build.rs` validates it (section 4, A5).
- `REPO_URL`/`RELEASES_URL` default to `origin` of this checkout
  (`git remote -v` → `https://github.com/priya-p-tech/cosmoxyn-loom.git`). Needs human
  confirmation; overridable at build time.
- `AUTO_UPDATE_ENABLED = false` gates the updater at runtime so its code stays reachable
  (rule 3).
- `store::DEFAULT_SERVER_URL` (`store.rs:942-944`) stays as the name every caller uses; it
  becomes a re-export: replace lines 942-944 with
  `pub use crate::app_identity::DEFAULT_SERVER_URL;`. This keeps `auth.rs:13`,
  `settings_window.rs:39`, `store.rs:1462,1744` and `settings_window/server_change_tests.rs`
  compiling unchanged.

The module also holds the DT-01/DT-02/DT-03 tests (section 8).

---

## 3. W5 — A2: one APP_ID constant (DT-01)

Commit: `W5: one APP_ID constant`. Every runtime `so.cap.desktop` becomes `APP_ID`, so
settings, logs, models, thumbnails, update staging and the single-instance lock never touch a
real Cap install. (The Windows single-instance mutex name is a hash of the pidfile path,
`single_instance.rs:1043-1046`, and the pidfile is `app_data_dir()/cap-gpui.pid`,
`single_instance.rs:31-33`, so instance isolation follows from `app_data_dir`.)

| File:line | Current | Change |
|---|---|---|
| `src/main.rs:6` | `mod app_sounds;` | add `mod app_identity;` after it; create `src/app_identity.rs` (section 2) |
| `src/store.rs:5` | doc: ``inside `so.cap.desktop`'s app-data dir`` | reword: "inside this app's app-data dir ([`crate::app_identity::APP_ID`])" |
| `src/store.rs:159-163` | doc comment about `so.cap.desktop` and 0.6.0 compatibility | replace with one line: "This app's app-data dir, named by [`crate::app_identity::APP_ID`]." (the compatibility claim is no longer true) |
| `src/store.rs:174` | `.join("Library/Application Support/so.cap.desktop")` | `.join("Library/Application Support").join(crate::app_identity::APP_ID)` |
| `src/store.rs:181` | `.join("so.cap.desktop")` | `.join(crate::app_identity::APP_ID)` |
| `src/store.rs:191` | `base.join("so.cap.desktop")` | `base.join(crate::app_identity::APP_ID)` |
| `src/diagnostics.rs:69-72` | doc mentions `~/Library/Logs/so.cap.desktop` and "same directory the Tauri app writes into" | reword to `~/Library/Logs/<APP_ID>` and `<local data>/<APP_ID>/logs`; drop the shared-folder sentence |
| `src/diagnostics.rs:84` | `.join("so.cap.desktop")` | `.join(crate::app_identity::APP_ID)` |
| `src/diagnostics.rs:90` | `.join("so.cap.desktop")` | `.join(crate::app_identity::APP_ID)` |
| `src/main.rs:190` | doc: ``into `~/Library/Logs/so.cap.desktop` on macOS (the directory the Tauri app already writes into)`` | "into [`diagnostics::logs_dir`]" |
| `src/transcription.rs:168` | doc: ``for the `so.cap.desktop` identifier`` | ``for [`crate::app_identity::APP_ID`]`` |
| `src/transcription.rs:175` | `.join("so.cap.desktop")` | `.join(crate::app_identity::APP_ID)` |
| `src/transcription.rs:3028` (test `model_paths_match_the_tauri_layout`) | `assert!(base.ends_with("so.cap.desktop/transcription_models"));` | `assert!(base.ends_with(Path::new(crate::app_identity::APP_ID).join("transcription_models")));` (import `std::path::Path` in the test module if missing) |
| `src/installer.rs:255` | `.join("so.cap.desktop")` | `.join(crate::app_identity::APP_ID)` |
| `src/library.rs:1429` | doc: ``not the `so.cap.desktop` app-data dir both apps share`` | ``not the app-data dir`` |
| `src/library.rs:1439` | `base.join("so.cap.desktop.gpui").join("thumbnails")` | `base.join(format!("{}.gpui", crate::app_identity::APP_ID)).join("thumbnails")` |
| `src/platform/windows/url_scheme.rs:97` | `"URL:so.cap.desktop protocol"` | `&format!("URL:{} protocol", crate::app_identity::APP_ID)` |
| `src/app_windows.rs:9341` (test `rules_that_need_more_than_a_title_never_match_our_windows`) | `bundle_identifier: Some("so.cap.desktop".to_string()),` | `Some(crate::app_identity::APP_ID.to_string())` |
| `src/store.rs:1-17` module doc | says the store is shared with 0.6.0 and earlier | trim to: two files inside the app-data dir; keep the read-modify-write rule (it still matters: it keeps unknown keys) |

Resulting paths (macOS / Windows):

- settings store: `~/Library/Application Support/com.cosmoxyn.loom/store` / `%APPDATA%\com.cosmoxyn.loom\store`
- gpui state: same folder, `gpui-state.json`; pidfile `cap-gpui.pid`
- logs: `~/Library/Logs/com.cosmoxyn.loom` / `%LOCALAPPDATA%\com.cosmoxyn.loom\logs`
- models: `~/Library/Application Support/com.cosmoxyn.loom/transcription_models` / `%LOCALAPPDATA%\com.cosmoxyn.loom\transcription_models`
- thumbnail cache: `~/Library/Caches/com.cosmoxyn.loom.gpui/thumbnails` / `%LOCALAPPDATA%\com.cosmoxyn.loom.gpui\thumbnails`
- update staging (disabled by B1): `<cache>/com.cosmoxyn.loom/updates`

Not changed in W5 (and why): `crates/recording/.../screen_capture/mod.rs:735,745,957,997,1056`
(shared crate, low impact), `crates/export/tests/export_benchmark.rs:99` (bench),
`apps/cli/src/{automation.rs:17,credentials.rs:22,recordings.rs:14}`, `apps/cli/tests/cli.rs:745`
(W19/B4), `scripts/verify-recording-pipeline.mjs:39-67`, `scripts/instant-mode-performance-macos.py:25`
(Cap dev harnesses, not shipped), `.github/workflows/desktop-release.yml:498-499` (H2 disables it),
`.github/ISSUE_TEMPLATE/bug_report.md:26-28` (optional doc fix), `tauri.conf.json:5` (W6, A1).

Done when: DT-01 passes (section 8), `cargo test --bin cap-gpui` passes, and
`grep -rn "so\.cap\.desktop" apps/desktop-gpui/src` prints nothing.

---

## 4. W6 — A1, A3, A4, A5: rename, link scheme, installer names, server URL (DT-02, DT-03)

Commit: `W6: rename to Cosmoxyn Loom, cosmoxyn-loom:// scheme, server URL from LOOM_SERVER_URL`
(or split A1+A4, A3, A5 into three commits; the brief allows either).

### A1 — `apps/desktop-gpui/tauri.conf.json`

| Line | Current | Change |
|---|---|---|
| 3 | `"productName": "Cap",` | `"productName": "Cosmoxyn Loom",` |
| 4 | `"mainBinaryName": "Cap",` | `"mainBinaryName": "CosmoxynLoom",` |
| 5 | `"identifier": "so.cap.desktop",` | `"identifier": "com.cosmoxyn.loom",` |
| 7-12 | `"updater": { "endpoints": [crabnebula...], "pubkey": "..." },` | delete the whole `updater` object (leave `"plugins": { "deep-link": ... }`) |
| 15 | `"schemes": ["cap-desktop"]` | `"schemes": ["cosmoxyn-loom"]` |
| 21 | `"createUpdaterArtifacts": true,` | `"createUpdaterArtifacts": false,` (otherwise `tauri bundle` requires `TAURI_SIGNING_PRIVATE_KEY`) |
| 24 | `"longDescription": "Cap is the open source alternative to Loom. ..."` | `"longDescription": "Cosmoxyn Loom is Cosmoxyn's internal screen recorder, based on Cap (AGPL-3.0)."` |
| 42-49 | `"fileAssociations": [{ "ext": ["cap"], "name": "Cap Project", ... "role": "Editor" }]` | delete the `fileAssociations` array. On Windows NSIS would otherwise take over the `.cap` association from a real Cap install (01: "never clashes with a real Cap install") |

Keep: `externalBin` (`cap-muxer`, `cap-cli`; 07 smoke-tests `cap-cli`), icons, resources,
`macOS.minimumSystemVersion` 12.3, entitlements, `files` (the lproj mapping), dmg layout, NSIS
config, `webviewInstallMode: skip`, `linux` (unused).

Tauri merges `apps/desktop-gpui/Info.plist` into the generated one and derives
`CFBundleName`/`CFBundleDisplayName` from `productName`, `CFBundleExecutable` from
`mainBinaryName`, `CFBundleIdentifier` from `identifier`, and `CFBundleURLTypes` from
`plugins.deep-link.desktop.schemes`. After a bundle, verify:

```sh
plist="apps/desktop-gpui/target/aarch64-apple-darwin/release/bundle/macos/Cosmoxyn Loom.app/Contents/Info.plist"
/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$plist"            # com.cosmoxyn.loom
/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$plist"            # CosmoxynLoom
/usr/libexec/PlistBuddy -c 'Print :CFBundleURLTypes:0:CFBundleURLSchemes:0' "$plist"  # cosmoxyn-loom
/usr/libexec/PlistBuddy -c 'Print :NSScreenCaptureUsageDescription' "$plist"
```

### A4 — packaging and branding

**`apps/desktop-gpui/Info.plist`**

| Line | Current | Change |
|---|---|---|
| 27 | `<string>Cap Recording</string>` (CFBundleTypeName) | `<string>Cosmoxyn Loom Recording</string>` |
| 31 | `<string>Default</string>` (LSHandlerRank) | `<string>Alternate</string>` (never becomes the default `.cap` opener over a real Cap) |
| 37 | `Cap uses your camera to record you in your Caps` | `Cosmoxyn Loom uses your camera to record you.` |
| 39 | `Cap uses your microphone to record you in your Caps` | `Cosmoxyn Loom uses your microphone to record your voice.` |
| 41 | `Cap captures your screen as part of recording your Caps` | `Cosmoxyn Loom captures your screen to make your recordings.` |

**`apps/desktop-gpui/macos/<lang>.lproj/InfoPlist.strings`** (three lines each; replace the
whole file content; keep the `KEY = "value";` format):

| File | NSCameraUsageDescription | NSMicrophoneUsageDescription | NSScreenCaptureUsageDescription |
|---|---|---|---|
| `en.lproj` | `Cosmoxyn Loom uses your camera to record you.` | `Cosmoxyn Loom uses your microphone to record your voice.` | `Cosmoxyn Loom captures your screen to make your recordings.` |
| `de.lproj` | `Cosmoxyn Loom verwendet Ihre Kamera, um Sie aufzunehmen.` | `Cosmoxyn Loom verwendet Ihr Mikrofon, um Ihre Stimme aufzunehmen.` | `Cosmoxyn Loom nimmt Ihren Bildschirm für Ihre Aufnahmen auf.` |
| `es.lproj` | `Cosmoxyn Loom usa tu cámara para grabarte.` | `Cosmoxyn Loom usa tu micrófono para grabar tu voz.` | `Cosmoxyn Loom graba tu pantalla para crear tus grabaciones.` |
| `fr.lproj` | `Cosmoxyn Loom utilise votre caméra pour vous enregistrer.` | `Cosmoxyn Loom utilise votre micro pour enregistrer votre voix.` | `Cosmoxyn Loom enregistre votre écran pour créer vos enregistrements.` |
| `hi.lproj` | `Cosmoxyn Loom आपको रिकॉर्ड करने के लिए आपके कैमरा का उपयोग करता है।` | `Cosmoxyn Loom आपकी आवाज़ रिकॉर्ड करने के लिए आपके माइक्रोफ़ोन का उपयोग करता है।` | `Cosmoxyn Loom आपकी रिकॉर्डिंग बनाने के लिए आपकी स्क्रीन रिकॉर्ड करता है।` |
| `ja.lproj` | `Cosmoxyn Loomはあなたを録画するためにカメラを使用します。` | `Cosmoxyn Loomはあなたの声を録音するためにマイクを使用します。` | `Cosmoxyn Loomは録画を作成するために画面を録画します。` |
| `zh-Hans.lproj` | `Cosmoxyn Loom 使用你的摄像头录制你。` | `Cosmoxyn Loom 使用你的麦克风录制你的声音。` | `Cosmoxyn Loom 录制你的屏幕来制作录像。` |

**`apps/desktop-gpui/build.rs`** (Windows exe resource, lines 36-42; plus A5 below):

```rust
.set("ProductName", "Cosmoxyn Loom")
.set("FileDescription", "Cosmoxyn Loom")
.set("OriginalFilename", "CosmoxynLoom.exe")
.compile()
.expect("failed to compile the Windows icon resource");
```

**`scripts/bundle-gpui.mjs:28-30`**

```js
export function mainBinaryName(target) {
	return targetPlatform(target) === "win32" ? "CosmoxynLoom.exe" : "CosmoxynLoom";
}
```

**`scripts/bundle-gpui.test.mjs`**

- `:21-24` delete the comment and `shippedUpdaterPubkey`.
- `:31-32` expect `"CosmoxynLoom.exe"` and `"CosmoxynLoom"`.
- `:42-64` replace test "the GPUI app keeps the identity every existing install updates into" with
  "the GPUI app has the Cosmoxyn Loom identity and no updater": assert
  `productName === "Cosmoxyn Loom"`, `mainBinaryName === "CosmoxynLoom"`,
  `identifier === "com.cosmoxyn.loom"`, `gpuiConfig.plugins.updater === undefined`,
  `deepEqual(gpuiConfig.plugins["deep-link"], { desktop: { schemes: ["cosmoxyn-loom"] } })`,
  `bundle.createUpdaterArtifacts === false`, `bundle.fileAssociations === undefined`, and that
  `readFileSync(tauri.conf.json, "utf8")` does not include `"crabnebula"`.
  Drop the `UPDATER_PUBLIC_KEY` regex assertion (installer.rs keeps the constant but it no
  longer has to match a config that has no key).
- Run: `node --test scripts/bundle-gpui.test.mjs` and
  `bun run biome check --write scripts/bundle-gpui.mjs scripts/bundle-gpui.test.mjs apps/desktop-gpui/tauri.conf.json`.

**`packaging/windows/installer-hooks.nsh`**: no change. Its macros only name `cap-gpui.exe`,
`cap-exporter.exe` and `cap-cli.exe` inside `$INSTDIR` (our own install dir), and
`bundle-gpui.test.mjs:126-155` pins them. **Icons** (`icons/`), `packaging/macos/dmg-background.png`,
`packaging/windows/nsis-{header,sidebar}.bmp`: optional new art (02 A4 says optional).

**Rust code that knows the binary or app name**

| File:line | Current | Change |
|---|---|---|
| `src/menus.rs:43-45` | doc + `pub const APP_NAME: &str = "Cap";` | `pub use crate::app_identity::APP_NAME;` (drop the doc) |
| `src/single_instance.rs:124-128` `is_cap_gpui_image` | `#[cfg(windows)] const IMAGE_NAMES: [&str; 2] = ["Cap.exe", "cap-gpui.exe"];` / `#[cfg(not(windows))] ... = ["Cap", "cap-gpui"];` | `#[cfg(windows)] const IMAGE_NAMES: [&str; 2] = ["CosmoxynLoom.exe", "cap-gpui.exe"];` and `#[cfg(not(windows))] const IMAGE_NAMES: [&str; 2] = [crate::app_identity::MAIN_BINARY_NAME, "cap-gpui"];` (a `const` cannot `format!` the `.exe` name; DT-01's config test asserts `MAIN_BINARY_NAME == "CosmoxynLoom"` so the Windows literal cannot drift). Without this, the pidfile owner is treated as stale and a second instance starts |
| `src/single_instance.rs:1420-1426` (test) | `names = ["cap-gpui.exe", "Cap.exe"]` / `["cap-gpui", "Cap"]` | `"CosmoxynLoom.exe"` / `"CosmoxynLoom"` |
| `src/platform/windows/url_scheme.rs:23` | `name.eq_ignore_ascii_case("Cap.exe")` | `name.eq_ignore_ascii_case(&format!("{}.exe", crate::app_identity::MAIN_BINARY_NAME))` |
| `src/platform/windows/url_scheme.rs:113-124` (test) | paths `...\Local\Cap\Cap.exe` etc. | `...\Local\Cosmoxyn Loom\CosmoxynLoom.exe` is installed; `...\target\release\CosmoxynLoom.exe` is not; `...\Local\Cap\Cap.exe` is not |
| `src/platform.rs:778-788` `about_credit_lines` | `"Copyright © 2023-present Cap Software, Inc."`, licence link `https://github.com/CapSoftware/Cap/blob/main/LICENSE`, website `https://cap.so` | keep the Cap copyright line (AGPL notice), change it to `"Based on Cap. Copyright \u{a9} 2023-present Cap Software, Inc."`; licence link `format!("{REPO_URL}/blob/loom/LICENSE")` (the function returns `Option<&'static str>`; change the tuple to `Option<String>` or add `pub const LICENSE_URL` to `app_identity` with the same `option_env!` pattern); website → `crate::app_identity::REPO_URL` |
| `src/platform.rs:2295` | `NSString::from_str("/Applications/Cap.app")` | `&format!("/Applications/{}.app", crate::app_identity::APP_NAME)` (dev builds borrow the installed app's Dock icon; must be ours, not Cap's) |
| `src/diagnostics.rs:61` | `const INSTALLED_APP: &str = "/Applications/Cap.app";` | `"/Applications/Cosmoxyn Loom.app"` (dev fallback for the self-test sidecar) |
| `src/editor_sidebar.rs:534-536` | `"/Applications/Cap.app/Contents/Resources/assets/backgrounds"` | `"/Applications/Cosmoxyn Loom.app/Contents/Resources/assets/backgrounds"` |
| `src/auth.rs:23,39` `CALLBACK_HTML` | `<title>Signed in — Cap</title>`, `You can close this tab and return to Cap.` | `<title>Signed in — Cosmoxyn Loom</title>`, `You can close this tab and return to Cosmoxyn Loom.` (keep `You’re signed in`; the test at `auth.rs:795` checks `contains("signed in")`, E2E-04 and SI-01 expect "You're signed in") |

Leave as is (and why): window titles `"Cap"`, `"Cap Settings"`, ... (`store.rs:915-925`,
`main.rs:441,447`, `recording.rs:2564`, `app_windows.rs` title rules). Capture exclusion and
own-window detection match them by exact title; renaming them is a separate, riskier change.
Visible effect: Windows taskbar/Alt-Tab and the macOS Window menu say "Cap". Listed in risks.
Also leave `linux_portal_id.rs:34` (Linux is not shipped), recording names `"Cap Recording"`
default (`recording.rs:2322,2918`, `editor_export.rs:528,879`; optional), `sidecar` names
`cap-cli`/`cap-muxer`, and the binary target `cap-gpui` (`Cargo.toml:19`).

**User-visible strings in the catalogs (`locales/*.toml`)**

`en.toml` names the product "Cap" on 140 lines in 70 sections. Rename it in all 7 catalogs
(product names are never translated, `locales/GLOSSARY.md`), with these exclusions:

- whole sections whose name starts with `message.` (English that code writes, logs and
  matches; `i18n::messages::localize` tests fail if the catalog and the code drift);
- `Cap` followed by ` Pro`, ` Web`, ` CLI`, ` command`, ` project`, ` Discord`, `.so`, `.link`
  (Cap's plans/products, the CLI and the `.cap` project format, and URLs that B3 handles);
- sections of pages B2 hides: `settings.license`, `settings.integrations*`,
  `settings.feedback*`, `settings.changelog`.

Script (run from `apps/desktop-gpui`, review `git diff --stat` and a sample before committing):

```sh
python3 - <<'EOF'
import re, pathlib
skip_sections = re.compile(r'^\[(message\.|settings\.(license|integrations|feedback|changelog))')
token = re.compile(r"\bCap\b(?!(?: Pro| Web| CLI| command| project| Discord|\.so|\.link))")
for path in sorted(pathlib.Path("locales").glob("*.toml")):
    out, skipping = [], False
    for line in path.read_text(encoding="utf-8").splitlines(keepends=True):
        if line.startswith("["):
            skipping = bool(skip_sections.match(line))
        elif not skipping and "=" in line:
            key, value = line.split("=", 1)
            line = key + "=" + token.sub("Cosmoxyn Loom", value)
        out.append(line)
    path.write_text("".join(out), encoding="utf-8")
EOF
```

Then fix tests that pin English text. Run
`cargo test --bin cap-gpui i18n:: menus:: 2>&1 | grep -E "^---- |left:|right:"`; the failures
are literal expectations in `src/i18n/{tests,surface_tests,settings_surface_tests,dialogs_surface_tests,editor_shell_surface_tests,editor_panels_surface_tests}.rs`
and `src/menus.rs:1335-1405`. Update each expected literal to the new catalog text (do not
change the assertion logic). Also run `cargo test -p cap-i18n-build` (all catalogs keep the
same keys, so `shipped_catalogs_translate_every_key` keeps passing) and the `max_px` width test
`src/i18n/tests.rs:739-805`: "Cosmoxyn Loom" is wider than "Cap"; if a budgeted string no
longer fits, shorten that string, do not raise `max_px`.

`[settings.general.self_host]` (`en.toml:258-262`): set `description = "Only change this to
point the app at a different Cosmoxyn Loom server."` and `server_url = "Server URL"` by hand.

### A3 — link scheme `cosmoxyn-loom://`

The OS only delivers registered schemes, but today the app accepts both `cap-desktop://` and
`cap://`, and the sign-in deep-link path does not check the scheme at all
(`auth::submit_deep_link`, `auth.rs:234-240`). After A3 only `cosmoxyn-loom://` is accepted
anywhere (DT-02).

| File:line | Current | Change |
|---|---|---|
| `src/auth.rs:234-240` `submit_deep_link` | forwards any URL to the slot | first line: `if !crate::app_identity::is_app_link(url) { return; }` |
| `src/auth.rs:135-137, 179-180` | comments name `cap-desktop://` | say "the app link scheme" |
| `src/main.rs:357-361` | `if argument.contains("token") \|\| argument.contains("api_key") { crate::auth::submit_deep_link(&argument); }` | unchanged logic is now safe because `submit_deep_link` checks the scheme; optionally tighten to `if crate::app_identity::is_app_link(&argument) { ... }` |
| `src/deeplink.rs:238-241` `submit_deep_link` | `crate::auth::submit_deep_link(raw); submit_action_url(raw);` | `if !crate::app_identity::is_app_link(raw) { return; }` first. **Exception:** on macOS `file://` URLs open the editor (`deeplink.rs:163-168`); keep that path: `if !(is_app_link(raw) \|\| raw.starts_with("file://")) { return; }` |
| `src/deeplink.rs:287` | `if argument.starts_with("cap-desktop://") \|\| argument.starts_with("cap://")` | `if crate::app_identity::is_app_link(&argument)` |
| `src/deeplink.rs:1-17` module doc | "`cap-desktop://` and `cap://` both work ... The scheme itself is deliberately not checked" | rewrite: actions are `cosmoxyn-loom://action?value=<json>`; the scheme is checked at every entry point by `app_identity::is_app_link`, the host by `TryFrom<&Url>` |
| `src/single_instance.rs:601` (Linux) | `!(raw.starts_with("cap-desktop://") \|\| raw.starts_with("cap://"))` | `!crate::app_identity::is_app_link(raw)` |
| `src/single_instance.rs:1281-1286` `is_forwardable_deep_link` | `matches!(parsed.scheme(), "cap-desktop" \| "cap")` | `parsed.scheme() == crate::app_identity::LINK_SCHEME` |
| `src/platform/windows/url_scheme.rs:13-14` | `claim_url_scheme("cap-desktop", &executable)`; warn text "cap-desktop link handler" | `claim_url_scheme(crate::app_identity::LINK_SCHEME, &executable)`; "could not register the app link handler" |
| `src/app_windows.rs:756` | comment `` `cap-desktop://action` `` | "app link action" |
| tests in `src/single_instance.rs:1673-1700, 1791, 2029, 2105, 2133, 2217, 2232, 2347-2348, 2526, 2761, 2779-2782, 2802, 2811-2822` | `cap-desktop://` / `cap://` fixtures | replace scheme with `cosmoxyn-loom` (`sed -i '' -e 's#cap-desktop://#cosmoxyn-loom://#g' -e 's#"cap://#"cosmoxyn-loom://#g' -e "s#b\"cap://#b\"cosmoxyn-loom://#g" src/single_instance.rs`, then fix `:2802` `for scheme in ["cap", "cap-desktop"]` → `["cosmoxyn-loom"]`). Rename the test at `:1674` to `forwarded_deep_links_only_accept_the_app_scheme` and assert `!is_forwardable_deep_link("cap-desktop://auth?token=test")`, `!...("cap://action?value=test")`, `!...("cosmoxyn-loom-evil://auth")` |
| tests in `src/deeplink.rs:684-1053` | `cap-desktop://action...` | replace with `cosmoxyn-loom://`; `rejects_foreign_hosts` (`:1003-1010`) keeps its intent (host check) |
| tests in `src/auth.rs:749, 866-869` | `cap-desktop://auth?...`, `cap-desktop://signin?api_key=k&user_id=u` | `cosmoxyn-loom://...` |

### A5 — default server from `LOOM_SERVER_URL`

- `src/store.rs:940-944`: replace the doc + const with `pub use crate::app_identity::DEFAULT_SERVER_URL;`.
- `apps/desktop-gpui/build.rs`, at the top of `main()` (before `cap_i18n_build::build`):

```rust
println!("cargo:rerun-if-env-changed=LOOM_SERVER_URL");
match std::env::var("LOOM_SERVER_URL") {
    Ok(url) => {
        let valid = (url.starts_with("https://") || url.starts_with("http://"))
            && !url.ends_with('/')
            && !url.contains(['?', '#', ' '])
            && url.splitn(4, '/').count() == 3;
        if !valid {
            panic!("LOOM_SERVER_URL must be an http(s) origin with no path or trailing slash, got {url:?}");
        }
    }
    Err(_) if std::env::var("PROFILE").as_deref() == Ok("release") => {
        println!("cargo:warning=LOOM_SERVER_URL is not set; this release build signs in against http://localhost:8080");
    }
    Err(_) => {}
}
```

(The check rejects an empty value too. `normalize_server_url` returns the default verbatim,
`auth.rs:262-268`, so the default must already be normalized.)

- How builds get the value: `bun run gpui:build` loads the root `.env`
  (`package.json:29`), not `.env.loom`. Build releases with
  `npx dotenv -e .env.loom -- node scripts/bundle-gpui.mjs aarch64-apple-darwin`
  (`dotenv-cli` is already a root dev dependency); dev runs with
  `LOOM_SERVER_URL=http://localhost:8080 cargo run` from `apps/desktop-gpui`, or no env at all.
  H1's workflow sets it from the GitHub variable.
- A custom URL in Settings still wins: `GeneralSettings.server_url` reads `serverUrl` with the
  default as fallback (`store.rs:1462`), and `auth::server_url()` uses it (`auth.rs:258-268`).
  No code change needed; DT-03 pins it.
- Side effect to know: `should_use_local_server_session` (`auth.rs:674-679`) compares against
  this default, so a release build pointed at the default sends `platform=desktop`.

Done when: DT-02, DT-03 pass; `node --test scripts/bundle-gpui.test.mjs` passes; a release
bundle on the Mac produces `Cosmoxyn Loom.app` with the plist values above (H1/W16 does the
signed release; for W6 an unsigned local bundle is enough:
`npx dotenv -e .env.loom -- node scripts/bundle-gpui.mjs aarch64-apple-darwin --bundles app`).

---

## 5. W7 — B1, B2, B3: updater off, Cap pages hidden, Cap URLs removed (DT-04)

Commit: `W7: updater off, Cap-only pages hidden, cap.so removed`.

### B1 — updater off

| File:line | Current | Change |
|---|---|---|
| `src/updates.rs:420-433` `schedule_startup_check` | sets `UpdateScheduler`, then harness, then spawns the check loop | right after `cx.set_global(UpdateScheduler { .. });` add `if !crate::app_identity::AUTO_UPDATE_ENABLED { return; }` (the global must exist: `status()`, `check_manually`, the sidebar and the menu read it) |
| `src/updates.rs:242-276` `check_manually` | runs a check | first lines: `if !crate::app_identity::AUTO_UPDATE_ENABLED { cx.open_url(crate::app_identity::RELEASES_URL); return; }` |
| `src/installer.rs:15` | `const UPDATE_ENDPOINT: &str = "https://cdn.crabnebula.app/update/cap/cap";` | `const UPDATE_ENDPOINT: Option<&str> = None;` |
| `src/installer.rs:127-133` `endpoint` | `fn endpoint(platform, channel, current)` using the const | `fn endpoint(base: &str, platform: &str, channel: UpdateChannel, current: &Version) -> String` with `format!("{base}/{platform}/{current}")` |
| `src/installer.rs:143-150` `fetch_release` | always fetches | `let Some(base) = UPDATE_ENDPOINT else { return Ok(None); };` before `update_platform()`, then `endpoint(base, &platform, channel, current)` |
| `src/installer.rs:703-713` test `endpoints_name_the_platform_version_and_channel` | crabnebula URLs | pass `"https://updates.example.invalid/app"` as `base` and expect `https://updates.example.invalid/app/darwin-aarch64/0.6.2-nightly.4` and `...?channel=nightly` |
| `src/installer.rs:679` test fixture | `"url":"https://cdn.crabnebula.app/asset/1"` | `"https://updates.example.invalid/asset/1"` |
| `src/updates.rs:974` test fixture | `format!("https://cdn.crabnebula.app/asset/{value}")` | `format!("https://updates.example.invalid/asset/{value}")` |
| `src/installer.rs:16` `UPDATER_PUBLIC_KEY` | Cap's minisign key | keep (unreachable; deleting it means deleting the verifier and its tests). Optional: replace with a placeholder key and note it |
| `src/settings_window.rs:2130-2136` "View previous versions" | `cx.open_url("https://cap.so/download/versions")` | `cx.open_url(crate::app_identity::RELEASES_URL)` |
| `src/settings_window.rs:2138-2155` "Check for updates" | calls `install_and_relaunch` or `check_manually` | no change (status stays `Idle`, so it calls `check_manually`, which opens Releases) |
| `src/settings_window.rs:3249` in `render_general` | `self.render_updates(cx).into_any_element(),` inside `sections.extend([...])` | remove it from the array and after the `extend` add `if crate::app_identity::AUTO_UPDATE_ENABLED { sections.insert(<index of self_host>, self.render_updates(cx).into_any_element()); }`; simpler: split the array so `render_updates` is pushed conditionally between `render_excluded_windows` and `render_self_host` |
| `src/menus.rs:175-177` | `CheckForUpdate` → `updates::check_manually` | no change (opens Releases) |
| `locales/en.toml:3217,3223` `[dialog.update] failed / package_not_installed` | mention `Cap.so/download` | unreachable with the updater off; change to "the Releases page on GitHub" for B3 hygiene (all 7 catalogs: replace `Cap.so/download` with `GitHub Releases`) |

Nothing else in `updates.rs`/`installer.rs` changes, so no code becomes dead.

### B2 — hide License, Integrations, Feedback, Changelog

Hide, do not delete: the render functions and their tests stay, unreachable.

| File:line | Current | Change |
|---|---|---|
| `src/settings_window.rs:106-121` | `Page::ALL` (13 pages) | keep `ALL`; add `pub const VISIBLE: &'static [Page] = &[Page::General, Page::Quality, Page::Shortcuts, Page::Recordings, Page::Screenshots, Page::Automations, Page::Transcription, Page::Experimental];` (**`Page::Cli` is hidden too**, GAPS G21 / cli-ci D9: its Install button writes a `cap` shim that collides with a real Cap. desktop-b's W9.0 scaffold later inserts `Page::YouTube, Page::TeamVideos` after `Page::Recordings` in **both** `ALL` and `VISIBLE`) |
| `src/settings_window.rs:184-186` `from_slug` | searches `ALL` | search `VISIBLE` (so deep links, `main.rs:705`, `dev_restore.rs:159` and `deeplink.rs:581` land on General for hidden slugs) |
| `src/settings_window.rs:2031` sidebar | `.children(Page::ALL.iter().copied().map(...))` | `Page::VISIBLE` |
| `src/settings_window.rs:5117-5125` test `every_page_round_trips_through_its_slug` | `ALL.len() == 13`, every page round-trips | keep `ALL.len() == 13`; round-trip over `VISIBLE`; add `for page in [Page::License, Page::Integrations, Page::Feedback, Page::Changelog, Page::Cli] { assert_eq!(Page::from_slug(page.slug()), None); assert!(!Page::VISIBLE.contains(&page)); }` |
| `src/menus.rs:438-451` Help menu | Feedback, Changelog, Dashboard, Documentation, FAQ, Self-hosting, Help Center, System Status, Discord | `items: vec![MenuItem::action(tr::menu::help::documentation(), HelpDocs)]` |
| `src/menus.rs:205-219` handlers | `Changelog` → `open_settings(Page::Changelog)`, `HelpFeedback` → `open_settings(Page::Feedback)`, Help URLs | `Changelog` → `cx.open_url(crate::app_identity::RELEASES_URL)`; `HelpFeedback` → `cx.open_url(&format!("{}/issues", crate::app_identity::REPO_URL))`; `HelpDocs` → `cx.open_url(&format!("{}#readme", crate::app_identity::REPO_URL))`; `HelpDashboard`, `HelpFaq`, `HelpSelfHosting`, `HelpCenter`, `HelpStatus`, `HelpDiscord`: remove the handlers and remove the names from the `actions!` list at `menus.rs:138-147` (no key binds them; check `bindings()` at `menus.rs:~320-343` stays compiling) |
| `src/menus.rs:1335-1405` test `menu_bar_includes_native_and_cap_destinations` | expects the 11 Help items and "Cap" names | expect `("Help", vec!["Documentation"])` and the renamed app menu (A4 strings) |
| `src/menus.rs:975-1008` test `dashboard_menu_uses_the_current_server` | dispatches `HelpDashboard` | delete (feature removed; note in run report) |
| `src/main_window.rs:3938-3944` bell button | `open_settings(Page::Changelog, cx)` | `cx.open_url(crate::app_identity::RELEASES_URL)` (or remove the button; keeping it keeps the header layout identical) |
| `src/settings_pages.rs:507-526` page-open fetches for hidden pages | run on page change | unreachable once hidden; no change |

**Decided (GAPS G21): hide `Page::Cli` too** (it is left out of `VISIBLE` above). Its Install
button writes a `cap` shim (`crates/cli-install/src/lib.rs:26`) that collides with a real
Cap install's CLI. 07's smoke test runs the bundled `cap-cli` by path, so nothing needs the shim.

### B3 — no Cap service URLs in `src`

Acceptance from the brief: `grep -rn "cap.so" apps/desktop-gpui/src` shows only tests or
comments. Also remove `cap.link`, `help.cap.so`, `l.cap.so`, `cap.openstatus.dev`.

| File:line | Current | Change |
|---|---|---|
| `src/auth.rs:15` | `pub const PRICING_URL: &str = "https://cap.so/pricing?ref=desktop";` | `pub const PRICING_URL: &str = crate::app_identity::REPO_URL;` (callers at `onboarding_window.rs:1729,1741`, `editor_export.rs:1190,1406`, `main_window.rs:6621`, `settings_window.rs:3418`, `settings_pages.rs:4202,4735,5056` are Pro upsells that `upgraded: true` hides; this just makes them harmless) |
| `src/store.rs:944` | `"https://cap.so"` | gone via A5 |
| `src/settings_window.rs:2135` | `https://cap.so/download/versions` | B1 |
| `src/menus.rs:211-216` | cap.so docs/faq/self-hosting, help.cap.so, openstatus, cap.link/discord | B2 |
| `src/platform.rs:785-787` | Cap LICENSE link, `https://cap.so` | A4 |
| `src/settings_pages.rs:3622` (Feedback page, hidden) | `cx.open_url("https://cap.link/discord")` | `cx.open_url(&format!("{}/issues", crate::app_identity::REPO_URL))` |
| `src/settings_pages.rs:4008,4028` (License page, hidden) | `const LICENSE_API_BASE: &str = "https://l.cap.so/api";` | delete the const; at 4028 build `format!("{}/api/license/commercial/activate", crate::auth::server_url())` (our server 404s; Cap's license server is never contacted) |
| `src/settings_pages.rs:5245` (Integrations, hidden) | `https://cap.so/docs/s3-config` | `crate::app_identity::REPO_URL` |
| `src/editor_window/frame.rs:114` | placeholder `"cap.so"` | `"example.com"` |
| `src/onboarding_window.rs:2199` | sample link text `"cap.so/s/m4k92x"` | `"loom.cosmoxyn.com/v/m4k92x"` (visual sample only; matches the `/v/<id>` watch-link shape) |
| tests: `auth.rs:840-841,895-896`, `diagnostics.rs:1303-1308`, `library.rs:2536,2747,2846`, `upload.rs:3317`, `single_instance.rs:1677`, `settings_window.rs:5138-5139`, `editor_export.rs:3618,3636`, `i18n/*_tests.rs` | literal cap.so / cap.link fixtures | allowed by the acceptance rule; replace with `https://loom.example.test` where it is a plain fixture (auth/diagnostics/library/upload/editor_export) so the grep is clean; leave i18n test literals that mirror catalog text that is itself hidden |
| `locales/*.toml:634` `[settings.sign_in_required] body` | `... email hello@cap.so or join our Discord at cap.link/discord` | `Please sign in to continue.` (all catalogs: English is acceptable until W15; or translate the one sentence) and update `src/i18n/settings_surface_tests.rs:697` |
| `locales/*.toml:661` `opens_pricing`, `:1215` `[onboarding.customize.domain] description` | mention cap.so | hidden/onboarding copy; change `:1215` to "Use your own domain for shareable links." and leave `:661` (License page, hidden) |

Keep (allowed by SEC-01, no Cap server): `transcription.rs:530-699` (github.com/CapSoftware
release assets), `transcription.rs:947` (huggingface.co). Telemetry is not a third-party
service: `enableTelemetry` only adds a query string to a request to the configured server
(`upload/instant_cleanup.rs:396`). There is no PostHog/Sentry in this app.

Server routes the unmodified app still calls (they hit our server, which may 404 them):
`/api/changelog`, `/api/desktop/feedback`, `/api/desktop/logs` (hidden pages / diagnostics),
`/api/desktop/storage/*`, `/api/desktop/s3/*` (Integrations, hidden),
`/api/desktop/video/*`, `/api/upload/*`, `/api/recording/prepare` (Cap upload, replaced in W11).

Done when: DT-04 passes; `grep -rnE "cap\.so|cap\.link|crabnebula|openstatus" apps/desktop-gpui/src | grep -v "_tests\?.rs\|/tests/\|mod tests"` prints nothing that is not a comment.

---

## 6. W8 — C1, C2: sign-in against our server with cold start (DT-05)

Commit: `W8: sign-in waits for a sleeping server`.

### C1 — protocol unchanged; wake the server first; 90 s for API calls; revoke on sign-out

**`src/auth.rs`**

1. Constants (next to `SIGN_IN_TIMEOUT`, line 45):
   ```rust
   pub const SERVER_WAKE_TIMEOUT: Duration = Duration::from_secs(90);
   const SERVER_WAKE_RETRY: Duration = Duration::from_secs(2);
   const SERVER_REQUEST_TIMEOUT: Duration = Duration::from_secs(90);
   ```
2. `api_client_builder` (338-342) gains a `timeout: Duration` parameter. `api_client()` (347)
   passes `Duration::from_secs(45)` (Cap upload client, unchanged behaviour);
   `shared_api_client()` (383) passes `SERVER_REQUEST_TIMEOUT`. Everything that goes through
   `authed_request` (plan, organizations, profile, later the team API) now waits up to 90 s.
3. Wake policy, transport-free so it is testable on a paused clock:
   ```rust
   #[derive(Debug, Clone, Copy, PartialEq, Eq)]
   pub(crate) enum WakeProbe { Ready, NotReady, TimedOut }

   pub(crate) async fn wake_with<F, Fut>(budget: Duration, retry: Duration, mut probe: F) -> Result<(), AuthApiError>
   where F: FnMut(Duration) -> Fut, Fut: Future<Output = WakeProbe>
   ```
   Loop: `let deadline = tokio::time::Instant::now() + budget;` each round compute
   `remaining = deadline.saturating_duration_since(tokio::time::Instant::now())`; if zero return
   `Err(AuthApiError::Timeout)`; `match probe(remaining).await { Ready => return Ok(()), TimedOut => return Err(Timeout), NotReady => tokio::time::sleep(retry.min(remaining)).await }`.
4. HTTP probe:
   ```rust
   pub async fn wake_server(server: &str) -> Result<(), AuthApiError>
   ```
   builds one client with `api_client_builder(SERVER_WAKE_TIMEOUT)` and calls `wake_with`
   with a probe that sends `GET {server}/healthz` with `.timeout(remaining)`:
   2xx → `Ready`; other status → `NotReady` (Render answers 502/503 while it spins up);
   `Err(e) if e.is_timeout()` → `TimedOut`; other `Err` (refused, DNS, reset) → `NotReady`.
   No auth header and no desktop headers on `/healthz`. Log at `debug`, never the URL query.
5. `SignInSession` (107-113) gains `pub server: String`, set in `begin_sign_in` from the same
   `server` it builds the URL from (line 130), so the wake and the browser use one origin.
6. Sign-out revoke:
   ```rust
   pub async fn revoke_api_key(server: String, token: String)
   ```
   `POST {server}/api/auth/signout` with `apply_desktop_headers` + `bearer_auth(token)`, empty
   body, `api_client_builder(Duration::from_secs(10))`; log `warn` on failure (status only),
   never retry, never block sign-out.

**`src/sign_in.rs`**

- `Attempt` (42-47) gains `waking: bool`. Add `pub fn is_waking(&self) -> bool { self.attempt.as_ref().is_some_and(|a| a.waking) }`.
- `start` (84-146): when an attempt is pending and `waking`, update `origin` and `cx.notify()`
  but do not `open_url` (there is nothing to reopen yet). Otherwise as today.
- New attempt: keep `auth::begin_sign_in()` and the `SIGN_IN_TIMEOUT` timer where they are;
  store the attempt with `waking: true` and **do not** call `cx.open_url(&url)` at line 138.
  At the top of the spawned task, before `session.wait`:
  ```rust
  let server = session.server.clone();
  let woke = gpui_tokio::Tokio::spawn(cx, async move { auth::wake_server(&server).await }).await;
  if !matches!(woke, Ok(Ok(()))) {
      drop(session);
      // finish with Failed(tr::auth::server_unreachable()) and return, like the existing Failed arm
  }
  this.update(cx, |this, cx| {
      if let Some(attempt) = this.attempt.as_mut().filter(|attempt| attempt.id == id) {
          attempt.waking = false;
          cx.open_url(&attempt.url);
          cx.notify();
      }
  }).ok();
  ```
  The `Failed` outcome already shows `platform::alert_dialog(tr::auth::sign_in_failed(), error)`
  for non-overlay origins (lines 116-121) and inline for the overlay.
- `reopen` (148-152): no-op while waking.

**`src/settings_window.rs:2195-2205` `toggle_sign_in`**: before `self.clear_local_auth(window, cx)`
capture `let revoke = store::auth_snapshot().token.map(|token| (crate::auth::server_url(), token));`
and after a successful clear spawn `gpui_tokio::Tokio::spawn(cx, crate::auth::revoke_api_key(server, token)).detach();`.
Only this user-initiated path revokes; the 401 paths (2264-2270, 2337-2343) and the server-URL
change (4679) just clear locally.

### C2 — wording and the waking state

New/changed keys. Add every new key to **all 7 catalogs** with the English text (so
`cargo test -p cap-i18n-build` keeps passing; W15 may translate later).

| Key | Text |
|---|---|
| `[settings.sidebar] waking_server` (new) | `{ text = "Waking the server…", max_px = 180, size = 13 }` |
| `[settings.sidebar] click_to_sign_in` (change) | `Sign in with your company Google account` (account row subtitle; it truncates, `settings_window.rs:1997-2003`) |
| `[main.sign_in] waking_server` (new) | `Waking the server… This can take up to a minute.` |
| `[main.sign_in] pending_message` (change) | `Finish signing in with your company Google account in your browser. Cosmoxyn Loom comes back here when you're done.` |
| `[auth] server_unreachable` (new) | `Couldn't reach the Cosmoxyn Loom server. Check your connection and try again.` |

UI wiring:

- `src/settings_window.rs:2170-2180` button label: if `SignIn::global(cx).read(cx).is_waking()`
  → `(ui::ButtonVariant::Gray, tr::settings::sidebar::waking_server())` before the existing
  `is_pending` arm (the button still cancels on click). Extract the choice into
  `fn sign_in_button_label(pending: bool, waking: bool, signed_in: bool) -> &'static str` so it
  is unit-testable.
- `src/main_window.rs:3362-3370` `render_sign_in_prompt`: `message` is
  `tr::main::sign_in::waking_server()` when `is_waking()`, else the existing pending/message
  choice; hide "Open browser again" while waking (render the Cancel button only).
- `src/editor_export.rs:1843` uses `is_pending()` for its CTA; no change required (shows
  "Cancel Sign In" while waking, which is correct).
- `CALLBACK_HTML` text: A4 above.

Done when: DT-05 passes; manual: with `loom-server` running locally, `cargo run` (debug,
default `http://localhost:8080`) → Settings → Sign In → browser → Google → "You're signed in"
page → app shows the account. With the server stopped for 20 s then started, the button reads
"Waking the server…" and sign-in then completes.

---

## 7. Sign-in contract as implemented

Everything below is what `apps/desktop-gpui` does at this tag (after W6/W8 only the scheme,
the 90 s timeouts, the `/healthz` wake and the sign-out revoke change; marked **[W6]**/**[W8]**).
The server must match it byte for byte.

### 7.1 Server URL resolution

- `auth::server_url()` (`auth.rs:258-268`) = `general_settings.serverUrl` from the store
  (`store.rs:1462`), trimmed of trailing `/`; if empty/whitespace → `DEFAULT_SERVER_URL`
  verbatim. **[W6]** default = `LOOM_SERVER_URL` at build time, else `http://localhost:8080`.
- Requests are `format!("{server}{path}")` (`auth.rs:415`), so the server URL must be an origin
  with no path.

### 7.2 Starting sign-in (`auth::begin_sign_in`, `auth.rs:129-176`)

1. Binds a TCP listener on **`127.0.0.1:0`** (IPv4 loopback only, OS-chosen ephemeral port;
   `auth.rs:544`). Redirects must target `127.0.0.1`, never `localhost` (which may resolve to
   `::1`, where nothing listens).
2. If the bind fails, continues without a port (deep-link only) and logs a warning.
3. Installs a deep-link slot (bounded channel of 8) for this session id; a newer session
   replaces it.
4. Builds the browser URL exactly (`sign_in_request_url`, `auth.rs:165-176`):
   ```
   {server}/api/desktop/session/request?type=api_key&port={port}&platform=desktop&state={state}
   {server}/api/desktop/session/request?type=api_key&port={port}&platform=web&state={state}
   {server}/api/desktop/session/request?type=api_key&platform=web&state={state}            (no port)
   ```
   Parameter order is always `type`, then `port` (if any), then `platform`, then **(D141)**
   `state`: 32 fresh random bytes per attempt as base64url without padding (43 characters),
   kept only in memory by the `SignInSession` and cleared when it is dropped. `begin_sign_in`
   returns `io::Result` and fails only when the OS has no secure random source. `type` is always
   `api_key` (never `session`). `port` is a decimal `u16` (1-65535 in practice 49152-65535).
   `platform=web` when built with debug assertions **or** when the server origin differs from
   `DEFAULT_SERVER_URL`; otherwise `platform=desktop` (`should_use_local_server_session`,
   `auth.rs:674-679`; origin comparison via `Url::origin().ascii_serialization()`,
   `auth.rs:681-691`, so `https://x/` equals `https://x:443`).
5. **[W8]** Before opening the browser the app polls `GET {server}/healthz` (no auth, no
   custom headers) until a 2xx, retrying every 2 s on non-2xx or connection errors, for up to
   90 s total; each probe's timeout is the remaining budget. Then it opens the URL with the
   system browser (`cx.open_url`, `sign_in.rs`). Calling "Sign In" again while pending reopens
   the same URL (same port).

Server expectations (Cap's reference, `apps/web/app/api/desktop/[...route]/session.ts:19-85`,
`apps/web/lib/desktop-session.ts:10-31`): validate `port` as an integer 1..65535 (reject
`0`, `70000`, `abc`, `x@evil.example`; SI-03); `platform` ∈ {`web`,`desktop`}, default `web`;
`type` default `session` in Cap, but our app always sends `api_key`. Cap builds the callback with
`new URL("http://127.0.0.1"); url.port = String(port); url.search = params.toString()`.
Recommended for our server: with a port, **302 to the loopback URL for both platforms**
(Cap serves an HTML page for `platform=desktop` that tries the deep link first and the
loopback after 1.8 s; not needed, and SV-03/SV-04 expect a 302).

### 7.3 The callback the app accepts

Loopback (`serve_local_callback` / `handle_callback_connection`, `auth.rs:554-643`):

- Any method, **any path**. The app reads the request line's target (must start with `/`;
  absolute-form targets like `GET http://evil/` are rejected), reconstructs
  `http://127.0.0.1:{port}{target}`, and parses its query (`parse_auth_params`). The canonical
  form (SV-04 plus the D141 `state`):
  ```
  http://127.0.0.1:{port}/?type=api_key&api_key={key}&user_id={user_id}&state={state}
  ```
- **(D141)** A request with credentials is accepted only if its `state` equals this attempt's
  state (constant-time compare). A missing or different `state` gets `400 Bad Request` with a
  short "This sign-in link is not for this app" page, a warning without any values is logged,
  and the wait goes on (as D67 does for YouTube).
- Query parsing is `Url::query_pairs()` (`auth.rs:720-724`): `application/x-www-form-urlencoded`
  decoding, so **`+` decodes to a space** and `%XX` is decoded; duplicate keys → the last wins
  (collected into a `HashMap`). Unknown keys (`type`, anything else) are ignored.
- Accepted if `api_key` and `user_id` are both present (any string, empty allowed by the
  parser but never send empty). Otherwise, if `token` and `user_id` are present it is a
  `Session` credential with `expires` parsed as `i64` (default 0). `api_key` wins when both are
  present. Our server must only ever send `api_key`.
- Encode values with `URLSearchParams` / `encodeURIComponent`. Use a key alphabet that needs
  no escaping anyway: 32 random bytes as **base64url without padding (43 chars)** or hex (64).
  Never standard base64 with `+`/`/` unescaped. `user_id` should be the Mongo `_id` hex string;
  it must be stable per user (uploads compare it, `auth.rs:300-318`).
- Response on a match: `HTTP/1.1 200 OK`, `Content-Type: text/html; charset=utf-8`,
  `Cache-Control: no-store, no-cache, must-revalidate`, `Pragma: no-cache`, `Content-Length`,
  `Connection: close`, body `CALLBACK_HTML` (title "Signed in — Cap", **[W6]** "Signed in —
  Cosmoxyn Loom"; heading "You’re signed in" with U+2019). No match (for example
  `/favicon.ico`): `404 Not Found` with a tiny HTML body.
- Limits: request head up to 32 KiB; 30 s deadline per request; 5 s socket read/write timeouts;
  at most 8 concurrent connections (extra ones are closed); accept loop polls every 50 ms.
- Lifetime: the listener serves until the attempt is cancelled (stops immediately), or for
  30 s after a successful callback (`CALLBACK_LINGER`), or at most `SIGN_IN_TIMEOUT + 30 s` =
  15 min 30 s after start. The first matching callback wins (channel of 1). **(D141)** The app
  drops the session right after a successful sign-in, which clears the state, so a repeat hit
  during the linger gets the 400 page.

Deep link (fallback when no port was sent, and the `cap-desktop` page flow):

- macOS: the URL arrives as a GURL Apple Event (`platform.rs:2964-3040`) → `deeplink::submit_deep_link`
  → `auth::submit_deep_link`. Windows/Linux cold start: argv (`main.rs:357-361`); a second launch
  forwards argv to the running instance (`single_instance.rs:312,1124,1188`).
- At this tag any URL is accepted by the auth slot (no scheme check); `parse_auth_params` is
  the same as above. **[W6]** only `cosmoxyn-loom://` URLs reach the slot. Host/path are
  ignored; use `cosmoxyn-loom://signin?type=api_key&api_key={key}&user_id={user_id}&state={state}`
  (02/SV-05's form without `type` also works). **(D141)** A deep link whose `state` is missing
  or does not match (constant time) is dropped and a warning without values is logged; the wait
  goes on.
- Only works in a **bundled, installed** app (the scheme is registered by the bundle /
  `url_scheme.rs`), not in `cargo run`.

### 7.4 Waiting and timeouts

- `SignInSession::wait` (`auth.rs:181-213`) resolves on the first of loopback, deep link, or
  `SIGN_IN_TIMEOUT` = **15 minutes** (`auth.rs:45`, timer started in `sign_in.rs:96`). Timeout
  → `SignInOutcome::TimedOut`. Cancel drops the task and the session.
- **[W8]** `/healthz` wake: up to 90 s before the browser opens (not counted separately; it
  runs inside the 15 min).

### 7.5 What the app stores (`process_auth_data`, `auth.rs:436-453`)

Replaces the whole `auth` section of `<app_data_dir>/store` (pretty JSON, 2-space indent):

```json
"auth": { "secret": { "api_key": "<key>" }, "user_id": "<user_id>", "plan": null }
```

Then `update_auth_plan` (`auth.rs:455-529`, run by `sign_in.rs:126` and Settings' refresh at
`settings_window.rs:2207-2214`) merges, only if `user_id` and `secret` are unchanged on disk:

```json
"plan": { "upgraded": true, "manual": false, "last_checked": 1765400000 },
"organizations": [],
"organizations_updated_at": 1765400000
```

(`last_checked`/`organizations_updated_at` are Unix seconds as i32.) If the store already has
`plan.manual: true` the plan request is skipped. The Settings sidebar also caches
`"user_profile": { "userId": "<user_id>", "profile": { "name", "email", "imageUrl" }, "updatedAt": <ms> }`.
The API key is stored in plain text in this file (as Cap does); SEC-03 only forbids it in logs.
Sign-out (`auth::sign_out`) removes the `auth` key entirely; `clear_local_auth` also removes
`user_profile`.

### 7.6 Every authenticated request (`authed_request`, `auth.rs:391-434`)

- URL `{server}{path}` where `server` = normalized `serverUrl` or default (from the **store at
  request time**; uploads pin the server and user they started with, `auth.rs:274-327`).
- Token = `auth.secret.api_key`, else `auth.secret.token`; none → `InvalidAuthentication`
  without a request.
- Headers (reqwest; names are case-insensitive on the wire, reqwest sends lowercase on HTTP/1):
  - `Authorization: Bearer <api_key>`
  - `X-Cap-Desktop-Version: <CARGO_PKG_VERSION>` (for example `0.6.3`)
  - `X-Cap-Desktop-Features: googleDriveUpload,gpui`
  - `x-vercel-protection-bypass: <secret>` only if the env var `VITE_VERCEL_AUTOMATION_BYPASS_SECRET` is set
  - with a JSON body: `Content-Type: application/json`
  The server must ignore unknown headers; do not rename the `X-Cap-*` headers (contract).
- Client: connect timeout 10 s; total timeout 45 s today, **[W8]** 90 s; idle pooled
  connections dropped after 4 s (keep the server's keep-alive timeout above 5 s; Node's default
  is 5 s, which is why the app uses 4 s); client rebuilt every 30 s; system proxy honoured.
- **HTTP 401 → `AuthApiError::InvalidAuthentication`** regardless of body. On profile requests
  this signs the app out locally. Any other status is returned to the caller.
- Network timeout → `AuthApiError::Timeout` ("The request has timed out").

### 7.7 Endpoints the app calls on our server in W5 to W8

| Call | Request | Response the app parses |
|---|---|---|
| wake **[W8]** | `GET /healthz` | any 2xx (body ignored; SV-01 says `{"ok": true}`) |
| plan | `GET /api/desktop/plan` (Bearer) | 2xx JSON with a boolean `upgraded`; **must be `{"upgraded": true}`**, or Pro-gated features stay locked. Non-2xx or missing field → plan stays `null` |
| organizations | `GET /api/desktop/organizations` (Bearer) | 2xx JSON stored verbatim; the app reads an array of objects with string `id` and optional `name`. Send `[]` |
| profile | `GET /api/desktop/user/profile` (Bearer) | 2xx JSON `{"name": string\|null, "email": string\|null, "imageUrl": string\|null}` (camelCase). 401 signs out |
| profile image | `GET /api/desktop/user/profile/image` (Bearer), only if `imageUrl` is non-empty | 2xx with `Content-Type: image/*`, body ≤ 5 MiB (`settings_window.rs:54`), decodable by the `image` crate (PNG/JPEG). The app never fetches `imageUrl` itself. 401 signs out. Simplest: return `imageUrl: null` until the server proxies Google's picture |
| account card | browser opens `{server}/dashboard` when signed in (`settings_window.rs:2006-2010`) | serve something (302 to `/` or a small page) |
| sign-out **[W8]** | `POST /api/auth/signout` (Bearer, no body) | any; the app ignores the result |

---

## 8. Tests DT-01 to DT-05 (Cap style)

Style to copy: plain `#[test]` / `#[tokio::test]` in a `#[cfg(test)] mod tests` at the bottom
of the file under test (see `auth.rs:726-898`); store isolation with
`store::set_test_tauri_store_path(Some(tempdir.path().join("store")))` and reset in `Drop`
(`auth/server_change_tests.rs:4-32`); loopback mocks are raw `tokio::net::TcpListener`s that
read the head until `\r\n\r\n` and write a literal HTTP/1.1 response
(`auth/server_change_tests.rs:51-70`, `upload/verify_tests.rs`); reqwest clients in tests use
`.no_proxy()`. Name tests by behaviour; prefix with the DT id so
`cargo test --bin cap-gpui dt0` runs them all.

Global-state caveat: the deep-link slot (`auth.rs:56`) and `SHARED_API_CLIENT` are process
globals and Rust runs tests in parallel. Add
`#[cfg(test)] pub(crate) static DEEP_LINK_TEST_LOCK: std::sync::Mutex<()>` in `auth.rs` and
take it in `a_finished_session_only_clears_its_own_deep_link_slot` (`auth.rs:850`) and every
new test that calls `begin_sign_in` or `submit_deep_link`. Tests that touch the shared client
already take `SHARED_API_CLIENT_TEST_LOCK` (`auth.rs:358-360`).

### DT-01 (W5) — `src/app_identity.rs` tests

- `dt01_no_cap_identifier_in_sources`: walk `Path::new(env!("CARGO_MANIFEST_DIR")).join("src")`
  recursively; for every `.rs` file assert its text does not contain
  `concat!("so.cap", ".desktop")` (built with `concat!` so this test does not match itself).
- `dt01_data_log_and_model_dirs_use_the_app_id`: when `CAP_GPUI_APP_DATA_DIR` is unset,
  `store::app_data_dir().ends_with(APP_ID)`; when `CAP_GPUI_LOG_DIR` is unset,
  `diagnostics::logs_dir()` ends with `APP_ID` on macOS and `Path::new(APP_ID).join("logs")`
  elsewhere; `transcription::models_dir().ends_with(Path::new(APP_ID).join("transcription_models"))`;
  `single_instance` pidfile parent equals `app_data_dir()` (call `store::app_data_dir().join("cap-gpui.pid")` if `pidfile` is private).
- `dt01_packaging_matches_the_identity` (also covers A1/A3): parse
  `include_str!("../tauri.conf.json")` with `serde_json`; assert `identifier == APP_ID`,
  `productName == APP_NAME`, `mainBinaryName == MAIN_BINARY_NAME`,
  `plugins["deep-link"]["desktop"]["schemes"] == [LINK_SCHEME]`, `plugins.get("updater").is_none()`,
  `bundle.createUpdaterArtifacts == false`, `MAIN_BINARY_NAME == "CosmoxynLoom"` (pins the
  Windows literal in `single_instance.rs`); and `include_str!("../Info.plist")` contains
  `"Cosmoxyn Loom uses your camera"` and not `"Cap uses"`. (W5 lands before W6; add this third
  test in W6.)

### DT-02 (W6) — link scheme

- `app_identity::tests::dt02_only_the_app_scheme_is_an_app_link`:
  true for `cosmoxyn-loom://signin?api_key=k&user_id=u`, `COSMOXYN-LOOM://signin?api_key=k&user_id=u`
  (URL schemes are case-insensitive; `Url` lowercases); false for
  `cap-desktop://signin?api_key=k&user_id=u`, `cap://action?value=x`,
  `cosmoxyn-loom-evil://signin?api_key=k&user_id=u`, `https://cosmoxyn-loom/`, `""`, `"cosmoxyn-loom"`.
- `auth::tests::dt02_sign_in_deep_link_accepts_only_the_app_scheme` (takes
  `DEEP_LINK_TEST_LOCK`): install a `DeepLinkSlot` as the existing test does (`auth.rs:860-864`);
  `submit_deep_link` the three URLs `cap-desktop://signin?api_key=bad&user_id=u`,
  `cosmoxyn-loom-evil://signin?api_key=bad&user_id=u`, `cosmoxyn-loom://signin?api_key=k&user_id=u`;
  assert the receiver yields exactly one URL, the last, and `parse_auth_params` on it is
  `AuthParams::ApiKey { api_key: "k", user_id: "u" }`; then clear the slot.
- `single_instance::tests::forwarded_deep_links_only_accept_the_app_scheme` (renamed, section 4).

### DT-03 (W6) — default server URL

In `app_identity.rs`:

```rust
#[test]
fn dt03_default_server_url_comes_from_the_build_env() {
    assert_eq!(DEFAULT_SERVER_URL, option_env!("LOOM_SERVER_URL").unwrap_or("http://localhost:8080"));
    if let Ok(runtime) = std::env::var("LOOM_SERVER_URL") {
        assert_eq!(DEFAULT_SERVER_URL, runtime);
    }
}
```

In `auth.rs` tests (store isolated with a temp store as in `server_change_tests.rs`):
`dt03_a_custom_server_url_in_settings_wins`: empty store → `server_url() == DEFAULT_SERVER_URL`;
`set_store_setting(GENERAL_SETTINGS, "serverUrl", "https://custom.example.test/")` →
`server_url() == "https://custom.example.test"`; `"   "` → default.

Local CI runs DT-03 twice: plain `cargo test --bin cap-gpui dt03_` and
`LOOM_SERVER_URL=https://dt03.example.test cargo test --bin cap-gpui dt03_` (cargo rebuilds the
app crate because the env var changed; the runtime branch then checks the env was compiled in).
Also `LOOM_SERVER_URL=https://bad.example/ cargo check` must fail in `build.rs` (optional script check).

### DT-04 (W7) — no update requests

- `installer::tests::dt04_update_metadata_is_never_fetched`: `#[tokio::test]` →
  `tokio::time::timeout(Duration::from_millis(200), fetch_release(UpdateChannel::Stable, &Version::new(0, 6, 3)))`
  returns `Ok(Ok(None))` (no endpoint, so no request and no DNS).
- `updates::tests::dt04_check_for_updates_opens_the_releases_page`: `#[gpui::test]` with an
  isolated store (as `menus.rs:976-978`); `cx.update(schedule_startup_check)`;
  `cx.update(check_manually)`; assert `cx.opened_url().as_deref() == Some(RELEASES_URL)` and
  `cx.update(|cx| status(cx)) == UpdateStatus::Idle`; also `cx.run_until_parked()` and assert
  status is still `Idle` (no background check ran).
- `app_identity::tests::dt04_no_update_host_in_sources`: same walker as DT-01, needle
  `concat!("crab", "nebula")`, over `src` and `../tauri.conf.json`.
- Manual (SEC-01/DT-04 belt and braces): run the release build with Little Snitch/LuLu, open
  Settings → Check for updates; only github.com is contacted.

### DT-05 (W8) — sleeping server

- `auth::tests::dt05_wake_waits_for_a_server_that_answers_after_60_seconds`
  (`#[tokio::test(start_paused = true)]`): probe closure returns `NotReady` while
  `start.elapsed() < 60 s`, then `Ready`; `wake_with(SERVER_WAKE_TIMEOUT, SERVER_WAKE_RETRY, probe)`
  is `Ok(())` and `start.elapsed()` is in `[60 s, 62 s]`. Pure virtual time, no sockets, so no
  auto-advance race.
- `dt05_wake_gives_up_after_90_seconds` (paused): probe always `NotReady` →
  `Err(AuthApiError::Timeout)` and elapsed in `[90 s, 92 s]`. And a probe returning `TimedOut`
  → `Err(Timeout)` immediately.
- `dt05_wake_server_retries_until_healthz_is_ok` (real time, real sockets): a tokio
  `TcpListener` mock answers `GET /healthz` with `503` for the first two requests and `200` on
  the third; `wake_with(Duration::from_secs(10), Duration::from_millis(50), <http probe>)`
  succeeds; the mock saw three `GET /healthz HTTP/1.1` requests with no `authorization` header.
  Expose the HTTP probe as `pub(crate) async fn healthz_probe(client: &reqwest::Client, server: &str, remaining: Duration) -> WakeProbe` so the test can pass a `.no_proxy()` client.
- `dt05_sign_in_contract_end_to_end` (real sockets; takes `DEEP_LINK_TEST_LOCK` and
  `SHARED_API_CLIENT_TEST_LOCK`; temp store with `serverUrl` = mock origin). The mock serves:
  `/healthz` → holds the request 1 s then `200 {"ok":true}` (a held request, as Render does
  while waking); `/api/desktop/session/request?...` → records the query and answers
  `302 Location: http://127.0.0.1:{port}/?type=api_key&api_key=k_-AZ09&user_id=665f1c2e9b1d4a0012345678`
  using the `port` from the query; `/api/desktop/plan` → `200 {"upgraded":true}`;
  `/api/desktop/organizations` → `200 []`. Steps: `let session = begin_sign_in();` assert
  `session.url == format!("{mock}/api/desktop/session/request?type=api_key&port={p}&platform=web&state={s}")` (the mock echoes `state`, D141)
  (tests build with debug assertions, so `platform=web`); `wake_server(&session.server).await`
  is `Ok`; a `.no_proxy()` reqwest client GETs `session.url` and follows the redirect (default
  policy) to the loopback, gets `200` and a body containing `signed in`; `session.wait(tokio::time::sleep(Duration::from_secs(5)))`
  returns `ApiKey { api_key: "k_-AZ09", user_id: "665f1c2e9b1d4a0012345678" }`;
  `process_auth_data` then `update_auth_plan().await` are `Ok`; `store::auth_snapshot()` has
  `token == Some("k_-AZ09")` and `is_upgraded()`; the mock saw `authorization: Bearer k_-AZ09`
  and `x-cap-desktop-version` on `/api/desktop/plan`. Call `reset_shared_api_client()` first.
  This test is the executable form of section 7 and should be mirrored by the server's SV-03/SV-04
  and the Playwright loopback catcher.
- `settings_window::tests::dt05_sign_in_button_says_waking_while_the_server_wakes`:
  `sign_in_button_label(true, true, false) == tr::settings::sidebar::waking_server()`;
  `(true, false, false)` → cancel label; `(false, false, true)` → sign out; `(false, false, false)` → sign in.

### Commands

```sh
cd apps/desktop-gpui
cargo fmt --all
cargo check
cargo test --locked --bin cap-gpui dt0                 # DT-01..DT-05
cargo test --locked --bin cap-gpui auth:: single_instance:: deeplink:: menus:: settings_window:: updates:: installer:: i18n::
cargo test --locked -p cap-i18n-build
LOOM_SERVER_URL=https://dt03.example.test cargo test --locked --bin cap-gpui dt03_
cargo test --locked --bin cap-gpui                     # DT-21 regression, before each commit
cd ../.. && node --test scripts/bundle-gpui.test.mjs scripts/build-macos-packages.test.mjs
bun run biome check --write scripts/bundle-gpui.mjs scripts/bundle-gpui.test.mjs apps/desktop-gpui/tauri.conf.json
```

(`cargo test` filters take one pattern; run the module list as separate invocations or rely on
the full run.)

---

## 9. Grep inventory (at `79ce57d8f5`) and disposition

`so.cap.desktop`: section 3 (all `apps/desktop-gpui/src` hits changed); others deferred:
`crates/recording/src/sources/screen_capture/mod.rs:735,745` (logic) and `:957,997,1056` (tests),
`crates/export/tests/export_benchmark.rs:99`, `apps/cli/src/automation.rs:17`,
`apps/cli/src/credentials.rs:22`, `apps/cli/src/recordings.rs:13-14`, `apps/cli/tests/cli.rs:745`,
`scripts/verify-recording-pipeline.mjs:39-67`, `scripts/instant-mode-performance-macos.py:25`,
`scripts/bundle-gpui.test.mjs:45` (W6), `.github/workflows/desktop-release.yml:498-499` (H2),
`.github/ISSUE_TEMPLATE/bug_report.md:26-28`.

`cap-desktop` / `cap://`: section 4 A3. `Cargo.toml:11,340` (`cap-desktop-gpui` package name)
and benchmark doc comments are crate names, not the scheme: keep.

`DEFAULT_SERVER_URL`: defined `store.rs:944`; used `auth.rs:13,264,271,678`,
`store.rs:1462,1744`, `settings_window.rs:39,4625-4636`, `settings_window/server_change_tests.rs:92,112-113`.
All keep compiling through the re-export.

`cap.so` and friends: section 5 B3 table. Catalog hits: `locales/*.toml:632-634,659-661,1213-1215,3217,3223`.

`crabnebula`: `tauri.conf.json:9`, `installer.rs:15,679,707,711`, `updates.rs:974`,
`scripts/bundle-gpui.test.mjs:48`: all handled in W6/W7.

Updater code: `src/updates.rs` (scheduler, `check_manually:242`, `schedule_startup_check:420`),
`src/installer.rs` (endpoint, minisign verify, staging, apply), entry points
`main.rs:511`, `menus.rs:175`, `settings_window.rs:2138-2155`, `render_updates:4452`.

Settings `Page` enum: `settings_window.rs:89-187`; render dispatch `settings_window.rs:2392-2396`;
page-open side effects `settings_pages.rs:507-526`; other openers `menus.rs:205-219`,
`main_window.rs:3938-3944`, `deeplink.rs:578-584`, `dev_restore.rs:159`, `main.rs:705`,
`picker_probe.rs:45` (debug probe, uses `ALL`; fine).

"Cap" product name, non-catalog: `menus.rs:45`, `build.rs:38-42`, `tauri.conf.json:3-4,24,45`,
`Info.plist:27,37-41`, `macos/*.lproj`, `auth.rs:23,39`, `platform.rs:780,2295`,
`diagnostics.rs:61`, `editor_sidebar.rs:535`, `single_instance.rs:126-128`,
`url_scheme.rs:23`; window titles `store.rs:915-925`, `main.rs:441,447` (kept, see risks);
`linux_portal_id.rs:34` (Linux, kept).

---

## 10. Order of work and expected test churn

1. W5: add `app_identity.rs` (only `APP_ID` is needed now; add the rest in W6), edit the eight
   path sites, DT-01 tests. Churn: `transcription.rs:3028`, `app_windows.rs:9341`.
2. W6: rest of `app_identity.rs`; A1 config; A4 packaging, plist, lproj, `build.rs`,
   `bundle-gpui.mjs`/test, binary-name sites, catalog rename; A3 scheme gates and test
   fixtures; A5 build env. Churn: many i18n literal tests, `menus.rs` menu test,
   `single_instance.rs`/`deeplink.rs`/`auth.rs`/`url_scheme.rs` fixtures, `bundle-gpui.test.mjs`.
3. W7: B1 gates, B2 `VISIBLE`, Help menu, B3 URLs. Churn: `installer.rs` endpoint test,
   `menus.rs` (one deletion), `settings_window.rs:5117`, sign-in-required test literal.
4. W8: wake + timeouts + revoke + waking UI + strings. New tests only.

---

## Edits by the completeness critic (10 Dec 2026, see `GAPS.md`)

- **G21:** `Page::Cli` is removed from `Page::VISIBLE` in W7 (decided, no longer "needs human"); the slug test also asserts `Page::from_slug("cli") == None`. desktop-b's W9.0 adds `Page::YouTube` and `Page::TeamVideos` to both `ALL` (then 15 pages) and `VISIBLE`.
- **G27:** `RELEASES_URL` default is `https://github.com/priya-p-tech/cosmoxyn-loom/releases/latest` (same as cli-ci `loom-core::config::releases_url`). The owner must confirm the repo owner/name (git `origin` today); both `LOOM_REPO_URL` and `LOOM_RELEASES_URL` stay overridable at build time.
- **G20 (toolchain):** the gate toolchain for `apps/desktop-gpui` is **1.95.0**, as in Cap's CI and `scripts/loom-ci-local.sh`. Read every `cargo ...` command in this spec as `cargo +1.95.0 ...` when it runs in CI-LOCAL (install once: `rustup toolchain install 1.95.0 --profile minimal --component rustfmt,clippy`). Interactive dev may use the `stable` channel from `rust-toolchain.toml`, but a task is done only when the 1.95.0 run passes.
- **G30:** the Frameworks symlink path depends on `--target`: CI-LOCAL builds with `--target aarch64-apple-darwin`, so the link is `apps/desktop-gpui/target/aarch64-apple-darwin/debug/Frameworks/Spacedrive.framework`; a plain `cargo test` (no `--target`) needs `apps/desktop-gpui/target/debug/Frameworks/Spacedrive.framework`. Create both on the build Mac.
- **G08:** `/dashboard` is now served by loom-server (`302 /`), so section 7.7's "account card" row is satisfied.
- Contract check against server.md: sections 7.2-7.7 match server.md 6.2-6.4 (302 to loopback for both `platform` values, `loom_` + 43-char base64url key, 24-hex `user_id`, deep link `cosmoxyn-loom://signin?api_key=…&user_id=…`, `/api/desktop/user/profile` camelCase with `imageUrl: null`, profile image 404, `POST /api/auth/signout` → 204). No further change needed.
