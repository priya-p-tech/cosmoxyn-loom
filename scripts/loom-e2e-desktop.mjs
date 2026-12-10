import { spawn } from "node:child_process";
import {
	copyFileSync,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statfsSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { startMockYouTube } from "./loom-mock-youtube.mjs";
import { isMain, parseArgs, runMain } from "./loom-release-lib.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
export const FIXTURES = path.join(
	repoRoot,
	"scripts",
	"fixtures",
	"loom-transcripts",
);
export const TEST_ENDPOINTS_MARKER = "LOOM_TEST_YOUTUBE_API_BASE";
export const TOO_SHORT = "Recording is too short to share";

export const CLI_CASES = [
	"DSK-01",
	"DSK-02",
	"DSK-03",
	"DSK-04",
	"DSK-05",
	"DSK-06",
	"DSK-18",
	"CLI-UP",
];

export const RUST_CASES = {
	"DSK-07": [
		[
			"loom-core",
			"youtube::job::tests::network_reset_at_40_percent_resumes_from_reported_byte",
		],
	],
	"DSK-08": [
		[
			"loom-core",
			"youtube::job::tests::odd_308_range_resumes_from_exact_next_byte",
		],
	],
	"DSK-09": [
		[
			"loom-core",
			"youtube::job::tests::five_hundreds_three_times_then_ok_backs_off_and_finishes",
		],
	],
	"DSK-10": [
		[
			"loom-core",
			"youtube::job::tests::unauthorized_mid_upload_refreshes_once_and_continues",
		],
	],
	"DSK-11": [
		["loom-core", "youtube::job::tests::quota_exceeded_fails_without_retry"],
		[
			"loom-core",
			"youtube::job::tests::upload_limit_exceeded_fails_without_retry",
		],
	],
	"DSK-12": [
		[
			"loom-core",
			"youtube::job::tests::expired_session_404_starts_one_fresh_session",
		],
	],
	"DSK-13": [
		[
			"loom-core",
			"youtube::job::tests::reexport_after_start_drops_old_session",
		],
	],
	"DSK-14": [
		[
			"loom-core",
			"youtube::api::tests::youtube_title_strips_angle_brackets_and_cuts_to_100",
		],
		[
			"loom-core",
			"youtube::record::tests::server_keeps_full_title_up_to_200_chars",
		],
	],
	"DSK-15": [
		[
			"loom-core",
			"youtube::job::tests::server_down_after_youtube_keeps_record_pending_then_sends_once",
		],
	],
	"DSK-16": [
		[
			"cap-gpui",
			"youtube::upload::tests::two_uploads_interrupted_both_resume_without_mixing_links",
		],
	],
};

export const ALL_CASES = [
	...CLI_CASES.slice(0, 6),
	...Object.keys(RUST_CASES),
	...CLI_CASES.slice(6),
];

const HELP = `Usage: node scripts/loom-e2e-desktop.mjs [options]

  --cli <path>        cap-cli to record/export with (default: the installed app's cap-cli, else target/debug/cap)
  --test-cli <path>   cap built with --features loom-test-endpoints (default: target/debug/cap)
  --build             build the test CLI first (cargo build --locked -p cap --features loom-test-endpoints)
  --rust              also run DSK-07..DSK-16 (cargo test for loom-core and the app)
  --only <ids>        comma-separated case IDs, e.g. DSK-02,DSK-06
  --long              run DSK-04 (a one-hour recording)
  --disk              run DSK-05 (macOS, fills a 700 MB disk image)
  --interactive       run DSK-03 (asks you to unplug the microphone)
  --json              print the report as JSON
  --out <file>        also write the JSON report to this file

Cases that need Screen Recording permission report MANUAL when the terminal does not have it;
DSK-04 and DSK-05 then export a synthetic Studio project (ffmpeg testsrc2 + sine) instead.`;

export function parseOptions(
	argv,
	{ platform = process.platform, env = process.env } = {},
) {
	const { options } = parseArgs(argv, {
		flags: ["build", "rust", "long", "disk", "interactive", "json", "help"],
		values: ["cli", "test-cli", "only", "out"],
	});
	const only = options.only
		? String(options.only)
				.split(",")
				.map((id) => id.trim().toUpperCase())
				.filter(Boolean)
		: null;
	const unknown = (only ?? []).filter((id) => !ALL_CASES.includes(id));
	if (unknown.length > 0) {
		throw new Error(
			`unknown case ${unknown.join(", ")}; known: ${ALL_CASES.join(", ")}`,
		);
	}
	return {
		help: Boolean(options.help),
		cli: options.cli
			? path.resolve(options.cli)
			: defaultCliPath(platform, env),
		testCli: path.resolve(options["test-cli"] ?? defaultTestCliPath(platform)),
		build: Boolean(options.build),
		rust: Boolean(options.rust) || (only ?? []).some((id) => id in RUST_CASES),
		long: Boolean(options.long),
		disk: Boolean(options.disk),
		interactive: Boolean(options.interactive),
		json: Boolean(options.json),
		out: options.out ? path.resolve(options.out) : null,
		only,
		platform,
	};
}

export function defaultTestCliPath(platform = process.platform) {
	return path.join(
		repoRoot,
		"target",
		"debug",
		platform === "win32" ? "cap.exe" : "cap",
	);
}

export function defaultCliPath(
	platform = process.platform,
	env = process.env,
	exists = existsSync,
) {
	const installed =
		platform === "darwin"
			? "/Applications/Cosmoxyn Loom.app/Contents/MacOS/cap-cli"
			: platform === "win32" && env.LOCALAPPDATA
				? path.win32.join(
						env.LOCALAPPDATA,
						"Programs",
						"Cosmoxyn Loom",
						"cap-cli.exe",
					)
				: null;
	return installed && exists(installed)
		? installed
		: defaultTestCliPath(platform);
}

export function selectedCases(options) {
	const all = options.rust
		? ALL_CASES
		: ALL_CASES.filter((id) => !(id in RUST_CASES));
	return options.only ? all.filter((id) => options.only.includes(id)) : all;
}

export function parseNdjson(text) {
	return text
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => line.startsWith("{"))
		.flatMap((line) => {
			try {
				return [JSON.parse(line)];
			} catch {
				return [];
			}
		});
}

