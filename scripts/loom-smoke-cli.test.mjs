import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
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
	windowsSmokePlan,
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

test("an existing install is refused instead of being replaced and uninstalled", () => {
	const local = path.join("C:", "Users", "a", "AppData", "Local");
	const candidates = installDirCandidates(local, "Cosmoxyn Loom");
	for (const present of [
		path.join(candidates[0], "cap-cli.exe"),
		path.join(candidates[1], "cap-cli.exe"),
		path.join(candidates[0], "uninstall.exe"),
	]) {
		const plan = windowsSmokePlan({
			candidates,
			exists: (file) => file === present,
		});
		assert.equal(plan.uninstallAfter, false, present);
		assert.match(plan.error, /already installed/);
		assert.ok(plan.error.includes(path.dirname(present)));
	}
	assert.deepEqual(windowsSmokePlan({ candidates, exists: () => false }), {
		error: null,
		uninstallAfter: true,
	});
});

function fakeInstaller(name, { version = "1.2.0" } = {}) {
	const dir = path.join(scratch, name);
	const payload = path.join(dir, "payload");
	mkdirSync(payload, { recursive: true });
	writeFileSync(
		path.join(payload, "cap-cli.exe"),
		`#!/bin/sh\nif [ "$1" = "--version" ]; then echo "cap ${version}"; exit 0; fi\necho '{"screens":[],"windows":[],"cameras":[]}'\n`,
	);
	writeFileSync(
		path.join(payload, "uninstall.exe"),
		'#!/bin/sh\necho "uninstalled $*" >> "$LOCALAPPDATA/uninstall.log"\nrm -rf "$LOCALAPPDATA/Programs/Cosmoxyn Loom"\n',
	);
	const installer = path.join(dir, "setup.exe");
	writeFileSync(
		installer,
		`#!/bin/sh\necho "$*" >> "$LOCALAPPDATA/install.log"\nmkdir -p "$LOCALAPPDATA/Programs/Cosmoxyn Loom"\ncp "${payload}/cap-cli.exe" "${payload}/uninstall.exe" "$LOCALAPPDATA/Programs/Cosmoxyn Loom/"\nchmod +x "$LOCALAPPDATA/Programs/Cosmoxyn Loom/"*.exe\n`,
	);
	chmodSync(installer, 0o755);
	return installer;
}

function smokeWindows(args, localAppData) {
	return spawnSync(process.execPath, [script, ...args], {
		encoding: "utf8",
		env: {
			...process.env,
			LOCALAPPDATA: localAppData,
			GITHUB_STEP_SUMMARY: "",
		},
	});
}

test(
	"the Windows smoke test installs silently, runs cap-cli and uninstalls on a clean machine",
	{ skip: !posix },
	() => {
		const local = path.join(scratch, "clean-local");
		mkdirSync(local, { recursive: true });
		const result = smokeWindows(
			["--windows-installer", fakeInstaller("clean"), "--version", "1.2.0"],
			local,
		);
		assert.equal(result.status, 0, result.stderr);
		assert.match(result.stdout, /Installed binaries \(Windows x64\)/);
		assert.equal(readFileSync(path.join(local, "install.log"), "utf8"), "/S\n");
		assert.equal(
			readFileSync(path.join(local, "uninstall.log"), "utf8"),
			"uninstalled /S\n",
		);
		assert.equal(
			existsSync(path.join(local, "Programs", "Cosmoxyn Loom", "cap-cli.exe")),
			false,
		);
	},
);

test(
	"the Windows smoke test leaves an existing install alone",
	{ skip: !posix },
	() => {
		const local = path.join(scratch, "existing-local");
		const existing = path.join(local, "Programs", "Cosmoxyn Loom");
		mkdirSync(existing, { recursive: true });
		writeFileSync(path.join(existing, "cap-cli.exe"), "previous build");
		writeFileSync(path.join(existing, "uninstall.exe"), "previous uninstaller");
		const result = smokeWindows(
			["--windows-installer", fakeInstaller("existing"), "--version", "1.2.0"],
			local,
		);
		assert.equal(result.status, 1);
		assert.match(result.stderr, /already installed/);
		assert.equal(existsSync(path.join(local, "install.log")), false);
		assert.equal(
			readFileSync(path.join(existing, "cap-cli.exe"), "utf8"),
			"previous build",
		);
		assert.equal(existsSync(path.join(local, "uninstall.log")), false);
	},
);

