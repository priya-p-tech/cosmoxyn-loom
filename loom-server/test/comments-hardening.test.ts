import { ObjectId } from "mongodb";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { COMMENT_LIST_MAX } from "../src/comment-list.js";
import { type CommentDoc, collections } from "../src/db.js";
import { createTestApp, type TestApp } from "./helpers/app.js";
import { bearer, createVideo } from "./helpers/factories.js";
import { signInWithKey } from "./helpers/signin.js";

interface CommentJson {
	id: string;
	parentId: string | null;
	timeSec: number | null;
	body: string;
	deleted: boolean;
}

type Person = { apiKey: string; userId: string; cookie: string };

const KEY_A = "k-0123456789abcdef-A";
const KEY_B = "k-0123456789abcdef-B";

describe("comment hardening", () => {
	let t: TestApp;
	let ana: Person;
	let raj: Person;

	beforeAll(async () => {
		t = await createTestApp();
		ana = await signInWithKey(t, "ana@cosmoxyn.com");
		raj = await signInWithKey(t, "raj@cosmoxyn.com");
	});

	afterAll(async () => {
		await t.close();
	});

	function add(
		videoId: string,
		payload: Record<string, unknown>,
		key: string,
		idempotencyKey?: string,
	) {
		return t.app.inject({
			method: "POST",
			url: `/api/videos/${videoId}/comments`,
			headers:
				idempotencyKey === undefined
					? bearer(key)
					: { ...bearer(key), "idempotency-key": idempotencyKey },
			payload,
		});
	}

	async function list(videoId: string): Promise<CommentJson[]> {
		const response = await t.app.inject({
			method: "GET",
			url: `/api/videos/${videoId}/comments`,
			headers: bearer(ana.apiKey),
		});
		expect(response.statusCode).toBe(200);
		return (response.json() as { items: CommentJson[] }).items;
	}

	async function commentCount(watchId: string) {
		const doc = await collections(t.db).videos.findOne({ watchId });
		return doc?.commentCount;
	}

	describe("Idempotency-Key on POST /api/videos/:id/comments", () => {
		it("a retried comment POST with the same key makes one comment", async () => {
			const video = await createVideo(t, ana.apiKey);
			const payload = { body: "Total looks wrong", timeSec: 12 };
			const first = await add(video.id, payload, ana.apiKey, KEY_A);
			const second = await add(video.id, payload, ana.apiKey, KEY_A);
			expect(first.statusCode).toBe(201);
			expect(second.statusCode).toBe(201);
			expect(second.json()).toEqual(first.json());
			expect(await commentCount(video.id)).toBe(1);
			expect(await list(video.id)).toHaveLength(1);
		});

		it("parallel POSTs with one key make one comment", async () => {
			const video = await createVideo(t, ana.apiKey);
			const responses = await Promise.all(
				Array.from({ length: 6 }, () =>
					add(
						video.id,
						{ body: "race", timeSec: 1 },
						ana.apiKey,
						"k-parallel-race-0001",
					),
				),
			);
			const ids = new Set(responses.map((r) => r.json().id));
			expect(responses.map((r) => r.statusCode)).toEqual(Array(6).fill(201));
			expect(ids.size).toBe(1);
			expect(await list(video.id)).toHaveLength(1);
			expect(await commentCount(video.id)).toBe(1);
		});

		it("without a key two identical POSTs make two comments", async () => {
			const video = await createVideo(t, ana.apiKey);
			await add(video.id, { body: "twice", timeSec: 1 }, ana.apiKey);
			await add(video.id, { body: "twice", timeSec: 1 }, ana.apiKey);
			expect(await list(video.id)).toHaveLength(2);
		});

		it("scopes keys to the author", async () => {
			const video = await createVideo(t, ana.apiKey);
			const a = await add(
				video.id,
				{ body: "x", timeSec: 1 },
				ana.apiKey,
				KEY_B,
			);
			const b = await add(
				video.id,
				{ body: "x", timeSec: 1 },
				raj.apiKey,
				KEY_B,
			);
			expect(a.statusCode).toBe(201);
			expect(b.statusCode).toBe(201);
			expect(a.json().id).not.toBe(b.json().id);
		});

		it("refuses a reused key for a different comment with 409", async () => {
			const video = await createVideo(t, ana.apiKey);
			const other = await createVideo(t, ana.apiKey);
			const key = "k-reused-for-something-else";
			expect(
				(await add(video.id, { body: "one", timeSec: 1 }, ana.apiKey, key))
					.statusCode,
			).toBe(201);
			for (const [id, payload] of [
				[video.id, { body: "two", timeSec: 1 }],
				[video.id, { body: "one", timeSec: 2 }],
				[other.id, { body: "one", timeSec: 1 }],
			] as const) {
				const response = await add(id, payload, ana.apiKey, key);
				expect(response.statusCode).toBe(409);
				expect(response.json().error).toBe("conflict");
			}
			expect(await list(video.id)).toHaveLength(1);
			expect(await list(other.id)).toHaveLength(0);
		});

		it("compares the trimmed body when replaying", async () => {
			const video = await createVideo(t, ana.apiKey);
			const key = "k-trimmed-body-replay";
			const first = await add(
				video.id,
				{ body: " hi ", timeSec: 1 },
				ana.apiKey,
				key,
			);
			const again = await add(
				video.id,
				{ body: "hi", timeSec: 1 },
				ana.apiKey,
				key,
			);
			expect(again.statusCode).toBe(201);
			expect(again.json().id).toBe(first.json().id);
		});

		it("replays a reply even after its parent was deleted", async () => {
			const video = await createVideo(t, ana.apiKey);
			const parent = await add(video.id, { body: "p", timeSec: 3 }, raj.apiKey);
			const key = "k-reply-after-parent-gone";
			const payload = { body: "r", parentId: parent.json().id };
			const reply = await add(video.id, payload, ana.apiKey, key);
			expect(reply.statusCode).toBe(201);
			await t.app.inject({
				method: "DELETE",
				url: `/api/comments/${parent.json().id}`,
				headers: bearer(raj.apiKey),
			});
			const again = await add(video.id, payload, ana.apiKey, key);
			expect(again.statusCode).toBe(201);
			expect(again.json().id).toBe(reply.json().id);
			expect(await commentCount(video.id)).toBe(1);
		});

		it("gives 409 when the comment made with that key was deleted since", async () => {
			const video = await createVideo(t, ana.apiKey);
			const key = "k-deleted-in-between";
			const first = await add(
				video.id,
				{ body: "x", timeSec: 1 },
				ana.apiKey,
				key,
			);
			await t.app.inject({
				method: "DELETE",
				url: `/api/comments/${first.json().id}`,
				headers: bearer(ana.apiKey),
			});
			const again = await add(
				video.id,
				{ body: "x", timeSec: 1 },
				ana.apiKey,
				key,
			);
			expect(again.statusCode).toBe(409);
			expect(await list(video.id)).toHaveLength(0);
			expect(await commentCount(video.id)).toBe(0);
		});

		it("refuses a malformed key with 400", async () => {
			const video = await createVideo(t, ana.apiKey);
			for (const key of [
				"short",
				"x".repeat(65),
				"has space in it here",
				"bad/key/0123456789",
				"",
			]) {
				const response = await add(
					video.id,
					{ body: "x", timeSec: 1 },
					ana.apiKey,
					key,
				);
				expect(response.statusCode, key).toBe(400);
				expect(response.json().error).toBe("invalid_request");
			}
			expect(await list(video.id)).toHaveLength(0);
		});

		it("never stores or echoes the key in comment JSON", async () => {
			const video = await createVideo(t, ana.apiKey);
			const response = await add(
				video.id,
				{ body: "x", timeSec: 1 },
				ana.apiKey,
				"k-not-in-json-0001",
			);
			expect(JSON.stringify(response.json())).not.toContain("k-not-in-json");
			expect(JSON.stringify(await list(video.id))).not.toContain(
				"k-not-in-json",
			);
		});
	});

	describe(`the ${COMMENT_LIST_MAX}-comment cap`, () => {
		async function seed(
			videoWatchId: string,
			count: number,
			extra: (i: number) => Partial<CommentDoc> = () => ({}),
		) {
			const video = await collections(t.db).videos.findOne({
				watchId: videoWatchId,
			});
			if (!video) throw new Error("no video");
			const base = t.clock.now().getTime() - 10_000_000;
			const docs: CommentDoc[] = Array.from({ length: count }, (_, i) => ({
				_id: new ObjectId(),
				videoId: video._id,
				authorId: new ObjectId(raj.userId),
				parentId: null,
				timeSec: i % 300,
				body: `seed ${i}`,
				createdAt: new Date(base + i * 1000),
				editedAt: null,
				deletedAt: null,
				...extra(i),
			}));
			await collections(t.db).comments.insertMany(docs);
			await collections(t.db).videos.updateOne(
				{ _id: video._id },
				{ $inc: { commentCount: count } },
			);
			return { video, docs };
		}

		it("at the cap the newest comment is still listed", async () => {
			const video = await createVideo(t, ana.apiKey);
			await seed(video.id, COMMENT_LIST_MAX);
			const created = await add(
				video.id,
				{ body: "newest", timeSec: 5 },
				ana.apiKey,
			);
			expect(created.statusCode).toBe(201);
			const items = await list(video.id);
			expect(items).toHaveLength(COMMENT_LIST_MAX);
			expect(items.at(-1)?.id).toBe(created.json().id);
			expect(items.some((item) => item.body === "seed 0")).toBe(false);
			expect(items[0]?.body).toBe("seed 1");
		});

		it("a deleted-parent placeholder never pushes out the newest live comment", async () => {
			const video = await createVideo(t, ana.apiKey);
			const parentId = new ObjectId();
			const { docs } = await seed(video.id, COMMENT_LIST_MAX - 1, (i) =>
				i === 0
					? { _id: parentId, deletedAt: t.clock.now() }
					: i === 1
						? { parentId, timeSec: null }
						: {},
			);
			expect(docs[0]?._id.equals(parentId)).toBe(true);
			const created = await add(
				video.id,
				{ body: "newest", timeSec: 5 },
				ana.apiKey,
			);
			const items = await list(video.id);
			expect(items.length).toBeLessThanOrEqual(COMMENT_LIST_MAX);
			expect(items.at(-1)?.id).toBe(created.json().id);
			expect(items[0]).toMatchObject({
				id: parentId.toHexString(),
				deleted: true,
			});
			expect(items[1]?.parentId).toBe(parentId.toHexString());
		});

		it("with 2,000 live comments a reply to an old deleted parent is dropped, not the newest", async () => {
			const video = await createVideo(t, ana.apiKey);
			const parentId = new ObjectId();
			await seed(video.id, COMMENT_LIST_MAX + 1, (i) =>
				i === 0
					? { _id: parentId, deletedAt: t.clock.now() }
					: i === 1
						? { parentId, timeSec: null }
						: {},
			);
			const items = await list(video.id);
			expect(items).toHaveLength(COMMENT_LIST_MAX - 1);
			expect(items.at(-1)?.body).toBe(`seed ${COMMENT_LIST_MAX}`);
			expect(items.some((item) => item.id === parentId.toHexString())).toBe(
				false,
			);
			expect(items.some((item) => item.parentId !== null)).toBe(false);
		});

		it("never lists a reply without its parent, even when the parent is older than the window", async () => {
			const video = await createVideo(t, ana.apiKey);
			const parentId = new ObjectId();
			await seed(video.id, COMMENT_LIST_MAX + 10, (i) =>
				i === 0
					? { _id: parentId }
					: i === COMMENT_LIST_MAX + 9
						? { parentId, timeSec: null, body: "late reply" }
						: {},
			);
			const items = await list(video.id);
			expect(items).toHaveLength(COMMENT_LIST_MAX);
			const ids = new Set(items.map((item) => item.id));
			for (const item of items) {
				if (item.parentId !== null) expect(ids.has(item.parentId)).toBe(true);
			}
			expect(items.at(-1)?.body).toBe("late reply");
			expect(items[0]).toMatchObject({
				id: parentId.toHexString(),
				deleted: false,
				body: "seed 0",
			});
		});

		it("lists in createdAt order with _id as the tie-break", async () => {
			const video = await createVideo(t, ana.apiKey);
			const at = new Date(t.clock.now().getTime() - 5_000);
			await seed(video.id, 5, () => ({ createdAt: at }));
			const items = await list(video.id);
			const ids = items.map((item) => item.id);
			expect(ids).toEqual([...ids].sort());
		});
	});
});
