import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mintApiKey } from "../src/auth/api-keys.js";
import { collections } from "../src/db.js";
import { sha256Hex } from "../src/security/crypto.js";
import { createTestApp, type TestApp } from "./helpers/app.js";
import { signInWithKey } from "./helpers/signin.js";

const UNAUTHORIZED = { error: "unauthorized" };

function bearer(key: string) {
	return { authorization: `Bearer ${key}` };
}

describe("API key storage (SV-08)", () => {
	let t: TestApp;

	beforeAll(async () => {
		t = await createTestApp({ env: { LOG_LEVEL: "trace" } });
	});

	afterAll(async () => {
		await t.close();
	});

	it("stores only the SHA-256 hash; the raw key is nowhere in the DB or logs", async () => {
		const { apiKey, cookie } = await signInWithKey(t);
		expect(apiKey).toMatch(/^loom_[A-Za-z0-9_-]{43}$/);
		const me = await t.app.inject({
			method: "GET",
			url: "/api/me",
			headers: bearer(apiKey),
		});
		expect(me.statusCode).toBe(200);
		await t.app.inject({
			method: "GET",
			url: "/api/me",
			headers: { cookie: `loom_session=${cookie}` },
		});

		const key = await collections(t.db).apiKeys.findOne({});
		expect(key?.keyHash).toBe(sha256Hex(apiKey));

		const dump: unknown[] = [];
		for (const info of await t.db.listCollections().toArray()) {
			dump.push(await t.db.collection(info.name).find({}).toArray());
		}
		const text = JSON.stringify(dump);
		expect(text).not.toContain(apiKey);
		expect(text).not.toContain(apiKey.slice(5));
		expect(text).not.toContain(cookie);

		const logs = t.logs.join("\n");
		expect(t.logs.length).toBeGreaterThan(0);
		expect(logs).not.toContain(apiKey.slice(5));
		expect(logs).not.toContain(cookie);
		for (const secret of t.google.issuedSecrets()) {
			expect(logs).not.toContain(secret);
		}
	});

	it("mints distinct keys of the documented shape", () => {
		const keys = new Set(Array.from({ length: 50 }, () => mintApiKey()));
		expect(keys.size).toBe(50);
		for (const key of keys) {
			expect(key).toMatch(/^loom_[A-Za-z0-9_-]{43}$/);
		}
	});
});

