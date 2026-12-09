import { ObjectId } from "mongodb";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { collections } from "../src/db.js";
import { createTestApp, type TestApp } from "./helpers/app.js";
import { bearer, createVideo } from "./helpers/factories.js";
import { signInWithKey } from "./helpers/signin.js";

interface CommentJson {
	id: string;
	videoId: string;
	parentId: string | null;
	timeSec: number | null;
	body: string;
	author: { id: string; email: string } | null;
	isAuthor: boolean;
	createdAt: string;
	editedAt: string | null;
	deleted: boolean;
}

type Person = { apiKey: string; userId: string; cookie: string };

describe("comments", () => {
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

	function add(videoId: string, payload: Record<string, unknown>, key: string) {
		return t.app.inject({
			method: "POST",
			url: `/api/videos/${videoId}/comments`,
			headers: bearer(key),
			payload,
		});
	}

	async function list(videoId: string, key = ana.apiKey) {
		const response = await t.app.inject({
			method: "GET",
			url: `/api/videos/${videoId}/comments`,
			headers: bearer(key),
		});
		return response;
	}

	function edit(id: string, payload: Record<string, unknown>, key: string) {
		return t.app.inject({
			method: "PATCH",
			url: `/api/comments/${id}`,
			headers: bearer(key),
			payload,
		});
	}

	function remove(id: string, key: string) {
		return t.app.inject({
			method: "DELETE",
			url: `/api/comments/${id}`,
			headers: bearer(key),
		});
	}

	async function commentCount(watchId: string) {
		const doc = await collections(t.db).videos.findOne({ watchId });
		return doc?.commentCount;
	}

	it("adds and lists comments oldest first, flat (SV-20)", async () => {
		const video = await createVideo(t, ana.apiKey);
		const first = await add(
			video.id,
			{ body: "  This total looks wrong\nsee row 3  ", timeSec: 134 },
			raj.apiKey,
		);
		expect(first.statusCode).toBe(201);
		const json = first.json() as CommentJson;
		expect(json.id).toMatch(/^[0-9a-f]{24}$/);
		expect(json.videoId).toBe(video.id);
		expect(json.body).toBe("This total looks wrong\nsee row 3");
		expect(json.timeSec).toBe(134);
		expect(json.parentId).toBeNull();
		expect(json.isAuthor).toBe(true);
		expect(json.author?.email).toBe("raj@cosmoxyn.com");
		expect(json.editedAt).toBeNull();
		expect(json.deleted).toBe(false);

		t.clock.advance(1000);
		const second = await add(video.id, { body: "general" }, ana.apiKey);
		expect(second.statusCode).toBe(201);
		expect(second.json().timeSec).toBeNull();
		t.clock.advance(1000);
		const reply = await add(
			video.id,
			{ body: "agreed", parentId: json.id, timeSec: null },
			ana.apiKey,
		);
		expect(reply.statusCode).toBe(201);
		expect(reply.json().parentId).toBe(json.id);

		const response = await list(video.id);
		expect(response.statusCode).toBe(200);
		const items = (response.json() as { items: CommentJson[] }).items;
		expect(items.map((c) => c.id)).toEqual([
			json.id,
			second.json().id,
			reply.json().id,
		]);
		expect(items[0]?.isAuthor).toBe(false);
		expect(items[1]?.isAuthor).toBe(true);
		expect(await commentCount(video.id)).toBe(3);
		const detail = await t.app.inject({
			method: "GET",
			url: `/api/videos/${video.id}`,
			headers: bearer(ana.apiKey),
		});
		expect(detail.json().commentCount).toBe(3);
	});

	it("refuses blank and over-long bodies, accepts 2,000 code points (SV-20, API-14)", async () => {
		const video = await createVideo(t, ana.apiKey);
		for (const body of ["", "   ", "\n\t "]) {
			const response = await add(video.id, { body }, ana.apiKey);
			expect(response.statusCode).toBe(400);
			expect(response.json().field).toBe("body");
		}
		const missing = await add(video.id, {}, ana.apiKey);
		expect(missing.statusCode).toBe(400);
		expect(missing.json().field).toBe("body");
		expect(
			(await add(video.id, { body: "😀".repeat(2000) }, ana.apiKey)).statusCode,
		).toBe(201);
		expect(
			(await add(video.id, { body: ` ${"a".repeat(2000)} ` }, ana.apiKey))
				.statusCode,
		).toBe(201);
		const tooLong = await add(video.id, { body: "a".repeat(2001) }, ana.apiKey);
		expect(tooLong.statusCode).toBe(400);
		expect(tooLong.json().field).toBe("body");
	});

	it("checks timeSec and replies (WP-11)", async () => {
		const video = await createVideo(t, ana.apiKey, { durationSec: 300 });
		const other = await createVideo(t, ana.apiKey);
		const expectations: [Record<string, unknown>, number, string?][] = [
			[{ body: "a", timeSec: 134 }, 201],
			[{ body: "a", timeSec: 1.5 }, 400, "timeSec"],
			[{ body: "a", timeSec: -1 }, 400, "timeSec"],
			[{ body: "a", timeSec: 302 }, 400, "timeSec"],
			[{ body: "a", timeSec: 301 }, 201],
			[{ body: "a", timeSec: "5" }, 400, "timeSec"],
			[{ body: "a", timeSec: null }, 201],
			[{ body: "a", parentId: "nope" }, 400, "parentId"],
		];
		for (const [payload, status, field] of expectations) {
			const response = await add(video.id, payload, ana.apiKey);
			expect(response.statusCode, JSON.stringify(payload)).toBe(status);
			if (field !== undefined) expect(response.json().field).toBe(field);
		}
		const parent = (
			await add(video.id, { body: "top", timeSec: 10 }, ana.apiKey)
		).json() as CommentJson;
		const withTime = await add(
			video.id,
			{ body: "r", parentId: parent.id, timeSec: 5 },
			ana.apiKey,
		);
		expect(withTime.statusCode).toBe(400);
		expect(withTime.json().field).toBe("timeSec");
		const reply = (
			await add(video.id, { body: "r", parentId: parent.id }, ana.apiKey)
		).json() as CommentJson;
		const toReply = await add(
			video.id,
			{ body: "r", parentId: reply.id },
			ana.apiKey,
		);
		expect(toReply.statusCode).toBe(404);
		const crossVideo = await add(
			other.id,
			{ body: "r", parentId: parent.id },
			ana.apiKey,
		);
		expect(crossVideo.statusCode).toBe(404);
		const unknown = await add(
			video.id,
			{ body: "r", parentId: new ObjectId().toHexString() },
			ana.apiKey,
		);
		expect(unknown.statusCode).toBe(404);
		expect((await remove(parent.id, ana.apiKey)).statusCode).toBe(204);
		const deletedParent = await add(
			video.id,
			{ body: "r", parentId: parent.id },
			ana.apiKey,
		);
		expect(deletedParent.statusCode).toBe(404);
	});

	it("caps timeSec at 43200 when the duration is unknown", async () => {
		const video = await createVideo(t, ana.apiKey, { durationSec: 0 });
		expect(
			(await add(video.id, { body: "a", timeSec: 43200 }, ana.apiKey))
				.statusCode,
		).toBe(201);
		expect(
			(await add(video.id, { body: "a", timeSec: 43201 }, ana.apiKey))
				.statusCode,
		).toBe(400);
	});

	it("gives 404 on a deleted, unknown or malformed video (API-14)", async () => {
		const video = await createVideo(t, ana.apiKey);
		await t.app.inject({
			method: "DELETE",
			url: `/api/videos/${video.id}`,
			headers: bearer(ana.apiKey),
		});
		for (const id of [video.id, "AAAAAAAAAAAAAAAA", "bad"]) {
			const posted = await add(id, { body: "hi" }, ana.apiKey);
			expect(posted.statusCode).toBe(404);
			expect(posted.json()).toEqual({ error: "not_found" });
			const listed = await list(id);
			expect(listed.statusCode).toBe(404);
		}
		const blank = await add(video.id, { body: " " }, ana.apiKey);
		expect(blank.statusCode).toBe(404);
	});

	it("lets the author edit; others get 403; blank 400; deleted 404 (WP-12)", async () => {
		const video = await createVideo(t, ana.apiKey);
		const comment = (
			await add(video.id, { body: "first", timeSec: 3 }, ana.apiKey)
		).json() as CommentJson;
		t.clock.advance(2000);
		const ok = await edit(
			comment.id,
			{ body: " second ", timeSec: 9, parentId: comment.id },
			ana.apiKey,
		);
		expect(ok.statusCode).toBe(200);
		expect(ok.json().body).toBe("second");
		expect(ok.json().timeSec).toBe(3);
		expect(ok.json().parentId).toBeNull();
		expect(ok.json().editedAt).toBe(t.clock.now().toISOString());
		const byOther = await edit(comment.id, { body: "hijack" }, raj.apiKey);
		expect(byOther.statusCode).toBe(403);
		expect(byOther.json()).toEqual({ error: "forbidden" });
		const blank = await edit(comment.id, { body: "  " }, ana.apiKey);
		expect(blank.statusCode).toBe(400);
		expect(blank.json().field).toBe("body");
		expect((await remove(comment.id, ana.apiKey)).statusCode).toBe(204);
		expect(
			(await edit(comment.id, { body: "late" }, ana.apiKey)).statusCode,
		).toBe(404);
		for (const id of ["bad", new ObjectId().toHexString()]) {
			expect((await edit(id, { body: "x" }, ana.apiKey)).statusCode).toBe(404);
			expect((await remove(id, ana.apiKey)).statusCode).toBe(404);
		}
	});

	it("only the author deletes; the video owner cannot delete others' comments (SV-20)", async () => {
		const video = await createVideo(t, ana.apiKey);
		const comment = (
			await add(video.id, { body: "mine", timeSec: 1 }, raj.apiKey)
		).json() as CommentJson;
		const byOwner = await remove(comment.id, ana.apiKey);
		expect(byOwner.statusCode).toBe(403);
		expect(byOwner.json()).toEqual({ error: "forbidden" });
		expect(await commentCount(video.id)).toBe(1);
		const byAuthor = await remove(comment.id, raj.apiKey);
		expect(byAuthor.statusCode).toBe(204);
		expect(await commentCount(video.id)).toBe(0);
		expect((await remove(comment.id, raj.apiKey)).statusCode).toBe(404);
		expect(await commentCount(video.id)).toBe(0);
	});

	it("keeps a deleted parent with live replies as a placeholder (WP-13)", async () => {
		const video = await createVideo(t, ana.apiKey);
		const parent = (
			await add(video.id, { body: "parent", timeSec: 4 }, ana.apiKey)
		).json() as CommentJson;
		const reply = (
			await add(video.id, { body: "reply", parentId: parent.id }, raj.apiKey)
		).json() as CommentJson;
		const lonely = (
			await add(video.id, { body: "lonely", timeSec: 8 }, ana.apiKey)
		).json() as CommentJson;
		expect(await commentCount(video.id)).toBe(3);
		expect((await remove(parent.id, ana.apiKey)).statusCode).toBe(204);
		expect((await remove(lonely.id, ana.apiKey)).statusCode).toBe(204);
		expect(await commentCount(video.id)).toBe(1);
		const items = ((await list(video.id)).json() as { items: CommentJson[] })
			.items;
		expect(items.map((c) => c.id)).toEqual([parent.id, reply.id]);
		expect(items[0]).toEqual({
			id: parent.id,
			videoId: video.id,
			parentId: null,
			timeSec: 4,
			body: "",
			author: null,
			isAuthor: false,
			createdAt: parent.createdAt,
			editedAt: null,
			deleted: true,
		});
		expect(items[1]?.deleted).toBe(false);
		expect(items[1]?.body).toBe("reply");
	});

	it("checks Origin for cookie-authenticated comment writes (WP-09)", async () => {
		const video = await createVideo(t, ana.apiKey);
		const cookie = `loom_session=${ana.cookie}`;
		const url = `/api/videos/${video.id}/comments`;
		const noOrigin = await t.app.inject({
			method: "POST",
			url,
			headers: { cookie },
			payload: { body: "x", timeSec: 1 },
		});
		expect(noOrigin.statusCode).toBe(403);
		const evil = await t.app.inject({
			method: "POST",
			url,
			headers: { cookie, origin: "https://evil.com" },
			payload: { body: "x", timeSec: 1 },
		});
		expect(evil.statusCode).toBe(403);
		const ok = await t.app.inject({
			method: "POST",
			url,
			headers: { cookie, origin: "http://localhost:8080" },
			payload: { body: "x", timeSec: 1 },
		});
		expect(ok.statusCode).toBe(201);
		const comment = ok.json() as CommentJson;
		const edited = await t.app.inject({
			method: "PATCH",
			url: `/api/comments/${comment.id}`,
			headers: { cookie, origin: "https://evil.com" },
			payload: { body: "y" },
		});
		expect(edited.statusCode).toBe(403);
		const deleted = await t.app.inject({
			method: "DELETE",
			url: `/api/comments/${comment.id}`,
			headers: { cookie },
		});
		expect(deleted.statusCode).toBe(403);
		const bearerNoOrigin = await add(video.id, { body: "z" }, ana.apiKey);
		expect(bearerNoOrigin.statusCode).toBe(201);
		const read = await t.app.inject({
			method: "GET",
			url: `/api/videos/${video.id}/comments`,
			headers: { cookie },
		});
		expect(read.statusCode).toBe(200);
	});

	it("needs credentials", async () => {
		const video = await createVideo(t, ana.apiKey);
		for (const [method, url] of [
			["GET", `/api/videos/${video.id}/comments`],
			["POST", `/api/videos/${video.id}/comments`],
			["PATCH", `/api/comments/${new ObjectId().toHexString()}`],
			["DELETE", `/api/comments/${new ObjectId().toHexString()}`],
		] as const) {
			const response = await t.app.inject({
				method,
				url,
				...(method === "POST" || method === "PATCH"
					? { payload: { body: "x" } }
					: {}),
			});
			expect(response.statusCode).toBe(401);
			expect(response.json()).toEqual({ error: "unauthorized" });
		}
	});
});
