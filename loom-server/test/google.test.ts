import { generateKeyPair } from "jose";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import {
	buildGoogleAuthUrl,
	GoogleAuthError,
	HttpGoogleClient,
} from "../src/auth/google.js";
import { type Config, loadConfig } from "../src/config.js";
import { collections, createMongo, ensureIndexes } from "../src/db.js";
import { testEnv } from "./helpers/app.js";
import {
	type FakeGoogleServer,
	startFakeGoogleServer,
} from "./helpers/fake-google-server.js";

const CLIENT_ID = "test-client.apps.googleusercontent.com";

let fake: FakeGoogleServer;
let config: Config;

beforeAll(async () => {
	fake = await startFakeGoogleServer();
	config = loadConfig(
		testEnv({
			ALLOW_FAKE_GOOGLE: "1",
			GOOGLE_AUTH_URL: `${fake.url}/o/oauth2/v2/auth`,
			GOOGLE_TOKEN_URL: `${fake.url}/token`,
			GOOGLE_JWKS_URL: `${fake.url}/certs`,
			GOOGLE_ISSUER: fake.url,
		}),
	);
});

afterAll(async () => {
	await fake.close();
});

beforeEach(() => {
	fake.requests.length = 0;
});

function claims(overrides: Record<string, unknown> = {}) {
	const now = Math.floor(Date.now() / 1000);
	return {
		iss: fake.url,
		aud: CLIENT_ID,
		sub: "1234567890",
		email: "ana@cosmoxyn.com",
		email_verified: true,
		hd: "cosmoxyn.com",
		name: "Ana Rao",
		picture: "https://lh3.googleusercontent.com/a/pic",
		nonce: "n-1",
		iat: now,
		exp: now + 3600,
		...overrides,
	};
}

describe("buildGoogleAuthUrl", () => {
	it("builds the documented authorize URL with %20-separated scopes", () => {
		const url = buildGoogleAuthUrl(loadConfig(testEnv()), {
			state: "v1.a.b",
			nonce: "n-1",
			codeChallenge: "c-1",
		});
		expect(url).toBe(
			"https://accounts.google.com/o/oauth2/v2/auth?client_id=test-client.apps.googleusercontent.com&redirect_uri=http%3A%2F%2Flocalhost%3A8080%2Fauth%2Fgoogle%2Fcallback&response_type=code&scope=openid%20email%20profile&hd=cosmoxyn.com&state=v1.a.b&nonce=n-1&prompt=select_account&access_type=online&code_challenge=c-1&code_challenge_method=S256",
		);
	});
});

