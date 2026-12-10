import type { APIRequestContext, APIResponse } from "@playwright/test";
import { MongoMemoryServer } from "mongodb-memory-server";
import { collections } from "../src/db.js";
import {
	bearer,
	bodyText,
	expect,
	personWithKey,
	test,
} from "./fixtures/harness.js";
import { E2E_GOOGLE_PORT, E2E_PORT } from "./fixtures/run.js";
import {
	closeSeed,
	db,
	resetDb,
	seedVideo,
	uniqueYoutubeId,
} from "./fixtures/seed.js";
import {
	baseServerEnv,
	spawnServer,
	waitForHealthy,
	waitForStatus,
} from "./fixtures/server.js";

interface Collected {
	label: string;
	status: number;
	text: string;
}

const errors: Collected[] = [];

async function collect(label: string, response: APIResponse) {
	if (response.status() >= 400) {
		errors.push({
			label,
			status: response.status(),
			text: await bodyText(response),
		});
	}
	return response;
}

function videoBody(overrides: Record<string, unknown> = {}) {
	const id =
		typeof overrides.youtubeVideoId === "string"
			? overrides.youtubeVideoId
			: uniqueYoutubeId();
	return {
		youtubeVideoId: id,
		link: `https://youtu.be/${id}`,
		title: "Invoice flow walkthrough",
		durationSec: 312,
		...overrides,
	};
}

async function createVideo(
	request: APIRequestContext,
	key: string,
	overrides: Record<string, unknown> = {},
) {
	return collect(
		"create video",
		await request.post("/api/videos", {
			headers: bearer(key),
			data: videoBody(overrides),
		}),
	);
}

test.beforeAll(async () => {
	await resetDb();
});

test.afterAll(async () => {
	await closeSeed();
});

test("API-01: missing or malformed Authorization gives exactly unauthorized", async ({
	request,
}) => {
	const variants: (Record<string, string> | undefined)[] = [
		undefined,
		{ authorization: "" },
		{ authorization: "Bearer" },
		{ authorization: "Bearer " },
		{ authorization: "Basic YW5hOnNlY3JldA==" },
	];
	for (const headers of variants) {
		const response = await collect(
			"API-01",
			await request.get("/api/videos", headers ? { headers } : {}),
		);
		expect(response.status()).toBe(401);
		expect(await bodyText(response)).toBe('{"error":"unauthorized"}');
	}
});

test("API-02: keys are compared exactly", async ({ request }) => {
	const ana = await personWithKey("ana@cosmoxyn.com");
	const key = ana.apiKey;
	expect(
		(await request.get("/api/me", { headers: bearer(key) })).status(),
	).toBe(200);
	for (const value of [
		`Bearer  ${key}`,
		`Bearer ${key}x`,
		`Bearer ${key} ${key}`,
		`Bearer ${key}%0A`,
		`bearer ${key}`,
	]) {
		const response = await collect(
			"API-02",
			await request.get("/api/me", { headers: { authorization: value } }),
		);
		expect(response.status(), value.replace(key, "<key>")).toBe(401);
	}
});

test("API-03: title length 0, 1, 200, 201 code points", async ({ request }) => {
	const ana = await personWithKey("ana@cosmoxyn.com");
	const cases: [string, number][] = [
		["", 400],
		["a", 201],
		["🎬".repeat(200), 201],
		["a".repeat(201), 400],
	];
	for (const [title, status] of cases) {
		const response = await createVideo(request, ana.apiKey, { title });
		expect(response.status()).toBe(status);
		if (status === 400) {
			expect((await response.json()).field).toBe("title");
		}
	}
});

test("API-04: emoji, Hindi, Arabic and script titles come back unchanged", async ({
	request,
}) => {
	const ana = await personWithKey("ana@cosmoxyn.com");
	for (const title of [
		"🎬 Demo 👍🏽 done",
		"चालान प्रक्रिया का डेमो",
		"مرحبا بالعالم",
		"<script>alert(1)</script>",
	]) {
		const created = await createVideo(request, ana.apiKey, { title });
		expect(created.status()).toBe(201);
		const json = await created.json();
		expect(json.title).toBe(title);
		const fetched = await request.get(`/api/videos/${json.id}`, {
			headers: bearer(ana.apiKey),
		});
		expect((await fetched.json()).title).toBe(title);
	}
});