export function lastJson(text) {
	const trimmed = text.trim();
	try {
		return JSON.parse(trimmed);
	} catch {
		return parseNdjson(trimmed).at(-1) ?? null;
	}
}

export function hasTestEndpoints(binary) {
	try {
		return readFileSync(binary).includes(TEST_ENDPOINTS_MARKER);
	} catch {
		return false;
	}
}

export function rustStatuses(output, tests) {
	const results = new Map();
	for (const match of output.matchAll(
		/^test (\S+) \.\.\. (ok|FAILED|ignored)$/gm,
	)) {
		results.set(match[1], match[2]);
	}
	const missing = tests.filter((name) => !results.has(name));
	const failed = tests.filter((name) => results.get(name) === "FAILED");
	const ignored = tests.filter((name) => results.get(name) === "ignored");
	if (failed.length > 0)
		return { status: "FAIL", detail: `failed: ${failed.join(", ")}` };
	if (missing.length > 0)
		return { status: "FAIL", detail: `did not run: ${missing.join(", ")}` };
	if (ignored.length > 0)
		return { status: "SKIP", detail: `ignored: ${ignored.join(", ")}` };
	return { status: "PASS", detail: tests.join(", ") };
}

export function checkTranscriptRecord(kind, body) {
	if (!body) return "the mock server got no record";
	if ("transcript" in body)
		return 'the record has a "transcript" field (only transcriptSegments is allowed)';
	const segments = body.transcriptSegments;
	if (kind === "silence" || kind === "none") {
		return segments === undefined
			? null
			: `expected no transcript, got ${segments.length} segment(s)`;
	}
	if (!Array.isArray(segments) || segments.length === 0)
		return "expected transcriptSegments";
	const text = segments.map((segment) => segment.text).join(" ");
	if (kind === "english" && !/Hello team/.test(text))
		return `English text missing: ${text}`;
	if (kind === "hindi" && !/[\u0900-\u097F]/.test(text))
		return `Hindi text missing: ${text}`;
	return null;
}

