# loom-server implementation spec (W2, W3, W4, W4b)

Status: scout spec, 10 Dec 2026. Built from `docs/loom/01-scope.txt` (29 Nov, wins on conflicts), `02-technical-plan.txt`, `03-action-items.txt`, `04-test-plan.txt`, `05-claude-code-brief.txt`, `06-edge-cases-e2e.txt`, `PROGRESS.md`, and from reading Cap's desktop code at tag `cap-v0.6.3` (branch `loom`).
Owner decisions (10 Dec): build to the 29 Nov scope. CI runs locally through scripts. GitHub Actions is disabled on the fork: the workflow YAML is written and checked with `actionlint`, but never runs on GitHub. A local Docker MongoDB is available for integration runs.

Whoever builds this has not read the code. Every name, shape and rule they need is here. Where this spec changes an older doc, the change is marked **DECISION**, with the reason.

---

## 0. Summary of decisions

| # | Decision | Why |
|---|---|---|
| D1 | `loom-server/` lives **outside** the bun workspace. It is its own npm package with its own `package-lock.json`. | Root `package.json` `workspaces` is `["apps/*","packages/*","infra"]`, so `loom-server/` is already outside it. Keep it that way: Render's Node runtime builds with npm, Cap's lockfile and Turbo graph stay untouched, and root `bun install` never resolves our dependencies. Root `tsconfig.json` (`tsc-rs -b`) does not reference it either. |
| D2 | Do **not** add a `biome.json` inside `loom-server/`. Format and lint with the root `biome.json` (tabs, double quotes, recommended rules). | `AGENTS.md` forbids local overrides. Cap's `.github/workflows/ci.yml:235` runs `biome ci .` from the repo root, so our files must already pass it. Checked: Biome 2.2.0 run from a subfolder picks up the parent `biome.json` and skips `package-lock.json` (a protected file). |
| D3 | A video's public ID **is** its watch ID: 16 characters of base64url from 12 random bytes (`crypto.randomBytes(12).toString("base64url")`). It appears in `/v/<id>`, in `/api/videos/<id>` and as `id` in all JSON. The Mongo `_id` of a video never leaves the server. | One ID everywhere. It is not the YouTube ID (scope requirement 5), and nobody can guess it (96 bits). |
| D4 | Comments get `timeSec` (integer seconds or `null`), `parentId` (one level of replies), `editedAt` and `PATCH /api/comments/:id`. `timeSec: null` is allowed for top-level comments ("general" comments, for example from the desktop later). Replies must have `timeSec: null`; they take their time from the parent. | The scope wants pinned comments, threads and edits. The column must stay nullable so a future desktop "add comment" does not need a player. The watch page always sends a time for top-level comments. |
| D5 | `GET /api/videos/:id/comments` returns a **flat** list, oldest first (`createdAt` ascending). Clients group replies under their parent and sort top-level comments by `timeSec`. | Satisfies SV-20 ("list oldest first") as written and keeps one simple server contract for both the Rust and the JS client. |
| D6 | Watch-page session: an opaque random 32-byte token in an HttpOnly cookie. The DB stores only its SHA-256 hash (`web_sessions` collection, TTL index). The session lasts 30 days, fixed, with no sliding expiry. **No new `SESSION_SECRET`.** `STATE_SIGNING_SECRET` is reused for every HMAC (OAuth state, list cursors), each use with its own derived key (HKDF, a different `info` per purpose). The cookie needs no signature, because its value is a random token checked against the DB. | No new setup for the owner. The "session secret" in the scope's Render step is `STATE_SIGNING_SECRET`. A DB-backed token can be revoked (sign-out, disabled user) and follows the same pattern as API keys. In `render.yaml`, `STATE_SIGNING_SECRET` uses `generateValue: true`, so nobody has to paste it. |
| D7 | Desktop and web sign-in both use the same Google **Web** client and the same `/auth/google/callback`. The signed `state` carries `k: "desktop"` or `k: "web"`. The desktop's `platform=web` query value is **not** the web-session switch. Web sign-in starts at `/auth/web/start`. | `apps/desktop-gpui/src/auth.rs:165-175` (`sign_in_request_url`) sends `platform=web` in debug builds and for any non-default server (`should_use_local_server_session`, `auth.rs:674`). Using `platform` as the switch would break desktop sign-in in development. |
| D8 | The OAuth `state` is HMAC-signed **and** single-use: a nonce row in `oauth_states` (TTL 10 min) is consumed with `findOneAndDelete`. The same nonce goes to Google as `nonce` and is checked in the ID token. | SI-08 (replay refused) cannot rest on Google's code being single-use, because the fake Google might not enforce that. |
| D9 | Search uses a case-insensitive, regex-escaped substring match on `title` OR `transcript`. `q` may be at most 100 code points after trimming, otherwise 400. The query has `maxTimeMS: 1500`, and a timeout returns 503. **No text index.** | SV-16 wants "contains invoice". `$text` cannot match substrings and stems English only (bad for Hindi). The data set is tiny: 2–3 people, roughly 10 MB of transcripts a year. Removing the text index is a change from 02. |
| D10 | Transcripts: `POST /api/videos` accepts **either** `transcript` (plain text) **or** `transcriptSegments` (`[{startSec,endSec,text}]`), not both. When segments are sent, the server builds the search text by joining the segment texts with `\n`. The 200,000 code-point cap applies to that text. | The scope requires click-to-seek on transcript lines, so the times must reach the server. Sending only segments keeps the body small, but JSON overhead (about 50 bytes a segment) plus 3-byte UTF-8 text can pass 1 MiB inside the published limits, so `POST /api/videos` alone accepts bodies up to 4 MiB (`VIDEO_BODY_LIMIT`, DECISIONS D60); every other route keeps 1 MiB. **Cross-spec impact (W13):** the desktop should send `transcriptSegments` built from Cap's `CaptionSegment { start, end, text }` (`crates/project/src/configuration.rs:2667`), **in the exported video's timeline**, not in source time (`CaptionsData.source_timed`, `configuration.rs:2814`). |
| D11 | Rate limiting is our own fixed-window limiter in memory (one Render instance). The limit is 120 requests per 60 s per principal: API key, web session, or client IP when there is no principal. It runs **after** auth. `/healthz` and `/static/*` are exempt. | The behaviour is deterministic for SV-21 and API-15, and it avoids hook-order quirks in `@fastify/rate-limit`. |
| D12 | The Playwright config sits at `loom-server/playwright.config.ts` (`testDir: "e2e"`), not at `e2e/playwright.config.ts`. | Doc 06 tells you to run `cd loom-server && npx playwright test signin api`, and that only works when the config file is at the package root. Everything else follows the 06 tree. |
| D13 | Build the Playwright harness (fake Google, seed, server spawn, fake YouTube) in **W4b**, because the watch page cannot be checked without a browser. W18 then adds the SI and API suites on top of it. | Without this, W4b cannot be done. |
| D14 | A desktop sign-in callback **also** sets the web-session cookie in that browser. | A recorder who signs in on the desktop and then clicks Open on the Recordings page lands straight on the video. It costs little and leaks nothing. |
| D15 | Package manager npm, Node 22. `loom-server/.nvmrc` contains `22`, `engines.node` is `">=22.12 <23"`, and `render.yaml` sets `NODE_VERSION=22`. | Vitest 5 needs Node ≥ 22.12. **The shell on the build Mac defaults to Node v20.19.5 until you run `nvm use 22`.** Every script must run `nvm use 22` first. |

---

## 1. Conventions that apply to `loom-server/` (from Cap's `AGENTS.md`)

- **Formatting:** tab indentation and double quotes in every `.ts`, `.js`, `.json` and `.css` file, `package.json` included. npm keeps the tab indentation of `package.json` when it rewrites it. Run `npm run lint` (= `biome ci .`) and `npm run format` (= `biome check --write .`) from `loom-server/`. They use the root config. Do not create `loom-server/biome.json`.
- **No code comments** except where they record hard-won, non-obvious context (AGENTS.md "Zero-tolerance rules"). No JSDoc that only repeats a signature. No TODOs.
- **No `any`, no `@ts-ignore`.** Use `unknown` and narrow it.
- **File names:** kebab-case (AGENTS.md "Naming"). The exceptions are the three names fixed by doc 06: `e2e/fixtures/fakeGoogle.ts`, `e2e/fixtures/loopbackCatcher.ts` and `e2e/fixtures/seed.ts`.
- **Commits:** the PROGRESS convention is `<task ID>: <summary>` (for example `W4b: watch page`). The brief's kickoff prompt takes precedence over Cap's conventional-commit prefixes. No attribution trailers (AGENTS.md).
- **Docker:** AGENTS.md says "Never start additional dev servers / Docker services". The owner's 10 Dec decision allows **only** the test MongoDB in `loom-server/docker-compose.test.yml`. Its compose project is `loom-server-test`, it binds port 27018 on 127.0.0.1 only, it stores data on tmpfs, and it is always taken down with `down -v`. Never touch Cap's `docker-compose.yml`.
- **Secrets:** nothing reads `loom-server/.env` except `npm run dev` (`node --env-file=.env`). Tests build their own config and never load `.env`. Never print env values.
- Add to the root `.gitignore`: nothing for the server, since `.env` and `dist` already match. Flag for W6: the root `.env.loom` is **not** gitignored today.

---

## 2. Tech stack and exact packages

`loom-server/package.json` (tab indentation):

```json
{
	"name": "cosmoxyn-loom-server",
	"version": "0.1.0",
	"private": true,
	"type": "module",
	"license": "AGPL-3.0-only",
	"engines": { "node": ">=22.12 <23" },
	"scripts": {
		"dev": "node --env-file=.env --watch --import tsx src/index.ts",
		"build": "tsc -p tsconfig.build.json && tsc -p web/tsconfig.json",
		"build:web": "tsc -p web/tsconfig.json",
		"start": "node dist/index.js",
		"typecheck": "tsc -p tsconfig.json --noEmit && tsc -p web/tsconfig.json --noEmit",
		"lint": "biome ci .",
		"format": "biome check --write .",
		"pretest": "npm run build:web",
		"test": "vitest run",
		"test:watch": "vitest",
		"test:docker": "bash scripts/test-docker.sh",
		"test:e2e": "npm run build && playwright test",
		"ci": "bash scripts/ci.sh"
	},
	"dependencies": {
		"@fastify/cookie": "^11.1.5",
		"fastify": "^5.12.8",
		"jose": "^6.3.1",
		"mongodb": "^7.10.0",
		"zod": "^4.6.7"
	},
	"devDependencies": {
		"@biomejs/biome": "2.2.0",
		"@playwright/test": "^1.65.2",
		"@types/node": "^22.20.7",
		"@types/youtube": "^0.3.0",
		"mongodb-memory-server": "^12.0.0",
		"pino-pretty": "^13.2.0",
		"tsx": "^4.23.15",
		"typescript": "~5.9.3",
		"vitest": "^5.1.2"
	},
	"config": {
		"mongodbMemoryServer": { "version": "8.0.4" }
	}
}
```

Notes:
- Versions are the npm `latest` on 10 Dec 2026, checked with `npm view`. Commit `package-lock.json`.
- `typescript` is pinned to `~5.9.3` on purpose. `latest` is 7.0.2, the native port, and its tooling has changed. The root uses `^5.8.3`.
- `@biomejs/biome` is pinned to `2.2.0` so it matches the root and formats identically.
- `mongodb-memory-server` downloads a `mongod` binary of about 100 MB into `~/.cache/mongodb-binaries` on its first run or install. `render.yaml` sets `MONGOMS_DISABLE_POSTINSTALL=1` so Render never downloads it. The MongoDB major version is 8.0, which matches Atlas M0 and the Docker image `mongo:8.0`.
- No `dotenv` (Node 22 has `--env-file`), no `@fastify/helmet` (the security headers are 20 lines in `src/security/headers.ts`), no `@fastify/rate-limit` (D11), no `@fastify/static` (only a few whitelisted files are served).
- zod v4 API: `z.object` strips unknown keys by default, custom messages use `{ error: "..." }`, and `safeParse(...).error.issues[0].path` names the field.
- mongodb driver v7: `findOneAndUpdate` and `findOneAndDelete` return the document (or `null`), not `{ value }`.
- Fastify v5: async hooks, `reply.code(n).send(x)`, `request.routeOptions.url`.

`tsconfig.json` (type-check for src, test, e2e and the config files):
```json
{
	"compilerOptions": {
		"target": "ES2023",
		"module": "NodeNext",
		"moduleResolution": "NodeNext",
		"strict": true,
		"noUncheckedIndexedAccess": true,
		"exactOptionalPropertyTypes": false,
		"verbatimModuleSyntax": true,
		"skipLibCheck": true,
		"types": ["node"],
		"noEmit": true
	},
	"include": ["src", "test", "e2e", "vitest.config.ts", "playwright.config.ts"]
}
```
`tsconfig.build.json` extends it with `"noEmit": false, "rootDir": "src", "outDir": "dist", "include": ["src"]`. Relative imports use `.js` extensions (NodeNext).

