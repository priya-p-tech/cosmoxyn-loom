import { spawn, spawnSync } from "node:child_process";
import {
	createHash,
	createSign,
	generateKeyPairSync,
	randomBytes,
} from "node:crypto";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { startMockYouTube } from "./loom-mock-youtube.mjs";

const REPO = fileURLToPath(new URL("..", import.meta.url));
const SERVER_DIR = path.join(REPO, "loom-server");
export const E2E_CLIENT_ID = "e2e-real-client.apps.googleusercontent.com";
export const E2E_CLIENT_SECRET = "e2e-real-client-secret";
export const E2E_EMAIL = "e2e.desktop@cosmoxyn.com";

const USAGE = `Usage: node scripts/loom-e2e-real-server.mjs [--no-build] [--json] [--out FILE]

Starts loom-server (NODE_ENV=test, ALLOW_FAKE_GOOGLE=1) on MONGODB_TEST_URI with a fake Google, then:
  RS-01 the desktop app's sign-in (begin_sign_in + loopback listener) mints a key that works on /api/me;
        the server echoes the app's per-attempt state and a planted callback without it gets 400 (D141)
  RS-02 cap upload (feature loom-test-endpoints) records the video on the real server; only YouTube is mocked
  RS-03 the watch page shows the record to the signed-in browser
  RS-04 loom-core TeamApi lists, gets, reads comments and deletes the video; the page and API then answer 404
Needs Docker MongoDB (MONGODB_TEST_URI) and the desktop and CLI Rust toolchains. No human steps.`;

function base64url(value) {
	return Buffer.from(value).toString("base64url");
}

function readBody(request) {
	return new Promise((resolve, reject) => {
		const chunks = [];
		request.on("data", (chunk) => chunks.push(chunk));
		request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
		request.on("error", reject);
	});
}

function sendJson(response, status, body) {
	const text = JSON.stringify(body);
	response.writeHead(status, {
		"content-type": "application/json",
		"cache-control": "no-store",
	});
	response.end(text);
}