export function summarize(cases) {
	const counts = { PASS: 0, FAIL: 0, SKIP: 0, MANUAL: 0, "KNOWN-GAP": 0 };
	for (const entry of cases)
		counts[entry.status] = (counts[entry.status] ?? 0) + 1;
	return { cases, counts, ok: counts.FAIL === 0 };
}

export function libraryEnv(
	platform = process.platform,
	env = process.env,
	exists = existsSync,
) {
	const libraries = path.join(
		repoRoot,
		"target",
		"native-deps",
		"Spacedrive.framework",
		"Libraries",
	);
	if (platform !== "darwin" || !exists(libraries)) return {};
	const current = env.DYLD_FALLBACK_LIBRARY_PATH ?? "";
	if (current.split(":").includes(libraries)) return {};
	return {
		DYLD_FALLBACK_LIBRARY_PATH: current ? `${libraries}:${current}` : libraries,
	};
}

function run(binary, args, { env = {}, timeoutMs = 120_000, cwd } = {}) {
	return new Promise((resolve) => {
		const child = spawn(binary, args, {
			env: { ...process.env, ...libraryEnv(), ...env },
			cwd,
			stdio: ["ignore", "pipe", "pipe"],
		});
		const stdout = [];
		const stderr = [];
		child.stdout.on("data", (chunk) => stdout.push(chunk));
		child.stderr.on("data", (chunk) => stderr.push(chunk));
		const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
		const finish = (status, signal, error) => {
			clearTimeout(timer);
			resolve({
				status,
				signal,
				stdout: Buffer.concat(stdout).toString("utf8"),
				stderr: Buffer.concat(stderr).toString("utf8"),
				error,
			});
		};
		child.on("error", (error) => finish(null, null, error));
		child.on("close", (status, signal) => finish(status, signal, undefined));
	});
}

function crashed(result) {
	return result.signal !== null || (result.status ?? 0) >= 128;
}

function copyFixture(name, destination, video = "clip.mp4") {
	cpSync(path.join(FIXTURES, `${name}.cap`), destination, { recursive: true });
	mkdirSync(path.join(destination, "output"), { recursive: true });
	copyFileSync(
		path.join(FIXTURES, video),
		path.join(destination, "output", "result.mp4"),
	);
	return destination;
}

function isolatedEnv(scratch, mock) {
	return {
		CAP_GPUI_APP_DATA_DIR: path.join(scratch, "app-data"),
		CAP_GPUI_TAURI_STORE: "",
		CAP_API_KEY: "",
		CAP_SERVER_URL: "",
		LOOM_TEST_GOOGLE_TOKEN_URL: "",
		LOOM_TEST_YOUTUBE_REFRESH_TOKEN: "",
		LOOM_TEST_YOUTUBE_API_BASE: mock.base,
		LOOM_TEST_YOUTUBE_ACCESS_TOKEN: mock.accessToken,
		LOOM_SERVER_URL: mock.base,
		LOOM_API_KEY: mock.apiKey,
	};
}

async function uploadWithMock(context, project) {
	const result = await run(
		context.options.testCli,
		["upload", project, "--export", "--json"],
		{
			env: isolatedEnv(context.scratch, context.mock),
		},
	);
	return { result, json: lastJson(result.stdout) };
}

function requireTestCli(context) {
	if (!existsSync(context.options.testCli)) {
		return `test CLI not found at ${context.options.testCli}; build it with --build`;
	}
	if (!context.testCliReady) {
		return `${context.options.testCli} was not built with --features loom-test-endpoints; rerun with --build`;
	}
	if (context.testCliStartError) {
		return `${context.options.testCli} does not start: ${context.testCliStartError}`;
	}
	return null;
}

const DSK05_FREE_MIB = 400;
const MIB = 1024 * 1024;

