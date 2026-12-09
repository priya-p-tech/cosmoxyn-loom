# Spike S1 / W1: build and test the unmodified desktop app

Run on 10 Dec 2026, branch `loom` at `79ce57d8f5` (cap-v0.6.3 plus the W0 docs). No tracked file was changed. `git status` is clean after every step below.

## Result

| Item | Result |
|---|---|
| Build (`cargo build`, debug) | **PASS**, but only after two fixes: a stand-in `xcodebuild` script, because full Xcode is missing, and `brew install cmake` |
| App tests on Rust 1.95.0, the same command Cap's CI uses | **PASS**: 1874 passed, 0 failed, 42 ignored, in 20.8 s |
| App tests on `stable` (1.100.1), `cargo test -p cap-desktop-gpui` | **PASS**: unit tests 1874 passed, 0 failed, 42 ignored; `tests/camera_convert.rs` 1 passed; `tests/editor_frame0.rs` 2 passed |
| Tests for the other workspace members | `cap-gpui-kernels` 74 passed, 1 ignored · `cap-glass` 2 + 9 passed · `cap-i18n-build` 19 + 6 + 1 passed. No failures |
| CI's Node packaging tests | 46 passed, 1 skipped, 0 failed |
| Launch the app and record 10 s | **NOT DONE.** This needs a person to grant Screen Recording permission. Steps are in section 6 |
| Windows half of S1 (02-technical-plan.txt:562) | **NOT DONE.** It needs a Windows PC. See section 7, item 8 |

**Verdict:** the toolchain works on this Mac with one real gap. **Full Xcode is not installed, and Cap's build needs it** (section 3, fix 1). The `xcodebuild` stand-in gets around the gap for debug builds and tests. A person should still install Xcode before any release build (W16 and W20).

## 1. Machine and tools

- Apple M4, 10 cores, 16 GB RAM, macOS 15.3.1. About 122 GB of disk was free at the start.
- **Only the Command Line Tools are installed** (`xcode-select -p` returns `/Library/Developer/CommandLineTools`). Versions: CLT 16.4, Apple clang 17.0.0, SDK 15.5. Neither `xcodebuild` nor `xcrun metal` works.
- Rust: the root workspace pins 1.88.0 (`rust-toolchain.toml`). `apps/desktop-gpui/rust-toolchain.toml` pins `channel = "stable"` with `rustfmt` and `clippy`.
  - The first `cargo` call inside `apps/desktop-gpui` made rustup update `stable` from 1.92.0 to **1.100.1**, because those components were missing. `stable` moves over time.
  - Cap's CI uses **1.95.0** (`.github/workflows/ci.yml:396`, `dtolnay/rust-toolchain@1.95.0`, and `cargo +1.95.0 test`, ci.yml:440-446). I installed it with `rustup toolchain install 1.95.0 --profile minimal -c rustfmt -c clippy`, which took 19 s.
- Node 22.24.0 through nvm (`nvm use 22`). Root `package.json` says `engines.node >=24`, but nothing failed on 22.
- **Bun:** the global bun is 1.3.14 and cannot read `bun.lock` (`lockfileVersion: 3`). Cap pins `packageManager: bun@1.4.4`. I downloaded bun 1.4.4 into the session scratchpad and checked it against the release SHASUMS256.txt (zip sha256 `c240d7f0…bc510`). The global bun was **not** changed. The scratchpad copy can disappear (section 7, item 2).
- cmake: not installed at first. I installed **cmake 4.4.5** with `brew install cmake`.
- No pkg-config, sccache or other tools were needed.

## 2. Commands that worked, in order

The repo root is `"/Users/smeetpatel/COSMOXYN/OPERATIONS -PROJECTS/Cosmoxyn-Loom-Docs/cosmoxyn-loom"`. It contains a space, so always quote it.