test("--windows-preflight checks for an existing install without an installer", () => {
	const clean = path.join(scratch, "preflight-clean");
	mkdirSync(clean, { recursive: true });
	const ok = smokeWindows(["--windows-preflight"], clean);
	assert.equal(ok.status, 0, ok.stderr);
	assert.match(ok.stdout, /No Cosmoxyn Loom install/);
	const taken = path.join(scratch, "preflight-taken");
	mkdirSync(path.join(taken, "Cosmoxyn Loom"), { recursive: true });
	writeFileSync(path.join(taken, "Cosmoxyn Loom", "cap-cli.exe"), "");
	const refused = smokeWindows(["--windows-preflight"], taken);
	assert.equal(refused.status, 1);
	assert.match(refused.stderr, /already installed/);
	const unset = spawnSync(process.execPath, [script, "--windows-preflight"], {
		encoding: "utf8",
		env: { PATH: process.env.PATH },
	});
	assert.equal(unset.status, 1);
	assert.match(unset.stderr, /LOCALAPPDATA is not set/);
});

test("the Mac smoke test needs --cli, --arch and --version", () => {
	const noVersion = spawnSync(
		process.execPath,
		[script, "--cli", "/bin/echo", "--arch", "arm64"],
		{ encoding: "utf8" },
	);
	assert.equal(noVersion.status, 1);
	assert.match(noVersion.stderr, /Missing --version/);
	const badArch = spawnSync(
		process.execPath,
		[script, "--cli", "/bin/echo", "--arch", "aarch64", "--version", "1.2.0"],
		{ encoding: "utf8" },
	);
	assert.equal(badArch.status, 1);
	assert.match(badArch.stderr, /--arch must be arm64 or x86_64/);
});

const pemBody = "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7".repeat(
	2,
);
const dashes = "-".repeat(5);

test("shipped bytes never contain a MongoDB URI with credentials", () => {
	const scheme = ["mongodb", "+srv://"].join("");
	assert.deepEqual(
		scanBytes(Buffer.from(`\0${scheme}loom:pw-123@cluster0.example.net/x\0`))
			.forbidden,
		["a MongoDB URI with credentials"],
	);
	assert.deepEqual(
		scanBytes(Buffer.from(`\0mongodb://admin:hunter2@127.0.0.1:27017\0`))
			.forbidden,
		["a MongoDB URI with credentials"],
	);
	assert.deepEqual(
		scanBytes(
			Buffer.from(
				`mongodb://127.0.0.1:27018 ${scheme}user:<password>@cluster0.example.net`,
			),
		).forbidden,
		[],
	);
});

test("shipped bytes never contain a PEM private key, but PEM parser labels are fine", () => {
	assert.deepEqual(
		scanBytes(
			Buffer.from(
				`${dashes}BEGIN RSA PRIVATE KEY${dashes}\n${pemBody}\n${dashes}END RSA PRIVATE KEY${dashes}`,
			),
		).forbidden,
		["a private key"],
	);
	assert.deepEqual(
		scanBytes(
			Buffer.from(`${dashes}BEGIN PRIVATE KEY${dashes}\r\n${pemBody}\r\n`),
		).forbidden,
		["a private key"],
	);
	assert.deepEqual(
		scanBytes(
			Buffer.from(
				`\0${dashes}BEGIN PRIVATE KEY${dashes}\0${dashes}BEGIN ${"\0"}PRIVATE KEY\0`,
			),
		).forbidden,
		[],
	);
});

test("the web client secret from the environment is found but never named by value", () => {
	const web = `GOCSPX-${"w".repeat(28)}`;
	const desktop = `GOCSPX-${"d".repeat(28)}`;
	const bytes = Buffer.from(`\0${desktop}\0${web}\0`);
	assert.deepEqual(scanBytes(bytes).forbidden, []);
	const found = scanBytes(bytes, { GOOGLE_WEB_CLIENT_SECRET: web }).forbidden;
	assert.deepEqual(found, ["the GOOGLE_WEB_CLIENT_SECRET value"]);
	assert.ok(!found.join(" ").includes(web));
	assert.deepEqual(
		scanBytes(Buffer.from(`\0${desktop}\0`), {
			GOOGLE_WEB_CLIENT_SECRET: web,
		}).forbidden,
		[],
	);
	assert.deepEqual(
		scanBytes(Buffer.from("\0short\0"), { GOOGLE_WEB_CLIENT_SECRET: "short" })
			.forbidden,
		[],
		"a too-short value is ignored instead of matching random bytes",
	);
});

test(
	"the CLI run fails on the web client secret from the environment without printing it",
	{ skip: !posix },
	() => {
		const web = `GOCSPX-${"z".repeat(28)}`;
		const result = spawnSync(
			process.execPath,
			[
				script,
				"--cli",
				fakeCli("websecret", { extra: web }),
				"--version",
				"1.2.0",
				"--arch",
				hostArch,
			],
			{
				encoding: "utf8",
				env: { ...process.env, GOOGLE_WEB_CLIENT_SECRET: web },
			},
		);
		assert.equal(result.status, 1);
		assert.match(
			result.stderr,
			/cap-cli contains the GOOGLE_WEB_CLIENT_SECRET value/,
		);
		assert.ok(!result.stderr.includes(web) && !result.stdout.includes(web));
	},
);
