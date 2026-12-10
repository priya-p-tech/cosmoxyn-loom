import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";

export const CHUNK_SIZE = 8 * 1024 * 1024;
export const SCOPES = [
	"openid",
	"email",
	"https://www.googleapis.com/auth/youtube.upload",
	"https://www.googleapis.com/auth/youtube.readonly",
];
const CALLBACK_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_RETRIES = 5;

const PRODUCTION = {
	auth: "https://accounts.google.com/o/oauth2/v2/auth",
	token: "https://oauth2.googleapis.com/token",
	revoke: "https://oauth2.googleapis.com/revoke",
	api: "https://www.googleapis.com/youtube/v3",
	upload: "https://www.googleapis.com/upload/youtube/v3/videos",
};

const USAGE = `Usage: node scripts/loom-spike-youtube-upload.mjs --file <video.mp4> [--title "Loom spike S3"] [--keep-token]

Needs LOOM_GOOGLE_DESKTOP_CLIENT_ID and LOOM_GOOGLE_DESKTOP_CLIENT_SECRET in the environment
(set -a; . ./.env.loom; set +a). Opens Google sign-in in the browser, uploads the file as Unlisted
and prints one JSON line. Tokens, the code, the verifier and the session URL are never printed.`;

export class SpikeError extends Error {}

function base64url(bytes) {
	return Buffer.from(bytes).toString("base64url");
}

export function pkce() {
	const verifier = base64url(randomBytes(64));
	const challenge = base64url(createHash("sha256").update(verifier).digest());
	return { verifier, challenge };
}

export function newState() {
	return base64url(randomBytes(32));
}

export function endpointsFrom(env) {
	const base = env.LOOM_SPIKE_TEST_GOOGLE_BASE;
	if (!base) return PRODUCTION;
	let url;
	try {
		url = new URL(base);
	} catch {
		throw new SpikeError(
			"LOOM_SPIKE_TEST_GOOGLE_BASE must be http://127.0.0.1:<port>",
		);
	}
	if (
		url.protocol !== "http:" ||
		!["127.0.0.1", "localhost"].includes(url.hostname) ||
		url.port === "" ||
		url.username ||
		url.password
	)
		throw new SpikeError(
			"LOOM_SPIKE_TEST_GOOGLE_BASE must be http://127.0.0.1:<port> or http://localhost:<port>",
		);
	const origin = url.origin;
	return {
		auth: `${origin}/o/oauth2/v2/auth`,
		token: `${origin}/token`,
		revoke: `${origin}/revoke`,
		api: `${origin}/youtube/v3`,
		upload: `${origin}/upload/youtube/v3/videos`,
	};
}

export function authorizationUrl({
	endpoints,
	clientId,
	redirectUri,
	challenge,
	state,
}) {
	const url = new URL(endpoints.auth);
	url.search = new URLSearchParams({
		client_id: clientId,
		redirect_uri: redirectUri,
		response_type: "code",
		scope: SCOPES.join(" "),
		code_challenge: challenge,
		code_challenge_method: "S256",
		state,
		access_type: "offline",
		prompt: "consent select_account",
	}).toString();
	return url.toString();
}

function page(title) {
	return `<!doctype html><meta charset="utf-8"><title>${title}</title><p>${title}</p>`;
}

export async function startCallback({
	state,
	timeoutMs = CALLBACK_TIMEOUT_MS,
}) {
	let settleCode;
	const code = new Promise((resolve, reject) => {
		settleCode = { resolve, reject };
	});
	let timer;
	const server = createServer((request, response) => {
		const url = new URL(request.url ?? "/", "http://127.0.0.1");
		if (url.pathname !== "/") {
			response.writeHead(404).end();
			return;
		}
		const answer = (status, title) => {
			response.writeHead(status, {
				"Content-Type": "text/html; charset=utf-8",
				Connection: "close",
			});
			response.end(page(title));
		};
		if (url.searchParams.get("state") !== state) {
			answer(400, "This sign-in link does not match. Close this tab.");
			return;
		}
		const error = url.searchParams.get("error");
		const received = url.searchParams.get("code");
		if (error) {
			answer(200, "Sign-in was not completed. You can close this tab.");
			finish(() =>
				settleCode.reject(new SpikeError(`Google returned error=${error}`)),
			);
			return;
		}
		if (!received) {
			answer(400, "The sign-in answer has no code. Close this tab.");
			return;
		}
		answer(200, "Signed in. You can close this tab.");
		finish(() => settleCode.resolve(received));
	});
	const finish = (settle) => {
		clearTimeout(timer);
		server.close();
		settle();
	};
	await new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", resolve);
	});
	timer = setTimeout(
		() =>
			finish(() =>
				settleCode.reject(
					new SpikeError("No sign-in answer within 10 minutes"),
				),
			),
		timeoutMs,
	);
	return {
		redirectUri: `http://127.0.0.1:${server.address().port}`,
		code,
	};
}

