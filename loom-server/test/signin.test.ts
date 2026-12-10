import { createHash } from "node:crypto";
import { ObjectId } from "mongodb";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { collections } from "../src/db.js";
import { sha256Hex } from "../src/security/crypto.js";
import { createState, verifyState } from "../src/security/state.js";
import { createTestApp, type TestApp } from "./helpers/app.js";
import {
	callbackUrl,
	completeSignIn,
	oauthCookie,
	sessionCookie,
	signIn,
	startDesktopSignIn,
	startWebSignIn,
} from "./helpers/signin.js";

const COMPANY_TEXT = "Use your company account";
const BROKEN_LINK =
	"This sign-in link is broken. Start sign-in again from the app.";
const EXPIRED_LINK =
	"This sign-in link expired or was already used. Start sign-in again from the app.";

let t: TestApp;

beforeAll(async () => {
	t = await createTestApp();
});

afterAll(async () => {
	await t.close();
});

afterEach(async () => {
	const c = collections(t.db);
	await Promise.all([
		c.users.deleteMany({}),
		c.apiKeys.deleteMany({}),
		c.webSessions.deleteMany({}),
		c.oauthStates.deleteMany({}),
		c.videos.deleteMany({}),
	]);
});

async function counts() {
	const c = collections(t.db);
	return {
		users: await c.users.countDocuments(),
		keys: await c.apiKeys.countDocuments(),
		sessions: await c.webSessions.countDocuments(),
	};
}

function expectNoStore(headers: Record<string, unknown>) {
	expect(headers["cache-control"]).toBe("no-store");
	expect(headers["referrer-policy"]).toBe("no-referrer");
}

function s256(verifier: string): string {
	return createHash("sha256").update(verifier).digest("base64url");
}

