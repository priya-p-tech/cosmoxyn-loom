import { describe, expect, it } from "vitest";
import { trustProxyOption } from "../src/app.js";
import { createTestApp } from "./helpers/app.js";

describe("trustProxyOption", () => {
	it("passes true through for NODE_ENV=test", () => {
		expect(trustProxyOption(true)).toBe(true);
	});

	it("turns a hop count into a function Fastify does not fail closed on", () => {
		const trust = trustProxyOption(1);
		expect(typeof trust).toBe("function");
		if (typeof trust !== "function") throw new Error("not a function");
		expect(trust("10.0.0.1", 0)).toBe(true);
		expect(trust("203.0.113.7", 1)).toBe(false);
	});

	it("trusts no hop for 0", () => {
		const trust = trustProxyOption(0);
		if (typeof trust !== "function") throw new Error("not a function");
		expect(trust("10.0.0.1", 0)).toBe(false);
	});
});

describe("request.ip behind proxies (D59)", () => {
	async function ipFor(
		trustProxy: true | number,
		forwardedFor: string | undefined,
	): Promise<string> {
		const t = await createTestApp({
			configOverrides: { trustProxy },
			beforeReady: (app) => {
				app.get("/__ip", async (request) => ({ ip: request.ip }));
			},
		});
		try {
			const response = await t.app.inject({
				method: "GET",
				url: "/__ip",
				remoteAddress: "10.200.0.1",
				headers:
					forwardedFor === undefined ? {} : { "x-forwarded-for": forwardedFor },
			});
			return response.json().ip;
		} finally {
			await t.close();
		}
	}

	it("one hop: the address Render's proxy appended, not the client's own entry", async () => {
		expect(await ipFor(1, "1.2.3.4, 203.0.113.7")).toBe("203.0.113.7");
	});

	it("one hop with no header: the socket address", async () => {
		expect(await ipFor(1, undefined)).toBe("10.200.0.1");
	});

	it("two hops: the address two proxies back", async () => {
		expect(await ipFor(2, "1.2.3.4, 203.0.113.7, 198.51.100.9")).toBe(
			"203.0.113.7",
		);
	});

	it("two hops but a short header: the leftmost address there is", async () => {
		expect(await ipFor(2, "203.0.113.7")).toBe("203.0.113.7");
	});

	it("zero hops: always the socket address", async () => {
		expect(await ipFor(0, "1.2.3.4, 203.0.113.7")).toBe("10.200.0.1");
	});

	it("NODE_ENV=test trusts the leftmost entry (the Playwright harness relies on it, D53)", async () => {
		expect(await ipFor(true, "1.2.3.4, 203.0.113.7")).toBe("1.2.3.4");
	});
});
