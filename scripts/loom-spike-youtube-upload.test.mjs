import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import {
	MOCK_ACCESS_TOKEN,
	MOCK_CHANNEL,
	MOCK_REFRESH_TOKEN,
	startMockYouTube,
} from "./loom-mock-youtube.mjs";
import {
	authorizationUrl,
	endpointsFrom,
	insertBody,
	newState,
	parseSpikeArgs,
	pkce,
	runSpike,
	SCOPES,
	SpikeError,
} from "./loom-spike-youtube-upload.mjs";

const scratch = mkdtempSync(path.join(tmpdir(), "loom-spike-upload-"));
const video = path.join(scratch, "clip.mp4");
const videoBytes = Buffer.alloc(3 * 1024 * 1024 + 4321);
for (let index = 0; index < videoBytes.length; index += 1)
	videoBytes[index] = (index * 31 + 7) % 251;
writeFileSync(video, videoBytes);

let mock;
before(async () => {
	mock = await startMockYouTube();
});
after(async () => {
	await mock.close();
	rmSync(scratch, { recursive: true, force: true });
});

const clientEnv = () => ({
	LOOM_GOOGLE_DESKTOP_CLIENT_ID: "spike-client.apps.googleusercontent.com",
	LOOM_GOOGLE_DESKTOP_CLIENT_SECRET: "spike-desktop-secret",
	LOOM_SPIKE_TEST_GOOGLE_BASE: mock.base,
});

function googleAnswers({ wrongStateFirst = false, error = null } = {}) {
	const seen = { wrongState: null, url: null };
	const openBrowser = async (url) => {
		seen.url = url;
		const auth = new URL(url);
		const redirect = auth.searchParams.get("redirect_uri");
		const state = auth.searchParams.get("state");
		if (wrongStateFirst) {
			const wrong = await fetch(`${redirect}/?code=planted&state=other`);
			seen.wrongState = wrong.status;
			await wrong.text();
		}
		const answer = error
			? `${redirect}/?error=${error}&state=${encodeURIComponent(state)}`
			: `${redirect}/?code=code-from-google&state=${encodeURIComponent(state)}`;
		await (await fetch(answer)).text();
	};
	return { seen, openBrowser };
}

function captured() {
	const lines = [];
	const printed = [];
	return {
		lines,
		printed,
		log: (line) => lines.push(line),
		print: (line) => printed.push(line),
		all: () => [...lines, ...printed].join("\n"),
	};
}

test("PKCE uses an 86-character verifier and its S256 challenge, state is 32 random bytes", () => {
	const { verifier, challenge } = pkce();
	assert.match(verifier, /^[A-Za-z0-9_-]{86}$/);
	assert.equal(
		challenge,
		createHash("sha256").update(verifier).digest("base64url"),
	);
	assert.match(newState(), /^[A-Za-z0-9_-]{43}$/);
	assert.notEqual(newState(), newState());
});

test("the authorization URL matches the desktop app's", () => {
	const url = new URL(
		authorizationUrl({
			endpoints: endpointsFrom({}),
			clientId: "id.apps.googleusercontent.com",
			redirectUri: "http://127.0.0.1:5555",
			challenge: "c".repeat(43),
			state: "s".repeat(43),
		}),
	);
	assert.equal(
		url.origin + url.pathname,
		"https://accounts.google.com/o/oauth2/v2/auth",
	);
	assert.deepEqual(Object.fromEntries(url.searchParams), {
		client_id: "id.apps.googleusercontent.com",
		redirect_uri: "http://127.0.0.1:5555",
		response_type: "code",
		scope: SCOPES.join(" "),
		code_challenge: "c".repeat(43),
		code_challenge_method: "S256",
		state: "s".repeat(43),
		access_type: "offline",
		prompt: "consent select_account",
	});
	assert.deepEqual(insertBody("T").status, {
		privacyStatus: "unlisted",
		selfDeclaredMadeForKids: false,
		embeddable: true,
	});
});

test("test endpoints are accepted only on a loopback http port", () => {
	assert.equal(endpointsFrom({}).token, "https://oauth2.googleapis.com/token");
	assert.equal(
		endpointsFrom({ LOOM_SPIKE_TEST_GOOGLE_BASE: "http://127.0.0.1:9000/x" })
			.upload,
		"http://127.0.0.1:9000/upload/youtube/v3/videos",
	);
	for (const base of [
		"https://127.0.0.1:9000",
		"http://example.com:9000",
		"http://127.0.0.1",
		"http://user:pw@127.0.0.1:9000",
		"not a url",
	])
		assert.throws(
			() => endpointsFrom({ LOOM_SPIKE_TEST_GOOGLE_BASE: base }),
			SpikeError,
			base,
		);
});

