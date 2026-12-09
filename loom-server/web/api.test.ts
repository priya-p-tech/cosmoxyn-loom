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
});
