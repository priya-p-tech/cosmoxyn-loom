import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { collections } from "../src/db.js";
import { randomToken } from "../src/security/crypto.js";
import { createState } from "../src/security/state.js";
import { fetchIssuedSecrets, signInAt } from "./fixtures/fakeGoogle.js";
import { bearer, expect, test } from "./fixtures/harness.js";
import { type Catcher, startCatcher } from "./fixtures/loopbackCatcher.js";
import { E2E_PORT } from "./fixtures/run.js";
import { closeSeed, db, resetDb, seedUser } from "./fixtures/seed.js";
import {
	baseServerEnv,
	SERVER_LOG,
	spawnServer,
	waitForPort,
} from "./fixtures/server.js";

const receivedKeys: string[] = [];
const desktopStates: string[] = [];
const catchers: Catcher[] = [];

async function catcher(): Promise<Catcher> {
	const started = await startCatcher();
	catchers.push(started);
	return started;
}

function startUrl(
	port: string | number | null,
	platform = "desktop",
	state?: string,
) {
	const query = new URLSearchParams({ type: "api_key" });
	if (port !== null) query.set("port", String(port));
	query.set("platform", platform);
	if (state !== undefined) query.set("state", state);
	return `/api/desktop/session/request?${query}`;
}

function newDesktopState(): string {
	const state = randomToken(32);
	desktopStates.push(state);
	return state;
}

async function keysFor(email: string): Promise<number> {
	const c = collections(await db());
	const user = await c.users.findOne({ email: email.toLowerCase() });
	if (user === null) return 0;
	return c.apiKeys.countDocuments({ userId: user._id });
}

async function signInThroughCatcher(
	page: Page,
	email: string,
	target?: Catcher,
) {
	const loop = target ?? (await catcher());
	await page.goto(startUrl(loop.port));
	await signInAt(page, { email });
	const hit = await loop.waitForHit();
	const key = hit.get("api_key");
	if (key) receivedKeys.push(key);
	return { hit, key: key ?? "", userId: hit.get("user_id") ?? "" };
}

test.beforeAll(async () => {
	await resetDb();
});

test.afterAll(async () => {
	await Promise.all(catchers.map((c) => c.close()));
	await closeSeed();
});

test("SI-01: a normal sign-in reaches the loopback catcher", async ({
	page,
}) => {
	const loop = await catcher();
	await page.goto(startUrl(loop.port));
	await expect(page).toHaveURL(
		/^http:\/\/127\.0\.0\.1:\d+\/o\/oauth2\/v2\/auth/,
	);
	await signInAt(page, { email: "ana@cosmoxyn.com" });
	await expect(
		page.getByRole("heading", { name: "You're signed in" }),
	).toBeVisible();
	const hit = await loop.waitForHit();
	expect(hit.get("type")).toBe("api_key");
	expect(hit.get("api_key")).toMatch(/^loom_[A-Za-z0-9_-]{43}$/);
	expect(hit.get("user_id")).toMatch(/^[0-9a-f]{24}$/);
	receivedKeys.push(hit.get("api_key") ?? "");
});

test("SI-02: without a port the callback redirects to the app scheme", async ({
	page,
}) => {
	await page.goto(startUrl(null));
	const callback = page.waitForResponse((response) =>
		response.url().includes("/auth/google/callback"),
	);
	await signInAt(page, { email: "ana@cosmoxyn.com" });
	const response = await callback;
	expect(response.status()).toBe(302);
	const location = response.headers().location ?? "";
	expect(location.startsWith("cosmoxyn-loom://signin?api_key=")).toBe(true);
	expect(location).toContain("&user_id=");
	receivedKeys.push(new URL(location).searchParams.get("api_key") ?? "");
});

for (const port of ["0", "70000", "abc", ""]) {
	test(`SI-03: port=${JSON.stringify(port)} gives a 400 page and no redirect`, async ({
		page,
		e2e,
	}) => {
		const response = await page.goto(startUrl(port));
		expect(response?.status()).toBe(400);
		expect(page.url().startsWith(e2e.baseUrl)).toBe(true);
		await expect(
			page.getByText(
				"This sign-in link is broken. Start sign-in again from the app.",
			),
		).toBeVisible();
	});
}

test("SI-04: a Gmail account without hd is refused", async ({ page }) => {
	const loop = await catcher();
	await page.goto(startUrl(loop.port));
	await signInAt(page, { email: "someone@gmail.com", hd: "" });
	await expect(
		page.getByText("Use your cosmoxyn.com account", { exact: false }),
	).toBeVisible();
	expect(await keysFor("someone@gmail.com")).toBe(0);
	expect(
		await collections(await db()).users.findOne({ email: "someone@gmail.com" }),
	).toBeNull();
	expect(loop.hits).toHaveLength(0);
});

