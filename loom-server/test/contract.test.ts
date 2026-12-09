import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ObjectId } from "mongodb";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { z } from "zod";
import { collections } from "../src/db.js";
import {
	CommentJsonSchema,
	CommentListSchema,
	ErrorSchema,
	MeSchema,
	OrganizationsSchema,
	PlanSchema,
	ProfileSchema,
	VIDEO_BODY_LIMIT,
	VideoDetailJsonSchema,
	VideoJsonSchema,
	VideoListSchema,
} from "../src/schemas.js";
import { createTestApp, type TestApp } from "./helpers/app.js";
import { bearer, videoBody } from "./helpers/factories.js";
import { signIn, signInWithKey } from "./helpers/signin.js";

const FIXTURES = join(import.meta.dirname, "..", "contract", "fixtures");

const FIXTURE_SCHEMAS: Record<string, z.ZodType> = {
	"plan.json": PlanSchema,
	"organizations.json": OrganizationsSchema,
	"me.json": MeSchema,
	"profile.json": ProfileSchema,
	"video.json": VideoJsonSchema,
	"video-detail.json": VideoDetailJsonSchema,
	"video-list.json": VideoListSchema,
	"comment-list.json": CommentListSchema,
	"error-unauthorized.json": ErrorSchema,
	"error-validation.json": ErrorSchema,
	"error-payload-too-large.json": ErrorSchema,
	"error-conflict.json": ErrorSchema,
};

function readFixture(name: string): unknown {
	return JSON.parse(readFileSync(join(FIXTURES, name), "utf8"));
}

describe("contract fixtures (CT-01)", () => {
	it("has a schema for every fixture file and a file for every schema", () => {
		const files = readdirSync(FIXTURES).filter((f) => f.endsWith(".json"));
		expect(files.sort()).toEqual(Object.keys(FIXTURE_SCHEMAS).sort());
	});

	it.each(Object.entries(FIXTURE_SCHEMAS))(
		"%s parses with its response schema",
		(name, schema) => {
			const result = schema.safeParse(readFixture(name));
			expect(result.success, JSON.stringify(result.error?.issues)).toBe(true);
		},
	);

	it("covers the shapes the desktop must handle", () => {
		const list = readFixture("comment-list.json") as {
			items: { parentId: string | null; deleted: boolean; timeSec: unknown }[];
		};
		expect(list.items.some((c) => c.parentId !== null)).toBe(true);
		expect(list.items.some((c) => c.deleted)).toBe(true);
		expect(
			list.items.some((c) => c.timeSec === null && c.parentId === null),
		).toBe(true);
		const videos = readFixture("video-list.json") as {
			nextCursor: string | null;
		};
		expect(videos.nextCursor).not.toBeNull();
		expect(readFixture("error-unauthorized.json")).toEqual({
			error: "unauthorized",
		});
	});
});

