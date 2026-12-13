import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";

const workflow = readFileSync(
	new URL("../.github/workflows/loom-release.yml", import.meta.url),
	"utf8",
);
const lines = workflow.split("\n");

test("runs only by hand, so a tag push never starts a second Mac build", () => {
	const on = workflow.slice(
		workflow.indexOf("\non:"),
		workflow.indexOf("\npermissions:"),
	);
	assert.deepEqual(on.match(/^ {2}[a-z_]+:/gm), ["  workflow_dispatch:"]);
	assert.doesNotMatch(
		on,
		/push|tags|branches|pull_request|schedule|workflow_run/,
	);
	assert.match(
		on,
		/ {6}tag:\n {8}description: .+\n {8}required: true\n {8}type: string\n/,
	);
	assert.match(
		on,
		/ {6}platforms:\n {8}description: .+\n {8}required: true\n {8}type: choice\n {8}default: windows\n {8}options:\n {10}- windows\n {10}- all\n/,
	);
	assert.doesNotMatch(workflow, /github\.ref_name/);
	assert.match(workflow, /^ {2}LOOM_TAG: \$\{\{ inputs\.tag \}\}$/m);
	assert.match(workflow, /^ {2}group: loom-release-\$\{\{ inputs\.tag \}\}$/m);
});

test("every action is pinned to a full commit SHA with its version", () => {
	const uses = lines.filter((line) => /^\s+(- )?uses:/.test(line));
	assert.ok(uses.length >= 10);
	for (const line of uses)
		assert.match(
			line,
			/uses: [\w.-]+\/[\w.-]+@[0-9a-f]{40} # v\d+(\.\d+)*$/,
			line,
		);
});

test("tokens are read-only except for the draft release job", () => {
	assert.match(workflow, /^permissions:\n {2}contents: read$/m);
	assert.equal(workflow.match(/contents: write/g).length, 1);
	const release = workflow.slice(workflow.indexOf("\n  release:"));
	assert.match(release, /permissions:\n {6}contents: write/);
	assert.doesNotMatch(workflow, /write-all|pull_request_target|id-token/);
	for (const line of lines.filter((line) =>
		line.includes("persist-credentials"),
	))
		assert.match(line, /persist-credentials: false/);
});