test("SI-05: hd decides, not the email text", async ({ page }) => {
	const loop = await catcher();
	await page.goto(startUrl(loop.port));
	const callback = page.waitForResponse((r) =>
		r.url().includes("/auth/google/callback"),
	);
	await signInAt(page, { email: "x@cosmoxyn.com", hd: "evil.com" });
	expect((await callback).status()).toBe(403);
	await expect(
		page.getByRole("heading", { name: "Use your company account" }),
	).toBeVisible();
	expect(await keysFor("x@cosmoxyn.com")).toBe(0);
});

test("SI-06: an unverified email is refused", async ({ page }) => {
	const loop = await catcher();
	await page.goto(startUrl(loop.port));
	const callback = page.waitForResponse((r) =>
		r.url().includes("/auth/google/callback"),
	);
	await signInAt(page, { email: "unv@cosmoxyn.com", verified: false });
	expect((await callback).status()).toBe(403);
	expect(await keysFor("unv@cosmoxyn.com")).toBe(0);
});

test("SI-07: Cancel at Google shows Sign-in cancelled with Try again", async ({
	page,
}) => {
	const loop = await catcher();
	await page.goto(startUrl(loop.port));
	await signInAt(page, { email: "", cancel: true });
	await expect(
		page.getByRole("heading", { name: "Sign-in cancelled" }),
	).toBeVisible();
	const href = await page
		.getByRole("link", { name: "Try again" })
		.getAttribute("href");
	expect(href).toContain(`port=${loop.port}`);
});

test("SI-PKCE: Google is asked for an S256 challenge and the exchange proves it", async ({
	page,
}) => {
	const loop = await catcher();
	await page.goto(startUrl(loop.port));
	const authorize = new URL(page.url());
	expect(authorize.searchParams.get("code_challenge")).toMatch(
		/^[A-Za-z0-9_-]{43}$/,
	);
	expect(authorize.searchParams.get("code_challenge_method")).toBe("S256");
	await signInAt(page, { email: "pkce@cosmoxyn.com" });
	const hit = await loop.waitForHit();
	expect(hit.get("api_key")).toMatch(/^loom_/);
	receivedKeys.push(hit.get("api_key") ?? "");
	expect(await keysFor("pkce@cosmoxyn.com")).toBe(1);
});

test("SI-08: a replayed callback is refused and makes no second key", async ({
	page,
}) => {
	const loop = await catcher();
	await page.goto(startUrl(loop.port));
	const nonce = new URL(page.url()).searchParams.get("nonce") ?? "";
	const callback = page.waitForRequest((r) =>
		r.url().includes("/auth/google/callback"),
	);
	await signInAt(page, { email: "replay@cosmoxyn.com" });
	const url = (await callback).url();
	const first = await loop.waitForHit();
	expect(first.get("api_key")).toMatch(/^loom_/);
	receivedKeys.push(first.get("api_key") ?? "");
	const replay = await page.request.get(url, {
		maxRedirects: 0,
		headers: { cookie: `loom_oauth_${nonce}=1` },
	});
	expect(replay.status()).toBe(400);
	expect(await keysFor("replay@cosmoxyn.com")).toBe(1);
});

test("SI-09: an edited state is refused", async ({ page }) => {
	const loop = await catcher();
	let captured = "";
	await page.route("**/o/oauth2/v2/auth/decide", async (route) => {
		const response = await route.fetch({ maxRedirects: 0 });
		captured = response.headers().location ?? "";
		await route.fulfill({ status: 200, contentType: "text/plain", body: "" });
	});
	await page.goto(startUrl(loop.port));
	await signInAt(page, { email: "edit@cosmoxyn.com" });
	await expect.poll(() => captured).not.toBe("");
	const url = new URL(captured);
	const state = url.searchParams.get("state") ?? "";
	const index = 8;
	const flipped =
		state.slice(0, index) +
		(state[index] === "A" ? "B" : "A") +
		state.slice(index + 1);
	url.searchParams.set("state", flipped);
	const response = await page.request.get(url.toString(), { maxRedirects: 0 });
	expect(response.status()).toBe(400);
	expect(await keysFor("edit@cosmoxyn.com")).toBe(0);
	const original = await page.request.get(captured, { maxRedirects: 0 });
	expect(original.status()).toBe(302);
	expect(await keysFor("edit@cosmoxyn.com")).toBe(1);
});

