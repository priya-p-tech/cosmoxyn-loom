import assert from "node:assert/strict";
import { createHash, createPublicKey, verify } from "node:crypto";
import { after, before, test } from "node:test";
import {
	childEnv,
	E2E_CLIENT_ID,
	E2E_CLIENT_SECRET,
	E2E_EMAIL,
	parseRealServerArgs,
	serverEnv,
	startFakeGoogle,
} from "./loom-e2e-real-server.mjs";

let google;
before(async () => {
	google = await startFakeGoogle();
});
after(() => google.close());

const verifier = "v".repeat(64);
const challenge = createHash("sha256").update(verifier).digest("base64url");

async function authorize(overrides = {}) {
	const url = new URL(`${google.url}/o/oauth2/v2/auth`);
	url.search = new URLSearchParams({
		client_id: E2E_CLIENT_ID,
		redirect_uri: "http://127.0.0.1:5555/auth/google/callback",
		state: "signed-state",
		nonce: "n-1",
		code_challenge: challenge,
		code_challenge_method: "S256",
		...overrides,
	}).toString();
	return fetch(url, { redirect: "manual" });
}

function exchange(code, overrides = {}) {
	return fetch(`${google.url}/token`, {
		method: "POST",
		body: new URLSearchParams({
			code,
			client_id: E2E_CLIENT_ID,
			client_secret: E2E_CLIENT_SECRET,
			redirect_uri: "http://127.0.0.1:5555/auth/google/callback",
			grant_type: "authorization_code",
			code_verifier: verifier,
			...overrides,
		}),
	});
}

test("fake Google approves at once and sends the code and state back", async () => {
	const response = await authorize();
	assert.equal(response.status, 302);
	const back = new URL(response.headers.get("location"));
	assert.equal(
		back.origin + back.pathname,
		"http://127.0.0.1:5555/auth/google/callback",
	);
	assert.equal(back.searchParams.get("state"), "signed-state");
	assert.match(back.searchParams.get("code"), /^fake-code-/);
	assert.equal((await authorize({ client_id: "other" })).status, 400);
	assert.equal(
		(await authorize({ code_challenge_method: "plain" })).status,
		400,
	);
});

test("the id token is RS256-signed by the published key with the expected claims", async () => {
	const code = new URL(
		(await authorize()).headers.get("location"),
	).searchParams.get("code");
	const answer = await exchange(code);
	assert.equal(answer.status, 200);
	const { id_token: idToken } = await answer.json();
	const [header, body, signature] = idToken.split(".");
	const { keys } = await (await fetch(`${google.url}/certs`)).json();
	const key = createPublicKey({ key: keys[0], format: "jwk" });
	assert.equal(JSON.parse(Buffer.from(header, "base64url")).kid, keys[0].kid);
	assert.ok(
		verify(
			"RSA-SHA256",
			Buffer.from(`${header}.${body}`),
			key,
			Buffer.from(signature, "base64url"),
		),
	);
	const claims = JSON.parse(Buffer.from(body, "base64url"));
	assert.equal(claims.iss, google.url);
	assert.equal(claims.aud, E2E_CLIENT_ID);
	assert.equal(claims.email, E2E_EMAIL);
	assert.equal(claims.hd, "cosmoxyn.com");
	assert.equal(claims.email_verified, true);
	assert.equal(claims.nonce, "n-1");
	assert.ok(claims.exp > claims.iat);
	assert.equal((await exchange(code)).status, 400, "a code works once");
});

test("the token exchange checks the client secret and the PKCE verifier", async () => {
	for (const overrides of [
		{ client_secret: "wrong" },
		{ code_verifier: "w".repeat(64) },
		{ redirect_uri: "http://127.0.0.1:6666/" },
	]) {
		const code = new URL(
			(await authorize()).headers.get("location"),
		).searchParams.get("code");
		assert.equal((await exchange(code, overrides)).status, 400);
	}
});

test("the server runs in test mode with fake Google on loopback only", () => {
	const env = serverEnv({
		port: 4321,
		mongoUri: "mongodb://127.0.0.1:27018",
		db: "loom_e2e_real_x",
		googleUrl: "http://127.0.0.1:9999",
		stateSecret: "s",
	});
	assert.equal(env.NODE_ENV, "test");
	assert.equal(env.ALLOW_FAKE_GOOGLE, "1");
	assert.equal(env.PUBLIC_BASE_URL, "http://127.0.0.1:4321");
	assert.equal(env.HOST, "127.0.0.1");
	for (const name of ["GOOGLE_AUTH_URL", "GOOGLE_TOKEN_URL", "GOOGLE_JWKS_URL"])
		assert.ok(env[name].startsWith("http://127.0.0.1:9999/"), name);
	assert.match(env.MONGODB_DB, /^loom_e2e_real_/);
});

test("child env drops unset names and arguments are strict", () => {
	assert.deepEqual(childEnv({ A: "1", B: "2" }, { B: undefined, C: "3" }), {
		A: "1",
		C: "3",
	});
	assert.deepEqual(parseRealServerArgs(["--no-build", "--json"]), {
		noBuild: true,
		json: true,
		out: null,
	});
	assert.throws(() => parseRealServerArgs(["--out"]), /--out needs a value/);
	assert.throws(() => parseRealServerArgs(["--bogus"]), /unknown option/);
});
