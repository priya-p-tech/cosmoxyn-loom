import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";

export const MOCK_API_KEY = "loom-e2e-key";
export const MOCK_ACCESS_TOKEN = "ya29.loom-e2e";
export const MOCK_REFRESH_TOKEN = "1//loom-e2e-refresh";
export const MOCK_CHANNEL = {
	id: "UCloomE2Emock0000000001",
	title: "Loom E2E",
};

const ID_ALPHABET =
	"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

function randomId(length) {
	return [...randomBytes(length)]
		.map((byte) => ID_ALPHABET[byte % ID_ALPHABET.length])
		.join("");
}

function send(response, status, body, headers = {}) {
	const text =
		body === undefined
			? ""
			: typeof body === "string"
				? body
				: JSON.stringify(body);
	response.writeHead(status, {
		"Content-Type": "application/json",
		"Content-Length": Buffer.byteLength(text),
		...headers,
	});
	response.end(text);
}

function readBody(request) {
	return new Promise((resolve, reject) => {
		const chunks = [];
		request.on("data", (chunk) => chunks.push(chunk));
		request.on("end", () => resolve(Buffer.concat(chunks)));
		request.on("error", reject);
	});
}

export function parseContentRange(value) {
	const match = /^bytes (?:(\d+)-(\d+)|\*)\/(\d+|\*)$/.exec(value ?? "");
	if (!match) return null;
	return {
		start: match[1] === undefined ? null : Number(match[1]),
		end: match[2] === undefined ? null : Number(match[2]),
		total: match[3] === "*" ? null : Number(match[3]),
	};
}

export function validateNewVideo(body) {
	if (body === null || typeof body !== "object" || Array.isArray(body)) {
		return { error: "invalid_request", field: "body" };
	}
	if (typeof body.youtubeVideoId !== "string" || body.youtubeVideoId === "") {
		return { error: "invalid_request", field: "youtubeVideoId" };
	}
	if (typeof body.link !== "string" || !body.link.startsWith("https://")) {
		return { error: "invalid_request", field: "link" };
	}
	if (typeof body.title !== "string" || body.title.length > 200) {
		return { error: "invalid_request", field: "title" };
	}
	if (
		!Number.isInteger(body.durationSec) ||
		body.durationSec < 0 ||
		body.durationSec > 43_200
	) {
		return { error: "invalid_request", field: "durationSec" };
	}
	if (body.transcript !== undefined && body.transcriptSegments !== undefined) {
		return { error: "invalid_request", field: "transcript" };
	}
	if (body.transcriptSegments !== undefined) {
		const segments = body.transcriptSegments;
		const valid =
			Array.isArray(segments) &&
			segments.length > 0 &&
			segments.every(
				(segment) =>
					typeof segment?.text === "string" &&
					segment.text.length > 0 &&
					segment.text.length <= 2000 &&
					typeof segment.startSec === "number" &&
					typeof segment.endSec === "number" &&
					segment.endSec >= segment.startSec,
			);
		if (!valid)
			return { error: "invalid_request", field: "transcriptSegments" };
	}
	return null;
}

export function videoJson(base, id, body, created) {
	const now = new Date().toISOString();
	return {
		id,
		watchUrl: `${base}/v/${id}`,
		youtubeVideoId: body.youtubeVideoId,
		title: body.title,
		durationSec: body.durationSec,
		channelId: body.channelId ?? null,
		channelTitle: body.channelTitle ?? null,
		owner: { id: "u-e2e", name: "Loom E2E", email: "e2e@cosmoxyn.com" },
		isOwner: true,
		hasTranscript: body.transcriptSegments !== undefined,
		commentCount: 0,
		recordedAt: body.recordedAt ?? null,
		createdAt: created,
		updatedAt: now,
	};
}

