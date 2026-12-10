# loom-server

The small API behind Cosmoxyn Loom. It signs people in with their company Google account, stores one record per shared video (YouTube ID, title, transcript, owner) and its timestamped comments, and serves the watch page at `/v/<id>`. It stores no video files.

Node 22, Fastify 5, MongoDB 8 (Atlas free tier in production). This folder is its own npm package, outside the root bun workspace.

## Local development

```bash
cd loom-server
nvm use 22
cp .env.example .env        # then fill in the real values
npm ci
npm run dev                 # http://localhost:8080, logs through pino-pretty
```

`npm run dev` is the only command that reads `.env`. Tests build their own config.

## Tests

| Command | What it runs |
|---|---|
| `npm test` | Vitest: unit and API tests through `fastify.inject`, against an in-memory MongoDB (`mongodb-memory-server`, downloads `mongod` 8.0.4 on first run), or against `MONGODB_TEST_URI` when it is set |
| `npm run test:docker` | The same suite and Playwright against a real `mongo:8.0`. If `MONGODB_TEST_URI` is set it is used as is; otherwise the script starts `docker-compose.test.yml` on `127.0.0.1:27018` and removes it afterwards |
| `npm run test:e2e` | Builds, then runs Playwright (Chromium) against a real server process on `127.0.0.1:18080`, a fake Google on `18081` and a fake YouTube player: `e2e/signin.spec.ts` (SI), `e2e/api.spec.ts` (API), `e2e/watch.spec.ts` (WP). Run `npx playwright install chromium` once. Takes about 3 minutes (SI-15 and API-15 wait for real). Only one run per port at a time: a second run in this folder stops at once on `e2e/.run.lock`. To run two at once, give one `LOOM_E2E_PORT` and `LOOM_E2E_GOOGLE_PORT` (e.g. 28080/28081); it then uses its own state file, log, database and `test-results-<port>/` (D129) |
| `npm run lint` / `npm run format` | Biome with the repo-root `biome.json` |
| `npm run typecheck` | `tsc --noEmit` for the server, the tests and the browser code in `web/` |
| `npm run ci` | `scripts/ci.sh`: `npm ci`, lint, typecheck, tests, e2e when present, Docker run when `LOOM_CI_DOCKER=1`, `actionlint` on `loom-ci.yml` |

The API contract the desktop app relies on is pinned by example responses in `contract/fixtures/*.json`. `test/contract.test.ts` checks that each file and each live response parses with the strict response schemas in `src/schemas.ts`. The desktop's Rust tests load the same files with `include_str!`, so a change on one side breaks the other side's tests.

## Configuration

| Variable | Required | Default | Notes |
|---|---|---|---|
| `MONGODB_URI` | yes | | `mongodb://` or `mongodb+srv://`. Secret |
| `MONGODB_DB` | no | `loom` | |
| `PUBLIC_BASE_URL` | yes, unless `RENDER_EXTERNAL_URL` is set | | Origin only, no path. Must be `https:` in production. Watch links are `PUBLIC_BASE_URL/v/<id>` |
| `WORKSPACE_DOMAIN` | yes | | Only Google accounts whose `hd` claim equals this can sign in |
| `GOOGLE_WEB_CLIENT_ID` | yes | | The Google **Web** OAuth client |
| `GOOGLE_WEB_CLIENT_SECRET` | yes | | Secret |
| `STATE_SIGNING_SECRET` | yes | | At least 32 random bytes, base64 (`openssl rand -base64 32`). Signs OAuth state and list cursors. Secret |
| `APP_LINK_SCHEME` | no | `cosmoxyn-loom` | Deep link scheme for desktop sign-in without a loopback port |
| `PORT` / `HOST` | no | `8080` / `0.0.0.0` | Render sets `PORT` |
| `NODE_ENV` | no | `development` | `production`, `development` or `test` |
| `LOG_LEVEL` | no | `info` | Pino level |
| `TRUST_PROXY_HOPS` | no | `1` (`NODE_ENV=test`: every hop) | How many proxies in front of the server append to `X-Forwarded-For`. Signed-out callers are rate-limited by the address this many hops back, so a client cannot dodge the limit by sending its own `X-Forwarded-For`. Render has one proxy. `0` to `10` |

Test-only switches (`ALLOW_FAKE_GOOGLE`, `GOOGLE_*_URL`, `GOOGLE_ISSUER`, `LOOM_TEST_FIRST_REQUEST_DELAY_MS`) make the server refuse to start unless `NODE_ENV=test`.

Nothing in the Playwright run talks to real Google or YouTube: `e2e/fixtures/fakeGoogle.ts` is a small OpenID provider, `e2e/fixtures/fake-youtube.ts` answers `https://www.youtube.com/iframe_api` with a fake player and blocks every other YouTube host, and `watch.spec.ts` fails if any request leaves `127.0.0.1` (WP-35). Each test sends its own `X-Forwarded-For`, so signed-out requests from different tests never share a rate-limit bucket. This works only because `NODE_ENV=test` trusts every `X-Forwarded-For` hop; production trusts `TRUST_PROXY_HOPS`.

## Watch page