export async function startFakeGoogle({
	clientId = E2E_CLIENT_ID,
	clientSecret = E2E_CLIENT_SECRET,
	email = E2E_EMAIL,
} = {}) {
	const { publicKey, privateKey } = generateKeyPairSync("rsa", {
		modulusLength: 2048,
	});
	const jwk = {
		...publicKey.export({ format: "jwk" }),
		kid: "e2e-real-1",
		alg: "RS256",
		use: "sig",
	};
	const codes = new Map();
	const issued = [];
	let base = "";

	function idToken(claims) {
		const header = base64url(
			JSON.stringify({ alg: "RS256", kid: "e2e-real-1", typ: "JWT" }),
		);
		const body = base64url(JSON.stringify(claims));
		const signature = createSign("RSA-SHA256")
			.update(`${header}.${body}`)
			.sign(privateKey)
			.toString("base64url");
		return `${header}.${body}.${signature}`;
	}

	async function handle(request, response) {
		const url = new URL(request.url ?? "/", base);
		if (request.method === "GET" && url.pathname === "/o/oauth2/v2/auth") {
			const query = url.searchParams;
			if (query.get("client_id") !== clientId)
				return sendJson(response, 400, { error: "unknown client" });
			if (
				query.has("code_challenge") &&
				query.get("code_challenge_method") !== "S256"
			)
				return sendJson(response, 400, { error: "unsupported PKCE method" });
			const code = `fake-code-${randomBytes(18).toString("base64url")}`;
			issued.push(code);
			codes.set(code, {
				redirectUri: query.get("redirect_uri") ?? "",
				nonce: query.get("nonce") ?? "",
				challenge: query.get("code_challenge") ?? "",
			});
			const back = new URL(query.get("redirect_uri") ?? "");
			back.searchParams.set("code", code);
			back.searchParams.set("state", query.get("state") ?? "");
			response.writeHead(302, {
				location: back.toString(),
				"cache-control": "no-store",
			});
			return response.end();
		}
		if (request.method === "POST" && url.pathname === "/token") {
			const form = new URLSearchParams(await readBody(request));
			const pending = codes.get(form.get("code") ?? "");
			codes.delete(form.get("code") ?? "");
			if (
				!pending ||
				form.get("client_id") !== clientId ||
				form.get("client_secret") !== clientSecret ||
				form.get("redirect_uri") !== pending.redirectUri ||
				form.get("grant_type") !== "authorization_code" ||
				(pending.challenge !== "" &&
					createHash("sha256")
						.update(form.get("code_verifier") ?? "")
						.digest("base64url") !== pending.challenge)
			)
				return sendJson(response, 400, { error: "invalid_grant" });
			const now = Math.floor(Date.now() / 1000);
			const token = idToken({
				iss: base,
				aud: clientId,
				sub: createHash("sha256").update(email).digest("hex").slice(0, 21),
				email,
				email_verified: true,
				hd: email.split("@")[1],
				name: "E2E Desktop",
				picture: null,
				nonce: pending.nonce,
				iat: now,
				exp: now + 3600,
			});
			const accessToken = `fake-at-${randomBytes(18).toString("base64url")}`;
			issued.push(accessToken, token);
			return sendJson(response, 200, {
				access_token: accessToken,
				id_token: token,
				expires_in: 3600,
				token_type: "Bearer",
				scope: "openid email profile",
			});
		}
		if (request.method === "GET" && url.pathname === "/certs")
			return sendJson(response, 200, { keys: [jwk] });
		return sendJson(response, 404, { error: "not found" });
	}

	const server = createServer((request, response) => {
		handle(request, response).catch(() => {
			if (!response.headersSent) sendJson(response, 500, { error: "error" });
		});
	});
	await new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", resolve);
	});
	base = `http://127.0.0.1:${server.address().port}`;
	return {
		url: base,
		issued: () => [...issued],
		close: () =>
			new Promise((resolve) => {
				server.closeAllConnections?.();
				server.close(() => resolve());
			}),
	};
}

export function serverEnv({ port, mongoUri, db, googleUrl, stateSecret }) {
	return {
		NODE_ENV: "test",
		ALLOW_FAKE_GOOGLE: "1",
		GOOGLE_AUTH_URL: `${googleUrl}/o/oauth2/v2/auth`,
		GOOGLE_TOKEN_URL: `${googleUrl}/token`,
		GOOGLE_JWKS_URL: `${googleUrl}/certs`,
		GOOGLE_ISSUER: googleUrl,
		PUBLIC_BASE_URL: `http://127.0.0.1:${port}`,
		PORT: String(port),
		HOST: "127.0.0.1",
		MONGODB_URI: mongoUri,
		MONGODB_DB: db,
		STATE_SIGNING_SECRET: stateSecret,
		GOOGLE_WEB_CLIENT_ID: E2E_CLIENT_ID,
		GOOGLE_WEB_CLIENT_SECRET: E2E_CLIENT_SECRET,
		WORKSPACE_DOMAIN: "cosmoxyn.com",
		LOG_LEVEL: "warn",
	};
}

function freePort() {
	return new Promise((resolve, reject) => {
		const probe = createServer();
		probe.once("error", reject);
		probe.listen(0, "127.0.0.1", () => {
			const { port } = probe.address();
			probe.close(() => resolve(port));
		});
	});
}

async function waitForHealth(url, child, limitMs = 30_000) {
	const deadline = Date.now() + limitMs;
	while (Date.now() < deadline) {
		if (child.exitCode !== null)
			throw new Error(`loom-server exited with ${child.exitCode}`);
		try {
			const response = await fetch(`${url}/healthz`);
			if (response.ok) return;
		} catch {}
		await new Promise((resolve) => setTimeout(resolve, 250));
	}
	throw new Error("loom-server did not answer /healthz in 30 s");
}