export async function startMockYouTube({
	port = 0,
	host = "127.0.0.1",
	apiKey = MOCK_API_KEY,
	accessToken = MOCK_ACCESS_TOKEN,
} = {}) {
	const state = {
		tokenRequests: 0,
		tokenForms: [],
		revoked: [],
		channelRequests: 0,
		inserts: [],
		sessions: new Map(),
		puts: [],
		records: [],
		keyChecks: 0,
		problems: [],
	};
	let base = "";

	function authorized(request, token) {
		return request.headers.authorization === `Bearer ${token}`;
	}

	async function handle(request, response) {
		const url = new URL(request.url ?? "/", base);
		const body = await readBody(request);
		const route = `${request.method} ${url.pathname}`;
		if (route === "POST /token") {
			state.tokenRequests += 1;
			const form = Object.fromEntries(new URLSearchParams(body.toString()));
			state.tokenForms.push(form);
			return send(response, 200, {
				access_token: accessToken,
				expires_in: 3600,
				token_type: "Bearer",
				...(form.grant_type === "authorization_code"
					? { refresh_token: MOCK_REFRESH_TOKEN }
					: {}),
			});
		}
		if (route === "POST /revoke") {
			const token = new URLSearchParams(body.toString()).get("token");
			state.revoked.push(token);
			return send(response, 200, {});
		}
		if (route === "GET /youtube/v3/channels") {
			state.channelRequests += 1;
			if (!authorized(request, accessToken)) {
				return send(response, 401, {
					error: { code: 401, message: "Invalid Credentials" },
				});
			}
			return send(response, 200, {
				items: [
					{ id: MOCK_CHANNEL.id, snippet: { title: MOCK_CHANNEL.title } },
				],
			});
		}
		if (
			route === "POST /upload/youtube/v3/videos" &&
			!url.searchParams.has("upload_id")
		) {
			if (!authorized(request, accessToken)) {
				return send(response, 401, {
					error: { code: 401, message: "Invalid Credentials" },
				});
			}
			let insert = null;
			try {
				insert = JSON.parse(body.toString("utf8"));
			} catch {
				state.problems.push("insert body is not JSON");
			}
			const total = Number(request.headers["x-upload-content-length"]);
			const uploadId = randomId(12);
			state.inserts.push({
				uploadType: url.searchParams.get("uploadType"),
				part: url.searchParams.get("part"),
				total,
				body: insert,
			});
			state.sessions.set(uploadId, {
				total,
				bytes: [],
				received: 0,
				videoId: null,
			});
			return send(response, 200, "", {
				Location: `${base}/upload/youtube/v3/videos?uploadType=resumable&upload_id=${uploadId}`,
			});
		}
		if (route === "PUT /upload/youtube/v3/videos") {
			const session = state.sessions.get(
				url.searchParams.get("upload_id") ?? "",
			);
			if (!session)
				return send(response, 404, {
					error: { code: 404, message: "Not Found" },
				});
			const range = parseContentRange(request.headers["content-range"]);
			state.puts.push({
				range: request.headers["content-range"],
				length: body.length,
			});
			if (!range) {
				state.problems.push(
					`bad Content-Range ${request.headers["content-range"]}`,
				);
				return send(response, 400, {
					error: { code: 400, message: "Bad range" },
				});
			}
			if (range.start !== null) {
				if (range.start !== session.received) {
					state.problems.push(
						`chunk starts at ${range.start}, expected ${session.received}`,
					);
				} else {
					session.bytes.push(body);
					session.received += body.length;
				}
			}
			if (session.received >= session.total) {
				session.videoId ??= randomId(11);
				return send(response, 200, {
					id: session.videoId,
					status: { privacyStatus: "unlisted", uploadStatus: "uploaded" },
				});
			}
			const headers =
				session.received > 0
					? { Range: `bytes=0-${session.received - 1}` }
					: {};
			return send(response, 308, "", headers);
		}
		if (route === "GET /api/me") {
			state.keyChecks += 1;
			if (!authorized(request, apiKey)) {
				return send(response, 401, { error: "unauthorized" });
			}
			return send(response, 200, {
				id: "mock-user",
				name: "Mock User",
				email: "mock@cosmoxyn.com",
				imageUrl: null,
			});
		}
		if (route === "POST /api/videos") {
			if (!authorized(request, apiKey)) {
				return send(response, 401, { error: "unauthorized" });
			}
			let payload = null;
			try {
				payload = JSON.parse(body.toString("utf8"));
			} catch {
				return send(response, 400, { error: "invalid_request", field: "body" });
			}
			const invalid = validateNewVideo(payload);
			state.records.push({ body: payload, rejected: invalid });
			if (invalid) return send(response, 400, invalid);
			const existing = state.records.find(
				(record) =>
					record.id && record.body.youtubeVideoId === payload.youtubeVideoId,
			);
			if (existing) {
				return send(
					response,
					200,
					videoJson(base, existing.id, existing.body, existing.created),
				);
			}
			const record = state.records.at(-1);
			record.id = randomId(16);
			record.created = new Date().toISOString();
			return send(
				response,
				201,
				videoJson(base, record.id, payload, record.created),
			);
		}
		state.problems.push(`unexpected ${route}`);
		return send(response, 404, { error: "not_found" });
	}

	const server = createServer((request, response) => {
		handle(request, response).catch((error) => {
			state.problems.push(String(error));
			if (!response.headersSent) send(response, 500, { error: "internal" });
		});
	});
	await new Promise((resolve) => server.listen(port, host, resolve));
	const address = server.address();
	base = `http://${host}:${address.port}`;

	return {
		base,
		apiKey,
		accessToken,
		state,
		uploadedBytes(videoId) {
			for (const session of state.sessions.values()) {
				if (session.videoId === videoId) return Buffer.concat(session.bytes);
			}
			return null;
		},
		lastRecord() {
			return state.records.at(-1)?.body ?? null;
		},
		close() {
			return new Promise((resolve) => {
				server.closeAllConnections?.();
				server.close(() => resolve());
			});
		},
	};
}

async function main(argv) {
	const portIndex = argv.indexOf("--port");
	const keyIndex = argv.indexOf("--api-key");
	const mock = await startMockYouTube({
		port: portIndex === -1 ? 0 : Number(argv[portIndex + 1]),
		apiKey: keyIndex === -1 ? MOCK_API_KEY : argv[keyIndex + 1],
	});
	console.log(
		JSON.stringify({
			base: mock.base,
			apiKey: mock.apiKey,
			accessToken: mock.accessToken,
			env: {
				LOOM_TEST_YOUTUBE_API_BASE: mock.base,
				LOOM_TEST_YOUTUBE_ACCESS_TOKEN: mock.accessToken,
				LOOM_SERVER_URL: mock.base,
				LOOM_API_KEY: mock.apiKey,
			},
		}),
	);
	const stop = () => mock.close().then(() => process.exit(0));
	process.on("SIGINT", stop);
	process.on("SIGTERM", stop);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
	await main(process.argv.slice(2));
}