`web/tsconfig.json` (browser code, no bundler, native ES modules):
```json
{
	"compilerOptions": {
		"target": "ES2022",
		"module": "ES2022",
		"moduleResolution": "Bundler",
		"lib": ["ES2022", "DOM", "DOM.Iterable"],
		"types": ["youtube"],
		"strict": true,
		"noUncheckedIndexedAccess": true,
		"rootDir": ".",
		"outDir": "../public/js",
		"skipLibCheck": true
	},
	"include": ["*.ts"],
	"exclude": ["*.test.ts"]
}
```
The browser modules import each other as `./format.js`, and so on.

---

## 3. Folder layout

```
loom-server/
├─ package.json  package-lock.json  tsconfig.json  tsconfig.build.json
├─ vitest.config.ts  playwright.config.ts
├─ .nvmrc                       "22"
├─ .env.example                 placeholders only (section 4)
├─ .gitignore                   dist/ public/js/ playwright-report/ test-results/ e2e/.state.json e2e/.server.log .env
├─ README.md                    local dev, tests, Render + Atlas + Google deploy steps
├─ docker-compose.test.yml      local MongoDB 8.0 for integration runs (section 13)
├─ scripts/
│  ├─ ci.sh                     the local CI for the server (section 14)
│  └─ test-docker.sh            up --wait → vitest + playwright against Docker Mongo → down -v
├─ contract/fixtures/           example JSON the desktop's Rust tests load (CT tests, section 15)
│  ├─ plan.json organizations.json me.json profile.json
│  ├─ video.json video-list.json comment-list.json
│  └─ error-unauthorized.json error-validation.json
├─ src/
│  ├─ index.ts                  loadConfig → connectMongo → buildApp → listen; ConfigError → stderr + exit(1)
│  ├─ app.ts                    buildApp(deps): Fastify instance, hooks, error and not-found handlers, routes
│  ├─ config.ts                 loadConfig(env): Config; class ConfigError
│  ├─ db.ts                     connectMongo(), collections(db), ensureIndexes(db), document types
│  ├─ clock.ts                  type Clock = { now(): Date }; systemClock
│  ├─ errors.ts                 class ApiError(status, code, message?, field?); errorHandler; notFoundHandler
│  ├─ log.ts                    loggerOptions(config, stream?) with serializers and redact
│  ├─ rate-limit.ts             createRateLimiter({ max: 120, windowMs: 60_000, clock })
│  ├─ text.ts                   codePointLength, escapeRegex, escapeHtml, jsonForScript, stripQuery
│  ├─ schemas.ts                zod request schemas + response schemas (also used by the CT tests)
│  ├─ serialize.ts              toVideoJson, toVideoDetailJson, toCommentJson, toUserJson
│  ├─ security/
│  │  ├─ crypto.ts              randomToken(bytes), sha256Hex, deriveKey(secret, purpose), hmac, safeEqual
│  │  ├─ state.ts               createState / verifyState (OAuth state)
│  │  ├─ cursor.ts              encodeCursor / decodeCursor (list paging)
│  │  └─ headers.ts             onSend hook: CSP, nosniff, frame, referrer, HSTS, cache
│  ├─ auth/
│  │  ├─ google.ts              buildGoogleAuthUrl(); interface GoogleClient; HttpGoogleClient (fetch + jose)
│  │  ├─ api-keys.ts            mintApiKey, hashApiKey, API_KEY_RE
│  │  ├─ sessions.ts            createWebSession, cookieName(config), cookieOptions(config)
│  │  └─ principal.ts           onRequest: resolvePrincipal; requireAuth; requireSameOrigin
│  ├─ routes/
│  │  ├─ health.ts              GET /healthz
│  │  ├─ signin.ts              /api/desktop/session/request, /auth/web/start, /auth/google/callback, /auth/web/signout
│  │  ├─ desktop.ts             /api/desktop/plan, /organizations, /user/profile(/image), /api/me, /api/auth/signout
│  │  ├─ videos.ts              /api/videos (POST, GET), /api/videos/:id (GET, PATCH, DELETE)
│  │  ├─ comments.ts            /api/videos/:id/comments (GET, POST), /api/comments/:id (PATCH, DELETE)
│  │  └─ watch.ts               GET / (home or sign-in, D144), /v/:id, /static/*, /robots.txt, /favicon.ico
│  └─ views/
│     ├─ layout.ts              page(title, body, { csp }) → string
│     ├─ auth-pages.ts          signInPage, notCompanyPage, cancelledPage, badLinkPage, disabledPage, googleErrorPage
│     ├─ watch-page.ts          watchPage(data), notFoundPage, signInPage, signOutForm
│     └─ home-page.ts           homePage(user, data), HOME_PAGE_SIZE (D144)
├─ web/                         browser TypeScript compiled to public/js/
│  ├─ tsconfig.json
│  ├─ watch.ts                  entry: reads #loom-data, wires player, markers, composer, comments, transcript, polling
│  ├─ home.ts                   entry for GET / signed in: tabs, debounced search, Load More, cards (D144)
│  ├─ library.ts                pure helpers for home.ts: thumbnailUrl, watchHref, listPath, homePath, commentLabel
│  ├─ banner.ts                 status banner shared by watch.ts and home.ts
│  ├─ player.ts                 loads the IFrame API, wraps YT.Player, maps errors
│  ├─ api.ts                    fetch wrapper: 90 s budget, "Waking the server…", 401 → "Sign in again"
│  ├─ comments.ts               render the list, threads, edit, delete, reply
│  ├─ transcript.ts             render the lines, click-to-seek, active-line highlight
│  ├─ format.ts                 formatTime(sec, durationSec), formatDate(iso)
│  └─ format.test.ts            Vitest unit tests (WP-14)
├─ public/
│  ├─ site.css                  shared styles (sign-in pages + watch page)
│  └─ js/                       build output (gitignored)
├─ test/                        Vitest (in-process, fastify.inject)
│  ├─ setup/global-mongo.ts     starts one MongoMemoryServer, or uses MONGODB_TEST_URI; provide("mongoUri")
│  ├─ helpers/app.ts            createTestApp({ clock?, configOverrides?, google? }) → { app, db, logs, close }
│  ├─ helpers/fake-google-client.ts   in-process GoogleClient with issue(claims) → code
│  ├─ helpers/signin.ts         signIn(app, fake, { email, hd, ... }) → { apiKey, userId, cookie }
│  ├─ helpers/factories.ts      videoBody(overrides), seed helpers
│  ├─ config.test.ts  health.test.ts  signin.test.ts  auth.test.ts  videos.test.ts
│  ├─ comments.test.ts  rate-limit.test.ts  logs.test.ts  watch.test.ts  contract.test.ts
└─ e2e/                         Playwright (real server process, real HTTP, Chromium)
   ├─ global-setup.ts           Mongo (MMS or MONGODB_TEST_URI) + fakeGoogle + server; writes e2e/.state.json
   ├─ global-teardown.ts
   ├─ fixtures/
   │  ├─ fakeGoogle.ts          OpenID provider: authorize page, /token, /certs (doc 06)
   │  ├─ loopbackCatcher.ts     stands in for the desktop's 127.0.0.1 listener (doc 06)
   │  ├─ seed.ts                resetDb, seedUser, seedApiKey, seedWebSession, seedVideo, seedComment (doc 06)
   │  ├─ server.ts              spawnServer(envOverrides) → { url, logs, stop, exited }
   │  ├─ fake-youtube.ts        FAKE_IFRAME_API_JS string + routeFakeYouTube(page)
   │  └─ harness.ts             test.extend fixtures: state, api (request with key), signedInPage
   ├─ signin.spec.ts            SI-01..SI-15
   ├─ api.spec.ts               API-01..API-18
   ├─ watch.spec.ts             WP-20..WP-35
   ├─ home.spec.ts              HP-01..HP-08 (D144)
   └─ links.spec.ts             LNK (W19; skipped unless LOOM_LINKS=1)
```

---

## 4. Configuration (`src/config.ts`)

`loadConfig(env: NodeJS.ProcessEnv): Config` is pure and throws `ConfigError` with a message that names the variable. `src/index.ts` catches the error, writes `Config error: <message>` to stderr and calls `process.exit(1)` (SV-02, SI-14). Every rule below is checked before the server listens.

| Variable | Required | Default | Rules | Secret |
|---|---|---|---|---|
| `NODE_ENV` | no | `development` | one of `production`, `development`, `test`; otherwise refuse | no |
| `PORT` | no | `8080` | integer 1–65535 (Render sets it) | no |
| `HOST` | no | `0.0.0.0` | | no |
| `MONGODB_URI` | **yes** | — | must start with `mongodb://` or `mongodb+srv://` | **yes** |
| `MONGODB_DB` | no | `loom` | `^[A-Za-z0-9_-]{1,38}$` | no |
| `PUBLIC_BASE_URL` | **yes**, unless `RENDER_EXTERNAL_URL` is set (then that value is used) | — | absolute URL with no path, trailing `/` removed; **must be `https:` when `NODE_ENV=production`** | no |
| `WORKSPACE_DOMAIN` | **yes** | — | lower-cased; `^[a-z0-9.-]+\.[a-z]{2,}$` | no |
| `GOOGLE_WEB_CLIENT_ID` | **yes** | — | non-empty | no |
| `GOOGLE_WEB_CLIENT_SECRET` | **yes** | — | non-empty | **yes** |
| `STATE_SIGNING_SECRET` | **yes** | — | base64 or base64url; decodes to **≥ 32 bytes**, otherwise refuse ("STATE_SIGNING_SECRET must be at least 32 random bytes, base64") | **yes** |
| `APP_LINK_SCHEME` | no | `cosmoxyn-loom` | `^[a-z][a-z0-9+.-]*$` | no |
| `LOG_LEVEL` | no | `info` (`warn` when `NODE_ENV=test`) | pino level | no |
| `ALLOW_FAKE_GOOGLE` | no | — | **if set to any non-empty value and `NODE_ENV !== "test"` → refuse**: `ALLOW_FAKE_GOOGLE is only allowed when NODE_ENV=test` (SI-14) | no |
| `GOOGLE_AUTH_URL` | no | `https://accounts.google.com/o/oauth2/v2/auth` | override allowed **only** when `NODE_ENV=test` and `ALLOW_FAKE_GOOGLE=1`, and only with an `http://127.0.0.1:` or `http://localhost:` URL; otherwise refuse, naming the variable | no |
| `GOOGLE_TOKEN_URL` | no | `https://oauth2.googleapis.com/token` | same rule | no |
| `GOOGLE_JWKS_URL` | no | `https://www.googleapis.com/oauth2/v3/certs` | same rule | no |
| `GOOGLE_ISSUER` | no | accepts `https://accounts.google.com` and `accounts.google.com` | same rule; an override replaces both | no |
| `LOOM_TEST_FIRST_REQUEST_DELAY_MS` | no | — | integer 0–120000; honoured **only** when `NODE_ENV=test`, otherwise refuse. Delays the first request after boot (SI-15 cold start). | no |
| `MONGOMS_DISABLE_POSTINSTALL` | Render only | — | not read by the server; stops `mongodb-memory-server` downloading during `npm ci` | no |

Missing variables produce `Missing required environment variable: <NAME>`. If several are missing, list them all, comma-separated, in one line.