export function childEnv(base, overrides = {}) {
	const env = { ...base, ...overrides };
	for (const [name, value] of Object.entries(env))
		if (value === undefined) delete env[name];
	return env;
}

function run(command, args, options = {}) {
	return new Promise((resolve) => {
		const child = spawn(command, args, {
			cwd: options.cwd ?? REPO,
			env: childEnv(process.env, options.env),
			stdio: ["ignore", "pipe", "pipe"],
		});
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (chunk) => {
			stdout += chunk;
		});
		child.stderr.on("data", (chunk) => {
			stderr += chunk;
		});
		child.on("error", (error) =>
			resolve({ status: -1, stdout, stderr: `${stderr}${error.message}` }),
		);
		child.on("close", (status) => resolve({ status, stdout, stderr }));
	});
}

function tail(text, lines = 25) {
	return text.trim().split("\n").slice(-lines).join("\n");
}

function makeVideo(file) {
	const result = spawnSync(
		"ffmpeg",
		[
			"-nostdin",
			"-v",
			"error",
			"-f",
			"lavfi",
			"-i",
			"testsrc=duration=2:size=320x240:rate=30",
			"-f",
			"lavfi",
			"-i",
			"sine=frequency=440:duration=2",
			"-shortest",
			"-c:v",
			"libx264",
			"-pix_fmt",
			"yuv420p",
			"-c:a",
			"aac",
			"-y",
			file,
		],
		{ encoding: "utf8" },
	);
	if (result.status !== 0)
		throw new Error(`ffmpeg failed: ${result.stderr || result.error}`);
}

function gpuiEnv() {
	const frameworks = path.join(
		REPO,
		"target/native-deps/Spacedrive.framework/Libraries",
	);
	return {
		LOOM_SERVER_URL: process.env.LOOM_SERVER_URL ?? "http://localhost:8080",
		DYLD_FALLBACK_LIBRARY_PATH: [
			frameworks,
			process.env.DYLD_FALLBACK_LIBRARY_PATH,
		]
			.filter(Boolean)
			.join(":"),
	};
}

