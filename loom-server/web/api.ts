export type BannerState =
	| { kind: "hidden" }
	| { kind: "waking" }
	| { kind: "offline"; retry: () => void }
	| { kind: "expired" }
	| { kind: "rate-limited" };

export interface Banner {
	show(state: BannerState): void;
}

export class ApiFailure extends Error {
	readonly status: number;
	readonly code: string;

	constructor(status: number, code: string, message: string) {
		super(message);
		this.name = "ApiFailure";
		this.status = status;
		this.code = code;
	}
}

export interface ApiOptions {
	banner: Banner;
	fetch?: typeof fetch;
	sleep?: (ms: number) => Promise<void>;
	now?: () => number;
	budgetMs?: number;
	wakeAfterMs?: number;
	newIdempotencyKey?: () => string;
}

export interface RequestOptions {
	quiet?: boolean;
}

export const BUDGET_MS = 90_000;
export const WAKE_AFTER_MS = 5_000;
const FIRST_BACKOFF_MS = 2_000;

const defaultSleep = (ms: number) =>
	new Promise<void>((resolve) => setTimeout(resolve, ms));

function randomIdempotencyKey(): string {
	const bytes = new Uint8Array(16);
	crypto.getRandomValues(bytes);
	return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
		"",
	);
}

type Attempt =
	| { kind: "response"; response: Response }
	| { kind: "unreachable" };

function messageFrom(body: unknown, fallback: string): string {
	if (typeof body === "object" && body !== null && "message" in body) {
		const message = (body as { message: unknown }).message;
		if (typeof message === "string" && message !== "") return message;
	}
	return fallback;
}

function codeFrom(body: unknown): string {
	if (typeof body === "object" && body !== null && "error" in body) {
		const code = (body as { error: unknown }).error;
		if (typeof code === "string") return code;
	}
	return "unknown";
}

async function readJson(response: Response): Promise<unknown> {
	try {
		return await response.json();
	} catch {
		return null;
	}
}

export function createApi(options: ApiOptions) {
	const doFetch = options.fetch ?? ((input, init) => fetch(input, init));
	const sleep = options.sleep ?? defaultSleep;
	const now = options.now ?? (() => Date.now());
	const budgetMs = options.budgetMs ?? BUDGET_MS;
	const wakeAfterMs = options.wakeAfterMs ?? WAKE_AFTER_MS;
	const newIdempotencyKey = options.newIdempotencyKey ?? randomIdempotencyKey;
	let shown: BannerState["kind"] = "hidden";
	let wakingRequests = 0;

	function show(state: BannerState) {
		shown = state.kind;
		options.banner.show(state);
	}

	function startWaking() {
		wakingRequests += 1;
		if (shown === "hidden") show({ kind: "waking" });
	}

	function stopWaking() {
		wakingRequests = Math.max(0, wakingRequests - 1);
		if (wakingRequests === 0 && shown === "waking") show({ kind: "hidden" });
	}

	async function attempt(
		method: string,
		path: string,
		body: unknown,
		headers: Record<string, string>,
		timeoutMs: number,
	): Promise<Attempt> {
		const init: RequestInit = {
			method,
			credentials: "same-origin",
			headers,
			signal: AbortSignal.timeout(Math.max(1, timeoutMs)),
		};
		if (body !== undefined) init.body = JSON.stringify(body);
		try {
			const response = await doFetch(path, init);
			if (response.status === 503) return { kind: "unreachable" };
			return { kind: "response", response };
		} catch {
			return { kind: "unreachable" };
		}
	}

	async function withinBudget(
		method: string,
		path: string,
		body: unknown,
		headers: Record<string, string>,
		quiet: boolean,
		onUncertain: () => void,
	): Promise<Response | null> {
		const started = now();
		let backoff = FIRST_BACKOFF_MS;
		let wakingShown = false;
		const timer = quiet
			? null
			: setTimeout(() => {
					wakingShown = true;
					startWaking();
				}, wakeAfterMs);
		try {
			for (;;) {
				const remaining = budgetMs - (now() - started);
				const result = await attempt(method, path, body, headers, remaining);
				if (result.kind === "response") return result.response;
				onUncertain();
				if (budgetMs - (now() - started) <= backoff) return null;
				await sleep(backoff);
				backoff *= 2;
			}
		} finally {
			if (timer !== null) clearTimeout(timer);
			if (wakingShown) stopWaking();
		}
	}

	async function request<T>(
		method: string,
		path: string,
		body?: unknown,
		requestOptions: RequestOptions = {},
	): Promise<T | null> {
		const quiet = requestOptions.quiet === true;
		const headers: Record<string, string> = { accept: "application/json" };
		if (body !== undefined) headers["content-type"] = "application/json";
		if (method === "POST") headers["idempotency-key"] = newIdempotencyKey();
		let uncertain = false;
		const markUncertain = () => {
			uncertain = true;
		};
		for (;;) {
			const response = await withinBudget(
				method,
				path,
				body,
				headers,
				quiet,
				markUncertain,
			);
			if (response === null) {
				if (quiet) {
					throw new ApiFailure(0, "unreachable", "Couldn't reach the server.");
				}
				await new Promise<void>((resolve) => {
					show({
						kind: "offline",
						retry: () => {
							show({ kind: "hidden" });
							resolve();
						},
					});
				});
				continue;
			}
			if (response.status === 204) return null;
			if (method === "DELETE" && response.status === 404 && uncertain) {
				return null;
			}
			const json = await readJson(response);
			if (response.ok) return json as T;
			if (response.status === 401) {
				show({ kind: "expired" });
				throw new ApiFailure(401, "unauthorized", "Your sign-in expired.");
			}
			if (response.status === 429) {
				if (!quiet) show({ kind: "rate-limited" });
				throw new ApiFailure(
					429,
					"rate_limited",
					"Too many requests, try again in a minute.",
				);
			}
			throw new ApiFailure(
				response.status,
				codeFrom(json),
				messageFrom(json, "Something went wrong. Try again."),
			);
		}
	}

	return {
		get: <T>(path: string, options?: RequestOptions) =>
			request<T>("GET", path, undefined, options),
		post: <T>(path: string, body: unknown) => request<T>("POST", path, body),
		patch: <T>(path: string, body: unknown) => request<T>("PATCH", path, body),
		delete: (path: string) => request<null>("DELETE", path),
	};
}

export type Api = ReturnType<typeof createApi>;