describe("HttpGoogleClient", () => {
	it("exchanges a code and returns the verified identity", async () => {
		fake.nextIdToken(claims());
		const identity = await new HttpGoogleClient(config).exchangeCode(
			"c-1",
			"v-1",
		);
		expect(identity).toEqual({
			sub: "1234567890",
			email: "ana@cosmoxyn.com",
			emailVerified: true,
			hd: "cosmoxyn.com",
			name: "Ana Rao",
			picture: "https://lh3.googleusercontent.com/a/pic",
			nonce: "n-1",
		});
		expect(fake.requests).toEqual([
			{
				code: "c-1",
				clientId: CLIENT_ID,
				clientSecret: "test-secret",
				redirectUri: "http://localhost:8080/auth/google/callback",
				grantType: "authorization_code",
				codeVerifier: "v-1",
			},
		]);
	});

	it("sends no code_verifier when none is given", async () => {
		fake.nextIdToken(claims());
		await new HttpGoogleClient(config).exchangeCode("c-3");
		expect(fake.requests[0]?.codeVerifier).toBeNull();
	});

	it("maps missing optional claims to null and a non-true email_verified to false", async () => {
		fake.nextIdToken(
			claims({
				hd: undefined,
				name: undefined,
				picture: undefined,
				email_verified: "true",
			}),
		);
		const identity = await new HttpGoogleClient(config).exchangeCode("c-2");
		expect(identity).toMatchObject({
			hd: null,
			name: null,
			picture: null,
			emailVerified: false,
		});
	});

	it.each([
		["a wrong audience", { aud: "someone-else" }],
		["a wrong issuer", { iss: "https://evil.example" }],
		["an expired token", { exp: Math.floor(Date.now() / 1000) - 3600 }],
		["no email", { email: undefined }],
		["no sub", { sub: undefined }],
	])("refuses %s", async (_name, overrides) => {
		fake.nextIdToken(claims(overrides));
		await expect(
			new HttpGoogleClient(config).exchangeCode("c"),
		).rejects.toBeInstanceOf(GoogleAuthError);
	});

	it("refuses a token signed by another key", async () => {
		const { privateKey } = await generateKeyPair("RS256");
		fake.nextIdToken(claims(), { key: privateKey });
		await expect(
			new HttpGoogleClient(config).exchangeCode("c"),
		).rejects.toBeInstanceOf(GoogleAuthError);
	});

	it("refuses an HTTP error and a response without id_token", async () => {
		fake.nextResponse(400, { error: "invalid_grant" });
		await expect(
			new HttpGoogleClient(config).exchangeCode("c"),
		).rejects.toBeInstanceOf(GoogleAuthError);
		fake.nextResponse(200, { access_token: "x" });
		await expect(
			new HttpGoogleClient(config).exchangeCode("c"),
		).rejects.toBeInstanceOf(GoogleAuthError);
	});

	it("refuses when Google cannot be reached", async () => {
		const offline = {
			...config,
			googleTokenUrl: "http://127.0.0.1:9/token",
		};
		await expect(
			new HttpGoogleClient(offline).exchangeCode("c"),
		).rejects.toBeInstanceOf(GoogleAuthError);
	});

	it("never puts the tokens in the error", async () => {
		fake.nextIdToken(claims({ aud: "someone-else" }));
		const error = await new HttpGoogleClient(config)
			.exchangeCode("c")
			.catch((e: unknown) => e);
		expect(error).toBeInstanceOf(GoogleAuthError);
		expect(JSON.stringify(error)).not.toContain("fake-at-123");
		expect(String((error as Error).message)).not.toContain("eyJ");
	});
});

describe("injecting a Google client", () => {
	it("is refused unless NODE_ENV=test and ALLOW_FAKE_GOOGLE=1", () => {
		const plain = loadConfig(testEnv());
		const mongo = createMongo(plain);
		const google = { exchangeCode: async () => Promise.reject(new Error()) };
		expect(() => buildApp({ config: plain, mongo, google })).toThrow(
			/ALLOW_FAKE_GOOGLE/,
		);
		const production = { ...plain, nodeEnv: "production" as const };
		expect(() => buildApp({ config: production, mongo, google })).toThrow(
			/ALLOW_FAKE_GOOGLE/,
		);
		expect(() =>
			buildApp({ config: { ...plain, allowFakeGoogle: true }, mongo, google }),
		).not.toThrow();
	});
});

describe("full sign-in against an HTTP fake Google (ALLOW_FAKE_GOOGLE URLs)", () => {
	it("issues a key through the real HttpGoogleClient", async () => {
		const mongo = createMongo(config);
		await mongo.client.connect();
		await ensureIndexes(mongo.db);
		const app = buildApp({ config, mongo, logStream: { write: () => {} } });
		try {
			const start = await app.inject({
				method: "GET",
				url: "/api/desktop/session/request?type=api_key&port=4280&platform=desktop",
			});
			const location = new URL(String(start.headers.location));
			expect(location.origin).toBe(fake.url);
			const state = location.searchParams.get("state") ?? "";
			const nonce = location.searchParams.get("nonce") ?? "";
			fake.nextIdToken(claims({ nonce }));
			const callback = await app.inject({
				method: "GET",
				url: `/auth/google/callback?${new URLSearchParams({ code: "c-9", state })}`,
				headers: { cookie: `loom_oauth_${nonce}=1` },
			});
			expect(callback.statusCode).toBe(302);
			expect(String(callback.headers.location)).toMatch(
				/^http:\/\/127\.0\.0\.1:4280\/\?type=api_key&api_key=loom_/,
			);
			expect(fake.requests[0]?.code).toBe("c-9");
			expect(await collections(mongo.db).apiKeys.countDocuments()).toBe(1);
		} finally {
			await app.close();
			await mongo.db.dropDatabase();
			await mongo.client.close();
		}
	});
});