```sh
# shell setup (each new shell)
source "$HOME/.cargo/env"
export NVM_DIR="$HOME/.nvm"; . "$NVM_DIR/nvm.sh"; nvm use 22
export PATH="<bun-1.4.4-dir>:$PATH"          # bun --version must print 1.4.4
export PATH="<xcodebuild-shim-dir>:$PATH"    # ONLY until full Xcode is installed (section 3)
cd "$REPO"

# 1. JS deps: 93 s, 2137 packages, node_modules 3.1 GB. --frozen-lockfile keeps bun.lock (tracked) untouched
bun install --frozen-lockfile

# 2. Native deps: 15 s. Downloads FFmpeg (Spacedrive native-deps) and ONNX Runtime 1.24.2 into ROOT target/
#    and writes the untracked, gitignored .cargo/config.toml with FFMPEG_DIR and ORT_DYLIB_PATH (scripts/setup.js:338-341)
bun run cap-setup

# 3. Patched gpui checkout: 7 s. Clones wingleeio/zed @5d1f83d9 into ../zed-cap (OUTSIDE the repo,
#    a sibling folder) and applies the 11 patches in apps/desktop-gpui/patches/. Size 110 MB.
#    Required: apps/desktop-gpui/Cargo.toml:307-310 sets gpui/gpui_platform/gpui_tokio to path ../../../zed-cap/...
bash scripts/prepare-gpui-dependency.sh

# 4. Frameworks symlinks the dev binary and the 1.95 test binaries need (README.md:870-876; CI ci.yml:430-434).
#    The binary loads FFmpeg from @executable_path/../Frameworks/Spacedrive.framework/Libraries/*.dylib
cd apps/desktop-gpui
mkdir -p target/Frameworks target/debug/Frameworks
ln -sfn "$(pwd)/../../target/native-deps/Spacedrive.framework" target/Frameworks/Spacedrive.framework        # for target/debug/cap-gpui
ln -sfn "$(pwd)/../../target/native-deps/Spacedrive.framework" target/debug/Frameworks/Spacedrive.framework  # for target/debug/deps/* test binaries

# 5. Build. Recommended: the same toolchain as Cap CI
cargo +1.95.0 build --locked

# 6. Tests, matching Cap CI (ci.yml:440-446) without --target
cargo +1.95.0 test --locked --bin cap-gpui
cargo +1.95.0 test --locked -p cap-gpui-kernels
cargo +1.95.0 test --locked -p cap-glass
cargo +1.95.0 test --locked -p cap-i18n-build

# 7. CI's Node packaging tests (repo root): 13 s
node --test scripts/prepare-gpui-dependency.test.mjs scripts/build-macos-packages.test.mjs scripts/bundle-gpui.test.mjs scripts/finalize-macos-packages.test.mjs
```

Notes on these commands:
- `bun run dev:desktop` (root `package.json`) runs `cap-setup`, then `scripts/dev-desktop.mjs`, which runs `prepare-gpui-dependency.sh` and then `apps/desktop-gpui/dev.sh`. The last step **launches the GUI**, so I ran the three steps one at a time instead. AGENTS.md also says not to start dev servers or `dev:desktop` yourself.
- Do **not** run `node scripts/sync-desktop-versions.mjs`, which CI runs at ci.yml:423. It can rewrite the tracked `Cargo.toml` versions, and the versions already match.
- `.env` is not needed for any of these steps. `dotenv -e .env` carries on when the file is missing.

## 3. Errors and fixes

### Fix 1: full Xcode missing, so `cidre` fails to build (blocker)
```
error: failed to run custom build command for `cidre v0.11.0 (https://github.com/CapSoftware/cidre?rev=bf84b67079a8#bf84b670)`
  xcode-select: error: tool 'xcodebuild' requires Xcode, but active developer directory '/Library/Developer/CommandLineTools' is a command line tools instance
  panicked at ~/.cargo/git/checkouts/cidre-4fcea89888fe326d/bf84b67/cidre/build.rs:145:5: assertion failed: status.success()
```
- **Cause:** `cidre` builds its Objective-C "pomace" static libraries with `xcodebuild -project ./pomace/pomace.xcodeproj …` (cidre `build.rs:121`). Most of Cap uses cidre: `cap-recording`, `cap-camera*`, `cap-enc-avfoundation`, `cap-rendering`, `cap-audio`, `cap-timestamp`, and the app itself (`apps/desktop-gpui/Cargo.toml:276`). Command Line Tools alone cannot build Cap on macOS. `docs/loom/05-claude-code-brief.txt:72` is wrong to list only "Xcode command line tools".
- **Real fix (needs a person):** install full Xcode from the App Store (Apple ID sign-in, about 15 GB). Then run `sudo xcode-select -s /Applications/Xcode.app/Contents/Developer`, `sudo xcodebuild -license accept` and `xcodebuild -runFirstLaunch`. Then take the stand-in off PATH and rebuild cidre (`cargo +1.95.0 clean -p cidre`, then build).
- **Workaround used here (attempt 1, worked):** a stand-in `xcodebuild` script placed first on PATH. It accepts exactly the arguments cidre passes and compiles each `pomace/<T>/<T>.m` with the CLT clang into `$SYMROOT/<Config>/lib<T>.a`, using `-fobjc-arc -fmodules`. Those are the xcodeproj's `CLANG_ENABLE_OBJC_ARC` and `CLANG_ENABLE_MODULES` settings; the deployment target defaults to 12.0. It built `libav ca core_audio mtl ns sc ut vn`. Every test passed against it.
  - It has **not** been checked at runtime against a real Xcode build of pomace. This matters for ScreenCaptureKit (`sc`) and AVFoundation (`av`).
  - Use it for debug builds and tests only. Do not use it to make a release a teammate installs.
  - cidre's build script reruns only when `./pomace/` changes, so the stand-in is needed only when cidre rebuilds. That happens on a new toolchain, a `cargo clean`, `--release`, or a new `--target` such as x86_64.
  - To recreate it, save the script below as `<dir>/xcodebuild`, run `chmod +x` on it, and put `<dir>` first on PATH:

```bash
#!/usr/bin/env bash
set -euo pipefail
project="" sdk="macosx" arch="arm64" config="Debug" symroot="" mintarget="12.0"; targets=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    -project) project="$2"; shift 2;;
    -sdk) sdk="$2"; shift 2;;
    -arch) arch="$2"; shift 2;;
    -configuration) config="$2"; shift 2;;
    -target) targets+=("$2"); shift 2;;
    build) shift;;
    SYMROOT=*) symroot="${1#SYMROOT=}"; shift;;
    MACOSX_DEPLOYMENT_TARGET=*) mintarget="${1#MACOSX_DEPLOYMENT_TARGET=}"; shift;;
    *=*) shift;;
    *) echo "xcodebuild-shim: unsupported arg $1" >&2; exit 2;;
  esac