describe("live responses match the contract (CT-02..CT-04)", () => {
	let t: TestApp;
	let ana: { apiKey: string; userId: string; cookie: string };

	beforeAll(async () => {
		t = await createTestApp();
		ana = await signInWithKey(t, "ana@cosmoxyn.com");
	});

	afterAll(async () => {
		await t.close();
	});

	async function get(url: string) {
		return t.app.inject({ method: "GET", url, headers: bearer(ana.apiKey) });
	}

	it("videos, comments, me, plan and errors parse strictly (CT-02)", async () => {
		const created = await t.app.inject({
			method: "POST",
			url: "/api/videos",
			headers: bearer(ana.apiKey),
			payload: videoBody({
				transcriptSegments: [{ startSec: 1.2, endSec: 4.8, text: "Hello" }],
			}),
		});
		expect(created.statusCode).toBe(201);
		VideoJsonSchema.parse(created.json());
		const id = created.json().id as string;
		await t.app.inject({
			method: "POST",
			url: "/api/videos",
			headers: bearer(ana.apiKey),
			payload: videoBody({ channelId: null, channelTitle: null }),
		});

		const comment = await t.app.inject({
			method: "POST",
			url: `/api/videos/${id}/comments`,
			headers: bearer(ana.apiKey),
			payload: { body: "Top", timeSec: 2 },
		});
		CommentJsonSchema.parse(comment.json());
		await t.app.inject({
			method: "POST",
			url: `/api/videos/${id}/comments`,
			headers: bearer(ana.apiKey),
			payload: { body: "Reply", parentId: comment.json().id },
		});
		await t.app.inject({
			method: "DELETE",
			url: `/api/comments/${comment.json().id}`,
			headers: bearer(ana.apiKey),
		});

		const list = await get("/api/videos?limit=1");
		VideoListSchema.parse(list.json());
		expect(list.json().nextCursor).not.toBeNull();
		VideoDetailJsonSchema.parse((await get(`/api/videos/${id}`)).json());
		const comments = (await get(`/api/videos/${id}/comments`)).json();
		CommentListSchema.parse(comments);
		expect(comments.items[0].deleted).toBe(true);
		MeSchema.parse((await get("/api/me")).json());
		PlanSchema.parse((await get("/api/desktop/plan")).json());
		OrganizationsSchema.parse((await get("/api/desktop/organizations")).json());

		ErrorSchema.parse(
			(await t.app.inject({ method: "GET", url: "/api/videos" })).json(),
		);
		ErrorSchema.parse(
			(
				await t.app.inject({
					method: "POST",
					url: "/api/videos",
					headers: bearer(ana.apiKey),
					payload: videoBody({ title: "" }),
				})
			).json(),
		);
		ErrorSchema.parse(
			(
				await get(`/api/videos/${new ObjectId().toHexString().slice(0, 16)}`)
			).json(),
		);
	});

	it("413 and 409 bodies match their fixtures, and a comment replay matches the first answer", async () => {
		const tooBig = await t.app.inject({
			method: "POST",
			url: "/api/videos",
			headers: { ...bearer(ana.apiKey), "content-type": "application/json" },
			payload: JSON.stringify({ transcript: "x".repeat(VIDEO_BODY_LIMIT) }),
		});
		expect(tooBig.statusCode).toBe(413);
		expect(tooBig.json()).toEqual(readFixture("error-payload-too-large.json"));

		const created = await t.app.inject({
			method: "POST",
			url: "/api/videos",
			headers: bearer(ana.apiKey),
			payload: videoBody(),
		});
		const url = `/api/videos/${created.json().id}/comments`;
		const headers = {
			...bearer(ana.apiKey),
			"idempotency-key": "contract-key-000001",
		};
		const first = await t.app.inject({
			method: "POST",
			url,
			headers,
			payload: { body: "Once", timeSec: 1 },
		});
		const replay = await t.app.inject({
			method: "POST",
			url,
			headers,
			payload: { body: "Once", timeSec: 1 },
		});
		expect(replay.statusCode).toBe(201);
		expect(CommentJsonSchema.parse(replay.json())).toEqual(
			CommentJsonSchema.parse(first.json()),
		);
		const conflict = await t.app.inject({
			method: "POST",
			url,
			headers,
			payload: { body: "Twice", timeSec: 1 },
		});
		expect(conflict.statusCode).toBe(409);
		expect(conflict.json()).toEqual(readFixture("error-conflict.json"));
	});

	it("the strict schemas refuse extra keys", () => {
		const video = readFixture("video.json") as Record<string, unknown>;
		expect(VideoJsonSchema.safeParse({ ...video, link: "x" }).success).toBe(
			false,
		);
		expect(ErrorSchema.safeParse({ error: "x", stack: "y" }).success).toBe(
			false,
		);
	});

	it("the sign-in redirect carries api_key and user_id for parse_auth_params (CT-03)", async () => {
		const loopback = await signIn(t, { email: "raj@cosmoxyn.com", port: 4280 });
		const url = new URL(loopback.location ?? "");
		expect(url.origin).toBe("http://127.0.0.1:4280");
		expect([...url.searchParams.keys()]).toEqual([
			"type",
			"api_key",
			"user_id",
		]);
		const deep = await signIn(t, { email: "raj@cosmoxyn.com", port: null });
		const deepUrl = new URL(deep.location ?? "");
		expect(deepUrl.protocol).toBe("cosmoxyn-loom:");
		expect(deepUrl.searchParams.get("api_key")).toMatch(/^loom_/);
		expect(deepUrl.searchParams.get("user_id")).toMatch(/^[0-9a-f]{24}$/);
		expect(
			await collections(t.db).users.countDocuments({
				email: "raj@cosmoxyn.com",
			}),
		).toBe(1);
	});

	it("/api/desktop/user/profile has exactly name, email, imageUrl (CT-04)", async () => {
		const profile = (await get("/api/desktop/user/profile")).json();
		expect(Object.keys(profile).sort()).toEqual(["email", "imageUrl", "name"]);
		ProfileSchema.parse(profile);
	});
});