export async function runRealServerE2E(options) {
	const results = [];
	const record = (id, status, detail) => {
		results.push({ id, status, detail });
		if (!options.json) console.log(`${id} ${status} ${detail}`);
	};
	const mongo = process.env.MONGODB_TEST_URI;
	if (!mongo) {
		record("RS-00", "SKIP", "MONGODB_TEST_URI is not set");
		return results;
	}
	if (!options.noBuild) {
		const build = await run("npm", ["run", "build"], { cwd: SERVER_DIR });
		if (build.status !== 0) {
			record("RS-00", "FAIL", `npm run build: ${tail(build.stderr)}`);
			return results;
		}
	}
	if (!existsSync(path.join(SERVER_DIR, "dist/index.js"))) {
		record("RS-00", "FAIL", "loom-server/dist/index.js is missing");
		return results;
	}
	const scratch = mkdtempSync(path.join(tmpdir(), "loom-e2e-real-"));
	const google = await startFakeGoogle();
	const youtube = await startMockYouTube();
	const port = await freePort();
	const url = `http://127.0.0.1:${port}`;
	const db = `loom_e2e_real_${randomBytes(6).toString("hex")}`;
	const server = spawn(process.execPath, ["dist/index.js"], {
		cwd: SERVER_DIR,
		env: {
			PATH: process.env.PATH,
			HOME: process.env.HOME,
			TMPDIR: process.env.TMPDIR,
			...serverEnv({
				port,
				mongoUri: mongo,
				db,
				googleUrl: google.url,
				stateSecret: randomBytes(32).toString("base64url"),
			}),
		},
		stdio: ["ignore", "pipe", "pipe"],
	});
	let serverLog = "";
	server.stdout.on("data", (chunk) => {
		serverLog += chunk;
	});
	server.stderr.on("data", (chunk) => {
		serverLog += chunk;
	});
	const identityFile = path.join(scratch, "identity.json");
	try {
		await waitForHealth(url, server);

		const signIn = await run(
			"cargo",
			[
				"+1.95.0",
				"test",
				"--manifest-path",
				"apps/desktop-gpui/Cargo.toml",
				"--locked",
				"--bin",
				"cap-gpui",
				"real_server_sign_in_mints_a_key_that_works_on_api_me",
				"--",
				"--ignored",
				"--exact",
				"auth::sign_in_contract_tests::real_server_sign_in_mints_a_key_that_works_on_api_me",
			],
			{
				env: {
					...gpuiEnv(),
					LOOM_E2E_REAL_SERVER: url,
					LOOM_E2E_EMAIL: E2E_EMAIL,
					LOOM_E2E_IDENTITY_OUT: identityFile,
				},
			},
		);
		if (signIn.status !== 0 || !existsSync(identityFile)) {
			record(
				"RS-01",
				"FAIL",
				`desktop sign-in test: ${tail(`${signIn.stdout}\n${signIn.stderr}`)}`,
			);
			return results;
		}
		const identity = JSON.parse(readFileSync(identityFile, "utf8"));
		const me = await fetch(`${url}/api/me`, {
			headers: { authorization: `Bearer ${identity.apiKey}` },
		});
		const meBody = await me.json().catch(() => ({}));
		if (me.status !== 200 || meBody.email !== E2E_EMAIL) {
			record("RS-01", "FAIL", `/api/me answered ${me.status}`);
			return results;
		}
		record(
			"RS-01",
			"PASS",
			"desktop begin_sign_in + loopback listener minted a key; state echoed, planted callback 400; /api/me 200",
		);

		const build = await run("cargo", [
			"build",
			"--locked",
			"-p",
			"cap",
			"--features",
			"loom-test-endpoints",
		]);
		if (build.status !== 0) {
			record("RS-02", "FAIL", `cargo build: ${tail(build.stderr)}`);
			return results;
		}
		const video = path.join(scratch, "rs02.mp4");
		makeVideo(video);
		const cli = path.join(
			REPO,
			"target/debug",
			process.platform === "win32" ? "cap.exe" : "cap",
		);
		const upload = await run(cli, ["upload", video, "--json"], {
			env: {
				...gpuiEnv(),
				TMPDIR: scratch,
				CAP_GPUI_APP_DATA_DIR: path.join(scratch, "app-data"),
				CAP_GPUI_TAURI_STORE: undefined,
				LOOM_SERVER_URL: url,
				LOOM_API_KEY: identity.apiKey,
				LOOM_TEST_YOUTUBE_API_BASE: youtube.base,
				LOOM_TEST_YOUTUBE_ACCESS_TOKEN: youtube.accessToken,
				LOOM_TEST_GOOGLE_TOKEN_URL: undefined,
				LOOM_TEST_YOUTUBE_REFRESH_TOKEN: undefined,
				CAP_API_KEY: undefined,
				CAP_SERVER_URL: undefined,
			},
		});
		let uploaded = {};
		try {
			uploaded = JSON.parse(upload.stdout);
		} catch {}
		const fetched =
			uploaded.id &&
			(await fetch(`${url}/api/videos/${uploaded.id}`, {
				headers: { authorization: `Bearer ${identity.apiKey}` },
			}));
		const stored = fetched?.ok ? await fetched.json() : {};
		if (
			upload.status !== 0 ||
			uploaded.type !== "uploaded" ||
			uploaded.link !== `${url}/v/${uploaded.id}` ||
			stored.youtubeVideoId !== uploaded.youtubeVideoId ||
			stored.title !== "rs02" ||
			youtube.state.records.length !== 0
		) {
			record(
				"RS-02",
				"FAIL",
				`upload exit ${upload.status}, record ${fetched?.status}: ${tail(upload.stderr || upload.stdout, 5)}`,
			);
			return results;
		}
		record(
			"RS-02",
			"PASS",
			`cap upload saved ${uploaded.id} on the real server (YouTube mocked)`,
		);

		const page = await fetch(`${url}/v/${uploaded.id}`, {
			headers: { cookie: identity.cookie },
			redirect: "manual",
		});
		const html = await page.text();
		if (
			page.status !== 200 ||
			!html.includes(uploaded.youtubeVideoId) ||
			!html.includes("rs02")
		) {
			record("RS-03", "FAIL", `watch page answered ${page.status}`);
			return results;
		}
		record(
			"RS-03",
			"PASS",
			"watch page shows the record to the signed-in browser",
		);

		const team = await run(
			"cargo",
			[
				"test",
				"--locked",
				"-p",
				"loom-core",
				"--lib",
				"team_api::tests::real_server_lists_gets_comments_and_deletes",
				"--",
				"--ignored",
				"--exact",
			],
			{
				env: {
					LOOM_E2E_REAL_SERVER: url,
					LOOM_E2E_IDENTITY: identityFile,
					LOOM_E2E_VIDEO_ID: uploaded.id,
				},
			},
		);
		const gone = await fetch(`${url}/api/videos/${uploaded.id}`, {
			headers: { authorization: `Bearer ${identity.apiKey}` },
		});
		const pageGone = await fetch(`${url}/v/${uploaded.id}`, {
			headers: { cookie: identity.cookie },
			redirect: "manual",
		});
		if (team.status !== 0 || gone.status !== 404 || pageGone.status !== 404) {
			record(
				"RS-04",
				"FAIL",
				`TeamApi test exit ${team.status}, API ${gone.status}, page ${pageGone.status}: ${tail(`${team.stdout}\n${team.stderr}`, 10)}`,
			);
			return results;
		}
		record(
			"RS-04",
			"PASS",
			"TeamApi list/get/comments/delete on the real server; the page and API answer 404 after delete",
		);
		return results;
	} catch (error) {
		record("RS-00", "FAIL", `${error.message}\n${tail(serverLog, 10)}`);
		return results;
	} finally {
		server.kill("SIGTERM");
		await new Promise((resolve) => {
			if (server.exitCode !== null) resolve();
			else server.once("exit", resolve);
		});
		await google.close();
		await youtube.close();
		await dropDatabase(mongo, db).catch((error) =>
			console.error(`could not drop ${db}: ${error.message}`),
		);
		rmSync(scratch, { recursive: true, force: true });
	}
}