async function googleJson(response) {
	const text = await response.text();
	try {
		return JSON.parse(text);
	} catch {
		return {};
	}
}

function googleReason(body) {
	return (
		body?.error?.errors?.[0]?.reason ??
		body?.error_description ??
		(typeof body?.error === "string" ? body.error : body?.error?.message) ??
		"unknown"
	);
}

export async function exchangeCode({
	endpoints,
	clientId,
	clientSecret,
	redirectUri,
	code,
	verifier,
}) {
	const response = await fetch(endpoints.token, {
		method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({
			code,
			client_id: clientId,
			client_secret: clientSecret,
			redirect_uri: redirectUri,
			grant_type: "authorization_code",
			code_verifier: verifier,
		}),
	});
	const body = await googleJson(response);
	if (!response.ok || typeof body.access_token !== "string")
		throw new SpikeError(
			`Token exchange failed: HTTP ${response.status} ${googleReason(body)}`,
		);
	return {
		accessToken: body.access_token,
		refreshToken:
			typeof body.refresh_token === "string" ? body.refresh_token : null,
	};
}

export async function myChannel({ endpoints, accessToken }) {
	const response = await fetch(
		`${endpoints.api}/channels?part=snippet&mine=true`,
		{ headers: { Authorization: `Bearer ${accessToken}` } },
	);
	const body = await googleJson(response);
	if (!response.ok)
		throw new SpikeError(
			`channels.list failed: HTTP ${response.status} ${googleReason(body)}`,
		);
	const channel = body.items?.[0];
	if (!channel)
		throw new SpikeError("channels.list: no channel on this account");
	return { channelId: channel.id, channelTitle: channel.snippet?.title ?? "" };
}

export function insertBody(title) {
	return {
		snippet: { title, categoryId: "22" },
		status: {
			privacyStatus: "unlisted",
			selfDeclaredMadeForKids: false,
			embeddable: true,
		},
	};
}

function sameOrigin(location, upload) {
	try {
		const url = new URL(location);
		return (
			url.origin === new URL(upload).origin && !url.username && !url.password
		);
	} catch {
		return false;
	}
}

