import { MongoNotConnectedError } from "mongodb";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import type { App } from "../src/app.js";
import { ApiError } from "../src/errors.js";
import { createTestApp, type TestApp } from "./helpers/app.js";

const LEAKY_MESSAGE =
	"boom at /Users/someone/secret/path.ts with input hunter2";

function addProbeRoutes(app: App) {
	app.post("/api/echo", async (request) => ({ received: request.body }));
	app.get("/api/api-error", async () => {
		throw new ApiError(
			409,
			"conflict",
			"This YouTube video is already shared by another teammate.",
		);
	});
	app.get("/api/zod-field", async () => {
		z.object({ video: z.object({ title: z.string() }) }).parse({ video: {} });
	});
	app.get("/api/zod-root", async () => {
		z.string().parse(5);
	});
	app.get("/api/mongo-down", async () => {
		throw new MongoNotConnectedError("not connected");
	});
	app.get("/api/crash", async () => {
		throw new Error(LEAKY_MESSAGE + "x".repeat(400));
	});
	app.get("/page-crash", async () => {
		throw new Error(LEAKY_MESSAGE);
	});
}

describe("error mapping (API-17 shape)", () => {
	let t: TestApp;

	beforeAll(async () => {
		t = await createTestApp({ beforeReady: addProbeRoutes });
	});

	afterAll(async () => {
		await t.close();
	});

	it("unknown /api route gives 404 not_found JSON", async () => {
		const response = await t.app.inject({
			method: "GET",
			url: "/api/nope?x=1",
		});
		expect(response.statusCode).toBe(404);
		expect(response.json()).toEqual({ error: "not_found" });
	});

	it("unknown page gives a 404 HTML page", async () => {
		const response = await t.app.inject({ method: "GET", url: "/nope" });
		expect(response.statusCode).toBe(404);
		expect(response.headers["content-type"]).toMatch(/^text\/html/);
		expect(response.body).toContain("Page not found");
	});

	it("malformed JSON gives 400 invalid_json", async () => {
		const response = await t.app.inject({
			method: "POST",
			url: "/api/echo",
			headers: { "content-type": "application/json" },
			payload: '{"title":',
		});
		expect(response.statusCode).toBe(400);
		expect(response.json()).toEqual({ error: "invalid_json" });
	});

	it("empty JSON body gives 400 invalid_json", async () => {
		const response = await t.app.inject({
			method: "POST",
			url: "/api/echo",
			headers: { "content-type": "application/json" },
			payload: "",
		});
		expect(response.statusCode).toBe(400);
		expect(response.json()).toEqual({ error: "invalid_json" });
	});

	it("non-JSON content type gives 400 invalid_content_type", async () => {
		const response = await t.app.inject({
			method: "POST",
			url: "/api/echo",
			headers: { "content-type": "application/xml" },
			payload: "<a/>",
		});
		expect(response.statusCode).toBe(400);
		expect(response.json()).toEqual({ error: "invalid_content_type" });
	});

	it("body over 1 MiB gives 413 payload_too_large", async () => {
		const response = await t.app.inject({
			method: "POST",
			url: "/api/echo",
			headers: { "content-type": "application/json" },
			payload: JSON.stringify({ text: "a".repeat(1_048_577) }),
		});
		expect(response.statusCode).toBe(413);
		expect(response.json()).toEqual({ error: "payload_too_large" });
	});

	it("a body just under 1 MiB is accepted", async () => {
		const payload = JSON.stringify({ text: "a".repeat(1_048_576 - 20) });
		const response = await t.app.inject({
			method: "POST",
			url: "/api/echo",
			headers: { "content-type": "application/json" },
			payload,
		});
		expect(response.statusCode).toBe(200);
	});

	it("ApiError keeps its status, code and message", async () => {
		const response = await t.app.inject({
			method: "GET",
			url: "/api/api-error",
		});
		expect(response.statusCode).toBe(409);
		expect(response.json()).toEqual({
			error: "conflict",
			message: "This YouTube video is already shared by another teammate.",
		});
	});

	it("zod failure gives 400 invalid_request with the dotted field", async () => {
		const response = await t.app.inject({
			method: "GET",
			url: "/api/zod-field",
		});
		expect(response.statusCode).toBe(400);
		const body = response.json();
		expect(body.error).toBe("invalid_request");
		expect(body.field).toBe("video.title");
		expect(typeof body.message).toBe("string");
	});

	it("zod failure at the root names body", async () => {
		const response = await t.app.inject({
			method: "GET",
			url: "/api/zod-root",
		});
		expect(response.json().field).toBe("body");
	});

	it("Mongo connectivity errors give 503 unavailable", async () => {
		const response = await t.app.inject({
			method: "GET",
			url: "/api/mongo-down",
		});
		expect(response.statusCode).toBe(503);
		expect(response.json()).toEqual({ error: "unavailable" });
	});

	it("unexpected errors give 500 internal without leaking details and are logged truncated", async () => {
		const response = await t.app.inject({ method: "GET", url: "/api/crash" });
		expect(response.statusCode).toBe(500);
		expect(response.body).toBe('{"error":"internal"}');
		const line = t.logs.find((entry) => entry.includes("request failed"));
		expect(line).toBeDefined();
		const logged = JSON.parse(line ?? "{}");
		expect(logged.err.type).toBe("Error");
		expect(logged.err.message.length).toBe(300);
	});

	it("unexpected errors on pages give a 500 HTML page without details", async () => {
		const response = await t.app.inject({ method: "GET", url: "/page-crash" });
		expect(response.statusCode).toBe(500);
		expect(response.headers["content-type"]).toMatch(/^text\/html/);
		expect(response.body).not.toContain("hunter2");
		expect(response.body).not.toContain("/Users/");
	});
});

