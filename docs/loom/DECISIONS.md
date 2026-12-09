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