test("API-05: bad links and YouTube IDs name the field", async ({
	request,
}) => {
	const ana = await personWithKey("ana@cosmoxyn.com");
	const id = uniqueYoutubeId();
	const cases: [Record<string, unknown>, string][] = [
		[{ youtubeVideoId: id, link: "https://vimeo.com/12345" }, "link"],
		[
			{ youtubeVideoId: "abcdefghij", link: "https://youtu.be/abcdefghij" },
			"youtubeVideoId",
		],
		[
			{ youtubeVideoId: "abcdefghijkl", link: "https://youtu.be/abcdefghijkl" },
			"youtubeVideoId",
		],
		[{ youtubeVideoId: id, link: "https://youtu.be/zzzzzzzzzzz" }, "link"],
	];
	for (const [overrides, field] of cases) {
		const response = await createVideo(request, ana.apiKey, overrides);
		expect(response.status()).toBe(400);
		expect((await response.json()).field).toBe(field);
	}
});

test("API-06: transcript of 0, 200,000 and 200,001 code points", async ({
	request,
}) => {
	const ana = await personWithKey("ana@cosmoxyn.com");
	const cases: [string, number][] = [
		["", 201],
		["ह".repeat(200_000), 201],
		["a".repeat(200_001), 400],
	];
	for (const [transcript, status] of cases) {
		const response = await createVideo(request, ana.apiKey, { transcript });
		expect(response.status()).toBe(status);
		if (status === 400) {
			expect((await response.json()).field).toBe("transcript");
		}
	}
});

test("API-07: huge, broken and non-JSON bodies are refused and the server lives", async ({
	request,
}) => {
	const ana = await personWithKey("ana@cosmoxyn.com");
	const huge = await collect(
		"API-07 huge",
		await request.post("/api/videos", {
			headers: { ...bearer(ana.apiKey), "content-type": "application/json" },
			data: Buffer.from(
				JSON.stringify(videoBody({ transcript: "x".repeat(4_300_000) })),
			),
		}),
	);
	expect(huge.status()).toBe(413);
	expect((await huge.json()).error).toBe("payload_too_large");

	const video = await request.post("/api/videos", {
		headers: bearer(ana.apiKey),
		data: videoBody(),
	});
	expect(video.status()).toBe(201);
	const hugeComment = await collect(
		"API-07 huge comment",
		await request.post(`/api/videos/${(await video.json()).id}/comments`, {
			headers: { ...bearer(ana.apiKey), "content-type": "application/json" },
			data: Buffer.from(JSON.stringify({ body: "x".repeat(1_100_000) })),
		}),
	);
	expect(hugeComment.status()).toBe(413);
	expect((await hugeComment.json()).error).toBe("payload_too_large");

	const broken = await collect(
		"API-07 broken",
		await request.post("/api/videos", {
			headers: { ...bearer(ana.apiKey), "content-type": "application/json" },
			data: Buffer.from("this is not json"),
		}),
	);
	expect(broken.status()).toBe(400);
	expect((await broken.json()).error).toBe("invalid_json");

	const plain = await collect(
		"API-07 plain",
		await request.post("/api/videos", {
			headers: { ...bearer(ana.apiKey), "content-type": "text/plain" },
			data: Buffer.from("hello"),
		}),
	);
	expect(plain.status()).toBe(400);
	expect((await plain.json()).error).toBe("invalid_content_type");

	expect((await request.get("/healthz")).status()).toBe(200);
});

test("API-08: the same YouTube video from a second user is a conflict", async ({
	request,
}) => {
	const ana = await personWithKey("ana@cosmoxyn.com");
	const raj = await personWithKey("raj@cosmoxyn.com");
	const youtubeVideoId = uniqueYoutubeId();
	const first = await createVideo(request, ana.apiKey, { youtubeVideoId });
	expect(first.status()).toBe(201);
	const second = await createVideo(request, raj.apiKey, { youtubeVideoId });
	expect(second.status()).toBe(409);
	expect((await second.json()).error).toBe("conflict");
	const fetched = await request.get(`/api/videos/${(await first.json()).id}`, {
		headers: bearer(raj.apiKey),
	});
	expect((await fetched.json()).owner.email).toBe("ana@cosmoxyn.com");
});

