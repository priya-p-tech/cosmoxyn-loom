import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ConfigError } from "../src/config.js";
import { createMongo, ensureIndexes } from "../src/db.js";
import { createTestApp, type TestApp } from "./helpers/app.js";

describe("ensureIndexes", () => {
	let t: TestApp;

	beforeAll(async () => {
		t = await createTestApp();
	});

	afterAll(async () => {
		await t.close();
	});

	it("creates every index from the spec and is idempotent", async () => {
		await ensureIndexes(t.db);

		const byCollection = async (name: string) => {
			const indexes = await t.db.collection(name).indexes();
			return Object.fromEntries(indexes.map((index) => [index.name, index]));
		};

		const users = await byCollection("users");
		expect(users.email_1?.unique).toBe(true);
		expect(users.googleSub_1?.unique).toBe(true);
		expect(users.googleSub_1?.partialFilterExpression).toEqual({
			googleSub: { $type: "string" },
		});

		const apiKeys = await byCollection("api_keys");
		expect(apiKeys.keyHash_1?.unique).toBe(true);
		expect(apiKeys.userId_1).toBeDefined();

		const sessions = await byCollection("web_sessions");
		expect(sessions.tokenHash_1?.unique).toBe(true);
		expect(sessions.userId_1).toBeDefined();
		expect(sessions.expiresAt_1?.expireAfterSeconds).toBe(0);

		const states = await byCollection("oauth_states");
		expect(states.expiresAt_1?.expireAfterSeconds).toBe(0);

		const videos = await byCollection("videos");
		expect(videos.youtubeVideoId_1?.unique).toBe(true);
		expect(videos.watchId_1?.unique).toBe(true);
		expect(videos["deletedAt_1_createdAt_-1__id_-1"]).toBeDefined();
		expect(videos["ownerId_1_deletedAt_1_createdAt_-1__id_-1"]).toBeDefined();

		const comments = await byCollection("comments");
		expect(comments.videoId_1_createdAt_1__id_1).toBeDefined();
	});

	it("has no text index (D9)", async () => {
		const indexes = await t.db.collection("videos").indexes();
		expect(
			indexes.some((index) => Object.values(index.key).includes("text")),
		).toBe(false);
	});
});

describe("createMongo", () => {
	it("refuses an unparseable MONGODB_URI as a config error without echoing it", () => {
		for (const uri of [
			"mongodb://",
			"mongodb://u:p@ss@host",
			"mongodb://h/?tls=maybe",
		]) {
			let caught: unknown;
			try {
				createMongo({ mongodbUri: uri, mongodbDb: "loom" });
			} catch (error) {
				caught = error;
			}
			expect(caught).toBeInstanceOf(ConfigError);
			expect((caught as ConfigError).variables).toEqual(["MONGODB_URI"]);
			expect((caught as ConfigError).message).not.toContain("p@ss");
		}
	});
});
