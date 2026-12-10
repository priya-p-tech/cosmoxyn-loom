import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import {
	MOCK_ACCESS_TOKEN,
	MOCK_API_KEY,
	MOCK_CHANNEL,
	parseContentRange,
	startMockYouTube,
	validateNewVideo,
} from "./loom-mock-youtube.mjs";

let mock;
before(async () => {
	mock = await startMockYouTube();
});
after(() => mock.close());

const youtubeAuth = { Authorization: `Bearer ${MOCK_ACCESS_TOKEN}` };
const serverAuth = {
	Authorization: `Bearer ${MOCK_API_KEY}`,
	"Content-Type": "application/json",
};

function record(overrides = {}) {
	return {
		youtubeVideoId: "abcdEFGH_12",
		link: "https://youtu.be/abcdEFGH_12",
		title: "Demo",
		durationSec: 12,
		...overrides,
	};
}

test("Content-Range parses data and status queries", () => {
	assert.deepEqual(parseContentRange("bytes 0-9/20"), {
		start: 0,
		end: 9,
		total: 20,
	});
	assert.deepEqual(parseContentRange("bytes */20"), {
		start: null,
		end: null,
		total: 20,
	});
	assert.equal(parseContentRange("bytes=0-9"), null);
	assert.equal(parseContentRange(undefined), null);
});

test("the record body is validated like the server", () => {
	assert.equal(validateNewVideo(record()), null);
	assert.equal(validateNewVideo(record({ link: undefined })).field, "link");
	assert.equal(
		validateNewVideo(record({ durationSec: 1.5 })).field,
		"durationSec",
	);
	assert.equal(
		validateNewVideo(record({ title: "x".repeat(201) })).field,
		"title",
	);
	assert.equal(
		validateNewVideo(
			record({
				transcript: "hi",
				transcriptSegments: [{ startSec: 0, endSec: 1, text: "hi" }],
			}),
		).field,
		"transcript",
	);
	assert.equal(
		validateNewVideo(record({ transcriptSegments: [] })).field,
		"transcriptSegments",
	);
	assert.equal(
		validateNewVideo(
			record({ transcriptSegments: [{ startSec: 0, endSec: 1, text: "ok" }] }),
		),
		null,
	);
});

test("token and channel endpoints answer like Google", async () => {
	const token = await fetch(`${mock.base}/token`, { method: "POST" });
	assert.equal((await token.json()).access_token, MOCK_ACCESS_TOKEN);
	const denied = await fetch(`${mock.base}/youtube/v3/channels?mine=true`);
	assert.equal(denied.status, 401);
	const channels = await fetch(
		`${mock.base}/youtube/v3/channels?part=snippet&mine=true`,
		{ headers: youtubeAuth },
	);
	const json = await channels.json();
	assert.equal(json.items[0].id, MOCK_CHANNEL.id);
});

test("a resumable upload answers 308 with Range until the last byte, then the video id", async () => {
	const file = Buffer.from("0123456789abcdefghij");
	const insert = await fetch(
		`${mock.base}/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status`,
		{
			method: "POST",
			headers: {
				...youtubeAuth,
				"X-Upload-Content-Length": String(file.length),
			},
			body: JSON.stringify({ status: { privacyStatus: "unlisted" } }),
		},
	);
	assert.equal(insert.status, 200);
	const session = insert.headers.get("location");
	assert.ok(session.startsWith(`${mock.base}/upload/youtube/v3/videos?`));

	const query = await fetch(session, {
		method: "PUT",
		headers: { "Content-Range": "bytes */20" },
	});
	assert.equal(query.status, 308);
	assert.equal(query.headers.get("range"), null);

	const first = await fetch(session, {
		method: "PUT",
		headers: { "Content-Range": "bytes 0-11/20" },
		body: file.subarray(0, 12),
	});
	assert.equal(first.status, 308);
	assert.equal(first.headers.get("range"), "bytes=0-11");

	const last = await fetch(session, {
		method: "PUT",
		headers: { "Content-Range": "bytes 12-19/20" },
		body: file.subarray(12),
	});
	assert.equal(last.status, 200);
	const { id } = await last.json();
	assert.match(id, /^[A-Za-z0-9_-]{11}$/);
	assert.deepEqual(mock.uploadedBytes(id), file);
	const inserted = mock.state.inserts.at(-1);
	assert.equal(inserted.uploadType, "resumable");
	assert.equal(inserted.body.status.privacyStatus, "unlisted");
	assert.deepEqual(mock.state.problems, []);
});

test("POST /api/videos needs the key, validates and is idempotent per YouTube id", async () => {
	const post = (body, headers = serverAuth) =>
		fetch(`${mock.base}/api/videos`, {
			method: "POST",
			headers,
			body: JSON.stringify(body),
		});
	assert.equal(
		(await post(record(), { "Content-Type": "application/json" })).status,
		401,
	);
	assert.equal((await post(record({ durationSec: 2.5 }))).status, 400);
	const created = await post(record({ youtubeVideoId: "zzzzzzzzzz1" }));
	assert.equal(created.status, 201);
	const video = await created.json();
	assert.match(video.id, /^[A-Za-z0-9_-]{16}$/);
	assert.equal(video.watchUrl, `${mock.base}/v/${video.id}`);
	assert.equal(video.isOwner, true);
	assert.equal(video.commentCount, 0);
	const again = await post(record({ youtubeVideoId: "zzzzzzzzzz1" }));
	assert.equal(again.status, 200);
	assert.equal((await again.json()).id, video.id);
	assert.equal(mock.lastRecord().youtubeVideoId, "zzzzzzzzzz1");
});

test("GET /api/me answers the key check like the server, without a problem", async () => {
	const problems = mock.state.problems.length;
	const keyChecks = mock.state.keyChecks;
	const me = (headers) => fetch(`${mock.base}/api/me`, { headers });
	const ok = await me(serverAuth);
	assert.equal(ok.status, 200);
	assert.equal(typeof (await ok.json()).email, "string");
	assert.equal((await me({ Authorization: "Bearer k-revoked" })).status, 401);
	assert.equal(mock.state.keyChecks, keyChecks + 2);
	assert.equal(mock.state.problems.length, problems);
});