test("SI-09: a state older than 10 minutes is refused", async ({
	page,
	e2e,
}) => {
	const nonce = randomToken(16);
	const now = new Date();
	await collections(await db()).oauthStates.insertOne({
		_id: nonce,
		kind: "desktop",
		createdAt: now,
		expiresAt: new Date(now.getTime() + 600_000),
	});
	const state = createState(Buffer.from(e2e.stateSecret, "base64"), {
		n: nonce,
		k: "desktop",
		p: 4280,
		d: "desktop",
		x: null,
		iat: Math.floor(now.getTime() / 1000) - 601,
	});
	const response = await page.request.get(
		`/auth/google/callback?${new URLSearchParams({ code: "fake-code-x", state })}`,
		{ maxRedirects: 0 },
	);
	expect(response.status()).toBe(400);
	expect(
		await collections(await db()).oauthStates.findOne({ _id: nonce }),
	).not.toBeNull();
});

test("SI-16 (D27): a callback opened in another browser is refused", async ({
	page,
	browser,
}) => {
	const loop = await catcher();
	let captured = "";
	await page.route("**/o/oauth2/v2/auth/decide", async (route) => {
		const response = await route.fetch({ maxRedirects: 0 });
		captured = response.headers().location ?? "";
		await route.fulfill({ status: 200, contentType: "text/plain", body: "" });
	});
	await page.goto(startUrl(loop.port));
	await signInAt(page, { email: "victim@cosmoxyn.com" });
	await expect.poll(() => captured).not.toBe("");

	const other = await browser.newContext();
	const otherPage = await other.newPage();
	const refused = await otherPage.goto(captured);
	expect(refused?.status()).toBe(400);
	await expect(
		otherPage.getByText("This sign-in link expired or was already used."),
	).toBeVisible();
	await other.close();
	expect(await keysFor("victim@cosmoxyn.com")).toBe(0);
	expect(loop.hits).toHaveLength(0);

	await page.unroute("**/o/oauth2/v2/auth/decide");
	await page.goto(captured);
	const hit = await loop.waitForHit();
	expect(hit.get("api_key")).toMatch(/^loom_/);
	receivedKeys.push(hit.get("api_key") ?? "");
});

test("SI-17 (D141): the app's state comes back on the loopback and the app link", async ({
	page,
}) => {
	const loop = await catcher();
	const loopbackState = newDesktopState();
	await page.goto(startUrl(loop.port, "desktop", loopbackState));
	await signInAt(page, { email: "state@cosmoxyn.com" });
	const hit = await loop.waitForHit();
	expect(hit.get("api_key")).toMatch(/^loom_/);
	expect(hit.get("state")).toBe(loopbackState);
	receivedKeys.push(hit.get("api_key") ?? "");

	const linkState = newDesktopState();
	await page.goto(startUrl(null, "desktop", linkState));
	const callback = page.waitForResponse((response) =>
		response.url().includes("/auth/google/callback"),
	);
	await signInAt(page, { email: "state@cosmoxyn.com" });
	const location = (await callback).headers().location ?? "";
	expect(location.startsWith("cosmoxyn-loom://signin?api_key=")).toBe(true);
	const params = new URL(location).searchParams;
	expect(params.get("state")).toBe(linkState);
	receivedKeys.push(params.get("api_key") ?? "");
	expect(await keysFor("state@cosmoxyn.com")).toBe(2);
});

for (const state of ["short", "a".repeat(129), `${"a".repeat(20)}.b`]) {
	test(`SI-17 (D141): state=${state.slice(0, 24)} gives a 400 page and no redirect`, async ({
		page,
		e2e,
	}) => {
		const response = await page.goto(startUrl(4280, "desktop", state));
		expect(response?.status()).toBe(400);
		expect(page.url().startsWith(e2e.baseUrl)).toBe(true);
		await expect(
			page.getByText(
				"This sign-in link is broken. Start sign-in again from the app.",
			),
		).toBeVisible();
	});
}

test("SI-10: two tabs at once get two distinct keys", async ({ context }) => {
	const [loopA, loopB] = [await catcher(), await catcher()];
	const [pageA, pageB] = [await context.newPage(), await context.newPage()];
	await Promise.all([
		pageA.goto(startUrl(loopA.port)),
		pageB.goto(startUrl(loopB.port)),
	]);
	await Promise.all([
		signInAt(pageA, { email: "tabs@cosmoxyn.com" }),
		signInAt(pageB, { email: "tabs@cosmoxyn.com" }),
	]);
	const [hitA, hitB] = await Promise.all([
		loopA.waitForHit(),
		loopB.waitForHit(),
	]);
	const keyA = hitA.get("api_key");
	const keyB = hitB.get("api_key");
	expect(keyA).toMatch(/^loom_/);
	expect(keyB).toMatch(/^loom_/);
	expect(keyA).not.toBe(keyB);
	receivedKeys.push(keyA ?? "", keyB ?? "");
});

