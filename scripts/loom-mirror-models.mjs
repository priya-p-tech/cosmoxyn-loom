// Fills the Cosmoxyn Hugging Face model mirror (D142). Run once by a human:
//   HF_TOKEN=... node scripts/loom-mirror-models.mjs [--dry-run]
// Every file comes from its upstream URL in apps/desktop-gpui/assets/model-manifest.json,
// the same table the desktop app reads, and is uploaded only after its SHA-256 matches.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	createReadStream,
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { open } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isMain, parseArgs, runMain } from "./loom-release-lib.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_MANIFEST = path.join(
	here,
	"..",
	"apps",
	"desktop-gpui",
	"assets",
	"model-manifest.json",
);
const SHA256 = /^[0-9a-f]{64}$/;
const MIN_SEGMENT = 1024 * 1024;

export function loadManifest(file = DEFAULT_MANIFEST) {
	const manifest = JSON.parse(readFileSync(file, "utf8"));
	const errors = [];
	if (!manifest.mirror?.repo) errors.push("mirror.repo is missing");
	if (!Array.isArray(manifest.files) || manifest.files.length === 0)
		errors.push("files is empty");
	const seen = new Set();
	for (const entry of manifest.files ?? []) {
		const label = entry.path ?? "(no path)";
		if (
			typeof entry.path !== "string" ||
			!/^[\w.-]+\/[\w.-]+$/.test(entry.path)
		)
			errors.push(`${label}: path must be <folder>/<file>`);
		if (seen.has(entry.path)) errors.push(`${label}: listed twice`);
		seen.add(entry.path);
		if (!Number.isSafeInteger(entry.size) || entry.size <= 0)
			errors.push(`${label}: size must be a positive integer`);
		if (!SHA256.test(entry.sha256 ?? ""))
			errors.push(`${label}: sha256 must be 64 lowercase hex characters`);
		if (
			!/^(https:\/\/|http:\/\/(127\.0\.0\.1|localhost)[:/])/.test(
				entry.upstream ?? "",
			)
		)
			errors.push(`${label}: upstream must be an https URL`);
		if (!manifest.licenses?.[entry.license])
			errors.push(`${label}: license ${entry.license} has no attribution`);
	}
	if (errors.length > 0)
		throw new Error(`Invalid model manifest ${file}:\n${errors.join("\n")}`);
	return manifest;
}

