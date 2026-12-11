import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import {
	DEFAULT_MANIFEST,
	downloadVerified,
	loadManifest,
	main,
	mirrorModels,
	modelCard,
	redact,
} from "./loom-mirror-models.mjs";

const scratch = mkdtempSync(path.join(tmpdir(), "loom-mirror-models-"));
after(() => rmSync(scratch, { recursive: true, force: true }));
const TOKEN = "hf_test_token_never_printed_0123456789";

let dirCount = 0;
function freshDir() {
	dirCount += 1;
	const dir = path.join(scratch, `run-${dirCount}`);
	mkdirSync(dir, { recursive: true });
	return dir;
}

function pattern(length, seed) {
	const bytes = Buffer.alloc(length);
	for (let i = 0; i < length; i += 1) bytes[i] = ((i * 31 + 7) % 251) ^ seed;
	return bytes;
}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/**
 * A loopback server: `files` maps a path to bytes, served with Range unless
 * `ranges` is false. `dropOnceAt` cuts the first response covering that byte.
 * `hf` adds a fake Hugging Face Hub API.
 */
async function serve({
	files = {},
	ranges = true,
	dropOnceAt,
	hf,
	delayMs = 0,
} = {}) {
	const requests = [];
	let inFlight = 0;
	let maxInFlight = 0;
	let dropped = false;
	const server = http.createServer(async (req, res) => {
		inFlight += 1;
		maxInFlight = Math.max(maxInFlight, inFlight);
		res.on("close", () => {
			inFlight -= 1;
		});
		const chunks = [];
		for await (const chunk of req) chunks.push(chunk);
		const body = Buffer.concat(chunks);
		const url = new URL(req.url, "http://localhost");
		requests.push({
			method: req.method,
			path: url.pathname,
			range: req.headers.range,
			authorization: req.headers.authorization,
			headers: req.headers,
			body,
		});
		if (hf && (await hf(req, res, url, body))) return;
		const file = files[url.pathname];
		if (!file) {
			res.writeHead(404).end();
			return;
		}
		let start = 0;
		let end = file.length;
		let status = 200;
		const headers = {};
		const match = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? "");
		if (ranges && match) {
			start = Number(match[1]);
			end = match[2]
				? Math.min(Number(match[2]) + 1, file.length)
				: file.length;
			status = 206;
			headers["Content-Range"] = `bytes ${start}-${end - 1}/${file.length}`;
		}
		headers["Content-Length"] = String(end - start);
		res.writeHead(status, headers);
		const cut =
			dropOnceAt !== undefined &&
			!dropped &&
			dropOnceAt >= start &&
			dropOnceAt < end;
		if (cut) dropped = true;
		const stop = cut ? dropOnceAt : end;
		for (let at = start; at < stop; at += 1024) {
			res.write(file.subarray(at, Math.min(at + 1024, stop)));
			if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
		}
		if (cut) {
			await new Promise((resolve) => setTimeout(resolve, 100));
			res.socket.destroy();
		} else res.end();
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	const base = `http://127.0.0.1:${server.address().port}`;
	after(() => server.close());
	return {
		base,
		requests,
		get maxInFlight() {
			return maxInFlight;
		},
	};
}

/** A fake Hugging Face Hub: tree, preupload, LFS batch (basic or multipart), upload, verify, commit. */
function fakeHub({ present = [], chunkSize, regular = [] } = {}) {
	const state = { uploads: new Map(), commits: [], parts: [] };
	const handler = async (req, res, url, body) => {
		const json = (value) => {
			res.writeHead(200, { "Content-Type": "application/json" });
			res.end(JSON.stringify(value));
			return true;
		};
		if (
			url.pathname.startsWith("/api/") ||
			url.pathname.endsWith("/objects/batch")
		)
			if (req.headers.authorization !== `Bearer ${TOKEN}`) {
				res.writeHead(401).end();
				return true;
			}
		if (url.pathname === "/api/models/cosmoxyn/loom-models/tree/main")
			return json(
				present.map(({ path: p, sha }) => ({
					type: "file",
					path: p,
					lfs: { oid: sha },
				})),
			);
		if (url.pathname === "/api/models/cosmoxyn/loom-models/preupload/main") {
			const { files } = JSON.parse(body);
			return json({
				files: files.map((file) => ({
					path: file.path,
					uploadMode: regular.includes(file.path) ? "regular" : "lfs",
				})),
			});
		}
		if (url.pathname === "/cosmoxyn/loom-models.git/info/lfs/objects/batch") {
			const { objects } = JSON.parse(body);
			const base = `http://${req.headers.host}`;
			return json({
				objects: objects.map(({ oid, size }) => {
					if (!chunkSize)
						return {
							oid,
							size,
							actions: {
								upload: {
									href: `${base}/upload/${oid}`,
									header: { "x-upload-check": "yes" },
								},
								verify: { href: `${base}/verify`, header: {} },
							},
						};
					const header = { chunk_size: String(chunkSize) };
					const count = Math.ceil(size / chunkSize);
					for (let i = 1; i <= count; i += 1)
						header[String(i).padStart(5, "0")] = `${base}/part/${oid}/${i}`;
					return {
						oid,
						size,
						actions: { upload: { href: `${base}/complete/${oid}`, header } },
					};
				}),
			});
		}
		if (req.method === "PUT" && url.pathname.startsWith("/upload/")) {
			state.uploads.set(url.pathname.slice(8), body);
			res.writeHead(200).end();
			return true;
		}
		if (req.method === "PUT" && url.pathname.startsWith("/part/")) {
			const [, , oid, n] = url.pathname.split("/");
			state.parts.push({ oid, n: Number(n), body });
			res.writeHead(200, { ETag: `"etag-${n}"` }).end();
			return true;
		}
		if (url.pathname.startsWith("/complete/")) {
			const oid = url.pathname.slice(10);
			const { parts } = JSON.parse(body);
			const joined = Buffer.concat(
				parts.map(
					({ partNumber }) =>
						state.parts.find(
							(part) => part.oid === oid && part.n === partNumber,
						).body,
				),
			);
			state.uploads.set(oid, joined);
			state.completions = [...(state.completions ?? []), parts];
			return json({});
		}
		if (url.pathname === "/verify") return json({});
		if (url.pathname === "/api/models/cosmoxyn/loom-models/commit/main") {
			state.commits.push(
				body
					.toString()
					.trim()
					.split("\n")
					.map((line) => JSON.parse(line)),
			);
			return json({ commitUrl: "x" });
		}
		return false;
	};
	return { state, handler };
}

function manifestFor(base, files) {
	return {
		mirror: { repo: "cosmoxyn/loom-models", base: "unused" },
		licenses: { test: "Test attribution" },
		files: files.map(([name, bytes]) => ({
			path: `release-v1/${name}`,
			size: bytes.length,
			sha256: sha256(bytes),
			upstream: `${base}/${name}`,
			license: "test",
		})),
	};
}

test("the repo manifest pins every file with a size, SHA-256 and upstream", () => {
	const manifest = loadManifest(DEFAULT_MANIFEST);
	assert.equal(manifest.mirror.repo, "cosmoxyn/loom-models");
	assert.equal(manifest.files.length, 11);
	const paths = manifest.files.map((file) => file.path);
	for (const expected of [
		"parakeet-tdt-v2/encoder-model.q8.onnx",
		"parakeet-tdt-v1/encoder-model.onnx.data.part0",
		"whisper-v1/ggml-medium.bin.part1",
		"word-aligner-v1/wav2vec2-base-960h-int8.onnx",
	])
		assert.ok(paths.includes(expected), expected);
});

test("a manifest entry without a valid hash or attribution is refused", () => {
	const file = path.join(freshDir(), "bad.json");
	writeFileSync(
		file,
		JSON.stringify({
			mirror: { repo: "a/b" },
			licenses: {},
			files: [
				{
					path: "tag/file.bin",
					size: 3,
					sha256: "ABC",
					upstream: "http://insecure",
					license: "none",
				},
			],
		}),
	);
	assert.throws(
		() => loadManifest(file),
		/sha256 must be 64[\s\S]*upstream must be an https URL[\s\S]*no attribution/,
	);
});

test("parallel ranges assemble the exact bytes and pass the hash check", async () => {
	const bytes = pattern(256 * 1024, 1);
	const server = await serve({ files: { "/m.bin": bytes }, delayMs: 1 });
	const dest = path.join(freshDir(), "out", "m.bin");
	await downloadVerified({
		url: `${server.base}/m.bin`,
		size: bytes.length,
		sha256: sha256(bytes),
		dest,
		minSegment: 4096,
	});
	assert.deepEqual(readFileSync(dest), bytes);
	assert.equal(server.requests.length, 8);
	assert.ok(server.requests.every((request) => request.range));
	assert.ok(server.maxInFlight >= 4, `in flight: ${server.maxInFlight}`);
	assert.deepEqual(readdirSync(path.dirname(dest)), ["m.bin"]);
});

test("a dropped connection resumes from the missing byte", async () => {
	const bytes = pattern(64 * 1024, 2);
	const server = await serve({
		files: { "/m.bin": bytes },
		dropOnceAt: 20_000,
	});
	const dest = path.join(freshDir(), "m.bin");
	await downloadVerified({
		url: `${server.base}/m.bin`,
		size: bytes.length,
		sha256: sha256(bytes),
		dest,
		connections: 1,
		backoffMs: 5,
	});
	assert.deepEqual(readFileSync(dest), bytes);
	assert.deepEqual(
		server.requests.map((request) => request.range),
		[`bytes=0-${bytes.length - 1}`, `bytes=20000-${bytes.length - 1}`],
	);
});

test("a server without ranges is read as one stream", async () => {
	const bytes = pattern(64 * 1024, 3);
	const server = await serve({ files: { "/m.bin": bytes }, ranges: false });
	const dest = path.join(freshDir(), "m.bin");
	await downloadVerified({
		url: `${server.base}/m.bin`,
		size: bytes.length,
		sha256: sha256(bytes),
		dest,
		minSegment: 4096,
	});
	assert.deepEqual(readFileSync(dest), bytes);
	assert.equal(server.requests.filter((request) => !request.range).length, 1);
});

test("a hash mismatch deletes the copy and fails", async () => {
	const bytes = pattern(16 * 1024, 4);
	const server = await serve({ files: { "/m.bin": bytes } });
	const dir = freshDir();
	await assert.rejects(
		downloadVerified({
			url: `${server.base}/m.bin`,
			size: bytes.length,
			sha256: "0".repeat(64),
			dest: path.join(dir, "m.bin"),
		}),
		/does not match the pinned/,
	);
	assert.deepEqual(readdirSync(dir), []);
});

test("a 404 fails at once without retries", async () => {
	const server = await serve();
	const dir = freshDir();
	await assert.rejects(
		downloadVerified({
			url: `${server.base}/missing.bin`,
			size: 10,
			sha256: "0".repeat(64),
			dest: path.join(dir, "missing.bin"),
		}),
		/HTTP 404/,
	);
	assert.equal(server.requests.length, 1);
	assert.deepEqual(readdirSync(dir), []);
});

test("mirrors every file over the HTTP API with one commit and a model card", async () => {
	const big = pattern(40 * 1024, 5);
	const small = Buffer.from("vocab\n");
	const hub = fakeHub({ regular: ["release-v1/vocab.txt"] });
	const server = await serve({
		files: { "/big.onnx": big, "/vocab.txt": small },
		hf: hub.handler,
	});
	const manifest = manifestFor(server.base, [
		["big.onnx", big],
		["vocab.txt", small],
	]);
	const lines = [];
	const result = await mirrorModels({
		manifest,
		endpoint: server.base,
		token: TOKEN,
		workDir: freshDir(),
		log: (line) => lines.push(line),
	});
	assert.deepEqual(result.uploaded, [
		"release-v1/big.onnx",
		"release-v1/vocab.txt",
	]);
	assert.deepEqual(hub.state.uploads.get(sha256(big)), big);
	assert.equal(hub.state.commits.length, 1);
	const [header, lfs, regular, readme] = hub.state.commits[0];
	assert.equal(header.key, "header");
	assert.deepEqual(lfs, {
		key: "lfsFile",
		value: {
			path: "release-v1/big.onnx",
			algo: "sha256",
			oid: sha256(big),
			size: big.length,
		},
	});
	assert.equal(regular.key, "file");
	assert.equal(
		Buffer.from(regular.value.content, "base64").toString(),
		"vocab\n",
	);
	assert.equal(readme.value.path, "README.md");
	assert.match(
		Buffer.from(readme.value.content, "base64").toString(),
		/Test attribution/,
	);
	const upload = server.requests.find((request) =>
		request.path.startsWith("/upload/"),
	);
	assert.equal(upload.headers["x-upload-check"], "yes");
	assert.equal(
		upload.authorization,
		undefined,
		"the token never goes to storage URLs",
	);
	assert.ok(!lines.join("\n").includes(TOKEN));
});

test("a large file goes up in LFS multipart chunks", async () => {
	const big = pattern(10_000, 6);
	const hub = fakeHub({ chunkSize: 4096 });
	const server = await serve({ files: { "/big.onnx": big }, hf: hub.handler });
	await mirrorModels({
		manifest: manifestFor(server.base, [["big.onnx", big]]),
		endpoint: server.base,
		token: TOKEN,
		workDir: freshDir(),
		log: () => {},
	});
	assert.deepEqual(hub.state.uploads.get(sha256(big)), big);
	assert.deepEqual(hub.state.completions[0], [
		{ partNumber: 1, etag: '"etag-1"' },
		{ partNumber: 2, etag: '"etag-2"' },
		{ partNumber: 3, etag: '"etag-3"' },
	]);
});

test("files already on the mirror with the pinned hash are not downloaded again", async () => {
	const big = pattern(8 * 1024, 7);
	const hub = fakeHub({
		present: [{ path: "release-v1/big.onnx", sha: sha256(big) }],
	});
	const server = await serve({ files: { "/big.onnx": big }, hf: hub.handler });
	const result = await mirrorModels({
		manifest: manifestFor(server.base, [["big.onnx", big]]),
		endpoint: server.base,
		token: TOKEN,
		workDir: freshDir(),
		log: () => {},
	});
	assert.deepEqual(result.skipped, ["release-v1/big.onnx"]);
	assert.ok(!server.requests.some((request) => request.path === "/big.onnx"));
});

test("a corrupt upstream file is never uploaded", async () => {
	const big = pattern(8 * 1024, 8);
	const hub = fakeHub();
	const server = await serve({ files: { "/big.onnx": big }, hf: hub.handler });
	const manifest = manifestFor(server.base, [["big.onnx", big]]);
	manifest.files[0].sha256 = "f".repeat(64);
	await assert.rejects(
		mirrorModels({
			manifest,
			endpoint: server.base,
			token: TOKEN,
			workDir: freshDir(),
			log: () => {},
		}),
		/does not match the pinned/,
	);
	assert.equal(hub.state.uploads.size, 0);
	assert.equal(hub.state.commits.length, 0);
});

test("--dry-run makes no request and never prints the token", async () => {
	const server = await serve({ files: { "/big.onnx": pattern(100, 9) } });
	const file = path.join(freshDir(), "manifest.json");
	writeFileSync(
		file,
		JSON.stringify(manifestFor(server.base, [["big.onnx", pattern(100, 9)]])),
	);
	const lines = [];
	const code = await main(["--dry-run", "--manifest", file, "--no-cli"], {
		env: { HF_TOKEN: TOKEN },
		log: (line) => lines.push(line),
	});
	assert.equal(code, 0);
	assert.equal(server.requests.length, 0);
	const output = lines.join("\n");
	assert.match(output, /would mirror release-v1\/big\.onnx/);
	assert.match(output, /HF_TOKEN: set/);
	assert.ok(!output.includes(TOKEN));
});

test("a real run needs HF_TOKEN", async () => {
	await assert.rejects(
		main(["--manifest", DEFAULT_MANIFEST, "--no-cli"], {
			env: {},
			log: () => {},
		}),
		/HF_TOKEN is not set/,
	);
});

test("errors never carry the token", async () => {
	const server = await serve({
		hf: (req, res) => {
			res.writeHead(500).end(`echo ${req.headers.authorization}`);
			return true;
		},
	});
	const file = path.join(freshDir(), "manifest.json");
	writeFileSync(
		file,
		JSON.stringify(manifestFor(server.base, [["x.bin", pattern(10, 1)]])),
	);
	const error = await main(
		[
			"--manifest",
			file,
			"--endpoint",
			server.base,
			"--no-cli",
			"--work-dir",
			freshDir(),
		],
		{ env: { HF_TOKEN: TOKEN }, log: () => {} },
	).catch((caught) => caught);
	assert.ok(error instanceof Error);
	assert.match(error.message, /HTTP 500/);
	assert.ok(!error.message.includes(TOKEN));
	assert.equal(redact(`a ${TOKEN} b`, TOKEN), "a *** b");
});

test("the model card credits every upstream model", () => {
	const card = modelCard(loadManifest(DEFAULT_MANIFEST));
	for (const text of [
		"NVIDIA Parakeet TDT 0.6B v2",
		"CC-BY-4.0",
		"OpenAI Whisper",
		"MIT",
		"ggml",
		"wav2vec2",
		"Apache-2.0",
		"Cap",
		"parakeet-tdt-v2/encoder-model.q8.onnx",
	])
		assert.ok(card.includes(text), text);
	assert.match(card, /^---\nlicense: other\n/);
});
