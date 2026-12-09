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