`GET /v/<id>` shows a "Sign in to watch" page to anyone without a session (the same page for real, unknown and deleted IDs, so it leaks nothing). "Sign in with Google" goes through `/auth/web/start?next=/v/<id>` and the same Google callback as the desktop; the browser then holds an HttpOnly, `SameSite=Lax` session cookie for 30 days (`__Host-loom_session` over https). A signed-in teammate sees the title, owner, date, the embedded YouTube player, the transcript (click a line to jump there) and the comments. Comments are pinned to the player's current second, show as markers under the player, can be replied to, and can be edited or deleted by their author. If YouTube refuses to play the video, the page says why. While the server wakes up, the page shows "Waking the server…" and retries for up to 90 seconds; drafts are never lost. Sign out is the button in the top bar (`POST /auth/web/signout`).

The browser code is plain TypeScript in `web/`, compiled to `public/js/` by `npm run build` (the folder is not committed). The page has no inline scripts or styles; its Content-Security-Policy allows scripts only from this server and `https://www.youtube.com`.

Each sign-in sets a short-lived `loom_oauth_<nonce>` cookie on `/auth/google/callback`, and the callback refuses a sign-in that the same browser did not start (the hardening DECISIONS D27 recommended).

## API summary

All `/api` routes need `Authorization: Bearer <api key>` (desktop) or the watch-page session cookie. Cookie-authenticated `POST`, `PATCH` and `DELETE` also need `Origin` to equal `PUBLIC_BASE_URL`. Errors are always `{"error": "<code>", "message"?: "...", "field"?: "..."}`.

| Route | Purpose |
|---|---|
| `POST /api/videos` | Save a shared video. Idempotent on `youtubeVideoId` for the same owner (201 first time, 200 after). Returns `id` and `watchUrl` |
| `GET /api/videos?q=&owner=me&limit=&cursor=` | Newest first, 50 per page, `nextCursor` for the next page. `q` matches title or transcript, any case |
| `GET /api/videos/:id` | One video with its transcript |
| `PATCH /api/videos/:id` | Rename (owner only) |
| `DELETE /api/videos/:id` | Hide (owner only). The YouTube video is untouched |
| `GET /api/videos/:id/comments` | Flat list, oldest first. Replies carry `parentId` |
| `POST /api/videos/:id/comments` | `{ body, timeSec?, parentId? }`. Replies have no `timeSec` |
| `PATCH /api/comments/:id`, `DELETE /api/comments/:id` | Author only |

Every caller gets 120 requests a minute (per API key, per session, or per IP when signed out); request 121 gets `429` with `Retry-After`. `/healthz` is never limited. Logs never contain query strings, credentials, cookies, transcripts or comment text.

## Deploy (Render + MongoDB Atlas + Google)

Prerequisites from the build brief: an Atlas free cluster with a `loom` database user and Network Access `0.0.0.0/0`, and the Google **Web** OAuth client ("Cosmoxyn Loom server") with `http://localhost:8080/auth/google/callback` as a redirect URI.

1. **Render.** Dashboard → New → Blueprint → pick this repository (branch `loom`). Render reads `render.yaml` at the repo root and creates the `cosmoxyn-loom-api` web service (free plan, Singapore, root directory `loom-server`, health check `/healthz`). When asked, fill in the `sync: false` values:
   - `MONGODB_URI`: the Atlas `mongodb+srv://` string.
   - `GOOGLE_WEB_CLIENT_ID` and `GOOGLE_WEB_CLIENT_SECRET`: from the Web client.
   - `PUBLIC_BASE_URL`: leave empty to use Render's own `https://<name>.onrender.com`; set it only for a custom domain.

   `STATE_SIGNING_SECRET` is generated by Render. Nobody needs to create or paste it. If Render rejects `autoDeployTrigger`, replace that line with `autoDeploy: true`.
2. **Google.** Google Cloud console → Google Auth Platform → Clients → the Web client → add the redirect URI `https://<name>.onrender.com/auth/google/callback`. This one URI serves both desktop and watch-page sign-in.
3. **Check health.** Open `https://<name>.onrender.com/healthz`. It answers `{"ok":true}`. The first request after 15 idle minutes takes about a minute while Render wakes the service.
4. **Sign in once.** Open `https://<name>.onrender.com/api/desktop/session/request?type=api_key&platform=web`, sign in with a company account and check that the browser is sent to `cosmoxyn-loom://signin?...`. A personal Gmail account must get "Use your company account".
5. **Open a watch link.** Share a recording from the desktop app (or create a record with `POST /api/videos`) and open its `watchUrl` in a browser.

Then build the desktop app with `LOOM_SERVER_URL=https://<name>.onrender.com`.

## Admin tasks (Atlas → Browse Collections, or `mongosh`)

Find the user first: `db.users.findOne({ email: "name@cosmoxyn.com" })`, and note its `_id`.

- **Sign a user out everywhere:** `db.api_keys.updateMany({ userId: ObjectId("…"), revokedAt: null }, { $set: { revokedAt: new Date() } })` and `db.web_sessions.deleteMany({ userId: ObjectId("…") })`.
- **Block a user:** `db.users.updateOne({ _id: ObjectId("…") }, { $set: { disabled: true } })`. Their keys and sessions stop working at once; sign-in shows "Your account is disabled".
- **Rotate `STATE_SIGNING_SECRET`:** Render → the service → Environment → `STATE_SIGNING_SECRET` → Generate, then save (Render redeploys). Sign-ins in progress and open list cursors stop working; API keys and sessions keep working.
- **Restore a deleted video:** `db.videos.updateOne({ watchId: "…" }, { $set: { deletedAt: null } })`.
