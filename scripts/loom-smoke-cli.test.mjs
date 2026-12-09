import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
	canRunArch,
	checkTargetsJson,
	checkVersionOutput,
	installDirCandidates,
	scanBytes,
} from "./loom-smoke-cli.mjs";

const script = fileURLToPath(new URL("./loom-smoke-cli.mjs", import.meta.url));
const scratch = mkdtempSync(path.join(tmpdir(), "loom-smoke-cli-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

test("the version line must be exactly cap X.Y.Z", () => {
	assert.equal(checkVersionOutput("cap 1.2.0\n", "1.2.0"), null);
	assert.match(checkVersionOutput("cap 0.6.3\n", "1.2.0"), /cap 0\.6\.3/);
	assert.match(checkVersionOutput("", "1.2.0"), /expected "cap 1\.2\.0"/);
});

test("targets --json needs screens, windows and cameras arrays", () => {
	assert.deepEqual(
		checkTargetsJson('{"screens":[{"id":1}],"windows":[],"cameras":[]}'),
		[],
	);
	assert.deepEqual(checkTargetsJson('{"screens":[],"windows":{}}'), [
		'"windows" is not an array',
		'"cameras" is not an array',
	]);
	assert.match(checkTargetsJson("not json")[0], /not JSON/);
});

test("shipped bytes never contain test hooks or CrabNebula", () => {
	assert.deepEqual(
		scanBytes(Buffer.from("hello https://cap.so x https://cap.so")),
		{
			forbidden: [],
			capSoCount: 2,
		},
	);
	assert.deepEqual(
		scanBytes(Buffer.from("LOOM_TEST_YOUTUBE_API_BASE cdn.crabnebula.app"))
			.forbidden,
		["LOOM_TEST_YOUTUBE_API_BASE", "cdn.crabnebula.app"],
	);
});

test("Intel builds run only where Rosetta or an Intel CPU is present", () => {
	assert.equal(
		canRunArch("arm64", { hostArch: "arm64", rosetta: false }),
		true,
	);
	assert.equal(
		canRunArch("x86_64", { hostArch: "arm64", rosetta: false }),
		false,
	);
	assert.equal(
		canRunArch("x86_64", { hostArch: "arm64", rosetta: true }),
		true,
	);
	assert.equal(canRunArch("x86_64", { hostArch: "x64", rosetta: false }), true);
	assert.equal(canRunArch("arm64", { hostArch: "x64", rosetta: false }), false);
});

test("the Windows install folder is looked up in both NSIS locations", () => {
	assert.deepEqual(
		installDirCandidates("C:\\Users\\a\\AppData\\Local", "Cosmoxyn Loom"),
		[
			path.join("C:\\Users\\a\\AppData\\Local", "Programs", "Cosmoxyn Loom"),
			path.join("C:\\Users\\a\\AppData\\Local", "Cosmoxyn Loom"),
		],
	);
});

const hostArch = process.arch === "arm64" ? "arm64" : "x86_64";

function fakeCli(name, { version = "1.2.0", targets, extra = "" } = {}) {
	const dir = path.join(scratch, name);
	mkdirSync(dir, { recursive: true });
	const cli = path.join(dir, "cap-cli");
	const json = targets ?? '{"screens":[{"id":"1"}],"windows":[],"cameras":[]}';
	writeFileSync(
		cli,
		`#!/bin/sh\n# ${extra}\nif [ "$1" = "--version" ]; then echo "cap ${version}"; exit 0; fi\nif [ "$1" = "targets" ] && [ "$2" = "--json" ]; then echo '${json}'; exit 0; fi\nexit 2\n`,
	);
	chmodSync(cli, 0o755);
	return cli;
}

const posix = process.platform !== "win32" && "needs a POSIX shell";

test(
	"a working CLI passes and the cap.so count goes to the summary",
	{ skip: !posix },
	() => {
		const cli = fakeCli("good", { extra: "https://cap.so" });
		const summary = path.join(scratch, "summary.md");
		const result = spawnSync(
			process.execPath,
			[
				script,
				"--cli",
				cli,
				"--version",
				"1.2.0",
				"--arch",
				hostArch,
				"--summary",
				summary,
			],
			{ encoding: "utf8" },
		);
		assert.equal(result.status, 0, result.stderr);
		assert.match(result.stdout, /cap 1\.2\.0/);
		assert.match(readFileSync(summary, "utf8"), /\| cap-cli \| 1 \|/);
	},
);

test(
	"a wrong version, bad targets or forbidden bytes fail",
	{ skip: !posix },
	() => {
		const wrong = spawnSync(
			process.execPath,
			[
				script,
				"--cli",
				fakeCli("wrong", { version: "0.6.3" }),
				"--version",
				"1.2.0",
				"--arch",
				hostArch,
			],
			{ encoding: "utf8" },
		);
		assert.equal(wrong.status, 1);
		assert.match(wrong.stderr, /cap 0\.6\.3/);

		const targets = spawnSync(
			process.execPath,
			[
				script,
				"--cli",
				fakeCli("targets", { targets: "{}" }),
				"--version",
				"1.2.0",
				"--arch",
				hostArch,
			],
			{ encoding: "utf8" },
		);
		assert.equal(targets.status, 1);
		assert.match(targets.stderr, /"screens" is not an array/);

		const forbidden = spawnSync(
			process.execPath,
			[
				script,
				"--cli",
				fakeCli("forbidden", { extra: "LOOM_TEST_YOUTUBE_API_BASE" }),
				"--version",
				"1.2.0",
				"--arch",
				hostArch,
			],
			{ encoding: "utf8" },
		);
		assert.equal(forbidden.status, 1);
		assert.match(forbidden.stderr, /contains LOOM_TEST_YOUTUBE_API_BASE/);
	},
);

test(
	"an arch the runner cannot execute is left for the manual check",
	{ skip: process.platform !== "darwin" && "macOS only" },
	() => {
		const rosetta =
			spawnSync("arch", ["-x86_64", "/usr/bin/true"]).status === 0;
		if (process.arch !== "arm64" || rosetta) return;
		const result = spawnSync(
			process.execPath,
			[
				script,
				"--cli",
				fakeCli("intel"),
				"--version",
				"1.2.0",
				"--arch",
				"x86_64",
			],
			{ encoding: "utf8" },
		);
		assert.equal(result.status, 0, result.stderr);
		assert.match(
			result.stdout,
			/::notice::Intel build is smoke-tested by hand/,
		);
	},
);