test("API-09: ten parallel creates make one record", async ({ request }) => {
	const ana = await personWithKey("ana@cosmoxyn.com");
	const youtubeVideoId = uniqueYoutubeId();
	const responses = await Promise.all(
		Array.from({ length: 10 }, () =>
			createVideo(request, ana.apiKey, { youtubeVideoId }),
		),
	);
	const statuses = responses.map((r) => r.status()).sort();
	expect(statuses.filter((s) => s === 201)).toHaveLength(1);
	expect(statuses.filter((s) => s === 200)).toHaveLength(9);
	const ids = new Set(
		await Promise.all(responses.map(async (r) => (await r.json()).id)),
	);
	expect(ids.size).toBe(1);
	expect(
		await collections(await db()).videos.countDocuments({ youtubeVideoId }),
	).toBe(1);
});

test("API-10: lists of 0, 50 and 51 videos", async ({ request }) => {
	for (const [count, firstPage, cursor] of [
		[0, 0, false],
		[50, 50, false],
		[51, 50, true],
	] as const) {
		const owner = await personWithKey(`list${count}@cosmoxyn.com`);
		for (let i = 0; i < count; i++) {
			await seedVideo(owner.id, {
				createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, i)),
			});
		}
		const page1 = await request.get("/api/videos?owner=me", {
			headers: bearer(owner.apiKey),
		});
		const body1 = await page1.json();
		expect(body1.items).toHaveLength(firstPage);
		expect(body1.nextCursor !== null).toBe(cursor);
		if (cursor) {
			const page2 = await request.get(
				`/api/videos?owner=me&cursor=${encodeURIComponent(body1.nextCursor)}`,
				{ headers: bearer(owner.apiKey) },
			);
			const body2 = await page2.json();
			expect(body2.items).toHaveLength(1);
			expect(body2.nextCursor).toBeNull();
		}
	}
});

test("API-11: cursors from another query, edited or garbage are refused", async ({
	request,
}) => {
	const owner = await personWithKey("cursor@cosmoxyn.com");
	await seedVideo(owner.id, { title: "a first" });
	await seedVideo(owner.id, { title: "a second" });
	const first = await request.get("/api/videos?owner=me&q=a&limit=1", {
		headers: bearer(owner.apiKey),
	});
	const cursor: string = (await first.json()).nextCursor;
	expect(cursor).toBeTruthy();
	const flipped = `${cursor.slice(0, 5)}${cursor[5] === "A" ? "B" : "A"}${cursor.slice(6)}`;
	for (const [label, query] of [
		["other query", `q=b&limit=1&cursor=${encodeURIComponent(cursor)}`],
		["edited", `q=a&limit=1&cursor=${encodeURIComponent(flipped)}`],
		["garbage", "q=a&limit=1&cursor=garbage"],
	] as const) {
		const response = await collect(
			`API-11 ${label}`,
			await request.get(`/api/videos?owner=me&${query}`, {
				headers: bearer(owner.apiKey),
			}),
		);
		expect(response.status(), label).toBe(400);
		expect((await response.json()).error).toBe("invalid_cursor");
	}
});

test("API-12: search input never breaks the server", async ({ request }) => {
	const owner = await personWithKey("search@cosmoxyn.com");
	await seedVideo(owner.id, { title: "Weird .*[( title" });
	const cases: [string, number][] = [
		["", 200],
		["x", 200],
		[".*[(", 200],
		["a".repeat(1000), 400],
	];
	for (const [q, status] of cases) {
		const started = Date.now();
		const response = await collect(
			"API-12",
			await request.get(`/api/videos?q=${encodeURIComponent(q)}`, {
				headers: bearer(owner.apiKey),
			}),
		);
		expect(Date.now() - started).toBeLessThan(2_000);
		expect(response.status()).toBe(status);
		if (q === ".*[(") {
			const titles = (await response.json()).items.map(
				(v: { title: string }) => v.title,
			);
			expect(titles).toEqual(["Weird .*[( title"]);
		}
		if (status === 400) expect((await response.json()).field).toBe("q");
	}
});