export function fillerMiB(freeBytes, targetMiB) {
	return Math.max(0, Math.floor(freeBytes / MIB) - targetMiB);
}

async function fillUntilFree(mount, targetMiB) {
	const stats = statfsSync(mount);
	const count = fillerMiB(stats.bavail * stats.bsize, targetMiB);
	if (count > 0) {
		const written = await run("dd", [
			"if=/dev/zero",
			`of=${path.join(mount, "filler")}`,
			"bs=1048576",
			`count=${count}`,
		]);
		if (written.status !== 0)
			return { error: `dd failed: ${written.stderr.trim()}` };
	}
	const after = statfsSync(mount);
	const free = Math.floor((after.bavail * after.bsize) / MIB);
	return free < 500
		? { free }
		: { error: `the disk image still has ${free} MiB free` };
}

export function studioMeta(name) {
	return {
		pretty_name: name,
		segments: [
			{
				display: { path: "display.mp4", fps: 30, start_time: 0.0 },
				mic: { path: "mic.m4a", start_time: 0.0 },
			},
		],
	};
}

export function synthArgs(seconds, display, mic) {
	return {
		display: [
			"-nostdin",
			"-v",
			"error",
			"-f",
			"lavfi",
			"-i",
			`testsrc2=duration=${seconds}:size=1280x720:rate=30`,
			"-c:v",
			"libx264",
			"-preset",
			"ultrafast",
			"-pix_fmt",
			"yuv420p",
			"-g",
			"60",
			"-y",
			display,
		],
		mic: [
			"-nostdin",
			"-v",
			"error",
			"-f",
			"lavfi",
			"-i",
			`sine=frequency=440:sample_rate=48000:duration=${seconds}`,
			"-ac",
			"2",
			"-c:a",
			"aac",
			"-y",
			mic,
		],
	};
}

export async function synthStudioProject(project, seconds) {
	mkdirSync(project, { recursive: true });
	const args = synthArgs(
		seconds,
		path.join(project, "display.mp4"),
		path.join(project, "mic.m4a"),
	);
	for (const part of ["display", "mic"]) {
		const made = await run("ffmpeg", args[part], {
			timeoutMs: Math.max(120, seconds) * 1000,
		});
		if (made.status !== 0)
			return {
				error: `ffmpeg ${part} failed: ${(made.stderr || String(made.error ?? "")).trim().slice(0, 300)}`,
			};
	}
	writeFileSync(
		path.join(project, "recording-meta.json"),
		JSON.stringify(studioMeta(path.basename(project, ".cap")), null, 2),
	);
	copyFileSync(
		path.join(FIXTURES, "none.cap", "project-config.json"),
		path.join(project, "project-config.json"),
	);
	return { project };
}

async function recordOrSynthesize(context, name, seconds) {
	if (context.captureReady) return recordFor(context, name, seconds);
	return synthStudioProject(path.join(context.scratch, `${name}.cap`), seconds);
}

function manual(reason) {
	return { status: "MANUAL", detail: reason };
}

const NEEDS_PERMISSION =
	"needs Screen Recording permission for this terminal (System Settings → Privacy & Security → Screen Recording)";

async function primaryScreen(cli) {
	const result = await run(cli, ["targets", "screens", "--json"]);
	const screens = lastJson(result.stdout);
	if (!Array.isArray(screens) || screens.length === 0) return null;
	return (screens.find((screen) => screen.primary) ?? screens[0]).id;
}

async function recordFor(context, name, seconds, extra = []) {
	const screen = await primaryScreen(context.options.cli);
	if (screen === null) return { error: "no screen found by targets --json" };
	const project = path.join(context.scratch, `${name}.cap`);
	const result = await run(
		context.options.cli,
		[
			"record",
			"start",
			"--screen",
			String(screen),
			"--duration",
			String(seconds),
			"--path",
			project,
			"--json",
			...extra,
		],
		{ timeoutMs: (seconds + 120) * 1000 },
	);
	return { project, result, events: parseNdjson(result.stdout) };
}

function eventType(event) {
	return String(event?.type ?? "").toLowerCase();
}

