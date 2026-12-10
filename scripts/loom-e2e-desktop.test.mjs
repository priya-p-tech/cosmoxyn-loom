import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
	ALL_CASES,
	checkTranscriptRecord,
	defaultCliPath,
	defaultTestCliPath,
	FIXTURES,
	fillerMiB,
	hasTestEndpoints,
	lastJson,
	libraryEnv,
	parseNdjson,
	parseOptions,
	RUST_CASES,
	runCases,
	rustStatuses,
	selectedCases,
	studioMeta,
	summarize,
	synthArgs,
	synthStudioProject,
	TEST_ENDPOINTS_MARKER,
} from "./loom-e2e-desktop.mjs";

const script = fileURLToPath(
	new URL("./loom-e2e-desktop.mjs", import.meta.url),
);
const scratch = mkdtempSync(path.join(tmpdir(), "loom-e2e-desktop-test-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

test("every DSK case from 01 to 18 except 17 is known", () => {
	assert.deepEqual(ALL_CASES, [
		"DSK-01",
		"DSK-02",
		"DSK-03",
		"DSK-04",
		"DSK-05",
		"DSK-06",
		"DSK-07",
		"DSK-08",
		"DSK-09",
		"DSK-10",
		"DSK-11",
		"DSK-12",
		"DSK-13",
		"DSK-14",
		"DSK-15",
		"DSK-16",
		"DSK-18",
		"CLI-UP",
	]);
});

test("options default to the installed app's cap-cli, else target/debug/cap", () => {
	const options = parseOptions([], { platform: "linux", env: {} });
	assert.equal(options.cli, defaultTestCliPath("linux"));
	assert.equal(options.testCli, defaultTestCliPath("linux"));
	assert.equal(options.rust, false);
	assert.equal(options.only, null);
	assert.equal(
		defaultCliPath("darwin", {}, () => true),
		"/Applications/Cosmoxyn Loom.app/Contents/MacOS/cap-cli",
	);
	assert.equal(
		defaultCliPath("darwin", {}, () => false),
		defaultTestCliPath("darwin"),
	);
	assert.equal(
		defaultCliPath(
			"win32",
			{ LOCALAPPDATA: "C:\\Users\\a\\AppData\\Local" },
			() => true,
		),
		"C:\\Users\\a\\AppData\\Local\\Programs\\Cosmoxyn Loom\\cap-cli.exe",
	);
	assert.ok(defaultTestCliPath("win32").endsWith("cap.exe"));
});

test("--only picks cases and turns on the Rust run for DSK-07..16", () => {
	const options = parseOptions(
		["--only", "dsk-06, DSK-09", "--json", "--out", "r.json"],
		{
			platform: "darwin",
			env: {},
		},
	);
	assert.deepEqual(options.only, ["DSK-06", "DSK-09"]);
	assert.equal(options.rust, true);
	assert.equal(options.json, true);
	assert.equal(options.out, path.resolve("r.json"));
	assert.deepEqual(selectedCases(options), ["DSK-06", "DSK-09"]);
	assert.throws(
		() => parseOptions(["--only", "DSK-17"]),
		/unknown case DSK-17/,
	);
	const plain = parseOptions([], { platform: "darwin", env: {} });
	assert.ok(!selectedCases(plain).some((id) => id in RUST_CASES));
	assert.ok(selectedCases({ ...plain, rust: true }).includes("DSK-16"));
});

test("NDJSON and pretty JSON output are both read", () => {
	assert.deepEqual(
		parseNdjson(
			'{"type":"started"}\nnoise\n{"type":"stopped","recordingMetaExists":true}\n',
		),
		[{ type: "started" }, { type: "stopped", recordingMetaExists: true }],
	);
	assert.deepEqual(lastJson('{\n  "error": "x"\n}\n'), { error: "x" });
	assert.deepEqual(lastJson('{"type":"progress"}\n{"type":"uploaded"}'), {
		type: "uploaded",
	});
	assert.equal(lastJson(""), null);
});

test("cargo test output maps to PASS, FAIL or SKIP", () => {
	const output = [
		"test youtube::job::tests::a ... ok",
		"test youtube::job::tests::b ... FAILED",
		"test youtube::job::tests::c ... ignored",
	].join("\n");
	assert.equal(rustStatuses(output, ["youtube::job::tests::a"]).status, "PASS");
	assert.equal(
		rustStatuses(output, ["youtube::job::tests::a", "youtube::job::tests::b"])
			.status,
		"FAIL",
	);
	assert.match(
		rustStatuses(output, ["missing"]).detail,
		/did not run: missing/,
	);
	assert.equal(rustStatuses(output, ["youtube::job::tests::c"]).status, "SKIP");
});

test("every Rust case names a test that exists in the sources", () => {
	const root = fileURLToPath(new URL("..", import.meta.url));
	const sources = [
		"crates/loom-core/src/youtube/job.rs",
		"crates/loom-core/src/youtube/api.rs",
		"crates/loom-core/src/youtube/record.rs",
		"apps/desktop-gpui/src/youtube/upload.rs",
	]
		.map((file) => readFileSync(path.join(root, file), "utf8"))
		.join("\n");
	for (const [id, tests] of Object.entries(RUST_CASES)) {
		for (const [, name] of tests) {
			const fn = name.split("::").at(-1);
			assert.ok(sources.includes(`fn ${fn}()`), `${id}: ${name}`);
		}
	}
});

test("DSK-06 transcript expectations follow GAPS G32", () => {
	const segments = (text) => ({
		transcriptSegments: [{ startSec: 0, endSec: 1, text }],
	});
	assert.equal(checkTranscriptRecord("silence", { title: "a" }), null);
	assert.equal(checkTranscriptRecord("none", { title: "a" }), null);
	assert.match(
		checkTranscriptRecord("none", segments("x")),
		/expected no transcript/,
	);
	assert.equal(checkTranscriptRecord("english", segments("Hello team")), null);
	assert.equal(checkTranscriptRecord("hindi", segments("नमस्ते")), null);
	assert.match(checkTranscriptRecord("hindi", segments("hello")), /Hindi/);
	assert.match(
		checkTranscriptRecord("english", { transcript: "" }),
		/"transcript" field/,
	);
	assert.match(checkTranscriptRecord("english", null), /no record/);
});

test("the summary fails only on FAIL", () => {
	assert.equal(
		summarize([
			{ id: "a", status: "PASS" },
			{ id: "b", status: "MANUAL" },
		]).ok,
		true,
	);
	const failed = summarize([
		{ id: "a", status: "FAIL" },
		{ id: "b", status: "KNOWN-GAP" },
	]);
	assert.equal(failed.ok, false);
	assert.equal(failed.counts.FAIL, 1);
	assert.equal(failed.counts["KNOWN-GAP"], 1);
});

test("a test CLI is recognised by the mock-endpoint marker", () => {
	const plain = path.join(scratch, "plain");
	const marked = path.join(scratch, "marked");
	writeFileSync(plain, "release binary");
	writeFileSync(marked, `xx${TEST_ENDPOINTS_MARKER}yy`);
	assert.equal(hasTestEndpoints(plain), false);
	assert.equal(hasTestEndpoints(marked), true);
	assert.equal(hasTestEndpoints(path.join(scratch, "missing")), false);
});

test("fixtures exist for every DSK-06 case", () => {
	for (const name of ["silence", "english", "hindi", "none"]) {
		const meta = JSON.parse(
			readFileSync(
				path.join(FIXTURES, `${name}.cap`, "recording-meta.json"),
				"utf8",
			),
		);
		assert.equal(meta.pretty_name, `DSK-06 ${name}`);
	}
	assert.ok(readFileSync(path.join(FIXTURES, "clip.mp4")).length > 1000);
	assert.ok(readFileSync(path.join(FIXTURES, "short.mp4")).length > 500);
});

test("dev builds find the FFmpeg libraries on macOS", () => {
	const libs = libraryEnv("darwin", {}, () => true).DYLD_FALLBACK_LIBRARY_PATH;
	assert.ok(
		libs.endsWith(
			path.join("native-deps", "Spacedrive.framework", "Libraries"),
		),
	);
	assert.equal(
		libraryEnv("darwin", { DYLD_FALLBACK_LIBRARY_PATH: "/x" }, () => true)
			.DYLD_FALLBACK_LIBRARY_PATH,
		`${libs}:/x`,
	);
	assert.deepEqual(
		libraryEnv("darwin", { DYLD_FALLBACK_LIBRARY_PATH: libs }, () => true),
		{},
	);
	assert.deepEqual(
		libraryEnv("darwin", {}, () => false),
		{},
	);
	assert.deepEqual(
		libraryEnv("linux", {}, () => true),
		{},
	);
});

test("--help prints usage", () => {
	const result = spawnSync(process.execPath, [script, "--help"], {
		encoding: "utf8",
	});
	assert.equal(result.status, 0);
	assert.match(result.stdout, /--test-cli/);
});

const testCli = defaultTestCliPath();
test(
	"DSK-02, DSK-06 and CLI-UP pass against the mock with a loom-test-endpoints build",
	{
		skip:
			!hasTestEndpoints(testCli) &&
			"target/debug/cap is not a loom-test-endpoints build",
	},
	async () => {
		const options = {
			...parseOptions(["--only", "DSK-01,DSK-02,DSK-06,CLI-UP"]),
			cli: path.join(scratch, "no-cap-cli"),
		};
		const report = await runCases(options);
		const statuses = Object.fromEntries(
			report.cases.map((entry) => [entry.id, entry.status]),
		);
		assert.deepEqual(
			statuses,
			{
				"DSK-01": "MANUAL",
				"DSK-02": "PASS",
				"DSK-06": "PASS",
				"CLI-UP": "PASS",
			},
			JSON.stringify(report.cases, null, 2),
		);
	},
);

test("DSK-05 fills the disk image to 400 MiB free with real blocks", () => {
	assert.equal(fillerMiB(650 * 1024 * 1024, 400), 250);
	assert.equal(fillerMiB(300 * 1024 * 1024, 400), 0);
});

test("synthetic Studio projects use one display and one mic segment", () => {
	assert.deepEqual(studioMeta("dsk05").segments, [
		{
			display: { path: "display.mp4", fps: 30, start_time: 0 },
			mic: { path: "mic.m4a", start_time: 0 },
		},
	]);
	const args = synthArgs(3600, "/p/display.mp4", "/p/mic.m4a");
	assert.ok(
		args.display.includes("testsrc2=duration=3600:size=1280x720:rate=30"),
	);
	assert.equal(args.display.at(-1), "/p/display.mp4");
	assert.ok(
		args.mic.includes("sine=frequency=440:sample_rate=48000:duration=3600"),
	);
	assert.equal(args.mic.at(-1), "/p/mic.m4a");
});

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
test(
	"a synthetic Studio project has playable media of the asked length",
	{ skip: !hasFfmpeg && "ffmpeg not installed" },
	async () => {
		const project = path.join(scratch, "synth.cap");
		const made = await synthStudioProject(project, 2);
		assert.equal(made.error, undefined, made.error);
		const meta = JSON.parse(
			readFileSync(path.join(project, "recording-meta.json"), "utf8"),
		);
		assert.equal(meta.pretty_name, "synth");
		const probe = spawnSync(
			"ffprobe",
			[
				"-v",
				"error",
				"-show_entries",
				"format=duration",
				"-of",
				"csv=p=0",
				path.join(project, "display.mp4"),
			],
			{ encoding: "utf8" },
		);
		assert.ok(Math.abs(Number(probe.stdout.trim()) - 2) < 0.2, probe.stdout);
	},
);

test(
	"DSK-05 runs without Screen Recording and passes with a disk_space error and no file left",
	{
		skip:
			(process.platform !== "darwin" && "macOS only") ||
			(!hasFfmpeg && "ffmpeg not installed") ||
			(!hasTestEndpoints(testCli) &&
				"target/debug/cap is not a loom-test-endpoints build"),
	},
	async () => {
		const report = await runCases({
			...parseOptions(["--only", "DSK-05", "--disk"]),
			cli: testCli,
		});
		const [entry] = report.cases;
		assert.equal(entry.status, "PASS", JSON.stringify(entry));
		assert.match(entry.detail, /disk space/);
	},
);