test("API-13: deleted or unknown videos are 404 for get, rename and delete", async ({
	request,
}) => {
	const owner = await personWithKey("gone@cosmoxyn.com");
	const deleted = await seedVideo(owner.id, { deleted: true });
	for (const id of [deleted.id, "AAAAAAAAAAAAAAAA"]) {
		const headers = bearer(owner.apiKey);
		const get = await collect(
			"API-13",
			await request.get(`/api/videos/${id}`, { headers }),
		);
		const patch = await collect(
			"API-13",
			await request.patch(`/api/videos/${id}`, {
				headers,
				data: { title: "New" },
			}),
		);
		const del = await collect(
			"API-13",
			await request.delete(`/api/videos/${id}`, { headers }),
		);
		expect([get.status(), patch.status(), del.status()]).toEqual([
			404, 404, 404,
		]);
	}
});

test("API-14: comments on deleted videos, blank, 2,000 and 2,001", async ({
	request,
}) => {
	const owner = await personWithKey("talk@cosmoxyn.com");
	const live = await seedVideo(owner.id);
	const gone = await seedVideo(owner.id, { deleted: true });
	const headers = bearer(owner.apiKey);
	const post = async (id: string, body: string) =>
		collect(
			"API-14",
			await request.post(`/api/videos/${id}/comments`, {
				headers,
				data: { body, timeSec: 1 },
			}),
		);
	expect((await post(gone.id, "hello")).status()).toBe(404);
	expect((await post(live.id, "     ")).status()).toBe(400);
	expect((await post(live.id, "é".repeat(2000))).status()).toBe(201);
	expect((await post(live.id, "é".repeat(2001))).status()).toBe(400);
});

test("API-15: request 121 in a minute is rate limited, then allowed again", async ({
	request,
}) => {
	test.setTimeout(120_000);
	const person = await personWithKey("busy@cosmoxyn.com");
	const headers = bearer(person.apiKey);
	for (let i = 1; i <= 120; i++) {
		const response = await request.get("/api/me", { headers });
		expect(response.status(), `request ${i}`).toBe(200);
	}
	const limited = await collect(
		"API-15",
		await request.get("/api/me", { headers }),
	);
	expect(limited.status()).toBe(429);
	expect(await limited.json()).toEqual({ error: "rate_limited" });
	expect(Number(limited.headers()["retry-after"])).toBeGreaterThan(0);
	await new Promise((resolve) => setTimeout(resolve, 61_000));
	expect((await request.get("/api/me", { headers })).status()).toBe(200);
});

test("API-16: a signed-out key stops working", async ({ request }) => {
	const person = await personWithKey("out@cosmoxyn.com");
	const headers = bearer(person.apiKey);
	expect((await request.post("/api/auth/signout", { headers })).status()).toBe(
		204,
	);
	const after = await collect(
		"API-16",
		await request.get("/api/me", { headers }),
	);
	expect(after.status()).toBe(401);
});

test("API-18: /healthz follows MongoDB going down and coming back", async () => {
	test.setTimeout(120_000);
	const mongo = await MongoMemoryServer.create();
	const port = E2E_PORT + 12;
	const server = spawnServer(
		baseServerEnv({
			port,
			mongoUri: mongo.getUri(),
			db: "loom_e2e_health",
			googleUrl: `http://127.0.0.1:${E2E_GOOGLE_PORT}`,
			stateSecret: Buffer.alloc(32, 7).toString("base64"),
		}),
	);
	const url = `http://127.0.0.1:${port}`;
	try {
		await waitForHealthy(url, 30_000);
		await mongo.stop({ doCleanup: false });
		await waitForStatus(url, 503, 10_000);
		const body = await (await fetch(`${url}/healthz`)).text();
		expect(body).toBe('{"ok":false}');
		await mongo.start(true);
		await waitForStatus(url, 200, 30_000);
	} finally {
		await server.stop();
		await mongo.stop();
	}
});

test("API-17: every error body is clean JSON", async () => {
	expect(errors.length).toBeGreaterThan(20);
	for (const error of errors) {
		const parsed = JSON.parse(error.text) as Record<string, unknown>;
		expect(typeof parsed.error, error.label).toBe("string");
		expect(
			Object.keys(parsed).every((k) =>
				["error", "message", "field"].includes(k),
			),
		).toBe(true);
		for (const bad of ["stack", "/Users/", "node_modules", "Mongo", "E11000"]) {
			expect(error.text.includes(bad), `${error.label}: ${bad}`).toBe(false);
		}
		expect(error.text, error.label).not.toMatch(/\bat \S+ \(|\bat \S+:\d+:\d+/);
	}
});
