import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestApp, type TestApp } from "./helpers/app.js";

const PUBLIC_DIR = fileURLToPath(new URL("../public/", import.meta.url));
const publicReads: string[] = [];

vi.mock("node:fs/promises", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:fs/promises")>();
	return {
		...actual,
		readFile: ((...args: Parameters<typeof actual.readFile>) => {
			const path = String(args[0]);
			if (path.startsWith(PUBLIC_DIR)) publicReads.push(path);
			return actual.readFile(...args);
		}) as typeof actual.readFile,
	};
});

describe("static files", () => {
	let t: TestApp;

	beforeAll(async () => {
		t = await createTestApp();
	});

	afterAll(async () => {
		await t.close();
	});

	it("serves /static from memory, not from disk on every request", async () => {
		publicReads.length = 0;
		for (let i = 0; i < 5; i++) {
			const css = await t.app.inject({
				method: "GET",
				url: "/static/site.css",
			});
			expect(css.statusCode).toBe(200);
			expect(css.headers["content-type"]).toBe("text/css; charset=utf-8");
			expect(css.body.length).toBeGreaterThan(0);
			const js = await t.app.inject({
				method: "GET",
				url: "/static/js/watch.js",
			});
			expect(js.statusCode).toBe(200);
			expect(js.headers["content-type"]).toBe("text/javascript; charset=utf-8");
			const missing = await t.app.inject({
				method: "GET",
				url: "/static/js/nope.js",
			});
			expect(missing.statusCode).toBe(404);
			for (const url of [
				"/favicon.ico",
				"/static/favicon.svg",
				"/static/apple-touch-icon.png",
			]) {
				const icon = await t.app.inject({ method: "GET", url });
				expect(icon.statusCode).toBe(200);
				expect(icon.rawPayload.length).toBeGreaterThan(0);
			}
		}
		expect(publicReads).toEqual([]);
	});
});
