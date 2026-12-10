import { Collection } from "mongodb";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { cookieName } from "../src/auth/sessions.js";
import { collections } from "../src/db.js";
import { createRateLimiter } from "../src/rate-limit.js";
import { createTestApp, type TestApp } from "./helpers/app.js";
import { TestClock } from "./helpers/clock.js";
import { bearer } from "./helpers/factories.js";
import { signInWithKey } from "./helpers/signin.js";

describe("createRateLimiter", () => {
	it("allows max hits per window, then reports the wait", () => {
		const clock = new TestClock(1_000_000);
		const limiter = createRateLimiter({ max: 3, windowMs: 60_000, clock });
		try {
			for (let i = 0; i < 3; i++) expect(limiter.hit("a").allowed).toBe(true);
			clock.advance(20_500);
			const blocked = limiter.hit("a");
			expect(blocked).toEqual({ allowed: false, retryAfterSec: 40 });
			expect(limiter.hit("b").allowed).toBe(true);
			clock.advance(39_500);
			expect(limiter.hit("a").allowed).toBe(true);
		} finally {
			limiter.stop();
		}
	});

	it("reports whether a key is already at its limit without counting", () => {
		const clock = new TestClock(0);
		const limiter = createRateLimiter({ max: 2, windowMs: 1000, clock });
		try {
			expect(limiter.isLimited("a")).toBe(false);
			limiter.hit("a");
			expect(limiter.isLimited("a")).toBe(false);
			limiter.hit("a");
			expect(limiter.isLimited("a")).toBe(true);
			expect(limiter.isLimited("b")).toBe(false);
			clock.advance(1000);
			expect(limiter.isLimited("a")).toBe(false);
			expect(limiter.hit("a").allowed).toBe(true);
		} finally {
			limiter.stop();
		}
	});

	it("sweeps expired buckets", () => {
		const clock = new TestClock(0);
		const limiter = createRateLimiter({ max: 1, windowMs: 1000, clock });
		try {
			limiter.hit("a");
			limiter.hit("b");
			expect(limiter.size()).toBe(2);
			clock.advance(1000);
			limiter.sweep();
			expect(limiter.size()).toBe(0);
		} finally {
			limiter.stop();
		}
	});
});

