# Decisions made during the overnight build (10 Dec 2026)

Owner instruction: decide without asking, record each decision with the recommendation. Owner can reverse any of these.

| # | Decision | Why / recommendation |
|---|---|---|
| D1 | Build to the 29 Nov scope (watch page /v/<id>, timestamp comments, replies, Recordings statuses) | Newest owner scope |
| D2 | Server mints the watch ID; Copy link shows only after the server answers ("Saving link") | Single source of truth; FE-04/DSK-15 rewritten accordingly |
| D3 | "Share again" on a shared recording creates a new YouTube video and new watch link after a confirm; old link keeps working | Simplest, no data loss |
| D4 | Comments may have no timestamp (general comment); replies never have one; video owner cannot delete other people's comments | Matches scope wording |
| D5 | Time format per video: m:ss, or h:mm:ss when the video is over an hour | Scope NFR |
| D6 | A desktop sign-in does not sign the browser in; the watch page has its own 30-day cookie session | Separate surfaces, simpler security |
| D7 | No new secret: STATE_SIGNING_SECRET signs state, cursors (derived keys); web session token stored hashed | Avoids new setup |
| D8 | Settings → CLI hidden in v1 (its `cap` shim clashes with real Cap) | Avoid collisions |
| D9 | Binary name `CosmoxynLoom`; user-visible name "Cosmoxyn Loom" | Spaces in binary names break scripts |
| D10 | Window titles stay "Cap …" in v1 (capture exclusion matches titles) | Renaming is a separate risky task; listed for v1.1 |
| D11 | Desktop toolchain: `cargo +1.95.0` (Cap CI version); loom-server: Node 22, npm, outside the bun workspace | Matches Cap CI; isolates server |
| D12 | Local CI only (`scripts/loom-ci-local.sh`); GitHub Actions stays off until just before the first release (owner) | Owner instruction |
| D13 | Test MongoDB: Docker mongo:8.0 on 127.0.0.1:27018 (owner-approved, overrides AGENTS.md "no Docker") plus mongodb-memory-server for unit tests | Owner instruction |
| D14 | Commit format `<task ID>: <summary>` with the Co-Authored-By trailer the harness requires | Conflict between AGENTS.md and harness; harness wins |
| D15 | YouTube core written in the app under "core file" rules, moved to crates/loom-core in W19 for the CLI | Lets CLI reuse it |
| D16 | keyring 4.x (same as apps/cli), one item: service com.cosmoxyn.loom.youtube, account refresh_token | One keychain entry |
| D17 | Transcript generated before upload whenever a model is installed (no auto-transcribe setting exists in the GPUI app) | Code reality |
| D18 | Release builds: loom-release.yml on GitHub Actions once the owner turns Actions on; release builds need full Xcode (cidre) | Spike S1 finding |
| D19 | Repo URL https://github.com/priya-p-tech/cosmoxyn-loom, releases …/releases/latest | git origin |
| D20 | skills.sh skills vetted and stored in ../loom-skills (not committed); agents read them by path | Owner asked to use skills.sh |
| D21 | loom-server boot: when Mongo is down the server still listens and retries `client.connect()` + `ensureIndexes` every 10 s; `MongoTopologyClosedError` also maps to 503 | Driver 7 closes the topology after a failed first connect, so auto-connect never recovers; only a fresh `connect()` does (W2) |
| D22 | W2 package.json leaves out `build:web`, `pretest`, the web `tsc` step and `ci`; W4b/W4 add them with `web/` and `scripts/ci.sh`. `dev` pipes through pino-pretty; `test-docker.sh` runs Playwright only once `playwright.config.ts` exists | `tsc -p web/tsconfig.json` fails with no inputs before W4b; keeps `npm test` green now (W2) |
| D23 | Error log serializer keeps up to 5 stack frames (no message line) besides name, code and the 300-char message | Fastify's logger types require `stack`; frames hold file paths only, never input (W2) |
| D24 | Desktop sign-in **does** set the 30-day web-session cookie in the browser that finished it (server.md D14, WP-16). This replaces the first half of D6; the watch page still has its own cookie session | D6 and server.md D14 disagreed. D14 has a test (WP-16) and a user benefit (Open on Recordings lands on the video); the cookie is set only on our own origin for the person who just passed the Google + `hd` check, so it leaks nothing (W3) |
| D25 | W3 also ships `/auth/web/start` (with `validNext`) and `GET /dashboard` → 302 `/` (in `routes/desktop.ts`); W4b reuses them. The rate-limit skeleton moves to W4 with SV-21 | The callback's web branch and Try again link need a start route to be tested; `/dashboard` is a desktop-contract route (desktop-a 7.7) (W3) |
| D26 | An injected Google client (tests) is refused by `buildApp` unless `NODE_ENV=test` and `ALLOW_FAKE_GOOGLE=1`, like the Google URL overrides | Production can never run with a fake identity provider (W3) |
| D27 | OAuth state is signed, single-use and nonce-checked, but **not bound to the browser** that started sign-in (spec contract). Residual risk: a cosmoxyn.com insider could send a teammate an unused callback link and sign that teammate's app into the insider's account (login CSRF). Recommendation for W4b/W18: set a per-nonce cookie (`loom_oauth_<nonce>`, Path=/auth/google/callback, Max-Age=600, SameSite=Lax) at start and require it in the callback | Changing the flow now would break the Playwright/desktop E2E contract other tasks build against; owner can approve the hardening (W3) |
| D28 | Help menu keeps Give Feedback… (→ `REPO_URL/issues`) and Changelog (→ `RELEASES_URL`) next to Documentation (→ `REPO_URL#readme`); Dashboard, FAQ, Self-hosting, Help Center, System Status, Discord and their catalog keys are removed. Settings → General hides the Updates section while `AUTO_UPDATE_ENABLED` is false | desktop-a §5 said Documentation only, but it also redirects the Changelog/Feedback actions; keeping them in the menu makes those handlers reachable and avoids two new dead-code strings (W7) |
| D29 | The browser-frame URL pill still defaults to `Cap.so` for new frames: the default lives in `crates/project` (`FrameConfiguration::default`), which the 05 brief says not to touch; the editor placeholder is now `example.com`. Hidden License page posts to `{server}/api/license/commercial/activate` (our server 404s) | Display text the user can edit, not an address the app contacts. Owner: approve changing the crate default (e.g. to an empty string) in a later task if exported videos must never show it (W7) |
