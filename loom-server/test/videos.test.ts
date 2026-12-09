import { MongoServerError, ObjectId } from "mongodb";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { collections } from "../src/db.js";
import { classifyError } from "../src/errors.js";
import {
	SEGMENTS_MAX,
	TRANSCRIPT_MAX,
	VIDEO_BODY_LIMIT,
} from "../src/schemas.js";
import { createTestApp, type TestApp } from "./helpers/app.js";
import {
	bearer,
	createVideo,
	videoBody,
	youtubeId,
} from "./helpers/factories.js";
import { signInWithKey } from "./helpers/signin.js";

interface VideoJson {
	id: string;
	watchUrl: string;
	youtubeVideoId: string;
	title: string;
	isOwner: boolean;
	owner: { id: string; email: string };
	createdAt: string;
	updatedAt: string;
	commentCount: number;
	hasTranscript: boolean;
}

interface VideoList {
	items: VideoJson[];
	nextCursor: string | null;
}

describe("POST /api/videos", () => {
	let t: TestApp;
	let ana: { apiKey: string; userId: string; cookie: string };
	let raj: { apiKey: string; userId: string; cookie: string };

	beforeAll(async () => {
		t = await createTestApp();
		ana = await signInWithKey(t, "ana@cosmoxyn.com");
		raj = await signInWithKey(t, "raj@cosmoxyn.com");
	});

	afterAll(async () => {
		await t.close();
	});

	function post(payload: unknown, key = ana.apiKey) {
		return t.app.inject({
			method: "POST",
			url: "/api/videos",
			headers: bearer(key),
			payload: payload as Record<string, unknown>,
		});
	}

	it("creates a record with a minted watch ID and watch URL (SV-12)", async () => {
		const body = videoBody();
		const response = await post(body);
		expect(response.statusCode).toBe(201);
		const json = response.json() as VideoJson;
		expect(json.id).toMatch(/^[A-Za-z0-9_-]{16}$/);
		expect(json.id).not.toBe(body.youtubeVideoId);
		expect(json.watchUrl).toBe(`http://localhost:8080/v/${json.id}`);
		expect(json.youtubeVideoId).toBe(body.youtubeVideoId);
		expect(json.isOwner).toBe(true);
		expect(json.owner.id).toBe(ana.userId);
		expect(json.owner.email).toBe("ana@cosmoxyn.com");
		expect(json.commentCount).toBe(0);
		expect(json.hasTranscript).toBe(false);
		expect(json).not.toHaveProperty("link");
		expect(json).not.toHaveProperty("transcript");

		const doc = await collections(t.db).videos.findOne({
			youtubeVideoId: body.youtubeVideoId,
		});
		expect(doc?.ownerId.toHexString()).toBe(ana.userId);
		expect(doc?.watchId).toBe(json.id);
		expect(doc?.createdAt).toBeInstanceOf(Date);
		expect(doc?.updatedAt).toBeInstanceOf(Date);
		expect(doc?.deletedAt).toBeNull();
		expect(doc?.link).toBe(body.link);
	});

	it("is idempotent on youtubeVideoId for the same owner (SV-13)", async () => {
		const body = videoBody();
		const first = await post(body);
		const second = await post({ ...body, title: "Changed" });
		expect(first.statusCode).toBe(201);
		expect(second.statusCode).toBe(200);
		expect(second.json().id).toBe(first.json().id);
		expect(second.json().title).toBe(body.title);
		expect(
			await collections(t.db).videos.countDocuments({
				youtubeVideoId: body.youtubeVideoId,
			}),
		).toBe(1);
	});

	it("gives one 201 and nine 200 for ten parallel creates (API-09)", async () => {
		const body = videoBody();
		const responses = await Promise.all(
			Array.from({ length: 10 }, () => post(body)),
		);
		const codes = responses.map((r) => r.statusCode).sort();
		expect(codes).toEqual([200, 200, 200, 200, 200, 200, 200, 200, 200, 201]);
		expect(new Set(responses.map((r) => r.json().id)).size).toBe(1);
	});

	it("refuses a YouTube video already shared by another user (API-08)", async () => {
		const body = videoBody();
		expect((await post(body)).statusCode).toBe(201);
		const response = await post(body, raj.apiKey);
		expect(response.statusCode).toBe(409);
		expect(response.json()).toEqual({
			error: "conflict",
			message: "This YouTube video is already shared by another teammate.",
		});
		const doc = await collections(t.db).videos.findOne({
			youtubeVideoId: body.youtubeVideoId,
		});
		expect(doc?.ownerId.toHexString()).toBe(ana.userId);
	});

	it("revives a soft-deleted record for the same owner", async () => {
		const body = videoBody();
		const created = (await post(body)).json() as VideoJson;
		await t.app.inject({
			method: "DELETE",
			url: `/api/videos/${created.id}`,
			headers: bearer(ana.apiKey),
		});
		const revived = await post({ ...body, title: "Second try" });
		expect(revived.statusCode).toBe(200);
		expect(revived.json().id).toBe(created.id);
		expect(revived.json().title).toBe("Second try");
		const get = await t.app.inject({
			method: "GET",
			url: `/api/videos/${created.id}`,
			headers: bearer(ana.apiKey),
		});
		expect(get.statusCode).toBe(200);
	});

	it.each([
		["link", { link: "https://vimeo.com/123" }],
		["link", { link: "http://youtu.be/ID" }],
		["link", { link: "https://youtu.be/AAAAAAAAAAA" }],
		["link", { link: "https://www.youtube.com/watch?v=AAAAAAAAAAA" }],
		["link", { link: "not a url" }],
		["title", { title: "" }],
		["title", { title: "   " }],
		["title", { title: "a".repeat(201) }],
		["youtubeVideoId", { youtubeVideoId: "short" }],
		["youtubeVideoId", { youtubeVideoId: "a".repeat(12) }],
		["durationSec", { durationSec: -1 }],
		["durationSec", { durationSec: 43201 }],
		["durationSec", { durationSec: "12" }],
		["channelId", { channelId: "x".repeat(65) }],
		["channelTitle", { channelTitle: "x".repeat(201) }],
		["recordedAt", { recordedAt: "yesterday" }],
		["recordedAt", { recordedAt: "2999-01-01T00:00:00.000Z" }],
		["transcript", { transcript: "x".repeat(200_001) }],
		[
			"transcript",
			{
				transcript: "a",
				transcriptSegments: [{ startSec: 0, endSec: 1, text: "a" }],
			},
		],
		[
			"transcriptSegments.0",
			{ transcriptSegments: [{ startSec: 5, endSec: 1, text: "a" }] },
		],
		[
			"transcriptSegments.0.startSec",
			{ transcriptSegments: [{ startSec: -1, endSec: 1, text: "a" }] },
		],
		[
			"transcriptSegments",
			{
				transcriptSegments: Array.from({ length: 101 }, (_, i) => ({
					startSec: i,
					endSec: i + 1,
					text: "x".repeat(2000),
				})),
			},
		],
	])("refuses a bad %s with 400 (SV-14, API-05)", async (field, overrides) => {
		const id = youtubeId();
		const body = { ...videoBody({ youtubeVideoId: id }), ...overrides };
		if (typeof body.link === "string") {
			body.link = body.link.replace("/ID", `/${id}`);
		}
		const response = await post(body);
		expect(response.statusCode).toBe(400);
		const json = response.json();
		expect(json.error).toBe("invalid_request");
		expect(json.field).toBe(field);
		expect(typeof json.message).toBe("string");
		expect(JSON.stringify(json)).not.toContain("xxxxxxxxxx");
	});

	it.each([
		"https://youtu.be/ID",
		"https://www.youtube.com/watch?v=ID",
		"https://youtube.com/watch?v=ID&t=4",
		"https://m.youtube.com/watch?v=ID",
	])("accepts the link form %s", async (link) => {
		const id = youtubeId();
		const response = await post(
			videoBody({ youtubeVideoId: id, link: link.replace("ID", id) }),
		);
		expect(response.statusCode).toBe(201);
	});

	it("measures the title in code points and stores it exactly as sent (API-03, API-04)", async () => {
		const emoji = "😀".repeat(200);
		const ok = await post(videoBody({ title: emoji }));
		expect(ok.statusCode).toBe(201);
		expect(ok.json().title).toBe(emoji);
		const tooLong = await post(videoBody({ title: `${emoji}a` }));
		expect(tooLong.statusCode).toBe(400);
		for (const title of [
			" हिंदी शीर्षक ",
			"عنوان عربي",
			"<script>alert(1)</script>",
		]) {
			const response = await post(videoBody({ title }));
			expect(response.statusCode).toBe(201);
			expect(response.json().title).toBe(title);
		}
	});

	it("accepts transcripts of 0 and 200,000 code points (API-06)", async () => {
		const empty = await post(videoBody({ transcript: "" }));
		expect(empty.statusCode).toBe(201);
		expect(empty.json().hasTranscript).toBe(false);
		const full = await post(videoBody({ transcript: "é".repeat(200_000) }));
		expect(full.statusCode).toBe(201);
		expect(full.json().hasTranscript).toBe(true);
	});

	it("stores sorted, rounded, non-blank segments and their joined text", async () => {
		const response = await post(
			videoBody({
				transcriptSegments: [
					{ startSec: 4.123456, endSec: 6.987654, text: "second line" },
					{ startSec: 2, endSec: 3, text: "   " },
					{ startSec: 1.2, endSec: 3.333, text: "first line" },
				],
			}),
		);
		expect(response.statusCode).toBe(201);
		const id = response.json().id;
		const detail = await t.app.inject({
			method: "GET",
			url: `/api/videos/${id}`,
			headers: bearer(ana.apiKey),
		});
		expect(detail.json().transcriptSegments).toEqual([
			{ startSec: 1.2, endSec: 3.33, text: "first line" },
			{ startSec: 4.12, endSec: 6.99, text: "second line" },
		]);
		expect(detail.json().transcript).toBe("first line\nsecond line");
		expect(detail.json().hasTranscript).toBe(true);
	});

	it("rounds durationSec and defaults recordedAt to now", async () => {
		const { recordedAt: _unused, ...body } = videoBody({ durationSec: 12.6 });
		const response = await post(body);
		expect(response.statusCode).toBe(201);
		expect(response.json().durationSec).toBe(13);
		expect(response.json().recordedAt).toBe(t.clock.now().toISOString());
	});

	it("needs credentials", async () => {
		const response = await t.app.inject({
			method: "POST",
			url: "/api/videos",
			payload: videoBody(),
		});
		expect(response.statusCode).toBe(401);
		expect(response.json()).toEqual({ error: "unauthorized" });
	});

	it("maps malformed JSON and non-JSON bodies (API-07)", async () => {
		const bad = await t.app.inject({
			method: "POST",
			url: "/api/videos",
			headers: { ...bearer(ana.apiKey), "content-type": "application/json" },
			payload: "{not json",
		});
		expect(bad.statusCode).toBe(400);
		expect(bad.json()).toEqual({ error: "invalid_json" });
		const text = await t.app.inject({
			method: "POST",
			url: "/api/videos",
			headers: { ...bearer(ana.apiKey), "content-type": "text/plain" },
			payload: "hello",
		});
		expect(text.statusCode).toBe(400);
		expect(text.json()).toEqual({ error: "invalid_content_type" });
		const big = await t.app.inject({
			method: "POST",
			url: "/api/videos",
			headers: { ...bearer(ana.apiKey), "content-type": "application/json" },
			payload: JSON.stringify({ transcript: "x".repeat(VIDEO_BODY_LIMIT) }),
		});
		expect(big.statusCode).toBe(413);
		expect(big.json()).toEqual({ error: "payload_too_large" });
	});

	describe("transcriptSegments bodies inside the published limits (D10)", () => {
		function segments(count: number, text: string, step = 2.1) {
			return Array.from({ length: count }, (_, i) => ({
				startSec: i * step,
				endSec: i * step + 3,
				text,
			}));
		}

		function joinedLength(items: { text: string }[]): number {
			return [...items.map((item) => item.text).join("\n")].length;
		}

		it("accepts 12,000 Hindi segments that make a body over 1 MiB", async () => {
			const items = segments(12_000, "नमस्ते यह एक बा", 3.6);
			expect(joinedLength(items)).toBe(191_999);
			const body = videoBody({ transcriptSegments: items });
			expect(Buffer.byteLength(JSON.stringify(body))).toBeGreaterThan(
				1_048_576,
			);
			const response = await post(body);
			expect(response.statusCode).toBe(201);
			expect(response.json().hasTranscript).toBe(true);
		});

		it("accepts 20,000 segments whose joined text is 199,999 code points", async () => {
			const items = segments(20_000, "नमस्ते यह");
			expect(items).toHaveLength(SEGMENTS_MAX);
			expect(joinedLength(items)).toBe(199_999);
			const response = await post(videoBody({ transcriptSegments: items }));
			expect(response.statusCode).toBe(201);
			const detail = await t.app.inject({
				method: "GET",
				url: `/api/videos/${response.json().id}`,
				headers: bearer(ana.apiKey),
			});
			expect(detail.json().transcriptSegments).toHaveLength(SEGMENTS_MAX);
			expect([...detail.json().transcript].length).toBe(199_999);
		});

		it("accepts the worst case: 20,000 segments of 4-byte characters at the joined cap", async () => {
			const items = segments(20_000, "😀".repeat(9)).map((item) => ({
				...item,
				startSec: 43_199.99,
				endSec: 43_199.99,
			}));
			items[0] = { ...items[0], text: "😀".repeat(10) } as (typeof items)[0];
			expect(joinedLength(items)).toBe(TRANSCRIPT_MAX);
			const response = await post(
				videoBody({
					durationSec: 43_200,
					title: "😀".repeat(200),
					channelTitle: "😀".repeat(200),
					transcriptSegments: items,
				}),
			);
			expect(response.statusCode).toBe(201);
		});

		it("still refuses 200,001 joined code points with 400, not 413", async () => {
			const items = segments(20_000, "नमस्ते यह");
			items[0] = { ...items[0], text: "नमस्ते यहए" } as (typeof items)[0];
			items[1] = { ...items[1], text: "नमस्ते यहए" } as (typeof items)[0];
			expect(joinedLength(items)).toBe(200_001);
			const response = await post(videoBody({ transcriptSegments: items }));
			expect(response.statusCode).toBe(400);
			expect(response.json().field).toBe("transcriptSegments");
		});

		it("refuses 20,001 segments with 400", async () => {
			const response = await post(
				videoBody({ transcriptSegments: segments(20_001, "a") }),
			);
			expect(response.statusCode).toBe(400);
			expect(response.json().field).toBe("transcriptSegments");
		});

		it("keeps the 1 MiB limit on every other route", async () => {
			const response = await t.app.inject({
				method: "PATCH",
				url: `/api/videos/${(await createVideo(t, ana.apiKey)).id}`,
				headers: {
					...bearer(ana.apiKey),
					"content-type": "application/json",
				},
				payload: JSON.stringify({ title: "x".repeat(1_048_577) }),
			});
			expect(response.statusCode).toBe(413);
			expect(response.json()).toEqual({ error: "payload_too_large" });
		});
	});
});

