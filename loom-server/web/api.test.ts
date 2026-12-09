import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiFailure, type BannerState, createApi } from "./api.js";

function json(status: number, body: unknown) {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});
}

function setup(responses: (() => Promise<Response>)[]) {
	const states: BannerState[] = [];
	const calls: { path: string; init: RequestInit | undefined }[] = [];
	const fetchMock = vi.fn(
		async (path: string | URL | Request, init?: RequestInit) => {
			calls.push({ path: String(path), init });
			const next = responses.shift();
			if (!next) throw new Error("no more responses");
			return next();
		},
	);
	const api = createApi({
		banner: { show: (state) => states.push(state) },
		fetch: fetchMock as unknown as typeof fetch,
	});
	return { api, states, calls };
}

describe("api client", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("sends JSON with same-origin credentials and returns the body", async () => {
		const { api, calls, states } = setup([async () => json(201, { id: "c1" })]);
		const result = await api.post<{ id: string }>("/api/x", { body: "hi" });
		expect(result).toEqual({ id: "c1" });
		expect(calls[0]?.init?.credentials).toBe("same-origin");
		expect(calls[0]?.init?.method).toBe("POST");
		expect(calls[0]?.init?.body).toBe('{"body":"hi"}');
		expect(calls[0]?.init?.headers).toMatchObject({
			"content-type": "application/json",
		});
		expect(states).toEqual([]);
	});

	it("shows Waking the server after 5 s and hides it when the answer comes", async () => {
		let release: (response: Response) => void = () => {};
		const { api, states } = setup([
			() =>
				new Promise<Response>((resolve) => {
					release = resolve;
				}),
		]);
		const done = api.get("/api/slow");
		await vi.advanceTimersByTimeAsync(4_900);
		expect(states).toEqual([]);
		await vi.advanceTimersByTimeAsync(200);
		expect(states).toEqual([{ kind: "waking" }]);
		release(json(200, { ok: true }));
		await expect(done).resolves.toEqual({ ok: true });
		expect(states).toEqual([{ kind: "waking" }, { kind: "hidden" }]);
	});

	it("retries network errors and 503 with backoff until it works", async () => {
		const { api, calls } = setup([
			async () => {
				throw new TypeError("network");
			},
			async () => json(503, { error: "unavailable" }),
			async () => json(200, { items: [] }),
		]);
		const done = api.get("/api/videos/x/comments");
		await vi.advanceTimersByTimeAsync(2_000);
		expect(calls).toHaveLength(2);
		await vi.advanceTimersByTimeAsync(4_000);
		await expect(done).resolves.toEqual({ items: [] });
		expect(calls).toHaveLength(3);
	});

	it("offers Retry after the 90 s budget and starts again when clicked", async () => {
		const responses: (() => Promise<Response>)[] = [];
		for (let i = 0; i < 6; i++) {
			responses.push(async () => {
				throw new TypeError("network");
			});
		}
		responses.push(async () => json(200, { ok: 1 }));
		const { api, states } = setup(responses);
		const done = api.post("/api/x", { body: "draft" });
		await vi.advanceTimersByTimeAsync(90_000);
		const offline = states.at(-1);
		expect(offline?.kind).toBe("offline");
		if (offline?.kind !== "offline") throw new Error("not offline");
		offline.retry();
		await vi.advanceTimersByTimeAsync(0);
		await expect(done).resolves.toEqual({ ok: 1 });
	});

	it("shows Sign in again on 401 and throws", async () => {
		const { api, states } = setup([
			async () => json(401, { error: "unauthorized" }),
		]);
		await expect(api.post("/api/x", {})).rejects.toMatchObject({
			status: 401,
		});
		expect(states).toEqual([{ kind: "expired" }]);
	});

	it("shows the rate-limit message on 429", async () => {
		const { api, states } = setup([
			async () => json(429, { error: "rate_limited" }),
		]);
		await expect(api.delete("/api/x")).rejects.toBeInstanceOf(ApiFailure);
		expect(states).toEqual([{ kind: "rate-limited" }]);
	});

	it("passes the server's message for other errors", async () => {
		const { api } = setup([
			async () =>
				json(400, {
					error: "invalid_request",
					message: "Comment can't be empty",
					field: "body",
				}),
		]);
		await expect(api.post("/api/x", {})).rejects.toMatchObject({
			status: 400,
			code: "invalid_request",
			message: "Comment can't be empty",
		});
	});

	it("never shows a banner for quiet requests and gives up after the budget", async () => {
		const responses: (() => Promise<Response>)[] = [];
		for (let i = 0; i < 8; i++) {
			responses.push(async () => json(503, { error: "unavailable" }));
		}
		const { api, states } = setup(responses);
		const done = api.get("/api/poll", { quiet: true });
		const check = expect(done).rejects.toMatchObject({ code: "unreachable" });
		await vi.advanceTimersByTimeAsync(90_000);
		await check;
		expect(states).toEqual([]);
	});

	it("returns null for 204", async () => {
		const { api } = setup([async () => new Response(null, { status: 204 })]);
		await expect(api.delete("/api/comments/x")).resolves.toBeNull();
	});

	describe("non-idempotent writes after an uncertain attempt", () => {
		function header(init: RequestInit | undefined, name: string) {
			return (init?.headers as Record<string, string> | undefined)?.[name];
		}

		it("does not resend a POST without the same Idempotency-Key", async () => {
			const { api, calls } = setup([
				async () => {
					throw new TypeError("network");
				},
				async () => json(503, { error: "unavailable" }),
				async () => json(201, { id: "c1" }),
			]);
			const done = api.post("/api/videos/x/comments", { body: "hi" });
			await vi.advanceTimersByTimeAsync(6_000);
			await expect(done).resolves.toEqual({ id: "c1" });
			expect(calls).toHaveLength(3);
			const keys = calls.map((call) => header(call.init, "idempotency-key"));
			expect(keys[0]).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
			expect(new Set(keys).size).toBe(1);
		});

		it("keeps the key when the user presses Retry on the offline banner", async () => {
			const responses: (() => Promise<Response>)[] = [];
			for (let i = 0; i < 6; i++) {
				responses.push(async () => {
					throw new TypeError("network");
				});
			}
			responses.push(async () => json(201, { id: "c1" }));
			const { api, calls, states } = setup(responses);
			const done = api.post("/api/x", { body: "draft" });
			await vi.advanceTimersByTimeAsync(90_000);
			const offline = states.at(-1);
			if (offline?.kind !== "offline") throw new Error("not offline");
			offline.retry();
			await vi.advanceTimersByTimeAsync(0);
			await expect(done).resolves.toEqual({ id: "c1" });
			const keys = calls.map((call) => header(call.init, "idempotency-key"));
			expect(keys).toHaveLength(7);
			expect(new Set(keys).size).toBe(1);
		});

		it("gives each POST its own key", async () => {
			const { api, calls } = setup([
				async () => json(201, { id: "a" }),
				async () => json(201, { id: "b" }),
			]);
			await api.post("/api/x", { body: "one" });
			await api.post("/api/x", { body: "one" });
			const [first, second] = calls.map((call) =>
				header(call.init, "idempotency-key"),
			);
			expect(first).toBeDefined();
			expect(first).not.toBe(second);
		});

		it("sends no key on GET, PATCH or DELETE", async () => {
			const { api, calls } = setup([
				async () => json(200, {}),
				async () => json(200, {}),
				async () => new Response(null, { status: 204 }),
			]);
			await api.get("/api/x");
			await api.patch("/api/x", { body: "y" });
			await api.delete("/api/x");
			for (const call of calls) {
				expect(header(call.init, "idempotency-key")).toBeUndefined();
			}
		});

		it("a DELETE retried after a lost response treats 404 as done", async () => {
			const { api, calls, states } = setup([
				async () => {
					throw new TypeError("network");
				},
				async () => json(404, { error: "not_found" }),
			]);
			const done = api.delete("/api/comments/c1");
			await vi.advanceTimersByTimeAsync(2_000);
			await expect(done).resolves.toBeNull();
			expect(calls).toHaveLength(2);
			expect(states).toEqual([]);
		});

		it("a DELETE retried after a 503 treats 404 as done", async () => {
			const { api } = setup([
				async () => json(503, { error: "unavailable" }),
				async () => json(404, { error: "not_found" }),
			]);
			const done = api.delete("/api/comments/c1");
			await vi.advanceTimersByTimeAsync(2_000);
			await expect(done).resolves.toBeNull();
		});

		it("a DELETE that gets 404 on its first attempt still fails", async () => {
			const { api } = setup([async () => json(404, { error: "not_found" })]);
			await expect(api.delete("/api/comments/c1")).rejects.toMatchObject({
				status: 404,
				code: "not_found",
			});
		});

		it("a PATCH retried after a lost response does not hide a real 404", async () => {
			const { api } = setup([
				async () => {
					throw new TypeError("network");
				},
				async () => json(404, { error: "not_found" }),
			]);
			const done = api.patch("/api/comments/c1", { body: "x" });
			const check = expect(done).rejects.toMatchObject({ status: 404 });
			await vi.advanceTimersByTimeAsync(2_000);
			await check;
		});
	});
});