done
[[ "$sdk" == "macosx" ]] || { echo "xcodebuild-shim: only macosx sdk supported" >&2; exit 2; }
[[ -n "$symroot" ]] || { echo "xcodebuild-shim: SYMROOT required" >&2; exit 2; }
pomace="$(cd "$(dirname "$project")" && pwd)"
sysroot="$(xcrun --sdk macosx --show-sdk-path)"
opt="-O0"; [[ "$config" == "Release" ]] && opt="-Os"
out="$symroot/$config"; obj="$symroot/obj-$config"; mkdir -p "$out" "$obj"
for t in "${targets[@]}"; do
  src="$pomace/$t/$t.m"
  [[ -f "$src" ]] || { echo "xcodebuild-shim: missing $src" >&2; exit 1; }
  /usr/bin/clang -x objective-c -fobjc-arc -fmodules -std=gnu11 $opt -g0 \
    -arch "$arch" -isysroot "$sysroot" -mmacosx-version-min="$mintarget" \
    -I "$pomace" -I "$pomace/$t" -c "$src" -o "$obj/$t.o"
  /usr/bin/libtool -static -o "$out/lib$t.a" "$obj/$t.o"
done
echo "** BUILD SUCCEEDED **"
```
  The same script is saved at `/private/tmp/claude-501/s/731863977217/scratchpad/tools/xcodebuild-shim/xcodebuild`. That folder is temporary.

### Fix 2: `cmake` missing, so `whisper-rs-sys` fails to build
```
error: failed to run custom build command for `whisper-rs-sys v0.9.0`
  failed to execute command: No such file or directory (os error 2)  is `cmake` not installed?
```
- `whisper-rs = "0.11.0"` is a direct dependency of the app (`apps/desktop-gpui/Cargo.toml:178`), and its sys crate builds whisper.cpp with cmake.
- Fix: `HOMEBREW_NO_AUTO_UPDATE=1 brew install cmake` (15 s, cmake 4.4.5). The next build passed, and cmake 4 had no policy trouble.

### Fix 3: test binary cannot load FFmpeg (dyld SIGABRT), on `stable` only
```
dyld: Library not loaded: @executable_path/../Frameworks/Spacedrive.framework/Libraries/libavcodec.61.19.100.dylib
  Referenced from: …/apps/desktop-gpui/target/debug/build/cap-desktop-gpui/<hash>/out/cap_gpui-<hash>