async function dropDatabase(uri, db) {
	const require = createRequire(path.join(SERVER_DIR, "package.json"));
	const { MongoClient } = require("mongodb");
	const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5_000 });
	try {
		await client.connect();
		await client.db(db).dropDatabase();
	} finally {
		await client.close();
	}
}

export function parseRealServerArgs(argv) {
	const options = { noBuild: false, json: false, out: null };
	for (let index = 0; index < argv.length; index += 1) {
		const arg = argv[index];
		if (arg === "--no-build") options.noBuild = true;
		else if (arg === "--json") options.json = true;
		else if (arg === "--help" || arg === "-h") options.help = true;
		else if (arg === "--out") {
			options.out = argv[index + 1];
			if (!options.out) throw new Error("--out needs a value");
			index += 1;
		} else throw new Error(`unknown option: ${arg}`);
	}
	return options;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
	let options;
	try {
		options = parseRealServerArgs(process.argv.slice(2));
	} catch (error) {
		console.error(`${error.message}\n${USAGE}`);
		process.exit(2);
	}
	if (options.help) {
		console.log(USAGE);
		process.exit(0);
	}
	const results = await runRealServerE2E(options);
	const summary = JSON.stringify({ results }, null, 2);
	if (options.out) writeFileSync(options.out, `${summary}\n`);
	if (options.json) console.log(summary);
	const failed = results.some((result) => result.status === "FAIL");
	const skipped = results.some((result) => result.status === "SKIP");
	process.exit(failed ? 1 : skipped ? 77 : 0);
}