describe("GET /api/videos", () => {
	let t: TestApp;
	let ana: { apiKey: string; userId: string; cookie: string };
	let raj: { apiKey: string; userId: string; cookie: string };

	beforeAll(async () => {
		t = await createTestApp();
		ana = await signInWithKey(t, "ana@cosmoxyn.com");
		raj = await signInWithKey(t, "raj@cosmoxyn.com");
	});

	afterAll(async () => {
		await t.close();
	});

	async function list(query: string, key = ana.apiKey) {
		return t.app.inject({
			method: "GET",
			url: `/api/videos${query}`,
			headers: bearer(key),
		});
	}

	async function seed(count: number, ownerId: string, prefix: string) {
		const base = t.clock.now().getTime();
		const docs = Array.from({ length: count }, (_, i) => {
			const at = new Date(base - (i % 7 === 0 ? 0 : i) * 1000);
			return {
				_id: new ObjectId(),
				watchId: `${prefix}${String(i).padStart(16 - prefix.length, "0")}`,
				ownerId: new ObjectId(ownerId),
				youtubeVideoId: youtubeId(),
				link: "https://youtu.be/x",
				title: `${prefix} video ${i}`,
				durationSec: 60,
				channelId: null,
				channelTitle: null,
				transcript: null,
				transcriptSegments: null,
				hasTranscript: false,
				commentCount: 0,
				recordedAt: at,
				createdAt: at,
				updatedAt: at,
				deletedAt: null,
			};
		});
		await collections(t.db).videos.insertMany(docs);
	}

	it("pages 120 records as 50 + cursor, 50 + cursor, 20 + null, newest first (SV-15)", async () => {
		await collections(t.db).videos.deleteMany({});
		await seed(120, ana.userId, "page");
		const seen: VideoJson[] = [];
		let cursor: string | null = null;
		const sizes: number[] = [];
		do {
			const query: string =
				cursor === null ? "" : `?cursor=${encodeURIComponent(cursor)}`;
			const response = await list(query);
			expect(response.statusCode).toBe(200);
			const page = response.json() as VideoList;
			sizes.push(page.items.length);
			seen.push(...page.items);
			cursor = page.nextCursor;
		} while (cursor !== null);
		expect(sizes).toEqual([50, 50, 20]);
		expect(new Set(seen.map((v) => v.id)).size).toBe(120);
		const times = seen.map((v) => Date.parse(v.createdAt));
		expect([...times].sort((a, b) => b - a)).toEqual(times);
		expect(seen[0]).not.toHaveProperty("transcript");
	});

	it("gives no cursor for exactly 50 rows and one for 51 (API-10)", async () => {
		await collections(t.db).videos.deleteMany({});
		const empty = (await list("")).json() as VideoList;
		expect(empty).toEqual({ items: [], nextCursor: null });
		await seed(50, ana.userId, "fifty");
		const fifty = (await list("")).json() as VideoList;
		expect(fifty.items).toHaveLength(50);
		expect(fifty.nextCursor).toBeNull();
		await seed(1, ana.userId, "one");
		const first = (await list("")).json() as VideoList;
		expect(first.items).toHaveLength(50);
		expect(first.nextCursor).not.toBeNull();
		const second = (
			await list(`?cursor=${encodeURIComponent(first.nextCursor ?? "")}`)
		).json() as VideoList;
		expect(second.items).toHaveLength(1);
		expect(second.nextCursor).toBeNull();
	});

	it("honours limit and refuses bad values", async () => {
		await collections(t.db).videos.deleteMany({});
		await seed(5, ana.userId, "limit");
		const two = (await list("?limit=2")).json() as VideoList;
		expect(two.items).toHaveLength(2);
		expect(two.nextCursor).not.toBeNull();
		for (const bad of ["0", "51", "abc", "1.5", "-1"]) {
			const response = await list(`?limit=${bad}`);
			expect(response.statusCode).toBe(400);
			expect(response.json().field).toBe("limit");
		}
	});

	it("refuses a cursor from another query, an edited cursor or garbage (API-11)", async () => {
		await collections(t.db).videos.deleteMany({});
		await seed(60, ana.userId, "curs");
		const page = (await list("?q=curs")).json() as VideoList;
		const cursor = page.nextCursor ?? "";
		expect(cursor).not.toBe("");
		const other = await list(`?q=other&cursor=${encodeURIComponent(cursor)}`);
		expect(other.statusCode).toBe(400);
		expect(other.json()).toEqual({ error: "invalid_cursor" });
		const mine = await list(
			`?q=curs&owner=me&cursor=${encodeURIComponent(cursor)}`,
		);
		expect(mine.statusCode).toBe(400);
		const flipped =
			cursor.slice(0, 3) + (cursor[3] === "A" ? "B" : "A") + cursor.slice(4);
		for (const bad of [flipped, "garbage", `${cursor}x`, "a.b.c"]) {
			const response = await list(`?q=curs&cursor=${encodeURIComponent(bad)}`);
			expect(response.statusCode).toBe(400);
			expect(response.json()).toEqual({ error: "invalid_cursor" });
		}
		const ok = await list(`?q=curs&cursor=${encodeURIComponent(cursor)}`);
		expect(ok.statusCode).toBe(200);
	});

	it("searches title or transcript, any case, as a literal substring (SV-16, API-12)", async () => {
		await collections(t.db).videos.deleteMany({});
		const inTitle = await createVideo(t, ana.apiKey, {
			title: "Monthly INVOICE review",
		});
		const inTranscript = await createVideo(t, raj.apiKey, {
			title: "Other",
			transcript: "then we open the Invoices tab",
		});
		const inSegments = await createVideo(t, ana.apiKey, {
			title: "Segments",
			transcriptSegments: [{ startSec: 0, endSec: 2, text: "pay the invoice" }],
		});
		await createVideo(t, ana.apiKey, { title: "Unrelated", transcript: "no" });
		const response = await list("?q=%20invoice%20");
		expect(response.statusCode).toBe(200);
		const ids = (response.json() as VideoList).items.map((v) => v.id).sort();
		expect(ids).toEqual([inTitle.id, inTranscript.id, inSegments.id].sort());

		for (const q of ["", "x", ".*[(", "हिंदी"]) {
			const started = Date.now();
			const res = await list(`?q=${encodeURIComponent(q)}`);
			expect(res.statusCode).toBe(200);
			expect(Date.now() - started).toBeLessThan(2000);
		}
		const literal = (await list(`?q=${encodeURIComponent(".*[(")}`)).json();
		expect(literal.items).toEqual([]);
		const all = (await list("?q=")).json() as VideoList;
		expect(all.items).toHaveLength(4);

		const long = await list(`?q=${"a".repeat(1000)}`);
		expect(long.statusCode).toBe(400);
		expect(long.json().field).toBe("q");
		const hundred = await list(`?q=${encodeURIComponent("😀".repeat(100))}`);
		expect(hundred.statusCode).toBe(200);
	});

	it("filters to the caller's records with owner=me (SV-17)", async () => {
		await collections(t.db).videos.deleteMany({});
		const mine = await createVideo(t, ana.apiKey);
		const theirs = await createVideo(t, raj.apiKey);
		const own = (await list("?owner=me")).json() as VideoList;
		expect(own.items.map((v) => v.id)).toEqual([mine.id]);
		expect(own.items[0]?.isOwner).toBe(true);
		const everyone = (await list("")).json() as VideoList;
		expect(everyone.items.map((v) => v.id).sort()).toEqual(
			[mine.id, theirs.id].sort(),
		);
		const other = everyone.items.find((v) => v.id === theirs.id);
		expect(other?.isOwner).toBe(false);
		expect(other?.owner.email).toBe("raj@cosmoxyn.com");
		const bad = await list("?owner=you");
		expect(bad.statusCode).toBe(400);
		expect(bad.json().field).toBe("owner");
	});

	it("works with a web session cookie", async () => {
		const response = await t.app.inject({
			method: "GET",
			url: "/api/videos",
			headers: { cookie: `loom_session=${ana.cookie}` },
		});
		expect(response.statusCode).toBe(200);
	});
});

