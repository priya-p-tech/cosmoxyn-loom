import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomToken } from "../src/security/crypto.js";
import { createTestApp, type TestApp } from "./helpers/app.js";
import { bearer, createVideo } from "./helpers/factories.js";
import { signIn, signInWithKey } from "./helpers/signin.js";

describe("log redaction (SV-22)", () => {
	let t: TestApp;

	beforeAll(async () => {
		t = await createTestApp({ env: { LOG_LEVEL: "trace" } });
	});

	afterAll(async () => {
		await t.close();
	});

	it("keeps keys, codes, tokens, cookies, transcripts and comments out of the logs", async () => {
		const transcriptSentinel = `TRANSCRIPT-SENTINEL-${randomToken(8)}`;
		const commentSentinel = `COMMENT-SENTINEL-${randomToken(8)}`;
		const searchSentinel = `SEARCH-SENTINEL-${randomToken(8)}`;
		const ana = await signInWithKey(t, "ana@cosmoxyn.com");
		const deepLink = await signIn(t, { email: "raj@cosmoxyn.com", port: null });
		const raj = deepLink.apiKey ?? "";
		expect(raj).not.toBe("");

		const video = await createVideo(t, ana.apiKey, {
			title: "Logged title",
			transcript: `intro ${transcriptSentinel} outro`,
		});
		await createVideo(t, raj, {
			transcriptSegments: [
				{ startSec: 0, endSec: 1, text: `seg ${transcriptSentinel}` },
			],
		});
		await t.app.inject({
			method: "GET",
			url: `/api/videos?q=${searchSentinel}`,
			headers: bearer(ana.apiKey),
		});
		await t.app.inject({
			method: "GET",
			url: `/api/videos/${video.id}`,
			headers: { cookie: `loom_session=${ana.cookie}` },
		});
		const comment = await t.app.inject({
			method: "POST",
			url: `/api/videos/${video.id}/comments`,
			headers: bearer(raj),
			payload: { body: `nice ${commentSentinel}`, timeSec: 3 },
		});
		expect(comment.statusCode).toBe(201);
		await t.app.inject({
			method: "PATCH",
			url: `/api/comments/${comment.json().id}`,
			headers: bearer(raj),
			payload: { body: `edited ${commentSentinel}` },
		});
		await t.app.inject({
			method: "POST",
			url: `/api/videos/${video.id}/comments`,
			headers: bearer(raj),
			payload: { body: `${commentSentinel}`, timeSec: -1 },
		});
		await t.app.inject({
			method: "POST",
			url: "/api/videos",
			headers: bearer(ana.apiKey),
			payload: { title: `${"x".repeat(300)}${transcriptSentinel}` },
		});
		await t.app.inject({
			method: "GET",
			url: `/api/videos/${video.id}/comments`,
			headers: bearer(ana.apiKey),
		});
		await t.app.inject({
			method: "POST",
			url: "/api/auth/signout",
			headers: bearer(raj),
		});

		expect(t.logs.length).toBeGreaterThan(10);
		const text = t.logs.join("\n");
		const secrets = [
			ana.apiKey,
			ana.apiKey.slice(5),
			raj,
			raj.slice(5),
			ana.cookie,
			deepLink.cookie ?? "",
			transcriptSentinel,
			commentSentinel,
			searchSentinel,
			...t.google.issuedSecrets(),
		];
		for (const secret of secrets) {
			expect(secret).not.toBe("");
			expect(text).not.toContain(secret);
		}
	});
});