export function redact(text, secret) {
	const value = String(text);
	return secret ? value.split(secret).join("***") : value;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function hashFile(file) {
	const hash = createHash("sha256");
	for await (const chunk of createReadStream(file)) hash.update(chunk);
	return hash.digest("hex");
}

function planSegments(size, connections, minSegment) {
	const count = Math.max(
		1,
		Math.min(connections, Math.floor(size / minSegment) || 1),
	);
	const step = Math.ceil(size / count);
	const segments = [];
	for (let start = 0; start < size; start += step)
		segments.push({ next: start, end: Math.min(size, start + step) });
	return segments;
}

async function readInto(response, handle, segment, stallMs) {
	const reader = response.body.getReader();
	for (;;) {
		let timer;
		const stalled = new Promise((_, reject) => {
			timer = setTimeout(
				() => reject(new Error("no data arrived in time")),
				stallMs,
			);
		});
		let result;
		try {
			result = await Promise.race([reader.read(), stalled]);
		} finally {
			clearTimeout(timer);
		}
		if (result.done) break;
		const room = segment.end - segment.next;
		const chunk = result.value.subarray(0, Math.min(room, result.value.length));
		await handle.write(chunk, 0, chunk.length, segment.next);
		segment.next += chunk.length;
		if (segment.next >= segment.end) {
			await reader.cancel().catch(() => {});
			break;
		}
	}
	if (segment.next < segment.end)
		throw new Error(
			`the connection closed with ${segment.end - segment.next} bytes to go`,
		);
}

class HttpError extends Error {
	constructor(status, url) {
		super(`HTTP ${status} from ${url}`);
		this.permanent = status < 500 && status !== 408 && status !== 429;
	}
}

class SingleStream extends Error {}

function contentRange(response) {
	const match = /^bytes (\d+)-\d+\/(\d+|\*)$/.exec(
		response.headers.get("content-range") ?? "",
	);
	return match
		? {
				start: Number(match[1]),
				total: match[2] === "*" ? null : Number(match[2]),
			}
		: null;
}

/** Downloads `url` to `dest` over parallel ranges, checks size and SHA-256, then renames into place. */
export async function downloadVerified({
	url,
	size,
	sha256,
	dest,
	connections = 8,
	attempts = 5,
	stallMs = 60_000,
	backoffMs = 1000,
	minSegment = MIN_SEGMENT,
	fetchImpl = fetch,
}) {
	mkdirSync(path.dirname(dest), { recursive: true });
	const partial = `${dest}.partial`;
	const handle = await open(partial, "w");
	const fetchSegment = async (segment, ranged, everyone) => {
		let failures = 0;
		while (segment.next < segment.end) {
			if (!ranged) segment.next = 0;
			const before = segment.next;
			const controller = new AbortController();
			const signal = AbortSignal.any([controller.signal, everyone.signal]);
			const timer = setTimeout(() => controller.abort(), stallMs);
			try {
				const response = await fetchImpl(url, {
					headers: {
						"Accept-Encoding": "identity",
						...(ranged
							? { Range: `bytes=${segment.next}-${segment.end - 1}` }
							: {}),
					},
					signal,
				});
				clearTimeout(timer);
				if (response.status === 206 && ranged) {
					const range = contentRange(response);
					if (!range) {
						await response.body?.cancel();
						throw new Error(
							`${url} sent a partial response without Content-Range`,
						);
					}
					if (range.total !== null && range.total !== size) {
						await response.body?.cancel();
						throw Object.assign(
							new Error(`${url} is ${range.total} bytes, expected ${size}`),
							{ permanent: true },
						);
					}
					if (range.start !== segment.next)
						throw new Error(
							`asked for byte ${segment.next}, got ${range.start}`,
						);
				} else if (response.status === 200) {
					if (ranged && !(segment.next === 0 && segment.end === size)) {
						await response.body?.cancel();
						everyone.abort();
						throw new SingleStream();
					}
				} else {
					await response.body?.cancel();
					throw new HttpError(response.status, url);
				}
				await readInto(response, handle, segment, stallMs);
			} catch (error) {
				clearTimeout(timer);
				controller.abort();
				if (
					error instanceof SingleStream ||
					error.permanent ||
					everyone.signal.aborted
				)
					throw error;
				failures = segment.next > before ? 1 : failures + 1;
				if (failures >= attempts || !ranged) throw error;
				await sleep(backoffMs * 2 ** (failures - 1));
			}
		}
	};

	try {
		await handle.truncate(size);
		const ranged = new AbortController();
		const results = await Promise.allSettled(
			planSegments(size, connections, minSegment).map((segment) =>
				fetchSegment(segment, true, ranged),
			),
		);
		if (results.some((result) => result.reason instanceof SingleStream)) {
			await fetchSegment({ next: 0, end: size }, false, new AbortController());
		} else {
			const failed = results.find((result) => result.status === "rejected");
			if (failed) throw failed.reason;
		}
	} catch (error) {
		await handle.close();
		rmSync(partial, { force: true });
		throw error;
	}
	await handle.close();
	const actual = statSync(partial).size;
	const digest = await hashFile(partial);
	if (actual !== size || digest !== sha256) {
		rmSync(partial, { force: true });
		throw new Error(
			`${path.basename(dest)}: SHA-256 ${digest} (${actual} bytes) does not match the pinned ${sha256} (${size} bytes)`,
		);
	}
	renameSync(partial, dest);
}

function humanSize(bytes) {
	return bytes >= 1024 ** 3
		? `${(bytes / 1024 ** 3).toFixed(2)} GB`
		: `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}

export function modelCard(manifest) {
	const rows = manifest.files
		.map(
			(file) =>
				`| \`${file.path}\` | ${humanSize(file.size)} | \`${file.sha256}\` | [upstream](${file.upstream}) |`,
		)
		.join("\n");
	const licenses = Object.values(manifest.licenses)
		.map((text) => `- ${text}`)
		.join("\n");
	return `---
license: other
license_name: mixed-cc-by-4.0-mit-apache-2.0
license_link: https://huggingface.co/${manifest.mirror.repo}/blob/main/README.md
tags:
- automatic-speech-recognition
- onnx
- whisper.cpp
- parakeet
- wav2vec2
---

# Cosmoxyn Loom caption models

Byte-identical copies of the speech models the Cosmoxyn Loom desktop app downloads to make captions.
Each file keeps the folder of the GitHub release (or source) it came from, and the app checks every
file against the SHA-256 pinned in \`apps/desktop-gpui/assets/model-manifest.json\` before using it.
Files ending in \`.part0\` and \`.part1\` are halves of one file that the app joins in order.

| File | Size | SHA-256 | Source |
|---|---|---|---|
${rows}

## Licenses and attribution

- NVIDIA Parakeet TDT 0.6B v2 by NVIDIA, licensed CC-BY-4.0 (https://creativecommons.org/licenses/by/4.0/).
- OpenAI Whisper by OpenAI, licensed MIT; ggml conversion by the whisper.cpp project (MIT).
- wav2vec2-base-960h by Facebook AI (Meta), licensed Apache-2.0; int8 ONNX export by Xenova.
- The 8-bit encoder quantization (\`parakeet-tdt-v2/encoder-model.q8.onnx\`) and the split files are by Cap
  (https://github.com/CapSoftware/transcription-models).

Details per source:

${licenses}

No file was modified. Changes made by the upstream authors are described at their sources.
`;
}