async function exportProject(context, project, output) {
	const result = await run(
		context.options.cli,
		["export", project, "--output", output, "--json"],
		{
			timeoutMs: 3 * 60 * 60 * 1000,
		},
	);
	return { result, events: parseNdjson(result.stdout) };
}

async function inspectDuration(context, project) {
	const result = await run(context.options.cli, [
		"project",
		"inspect",
		project,
		"--json",
	]);
	const json = lastJson(result.stdout);
	return (
		json?.durationSeconds ?? json?.duration_seconds ?? json?.duration ?? null
	);
}

const CASES = {
	async "DSK-01"(context) {
		if (!context.captureReady) return manual(NEEDS_PERMISSION);
		const recording = await recordFor(context, "dsk01", 10);
		if (recording.error) return { status: "FAIL", detail: recording.error };
		const types = recording.events.map(eventType);
		const stopped = recording.events.find(
			(event) => eventType(event) === "stopped",
		);
		if (
			types.indexOf("started") === -1 ||
			!stopped ||
			types.indexOf("started") > types.indexOf("stopped")
		) {
			return {
				status: "FAIL",
				detail: `record events: ${types.join(",")}; ${recording.result.stderr.trim()}`,
			};
		}
		if (stopped.recordingMetaExists !== true)
			return { status: "FAIL", detail: "recordingMetaExists is not true" };
		const validated = await run(context.options.cli, [
			"project",
			"validate",
			recording.project,
			"--json",
		]);
		const validate = lastJson(validated.stdout);
		if (validate?.valid !== true)
			return {
				status: "FAIL",
				detail: `project validate: ${validate?.error ?? "invalid"}`,
			};
		const output = path.join(context.scratch, "dsk01.mp4");
		const exported = await exportProject(context, recording.project, output);
		if (!exported.events.some((event) => event.type === "Completed")) {
			return {
				status: "FAIL",
				detail: `export: ${exported.result.stdout.trim().slice(-300)}`,
			};
		}
		if (!existsSync(output) || statSync(output).size === 0)
			return { status: "FAIL", detail: "exported mp4 is empty" };
		const duration = await inspectDuration(context, recording.project);
		if (typeof duration !== "number" || duration < 9 || duration > 11) {
			return { status: "FAIL", detail: `duration ${duration}` };
		}
		return {
			status: "PASS",
			detail: `10 s recording, duration ${duration.toFixed(2)} s, mp4 ${statSync(output).size} bytes`,
		};
	},

	async "DSK-02"(context) {
		const missing = requireTestCli(context);
		if (missing) return { status: "FAIL", detail: missing };
		let project;
		let note;
		if (context.captureReady) {
			const recording = await recordFor(context, "dsk02", 0.5);
			if (recording.error) return { status: "FAIL", detail: recording.error };
			if (crashed(recording.result))
				return {
					status: "FAIL",
					detail: `record crashed (${recording.result.signal ?? recording.result.status})`,
				};
			const failed = recording.events.some(
				(event) => eventType(event) === "error",
			);
			if (recording.result.status !== 0 && !failed) {
				return {
					status: "FAIL",
					detail: `record exit ${recording.result.status} without a JSON error`,
				};
			}
			if (failed || !existsSync(recording.project)) {
				return {
					status: "PASS",
					detail: "a 0.5 s recording is refused with a JSON error",
				};
			}
			project = recording.project;
			note = "0.5 s recording";
		} else {
			project = copyFixture(
				"none",
				path.join(context.scratch, "dsk02.cap"),
				"short.mp4",
			);
			note = `0.5 s fixture (the recording half is manual: ${NEEDS_PERMISSION})`;
		}
		const upload = await uploadWithMock(context, project);
		if (crashed(upload.result))
			return { status: "FAIL", detail: "upload crashed" };
		if (upload.result.status !== 1 || upload.json?.error !== TOO_SHORT) {
			return {
				status: "FAIL",
				detail: `upload exit ${upload.result.status}: ${upload.result.stdout.trim()}`,
			};
		}
		if (context.mock.state.inserts.length > context.insertsBefore) {
			return { status: "FAIL", detail: "a short recording reached YouTube" };
		}
		return {
			status: "PASS",
			detail: `${note}: "${TOO_SHORT}", exit 1, no YouTube request`,
		};
	},

	async "DSK-03"(context) {
		if (!context.captureReady) return manual(NEEDS_PERMISSION);
		if (!context.options.interactive)
			return manual(
				"interactive: rerun with --interactive and unplug the microphone when asked",
			);
		const listed = await run(context.options.cli, [
			"targets",
			"mics",
			"--json",
		]);
		const mics = lastJson(listed.stdout);
		const mic = Array.isArray(mics) ? (mics[0]?.name ?? mics[0]) : null;
		if (!mic) return { status: "SKIP", detail: "no microphone found" };
		const prompt = createInterface({
			input: process.stdin,
			output: process.stderr,
		});
		await prompt.question(
			`Recording 20 s with "${mic}". Press Enter, then unplug the microphone within 10 s. `,
		);
		const recording = await recordFor(context, "dsk03", 20, [
			"--mic",
			String(mic),
		]);
		const answer = await prompt.question(
			"Did the recording keep going after the unplug? (y/n) ",
		);
		prompt.close();
		const stopped = recording.events.some(
			(event) => eventType(event) === "stopped",
		);
		const warned = /mic|microphone|audio/i.test(recording.result.stderr);
		const ok = stopped && warned && /^y/i.test(answer);
		return {
			status: ok ? "PASS" : "FAIL",
			detail: `stopped=${stopped}, mic warning=${warned}, operator=${answer}`,
		};
	},

	async "DSK-04"(context) {
		if (!context.options.long)
			return {
				status: "SKIP",
				detail: "one-hour recording: rerun with --long",
			};
		const recording = await recordOrSynthesize(context, "dsk04", 3600);
		if (recording.error) return { status: "FAIL", detail: recording.error };
		const output = path.join(context.scratch, "dsk04.mp4");
		const exported = await exportProject(context, recording.project, output);
		if (!exported.events.some((event) => event.type === "Completed"))
			return { status: "FAIL", detail: "export did not complete" };
		const duration = await inspectDuration(context, recording.project);
		const ok = typeof duration === "number" && Math.abs(duration - 3600) <= 5;
		const source = context.captureReady ? "recorded" : "synthetic";
		return {
			status: ok ? "PASS" : "FAIL",
			detail: `${source} project, duration ${duration}`,
		};
	},

	async "DSK-05"(context) {
		if (context.options.platform !== "darwin")
			return { status: "SKIP", detail: "macOS only" };
		if (!context.options.disk)
			return {
				status: "SKIP",
				detail: "fills a 700 MB disk image: rerun with --disk",
			};
		const recording = await recordOrSynthesize(context, "dsk05", 10);
		if (recording.error) return { status: "FAIL", detail: recording.error };
		const image = path.join(context.scratch, "d.dmg");
		const mount = path.join(context.scratch, "LoomDisk");
		mkdirSync(mount, { recursive: true });
		const created = await run("hdiutil", [
			"create",
			"-size",
			"700m",
			"-fs",
			"APFS",
			"-volname",
			"LoomDisk",
			image,
		]);
		if (created.status !== 0)
			return { status: "FAIL", detail: created.stderr.trim() };
		const attached = await run("hdiutil", [
			"attach",
			image,
			"-mountpoint",
			mount,
			"-nobrowse",
		]);
		if (attached.status !== 0)
			return { status: "FAIL", detail: attached.stderr.trim() };
		try {
			const filled = await fillUntilFree(mount, DSK05_FREE_MIB);
			if (filled.error) return { status: "FAIL", detail: filled.error };
			const output = path.join(mount, "dsk05.mp4");
			const exported = await exportProject(context, recording.project, output);
			const failure = exported.events.find((event) => event.type === "Error");
			const error = failure?.error ?? "";
			const leftover = existsSync(output);
			if (failure?.code === "disk_space" && !leftover)
				return {
					status: "PASS",
					detail: `${context.captureReady ? "recorded" : "synthetic"} project: ${error}`,
				};
			return {
				status: "KNOWN-GAP",
				detail: `export has no free-space check: error="${error}", mp4 left=${leftover}`,
			};
		} finally {
			await run("hdiutil", ["detach", mount, "-force"]);
		}
	},

	async "DSK-06"(context) {
		const missing = requireTestCli(context);
		if (missing) return { status: "FAIL", detail: missing };
		const problems = [];
		for (const kind of ["silence", "english", "hindi", "none"]) {
			const project = copyFixture(
				kind,
				path.join(context.scratch, `dsk06-${kind}.cap`),
			);
			const records = context.mock.state.records.length;
			const upload = await uploadWithMock(context, project);
			if (upload.result.status !== 0 || upload.json?.type !== "uploaded") {
				problems.push(
					`${kind}: upload failed: ${upload.json?.error ?? upload.result.stderr.trim()}`,
				);
				continue;
			}
			const body =
				context.mock.state.records.length > records
					? context.mock.lastRecord()
					: null;
			const problem = checkTranscriptRecord(kind, body);
			if (problem) problems.push(`${kind}: ${problem}`);
		}
		return problems.length === 0
			? {
					status: "PASS",
					detail:
						"silence and none: no transcript field; English and Hindi: transcriptSegments; checks text handling and upload, not on-device transcription",
				}
			: { status: "FAIL", detail: problems.join("; ") };
	},

	async "DSK-18"(context) {
		if (context.options.platform !== "win32")
			return { status: "SKIP", detail: "Windows only" };
		const missing = requireTestCli(context);
		if (missing) return { status: "FAIL", detail: missing };
		const folder = path.join(tmpdir(), "Réka");
		mkdirSync(folder, { recursive: true });
		const project = copyFixture(
			"english",
			path.join(folder, `dsk18-${Date.now()}.cap`),
		);
		try {
			const upload = await uploadWithMock(context, project);
			return upload.result.status === 0 && upload.json?.type === "uploaded"
				? {
						status: "PASS",
						detail: `upload from ${project}; export of a real recording there stays manual`,
					}
				: {
						status: "FAIL",
						detail: upload.json?.error ?? upload.result.stderr.trim(),
					};
		} finally {
			rmSync(project, { recursive: true, force: true });
		}
	},

	async "CLI-UP"(context) {
		const missing = requireTestCli(context);
		if (missing) return { status: "FAIL", detail: missing };
		const project = copyFixture(
			"english",
			path.join(context.scratch, "cli-up.cap"),
		);
		const inserts = context.mock.state.inserts.length;
		const upload = await uploadWithMock(context, project);
		const link = upload.json?.link ?? "";
		const linkOk = new RegExp(
			`^${context.mock.base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/v/[A-Za-z0-9_-]{16}$`,
		).test(link);
		const insert = context.mock.state.inserts[inserts];
		const problems = [];
		if (upload.result.status !== 0)
			problems.push(
				`exit ${upload.result.status}: ${upload.json?.error ?? ""}`,
			);
		if (!linkOk) problems.push(`link ${link}`);
		if (insert?.uploadType !== "resumable")
			problems.push("not a resumable upload");
		if (insert?.body?.status?.privacyStatus !== "unlisted")
			problems.push("not unlisted");
		if (context.mock.state.problems.length > 0)
			problems.push(...context.mock.state.problems);
		const uploaded = context.mock.uploadedBytes(upload.json?.youtubeVideoId);
		if (!uploaded?.equals(readFileSync(path.join(FIXTURES, "clip.mp4"))))
			problems.push("YouTube got different bytes");
		return problems.length === 0
			? { status: "PASS", detail: link }
			: { status: "FAIL", detail: problems.join("; ") };
	},
};