describe("rate limit on the API (SV-21)", () => {
	let t: TestApp;

	beforeAll(async () => {
		t = await createTestApp();
	});

	afterAll(async () => {
		await t.close();
	});

	it("gives request 121 a 429 with Retry-After; another key is unaffected; resets after 60 s", async () => {
		const ana = await signInWithKey(t, "ana@cosmoxyn.com");
		const raj = await signInWithKey(t, "raj@cosmoxyn.com");
		for (let i = 0; i < 120; i++) {
			const response = await t.app.inject({
				method: "GET",
				url: "/api/me",
				headers: bearer(ana.apiKey),
			});
			expect(response.statusCode, `request ${i + 1}`).toBe(200);
		}
		const limited = await t.app.inject({
			method: "GET",
			url: "/api/videos",
			headers: bearer(ana.apiKey),
		});
		expect(limited.statusCode).toBe(429);
		expect(limited.json()).toEqual({ error: "rate_limited" });
		expect(limited.headers["retry-after"]).toBe("60");
		expect(limited.headers["x-ratelimit-limit"]).toBe("120");
		expect(limited.headers["x-ratelimit-remaining"]).toBe("0");

		const other = await t.app.inject({
			method: "GET",
			url: "/api/me",
			headers: bearer(raj.apiKey),
		});
		expect(other.statusCode).toBe(200);

		const health = await t.app.inject({ method: "GET", url: "/healthz" });
		expect(health.statusCode).toBe(200);

		t.clock.advance(60_000);
		const after = await t.app.inject({
			method: "GET",
			url: "/api/me",
			headers: bearer(ana.apiKey),
		});
		expect(after.statusCode).toBe(200);
	});

	it("limits anonymous callers by IP, and never /healthz", async () => {
		const clock = new TestClock();
		const own = await createTestApp({ clock });
		try {
			for (let i = 0; i < 120; i++) {
				const response = await own.app.inject({
					method: "GET",
					url: "/api/me",
					remoteAddress: "10.0.0.1",
				});
				expect(response.statusCode).toBe(401);
			}
			const limited = await own.app.inject({
				method: "GET",
				url: "/api/me",
				remoteAddress: "10.0.0.1",
			});
			expect(limited.statusCode).toBe(429);
			const page = await own.app.inject({
				method: "GET",
				url: "/nowhere",
				remoteAddress: "10.0.0.1",
			});
			expect(page.statusCode).toBe(429);
			expect(page.headers["content-type"]).toMatch(/^text\/html/);
			const otherIp = await own.app.inject({
				method: "GET",
				url: "/api/me",
				remoteAddress: "10.0.0.2",
			});
			expect(otherIp.statusCode).toBe(401);
			for (let i = 0; i < 130; i++) {
				const health = await own.app.inject({
					method: "GET",
					url: "/healthz",
					remoteAddress: "10.0.0.1",
				});
				expect(health.statusCode).toBe(200);
			}
		} finally {
			await own.close();
		}
	});

	it("stops looking up keys and cookies once an IP is over its limit", async () => {
		const own = await createTestApp();
		const findOne = vi.spyOn(Collection.prototype, "findOne");
		try {
			const ip = "10.9.0.1";
			const wellFormed = (i: number) =>
				`${String(i).padStart(4, "0")}${"x".repeat(39)}`;
			for (let i = 0; i < 120; i++) {
				const response = await own.app.inject({
					method: "GET",
					url: "/api/me",
					remoteAddress: ip,
					headers: bearer(`loom_${wellFormed(i)}`),
				});
				expect(response.statusCode).toBe(401);
			}
			expect(findOne.mock.calls.length).toBeGreaterThanOrEqual(120);
			findOne.mockClear();
			for (let i = 0; i < 40; i++) {
				const byKey = await own.app.inject({
					method: "GET",
					url: "/api/me",
					remoteAddress: ip,
					headers: bearer(`loom_${wellFormed(1000 + i)}`),
				});
				expect(byKey.statusCode).toBe(429);
				const byCookie = await own.app.inject({
					method: "GET",
					url: "/api/me",
					remoteAddress: ip,
					cookies: { [cookieName(own.config)]: wellFormed(2000 + i) },
				});
				expect(byCookie.statusCode).toBe(429);
			}
			expect(findOne).not.toHaveBeenCalled();

			const person = await signInWithKey(own, "nat@cosmoxyn.com");
			const elsewhere = await own.app.inject({
				method: "GET",
				url: "/api/me",
				remoteAddress: "10.9.0.2",
				headers: bearer(person.apiKey),
			});
			expect(elsewhere.statusCode).toBe(200);
		} finally {
			findOne.mockRestore();
			await own.close();
		}
	});

	describe("signed-out callers behind one trusted proxy hop (D59)", () => {
		const REAL_CLIENT = "203.0.113.7";

		function spoofed(i: number): string {
			return `10.${(i >> 8) & 255}.${i & 255}.9`;
		}

		it("cannot dodge the per-IP limit by rotating X-Forwarded-For", async () => {
			const own = await createTestApp({ configOverrides: { trustProxy: 1 } });
			try {
				for (let i = 0; i < 120; i++) {
					const response = await own.app.inject({
						method: "GET",
						url: "/auth/web/start",
						remoteAddress: "10.200.0.1",
						headers: { "x-forwarded-for": `${spoofed(i)}, ${REAL_CLIENT}` },
					});
					expect(response.statusCode, `request ${i + 1}`).toBe(302);
				}
				const limited = await own.app.inject({
					method: "GET",
					url: "/auth/web/start",
					remoteAddress: "10.200.0.1",
					headers: { "x-forwarded-for": `${spoofed(999)}, ${REAL_CLIENT}` },
				});
				expect(limited.statusCode).toBe(429);
				expect(
					await collections(own.db).oauthStates.countDocuments(),
				).toBeLessThanOrEqual(120);

				const someoneElse = await own.app.inject({
					method: "GET",
					url: "/auth/web/start",
					remoteAddress: "10.200.0.1",
					headers: { "x-forwarded-for": "198.51.100.4" },
				});
				expect(someoneElse.statusCode).toBe(302);
			} finally {
				await own.close();
			}
		});

		it("also caps invalid Bearer keys from one real client", async () => {
			const own = await createTestApp({ configOverrides: { trustProxy: 1 } });
			try {
				for (let i = 0; i < 120; i++) {
					const response = await own.app.inject({
						method: "GET",
						url: "/api/me",
						remoteAddress: "10.200.0.1",
						headers: {
							...bearer(`loom_bad_${i}`),
							"x-forwarded-for": `${spoofed(i)}, ${REAL_CLIENT}`,
						},
					});
					expect(response.statusCode).toBe(401);
				}
				const limited = await own.app.inject({
					method: "GET",
					url: "/api/me",
					remoteAddress: "10.200.0.1",
					headers: {
						...bearer("loom_bad_last"),
						"x-forwarded-for": `${spoofed(7)}, ${REAL_CLIENT}`,
					},
				});
				expect(limited.statusCode).toBe(429);
			} finally {
				await own.close();
			}
		});

		it("uses the socket address when no proxy header arrives", async () => {
			const own = await createTestApp({ configOverrides: { trustProxy: 1 } });
			try {
				for (let i = 0; i < 120; i++) {
					await own.app.inject({
						method: "GET",
						url: "/api/me",
						remoteAddress: "10.0.0.5",
					});
				}
				const limited = await own.app.inject({
					method: "GET",
					url: "/api/me",
					remoteAddress: "10.0.0.5",
				});
				expect(limited.statusCode).toBe(429);
			} finally {
				await own.close();
			}
		});
	});
});
