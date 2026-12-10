import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const workflow = readFileSync(
	new URL("../.github/workflows/loom-links.yml", import.meta.url),
	"utf8",
);

function block(text, header, indent) {
	const start = text.indexOf(`\n${" ".repeat(indent)}${header}\n`);
	assert.notEqual(start, -1, header);
	const body = text.slice(start + header.length + indent + 2);
	const end = body.search(new RegExp(`\\n {0,${indent}}\\S`));
	return end === -1 ? body : body.slice(0, end + 1);
}

const job = block(workflow, "links:", 2);
const jobEnv = block(job, "env:", 4);
const steps = block(job, "steps:", 4)
	.split(/\n {6}- /)
	.slice(1)
	.map((step) => `- ${step}`);

test("the job env holds no secret, so dependency installs cannot read one", () => {
	assert.doesNotMatch(jobEnv, /secrets\./);
	assert.doesNotMatch(jobEnv, /GITHUB_TOKEN/);
	assert.match(
		jobEnv,
		/LOOM_TEST_VIDEO_ID: \$\{\{ vars\.LOOM_TEST_VIDEO_ID \}\}/,
	);
});

test("only the step that runs the links suite gets GITHUB_TOKEN", () => {
	const withToken = steps.filter((step) => step.includes("GITHUB_TOKEN"));
	assert.equal(withToken.length, 1);
	assert.match(
		withToken[0],
		/run: \.\/scripts\/loom-ci-local\.sh --ci --only links/,
	);
	assert.match(
		withToken[0],
		/env:\n {10}(?:.*\n {10})*GITHUB_TOKEN: \$\{\{ secrets\.GITHUB_TOKEN \}\}/,
	);
	assert.equal(workflow.match(/secrets\./g).length, 1);
});

test("dependencies are installed before the token step, without lifecycle scripts", () => {
	const install = steps.findIndex((step) =>
		/npm ci --ignore-scripts/.test(step),
	);
	const browsers = steps.findIndex((step) =>
		/npx playwright install chromium/.test(step),
	);
	const links = steps.findIndex((step) => step.includes("GITHUB_TOKEN"));
	assert.notEqual(install, -1);
	assert.notEqual(browsers, -1);
	assert.ok(install < links && browsers < links);
	assert.doesNotMatch(steps[install], /GITHUB_TOKEN|secrets\./);
	assert.match(steps[links], /LOOM_PLAYWRIGHT_READY: "1"/);
});

test("read-only token, pinned actions and no credentials left in the checkout", () => {
	assert.match(workflow, /^permissions:\n {2}contents: read$/m);
	assert.doesNotMatch(workflow, /write|pull_request_target|id-token/);
	for (const line of workflow.split("\n").filter((l) => /uses:/.test(l)))
		assert.match(
			line,
			/uses: [\w.-]+\/[\w.-]+@[0-9a-f]{40} # v\d+(\.\d+)*$/,
			line,
		);
	assert.match(workflow, /persist-credentials: false/);
});

test("no run step pastes an expression into the shell", () => {
	for (const step of steps) {
		const run = /run: ?([\s\S]*)$/.exec(step);
		if (run)
			assert.doesNotMatch(run[1].split(/\n {8}[a-z-]+:/)[0], /\$\{\{/, step);
	}
});