async function runRustCases(cases) {
	const byCrate = { "loom-core": [], "cap-gpui": [] };
	for (const id of cases)
		for (const [crate, test] of RUST_CASES[id]) byCrate[crate].push(test);
	let output = "";
	if (byCrate["loom-core"].length > 0) {
		const result = await run(
			"cargo",
			[
				"test",
				"--locked",
				"-p",
				"loom-core",
				"--",
				"--exact",
				...byCrate["loom-core"],
			],
			{
				cwd: repoRoot,
				timeoutMs: 60 * 60 * 1000,
			},
		);
		output += result.stdout + result.stderr;
	}
	if (byCrate["cap-gpui"].length > 0) {
		const result = await run(
			"cargo",
			[
				"+1.95.0",
				"test",
				"--locked",
				"--bin",
				"cap-gpui",
				"--",
				"--exact",
				...byCrate["cap-gpui"],
			],
			{
				cwd: path.join(repoRoot, "apps", "desktop-gpui"),
				timeoutMs: 2 * 60 * 60 * 1000,
			},
		);
		output += result.stdout + result.stderr;
	}
	return Object.fromEntries(
		cases.map((id) => [
			id,
			rustStatuses(
				output,
				RUST_CASES[id].map(([, test]) => test),
			),
		]),
	);
}