describe("GET, PATCH and DELETE /api/videos/:id", () => {
	let t: TestApp;
	let ana: { apiKey: string; userId: string; cookie: string };
	let raj: { apiKey: string; userId: string; cookie: string };

	beforeAll(async () => {
		t = await createTestApp();
		ana = await signInWithKey(t, "ana@cosmoxyn.com");
		raj = await signInWithKey(t, "raj@cosmoxyn.com");
	});

	afterAll(async () => {
		await t.close();
	});

	function call(
		method: "GET" | "PATCH" | "DELETE",
		id: string,
		key: string,
		payload?: Record<string, unknown>,
	) {
		return t.app.inject({
			method,
			url: `/api/videos/${id}`,
			headers: bearer(key),
			...(payload === undefined ? {} : { payload }),
		});
	}

	it("gets a record with its transcript for any signed-in user", async () => {
		const created = await createVideo(t, ana.apiKey, {
			transcript: "hello world",
		});
		const response = await call("GET", created.id, raj.apiKey);
		expect(response.statusCode).toBe(200);
		const json = response.json();
		expect(json.id).toBe(created.id);
		expect(json.transcript).toBe("hello world");
		expect(json.transcriptSegments).toBeNull();
		expect(json.isOwner).toBe(false);
		expect(json).not.toHaveProperty("link");
	});

	it.each(["short", "AAAAAAAAAAAAAAAA", "aaaaaaaaaaaaaaaa!"])(
		"gives 404 for unknown or malformed ID %s (API-13)",
		async (id) => {
			for (const method of ["GET", "PATCH", "DELETE"] as const) {
				const response = await call(
					method,
					encodeURIComponent(id),
					ana.apiKey,
					method === "PATCH" ? { title: "x" } : undefined,
				);
				expect(response.statusCode).toBe(404);
				expect(response.json()).toEqual({ error: "not_found" });
			}
		},
	);

	it("renames for the owner and bumps updatedAt", async () => {
		const created = await createVideo(t, ana.apiKey);
		t.clock.advance(5000);
		const response = await call("PATCH", created.id, ana.apiKey, {
			title: "  New title ",
		});
		expect(response.statusCode).toBe(200);
		expect(response.json().title).toBe("  New title ");
		expect(Date.parse(response.json().updatedAt)).toBeGreaterThan(
			Date.parse(response.json().createdAt),
		);
		const blank = await call("PATCH", created.id, ana.apiKey, { title: " " });
		expect(blank.statusCode).toBe(400);
		expect(blank.json().field).toBe("title");
		const missing = await call("PATCH", created.id, ana.apiKey, {});
		expect(missing.statusCode).toBe(400);
		expect(missing.json().field).toBe("title");
	});

	it("refuses PATCH and DELETE by another user and leaves the record unchanged (SV-18)", async () => {
		const created = await createVideo(t, ana.apiKey, { title: "Keep me" });
		const before = await collections(t.db).videos.findOne({
			watchId: created.id,
		});
		const patch = await call("PATCH", created.id, raj.apiKey, {
			title: "Hijack",
		});
		expect(patch.statusCode).toBe(403);
		expect(patch.json()).toEqual({ error: "forbidden" });
		const badBody = await call("PATCH", created.id, raj.apiKey, { title: "" });
		expect(badBody.statusCode).toBe(403);
		const del = await call("DELETE", created.id, raj.apiKey);
		expect(del.statusCode).toBe(403);
		const after = await collections(t.db).videos.findOne({
			watchId: created.id,
		});
		expect(after).toEqual(before);
	});

	it("soft-deletes for the owner: hidden from list and get, doc kept (SV-19)", async () => {
		const created = await createVideo(t, ana.apiKey);
		const del = await call("DELETE", created.id, ana.apiKey);
		expect(del.statusCode).toBe(204);
		expect(del.body).toBe("");
		expect((await call("GET", created.id, ana.apiKey)).statusCode).toBe(404);
		expect((await call("DELETE", created.id, ana.apiKey)).statusCode).toBe(404);
		expect(
			(await call("PATCH", created.id, ana.apiKey, { title: "x" })).statusCode,
		).toBe(404);
		const listed = await t.app.inject({
			method: "GET",
			url: "/api/videos",
			headers: bearer(ana.apiKey),
		});
		expect(
			(listed.json() as VideoList).items.some((v) => v.id === created.id),
		).toBe(false);
		const doc = await collections(t.db).videos.findOne({
			watchId: created.id,
		});
		expect(doc?.deletedAt).toBeInstanceOf(Date);
	});

	it("checks Origin for cookie-authenticated writes", async () => {
		const created = await createVideo(t, ana.apiKey);
		const cookie = `loom_session=${ana.cookie}`;
		const noOrigin = await t.app.inject({
			method: "PATCH",
			url: `/api/videos/${created.id}`,
			headers: { cookie },
			payload: { title: "x" },
		});
		expect(noOrigin.statusCode).toBe(403);
		const evil = await t.app.inject({
			method: "PATCH",
			url: `/api/videos/${created.id}`,
			headers: { cookie, origin: "https://evil.com" },
			payload: { title: "x" },
		});
		expect(evil.statusCode).toBe(403);
		const ok = await t.app.inject({
			method: "PATCH",
			url: `/api/videos/${created.id}`,
			headers: { cookie, origin: "http://localhost:8080" },
			payload: { title: "x" },
		});
		expect(ok.statusCode).toBe(200);
	});
});

describe("search timeout", () => {
	it("maps MaxTimeMSExpired to 503 unavailable (D9)", () => {
		const error = new MongoServerError({
			message: "operation exceeded time limit",
			code: 50,
			codeName: "MaxTimeMSExpired",
		});
		expect(classifyError(error)).toEqual({
			status: 503,
			body: { error: "unavailable" },
			unexpected: false,
		});
	});
});