```
- **Cause:** cargo 1.100 puts test executables in `target/debug/build/<pkg>/<hash>/out/` instead of `target/debug/deps/`. The `../Frameworks` symlink therefore never matches. On 1.95 they land in `target/debug/deps/`, and the `target/debug/Frameworks` symlink from step 4 works without any other change.
- If you use `stable`, run `export DYLD_FALLBACK_LIBRARY_PATH="$REPO/target/native-deps/Spacedrive.framework/Libraries"` before `cargo test`. With that set, everything passed.
- **Recommendation:** use `cargo +1.95.0` for all desktop work, the same as Cap CI and release.

### Not a problem: gpui Metal shaders
gpui is built with the `runtime_shaders` feature (`apps/desktop-gpui/Cargo.toml:35-40`), so the missing `xcrun metal` does not matter (zed-cap `crates/gpui_macos/build.rs:20-23`).

## 4. Warnings (all from Cap's own code, none fatal)

- `cap-desktop-gpui` (bin): **39 warnings on 1.95.0** and 40 on 1.100.1, all dead code or unused imports. Examples: `function approve_shortcut is never used`, `unused import: KbdSize`. The test build adds 9 more on 1.95 and 14 on 1.100.
  - 1.100 also flags the deprecated `fetch_update` (renamed `try_update`).
  - The desktop crate has no `[lints]` table, and CI's clippy job (ci.yml:292) covers only the root workspace. These warnings are normal upstream and do not fail anything.
  - Loom changes should add no **new** warnings, and must not hide old ones with `#[allow]` (AGENTS.md).
- `cap-rendering` (manifest): `unused build dependency build-time`.
- `gpui` (lib): 2 warnings about deprecated `std::usize`.
- Future-incompatibility notice for `block v0.1.6` and `proc-macro-error2 v2.0.1`.

## 5. Timings and disk

| Step | Time |
|---|---|
| `bun install --frozen-lockfile` | 93 s |
| `bun run cap-setup` | 15 s |
| `prepare-gpui-dependency.sh` | 7 s |
| First `cargo build` on stable, from empty, with downloads | about 8.4 min in total: 193 s to the cidre failure, 209 s to the cmake failure, 104 s to finish |
| `cargo +1.95.0 test --locked --bin cap-gpui` from empty (new toolchain, so every dependency recompiles) | **9 min 03 s** in total, including the 20.8 s test run |
| `cargo +1.95.0 build --locked` after that test build | 2 min 15 s (the app crate compiles again for the dev profile) |
| Build with nothing changed | 1.3 s |
| `cargo test -p cap-desktop-gpui --no-run` on stable, after the build | 3 min 05 s. The run itself takes 24 s |
| `cargo test -p cap-gpui-kernels` / `cap-glass` / `cap-i18n-build` (compile + run, stable) | 97 s / 19 s / 5 s |

Cap's README says the first build takes about 11 minutes; it was faster here.

Disk:
- `apps/desktop-gpui/target`: 7.0 GB after the first stable debug build (README estimate: 6.4 GB). It is **22 GB now**, because it holds both the `stable` and the `1.95.0` dev and test builds: incremental 6.1 GB, deps 6.4 GB, build 9.1 GB.
- Root `target/` (native deps): 382 MB.
- `../zed-cap`: 110 MB. Root `node_modules`: 3.1 GB.
- `~/.cargo/registry` 558 MB and `~/.cargo/git` 50 MB. Each rustup toolchain is about 0.5 GB.
- To get space back: `cd apps/desktop-gpui && cargo clean`, then rebuild with 1.95.0 only. That should come to about 7-8 GB for debug, plus about as much again once release builds start.

The binary is `apps/desktop-gpui/target/debug/cap-gpui`, about 173 MB on 1.95 debug. It now holds the 1.95 build.

## 6. Recording 10 seconds (the rest of the spike; needs a person)

Run this in Terminal.app or iTerm, not inside an agent. macOS attaches Screen Recording, Microphone and Camera permission to the terminal app (AGENTS.md, "macOS note").

```sh
source "$HOME/.cargo/env"
cd "/Users/smeetpatel/COSMOXYN/OPERATIONS -PROJECTS/Cosmoxyn-Loom-Docs/cosmoxyn-loom/apps/desktop-gpui"
RUST_LOG=cap_gpui=info ./target/debug/cap-gpui        # or: cargo +1.95.0 run --locked
```

1. When asked, allow Screen Recording for the terminal app (System Settings → Privacy & Security), then quit and reopen the terminal and run the command again.
2. In the main window, choose Display, then Studio mode, then record. Stop after about 10 s.
3. Check that a new `.cap` bundle appears. The default location is `~/Library/Application Support/so.cap.desktop/recordings/`. Check that it opens in the editor and plays back.
4. Note that this unmodified build still uses Cap's app ID `so.cap.desktop`. It shares settings and recordings with any installed Cap and may check Cap's update server. W5-W7 remove that.

## 7. What blocks or affects later tasks