describe("request logging", () => {
	let t: TestApp;

	beforeAll(async () => {
		t = await createTestApp({ env: { LOG_LEVEL: "info" } });
	});

	afterAll(async () => {
		await t.close();
	});

	it("logs the path without the query string and never logs credentials", async () => {
		await t.app.inject({
			method: "GET",
			url: "/healthz?code=SECRET-CODE&state=SECRET-STATE",
			headers: {
				authorization: "Bearer loom_SECRET-KEY",
				cookie: "loom_session=SECRET-COOKIE",
			},
		});
		const text = t.logs.join("");
		expect(text).toContain('"url":"/healthz"');
		for (const secret of [
			"SECRET-CODE",
			"SECRET-STATE",
			"SECRET-KEY",
			"SECRET-COOKIE",
		]) {
			expect(text).not.toContain(secret);
		}
	});

	it("gives each request a random id", async () => {
		const response = await t.app.inject({ method: "GET", url: "/healthz" });
		expect(response.statusCode).toBe(200);
		const ids = t.logs
			.map((line) => JSON.parse(line).reqId)
			.filter((id): id is string => typeof id === "string");
		expect(ids.length).toBeGreaterThan(0);
		for (const id of ids) expect(id).toMatch(/^[A-Za-z0-9_-]{11}$/);
	});
});

describe("LOOM_TEST_FIRST_REQUEST_DELAY_MS", () => {
	let t: TestApp;

	beforeAll(async () => {
		t = await createTestApp({
			env: { LOOM_TEST_FIRST_REQUEST_DELAY_MS: "400" },
		});
	});

	afterAll(async () => {
		await t.close();
	});

	it("delays only the first request after boot", async () => {
		const firstStarted = Date.now();
		const first = await t.app.inject({ method: "GET", url: "/healthz" });
		const firstElapsed = Date.now() - firstStarted;
		const secondStarted = Date.now();
		const second = await t.app.inject({ method: "GET", url: "/healthz" });
		const secondElapsed = Date.now() - secondStarted;
		expect(first.statusCode).toBe(200);
		expect(second.statusCode).toBe(200);
		expect(firstElapsed).toBeGreaterThanOrEqual(390);
		expect(secondElapsed).toBeLessThan(300);
	});
});
