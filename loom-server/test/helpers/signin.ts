import type { LightMyRequestResponse } from "fastify";
import type { TestApp } from "./app.js";
import type { IssueClaims } from "./fake-google-client.js";

export interface StartedSignIn {
	state: string;
	nonce: string;
	cookie: string;
	location: URL;
	response: LightMyRequestResponse;
}

export interface SignInOptions {
	email?: string;
	sub?: string;
	hd?: string | null;
	emailVerified?: boolean;
	name?: string | null;
	port?: number | null;
	platform?: "desktop" | "web";
	state?: string;
	userAgent?: string;
}

export interface SignInResult {
	apiKey: string | null;
	userId: string | null;
	cookie: string | null;
	location: string | null;
	response: LightMyRequestResponse;
}

export async function startDesktopSignIn(
	t: TestApp,
	options: {
		port?: number | null;
		platform?: "desktop" | "web";
		state?: string;
	} = {},
): Promise<StartedSignIn> {
	const query = new URLSearchParams({ type: "api_key" });
	if (options.port !== null) query.set("port", String(options.port ?? 4280));
	query.set("platform", options.platform ?? "desktop");
	if (options.state !== undefined) query.set("state", options.state);
	const response = await t.app.inject({
		method: "GET",
		url: `/api/desktop/session/request?${query}`,
	});
	return started(response);
}

export async function startWebSignIn(
	t: TestApp,
	next?: string,
): Promise<StartedSignIn> {
	const query = next === undefined ? "" : `?${new URLSearchParams({ next })}`;
	const response = await t.app.inject({
		method: "GET",
		url: `/auth/web/start${query}`,
	});
	return started(response);
}

function started(response: LightMyRequestResponse): StartedSignIn {
	if (response.statusCode !== 302) {
		throw new Error(`sign-in start returned ${response.statusCode}`);
	}
	const location = new URL(String(response.headers.location));
	const state = location.searchParams.get("state");
	const nonce = location.searchParams.get("nonce");
	if (state === null || nonce === null) {
		throw new Error("sign-in start did not send state and nonce");
	}
	return { state, nonce, cookie: oauthCookie(nonce), location, response };
}

export function oauthCookie(nonce: string): string {
	return `loom_oauth_${nonce}=1`;
}

export function callbackUrl(params: Record<string, string>): string {
	return `/auth/google/callback?${new URLSearchParams(params)}`;
}

export function sessionCookie(
	response: LightMyRequestResponse,
	name = "loom_session",
): string | null {
	const cookie = response.cookies.find((c) => c.name === name);
	return cookie === undefined ? null : cookie.value;
}

export async function completeSignIn(
	t: TestApp,
	start: StartedSignIn,
	options: SignInOptions = {},
): Promise<SignInResult> {
	const claims: IssueClaims = {
		email: options.email ?? "ana@cosmoxyn.com",
		nonce: start.nonce,
		emailVerified: options.emailVerified ?? true,
		hd: options.hd === undefined ? "cosmoxyn.com" : options.hd,
	};
	if (options.name !== undefined) claims.name = options.name;
	if (options.sub !== undefined) claims.sub = options.sub;
	const code = t.google.issue(
		claims,
		start.location.searchParams.get("code_challenge"),
	);
	const response = await t.app.inject({
		method: "GET",
		url: callbackUrl({ code, state: start.state }),
		headers:
			options.userAgent === undefined
				? { cookie: start.cookie }
				: { cookie: start.cookie, "user-agent": options.userAgent },
	});
	const location =
		typeof response.headers.location === "string"
			? response.headers.location
			: null;
	const params =
		location === null
			? null
			: new URL(location, "http://localhost:8080").searchParams;
	return {
		apiKey: params?.get("api_key") ?? null,
		userId: params?.get("user_id") ?? null,
		cookie: sessionCookie(response),
		location,
		response,
	};
}

export async function signIn(
	t: TestApp,
	options: SignInOptions = {},
): Promise<SignInResult> {
	const start = await startDesktopSignIn(t, {
		port: options.port === undefined ? 4280 : options.port,
		platform: options.platform ?? "desktop",
		...(options.state === undefined ? {} : { state: options.state }),
	});
	return completeSignIn(t, start, options);
}

export async function signInWithKey(
	t: TestApp,
	email = "ana@cosmoxyn.com",
): Promise<{ apiKey: string; userId: string; cookie: string }> {
	const result = await signIn(t, { email });
	if (
		result.apiKey === null ||
		result.userId === null ||
		result.cookie === null
	) {
		throw new Error(`sign-in failed with ${result.response.statusCode}`);
	}
	return {
		apiKey: result.apiKey,
		userId: result.userId,
		cookie: result.cookie,
	};
}