1. **Full Xcode (needs a person, before W16 and W20).** Release builds (`--release`, configuration `Release`) and the Intel build (`--target x86_64-apple-darwin`) rebuild cidre, so they need real `xcodebuild`. Until Xcode is installed, every `cargo` call that rebuilds cidre needs the stand-in on PATH.
2. **Bun 1.4.4 on the machine for good.** Pick one:
   - `curl -fsSL https://bun.sh/install | bash -s "bun-v1.4.4"`. This replaces `~/.bun/bin/bun`, which other projects use.
   - Keep a separate copy, for example `$HOME/.local/bun-1.4.4/bun`, and have `scripts/loom-ci-local.sh` prepend it to PATH and check `bun --version` = `1.4.4`, the same check as `scripts/check-bun-install.mjs`.

   With bun 1.3.x, `bun install` throws `UnknownLockfileVersion` and would **rewrite the tracked `bun.lock`** unless `--frozen-lockfile` is passed.
3. **Pin Rust 1.95.0 for desktop work.** Use `cargo +1.95.0 …` everywhere: local CI script, W5-W20 checks, release. Bare `cargo` uses whatever `stable` is that day (1.100.1 now), which brings the dyld test failure in section 3 and extra deprecation warnings. Do not edit `apps/desktop-gpui/rust-toolchain.toml` unless the owner agrees; `+1.95.0` is enough. The root workspace (CLI `apps/cli`, B4/W19) stays on 1.88.0 from the root `rust-toolchain.toml`.
4. **`../zed-cap` must exist.** It is a sibling folder **outside** the repo. Any fresh clone, worktree or CI-local run must run `scripts/prepare-gpui-dependency.sh` first, or cargo fails because the path patch at `Cargo.toml:307-310` points nowhere. A git worktree at another path gets its own `../zed-cap`, relative to that worktree.
5. **The Frameworks symlinks live in `target/`.** `cargo clean` deletes them, and so does a new `--target <triple>`, which uses `target/<triple>/debug/Frameworks`. Recreate them (section 2, step 4) or set `DYLD_FALLBACK_LIBRARY_PATH`.
6. **Suggested desktop block for `scripts/loom-ci-local.sh` (CI-LOCAL):** section 2 steps 1-4, then step 6 with `--locked`. Expect about 9-10 min from an empty `target/` and about 30 s for the tests on a warm cache. CI also sets `CARGO_PROFILE_DEV_DEBUG=0` (ci.yml:382). Do **not** set it locally on a warm `target/`: changing the profile invalidates every cached artifact.
7. **Tests that are skipped or ignored by design:**
   - 42 `#[ignore]` tests in the app: benchmarks, tests that need env vars or model files, and 11 `upload::real_app_tests::*` that drive the real app.
   - `tests/editor_frame0.rs` passes vacuously, because it skips unless `CAP_GPUI_E0_PROJECT` or a studio `.cap` on `~/Desktop` exists.
   - The test log prints harmless `Could not open cap.log … console logging remains enabled` lines; those tests cover the fallback on purpose.
8. **Windows and Intel builds.** With GitHub Actions off (owner decision, 10 Dec), nothing here builds Windows. `x86_64-pc-windows-msvc` needs a Windows machine with VS 2022 17.12+ (`scripts/setup.js:789`, `MIN_MSVC_VERSION = [17, 12]`), run through `bun run dev:windows` or `scripts/dev-windows.cmd`. The Intel cross-build (`rustup target add x86_64-apple-darwin`, then `RUST_TARGET_TRIPLE=x86_64-apple-darwin node scripts/setup.js`) was **not** tried. Plan it as its own check before W16.
9. **Memory.** This machine has 16 GB RAM, and the default parallel build finished without running out of memory. If a later link step is killed, try `-j 6`.

## 8. Logs (scratchpad, temporary)

`/private/tmp/claude-501/s/731863977217/scratchpad/s1/`:
- `bun-install.log`, `cap-setup.log`, `prepare-gpui.log`, `node-tests.log`, `brew-cmake.log`, `rustup-195.log`
- `cargo-build.log` (the cidre failure), `cargo-build-2.log` (the cmake failure), `cargo-build-3.log` (stable build passing)
- `cargo-test-build.log` and `cargo-test.log` (the dyld failure), `cargo-test-2.log` (stable tests passing), `cargo-test-cap-gpui-kernels.log`, `cargo-test-cap-glass.log`, `cargo-test-cap-i18n-build.log`
- `cargo-test-195.log`, `cargo-build-195.log`