describe("PKCE on the Google code exchange", () => {
	it.each([
		["desktop", () => startDesktopSignIn(t)],
		["web", () => startWebSignIn(t)],
	])(
		"%s sign-in sends an S256 challenge and the matching verifier",
		async (_kind, begin) => {
			const first = await begin();
			const second = await begin();
			const challenge = first.location.searchParams.get("code_challenge");
			expect(challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
			expect(first.location.searchParams.get("code_challenge_method")).toBe(
				"S256",
			);
			expect(second.location.searchParams.get("code_challenge")).not.toBe(
				challenge,
			);
			const row = await collections(t.db).oauthStates.findOne({
				_id: first.nonce,
			});
			const verifier = row?.codeVerifier;
			expect(verifier).toMatch(/^[A-Za-z0-9_-]{43,128}$/);
			expect(first.response.headers.location).not.toContain(String(verifier));
			expect(first.state).not.toContain(String(verifier));

			t.google.verifiers.length = 0;
			const result = await completeSignIn(t, first);
			expect(result.response.statusCode).toBe(302);
			expect(t.google.verifiers).toEqual([verifier]);
			expect(s256(String(verifier))).toBe(challenge);
		},
	);

	it("refuses the sign-in when Google rejects the verifier", async () => {
		const start = await startWebSignIn(t);
		const code = t.google.issue(
			{ email: "ana@cosmoxyn.com", nonce: start.nonce },
			s256("a-different-verifier"),
		);
		const response = await t.app.inject({
			method: "GET",
			url: callbackUrl({ code, state: start.state }),
			headers: { cookie: start.cookie },
		});
		expect(response.statusCode).toBe(502);
		expect(await counts()).toEqual({ users: 0, keys: 0, sessions: 0 });
	});

	it("still completes a sign-in started before PKCE (no stored verifier)", async () => {
		const start = await startDesktopSignIn(t);
		await collections(t.db).oauthStates.updateOne(
			{ _id: start.nonce },
			{ $unset: { codeVerifier: "" } },
		);
		const code = t.google.issue({
			email: "ana@cosmoxyn.com",
			nonce: start.nonce,
		});
		t.google.verifiers.length = 0;
		const response = await t.app.inject({
			method: "GET",
			url: callbackUrl({ code, state: start.state }),
			headers: { cookie: start.cookie },
		});
		expect(response.statusCode).toBe(302);
		expect(t.google.verifiers).toEqual([undefined]);
	});
});

describe("GET /api/desktop/session/request (SV-03)", () => {
	it("redirects to Google with every required parameter and a valid state", async () => {
		const start = await startDesktopSignIn(t, { port: 4280 });
		const { location } = start;
		expect(`${location.origin}${location.pathname}`).toBe(
			"https://accounts.google.com/o/oauth2/v2/auth",
		);
		const q = location.searchParams;
		expect(q.get("client_id")).toBe("test-client.apps.googleusercontent.com");
		expect(q.get("redirect_uri")).toBe(
			"http://localhost:8080/auth/google/callback",
		);
		expect(q.get("response_type")).toBe("code");
		expect(q.get("scope")).toBe("openid email profile");
		expect(q.get("hd")).toBe("cosmoxyn.com");
		expect(q.get("prompt")).toBe("select_account");
		expect(q.get("access_type")).toBe("online");
		expect(start.response.headers.location).toContain(
			"scope=openid%20email%20profile",
		);
		expectNoStore(start.response.headers);

		const verified = verifyState(
			t.config.stateSigningSecret,
			start.state,
			t.clock.now(),
		);
		expect(verified.ok).toBe(true);
		if (!verified.ok) return;
		expect(verified.payload).toMatchObject({
			k: "desktop",
			p: 4280,
			d: "desktop",
			x: null,
			n: start.nonce,
		});

		const row = await collections(t.db).oauthStates.findOne({
			_id: start.nonce,
		});
		expect(row?.kind).toBe("desktop");
		expect(row && row.expiresAt.getTime() - row.createdAt.getTime()).toBe(
			600_000,
		);
	});

	it("accepts no port (deep-link mode) and platform=web", async () => {
		const start = await startDesktopSignIn(t, {
			port: null,
			platform: "web",
		});
		const verified = verifyState(
			t.config.stateSigningSecret,
			start.state,
			t.clock.now(),
		);
		expect(verified.ok && verified.payload).toMatchObject({
			k: "desktop",
			p: null,
			d: "web",
		});
	});

	it("defaults to deep-link desktop sign-in with no query at all", async () => {
		const response = await t.app.inject({
			method: "GET",
			url: "/api/desktop/session/request",
		});
		expect(response.statusCode).toBe(302);
	});

	it.each([
		"port=0",
		"port=70000",
		"port=abc",
		"port=",
		"port=1023",
		"port=-1",
		"port=4280&port=4281",
		"type=token",
		"platform=linux",
	])("refuses %s with a 400 page and no redirect (SI-03)", async (query) => {
		const response = await t.app.inject({
			method: "GET",
			url: `/api/desktop/session/request?type=api_key&${query}`,
		});
		expect(response.statusCode).toBe(400);
		expect(response.headers.location).toBeUndefined();
		expect(response.headers["content-type"]).toMatch(/^text\/html/);
		expect(response.body).toContain(BROKEN_LINK);
		expect(await collections(t.db).oauthStates.countDocuments()).toBe(0);
	});

	it("accepts the edge ports 1024 and 65535", async () => {
		for (const port of [1024, 65535]) {
			const start = await startDesktopSignIn(t, { port });
			const verified = verifyState(
				t.config.stateSigningSecret,
				start.state,
				t.clock.now(),
			);
			expect(verified.ok && verified.payload.p).toBe(port);
		}
	});
});

describe("desktop per-attempt state (D141)", () => {
	const DESKTOP_STATE = "Zm9vYmFyLWRlc2t0b3Atc3RhdGUtMzItYnl0ZXMtX18";

	it("carries the state inside the signed OAuth state", async () => {
		const start = await startDesktopSignIn(t, { state: DESKTOP_STATE });
		const verified = verifyState(
			t.config.stateSigningSecret,
			start.state,
			t.clock.now(),
		);
		expect(verified.ok && verified.payload).toMatchObject({
			k: "desktop",
			p: 4280,
			s: DESKTOP_STATE,
		});
	});

	it("appends the state to the loopback redirect", async () => {
		const result = await signIn(t, { port: 4280, state: DESKTOP_STATE });
		expect(result.response.statusCode).toBe(302);
		expect(result.location).toMatch(
			new RegExp(
				`^http://127\\.0\\.0\\.1:4280/\\?type=api_key&api_key=loom_[A-Za-z0-9_-]{43}&user_id=[0-9a-f]{24}&state=${DESKTOP_STATE}$`,
			),
		);
	});

	it("appends the state to the app-link redirect", async () => {
		const result = await signIn(t, { port: null, state: DESKTOP_STATE });
		expect(result.response.statusCode).toBe(302);
		expect(result.location).toMatch(
			new RegExp(
				`^cosmoxyn-loom://signin\\?api_key=loom_[A-Za-z0-9_-]{43}&user_id=[0-9a-f]{24}&state=${DESKTOP_STATE}$`,
			),
		);
	});

	it("keeps the old redirects when the app sends no state", async () => {
		const start = await startDesktopSignIn(t);
		const verified = verifyState(
			t.config.stateSigningSecret,
			start.state,
			t.clock.now(),
		);
		expect(verified.ok && "s" in verified.payload).toBe(false);
		const loopback = await completeSignIn(t, start);
		expect(loopback.location).not.toContain("state=");
		const deepLink = await signIn(t, { port: null });
		expect(deepLink.location).not.toContain("state=");
	});

	it.each([
		["16 characters", "a".repeat(16)],
		["128 characters", "A-_9".repeat(32)],
	])("accepts a state of %s", async (_name, state) => {
		const result = await signIn(t, { state });
		expect(result.response.statusCode).toBe(302);
		expect(new URL(result.location ?? "").searchParams.get("state")).toBe(
			state,
		);
	});

	it.each([
		["empty", "state="],
		["15 characters", `state=${"a".repeat(15)}`],
		["129 characters", `state=${"a".repeat(129)}`],
		["a dot", `state=${"a".repeat(20)}.b`],
		["a plus", `state=${"a".repeat(20)}%2Bb`],
		["a slash", `state=${"a".repeat(20)}%2Fb`],
		["a space", `state=${"a".repeat(20)}%20b`],
		["an ampersand", `state=${"a".repeat(20)}%26api_key%3Dx`],
		["a non-ASCII letter", `state=${"a".repeat(20)}%C3%A9`],
		["a repeated key", `state=${"a".repeat(20)}&state=${"b".repeat(20)}`],
	])("refuses a state with %s with the 400 page", async (_name, query) => {
		const response = await t.app.inject({
			method: "GET",
			url: `/api/desktop/session/request?type=api_key&port=4280&platform=desktop&${query}`,
		});
		expect(response.statusCode).toBe(400);
		expect(response.headers.location).toBeUndefined();
		expect(response.headers["content-type"]).toMatch(/^text\/html/);
		expect(response.body).toContain(BROKEN_LINK);
		expect(await collections(t.db).oauthStates.countDocuments()).toBe(0);
	});

	it("keeps the state in the Try again link after a cancel", async () => {
		const start = await startDesktopSignIn(t, {
			port: 5123,
			state: DESKTOP_STATE,
		});
		const response = await t.app.inject({
			method: "GET",
			url: callbackUrl({ error: "access_denied", state: start.state }),
			headers: { cookie: start.cookie },
		});
		expect(response.statusCode).toBe(200);
		expect(response.body).toContain(
			`href="/api/desktop/session/request?type=api_key&amp;port=5123&amp;platform=desktop&amp;state=${DESKTOP_STATE}"`,
		);
	});

	it("never writes the desktop state to the log", async () => {
		const own = await createTestApp({ env: { LOG_LEVEL: "trace" } });
		try {
			const result = await signIn(own, { state: DESKTOP_STATE });
			expect(result.response.statusCode).toBe(302);
			expect(own.logs.length).toBeGreaterThan(0);
			expect(own.logs.join("\n")).not.toContain(DESKTOP_STATE);
		} finally {
			await own.close();
		}
	});
});

describe("sign-in is bound to the browser that started it (D27)", () => {
	it("sets a short-lived per-nonce cookie scoped to the callback", async () => {
		const start = await startDesktopSignIn(t);
		const cookie = start.response.cookies.find(
			(c) => c.name === `loom_oauth_${start.nonce}`,
		);
		expect(cookie).toMatchObject({
			value: "1",
			path: "/auth/google/callback",
			maxAge: 600,
			httpOnly: true,
			sameSite: "Lax",
		});
		expect(cookie?.secure).toBeFalsy();
	});

	it("refuses a callback from another browser and keeps the nonce for the right one", async () => {
		const start = await startDesktopSignIn(t);
		const code = t.google.issue({
			email: "ana@cosmoxyn.com",
			nonce: start.nonce,
		});
		const url = callbackUrl({ code, state: start.state });
		for (const cookie of [undefined, oauthCookie("someone-elses-nonce")]) {
			const response = await t.app.inject({
				method: "GET",
				url,
				headers: cookie === undefined ? {} : { cookie },
			});
			expect(response.statusCode).toBe(400);
			expect(response.body).toContain(EXPIRED_LINK);
		}
		expect(await counts()).toEqual({ users: 0, keys: 0, sessions: 0 });
		expect(
			await collections(t.db).oauthStates.findOne({ _id: start.nonce }),
		).not.toBeNull();
		const own = await t.app.inject({
			method: "GET",
			url,
			headers: { cookie: start.cookie },
		});
		expect(own.statusCode).toBe(302);
		const cleared = own.cookies.find(
			(c) => c.name === `loom_oauth_${start.nonce}`,
		);
		expect(cleared).toMatchObject({ value: "", maxAge: 0 });
	});

	it("sets the cookie for web sign-in too, Secure over https", async () => {
		const secure = await createTestApp({
			env: { PUBLIC_BASE_URL: "https://loom.example.com" },
		});
		try {
			const start = await startWebSignIn(secure, "/");
			const cookie = start.response.cookies.find(
				(c) => c.name === `loom_oauth_${start.nonce}`,
			);
			expect(cookie?.secure).toBe(true);
		} finally {
			await secure.close();
		}
	});
});

describe("GET /auth/google/callback, desktop", () => {
	it("creates the user and redirects to the loopback with a key (SV-04)", async () => {
		const result = await signIn(t, { port: 4280, email: "ana@cosmoxyn.com" });
		expect(result.response.statusCode).toBe(302);
		expect(result.location).toMatch(
			/^http:\/\/127\.0\.0\.1:4280\/\?type=api_key&api_key=loom_[A-Za-z0-9_-]{43}&user_id=[0-9a-f]{24}$/,
		);
		expectNoStore(result.response.headers);

		const user = await collections(t.db).users.findOne({
			email: "ana@cosmoxyn.com",
		});
		expect(user?._id.toHexString()).toBe(result.userId);
		expect(user).toMatchObject({
			googleSub: "sub-ana@cosmoxyn.com",
			name: "Ana Rao",
			pictureUrl: null,
			disabled: false,
		});
		const key = await collections(t.db).apiKeys.findOne({});
		expect(key).toMatchObject({
			deviceLabel: "desktop",
			lastUsedAt: null,
			revokedAt: null,
		});
		expect(key?.keyHash).toBe(sha256Hex(result.apiKey ?? ""));
		expect(key?.userId.toHexString()).toBe(result.userId);
	});

	it("redirects to the app link when the state has no port (SV-05)", async () => {
		const result = await signIn(t, { port: null });
		expect(result.response.statusCode).toBe(302);
		expect(result.location).toMatch(
			/^cosmoxyn-loom:\/\/signin\?api_key=loom_[A-Za-z0-9_-]{43}&user_id=[0-9a-f]{24}$/,
		);
	});

	it("records platform=web as the key's device label", async () => {
		await signIn(t, { platform: "web" });
		const key = await collections(t.db).apiKeys.findOne({});
		expect(key?.deviceLabel).toBe("web");
	});

	it("also sets the web-session cookie in that browser (D14)", async () => {
		const result = await signIn(t, { userAgent: "Mozilla/5.0 test" });
		const cookie = result.response.cookies.find(
			(c) => c.name === "loom_session",
		);
		expect(cookie).toMatchObject({
			path: "/",
			httpOnly: true,
			sameSite: "Lax",
			maxAge: 2_592_000,
		});
		expect(cookie?.secure).toBeUndefined();
		expect(cookie?.domain).toBeUndefined();
		const session = await collections(t.db).webSessions.findOne({});
		expect(session?.tokenHash).toBe(sha256Hex(result.cookie ?? ""));
		expect(session?.userAgent).toBe("Mozilla/5.0 test");
		expect(
			(session?.expiresAt.getTime() ?? 0) - (session?.createdAt.getTime() ?? 0),
		).toBe(30 * 24 * 3600 * 1000);
	});

	it.each([
		["Gmail without hd", { email: "ana@gmail.com", hd: null }],
		["a wrong hd", { email: "ana@cosmoxyn.com", hd: "evil.com" }],
		[
			"an unverified email",
			{ email: "ana@cosmoxyn.com", emailVerified: false },
		],
	])("refuses %s with 403 and creates nothing (SV-06)", async (_name, opts) => {
		const before = await counts();
		const result = await signIn(t, opts);
		expect(result.response.statusCode).toBe(403);
		expect(result.response.body).toContain(COMPANY_TEXT);
		expect(result.response.body).toContain(
			"Use your cosmoxyn.com account. Personal Gmail accounts can&#39;t use Cosmoxyn Loom.",
		);
		expect(result.response.headers.location).toBeUndefined();
		expect(sessionCookie(result.response)).toBeNull();
		expect(await counts()).toEqual(before);
	});

	it("accepts an hd claim in another case", async () => {
		const result = await signIn(t, { hd: "Cosmoxyn.COM" });
		expect(result.response.statusCode).toBe(302);
	});

	it("refuses a tampered state with 400 and no key (SV-07)", async () => {
		const start = await startDesktopSignIn(t);
		const exchangesBefore = t.google.exchanges;
		const index = start.state.length - 5;
		const tampered =
			start.state.slice(0, index) +
			(start.state[index] === "A" ? "B" : "A") +
			start.state.slice(index + 1);
		const result = await completeSignIn(t, { ...start, state: tampered });
		expect(result.response.statusCode).toBe(400);
		expect(result.response.body).toContain(EXPIRED_LINK);
		expect(await counts()).toEqual({ users: 0, keys: 0, sessions: 0 });
		expect(t.google.exchanges).toBe(exchangesBefore);
	});

	it("refuses an expired state after 601 s with 400 and no key (SV-07)", async () => {
		const start = await startDesktopSignIn(t);
		t.clock.advance(601_000);
		const result = await completeSignIn(t, start);
		expect(result.response.statusCode).toBe(400);
		expect(result.response.body).toContain(EXPIRED_LINK);
		expect(await counts()).toEqual({ users: 0, keys: 0, sessions: 0 });
	});

	it("refuses a replayed callback (SI-08)", async () => {
		const start = await startDesktopSignIn(t);
		const code = t.google.issue({
			email: "ana@cosmoxyn.com",
			nonce: start.nonce,
		});
		const url = callbackUrl({ code, state: start.state });
		const headers = { cookie: start.cookie };
		const first = await t.app.inject({ method: "GET", url, headers });
		expect(first.statusCode).toBe(302);
		const replay = await t.app.inject({ method: "GET", url, headers });
		expect(replay.statusCode).toBe(400);
		expect(replay.body).toContain(EXPIRED_LINK);
		expect(await collections(t.db).apiKeys.countDocuments()).toBe(1);
	});

	it("refuses a validly signed state whose nonce was never stored", async () => {
		const state = createState(t.config.stateSigningSecret, {
			n: "never-stored-nonce",
			k: "desktop",
			p: 4280,
			d: "desktop",
			x: null,
			iat: Math.floor(t.clock.now().getTime() / 1000),
		});
		const code = t.google.issue({
			email: "ana@cosmoxyn.com",
			nonce: "never-stored-nonce",
		});
		const response = await t.app.inject({
			method: "GET",
			url: callbackUrl({ code, state }),
			headers: { cookie: oauthCookie("never-stored-nonce") },
		});
		expect(response.statusCode).toBe(400);
		expect(await collections(t.db).apiKeys.countDocuments()).toBe(0);
	});

	it("refuses a state whose kind differs from the stored nonce", async () => {
		const start = await startDesktopSignIn(t);
		const verified = verifyState(
			t.config.stateSigningSecret,
			start.state,
			t.clock.now(),
		);
		if (!verified.ok) throw new Error("bad state");
		const forged = createState(t.config.stateSigningSecret, {
			...verified.payload,
			k: "web",
			p: null,
			x: "/",
		});
		const result = await completeSignIn(t, { ...start, state: forged });
		expect(result.response.statusCode).toBe(400);
		expect(await counts()).toEqual({ users: 0, keys: 0, sessions: 0 });
	});

	it("refuses an ID token whose nonce does not match", async () => {
		const start = await startDesktopSignIn(t);
		const code = t.google.issue({
			email: "ana@cosmoxyn.com",
			nonce: "other-nonce",
		});
		const response = await t.app.inject({
			method: "GET",
			url: callbackUrl({ code, state: start.state }),
			headers: { cookie: start.cookie },
		});
		expect(response.statusCode).toBe(400);
		expect(await counts()).toEqual({ users: 0, keys: 0, sessions: 0 });
	});

	it("refuses a missing state or code", async () => {
		const start = await startDesktopSignIn(t);
		for (const url of [
			"/auth/google/callback",
			callbackUrl({ code: "x" }),
			callbackUrl({ state: start.state }),
		]) {
			const response = await t.app.inject({
				method: "GET",
				url,
				headers: { cookie: start.cookie },
			});
			expect(response.statusCode).toBe(400);
			expectNoStore(response.headers);
		}
		expect(await counts()).toEqual({ users: 0, keys: 0, sessions: 0 });
	});

	it("refuses repeated query parameters", async () => {
		const start = await startDesktopSignIn(t);
		const code = t.google.issue({
			email: "ana@cosmoxyn.com",
			nonce: start.nonce,
		});
		const response = await t.app.inject({
			method: "GET",
			url: `/auth/google/callback?code=${code}&code=${code}&state=${start.state}`,
			headers: { cookie: start.cookie },
		});
		expect(response.statusCode).toBe(400);
	});

	it("shows Sign-in cancelled with a Try again link that keeps the port (SI-07)", async () => {
		const start = await startDesktopSignIn(t, { port: 5123 });
		const response = await t.app.inject({
			method: "GET",
			url: callbackUrl({ error: "access_denied", state: start.state }),
			headers: { cookie: start.cookie },
		});
		expect(response.statusCode).toBe(200);
		expect(response.body).toContain("Sign-in cancelled");
		expect(response.body).toContain(
			'href="/api/desktop/session/request?type=api_key&amp;port=5123&amp;platform=desktop"',
		);
		expect(await counts()).toEqual({ users: 0, keys: 0, sessions: 0 });
	});

	it("gives a Google error page for other errors", async () => {
		const start = await startDesktopSignIn(t);
		const response = await t.app.inject({
			method: "GET",
			url: callbackUrl({ error: "server_error", state: start.state }),
			headers: { cookie: start.cookie },
		});
		expect(response.statusCode).toBe(400);
		expect(response.body).toContain("Google sign-in failed. Try again.");
	});

	it("gives 502 when the code exchange fails", async () => {
		const start = await startDesktopSignIn(t);
		t.google.failNext = true;
		const result = await completeSignIn(t, start);
		expect(result.response.statusCode).toBe(502);
		expect(result.response.body).toContain("Google sign-in failed. Try again.");
		expect(await counts()).toEqual({ users: 0, keys: 0, sessions: 0 });
	});

	it("refuses a disabled user with 403 and no key or session (SI-12)", async () => {
		await signIn(t, { email: "ana@cosmoxyn.com" });
		await collections(t.db).users.updateOne(
			{ email: "ana@cosmoxyn.com" },
			{ $set: { disabled: true } },
		);
		const before = await counts();
		const result = await signIn(t, { email: "ana@cosmoxyn.com" });
		expect(result.response.statusCode).toBe(403);
		expect(result.response.body).toContain(
			"Your account is disabled. Ask your admin.",
		);
		expect(sessionCookie(result.response)).toBeNull();
		expect(await counts()).toEqual(before);
	});

	it("matches the email in any case to one user (SI-13)", async () => {
		const first = await signIn(t, { email: "Ana@Cosmoxyn.com" });
		const second = await signIn(t, { email: "ana@cosmoxyn.com" });
		expect(first.userId).not.toBeNull();
		expect(second.userId).toBe(first.userId);
		expect(await collections(t.db).users.countDocuments()).toBe(1);
		const user = await collections(t.db).users.findOne({});
		expect(user?.email).toBe("ana@cosmoxyn.com");
	});

	describe("Google account identity (sub) and email changes", () => {
		it("keeps one user when the Google email changes but sub stays the same", async () => {
			const first = await signIn(t, {
				email: "ana@cosmoxyn.com",
				sub: "google-sub-ana",
			});
			const renamed = await signIn(t, {
				email: "Ana.K@cosmoxyn.com",
				sub: "google-sub-ana",
				name: "Ana K",
			});
			expect(renamed.response.statusCode).toBe(302);
			expect(renamed.location).toContain("http://127.0.0.1:4280/");
			expect(renamed.userId).toBe(first.userId);
			expect(renamed.apiKey).not.toBeNull();
			expect(renamed.cookie).not.toBeNull();
			expect(await collections(t.db).users.countDocuments()).toBe(1);
			const user = await collections(t.db).users.findOne({});
			expect(user?.email).toBe("ana.k@cosmoxyn.com");
			expect(user?.googleSub).toBe("google-sub-ana");
			expect(user?.name).toBe("Ana K");
		});

		it("keeps the user's videos when the email changes", async () => {
			const first = await signIn(t, {
				email: "ana@cosmoxyn.com",
				sub: "google-sub-ana",
			});
			if (first.apiKey === null) throw new Error("no key");
			const created = await t.app.inject({
				method: "POST",
				url: "/api/videos",
				headers: { authorization: `Bearer ${first.apiKey}` },
				payload: {
					youtubeVideoId: "dQw4w9WgXcQ",
					link: "https://youtu.be/dQw4w9WgXcQ",
					title: "Before the rename",
					durationSec: 10,
				},
			});
			expect(created.statusCode).toBe(201);
			const renamed = await signIn(t, {
				email: "ana.k@cosmoxyn.com",
				sub: "google-sub-ana",
			});
			const list = await t.app.inject({
				method: "GET",
				url: "/api/videos?owner=me",
				headers: { authorization: `Bearer ${renamed.apiKey}` },
			});
			expect(list.statusCode).toBe(200);
			expect(list.json().items).toHaveLength(1);
			expect(list.json().items[0].owner.email).toBe("ana.k@cosmoxyn.com");
		});

		it("also works for a web sign-in", async () => {
			await signIn(t, { email: "ana@cosmoxyn.com", sub: "google-sub-ana" });
			const start = await startWebSignIn(t);
			const result = await completeSignIn(t, start, {
				email: "ana.k@cosmoxyn.com",
				sub: "google-sub-ana",
			});
			expect(result.response.statusCode).toBe(302);
			expect(result.location).toBe("/");
			expect(result.cookie).not.toBeNull();
			expect(await collections(t.db).users.countDocuments()).toBe(1);
		});

		it("gives a friendly 409 page, not a 500, when the new email belongs to another user", async () => {
			const ana = await signIn(t, {
				email: "ana@cosmoxyn.com",
				sub: "google-sub-ana",
			});
			const other = await signIn(t, {
				email: "ana.k@cosmoxyn.com",
				sub: "google-sub-old-ana-k",
			});
			expect(other.userId).not.toBe(ana.userId);
			const before = {
				keys: await collections(t.db).apiKeys.countDocuments(),
				sessions: await collections(t.db).webSessions.countDocuments(),
			};
			const clash = await signIn(t, {
				email: "ana.k@cosmoxyn.com",
				sub: "google-sub-ana",
			});
			expect(clash.response.statusCode).toBe(409);
			expect(clash.response.headers["content-type"]).toContain("text/html");
			expect(clash.response.body).toContain("Ask your admin");
			expect(clash.apiKey).toBeNull();
			expect(clash.cookie).toBeNull();
			expect(await collections(t.db).apiKeys.countDocuments()).toBe(
				before.keys,
			);
			expect(await collections(t.db).webSessions.countDocuments()).toBe(
				before.sessions,
			);
			const users = await collections(t.db)
				.users.find({}, { sort: { email: 1 } })
				.toArray();
			expect(users.map((user) => [user.email, user.googleSub])).toEqual([
				["ana.k@cosmoxyn.com", "google-sub-old-ana-k"],
				["ana@cosmoxyn.com", "google-sub-ana"],
			]);
		});

		it("lets a new Google account with a reused email take over that email's user (SI-13)", async () => {
			const old = await signIn(t, {
				email: "ana@cosmoxyn.com",
				sub: "google-sub-ana-2019",
			});
			const reused = await signIn(t, {
				email: "ana@cosmoxyn.com",
				sub: "google-sub-ana-2026",
			});
			expect(reused.response.statusCode).toBe(302);
			expect(reused.userId).toBe(old.userId);
			const user = await collections(t.db).users.findOne({});
			expect(user?.googleSub).toBe("google-sub-ana-2026");
		});

		it("parallel first sign-ins of one new account make one user", async () => {
			const results = await Promise.all(
				[5101, 5102, 5103, 5104].map((port) =>
					signIn(t, { email: "new@cosmoxyn.com", sub: "google-sub-new", port }),
				),
			);
			expect(results.map((r) => r.response.statusCode)).toEqual([
				302, 302, 302, 302,
			]);
			expect(new Set(results.map((r) => r.userId)).size).toBe(1);
			expect(await collections(t.db).users.countDocuments()).toBe(1);
		});

		it("parallel sign-ins after a rename make no second user", async () => {
			await signIn(t, { email: "ana@cosmoxyn.com", sub: "google-sub-ana" });
			const results = await Promise.all(
				[5201, 5202, 5203].map((port) =>
					signIn(t, {
						email: "ana.k@cosmoxyn.com",
						sub: "google-sub-ana",
						port,
					}),
				),
			);
			expect(results.map((r) => r.response.statusCode)).toEqual([
				302, 302, 302,
			]);
			expect(await collections(t.db).users.countDocuments()).toBe(1);
		});

		it("logs the refusal reason for an email clash, never the email", async () => {
			const own = await createTestApp({ env: { LOG_LEVEL: "info" } });
			try {
				await signIn(own, { email: "ana@cosmoxyn.com", sub: "google-sub-ana" });
				await signIn(own, {
					email: "ana.k@cosmoxyn.com",
					sub: "google-sub-other",
				});
				const before = own.logs.length;
				const clash = await signIn(own, {
					email: "ana.k@cosmoxyn.com",
					sub: "google-sub-ana",
				});
				expect(clash.response.statusCode).toBe(409);
				const lines = own.logs.slice(before).join("\n");
				expect(lines).toContain('"reason":"email_taken"');
				expect(lines).not.toContain("ana.k@cosmoxyn.com");
				expect(lines).not.toContain("google-sub-ana");
			} finally {
				await own.close();
			}
		});

		it("still refuses a disabled user found by sub", async () => {
			await signIn(t, { email: "ana@cosmoxyn.com", sub: "google-sub-ana" });
			await collections(t.db).users.updateOne(
				{ googleSub: "google-sub-ana" },
				{ $set: { disabled: true } },
			);
			const renamed = await signIn(t, {
				email: "ana.k@cosmoxyn.com",
				sub: "google-sub-ana",
			});
			expect(renamed.response.statusCode).toBe(403);
			expect(renamed.apiKey).toBeNull();
		});
	});

	it("updates the name and lastSeenAt on each sign-in", async () => {
		await signIn(t, { name: "Ana" });
		t.clock.advance(5_000);
		await signIn(t, { name: "Ana Rao" });
		const user = await collections(t.db).users.findOne({});
		expect(user?.name).toBe("Ana Rao");
		expect(user?.lastSeenAt.getTime()).toBe(t.clock.now().getTime());
		expect(user?.createdAt.getTime()).toBe(t.clock.now().getTime() - 5_000);
	});

	it("gives each of two parallel sign-ins its own key (SI-10)", async () => {
		const [a, b] = await Promise.all([
			signIn(t, { port: 5001 }),
			signIn(t, { port: 5002 }),
		]);
		expect(a.location).toContain("127.0.0.1:5001");
		expect(b.location).toContain("127.0.0.1:5002");
		expect(a.apiKey).not.toBe(b.apiKey);
		expect(a.userId).toBe(b.userId);
		expect(await collections(t.db).apiKeys.countDocuments()).toBe(2);
	});

	it("handles two concurrent first sign-ins of the same person", async () => {
		const results = await Promise.all(
			Array.from({ length: 4 }, () => signIn(t, { email: "new@cosmoxyn.com" })),
		);
		for (const result of results) {
			expect(result.response.statusCode).toBe(302);
		}
		expect(new Set(results.map((r) => r.userId)).size).toBe(1);
		expect(await collections(t.db).users.countDocuments()).toBe(1);
	});
});

describe("web sign-in through the same callback", () => {
	it("redirects to a valid next path and creates no API key", async () => {
		const start = await startWebSignIn(t, "/v/Q2xk3_9aZtLm0PqR?t=134");
		const verified = verifyState(
			t.config.stateSigningSecret,
			start.state,
			t.clock.now(),
		);
		expect(verified.ok && verified.payload).toMatchObject({
			k: "web",
			p: null,
			x: "/v/Q2xk3_9aZtLm0PqR?t=134",
		});
		const result = await completeSignIn(t, start);
		expect(result.response.statusCode).toBe(302);
		expect(result.location).toBe("/v/Q2xk3_9aZtLm0PqR?t=134");
		expect(result.cookie).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(await counts()).toEqual({ users: 1, keys: 0, sessions: 1 });
	});

	it.each([
		"https://evil.com",
		"//evil.com",
		"/v/../admin",
		"/v/short",
		"/v/Q2xk3_9aZtLm0PqR?t=abc",
		"/\\evil.com",
	])("sends next=%s back to / (WP-04)", async (next) => {
		const start = await startWebSignIn(t, next);
		const result = await completeSignIn(t, start);
		expect(result.location).toBe("/");
	});

	it("uses / when next is missing", async () => {
		const start = await startWebSignIn(t);
		const result = await completeSignIn(t, start);
		expect(result.location).toBe("/");
	});

	it("gives a Try again link back to /auth/web/start on cancel", async () => {
		const start = await startWebSignIn(t, "/v/Q2xk3_9aZtLm0PqR");
		const response = await t.app.inject({
			method: "GET",
			url: callbackUrl({ error: "access_denied", state: start.state }),
			headers: { cookie: start.cookie },
		});
		expect(response.statusCode).toBe(200);
		expect(response.body).toContain(
			'href="/auth/web/start?next=%2Fv%2FQ2xk3_9aZtLm0PqR"',
		);
	});

	it("refuses Gmail with 403, no session row and no cookie (WP-10)", async () => {
		const start = await startWebSignIn(t, "/");
		const result = await completeSignIn(t, start, {
			email: "ana@gmail.com",
			hd: null,
		});
		expect(result.response.statusCode).toBe(403);
		expect(result.cookie).toBeNull();
		expect(await counts()).toEqual({ users: 0, keys: 0, sessions: 0 });
	});
});

describe("secure cookie when PUBLIC_BASE_URL is https", () => {
	let secure: TestApp;

	beforeAll(async () => {
		secure = await createTestApp({
			env: { PUBLIC_BASE_URL: "https://loom.example.com" },
		});
	});

	afterAll(async () => {
		await secure.close();
	});

	it("uses the __Host- prefix and Secure", async () => {
		const result = await signIn(secure);
		const cookie = result.response.cookies.find(
			(c) => c.name === "__Host-loom_session",
		);
		expect(cookie).toMatchObject({ secure: true, path: "/", httpOnly: true });
		expect(cookie?.domain).toBeUndefined();
		const userId = result.userId ?? "";
		expect(ObjectId.isValid(userId)).toBe(true);
	});
});