test("arguments: --file is required with a value, unknown options are refused", () => {
	assert.deepEqual(parseSpikeArgs(["--file", "a.mp4", "--keep-token"]), {
		file: "a.mp4",
		keepToken: true,
		title: "Loom spike S3",
	});
	assert.throws(() => parseSpikeArgs(["--file"]), /--file needs a value/);
	assert.throws(() => parseSpikeArgs(["--bogus"]), /unknown option/);
});

test("missing client settings are named without values", async () => {
	await assert.rejects(
		runSpike(["--file", video], { env: {}, log() {}, print() {} }),
		/LOOM_GOOGLE_DESKTOP_CLIENT_ID and LOOM_GOOGLE_DESKTOP_CLIENT_SECRET not set/,
	);
});

test("a full spike against the mock uploads Unlisted, prints one JSON line and revokes", async () => {
	const out = captured();
	const google = googleAnswers({ wrongStateFirst: true });
	const before = {
		inserts: mock.state.inserts.length,
		forms: mock.state.tokenForms.length,
		revoked: mock.state.revoked.length,
	};
	const code = await runSpike(["--file", video, "--title", "Spike ✨"], {
		env: clientEnv(),
		openBrowser: google.openBrowser,
		chunkSize: 1024 * 1024,
		log: out.log,
		print: out.print,
	});
	assert.equal(code, 0);
	assert.equal(google.seen.wrongState, 400);
	assert.equal(out.printed.length, 1);
	const result = JSON.parse(out.printed[0]);
	assert.deepEqual(Object.keys(result), [
		"videoId",
		"channelId",
		"channelTitle",
		"privacyStatus",
		"uploadStatus",
	]);
	assert.match(result.videoId, /^[A-Za-z0-9_-]{11}$/);
	assert.equal(result.channelId, MOCK_CHANNEL.id);
	assert.equal(result.channelTitle, MOCK_CHANNEL.title);
	assert.equal(result.privacyStatus, "unlisted");
	assert.equal(result.uploadStatus, "uploaded");
	assert.deepEqual(mock.uploadedBytes(result.videoId), videoBytes);

	const insert = mock.state.inserts[before.inserts];
	assert.equal(insert.uploadType, "resumable");
	assert.equal(insert.part, "snippet,status");
	assert.equal(insert.total, videoBytes.length);
	assert.equal(insert.body.snippet.title, "Spike ✨");
	assert.equal(insert.body.status.privacyStatus, "unlisted");

	const form = mock.state.tokenForms[before.forms];
	assert.equal(form.grant_type, "authorization_code");
	assert.equal(form.code, "code-from-google");
	assert.equal(form.client_secret, "spike-desktop-secret");
	assert.match(form.code_verifier, /^[A-Za-z0-9_-]{86}$/);
	assert.equal(
		new URL(google.seen.url).searchParams.get("code_challenge"),
		createHash("sha256").update(form.code_verifier).digest("base64url"),
	);
	assert.deepEqual(mock.state.revoked.slice(before.revoked), [
		MOCK_REFRESH_TOKEN,
	]);

	const text = out.all();
	for (const secret of [
		MOCK_ACCESS_TOKEN,
		MOCK_REFRESH_TOKEN,
		"code-from-google",
		form.code_verifier,
		"upload_id=",
		"spike-desktop-secret",
	])
		assert.ok(!text.includes(secret), `output holds ${secret.length} chars`);
	assert.ok(out.lines.includes("upload 100%"));
	assert.deepEqual(mock.state.problems, []);
});

test("--keep-token leaves the refresh token alone", async () => {
	const out = captured();
	const revoked = mock.state.revoked.length;
	await runSpike(["--file", video, "--keep-token"], {
		env: clientEnv(),
		openBrowser: googleAnswers().openBrowser,
		log: out.log,
		print: out.print,
	});
	assert.equal(mock.state.revoked.length, revoked);
	assert.ok(out.lines.some((line) => line.includes("--keep-token")));
});

test("a Google error in the callback stops before any token request", async () => {
	const forms = mock.state.tokenForms.length;
	await assert.rejects(
		runSpike(["--file", video], {
			env: clientEnv(),
			openBrowser: googleAnswers({ error: "access_denied" }).openBrowser,
			log() {},
			print() {},
		}),
		/Google returned error=access_denied/,
	);
	assert.equal(mock.state.tokenForms.length, forms);
});