function bearer(token) {
	return { Authorization: `Bearer ${token}` };
}

async function expectOk(response, what) {
	if (response.ok) return response;
	const body = await response.text().catch(() => "");
	throw new Error(
		`${what} failed: HTTP ${response.status} ${body.slice(0, 300)}`,
	);
}

function putFile(url, file, { start = 0, length, headers = {} }) {
	return new Promise((resolve, reject) => {
		const target = new URL(url);
		const client = target.protocol === "https:" ? https : http;
		const request = client.request(
			target,
			{
				method: "PUT",
				headers: { ...headers, "Content-Length": String(length) },
			},
			(response) => {
				response.resume();
				response.on("end", () => {
					if (response.statusCode >= 200 && response.statusCode < 300)
						resolve(response.headers.etag ?? "");
					else reject(new Error(`upload failed: HTTP ${response.statusCode}`));
				});
			},
		);
		request.on("error", reject);
		if (length === 0) {
			request.end();
			return;
		}
		createReadStream(file, { start, end: start + length - 1 })
			.on("error", reject)
			.pipe(request);
	});
}

/** Uploads through the Hugging Face HTTP API: preupload, Git LFS batch, then one commit. */
export function hfHttpApi({ endpoint, repo, token, fetchImpl = fetch }) {
	const api = `${endpoint}/api/models/${repo}`;
	return {
		async existing() {
			const response = await fetchImpl(`${api}/tree/main?recursive=true`, {
				headers: bearer(token),
			});
			if (response.status === 404)
				throw new Error(
					`The Hugging Face repo ${repo} was not found. Create it first (see D142).`,
				);
			await expectOk(response, "Listing the mirror");
			const entries = await response.json();
			return new Map(
				entries
					.filter((entry) => entry.type !== "directory")
					.map((entry) => [entry.path, entry.lfs?.oid ?? entry.oid]),
			);
		},
		async uploadLfs(file, { path: repoPath, sha256, size }) {
			const sample = readFileSync(file).subarray(0, 512).toString("base64");
			const pre = await expectOk(
				await fetchImpl(`${api}/preupload/main`, {
					method: "POST",
					headers: { ...bearer(token), "Content-Type": "application/json" },
					body: JSON.stringify({ files: [{ path: repoPath, size, sample }] }),
				}),
				`Preupload of ${repoPath}`,
			);
			const mode = (await pre.json()).files?.[0]?.uploadMode ?? "lfs";
			if (mode === "regular") return { regular: true };
			const batch = await expectOk(
				await fetchImpl(`${endpoint}/${repo}.git/info/lfs/objects/batch`, {
					method: "POST",
					headers: {
						...bearer(token),
						Accept: "application/vnd.git-lfs+json",
						"Content-Type": "application/vnd.git-lfs+json",
					},
					body: JSON.stringify({
						operation: "upload",
						transfers: ["basic", "multipart"],
						hash_algo: "sha256",
						ref: { name: "main" },
						objects: [{ oid: sha256, size }],
					}),
				}),
				`LFS batch for ${repoPath}`,
			);
			const object = (await batch.json()).objects?.[0];
			if (object?.error)
				throw new Error(`LFS refused ${repoPath}: ${object.error.message}`);
			const upload = object?.actions?.upload;
			if (upload) {
				const header = upload.header ?? {};
				const chunkSize = Number(header.chunk_size);
				if (chunkSize > 0) {
					const partUrls = Object.keys(header)
						.filter((key) => /^\d+$/.test(key))
						.sort((a, b) => Number(a) - Number(b));
					const parts = [];
					for (const [index, key] of partUrls.entries()) {
						const start = index * chunkSize;
						const length = Math.min(chunkSize, size - start);
						const etag = await putFile(header[key], file, { start, length });
						parts.push({ partNumber: Number(key), etag });
					}
					await expectOk(
						await fetchImpl(upload.href, {
							method: "POST",
							headers: {
								...bearer(token),
								Accept: "application/vnd.git-lfs+json",
								"Content-Type": "application/vnd.git-lfs+json",
							},
							body: JSON.stringify({ oid: sha256, parts }),
						}),
						`Completing the upload of ${repoPath}`,
					);
				} else {
					await putFile(upload.href, file, { length: size, headers: header });
				}
				const verify = object.actions.verify;
				if (verify)
					await expectOk(
						await fetchImpl(verify.href, {
							method: "POST",
							headers: {
								...(verify.header ?? {}),
								...bearer(token),
								"Content-Type": "application/vnd.git-lfs+json",
							},
							body: JSON.stringify({ oid: sha256, size }),
						}),
						`Verifying ${repoPath}`,
					);
			}
			return { regular: false };
		},
		async commit(summary, operations) {
			const lines = [
				{ key: "header", value: { summary, description: "" } },
				...operations,
			];
			await expectOk(
				await fetchImpl(`${api}/commit/main`, {
					method: "POST",
					headers: { ...bearer(token), "Content-Type": "application/x-ndjson" },
					body: `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`,
				}),
				"Commit",
			);
		},
	};
}