Derived values: `cookieSecure = PUBLIC_BASE_URL.startsWith("https:")`, `redirectUri = PUBLIC_BASE_URL + "/auth/google/callback"`, `trustProxy = TRUST_PROXY_HOPS` (default 1: Render's proxy appends one `X-Forwarded-For` entry; only per-IP limiting uses it). `true` (trust every entry) only when `NODE_ENV=test` and `TRUST_PROXY_HOPS` is unset, for the Playwright harness (D53). A hop count is passed to Fastify as `(address, hop) => hop < n`, because Fastify 5.12 fails closed on a bare number (DECISIONS D59).

`.env.example`:
```
MONGODB_URI=mongodb+srv://loom:<password>@<cluster>.mongodb.net/?retryWrites=true&w=majority
MONGODB_DB=loom
PUBLIC_BASE_URL=http://localhost:8080
WORKSPACE_DOMAIN=cosmoxyn.com
GOOGLE_WEB_CLIENT_ID=<web client id>.apps.googleusercontent.com
GOOGLE_WEB_CLIENT_SECRET=<web client secret>
STATE_SIGNING_SECRET=<openssl rand -base64 32>
APP_LINK_SCHEME=cosmoxyn-loom
PORT=8080
```

### Secrets and key derivation (`src/security/crypto.ts`)
- `deriveKey(secret: Buffer, purpose: "state" | "cursor"): Buffer` = `crypto.hkdfSync("sha256", secret, Buffer.alloc(0), "cosmoxyn-loom/" + purpose + "/v1", 32)`.
- `hmac(key, data: string): string` = base64url of HMAC-SHA256. `safeEqual(a, b)` uses `crypto.timingSafeEqual` after a length check.
- `randomToken(bytes = 32): string` = `crypto.randomBytes(bytes).toString("base64url")`. For 32 bytes this gives 43 characters.
- `sha256Hex(s): string`.
- Rotating `STATE_SIGNING_SECRET` invalidates sign-ins in progress and existing list cursors only. API keys and web sessions keep working, because they are stored as plain SHA-256 hashes.

---

## 5. MongoDB (`src/db.ts`)

`connectMongo(config)` calls `new MongoClient(uri, { appName: "cosmoxyn-loom", serverSelectionTimeoutMS: 3000, connectTimeoutMS: 5000, maxPoolSize: 10 })`, then `await client.connect()`. **The server listens even when Mongo is unreachable at boot.** In that case it logs `mongo unavailable at boot`, `/healthz` returns 503, and a background loop retries `ensureIndexes` every 10 s until it succeeds. Any Mongo connectivity error in a request (`MongoServerSelectionError`, `MongoNetworkError`, `MongoNotConnectedError`, `PoolClearedError`, `MongoNetworkTimeoutError`) maps to 503 `{"error":"unavailable"}`.

### Collections and document types

```ts
interface UserDoc { _id: ObjectId; email: string; googleSub: string; name: string | null; pictureUrl: string | null;
  createdAt: Date; lastSeenAt: Date; disabled: boolean }
interface ApiKeyDoc { _id: ObjectId; userId: ObjectId; keyHash: string; deviceLabel: "desktop" | "web";
  createdAt: Date; lastUsedAt: Date | null; revokedAt: Date | null }
interface WebSessionDoc { _id: ObjectId; userId: ObjectId; tokenHash: string; createdAt: Date; expiresAt: Date;
  userAgent: string | null }
interface OAuthStateDoc { _id: string; kind: "desktop" | "web"; createdAt: Date; expiresAt: Date }
interface TranscriptSegment { startSec: number; endSec: number; text: string }
interface VideoDoc { _id: ObjectId; watchId: string; ownerId: ObjectId; youtubeVideoId: string; link: string;
  title: string; durationSec: number; channelId: string | null; channelTitle: string | null;
  transcript: string | null; transcriptSegments: TranscriptSegment[] | null; hasTranscript: boolean;
  commentCount: number; recordedAt: Date; createdAt: Date; updatedAt: Date; deletedAt: Date | null }
interface CommentDoc { _id: ObjectId; videoId: ObjectId; authorId: ObjectId; parentId: ObjectId | null;
  timeSec: number | null; body: string; createdAt: Date; editedAt: Date | null; deletedAt: Date | null }
```
Always write `deletedAt: null`, `revokedAt: null` and `editedAt: null` explicitly, so equality filters and indexes behave the same.

### Indexes, created at startup with `createIndexes` (idempotent)

| Collection | Index | Options |
|---|---|---|
| `users` | `{ email: 1 }` | unique |
| `users` | `{ googleSub: 1 }` | unique, `partialFilterExpression: { googleSub: { $type: "string" } }` |
| `api_keys` | `{ keyHash: 1 }` | unique |
| `api_keys` | `{ userId: 1 }` | |
| `web_sessions` | `{ tokenHash: 1 }` | unique |
| `web_sessions` | `{ userId: 1 }` | |
| `web_sessions` | `{ expiresAt: 1 }` | `expireAfterSeconds: 0` (TTL) |
| `oauth_states` | `{ expiresAt: 1 }` | `expireAfterSeconds: 0` (TTL) |
| `videos` | `{ youtubeVideoId: 1 }` | unique |
| `videos` | `{ watchId: 1 }` | unique |
| `videos` | `{ deletedAt: 1, createdAt: -1, _id: -1 }` | |
| `videos` | `{ ownerId: 1, deletedAt: 1, createdAt: -1, _id: -1 }` | |
| `comments` | `{ videoId: 1, createdAt: 1, _id: 1 }` | |

There is no text index (D9). The TTL monitor runs about once a minute, so every query on `web_sessions` and `oauth_states` **also** filters `expiresAt: { $gt: now }`.

Rules (from 02): transcripts are capped at 200,000 code points. Every list and get hides soft-deleted rows. `api_keys.lastUsedAt` is updated at most once a minute per key (fire-and-forget, errors logged). `users.lastSeenAt` is updated at each sign-in.

---

## 6. HTTP surface

### 6.1 Cross-cutting behaviour

- `Fastify({ logger: loggerOptions(config), bodyLimit: 1_048_576, trustProxy: trustProxyOption(config.trustProxy), return503OnClosing: true, genReqId: () => randomToken(8) })`; `POST /api/videos` sets its own `bodyLimit: 4 * 1_048_576` (D60). Register `@fastify/cookie` with no secret.
- **Characters** always means Unicode code points: `codePointLength(s) = [...s].length`. The desktop must cut text by `chars()` the same way.
- **Error shape (API-17):** every non-2xx JSON response is `{"error": "<code>"}`, optionally with `"message"` (plain English, safe to show) and `"field"` (dotted path). It never contains a stack, a file path, a Mongo message or the received input. The `401` body is exactly `{"error":"unauthorized"}` (API-01).

| Status | `error` | When |
|---|---|---|
| 400 | `invalid_request` | zod failure: `field` = first issue path joined with `.` (or `"body"` / `"query"`), `message` = our text |
| 400 | `invalid_json` | malformed JSON (`FST_ERR_CTP_INVALID_JSON_BODY`, `FST_ERR_CTP_EMPTY_JSON_BODY`, or a `SyntaxError` with status 400) |
| 400 | `invalid_content_type` | body sent with a non-JSON `Content-Type` (Fastify's 415 `FST_ERR_CTP_INVALID_MEDIA_TYPE` mapped to 400, because API-07 expects 413 or 400) |
| 400 | `invalid_cursor` | cursor bad, edited, expired or from another query |
| 401 | `unauthorized` | no or invalid credentials, revoked key, expired session, disabled user |
| 403 | `forbidden` | not the owner or author; cookie-authenticated unsafe method with a missing or foreign `Origin` |
| 404 | `not_found` | unknown or soft-deleted resource, malformed ID, unknown `/api/*` route |
| 409 | `conflict` | `youtubeVideoId` already belongs to another user (`message`: "This YouTube video is already shared by another teammate.") |
| 413 | `payload_too_large` | body over 1 MiB, or over 4 MiB on `POST /api/videos` (`FST_ERR_CTP_BODY_TOO_LARGE`) |
| 429 | `rate_limited` | 121st request in the window; headers `Retry-After: <s>`, `X-RateLimit-Limit: 120`, `X-RateLimit-Remaining: 0` |
| 503 | `unavailable` | Mongo unreachable, or search `maxTimeMS` exceeded |
| 500 | `internal` | anything else (logged with `err.name`, `err.code`, and a message truncated to 300 characters) |

- Non-`/api` routes (HTML) render HTML error pages with the same status codes.
- **Hook order:** `onRequest` (first-request delay in test, then `resolvePrincipal`) → route `preHandler` (`requireAuth`, `requireSameOrigin`, `rateLimit`) → handler → `onSend` (security headers).
- `/healthz` and `/static/*` skip `resolvePrincipal` and the rate limit.

### 6.2 Principal resolution (`src/auth/principal.ts`)

```
resolvePrincipal(request):
  authz = request.headers.authorization
  if authz !== undefined:
     m = /^Bearer (loom_[A-Za-z0-9_-]{43})$/.exec(authz)      // exact: one space, case-sensitive "Bearer"
     if !m: principal = { kind: "invalid" }; return            // never fall back to the cookie
     key = api_keys.findOne({ keyHash: sha256Hex(m[1]), revokedAt: null })
     user = key && users.findOne({ _id: key.userId, disabled: false })
     principal = user ? { kind: "apiKey", user, keyId: key._id } : { kind: "invalid" }
     maybe update key.lastUsedAt (if null or older than 60 s), without awaiting
  else:
     token = request.cookies[cookieName(config)]
     if token matches /^[A-Za-z0-9_-]{43}$/:
        s = web_sessions.findOne({ tokenHash: sha256Hex(token), expiresAt: { $gt: now } })
        user = s && users.findOne({ _id: s.userId, disabled: false })
        principal = user ? { kind: "session", user, sessionId: s._id } : { kind: "anonymous" }
     else principal = { kind: "anonymous" }
```
- `requireAuth`: a principal that is not `apiKey` or `session` gets 401 `{"error":"unauthorized"}`.
- `requireSameOrigin` (cookie principals on POST, PATCH and DELETE only): the `Origin` header must equal `new URL(PUBLIC_BASE_URL).origin`; otherwise 403. Bearer principals skip it, because the desktop sends no `Origin`. There are **no CORS headers anywhere**, so cross-origin `fetch` with JSON is blocked by the browser preflight.
- API key format: `"loom_" + randomToken(32)` (48 characters). The prefix lets secret scanners spot leaked keys.
- **API-02 note:** Node's HTTP parser strips trailing whitespace (RFC 9110 OWS) from header values, so a key followed by spaces or a tab can never reach our code. A raw `\n` ends the header line. The test therefore checks embedded junk instead: `Bearer  <key>` (two spaces), `Bearer <key>x`, `Bearer <key> <key>`, `Bearer <key>%0A` and `bearer <key>`. All must give 401. The Rust client (`reqwest::bearer_auth`, `auth.rs:416`) never sends whitespace.

### 6.3 Endpoint reference

"Key" means `Authorization: Bearer <api_key>`. "Cookie" means a web session. "Either" means both are accepted (Bearer wins when present). Times are ISO-8601 UTC strings. `UserJson` is `{ "id": "<24-hex>", "email": "...", "name": "..."|null, "pictureUrl": "..."|null }`.

#### Health
| Method + path | Auth | Response |
|---|---|---|
| `GET /healthz` (HEAD is added automatically) | none, no rate limit | `200 {"ok":true}` when `db.command({ ping: 1 })` succeeds within 2 s (`Promise.race` with a timer). Otherwise `503 {"ok":false}`. `Cache-Control: no-store`. The body is exactly that, with no version string (SV-01, API-18). |

#### Sign-in (HTML or redirects; `Cache-Control: no-store`, `Referrer-Policy: no-referrer`)

**`GET /api/desktop/session/request?type=api_key&port=<port>&platform=desktop|web[&state=<s>]`** (auth none)
1. `type`: absent or `api_key`; anything else gives 400 HTML (`badLinkPage`).
2. `port`: absent means deep-link mode. If present it must match `^\d{1,5}$` and be within 1024–65535. `0`, `70000`, `abc` and empty all give 400 HTML "This sign-in link is broken. Start sign-in again from the app." with no redirect (SI-03).
3. `platform`: absent, `desktop` or `web`; anything else gives 400. It is stored only as `deviceLabel`.
   - **(D141)** `state`: optional, the desktop's per-attempt value. If present it must match `^[A-Za-z0-9_-]{16,128}$`; empty, shorter, longer, any other character or a repeated `state` gives the same 400 "broken link" page with no redirect and no nonce stored. Absent means the old behaviour, unchanged.
4. `nonce = randomToken(16)`. Insert `oauth_states { _id: nonce, kind: "desktop", createdAt: now, expiresAt: now + 10 min }`.
5. `state = createState({ n: nonce, k: "desktop", p: port | null, d: platform ?? "desktop", x: null, iat: unixSeconds })`, plus `s: <desktop state>` only when the request had one (D141; `s` is optional in the payload schema, so states without it still verify).
6. `302 Location: buildGoogleAuthUrl({ state, nonce })` =
   `GOOGLE_AUTH_URL?client_id=<GOOGLE_WEB_CLIENT_ID>&redirect_uri=<PUBLIC_BASE_URL>/auth/google/callback&response_type=code&scope=openid%20email%20profile&hd=<WORKSPACE_DOMAIN>&state=<state>&nonce=<nonce>&prompt=select_account&access_type=online` (SV-03).

**`GET /auth/web/start?next=<path>`** (auth none). The same flow with `k: "web"`. `x = validNext(next)`, where `validNext` accepts only `^/v/[A-Za-z0-9_-]{16}(\?t=\d{1,5})?$` and returns `"/"` otherwise. This stops open redirects such as `//evil.com` and `https://evil.com` (WP-04). **(D144)** It also accepts the home page: exactly `/`, `/?tab=team`, or `/?tab=team&q=<v>` where `<v>` is one or more unreserved characters (`A-Za-z0-9_.!~*'()-`) or upper-case `%XX` escapes that decode as UTF-8 (`^/(?:\?tab=team(?:&q=(?:[A-Za-z0-9_.!~*'()-]|%[0-9A-F]{2})+)?)?$`). Any `next` over 200 characters, another parameter, another order, a fragment, `+`, a space or a lower-case escape gives `/`.

**State format (`src/security/state.ts`):** `"v1." + b64url(JSON(payload)) + "." + hmac(deriveKey(secret,"state"), "v1." + b64url(JSON(payload)))`. `verifyState(raw, now)` returns `{ ok: true, payload }`, `{ ok: false, reason: "malformed" | "bad_signature" | "expired" }`. A state is expired when `now - iat > 600 s` or when `iat > now + 60 s`.

**`GET /auth/google/callback?code=…&state=…` or `?error=…&state=…`** (auth none)
1. `verifyState`. On failure return 400 `badLinkPage` ("This sign-in link expired or was already used. Start sign-in again from the app.") and create no key (SV-07, SI-09).
2. `oauth_states.findOneAndDelete({ _id: payload.n, expiresAt: { $gt: now } })`. If it returns `null`, return the same 400 (replay, SI-08).
3. If `error` is present: `access_denied` gives 200 `cancelledPage` "Sign-in cancelled" with a **Try again** link. For desktop the link rebuilds `/api/desktop/session/request?type=api_key[&port=p]&platform=d[&state=s]`; for web it is `/auth/web/start?next=x` (SI-07). Any other `error` gives 400 `googleErrorPage`.
4. `identity = await google.exchangeCode(code)`. On a network, HTTP or verification failure return 502 `googleErrorPage` "Google sign-in failed. Try again." **HttpGoogleClient** POSTs `application/x-www-form-urlencoded` `{code, client_id, client_secret, redirect_uri, grant_type: "authorization_code"}` to `GOOGLE_TOKEN_URL` with `AbortSignal.timeout(10_000)`. It reads `id_token` and checks it with `jose.jwtVerify(idToken, createRemoteJWKSet(new URL(GOOGLE_JWKS_URL)), { issuer, audience: GOOGLE_WEB_CLIENT_ID, algorithms: ["RS256"], clockTolerance: 60 })`. It returns `{ sub, email, emailVerified, hd, name, picture, nonce }`. **It never logs or returns the access or ID token.**
5. If `identity.nonce !== payload.n`, return 400 `badLinkPage`.
6. If `identity.emailVerified !== true` or `(identity.hd ?? "").toLowerCase() !== WORKSPACE_DOMAIN`, return 403 `notCompanyPage`. Its `<h1>` is "Use your company account" and its text is "Use your cosmoxyn.com account. Personal Gmail accounts can't use Cosmoxyn Loom." The page contains both strings, so SV-06 and SI-04 both match. **The `hd` claim decides; the email text does not** (SI-05). No user, key or session is created.
7. Upsert the user by `email.toLowerCase()` (SI-13): `$set { googleSub, name, pictureUrl, lastSeenAt: now }`, `$setOnInsert { email, createdAt: now, disabled: false }`, `upsert: true`, `returnDocument: "after"`. If two concurrent first sign-ins race, catch E11000 and retry once with `findOne`. **Amended (D61):** first look the user up by `googleSub` and `$set { email, name, pictureUrl, lastSeenAt }` (a renamed Workspace account keeps its user); only when no user has that `sub` upsert by email as above. If the new email already belongs to another user, the retry also hits E11000 and the callback answers 409 with the "Account needs attention" page (no key, no session).
8. If `user.disabled`, return 403 `disabledPage` "Your account is disabled. Ask your admin." with no key and no session (SI-12).
9. Create a web session (both kinds, D14): `token = randomToken(32)`; insert `web_sessions { userId, tokenHash: sha256Hex(token), createdAt: now, expiresAt: now + 30 days, userAgent: first 200 characters of the UA or null }`; set the cookie (section 6.4).
10. If `kind === "desktop"`: `apiKey = mintApiKey()`; insert `api_keys { userId, keyHash, deviceLabel: payload.d, createdAt: now, lastUsedAt: null, revokedAt: null }`. Then:
    - port present: `302 Location: http://127.0.0.1:<port>/?type=api_key&api_key=<apiKey>&user_id=<userIdHex>[&state=<s>]` (SV-04, SI-01). The parameter order is exactly this; the desktop parses it with `parse_auth_params`, `auth.rs:693`.
    - port absent: `302 Location: <APP_LINK_SCHEME>://signin?api_key=<apiKey>&user_id=<userIdHex>[&state=<s>]` (SV-05, SI-02).
    - `&state=<s>` is appended, last, only when the signed state carries `s` (D141). The desktop refuses a callback whose `state` does not match the one it sent.
11. If `kind === "web"`: `302 Location: <payload.x>`.

**`POST /auth/web/signout`** (cookie; same-origin check on **every** request, signed in or not: a wrong or missing `Origin` gives 403 and no `Set-Cookie`, D64). Deletes the session row, clears the cookie (`Max-Age=0`) and responds `303 Location: /`.

#### 6.4 Web session cookie
- Name: `__Host-loom_session` when `cookieSecure` is true, otherwise `loom_session` (in tests and local http).
- Attributes: `HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000`, plus `Secure` when `cookieSecure`. **No `Domain` attribute** (host-only).
- `SameSite=Lax` is required. With `Strict`, the first click from Slack (a cross-site top-level navigation) would arrive without the cookie and show the sign-in page every time.
- "cosmoxyn.com only" applies to the **account** (the `hd` check), not to the cookie domain: the server is on `onrender.com`.

#### Desktop compatibility (auth: Key)
| Method + path | Response |
|---|---|
| `GET /api/desktop/plan` | `200 {"upgraded":true}` (`auth.rs:464-470` reads only `upgraded`) (SV-10) |
| `GET /api/desktop/organizations` | `200 []` (SV-10) |
| `GET /api/desktop/user/profile` | `200 {"name": "...", "email": "...", "imageUrl": null}`. The field names are camelCase because Cap's `UserProfile` is `#[serde(rename_all = "camelCase")]` (`settings_window.rs:602-608`). `imageUrl` is always `null` in v1. |
| `GET /api/desktop/user/profile/image` | `404 {"error":"not_found"}` in v1. The desktop falls back to initials (`settings_window.rs:666-700`). No image proxy. |
| `GET /api/me` (Either) | `200 UserJson` |
| `POST /api/auth/signout` (Key only) | sets `revokedAt = now` on this key, `204`. The next request with it gets 401 (SV-11, API-16). Cap's `auth::sign_out` (`auth.rs:242`) does not call the server today; W8 adds the call. |

#### Videos (auth: Either)

`VideoJson` (list item and create response):
```json
{
	"id": "Q2xk3_9aZtLm0PqR",
	"watchUrl": "https://cosmoxyn-loom-api.onrender.com/v/Q2xk3_9aZtLm0PqR",
	"youtubeVideoId": "dQw4w9WgXcQ",
	"title": "Invoice flow walkthrough",
	"durationSec": 312,
	"channelId": "UCxxxxxxxxxxxxxxxxxxxxxx",
	"channelTitle": "Ana Rao",
	"owner": { "id": "665f1c2e9b1e8a3f4c2d1a07", "email": "ana@cosmoxyn.com", "name": "Ana Rao", "pictureUrl": null },
	"isOwner": true,
	"hasTranscript": true,
	"commentCount": 3,
	"recordedAt": "2026-12-10T09:12:00.000Z",
	"createdAt": "2026-12-10T09:20:11.000Z",
	"updatedAt": "2026-12-10T09:20:11.000Z"
}
```
`VideoDetailJson` is `VideoJson` plus `"transcript": string | null` and `"transcriptSegments": [{ "startSec": 1.2, "endSec": 4.8, "text": "..." }] | null`. The YouTube URL (`link`) is stored but **never returned**. The desktop has its own copy, and the scope says Copy link always gives `watchUrl`. Desktop Team videos opens `watchUrl + "?t=" + timeSec` to land on a comment.

**`POST /api/videos`.** Request (unknown keys are stripped):
| Field | Type | Rule (error `field` on failure) |
|---|---|---|
| `youtubeVideoId` | string | `^[A-Za-z0-9_-]{11}$` (API-05) |
| `link` | string | an `https://` URL on `youtu.be/<id>`, `www.youtube.com/watch?v=<id>`, `youtube.com/watch?v=<id>` or `m.youtube.com/watch?v=<id>`, whose `<id>` equals `youtubeVideoId`; anything else gives 400 `field: "link"` (SV-14, API-05) |
| `title` | string | `1 ≤ codePointLength(title.trim())` and `codePointLength(title) ≤ 200`. Stored **exactly as sent**, without trimming (FE-11, API-03, API-04). |
| `durationSec` | number | finite, 0–43200; stored as `Math.round` |
| `channelId` | string? | ≤ 64 code points |
| `channelTitle` | string? | ≤ 200 code points |
| `recordedAt` | string? | ISO-8601, parseable, ≤ now + 24 h; default `now` |
| `transcript` | string? | ≤ 200,000 code points (API-06). An empty string is stored as `null`. |
| `transcriptSegments` | array? | ≤ 20,000 items; each `{startSec, endSec}` finite with `0 ≤ startSec ≤ endSec ≤ 43200` and `text` ≤ 2,000 code points. The server sorts by `startSec`, drops items whose text is blank after trimming, and rounds times to 2 decimals. The joined text must be ≤ 200,000, otherwise 400 `field: "transcriptSegments"`. |
| (both transcript fields) | | 400 `field: "transcript"`, message "Send transcript or transcriptSegments, not both" (D10) |

Logic (API-08 and API-09 safe, with no transactions):
```
existing = videos.findOne({ youtubeVideoId })
if existing:
  if !existing.ownerId.equals(me) → 409 conflict                       (API-08)
  if existing.deletedAt → $set body fields + deletedAt: null + updatedAt → 200 VideoJson  (revive)
  else → 200 VideoJson(existing), unchanged                            (SV-13, DSK-15)
else:
  for attempt in 1..3:
    try insertOne({ ...fields, watchId: randomToken(12), commentCount: 0, createdAt: now, updatedAt: now, deletedAt: null })
        → 201 VideoJson                                                 (SV-12)
    catch E11000:
      if keyPattern.watchId → retry with a new watchId
      if keyPattern.youtubeVideoId → re-run the "existing" branch above (10 parallel creates: one 201, nine 200)
```

**`GET /api/videos?q=&owner=me&cursor=&limit=`**
- `q`: trimmed. Empty means no filter. More than 100 code points gives 400 `field: "q"` (API-12, D9).
- `owner`: absent or exactly `me`; otherwise 400.
- `limit`: integer 1–50, default 50.
- Filter: `{ deletedAt: null, [ownerId: me], [$or: [{ title: { $regex: escapeRegex(q), $options: "i" } }, { transcript: { $regex: escapeRegex(q), $options: "i" } }]], [cursor clause] }`.
- Sort `{ createdAt: -1, _id: -1 }`. Projection excludes `transcript` and `transcriptSegments`. Fetch `limit + 1` rows, so exactly 50 rows means no cursor (API-10). Use `.maxTimeMS(1500)`; if it times out return 503 `unavailable`.
- Owners are loaded in one `users.find({ _id: { $in } })`.
- Response: `200 { "items": VideoJson[], "nextCursor": string | null }` (SV-15: 120 records give 50 + cursor, 50 + cursor, then 20 + null).
- **Cursor** (`src/security/cursor.ts`): `b64url(JSON({ t: lastCreatedAtMs, i: lastIdHex, f: fingerprint })) + "." + hmac(deriveKey(secret,"cursor"), thatString)`. `fingerprint = sha256Hex(JSON([q, owner === "me" ? userIdHex : null, limit])).slice(0, 16)`. Decoding fails with 400 `invalid_cursor` on a bad format, a bad signature or a fingerprint mismatch (API-11). Cursor clause: `{ $or: [{ createdAt: { $lt: t } }, { createdAt: t, _id: { $lt: i } }] }`.

**`GET /api/videos/:id`** → `200 VideoDetailJson`. Returns 404 when `:id` does not match `^[A-Za-z0-9_-]{16}$`, does not exist, or is soft-deleted (API-13).
**`PATCH /api/videos/:id`** body `{ "title": string }` (same rule as create) → `200 VideoJson`, with `updatedAt` bumped. The order of checks is 404 (missing or deleted), then 403 (not the owner, SV-18, SEC-05), then 400.
**`DELETE /api/videos/:id`** → owner only: `$set { deletedAt: now, updatedAt: now }` → `204`. Not the owner gives 403. Already deleted or missing gives 404 (SV-19). The YouTube video and the comments stay in the DB, hidden.

#### Comments (auth: Either)

`CommentJson`:
```json
{
	"id": "665f1d009b1e8a3f4c2d1a10",
	"videoId": "Q2xk3_9aZtLm0PqR",
	"parentId": null,
	"timeSec": 134,
	"body": "This total looks wrong",
	"author": { "id": "665f1c2e9b1e8a3f4c2d1a07", "email": "ana@cosmoxyn.com", "name": "Ana Rao", "pictureUrl": null },
	"isAuthor": true,
	"createdAt": "2026-12-10T10:01:02.000Z",
	"editedAt": null,
	"deleted": false
}
```
A deleted top-level comment that still has live replies is returned as `{ ..., "body": "", "author": null, "isAuthor": false, "deleted": true }`. Other deleted comments are omitted.

**`GET /api/videos/:id/comments`** → `200 { "items": CommentJson[] }`. Flat, sorted `createdAt` ascending then `_id` ascending (D5, SV-20), at most 2,000 items, no paging in v1. When there are more, the list keeps the **newest** comments (D63): the 2,000 newest live comments are walked newest first, each reply brings its parent (live or a deleted placeholder) along, and the walk stops at the first comment that no longer fits, so a reply is never listed without its parent. The video must exist and not be deleted, otherwise 404.

**`POST /api/videos/:id/comments`.** Body `{ "body": string, "timeSec"?: integer | null, "parentId"?: string | null }`:
- `body`: trim both ends (inner newlines kept); `1 ≤ codePointLength ≤ 2000`, measured after trimming. Blank or only spaces gives 400 `field: "body"`. 2,000 gives 201 and 2,001 gives 400 (SV-20, API-14).
- `timeSec`: an integer ≥ 0, and `≤ durationSec + 1` when `durationSec > 0`, otherwise ≤ 43200. Non-integers and negatives give 400 `field: "timeSec"`.
- `parentId`: 24 hex characters, otherwise 400. It must be a live **top-level** comment on the same video, otherwise 404 (a reply to a reply, a deleted parent or another video's comment). A reply with a non-null `timeSec` gives 400 `field: "timeSec"` ("Replies use their parent's time").
- The video must be live, otherwise 404 (API-14).
- Insert, then `videos.updateOne({ _id }, { $inc: { commentCount: 1 } })`. Respond `201 CommentJson`.
- Optional `Idempotency-Key` header (D62): `^[A-Za-z0-9_-]{16,64}$`, otherwise 400. It is stored on the comment (never in JSON) with a unique partial index `{ authorId, idempotencyKey }`. A repeat with the same key from the same author and the same video, trimmed body, `timeSec` and `parentId` answers `201` with the first comment and does not insert or count again (also for parallel repeats, via E11000). The same key with a different request, or after that comment was deleted, gives 409 `conflict`. The watch page sends a fresh key with every POST and reuses it for its retries.

**`PATCH /api/comments/:id`** body `{ "body": string }` (same rule) → author only. Returns 404 (missing, deleted or bad ID), then 403 (not the author), then 400. Sets `body` and `editedAt = now`; responds `200 CommentJson`. `timeSec` and `parentId` cannot be changed.
**`DELETE /api/comments/:id`** → author only (403 otherwise, SV-20). Sets `deletedAt = now`, applies `$inc: { commentCount: -1 }` to the video, and responds `204`. Deleting a deleted comment gives 404. The video owner **cannot** delete other people's comments (scope: "edit or delete their own").

#### Watch page and static files (HTML)
| Method + path | Auth | Behaviour |
|---|---|---|
| `GET /?tab=mine\|team&q=<text>` | cookie optional | **(D144)** Signed out: `signInPage(next)` with the auth CSP, where `next` is `/`, `/?tab=team` or `/?tab=team&q=<encodeURIComponent(q)>` (`homeNext`; falls back to `/?tab=team` when it would fail `validNext`). Signed in: `homePage`. Header with the logo, the avatar (Google picture or initials), name, email and Sign Out. Tabs "My videos" (default, `owner=me`) and "Team videos" (all live videos, search box). `tab` other than `team` means My videos. `q` is used only on the team tab, is trimmed, and is ignored when it is not a single value or longer than 100 code points. The first page (24 videos, `HOME_PAGE_SIZE`) comes from the same `listVideos` as `GET /api/videos` and is embedded as `#loom-data` (`{ me, tab, q, pageSize, list: { items: VideoJson[], nextCursor } }`); `web/home.ts` renders the cards and calls `GET /api/videos?[owner=me&]limit=24[&q=][&cursor=]` with the cookie for tab changes, search (300 ms debounce, `history.replaceState` to `homePath`) and Load More. Headers: `HOME_PAGE_CSP` (section 6.5), `Referrer-Policy: strict-origin-when-cross-origin`, `Cache-Control: no-store`. |
| `GET /v/:id?t=<sec>` | cookie | **No valid session:** `200 signInPage(next="/v/<id>[?t=]")`. The page is identical for known, unknown and deleted IDs; it carries no title, owner or YouTube ID, and has `<meta property="og:title" content="Cosmoxyn Loom: sign in to watch">` for Slack unfurls (WP-01, WP-02). **Valid session, but the video is unknown or deleted:** `404 notFoundPage` "This video doesn't exist or was deleted." **Otherwise:** `200 watchPage` (section 7). `t` is used only when it is an integer 0–43200. |
| `GET /static/:file` and `/static/js/:file` | none, no rate limit | Serves only `site.css` and `js/*.js` files matching `^[a-z-]+\.js$`, read from `public/`. `Cache-Control: public, max-age=300`. Unknown files give 404. |
| `GET /dashboard` | none | `302 Location: /` (GAPS G08). The unmodified desktop account card opens `{server}/dashboard` (`settings_window.rs:2006-2010`, desktop-a 7.7). |
| `GET /robots.txt` | none | `User-agent: *\nDisallow: /` |
| `GET /favicon.ico` | none | `204` |

Every HTML response has `Cache-Control: no-store` and `X-Robots-Tag: noindex`. `/v/*` and `/` are rate-limited per session or IP.

### 6.5 Security headers (`src/security/headers.ts`, `onSend`)
- All responses: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`. When `cookieSecure`: `Strict-Transport-Security: max-age=15552000`.
- Sign-in pages (including `/` signed out) and error pages: `Content-Security-Policy: default-src 'none'; style-src 'self'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`.
- Home page (`/` signed in, D144): `Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' https://i.ytimg.com https://lh3.googleusercontent.com; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`. No `data:`: the initials avatar is text.
- Watch page: `Content-Security-Policy: default-src 'self'; script-src 'self' https://www.youtube.com; frame-src https://www.youtube.com https://www.youtube-nocookie.com; img-src 'self' data: https://i.ytimg.com https://lh3.googleusercontent.com; style-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`.
- **Referrer-Policy:** `no-referrer` on `/api/desktop/session/request`, `/auth/*` and the callback. **`strict-origin-when-cross-origin` on `/v/*`.** Never use `no-referrer` there: YouTube embeds without a referrer fail with player error 153.

### 6.6 Rate limit (`src/rate-limit.ts`)
`Map<string, { count: number; resetAt: number }>`. The bucket key is `key:<keyId>`, `session:<sessionId>` or `ip:<request.ip>`. The window starts at the first hit; when `now ≥ resetAt` the bucket is reset. The 121st hit returns 429 with `Retry-After: ceil((resetAt-now)/1000)`. A sweep timer (`unref()`) deletes expired buckets every 60 s. The clock is injected so Vitest can move time (SV-21). Playwright waits for real (API-15).

### 6.7 Logging and redaction (`src/log.ts`; SV-08, SV-22)
```ts
{
	level: config.logLevel,
	redact: { paths: ["req.headers.authorization", "req.headers.cookie", 'res.headers["set-cookie"]', "res.headers.location"], censor: "[redacted]" },
	serializers: {
		req: (req) => ({ method: req.method, url: stripQuery(req.url), id: req.id }),
		res: (res) => ({ statusCode: res.statusCode }),
		err: (err) => ({ type: err.name, code: err.code, message: String(err.message).slice(0, 300) }),
	},
}
```
`stripQuery` drops everything from `?` onwards, so `code`, `state`, `api_key` and `q` are never logged. Never log request or response bodies, tokens, `identity`, transcripts or comment text. `buildApp({ logStream })` accepts a writable stream so tests capture every line. `npm run dev` pipes through `pino-pretty`.

---

## 7. Watch page (W4b)

### 7.1 Server-rendered HTML (`src/views/watch-page.ts`)
All dynamic text goes through `escapeHtml`. Initial data is embedded as `<script type="application/json" id="loom-data">` followed by `jsonForScript(data)`, where `jsonForScript` is `JSON.stringify` with `<` → `<`, `>` → `>`, `&` → `&`, U+2028 → ` ` and U+2029 → ` `. The page loads `<link rel="stylesheet" href="/static/site.css">` and `<script type="module" src="/static/js/watch.js"></script>`. **No inline scripts or styles** (CSP).

`loom-data`:
```json
{
	"video": "VideoDetailJson",
	"comments": ["CommentJson"],
	"me": { "id": "…", "name": "…", "email": "…" },
	"startAt": 134
}
```
`startAt` is `null` when there is no `t`.

Layout: a header with the title, owner and date, and a Sign out form. On wide screens (≥ 1000 px) there are two columns. The left column holds the player (16:9), the markers bar, the comment composer and the player error box. The right column has tabs, **Comments** and **Transcript**. On narrow screens everything stacks.

Stable test hooks (`data-testid`, for Playwright): `video-title`, `video-owner`, `video-date`, `player`, `player-error`, `markers`, `marker` (with `data-time`), `composer`, `composer-time`, `composer-input`, `composer-submit`, `comments`, `comment` (with `data-comment-id`), `comment-time`, `comment-body`, `comment-edited`, `comment-reply`, `comment-edit`, `comment-delete`, `comment-delete-confirm`, `reply-input`, `edit-input`, `transcript`, `transcript-line` (with `data-time`), `transcript-empty`, `status-banner`, `signin-again`.

### 7.2 Browser modules (`web/*.ts`, compiled to `public/js/*.js`)
- **`player.ts`:** first sets `window.onYouTubeIframeAPIReady`, **then** appends `<script src="https://www.youtube.com/iframe_api">`; this order avoids the load race. It then creates `new YT.Player("player", { videoId, playerVars: { playsinline: 1, rel: 0, start: startAt ?? 0, origin: location.origin }, events: { onReady, onStateChange, onError } })` and exposes `getTime()` (`Math.floor(getCurrentTime())`), `seek(sec)` (`seekTo(sec, true)` then `playVideo()`), `pause()`, `duration()` (`getDuration() || video.durationSec`). Errors are shown in `player-error`:
  - `100` → "This video was removed from YouTube or is private."
  - `101` and `150` → "YouTube won't play this video here: the owner turned off embedding, or YouTube blocked it."
  - `153` → "YouTube refused to load the player here. Reload the page; if it keeps happening, tell your admin."
  - `2` and `5` → "YouTube can't play this video right now."
- **Markers bar:** one button per top-level comment with `timeSec !== null`, at `left: min(100, timeSec / duration * 100)%`. Comments in the same second share one marker, and its `aria-label` lists them all ("2 comments at 2:14"). Clicking a marker seeks there, switches to the Comments tab, scrolls to the first comment at that time and highlights it for 2 s.
- **Composer:** when the textarea gets focus or input, call `player.pause()`. The chip `composer-time` shows `formatTime(player.getTime(), player.duration())`, refreshed every 250 ms. Submitting (button or Ctrl/Cmd+Enter) POSTs `{ body, timeSec: player.getTime() }`. A counter shows `n/2000` and the input has `maxlength=2000`. On success, clear the textarea, insert the comment and re-render the markers.
- **`comments.ts`:** groups by `parentId`. Top-level comments are sorted by `(timeSec === null ? -1 : timeSec, createdAt)`; replies by `createdAt`. Each comment shows the name (or email), a clickable time chip (top-level only), a relative date (absolute in the `title`), the body as `textContent` with `white-space: pre-wrap`, and "(edited)" when `editedAt` is set.
  - Reply opens an inline `reply-input` and POSTs `{ body, parentId }`.
  - Edit and Delete appear only when `isAuthor`. Edit swaps the body for `edit-input` with Save and Cancel, and Save PATCHes. Delete is a two-step inline control (`comment-delete`, then `comment-delete-confirm`), not `window.confirm`.
  - Never use `innerHTML` with data.
- **`transcript.ts`:** with `transcriptSegments`, an `<ol>` of buttons "m:ss text". A click seeks to `Math.floor(startSec)`. While the video plays, the current line is highlighted every 500 ms. With only plain `transcript`, paragraphs that cannot be clicked. With neither, `transcript-empty` shows "No transcript for this video."
- **Polling:** every 30 s while `document.visibilityState === "visible"`, GET the comments and re-render. An open reply or edit box and its text are kept.
- **`api.ts`** (sleeping server, scope NFR "waiting state for up to 90 s"): every call has a 90 s total budget. If there is no response after 5 s, `status-banner` shows "Waking the server…". A network error or 503 is retried with backoff (2, 4, 8, 16 s, …) until the budget runs out, then the banner shows "Couldn't reach the server." with a Retry button. **Draft text is never lost.** A 401 shows "Your sign-in expired." with a `signin-again` link to `/auth/web/start?next=<current path>`. A 429 shows "Too many requests, try again in a minute." Requests are sent with `credentials: "same-origin"` and `Content-Type: application/json`. Render itself handles the first page load while the server is asleep: the browser simply waits.
- **`format.ts`:** `formatTime(sec, durationSec)` returns `h:mm:ss` when `max(sec, durationSec) >= 3600` and `m:ss` otherwise (**DECISION changed by GAPS G09**: the 29 Nov scope NFR says "h:mm:ss for videos over an hour", so the format is chosen per **video**, not per value; the desktop's `format_timestamp(secs, duration_secs)` uses the same rule). Every caller passes `video.durationSec`. `formatDate(iso)` uses `Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" })`.

---

## 8. `render.yaml` (repo root, per the 05 layout)

```yaml
services:
  - type: web
    name: cosmoxyn-loom-api
    runtime: node
    plan: free
    region: singapore
    branch: loom
    rootDir: loom-server
    buildCommand: npm ci --include=dev && npm run build && npm prune --omit=dev
    startCommand: node dist/index.js
    healthCheckPath: /healthz
    autoDeployTrigger: commit
    buildFilter:
      paths:
        - loom-server/**
    envVars:
      - key: NODE_VERSION
        value: "22"
      - key: NODE_ENV
        value: production
      - key: MONGOMS_DISABLE_POSTINSTALL
        value: "1"
      - key: MONGODB_URI
        sync: false
      - key: MONGODB_DB
        value: loom
      - key: PUBLIC_BASE_URL
        sync: false
      - key: WORKSPACE_DOMAIN
        value: cosmoxyn.com
      - key: GOOGLE_WEB_CLIENT_ID
        sync: false
      - key: GOOGLE_WEB_CLIENT_SECRET
        sync: false
      - key: STATE_SIGNING_SECRET
        generateValue: true
      - key: APP_LINK_SCHEME
        value: cosmoxyn-loom
```

Notes:
- `--include=dev` is required because `NODE_ENV=production` is also set during the build. Without it, `npm ci` skips TypeScript and the build fails.
- `generateValue: true` gives a random base64 256-bit secret, so the owner never makes or pastes one.
- `PUBLIC_BASE_URL` may be left empty, because the server falls back to Render's `RENDER_EXTERNAL_URL`. Set it if a custom domain is added.
- If Render rejects `autoDeployTrigger` (older blueprint schema), use `autoDeploy: true`.
- Check the file with Render's blueprint validator in the dashboard. The agent cannot do this; the human does it at deploy time.

Google Cloud: the Web client already lists `http://localhost:8080/auth/google/callback` (05, step 6.5). Add `https://<render-name>.onrender.com/auth/google/callback`. **This one redirect URI serves both desktop and watch-page sign-in. No new OAuth client or secret is needed.**

---

## 9. Test harness

### 9.1 Vitest (`vitest.config.ts`)
```ts
import { defineConfig } from "vitest/config";
export default defineConfig({
	test: {
		include: ["test/**/*.test.ts", "web/**/*.test.ts"],
		globalSetup: ["test/setup/global-mongo.ts"],
		pool: "forks",
		testTimeout: 30_000,
		hookTimeout: 180_000,
	},
});
```
- `global-mongo.ts`: if `process.env.MONGODB_TEST_URI` is set, it provides that value. Otherwise it starts `MongoMemoryServer.create()` and provides `getUri()`. It uses `project.provide("mongoUri", uri)` and stops the server in teardown.
- `createTestApp(opts)` builds `Config` directly (never from `.env`):

  ```
  NODE_ENV = "test"
  MONGODB_URI = inject("mongoUri")
  MONGODB_DB = "loom_test_" + randomToken(6)
  PUBLIC_BASE_URL = "http://localhost:8080"
  WORKSPACE_DOMAIN = "cosmoxyn.com"
  GOOGLE_WEB_CLIENT_ID = "test-client.apps.googleusercontent.com"
  GOOGLE_WEB_CLIENT_SECRET = "test-secret"
  STATE_SIGNING_SECRET = randomBytes(32) as base64
  ```

  It injects `FakeGoogleClient`, a mutable `Clock` and a log array. It returns `{ app, db, logs, clock, google, close }`, and `close()` drops the database.
- `FakeGoogleClient implements GoogleClient`: `issue(claims: Partial<GoogleIdentity> & { email: string; nonce: string }) → code` and `exchangeCode(code)`. Unknown codes throw. It records every fake "token" string it pretends to return, so SV-22 can grep for them.
- `helpers/signin.ts`:

  ```
  signIn(t, { email, hd = "cosmoxyn.com", emailVerified = true, port = 4280, kind = "desktop" }):
    inject /api/desktop/session/request?...
    → parse state and nonce from Location
    → code = google.issue({ email, hd, emailVerified, nonce })
    → inject callback
    → return { apiKey, userId, cookie, response }
  ```

### 9.2 Playwright (`playwright.config.ts` at the package root, D12)
```ts
import { defineConfig, devices } from "@playwright/test";
export default defineConfig({
	testDir: "e2e",
	testMatch: process.env.LOOM_LINKS === "1" ? ["links.spec.ts"] : ["signin.spec.ts", "api.spec.ts", "watch.spec.ts", "home.spec.ts"],
	workers: 1,
	fullyParallel: false,
	retries: 0,
	timeout: 60_000,
	globalSetup: "./e2e/global-setup.ts",
	globalTeardown: "./e2e/global-teardown.ts",
	reporter: [["list"], ["html", { outputFolder: "playwright-report", open: "never" }]],
	outputDir: "test-results",
	use: {
		baseURL: `http://127.0.0.1:${process.env.LOOM_E2E_PORT ?? "18080"}`,
		trace: "retain-on-failure",
		screenshot: "only-on-failure",
	},
	projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
```
- **`global-setup.ts`:**
  0. If `process.env.LOOM_LINKS === "1"`, return immediately: the LNK suite reads only public pages and needs no Mongo, fake Google or server (GAPS G18).
  1. Mongo comes from `MONGODB_TEST_URI` or a new `MongoMemoryServer`.
  2. Start `fakeGoogle` on `LOOM_E2E_GOOGLE_PORT` (default 18081).
  3. `spawnServer` runs `node dist/index.js` with this environment: `NODE_ENV=test`, `ALLOW_FAKE_GOOGLE=1`, `GOOGLE_AUTH_URL=http://127.0.0.1:18081/o/oauth2/v2/auth`, `GOOGLE_TOKEN_URL=http://127.0.0.1:18081/token`, `GOOGLE_JWKS_URL=http://127.0.0.1:18081/certs`, `GOOGLE_ISSUER=http://127.0.0.1:18081`, `PUBLIC_BASE_URL=http://127.0.0.1:18080`, `PORT=18080`, `HOST=127.0.0.1`, `MONGODB_DB=loom_e2e`, a fresh `STATE_SIGNING_SECRET`, test client ID and secret, and `WORKSPACE_DOMAIN=cosmoxyn.com`.
  4. Wait until `/healthz` returns 200, for up to 30 s.
  5. Write `e2e/.state.json` (`{ baseUrl, mongoUri, db, googleUrl, stateSecret, serverPid }`) and tee the server's stdout and stderr into `e2e/.server.log`.
  6. Set `process.env.LOOM_E2E_STATE`.
- **Fresh database:** doc 06 says "fresh database per test file". With one server process and `workers: 1`, each spec instead calls `seed.resetDb()` in `beforeAll`. `resetDb` deletes all documents and keeps the indexes. This is equivalent.
- **`fixtures/fakeGoogle.ts`:** a `node:http` server with an RSA key pair from `jose.generateKeyPair("RS256")`.
  - `GET /o/oauth2/v2/auth?...` renders "Choose an account". The form has fields `email`, `hd` (may be blank), `email_verified` (checkbox, checked by default) and `name`, plus buttons **Continue** and **Cancel**. Cancel gives `302 redirect_uri?error=access_denied&state=…`. Continue mints a single-use `code` bound to `{ claims, nonce, client_id, redirect_uri }` and gives `302 redirect_uri?code&state`.
  - `POST /token` checks `client_id`, `client_secret`, `redirect_uri`, `grant_type` and single use, then returns `{ access_token: "fake-at-<rand>", id_token: <RS256 JWT {iss: base, aud: client_id, sub: sha256(email).slice(0,21), email, email_verified, hd?, name, picture: null, nonce, iat, exp: iat+3600}>, expires_in: 3600, token_type: "Bearer", scope: "openid email profile" }`.
  - `GET /certs` returns the JWKS.
  - `issuedSecrets()` lists every code and token issued, for the log scan.
  - Helper `signInAt(page, { email, hd, verified })` fills the form and clicks Continue.
- **`fixtures/loopbackCatcher.ts`:** `startCatcher()` gives `{ port, hits: URLSearchParams[], waitForHit(ms), close }`. It answers like `auth.rs:608-646` (`handle_callback_connection`): `200` with an HTML `<h1>You're signed in</h1>` when `api_key` and `user_id` are present, otherwise `404`.
- **`fixtures/seed.ts`:** connects with the data in `.state.json` and imports `hashApiKey` and `mintApiKey` from `../../src/auth/api-keys.ts`. It exports `resetDb()`, `seedUser({ email, name?, disabled? })`, `seedApiKey(userId) → raw`, `seedWebSession(userId, { expiresAt? }) → { name, value }` (for `context.addCookies`), `seedVideo(ownerId, overrides?) → VideoJson-like`, and `seedComment(videoWatchId, authorId, { body, timeSec?, parentId? })`.
- **`fixtures/server.ts`:** `spawnServer(env) → { url, logs(): string, exited: Promise<{ code, stderr }>, stop() }`. Used by SI-14, SI-15 and API-18, which need their own server process.
- **`fixtures/fake-youtube.ts`:** `routeFakeYouTube(page)`:
  - `page.route("https://www.youtube.com/iframe_api", r => r.fulfill({ contentType: "text/javascript", body: FAKE_IFRAME_API_JS }))`.
  - `page.route(/youtube\.com|ytimg\.com|googlevideo\.com|youtube-nocookie\.com/, r => r.abort())` for everything else, so nothing real is contacted.
  - The fake defines `window.YT = { Player, PlayerState }`. `Player` replaces the element with a `<div data-testid="fake-yt">` and implements `getCurrentTime`, `seekTo`, `playVideo`, `pauseVideo`, `getDuration`, `getPlayerState`, and fires `onReady` asynchronously.
  - It also exposes `window.__fakeYT = { calls: [], setTime(s), setDuration(s), fireError(code), state }`, then calls `window.onYouTubeIframeAPIReady()`.

### 9.3 Docker integration run
`scripts/test-docker.sh` (bash, `set -euo pipefail`):
```
cd "$(dirname "$0")/.."
docker compose -f docker-compose.test.yml up -d --wait
trap 'docker compose -f docker-compose.test.yml down -v' EXIT
export MONGODB_TEST_URI="mongodb://127.0.0.1:27018/?directConnection=true"
npx vitest run
npm run test:e2e
```
API-18 and the Vitest health-down test always start their **own** `MongoMemoryServer`, even in Docker mode, so stopping Mongo never affects other tests.

---

## 10. Test ID map

Columns: ID · what is tested · expected result · where (file) · task. Rows marked **(adj)** are adjusted by this spec; the note gives the reason.

### 10.1 SV: server unit and API tests (doc 04; Vitest with `fastify.inject`)
| ID | Test | Expected | File | Task |
|---|---|---|---|---|
| SV-01 | `GET /healthz` without auth | `200 {"ok":true}` | test/health.test.ts | W2 |
| SV-02 | Start with a required env var missing (each of MONGODB_URI, PUBLIC_BASE_URL, WORKSPACE_DOMAIN, GOOGLE_WEB_CLIENT_ID, GOOGLE_WEB_CLIENT_SECRET, STATE_SIGNING_SECRET) | `loadConfig` throws `ConfigError` naming it. Also spawn `node --import tsx src/index.ts` without `MONGODB_URI`: exit code 1, stderr contains `MONGODB_URI`. | test/config.test.ts | W2 |
| SV-03 | `/api/desktop/session/request?type=api_key&port=4280&platform=desktop` | 302 to GOOGLE_AUTH_URL with `client_id`, `redirect_uri`, `scope=openid email profile`, `hd=cosmoxyn.com`, `nonce` and a `state` that `verifyState` accepts with `p=4280` and `k=desktop` | test/signin.test.ts | W3 |
| SV-04 | Callback with a valid company identity | user created; 302 to `http://127.0.0.1:4280/?type=api_key&api_key=loom_…&user_id=<24hex>` | test/signin.test.ts | W3 |
| SV-05 | Callback, no port in state | 302 to `cosmoxyn-loom://signin?api_key=…&user_id=…` | test/signin.test.ts | W3 |
| SV-06 | Callback with Gmail (no hd), wrong hd, or `email_verified:false` | 403 page containing "Use your company account"; `api_keys` and `users` counts unchanged | test/signin.test.ts | W3 |
| SV-07 | Callback with tampered or expired state (clock moved +601 s) | 400; no key | test/signin.test.ts | W3 |
| SV-08 | API key storage | `api_keys.keyHash === sha256Hex(raw)`; the raw key appears nowhere in a dump of every collection (`JSON.stringify` of all docs) or in the logs | test/auth.test.ts | W3 |
| SV-09 | No key, wrong key, revoked key | 401 `{"error":"unauthorized"}` | test/auth.test.ts | W3 |
| SV-10 | `/api/desktop/plan`, `/api/desktop/organizations` | `{"upgraded":true}`, `[]` | test/auth.test.ts | W3 |
| SV-11 | `POST /api/auth/signout` | 204; the next request with that key gets 401; another key for the same user still works (SI-11) | test/auth.test.ts | W3 |
| SV-12 | `POST /api/videos` valid | 201; doc has `ownerId`, `createdAt`, `updatedAt`, a 16-character `watchId`; response has `watchUrl = PUBLIC_BASE_URL/v/<id>` | test/videos.test.ts | W4 |
| SV-13 | POST twice, same `youtubeVideoId` | the second call returns 200 with the same `id`; one doc | test/videos.test.ts | W4 |
| SV-14 | Bad link, empty title, transcript 200,001 | 400 with `field` `link` / `title` / `transcript` | test/videos.test.ts | W4 |
| SV-15 | 120 records | pages of 50 (+ cursor), 50 (+ cursor), 20 (`nextCursor:null`); newest first; no overlap | test/videos.test.ts | W4 |
| SV-16 | `?q=invoice` | records whose title **or** transcript contains "invoice" in any case (substring, D9); others excluded | test/videos.test.ts | W4 |
| SV-17 | `?owner=me` | only the caller's records | test/videos.test.ts | W4 |
| SV-18 | PATCH or DELETE by another user | 403; record unchanged | test/videos.test.ts | W4 |
| SV-19 | DELETE by the owner | 204; hidden from list and get (404); doc still present with `deletedAt` | test/videos.test.ts | W4 |
| SV-20 **(adj)** | Comments: add, list, blank body, 2,001 chars, delete by non-author | 201; list ordered `createdAt` ascending (flat, D5); 400; 400; 403 | test/comments.test.ts | W4 |
| SV-21 | 121 requests in one window with one key | request 121 gets 429 `{"error":"rate_limited"}` with `Retry-After`; another key is unaffected; after the clock moves +60 s, 200 | test/rate-limit.test.ts | W4 |
| SV-22 | Logs during the SV-04..SV-20 flows | captured log lines contain none of: raw API keys, the fake's codes and tokens, the session cookie token, `TRANSCRIPT-SENTINEL-<rand>`, `COMMENT-SENTINEL-<rand>` | test/logs.test.ts | W4 |

### 10.2 SI: Playwright sign-in (doc 06; `e2e/signin.spec.ts`; harness W4b, suite W18)
| ID | Edge case | Expected |
|---|---|---|
| SI-01 | Normal sign-in, `port=<catcher>`, ana@cosmoxyn.com | the catcher gets `type=api_key`, `api_key`, `user_id`; the page shows "You're signed in" |
| SI-02 **(adj)** | No port | the callback response is `302` with `Location` starting `cosmoxyn-loom://signin?api_key=` and containing `&user_id=`. Read it with `page.waitForResponse(r => r.url().includes("/auth/google/callback"))` and `response.headers().location`; Chromium does not follow unknown schemes. |
| SI-03 | `port` = `0`, `70000`, `abc`, empty | 400 page; URL stays on our server (no redirect to Google) |
| SI-04 | Gmail, no `hd` | page "Use your cosmoxyn.com account"; `api_keys` empty |
| SI-05 | `hd=evil.com`, email `x@cosmoxyn.com` | refused (403); no key |
| SI-06 | `email_verified: false` | refused (403) |
| SI-07 | Cancel at Google (`error=access_denied`) | "Sign-in cancelled" page with a Try again link whose `href` contains `port=<catcher>` |
| SI-08 | Callback replayed with the same `state` and `code` | the first attempt succeeds; replaying the captured callback URL gives 400; one key only |
| SI-09 | `state` edited (one character flipped), or signed with `iat = now − 601` using `stateSecret` from `.state.json` | 400; no key |
| SI-10 | Two tabs at once, two catchers | each catcher receives its own, distinct key |
| SI-11 | Same user, two devices | two keys; signing out with one leaves the other at 200 |
| SI-12 | User seeded `disabled: true` | 403 "Ask your admin"; no key |
| SI-13 | `Ana@Cosmoxyn.com`, then `ana@cosmoxyn.com` | same `user_id`; one `users` doc |
| SI-14 | `spawnServer({ NODE_ENV: "production", ALLOW_FAKE_GOOGLE: "1", ... })` | the process exits non-zero within 5 s; stderr names `ALLOW_FAKE_GOOGLE`. Also with `NODE_ENV=production` + `GOOGLE_TOKEN_URL` set: exits, naming `GOOGLE_TOKEN_URL`. |
| SI-15 | `spawnServer({ LOOM_TEST_FIRST_REQUEST_DELAY_MS: "60000" })`; start sign-in immediately | the page waits about 60 s, then finishes at the catcher; no error page (`test.setTimeout(150_000)`) |
| SI-17 (D141) | Start with `state=<32 random bytes, base64url>`, with a port and without; then `state` = `short`, 129 characters, or containing `.` | the catcher gets the same `state`; the app-link `Location` ends `&state=<same>`; the bad values give the 400 "broken link" page and stay on our server. SI-LOG also checks no desktop state reached the log |
| SI-LOG (new) | After the suite | `e2e/.server.log` contains none of `fakeGoogle.issuedSecrets()` and none of the catcher's received `api_key` values |

### 10.3 API: Playwright API edge cases (doc 06; `e2e/api.spec.ts`; W18)
| ID | Edge case | Expected |
|---|---|---|
| API-01 | Authorization missing, empty, `Bearer` with no key, `Basic …` | 401, body **exactly** `{"error":"unauthorized"}` |
| API-02 **(adj)** | `Bearer  <key>`, `Bearer <key>x`, `Bearer <key> <key>`, `Bearer <key>%0A`, `bearer <key>` | 401 each. Trailing whitespace is stripped by HTTP parsing before the app sees it (section 6.2). |
| API-03 | Title of 0, 1, 200, 201 code points (distinct `youtubeVideoId`s) | 400, 201, 201, 400 |
| API-04 | Titles with emoji, Hindi, Arabic, `<script>alert(1)</script>` | returned byte-for-byte equal; the watch page shows them as text (WP-29) |
| API-05 | `link` not YouTube; `youtubeVideoId` of 10 or 12 characters; `link` id ≠ `youtubeVideoId` | 400, `field` `link` / `youtubeVideoId` |
| API-06 | Transcript of 0, 200,000, 200,001 code points | 201, 201, 400 |
| API-07 **(adj)** | Body > 1 MiB; non-JSON text with `application/json`; `Content-Type: text/plain` | 413 `payload_too_large`; 400 `invalid_json`; 400 `invalid_content_type`; then `/healthz` 200 |
| API-08 | Same `youtubeVideoId` from two users | the second gets 409 `conflict`; the record keeps its first owner |
| API-09 | 10 parallel creates by the owner | one 201, nine 200; one doc |
| API-10 | List with 0, 50, 51 videos | `[]` + null; 50 + null; 50 + cursor, then 1 + null |
| API-11 | Cursor from `q=a` used with `q=b`; one character edited; `garbage` | 400 `invalid_cursor` |
| API-12 **(adj)** | `q` empty, `x`, `.*[(`, 1,000 characters | 200, 200, 200 (literal match), 400 `field:"q"`; each under 2 s; never 500 |
| API-13 | Get, rename or delete a soft-deleted or never-existing video | 404 |
| API-14 | Comment on a deleted video; only spaces; 2,000; 2,001 | 404; 400; 201; 400 |
| API-15 | 121 requests in a minute, then wait 61 s | 429 on 121, then 200 (`test.setTimeout(120_000)`) |
| API-16 | Signed-out key used again | 401 |
| API-17 | Every error response collected across the suite | JSON with a string `error`; no `stack`, `/Users/`, `node_modules`, `Mongo`, `E11000` or `at ` frame text |
| API-18 | Own MMS + own server: `/healthz` → stop MMS (`stop({ doCleanup: false })`) → restart (`start(true)`) | 200 → 503 `{"ok":false}` within 10 s → 200 within 30 s |

### 10.4 WP: watch page, new (W4b)
Vitest (`test/watch.test.ts`, `web/format.test.ts`):
| ID | Test | Expected |
|---|---|---|
| WP-01 | `GET /v/<id>` with no cookie | 200 sign-in page; link to `/auth/web/start?next=%2Fv%2F<id>`; body contains none of the title, the youtubeVideoId or the owner's email; headers `Cache-Control: no-store`, `X-Robots-Tag: noindex` |
| WP-02 | `GET /v/<unknown>` and `/v/<deleted>` with no cookie | same page as WP-01 (only `next` differs) |
| WP-03 | Web sign-in through `/auth/web/start` + callback | 302 to `next`; `Set-Cookie loom_session=…; Max-Age=2592000; Path=/; HttpOnly; SameSite=Lax` (`Secure` and the `__Host-` prefix when `PUBLIC_BASE_URL` is https, checked with a second app config); `web_sessions` holds only `sha256Hex(token)`; **no** API key created |
| WP-04 | `next` = `https://evil.com`, `//evil.com`, `/v/../admin`, `/v/short` | redirect to `/` |
| WP-05 | Signed in, `GET /v/<id>` | 200; `<h1>` text is the escaped title; `#loom-data` parses and contains no raw `<`; CSP header as in section 6.5; `Referrer-Policy: strict-origin-when-cross-origin` |
| WP-06 | Signed in, unknown or deleted ID | 404 "doesn't exist or was deleted" |
| WP-07 | Expired session (`expiresAt` in the past) | sign-in page; API with that cookie gives 401 |
| WP-08 | Session of a user later set `disabled: true` | sign-in page; API 401 |
| WP-09 | Cookie-auth `POST /api/videos/:id/comments` without `Origin`; with `Origin: https://evil.com`; with the correct origin | 403, 403, 201. Bearer without `Origin` gives 201. |
| WP-10 | Web sign-in with Gmail or a wrong `hd` | 403 page; no `web_sessions` row; no cookie |
| WP-11 | Comment `timeSec`: 134, 1.5, −1, `durationSec + 2`, null (top-level); reply with `timeSec: 5`; reply to a reply; reply with a `parentId` from another video | 201 (134), 400, 400, 400, 201, 400, 404, 404 |
| WP-12 | `PATCH /api/comments/:id` by the author, by another user, with a blank body, on a deleted comment | 200 with `editedAt` set; 403; 400; 404 |
| WP-13 | Delete a top-level comment that has 1 reply; delete one with no replies | the list contains it with `deleted:true`, `body:""`, `author:null`, and the reply is kept; the second is absent; `commentCount` decremented |
| WP-14 | `formatTime(sec, durationSec)` (GAPS G09) | with `durationSec=600`: 0→`0:00`, 59→`0:59`, 134→`2:14`, 599→`9:59`; with `durationSec=3599`: 3599→`59:59`; with `durationSec=3725`: 0→`0:00:00`, 134→`0:02:14`, 3600→`1:00:00`, 3725→`1:02:05`; with `durationSec=0` (unknown): 3600→`1:00:00`, 134→`2:14` |
| WP-15 | `POST /auth/web/signout` with the cookie and the correct `Origin` | 303 `/`; cookie cleared (`Max-Age=0`); session row gone; the next `/v/<id>` shows the sign-in page |
| WP-16 | Desktop sign-in callback (D14) | the 302 to the loopback also carries a `Set-Cookie` for the web session |

Playwright (`e2e/watch.spec.ts`, every test calls `routeFakeYouTube(page)`):
| ID | Test | Expected |
|---|---|---|
| WP-20 | Signed out, open `/v/<id>`, click "Sign in with Google", fake Google as ana@cosmoxyn.com | lands on `/v/<id>`; `video-title` visible; `fake-yt` rendered |
| WP-21 | Same flow as a Gmail user | "Use your company account" page; no `loom_session` cookie in the context |
| WP-22 | After WP-20 | the context cookie `loom_session` has `httpOnly: true`, `sameSite: "Lax"`, and `expires` within ±120 s of now + 30 days |
| WP-23 | Open `/v/<id>?t=134` | the fake player was created with `start: 134` |
| WP-24 | Set the fake time to 134 (`__fakeYT.setTime(134)`), focus `composer-input`, type, Ctrl+Enter | `pauseVideo` recorded; POST body `timeSec:134`; new comment shows `2:14`; a `marker` with `data-time="134"` sits at `left ≈ 134/durationSec %` |
| WP-25 | Click a marker, a `comment-time` and a `transcript-line` (`startSec` 12.4) | `seekTo` called with 134, 134 and 12 |
| WP-26 | Reply, edit and delete own comment; view another user's comment | the reply is nested; "(edited)" shows; the delete confirm removes it; no Edit or Delete on others' comments |
| WP-27 | User B (second context with its own seeded session) opens the same video after A comments | sees A's comment and marker |
| WP-28 | `__fakeYT.fireError(150)`, then `(100)` on a reload | `player-error` shows the embedding message; then the removed/private message |
| WP-29 | Title and comment body `<img src=x onerror="window.__xss=1">` | shown as literal text; `window.__xss` is undefined |
| WP-30 | `page.route` holds `POST /api/videos/*/comments` for 6 s, then continues | `status-banner` shows "Waking the server…", then the comment posts; the banner hides |
| WP-31 | Delete the session in the DB, then post a comment | `signin-again` link visible; the draft is still in `composer-input` |
| WP-32 | Signed in, unknown ID | "doesn't exist or was deleted" |
| WP-33 | Video with no transcript; video with plain `transcript` only | `transcript-empty` shown; plain text shown, with no `transcript-line` buttons |
| WP-34 | `durationSec` 3725, comment at 3725 | chip shows `1:02:05`; marker at 100% |
| WP-35 | Network: the whole test | no request leaves `127.0.0.1` (record `page.on("request")`; every URL is `http://127.0.0.1:` or a routed YouTube URL) |

Manual, after deploy (add to the 04 manual tables):
| ID | Check | Expected |
|---|---|---|
| WP-M1 | Real watch link on Render, real Unlisted video, Chrome and Safari | the player loads and plays (no error 153, no CSP errors in the console); markers and seek work |
| WP-M2 | Personal Gmail in a private window opens the watch link | sign-in page only, then "Use your company account" |
| WP-M3 | Slack unfurl of a watch link | shows "Cosmoxyn Loom: sign in to watch"; no title, no thumbnail |
| WP-M4 | Leave the page open more than 20 min (Render asleep), then post a comment | "Waking the server…", then posted |

### 10.4b HP: home page (W23, D144)
Vitest (`test/home.test.ts`, `web/home.test.ts`): `safePictureUrl` keeps and drops; `validNext` home cases and open-redirect cases; `homeNext`; signed-out `/` keeps the sign-in page, the auth CSP and `next`; the list API gives 401 without a session; web sign-in lands on `/?tab=team&q=…`; the home CSP, `Referrer-Policy` and `no-store`; other pages keep their CSP; header markup (logo, name, email, initials, sign out, no inline script, handler or style); escaping of the title and name in the markup and in `#loom-data`; My videos vs Team videos scoping; search by title and transcript, regex characters as text, `q` ignored on My videos and when too long; cookie GET of the list API without `Origin`; paging with the API cursor and a cursor from another scope refused; the picture stored, replaced, dropped, and a bad stored URL never served (page and `/api/me`); `thumbnailUrl`, `watchHref`, `commentLabel`, `ownerLabel`, `homePath`, `parseHomeSearch`, `listPath`.

Playwright (`e2e/home.spec.ts`, every test routes YouTube hosts and checks that nothing leaves 127.0.0.1):
| ID | Test | Expected |
|---|---|---|
| HP-01 | Signed out `/`, Sign in with Google as a new user | lands on `/`; name, email, initials, Sign Out; My videos empty state and "Download the app" link; Sign Out returns to the sign-in page |
| HP-02 | Own and others' videos | My videos shows only own cards (duration, comment count, relative date with a title, thumbnail URL); Team videos shows all with owners; typing "invoice" sends one search and puts `q` in the URL; nonsense gives "No videos match"; reload keeps tab and search |
| HP-03 | 30 videos | 24 cards, Load More adds 6, the button hides, focus moves to the first new card |
| HP-04 | Click a team card | lands on `/v/<id>`; the logo link goes back to `/` |
| HP-05 | Keyboard | Tab order skip link → logo → Sign Out → selected tab; ArrowLeft/Right, Home, End switch tabs; Tab reaches the first card with a 2 px+ solid outline; Enter opens it |
| HP-06 | HTML in title and name | shown as text, no `window.__xss` |
| HP-07 | Signed out `/?tab=team&q=invoice%20flow`, sign in | lands back on that URL with the search applied |
| HP-08 | Cookies cleared, then switch tab | "Sign In Again" links to `/auth/web/start?next=%2F%3Ftab%3Dteam` |

### 10.5 CT: contract tests (doc 04 "Contract tests"; `test/contract.test.ts`; W4)
| ID | Test | Expected |
|---|---|---|
| CT-01 | Every file in `contract/fixtures/*.json` | parses with the matching **response** zod schema exported from `src/schemas.ts` (`VideoJsonSchema`, `VideoListSchema`, `CommentListSchema`, `ErrorSchema`, `MeSchema`, `PlanSchema`, `ProfileSchema`) |
| CT-02 | Live responses from seeded deterministic data | parse with the same schemas (strict: no extra keys) |
| CT-03 | Sign-in redirect | matches the `auth.rs:693` `parse_auth_params` contract: the query has `api_key` and `user_id` |
| CT-04 | `/api/desktop/user/profile` | keys exactly `name`, `email`, `imageUrl` |

The desktop's W14 tests (DT-19) should load these fixtures with `include_str!("../../../loom-server/contract/fixtures/<file>.json")`, so the two sides cannot drift apart.

---

## 11. `.github/workflows/loom-server.yml` — **SUPERSEDED, do not create** (GAPS G19)
The server jobs live in `.github/workflows/loom-ci.yml` (cli-ci.md Appendix B, job `server`), which calls `scripts/loom-ci-local.sh --ci --only env,secret-scan,server-lint,server-typecheck,server-test,e2e-web`. The `e2e-web` step there runs `npm run test:e2e` (all of `signin.spec.ts`, `api.spec.ts`, `watch.spec.ts`, `home.spec.ts`) and uploads `loom-server/playwright-report` and `loom-server/test-results` on failure with `retention-days: 14`. The text below is kept only as the reference the `loom-ci.yml` server job must match.

Original triggers: `push` and `pull_request` on `paths: [loom-server/**, render.yaml, .github/workflows/loom-server.yml]`, and `workflow_dispatch`. Both jobs set `defaults.run.working-directory: loom-server`.
- Job `server-test` (`ubuntu-latest`): `actions/checkout@v4`, `actions/setup-node@v4` with `node-version: 22`, `cache: npm`, `cache-dependency-path: loom-server/package-lock.json`; then `npm ci`, `npm run lint`, `npm run typecheck`, `npm test`.
- Job `e2e-web` (`needs: server-test`): `npm ci`, `npx playwright install --with-deps chromium`, `npm run test:e2e`. On `failure()`, `actions/upload-artifact@v4` uploads `loom-server/playwright-report` and `loom-server/test-results` with `retention-days: 14`.

Check it with `actionlint .github/workflows/loom-server.yml`. actionlint 1.7.12 is installed.

---

## 12. README (`loom-server/README.md`) must cover
Local dev (`nvm use 22`, `cp .env.example .env`, `npm ci`, `npm run dev`), tests (`npm test`, `npm run test:docker`, `npm run test:e2e`), the env table, and the deploy steps:
1. Render: New, then Blueprint, then this repo; set the `sync: false` values.
2. Add the callback URL to the Google Web client.
3. Open `/healthz`.
4. Sign in once at `/api/desktop/session/request?type=api_key&platform=web`.
5. Open a seeded `/v/<id>`.

Also the admin tasks: revoke a user's keys in Atlas (`api_keys.updateMany({userId}, {$set: {revokedAt: new Date()}})`), delete their `web_sessions`, set `users.disabled`; and how to rotate `STATE_SIGNING_SECRET` (Render, then Environment, then Generate).

---

## 13. `loom-server/docker-compose.test.yml`
```yaml
name: loom-server-test
services:
  mongo:
    image: mongo:8.0
    ports:
      - "127.0.0.1:27018:27017"
    tmpfs:
      - /data/db
    healthcheck:
      test: ["CMD", "mongosh", "--quiet", "--eval", "db.adminCommand('ping').ok"]
      interval: 2s
      timeout: 5s
      retries: 30
```
Use: `docker compose -f loom-server/docker-compose.test.yml up -d --wait`, then `MONGODB_TEST_URI="mongodb://127.0.0.1:27018/?directConnection=true"`, then `down -v`. Docker 29.1.3 and Compose v2.40 are installed. The `mongo:8.0` image is **not** pulled yet, so the first run needs network access.

---

## 14. `loom-server/scripts/ci.sh` (called by the root `scripts/loom-ci-local.sh`, PROGRESS "CI-LOCAL")
```bash
#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
export NVM_DIR="$HOME/.nvm"
. "$NVM_DIR/nvm.sh"
nvm use 22 >/dev/null
npm ci
npm run lint
npm run typecheck
npm test
npx playwright install chromium
npm run test:e2e
if [ "${LOOM_CI_DOCKER:-0}" = "1" ]; then npm run test:docker; fi
if command -v actionlint >/dev/null; then actionlint ../.github/workflows/loom-ci.yml; fi
```
The script prints only test output. It never reads or echoes `.env`.

---

## 15. Work breakdown and done criteria

| Task | Scope | Done when (commands run from `loom-server/` after `nvm use 22`) |
|---|---|---|
| **W2** | package, tsconfigs, biome-clean scaffold, `config.ts` (all rules in section 4, including the SI-14 guards), `db.ts` with connect, indexes and retry loop, `errors.ts`, `log.ts`, `/healthz`, Vitest + MMS global setup, `.env.example`, `.gitignore`, `.nvmrc` | `npm run lint && npm run typecheck && npm test` all green: SV-01, SV-02, config SI-14 unit cases, health-down unit test |
| **W3** | `security/*` (crypto, state), `auth/google.ts`, `auth/api-keys.ts`, `auth/sessions.ts` (session creation, needed by D14), `auth/principal.ts`, `routes/signin.ts`, `routes/desktop.ts`, auth pages, rate-limit skeleton | SV-03..SV-11 green |
| **W4** | `routes/videos.ts`, `routes/comments.ts` with the **final** comment model (timeSec, parentId, editedAt, PATCH; D4, D5), cursor, search, rate limit, log redaction, `contract/fixtures`, `render.yaml`, README, `scripts/ci.sh` (no `loom-server.yml`, GAPS G19) + `scripts/test-docker.sh` + `docker-compose.test.yml` | SV-12..SV-22 and CT-01..CT-04 green; `npm run test:docker` green; `actionlint` clean |
| **W4b** | `/auth/web/start`, `/auth/web/signout`, cookie handling, `routes/watch.ts`, views, CSP and headers, `web/*.ts`, `public/site.css`; the Playwright harness (`playwright.config.ts`, global setup and teardown, `fakeGoogle.ts`, `loopbackCatcher.ts`, `seed.ts`, `server.ts`, `fake-youtube.ts`, `harness.ts`) and `watch.spec.ts` | WP-01..WP-16 (Vitest) and WP-20..WP-35 (Playwright) green; `npm run build` produces `public/js/watch.js` |
| W18 (later) | `signin.spec.ts`, `api.spec.ts` on the W4b harness | SI-01..SI-15, SI-LOG, API-01..API-18 green |

Each task gets one commit, `<Task>: <summary>`, ticked in `docs/loom/PROGRESS.md`.

---

## 16. Notes for other specs and docs (not server work)
- **W8 (desktop sign-in):** add `POST /api/auth/signout` to `auth::sign_out` (`auth.rs:242`). Treat `/api/desktop/user/profile/image` 404 as "no picture". Cap's `api_client_builder` timeout is 45 s (`auth.rs:338-342`); C1 raises it to 90 s.
- **W11/W11b (desktop upload):** POST `/api/videos` returns `VideoJson`; store `watchUrl` on the recording and use it for Copy link, never `https://youtu.be/<id>`. This replaces DT-16's "youtu.be link in the sharing metadata": the scope now says Copy link gives the watch URL.
- **W13:** send `transcriptSegments` in exported-video time (D10). Cut text by `chars()` to the limits above.
- **W14 (Team videos):** `GET /api/videos` returns `{items, nextCursor}`. Open a comment's moment with `watchUrl?t=<timeSec>`. Comments come back flat; group them by `parentId`. Load the contract fixtures.
- **Doc 04 tests affected by the 29 Nov scope:** E2E-08 (a private signed-out window now gets the sign-in page, not the video) and E2E-16 (Slack shows our sign-in unfurl, not a YouTube preview) need their expected results rewritten.
- The root `.gitignore` does not ignore `.env.loom` (W6 should add it).

---

## Edits by the completeness critic (10 Dec 2026, see `GAPS.md`)

- **G08:** added `GET /dashboard` → `302 /` to the watch/static table (section 6.3). Add a Vitest case to `test/watch.test.ts`: `GET /dashboard` without auth → 302 `Location: /`.
- **G09:** `formatTime(sec, durationSec)` is chosen per video (scope NFR), replacing the per-value decision. WP-14 rewritten; the composer chip, comment chips, markers' `aria-label` and transcript lines all pass `video.durationSec` (or `player.duration()`).
- **G16:** the only Mongo test variable is `MONGODB_TEST_URI` (cli-ci.md's `LOOM_TEST_MONGODB_URI` was renamed to it). The only Docker Mongo is `loom-server/docker-compose.test.yml` (`mongo:8.0`, `127.0.0.1:27018`); `scripts/loom-ci-local.sh --mongo docker` calls `npm run test:docker` instead of `docker run mongo:7.0`.
- **G17:** `scripts/loom-ci-local.sh` step `e2e-web` runs `cd loom-server && npm run test:e2e` (all three specs) and SKIPs only while `loom-server/playwright.config.ts` is absent (before W4b).
- **G18:** `global-setup.ts` returns early when `LOOM_LINKS=1`; the LNK suite (`e2e/links.spec.ts`, owned by W19) is specified in `cli-ci.md` section 2.6.
- **G19:** `.github/workflows/loom-server.yml` is not created; `loom-ci.yml` job `server` replaces it. `scripts/ci.sh` lints `loom-ci.yml`.
- **G01/G02/G04 (desktop side only):** the server contract for `POST /api/videos` is unchanged (`link` and `durationSec` stay required; `transcript` XOR `transcriptSegments`). desktop-b.md and cli-ci.md were changed to send exactly this body.
- **G15:** the CLI E2E mock in cli-ci.md now answers `POST /api/videos` with this spec's `VideoJson` shape (`id`, `watchUrl`, ...), not `watchId`.