describe("authentication on the API", () => {
	let t: TestApp;
	let apiKey: string;
	let cookie: string;
	let userId: string;

	beforeAll(async () => {
		t = await createTestApp();
		({ apiKey, cookie, userId } = await signInWithKey(t));
	});

	afterAll(async () => {
		await t.close();
	});

	async function get(url: string, headers: Record<string, string> = {}) {
		return t.app.inject({ method: "GET", url, headers });
	}

	it("refuses no key, a wrong key and a revoked key with exactly 401 unauthorized (SV-09)", async () => {
		const wrong = mintApiKey();
		const other = await signInWithKey(t, "rev@cosmoxyn.com");
		await collections(t.db).apiKeys.updateOne(
			{ keyHash: sha256Hex(other.apiKey) },
			{ $set: { revokedAt: new Date() } },
		);
		for (const headers of [{}, bearer(wrong), bearer(other.apiKey)]) {
			const response = await get("/api/desktop/plan", headers);
			expect(response.statusCode).toBe(401);
			expect(response.body).toBe(JSON.stringify(UNAUTHORIZED));
		}
	});

	it.each([
		"",
		"Bearer",
		"Bearer ",
		"Basic dXNlcjpwYXNz",
		"bearer KEY",
		"Bearer  KEY",
		"Bearer KEYx",
		"Bearer KEY KEY",
		"Bearer KEY%0A",
		"Token KEY",
	])("refuses the header %j (API-01, API-02)", async (header) => {
		const response = await get("/api/me", {
			authorization: header.replaceAll("KEY", apiKey),
		});
		expect(response.statusCode).toBe(401);
		expect(response.json()).toEqual(UNAUTHORIZED);
	});

	it("never falls back to the cookie when a bad Authorization header is sent", async () => {
		const response = await get("/api/me", {
			authorization: "Bearer nope",
			cookie: `loom_session=${cookie}`,
		});
		expect(response.statusCode).toBe(401);
	});

	it("refuses a key whose user is disabled", async () => {
		const other = await signInWithKey(t, "off@cosmoxyn.com");
		await collections(t.db).users.updateOne(
			{ email: "off@cosmoxyn.com" },
			{ $set: { disabled: true } },
		);
		const byKey = await get("/api/me", bearer(other.apiKey));
		expect(byKey.statusCode).toBe(401);
		const byCookie = await get("/api/me", {
			cookie: `loom_session=${other.cookie}`,
		});
		expect(byCookie.statusCode).toBe(401);
	});

	it("answers the desktop plan and organizations (SV-10)", async () => {
		const plan = await get("/api/desktop/plan", bearer(apiKey));
		expect(plan.statusCode).toBe(200);
		expect(plan.json()).toEqual({ upgraded: true });
		const orgs = await get("/api/desktop/organizations", bearer(apiKey));
		expect(orgs.statusCode).toBe(200);
		expect(orgs.json()).toEqual([]);
	});

	it("serves the desktop profile in camelCase with no image", async () => {
		const profile = await get("/api/desktop/user/profile", bearer(apiKey));
		expect(profile.statusCode).toBe(200);
		expect(profile.json()).toEqual({
			name: "Ana Rao",
			email: "ana@cosmoxyn.com",
			imageUrl: null,
		});
		expect(Object.keys(profile.json())).toEqual(["name", "email", "imageUrl"]);
		const image = await get("/api/desktop/user/profile/image", bearer(apiKey));
		expect(image.statusCode).toBe(404);
		expect(image.json()).toEqual({ error: "not_found" });
	});

	it.each([
		"/api/desktop/plan",
		"/api/desktop/organizations",
		"/api/desktop/user/profile",
		"/api/desktop/user/profile/image",
		"/api/me",
	])("%s without credentials gives 401", async (url) => {
		const response = await get(url);
		expect(response.statusCode).toBe(401);
		expect(response.json()).toEqual(UNAUTHORIZED);
	});

	it("desktop routes accept only a key, not a web session", async () => {
		for (const url of [
			"/api/desktop/plan",
			"/api/desktop/organizations",
			"/api/desktop/user/profile",
		]) {
			const response = await get(url, { cookie: `loom_session=${cookie}` });
			expect(response.statusCode).toBe(401);
		}
		const signout = await t.app.inject({
			method: "POST",
			url: "/api/auth/signout",
			headers: {
				cookie: `loom_session=${cookie}`,
				origin: "http://localhost:8080",
			},
		});
		expect(signout.statusCode).toBe(401);
	});

	it("serves /api/me with either a key or a web session", async () => {
		const expected = {
			id: userId,
			email: "ana@cosmoxyn.com",
			name: "Ana Rao",
			pictureUrl: null,
		};
		const byKey = await get("/api/me", bearer(apiKey));
		expect(byKey.statusCode).toBe(200);
		expect(byKey.json()).toEqual(expected);
		const byCookie = await get("/api/me", { cookie: `loom_session=${cookie}` });
		expect(byCookie.statusCode).toBe(200);
		expect(byCookie.json()).toEqual(expected);
	});

	it("refuses an expired or unknown web session", async () => {
		const other = await signInWithKey(t, "exp@cosmoxyn.com");
		await collections(t.db).webSessions.updateOne(
			{ tokenHash: sha256Hex(other.cookie) },
			{ $set: { expiresAt: new Date(t.clock.now().getTime() - 1000) } },
		);
		for (const value of [other.cookie, "x".repeat(43), "short"]) {
			const response = await get("/api/me", {
				cookie: `loom_session=${value}`,
			});
			expect(response.statusCode).toBe(401);
		}
	});

	it("updates lastUsedAt at most once a minute", async () => {
		const other = await signInWithKey(t, "used@cosmoxyn.com");
		const hash = sha256Hex(other.apiKey);
		const lastUsed = async () =>
			(await collections(t.db).apiKeys.findOne({ keyHash: hash }))?.lastUsedAt;
		const waitFor = async (expected: number) => {
			for (let i = 0; i < 50; i++) {
				if ((await lastUsed())?.getTime() === expected) return;
				await new Promise((resolve) => setTimeout(resolve, 20));
			}
			throw new Error("lastUsedAt was not updated");
		};

		const first = t.clock.now().getTime();
		await get("/api/me", bearer(other.apiKey));
		await waitFor(first);
		t.clock.advance(30_000);
		await get("/api/me", bearer(other.apiKey));
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect((await lastUsed())?.getTime()).toBe(first);
		t.clock.advance(31_000);
		await get("/api/me", bearer(other.apiKey));
		await waitFor(t.clock.now().getTime());
	});

	it("revokes only the signing-out key (SV-11, SI-11)", async () => {
		const first = await signInWithKey(t, "two@cosmoxyn.com");
		const second = await signInWithKey(t, "two@cosmoxyn.com");
		expect(first.userId).toBe(second.userId);

		const signout = await t.app.inject({
			method: "POST",
			url: "/api/auth/signout",
			headers: bearer(first.apiKey),
		});
		expect(signout.statusCode).toBe(204);
		expect(signout.body).toBe("");

		const after = await get("/api/me", bearer(first.apiKey));
		expect(after.statusCode).toBe(401);
		expect(after.json()).toEqual(UNAUTHORIZED);
		const again = await t.app.inject({
			method: "POST",
			url: "/api/auth/signout",
			headers: bearer(first.apiKey),
		});
		expect(again.statusCode).toBe(401);

		const still = await get("/api/me", bearer(second.apiKey));
		expect(still.statusCode).toBe(200);
		const revoked = await collections(t.db).apiKeys.findOne({
			keyHash: sha256Hex(first.apiKey),
		});
		expect(revoked?.revokedAt?.getTime()).toBe(t.clock.now().getTime());
	});

	it("accepts signout with a JSON content type and an empty body", async () => {
		const other = await signInWithKey(t, "json@cosmoxyn.com");
		const response = await t.app.inject({
			method: "POST",
			url: "/api/auth/signout",
			headers: { ...bearer(other.apiKey), "content-type": "application/json" },
			payload: "{}",
		});
		expect(response.statusCode).toBe(204);
	});

	it("revokes on signout with a JSON content type and no body at all", async () => {
		const other = await signInWithKey(t, "jsonempty@cosmoxyn.com");
		const response = await t.app.inject({
			method: "POST",
			url: "/api/auth/signout",
			headers: { ...bearer(other.apiKey), "content-type": "application/json" },
			payload: "",
		});
		expect(response.statusCode).toBe(204);
		expect(response.body).toBe("");
		const after = await get("/api/me", bearer(other.apiKey));
		expect(after.statusCode).toBe(401);
	});

	it("still refuses malformed JSON on signout", async () => {
		const other = await signInWithKey(t, "jsonbad@cosmoxyn.com");
		const response = await t.app.inject({
			method: "POST",
			url: "/api/auth/signout",
			headers: { ...bearer(other.apiKey), "content-type": "application/json" },
			payload: "{",
		});
		expect(response.statusCode).toBe(400);
		expect(response.json()).toEqual({ error: "invalid_json" });
	});

	it("keeps refusing an empty JSON body on routes that read the body", async () => {
		const other = await signInWithKey(t, "jsonvideo@cosmoxyn.com");
		const response = await t.app.inject({
			method: "POST",
			url: "/api/videos",
			headers: { ...bearer(other.apiKey), "content-type": "application/json" },
			payload: "",
		});
		expect(response.statusCode).toBe(400);
		expect(response.json()).toEqual({ error: "invalid_json" });
	});

	it("redirects /dashboard to / (GAPS G08)", async () => {
		const response = await get("/dashboard");
		expect(response.statusCode).toBe(302);
		expect(response.headers.location).toBe("/");
	});

	it("keeps /healthz free of auth even with a bad header", async () => {
		const response = await get("/healthz", { authorization: "Bearer nope" });
		expect(response.statusCode).toBe(200);
	});
});