function hfCliAvailable() {
	const result = spawnSync("hf", ["version"], { encoding: "utf8" });
	return !result.error && result.status === 0;
}

function hfCliUpload({ repo, token, file, repoPath, message }) {
	const result = spawnSync(
		"hf",
		[
			"upload",
			repo,
			file,
			repoPath,
			"--repo-type",
			"model",
			"--commit-message",
			message,
		],
		{ encoding: "utf8", env: { ...process.env, HF_TOKEN: token } },
	);
	if (result.error || result.status !== 0)
		throw new Error(
			`hf upload ${repoPath} failed: ${redact(
				`${result.stderr ?? ""}${result.stdout ?? ""}`,
				token,
			)
				.trim()
				.slice(0, 500)}`,
		);
}

export async function mirrorModels({
	manifest,
	repo = manifest.mirror.repo,
	endpoint = "https://huggingface.co",
	token,
	workDir = path.join(tmpdir(), "loom-mirror-models"),
	only = [],
	dryRun = false,
	useCli = false,
	keepFiles = false,
	connections = 8,
	fetchImpl = fetch,
	log = console.log,
}) {
	const files = manifest.files.filter(
		(file) => only.length === 0 || only.includes(file.path),
	);
	const unknown = only.filter(
		(name) => !manifest.files.some((file) => file.path === name),
	);
	if (unknown.length > 0)
		throw new Error(`Not in the manifest: ${unknown.join(", ")}`);
	const card = modelCard(manifest);
	if (dryRun) {
		log(`Dry run: nothing is downloaded or uploaded.`);
		log(
			`Mirror: ${endpoint}/${repo} (upload with ${useCli ? "the hf CLI" : "the HTTP API"})`,
		);
		log(`HF_TOKEN: ${token ? "set" : "not set (required for a real run)"}`);
		for (const file of files)
			log(
				`would mirror ${file.path} (${humanSize(file.size)}, sha256 ${file.sha256}) from ${file.upstream}`,
			);
		log(`would write README.md (${card.length} characters)`);
		return { uploaded: [], skipped: [], dryRun: true };
	}
	if (!token)
		throw new Error(
			"HF_TOKEN is not set. Create a write token at https://huggingface.co/settings/tokens.",
		);

	const hub = hfHttpApi({ endpoint, repo, token, fetchImpl });
	const present = await hub.existing();
	const uploaded = [];
	const skipped = [];
	const operations = [];
	for (const file of files) {
		if (present.get(file.path) === file.sha256) {
			log(`${file.path}: already on the mirror`);
			skipped.push(file.path);
			continue;
		}
		const local = path.join(workDir, file.path);
		if (
			existsSync(local) &&
			statSync(local).size === file.size &&
			(await hashFile(local)) === file.sha256
		) {
			log(`${file.path}: using the verified copy in ${workDir}`);
		} else {
			log(
				`${file.path}: downloading ${humanSize(file.size)} from ${new URL(file.upstream).host}`,
			);
			await downloadVerified({
				url: file.upstream,
				size: file.size,
				sha256: file.sha256,
				dest: local,
				connections,
				fetchImpl,
			});
			log(`${file.path}: SHA-256 verified`);
		}
		if (useCli) {
			hfCliUpload({
				repo,
				token,
				file: local,
				repoPath: file.path,
				message: `Mirror ${file.path}`,
			});
		} else {
			const { regular } = await hub.uploadLfs(local, file);
			operations.push(
				regular
					? {
							key: "file",
							value: {
								path: file.path,
								content: readFileSync(local).toString("base64"),
								encoding: "base64",
							},
						}
					: {
							key: "lfsFile",
							value: {
								path: file.path,
								algo: "sha256",
								oid: file.sha256,
								size: file.size,
							},
						},
			);
		}
		log(`${file.path}: uploaded`);
		uploaded.push(file.path);
		if (!keepFiles) rmSync(local, { force: true });
	}
	if (useCli) {
		const readme = path.join(workDir, "README.md");
		mkdirSync(workDir, { recursive: true });
		writeFileSync(readme, card);
		hfCliUpload({
			repo,
			token,
			file: readme,
			repoPath: "README.md",
			message: "Model card",
		});
	} else {
		operations.push({
			key: "file",
			value: {
				path: "README.md",
				content: Buffer.from(card).toString("base64"),
				encoding: "base64",
			},
		});
		await hub.commit(
			`Mirror ${uploaded.length} caption model file(s)`,
			operations,
		);
	}
	log(`Done: ${uploaded.length} uploaded, ${skipped.length} already present.`);
	return { uploaded, skipped, dryRun: false };
}