async function startSession({ endpoints, accessToken, title, size }) {
	const response = await fetch(
		`${endpoints.upload}?uploadType=resumable&part=snippet,status`,
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${accessToken}`,
				"Content-Type": "application/json; charset=UTF-8",
				"X-Upload-Content-Length": String(size),
				"X-Upload-Content-Type": "video/mp4",
			},
			body: JSON.stringify(insertBody(title)),
		},
	);
	if (!response.ok) {
		const body = await googleJson(response);
		throw new SpikeError(
			`videos.insert failed: HTTP ${response.status} ${googleReason(body)}`,
		);
	}
	await response.arrayBuffer();
	const location = response.headers.get("location");
	if (!location || !sameOrigin(location, endpoints.upload))
		throw new SpikeError("videos.insert answered without a usable session");
	return location;
}

function confirmedEnd(range) {
	const match = /^bytes=0-(\d+)$/.exec(range ?? "");
	return match ? Number(match[1]) + 1 : 0;
}

async function queryOffset(session, accessToken, size) {
	const response = await fetch(session, {
		method: "PUT",
		headers: {
			Authorization: `Bearer ${accessToken}`,
			"Content-Range": `bytes */${size}`,
		},
	});
	if (response.status === 200 || response.status === 201)
		return { done: await googleJson(response) };
	await response.arrayBuffer();
	if (response.status !== 308)
		throw new SpikeError(`Upload status check failed: HTTP ${response.status}`);
	return { offset: confirmedEnd(response.headers.get("range")) };
}

export async function resumableUpload({
	endpoints,
	accessToken,
	title,
	file,
	chunkSize = CHUNK_SIZE,
	onProgress = () => {},
}) {
	const bytes = readFileSync(file);
	const size = bytes.length;
	const session = await startSession({ endpoints, accessToken, title, size });
	let offset = 0;
	let failures = 0;
	while (true) {
		const end = Math.min(offset + chunkSize, size);
		let response;
		try {
			response = await fetch(session, {
				method: "PUT",
				headers: {
					Authorization: `Bearer ${accessToken}`,
					"Content-Length": String(end - offset),
					"Content-Range": `bytes ${offset}-${end - 1}/${size}`,
				},
				body: bytes.subarray(offset, end),
			});
		} catch (error) {
			response = { status: 0, error };
		}
		if (response.status === 200 || response.status === 201) {
			onProgress(100);
			return googleJson(response);
		}
		if (response.status === 308) {
			await response.arrayBuffer();
			offset = confirmedEnd(response.headers.get("range"));
			failures = 0;
			onProgress(Math.floor((offset / size) * 100));
			continue;
		}
		const retryable = response.status === 0 || response.status >= 500;
		if (!retryable || failures >= MAX_RETRIES) {
			const body = response.status ? await googleJson(response) : {};
			throw new SpikeError(
				`Upload failed: ${response.status ? `HTTP ${response.status} ${googleReason(body)}` : "network error"}`,
			);
		}
		if (response.status) await response.arrayBuffer();
		failures += 1;
		await new Promise((resolve) => setTimeout(resolve, 250 * 2 ** failures));
		const status = await queryOffset(session, accessToken, size);
		if (status.done) {
			onProgress(100);
			return status.done;
		}
		offset = status.offset;
	}
}

export async function revoke({ endpoints, token }) {
	const response = await fetch(endpoints.revoke, {
		method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({ token }),
	});
	await response.arrayBuffer();
	return response.ok;
}

export function parseSpikeArgs(argv) {
	const options = { keepToken: false, title: "Loom spike S3" };
	for (let index = 0; index < argv.length; index += 1) {
		const arg = argv[index];
		if (arg === "--keep-token") options.keepToken = true;
		else if (arg === "--help" || arg === "-h") options.help = true;
		else if (arg === "--file" || arg === "--title") {
			const value = argv[index + 1];
			if (!value || value.startsWith("--"))
				throw new SpikeError(`${arg} needs a value`);
			options[arg.slice(2)] = value;
			index += 1;
		} else throw new SpikeError(`unknown option: ${arg}`);
	}
	return options;
}

function openInBrowser(url) {
	const [command, args] =
		process.platform === "darwin"
			? ["open", [url]]
			: process.platform === "win32"
				? ["cmd", ["/c", "start", "", url]]
				: ["xdg-open", [url]];
	const child = spawn(command, args, { stdio: "ignore", detached: true });
	child.on("error", () => {});
	child.unref();
}

export async function runSpike(argv, deps = {}) {
	const env = deps.env ?? process.env;
	const log = deps.log ?? ((line) => process.stderr.write(`${line}\n`));
	const print = deps.print ?? ((line) => process.stdout.write(`${line}\n`));
	const openBrowser = deps.openBrowser ?? openInBrowser;
	const options = parseSpikeArgs(argv);
	if (options.help) {
		log(USAGE);
		return 0;
	}
	if (!options.file) throw new SpikeError("--file is required");
	if (!statSync(options.file, { throwIfNoEntry: false })?.isFile())
		throw new SpikeError(`${options.file} is not a file`);
	const clientId = env.LOOM_GOOGLE_DESKTOP_CLIENT_ID;
	const clientSecret = env.LOOM_GOOGLE_DESKTOP_CLIENT_SECRET;
	const missing = [
		["LOOM_GOOGLE_DESKTOP_CLIENT_ID", clientId],
		["LOOM_GOOGLE_DESKTOP_CLIENT_SECRET", clientSecret],
	]
		.filter(([, value]) => !value)
		.map(([name]) => name);
	if (missing.length > 0)
		throw new SpikeError(
			`${missing.join(" and ")} not set (set -a; . ./.env.loom; set +a)`,
		);
	const endpoints = endpointsFrom(env);
	const { verifier, challenge } = pkce();
	const state = newState();
	const callback = await startCallback({
		state,
		timeoutMs: deps.callbackTimeoutMs,
	});
	const url = authorizationUrl({
		endpoints,
		clientId,
		redirectUri: callback.redirectUri,
		challenge,
		state,
	});
	log(`Sign in to Google in the browser. If it did not open, visit:\n${url}`);
	openBrowser(url);
	const code = await callback.code;
	const tokens = await exchangeCode({
		endpoints,
		clientId,
		clientSecret,
		redirectUri: callback.redirectUri,
		code,
		verifier,
	});
	try {
		const channel = await myChannel({
			endpoints,
			accessToken: tokens.accessToken,
		});
		log(`Channel: ${channel.channelTitle} (${channel.channelId})`);
		let last = -1;
		const video = await resumableUpload({
			endpoints,
			accessToken: tokens.accessToken,
			title: options.title,
			file: options.file,
			chunkSize: deps.chunkSize,
			onProgress: (percent) => {
				if (percent !== last) log(`upload ${percent}%`);
				last = percent;
			},
		});
		print(
			JSON.stringify({
				videoId: video.id ?? null,
				channelId: channel.channelId,
				channelTitle: channel.channelTitle,
				privacyStatus: video.status?.privacyStatus ?? null,
				uploadStatus: video.status?.uploadStatus ?? null,
			}),
		);
	} finally {
		const token = tokens.refreshToken ?? tokens.accessToken;
		if (options.keepToken)
			log("--keep-token: the refresh token was not revoked");
		else if (await revoke({ endpoints, token }).catch(() => false))
			log("Token revoked");
		else
			log("Could not revoke the token; remove access at myaccount.google.com");
	}
	return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
	runSpike(process.argv.slice(2)).then(
		(code) => process.exit(code),
		(error) => {
			process.stderr.write(
				`error: ${error instanceof SpikeError ? error.message : String(error)}\n`,
			);
			process.exit(1);
		},
	);
}