test("SI-11: same user on two devices; signing out one leaves the other", async ({
	page,
	request,
}) => {
	const first = await signInThroughCatcher(page, "two@cosmoxyn.com");
	const second = await signInThroughCatcher(page, "two@cosmoxyn.com");
	expect(first.userId).toBe(second.userId);
	expect(first.key).not.toBe(second.key);
	const signout = await request.post("/api/auth/signout", {
		headers: bearer(first.key),
	});
	expect(signout.status()).toBe(204);
	const stillOk = await request.get("/api/me", {
		headers: bearer(second.key),
	});
	expect(stillOk.status()).toBe(200);
	const gone = await request.get("/api/me", { headers: bearer(first.key) });
	expect(gone.status()).toBe(401);
});

test("SI-12: a disabled user is refused", async ({ page }) => {
	await seedUser({ email: "dis@cosmoxyn.com", disabled: true });
	const loop = await catcher();
	await page.goto(startUrl(loop.port));
	await signInAt(page, { email: "dis@cosmoxyn.com" });
	await expect(page.getByText("Ask your admin")).toBeVisible();
	expect(await keysFor("dis@cosmoxyn.com")).toBe(0);
	expect(loop.hits).toHaveLength(0);
});

test("SI-13: upper-case and lower-case email are one user", async ({
	page,
}) => {
	const upper = await signInThroughCatcher(page, "Zoe@Cosmoxyn.com");
	const lower = await signInThroughCatcher(page, "zoe@cosmoxyn.com");
	expect(upper.userId).toBe(lower.userId);
	expect(
		await collections(await db()).users.countDocuments({
			email: /^zoe@cosmoxyn\.com$/i,
		}),
	).toBe(1);
});

test("SI-14: production refuses the fake Google settings", async ({ e2e }) => {
	const base = baseServerEnv({
		port: E2E_PORT + 10,
		mongoUri: e2e.mongoUri,
		db: "loom_e2e_si14",
		googleUrl: e2e.googleUrl,
		stateSecret: e2e.stateSecret,
	});
	const production = {
		...base,
		NODE_ENV: "production",
		PUBLIC_BASE_URL: "https://loom.example.com",
	};
	const started = Date.now();
	const fake = spawnServer({ ...production, ALLOW_FAKE_GOOGLE: "1" });
	const fakeExit = await fake.exited;
	expect(Date.now() - started).toBeLessThan(5_000);
	expect(fakeExit.code).not.toBe(0);
	expect(fakeExit.stderr).toContain("ALLOW_FAKE_GOOGLE");

	const tokenOnly = spawnServer({
		...production,
		ALLOW_FAKE_GOOGLE: undefined,
		GOOGLE_AUTH_URL: undefined,
		GOOGLE_JWKS_URL: undefined,
		GOOGLE_ISSUER: undefined,
	});
	const tokenExit = await tokenOnly.exited;
	expect(tokenExit.code).not.toBe(0);
	expect(tokenExit.stderr).toContain("GOOGLE_TOKEN_URL");
});

test("SI-15: a cold start delays the first request but sign-in finishes", async ({
	page,
	e2e,
}) => {
	test.setTimeout(150_000);
	const port = E2E_PORT + 11;
	const server = spawnServer({
		...baseServerEnv({
			port,
			mongoUri: e2e.mongoUri,
			db: e2e.db,
			googleUrl: e2e.googleUrl,
			stateSecret: e2e.stateSecret,
		}),
		LOOM_TEST_FIRST_REQUEST_DELAY_MS: "60000",
	});
	try {
		await waitForPort(port);
		const loop = await catcher();
		const started = Date.now();
		await page.goto(`http://127.0.0.1:${port}${startUrl(loop.port)}`, {
			timeout: 90_000,
		});
		expect(Date.now() - started).toBeGreaterThan(55_000);
		await signInAt(page, { email: "cold@cosmoxyn.com" });
		const hit = await loop.waitForHit();
		expect(hit.get("api_key")).toMatch(/^loom_/);
		receivedKeys.push(hit.get("api_key") ?? "");
		await expect(
			page.getByRole("heading", { name: "You're signed in" }),
		).toBeVisible();
	} finally {
		await server.stop();
	}
});

test("SI-LOG: the server log holds no codes, tokens or keys", async ({
	e2e,
}) => {
	const secrets = await fetchIssuedSecrets(e2e.googleUrl);
	expect(secrets.length).toBeGreaterThan(0);
	expect(receivedKeys.length).toBeGreaterThan(5);
	const log = readFileSync(SERVER_LOG, "utf8");
	expect(log.length).toBeGreaterThan(0);
	expect(desktopStates.length).toBeGreaterThan(1);
	for (const secret of [...secrets, ...receivedKeys, ...desktopStates]) {
		expect(secret).not.toBe("");
		expect(log.includes(secret), "a secret reached the server log").toBe(false);
	}
});