export async function main(
	args,
	{ env = process.env, log = console.log, fetchImpl = fetch } = {},
) {
	const { options } = parseArgs(args, {
		flags: ["dry-run", "no-cli", "keep-files", "help"],
		values: ["repo", "manifest", "endpoint", "work-dir", "only", "connections"],
	});
	if (options.help) {
		log(
			"Usage: HF_TOKEN=... node scripts/loom-mirror-models.mjs [--dry-run] [--repo cosmoxyn/loom-models] [--only path,path] [--work-dir dir] [--keep-files] [--no-cli] [--endpoint url] [--connections 8]",
		);
		return 0;
	}
	const token = env.HF_TOKEN ?? "";
	try {
		const manifest = loadManifest(options.manifest ?? DEFAULT_MANIFEST);
		await mirrorModels({
			manifest,
			repo: options.repo ?? manifest.mirror.repo,
			endpoint: (
				options.endpoint ??
				env.HF_ENDPOINT ??
				"https://huggingface.co"
			).replace(/\/+$/, ""),
			token,
			workDir: options["work-dir"],
			only: options.only ? String(options.only).split(",").filter(Boolean) : [],
			dryRun: Boolean(options["dry-run"]),
			useCli: !options["no-cli"] && hfCliAvailable(),
			keepFiles: Boolean(options["keep-files"]),
			connections: options.connections ? Number(options.connections) : 8,
			fetchImpl,
			log: (line) => log(redact(line, token)),
		});
	} catch (error) {
		throw new Error(
			redact(error instanceof Error ? error.message : error, token),
		);
	}
	return 0;
}

if (isMain(import.meta.url)) await runMain((args) => main(args));
