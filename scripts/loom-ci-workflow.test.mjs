import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const workflow = readFileSync(
	new URL("../.github/workflows/loom-ci.yml", import.meta.url),
	"utf8",
);

function installStep() {
	const start = workflow.indexOf("- name: Install actionlint");
	assert.notEqual(start, -1);
	const rest = workflow.slice(start + 1);
	const end = rest.search(/\n {6}- /);
	return end === -1 ? rest : rest.slice(0, end);
}

test("actionlint is checked against a pinned sha256 before it is extracted", () => {
	const step = installStep();
	const version = /actionlint (\d+\.\d+\.\d+)/.exec(step)[1];
	const tarball = `actionlint_${version}_linux_amd64.tar.gz`;
	assert.match(
		step,
		new RegExp(
			`releases/download/v${version.replaceAll(".", "\\.")}/${tarball}`,
		),
	);
	const check =
		/echo "([0-9a-f]{64}) {2}\$RUNNER_TEMP\/actionlint\.tgz" \| sha256sum -c -/.exec(
			step,
		);
	assert.ok(check, step);
	const lines = step.split("\n");
	const checkLine = lines.findIndex((line) => line.includes("sha256sum -c"));
	const curlLine = lines.findIndex((line) => line.includes("curl "));
	const tarLine = lines.findIndex((line) => line.includes("tar -xzf"));
	assert.ok(curlLine < checkLine && checkLine < tarLine, step);
	assert.match(step, /run: \|\n {10}set -euo pipefail\n/);
});

test("the workflow runs only by hand with a read-only token", () => {
	const on = workflow.slice(
		workflow.indexOf("\non:"),
		workflow.indexOf("\npermissions:"),
	);
	assert.deepEqual(on.match(/^ {2}[a-z_]+:/gm), ["  workflow_dispatch:"]);
	assert.match(workflow, /^permissions:\n {2}contents: read$/m);
	assert.doesNotMatch(workflow, /secrets\./);
});