test("run steps never paste expressions into the shell", () => {
	let inRun = false;
	let runIndent = 0;
	for (const line of lines) {
		const indent = line.length - line.trimStart().length;
		const start = /^(\s*)(- )?run: ?(.*)$/.exec(line);
		if (start) {
			assert.doesNotMatch(start[3], /\$\{\{/, line);
			inRun = start[3] === "|";
			runIndent = indent;
			continue;
		}
		if (inRun && line.trim() !== "" && indent <= runIndent) inRun = false;
		if (inRun) assert.doesNotMatch(line, /\$\{\{/, line);
	}
});

test("signing fails without secrets and always cleans up the keychain", () => {
	assert.match(
		workflow,
		/A release never ships an ad-hoc or unconfigured build/,
	);
	const check = /for name in ([^;]+); do/.exec(workflow)[1].split(" ");
	for (const name of [
		"LOOM_SERVER_URL",
		"MACOS_SIGNING_CERT_P12",
		"MACOS_SIGNING_CERT_PASSWORD",
		"MACOS_SIGNING_IDENTITY",
	])
		assert.ok(check.includes(name), name);
	const cleanup = workflow.slice(workflow.indexOf("Delete temporary keychain"));
	assert.match(cleanup, /^\s+if: always\(\)/m);
	assert.match(cleanup, /security delete-keychain/);
	assert.doesNotMatch(workflow, /set -x|bash -x/);
});

test("builds Apple Silicon, Intel and Windows on standard runners", () => {
	assert.match(workflow, /target: aarch64-apple-darwin/);
	assert.match(workflow, /target: x86_64-apple-darwin/);
	assert.match(workflow, /TARGET: x86_64-pc-windows-msvc/);
	const runners = [...workflow.matchAll(/runs-on: (\S+)/g)].map((m) => m[1]);
	assert.deepEqual([...new Set(runners)].sort(), [
		"macos-latest",
		"ubuntu-latest",
		"windows-latest",
	]);
});

test("every script the workflow calls exists", () => {
	const scripts = new Set(
		[...workflow.matchAll(/scripts\/[\w.-]+\.(mjs|sh|js)/g)].map((m) => m[0]),
	);
	assert.ok(scripts.has("scripts/loom-release-notes.mjs"));
	assert.ok(scripts.has("scripts/loom-publish-draft.mjs"));
	for (const script of scripts)
		assert.ok(existsSync(new URL(`../${script}`, import.meta.url)), script);
	assert.ok(
		existsSync(new URL("../packaging/loom/INSTALL.txt", import.meta.url)),
	);
	assert.ok(existsSync(new URL("../INSTALL.md", import.meta.url)));
});

test("the Windows INSTALL.txt is CRLF text with the Run anyway step", () => {
	const text = readFileSync(
		new URL("../packaging/loom/INSTALL.txt", import.meta.url),
		"utf8",
	);
	assert.ok(text.includes("\r\n"));
	assert.doesNotMatch(text, /[^\r]\n/);
	assert.match(text, /More info", then "Run anyway/);
	assert.match(text, /Connect YouTube/);
});

test("README and INSTALL download links point at the latest release", () => {
	for (const file of ["../README.md", "../INSTALL.md"]) {
		const text = readFileSync(new URL(file, import.meta.url), "utf8");
		const links = [
			...text.matchAll(/\[([^\]]*)\]\(([^)]+)\)/g),
			...text.matchAll(/<a href="([^"]+)">([\s\S]*?)<\/a>/g),
		].map((match) =>
			match[0].startsWith("<a")
				? { label: match[2], url: match[1] }
				: { label: match[1], url: match[2] },
		);
		assert.ok(links.length > 3, file);
		for (const { label, url } of links) {
			if (/download/i.test(label) || /latest release/i.test(label))
				assert.equal(
					url,
					"https://github.com/priya-p-tech/cosmoxyn-loom/releases/latest",
					`${file}: ${label}`,
				);
			if (/^(https?:|mailto:|#)/.test(url)) continue;
			assert.ok(
				existsSync(
					new URL(url.replace(/\/$/, ""), new URL(file, import.meta.url)),
				),
				`${file}: ${url}`,
			);
		}
		for (const match of text.matchAll(/<img src="([^"]+)"/g)) {
			if (/^https?:/.test(match[1])) continue;
			assert.ok(
				existsSync(new URL(match[1], new URL(file, import.meta.url))),
				match[1],
			);
		}
	}
});

function jobBody(name) {
	const start = workflow.indexOf(`\n  ${name}:\n`);
	assert.notEqual(start, -1, name);
	const rest = workflow.slice(start + 1);
	const next = rest.slice(1).search(/\n {2}[a-z-]+:\n/);
	return next === -1 ? rest : rest.slice(0, next + 1);
}

function stepIndex(body, pattern) {
	const steps = body.split(/\n {6}- /);
	return steps.findIndex((step) => pattern.test(step));
}

test("both build jobs check the server URL is public https before building", () => {
	for (const job of ["build-macos", "build-windows"]) {
		const body = jobBody(job);
		const check = stepIndex(body, /loom-release-env\.mjs check-server-url/);
		assert.notEqual(check, -1, job);
		for (const build of [
			/scripts\/setup\.js/,
			/build-desktop-binaries\.sh/,
			/bundle-gpui\.mjs/,
		])
			assert.ok(check < stepIndex(body, build), `${job}: ${build}`);
		assert.ok(stepIndex(body, /Setup Node/) < check, job);
		assert.match(body, /LOOM_SERVER_URL: \$\{\{ vars\.LOOM_SERVER_URL \}\}/);
	}
});

test("release checksums are verified against the full file list for the version", () => {
	assert.match(
		workflow,
		/loom-package-release\.mjs verify --dist dist --version "\$LOOM_VERSION"/,
	);
});

test("the CI validate job skips the origin tag lookup only because it checked out origin's tag", () => {
	const validate = jobBody("validate");
	assert.match(validate, /ref: refs\/tags\/\$\{\{ env\.LOOM_TAG \}\}/);
	assert.match(validate, /loom-release-validate\.mjs .*--skip-remote-check/);
	assert.equal(workflow.match(/--skip-remote-check/g).length, 1);
});

test("the desktop client secret is step-scoped to the config check and the two build steps", () => {
	for (const job of ["build-macos", "build-windows"]) {
		const body = jobBody(job);
		const jobEnv = body.slice(0, body.indexOf("\n    steps:\n"));
		assert.doesNotMatch(jobEnv, /secrets\./, `${job} job env`);
		const steps = body.split(/\n {6}- /).slice(1);
		const withSecret = steps.filter((step) =>
			step.includes("secrets.LOOM_GOOGLE_DESKTOP_CLIENT_SECRET"),
		);
		assert.equal(withSecret.length, 3, job);
		assert.match(withSecret[0], /name: Check build configuration/);
		assert.match(withSecret[1], /build-desktop-binaries\.sh/);
		assert.match(withSecret[2], /bundle-gpui\.mjs/);
		for (const step of withSecret)
			assert.match(
				step,
				/\n {8}env:\n(?: {10}.*\n)* {10}LOOM_GOOGLE_DESKTOP_CLIENT_SECRET: \$\{\{ secrets\.LOOM_GOOGLE_DESKTOP_CLIENT_SECRET \}\}\n/,
				job,
			);
		for (const step of steps.filter((step) =>
			/bun install|scripts\/setup\.js|uses: /.test(step),
		))
			assert.doesNotMatch(step, /LOOM_GOOGLE_DESKTOP_CLIENT_SECRET/, step);
	}
});

test("platforms windows runs only validate and build-windows; all also builds the Macs and drafts the release", () => {
	const onlyAll = /\n {4}if: inputs\.platforms == 'all'\n/;
	assert.match(jobBody("build-macos"), onlyAll);
	assert.match(jobBody("release"), onlyAll);
	assert.doesNotMatch(jobBody("validate"), /\n {4}if:/);
	assert.doesNotMatch(jobBody("build-windows"), /\n {4}if:/);
	assert.match(jobBody("build-windows"), /\n {4}needs: validate\n/);
	assert.equal(workflow.match(/inputs\.platforms/g).length, 2);
});

test("the Windows job uploads loom-<version>-windows and needs no Mac settings", () => {
	const body = jobBody("build-windows");
	assert.match(
		body,
		/name: Upload packaged files\n[\s\S]*?\n {10}name: loom-\$\{\{ needs\.validate\.outputs\.version \}\}-windows\n/,
	);
	assert.match(
		body,
		/loom-package-release\.mjs windows --version "\$LOOM_VERSION" .*--out dist/,
	);
	assert.deepEqual(
		[
			...new Set(
				[...body.matchAll(/\b(vars|secrets)\.(\w+)/g)].map((m) => m[0]),
			),
		].sort(),
		[
			"secrets.LOOM_GOOGLE_DESKTOP_CLIENT_SECRET",
			"vars.LOOM_GOOGLE_DESKTOP_CLIENT_ID",
			"vars.LOOM_SERVER_URL",
		],
	);
	assert.doesNotMatch(body, /MACOS_|APPLE_|keychain/i);
	const release = jobBody("release");
	assert.match(release, /pattern: loom-\*\n/);
});

test("validate still runs on a dispatch: it checks out the input tag and needs no build secrets", () => {
	const validate = jobBody("validate");
	assert.doesNotMatch(validate, /secrets\.|vars\./);
	assert.match(validate, /--tag "\$LOOM_TAG"/);
	assert.match(
		validate,
		/loom-release-notes\.mjs --version "\$LOOM_VERSION" --check/,
	);
});

test("every uploaded artifact is kept for 3 days only", () => {
	const uploads = workflow
		.split(/\n {6}- /)
		.filter((step) => step.includes("actions/upload-artifact@"));
	assert.equal(uploads.length, 2);
	for (const step of uploads)
		assert.match(step, /\n {10}retention-days: 3\n/, step);
	assert.deepEqual(
		[...workflow.matchAll(/retention-days: (\d+)/g)].map((m) => m[1]),
		["3", "3"],
	);
});
