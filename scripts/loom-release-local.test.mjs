import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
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
