import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(
	new URL("./loom-release-local.sh", import.meta.url),
);
const windowsScript = readFileSync(
	new URL("./loom-build-windows.ps1", import.meta.url),
	"utf8",
);

const run = (args) =>
	spawnSync("bash", [script, ...args], { encoding: "utf8" });

test("the local release script parses and passes shellcheck", () => {
	assert.equal(spawnSync("bash", ["-n", script]).status, 0);
	const lint = spawnSync("shellcheck", [script], { encoding: "utf8" });
	if (lint.error) return;
	assert.equal(lint.status, 0, lint.stdout);
});

test("arguments are checked before anything is built", () => {
	assert.equal(run(["--help"]).status, 0);
	assert.match(
		run(["--help"]).stdout,
		/Usage: scripts\/loom-release-local\.sh X\.Y\.Z/,
	);
	const none = run([]);
	assert.equal(none.status, 1);
	assert.match(none.stderr, /Usage/);
	const bad = run(["1.2"]);
	assert.equal(bad.status, 1);
	assert.match(bad.stderr, /version must be X\.Y\.Z/);
	const suffix = run(["1.2.0-beta"]);
	assert.equal(suffix.status, 1);
	const option = run(["1.2.0", "--sign-adhoc"]);
	assert.equal(option.status, 1);
	assert.match(option.stderr, /unknown option --sign-adhoc/);
	const folder = run(["1.2.0", "--windows-dir", "/definitely/not/here"]);
	assert.equal(folder.status, 1);
});

test("both release paths refuse unconfigured builds and use the shared helpers", () => {
	const local = readFileSync(script, "utf8");
	for (const text of [local, windowsScript]) {
		assert.match(text, /A release never ships an/);
		assert.match(text, /loom-release-validate\.mjs/);
		assert.match(text, /loom-smoke-cli\.mjs/);
		assert.match(text, /loom-package-release\.mjs/);
		assert.match(text, /LOOM_GOOGLE_DESKTOP_CLIENT_SECRET/);
		assert.doesNotMatch(text, /set -x|Set-PSDebug/);
	}
	assert.match(local, /codesign --force --sign "\$MACOS_SIGNING_IDENTITY"/);
	assert.match(local, /loom-publish-draft\.mjs/);
	assert.match(windowsScript, /loom-verify-windows-installer\.mjs/);
});

test("the local release gate runs the strict CI with the CLI and loom-core suites", () => {
	const local = readFileSync(script, "utf8");
	assert.match(local, /scripts\/loom-ci-local\.sh --strict/);
	const help = spawnSync(
		"bash",
		[fileURLToPath(new URL("./loom-ci-local.sh", import.meta.url)), "--help"],
		{ encoding: "utf8" },
	);
	const defaults = /^default steps: (.*)$/m.exec(help.stdout)[1].split(" ");
	for (const step of [
		"secret-scan",
		"release-scripts",
		"server-test",
		"cap-regression-root",
		"cli-tests",
		"gpui-test",
	])
		assert.ok(defaults.includes(step), step);
});

test("both release paths refuse a non-https or loopback server URL before building", () => {
	const local = readFileSync(script, "utf8");
	for (const [text, build] of [
		[local, /build_mac aarch64-apple-darwin/],
		[windowsScript, /scripts\/setup\.js/],
	]) {
		const check = text.indexOf("loom-release-env.mjs");
		assert.notEqual(check, -1);
		assert.match(text, /check-server-url/);
		assert.ok(check < text.search(build));
	}
});

test("Windows reads .env.loom with the shared parser and the Mac lints it the same way", () => {
	const local = readFileSync(script, "utf8");
	assert.match(
		windowsScript,
		/& node "scripts\/loom-release-env\.mjs" "parse" \$EnvFile/,
	);
	assert.match(windowsScript, /ConvertFrom-Json/);
	assert.doesNotMatch(windowsScript, /\$Line -match/);
	assert.match(local, /node scripts\/loom-release-env\.mjs lint \.env\.loom/);
	assert.ok(
		local.indexOf("loom-release-env.mjs lint") < local.indexOf(". ./.env.loom"),
	);
});

test("Windows refuses to smoke-test over an existing install before it builds", () => {
	const preflight = windowsScript.indexOf("--windows-preflight");
	assert.notEqual(preflight, -1);
	assert.ok(preflight < windowsScript.indexOf("build-desktop-binaries.sh"));
});

test("the local checksum gate passes the version", () => {
	const local = readFileSync(script, "utf8");
	assert.match(
		local,
		/loom-package-release\.mjs verify --dist "\$dist" --version "\$version"/,
	);
});

test("a bad .env.loom stops the local release before anything is built", () => {
	if (process.platform !== "darwin") return;
	const root = mkdtempSync(path.join(tmpdir(), "loom-release-local-"));
	try {
		mkdirSync(path.join(root, "scripts"));
		for (const name of [
			"loom-release-local.sh",
			"loom-release-env.mjs",
			"loom-release-lib.mjs",
		])
			copyFileSync(
				fileURLToPath(new URL(`./${name}`, import.meta.url)),
				path.join(root, "scripts", name),
			);
		writeFileSync(
			path.join(root, ".env.loom"),
			"LOOM_GOOGLE_DESKTOP_CLIENT_SECRET=abc$def\n",
		);
		const result = spawnSync(
			"bash",
			[path.join(root, "scripts/loom-release-local.sh"), "1.2.0"],
			{ encoding: "utf8", cwd: root },
		);
		assert.equal(result.status, 1);
		assert.match(result.stderr, /\.env\.loom line 1 uses \$ or a backtick/);
		assert.doesNotMatch(result.stderr + result.stdout, /abc|def/);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