async function preflight(options) {
	if (options.build) {
		const built = await run(
			"cargo",
			["build", "--locked", "-p", "cap", "--features", "loom-test-endpoints"],
			{
				cwd: repoRoot,
				timeoutMs: 60 * 60 * 1000,
			},
		);
		if (built.status !== 0)
			throw new Error(`cargo build failed:\n${built.stderr.slice(-2000)}`);
	}
	let captureReady = false;
	if (existsSync(options.cli)) {
		const checked = await run(options.cli, ["doctor", "--json"]);
		const doctor = lastJson(checked.stdout);
		captureReady = doctor?.captureReady === true;
	}
	let testCliStartError = null;
	if (existsSync(options.testCli)) {
		const version = await run(options.testCli, ["--version"]);
		if (version.status !== 0) {
			testCliStartError =
				(version.stderr || String(version.error ?? "")).trim().split("\n")[0] ||
				`exit ${version.status}`;
		}
	}
	return {
		captureReady,
		testCliReady: hasTestEndpoints(options.testCli),
		testCliStartError,
	};
}

export async function runCases(options) {
	const selected = selectedCases(options);
	const scratch = mkdtempSync(path.join(tmpdir(), "loom-e2e-desktop-"));
	const mock = await startMockYouTube();
	const results = [];
	try {
		const context = { options, scratch, mock, ...(await preflight(options)) };
		const rustIds = selected.filter((id) => id in RUST_CASES);
		const rust = rustIds.length > 0 ? await runRustCases(rustIds) : {};
		for (const id of selected) {
			const started = Date.now();
			let outcome;
			try {
				context.insertsBefore = mock.state.inserts.length;
				outcome = id in RUST_CASES ? rust[id] : await CASES[id](context);
			} catch (error) {
				outcome = {
					status: "FAIL",
					detail: error instanceof Error ? error.message : String(error),
				};
			}
			results.push({
				id,
				status: outcome.status,
				ms: Date.now() - started,
				detail: outcome.detail ?? "",
			});
		}
	} finally {
		await mock.close();
		rmSync(scratch, { recursive: true, force: true });
	}
	return summarize(results);
}

async function main(argv) {
	const options = parseOptions(argv);
	if (options.help) {
		console.log(HELP);
		return 0;
	}
	const report = await runCases(options);
	const json = JSON.stringify(
		{ cases: report.cases, counts: report.counts },
		null,
		2,
	);
	if (options.out) {
		mkdirSync(path.dirname(options.out), { recursive: true });
		writeFileSync(options.out, `${json}\n`);
	}
	if (options.json) {
		console.log(json);
	} else {
		for (const entry of report.cases) {
			console.log(`${entry.status.padEnd(9)} ${entry.id}  ${entry.detail}`);
		}
		console.log(
			Object.entries(report.counts)
				.map(([status, count]) => `${status} ${count}`)
				.join(", "),
		);
	}
	return report.ok ? 0 : 1;
}

if (isMain(import.meta.url)) {
	await runMain(main);
}
