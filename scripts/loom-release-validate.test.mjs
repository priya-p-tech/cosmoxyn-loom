import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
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
	parseReleaseState,
	validateRelease,
} from "./loom-release-validate.mjs";

const script = fileURLToPath(
	new URL("./loom-release-validate.mjs", import.meta.url),
);
const scratch = mkdtempSync(path.join(tmpdir(), "loom-release-validate-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

function git(root, ...args) {
	const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
	assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
	return result.stdout.trim();
}

function files(version, overrides = {}) {
	return {
		"apps/desktop-gpui/Cargo.toml": `[package]\nname = "cap-desktop-gpui"\nversion = "${version}"\n`,
		"apps/cli/Cargo.toml": `[package]\nname = "cap"\nversion = "${version}"\n`,
		"Cargo.lock": `version = 4\n\n[[package]]\nname = "cap"\nversion = "${version}"\n`,
		"apps/desktop-gpui/Cargo.lock": `version = 4\n\n[[package]]\nname = "cap-desktop-gpui"\nversion = "${version}"\n`,
		"CHANGELOG.md": `# Changelog\n\n## Unreleased\n\n## [${version}] - 2026-12-10\n\nSummary: Test build.\n\n### New\n- Something.\n`,
		...overrides,
	};
}

function commit(root, content, message) {
	for (const [relative, text] of Object.entries(content)) {
		const file = path.join(root, relative);
		mkdirSync(path.dirname(file), { recursive: true });
		writeFileSync(file, text);
	}
	git(root, "add", "-A");
	git(root, "commit", "--quiet", "-m", message);
	return git(root, "rev-parse", "HEAD");
}

function makeRepo() {
	const root = mkdtempSync(path.join(scratch, "repo-"));
	git(root, "init", "--quiet", "-b", "loom");
	git(root, "config", "user.email", "test@example.com");
	git(root, "config", "user.name", "Test");
	git(root, "config", "commit.gpgsign", "false");
	git(root, "config", "tag.gpgsign", "false");
	return root;
}

test("a tag on loom with matching versions and changelog is valid", () => {
	const root = makeRepo();
	const sha = commit(root, files("1.2.0"), "release");
	git(root, "tag", "loom-v1.2.0");
	commit(root, { "later.txt": "x" }, "later work");
	const result = validateRelease({
		root,
		tag: "loom-v1.2.0",
		branch: "loom",
		releaseState: () => "none",
	});
	assert.deepEqual(result, { version: "1.2.0", sha, errors: [] });
});

test("every problem is reported at once", () => {
	const root = makeRepo();
	commit(root, files("1.2.0"), "base");
	git(root, "checkout", "--quiet", "-b", "side");
	commit(
		root,
		files("1.2.0", {
			"apps/desktop-gpui/Cargo.toml": `[package]\nname = "cap-desktop-gpui"\nversion = "1.1.0"\n`,
			"apps/cli/Cargo.toml": `[package]\nname = "cap"\nversion = "1.1.0"\n`,
			"Cargo.lock": `version = 4\n`,
			"CHANGELOG.md": "# Changelog\n\n## Unreleased\n",
		}),
		"side",
	);
	git(root, "tag", "loom-v1.2.0");
	const { errors } = validateRelease({
		root,
		tag: "loom-v1.2.0",
		branch: "loom",
		releaseState: () => "published",
	});
	const text = errors.join("\n");
	assert.match(text, /is not on loom/);
	assert.match(
		text,
		/apps\/desktop-gpui\/Cargo\.toml has version 1\.1\.0, the tag says 1\.2\.0/,
	);
	assert.match(text, /apps\/cli\/Cargo\.toml has version 1\.1\.0/);
	assert.match(text, /Cargo\.lock has no "cap" package/);
	assert.match(text, /No "## \[1\.2\.0\] - YYYY-MM-DD" section/);
	assert.match(text, /already published/);
	assert.equal(errors.length, 6);
});

test("bad tags and missing tags stop early with a plain error", () => {
	const root = makeRepo();
	commit(root, files("1.2.0"), "base");
	assert.deepEqual(
		validateRelease({ root, tag: "loom-v1.2.0-beta", branch: "loom" }).errors,
		[
			'Tag "loom-v1.2.0-beta" must look like loom-v1.2.0 (no prefix other than loom-v, no suffix)',
		],
	);
	assert.match(
		validateRelease({ root, tag: "loom-v9.0.0", branch: "loom" }).errors[0],
		/Tag loom-v9\.0\.0 does not exist/,
	);
});

test("gh release states are parsed", () => {
	assert.equal(
		parseReleaseState({ status: 0, stdout: '{"isDraft":true}' }),
		"draft",
	);
	assert.equal(
		parseReleaseState({ status: 0, stdout: '{"isDraft":false}' }),
		"published",
	);
	assert.equal(
		parseReleaseState({ status: 1, stdout: "", stderr: "release not found" }),
		"none",
	);
	assert.throws(
		() => parseReleaseState({ status: 1, stdout: "", stderr: "HTTP 401" }),
		/HTTP 401/,
	);
});

test("the CLI writes GitHub outputs and exits 1 on errors", () => {
	const root = makeRepo();
	const sha = commit(root, files("0.1.0"), "release");
	git(root, "tag", "loom-v0.1.0");
	const output = path.join(scratch, "github-output.txt");
	writeFileSync(output, "");
	const ok = spawnSync(
		process.execPath,
		[
			script,
			"--tag",
			"loom-v0.1.0",
			"--branch",
			"loom",
			"--root",
			root,
			"--github-output",
			output,
		],
		{ encoding: "utf8" },
	);
	assert.equal(ok.status, 0, ok.stderr);
	assert.equal(readFileSync(output, "utf8"), `version=0.1.0\nsha=${sha}\n`);
	assert.match(ok.stdout, /loom-v0\.1\.0 is ready to build/);

	const bad = spawnSync(
		process.execPath,
		[script, "--tag", "loom-v0.2.0", "--branch", "loom", "--root", root],
		{ encoding: "utf8" },
	);
	assert.equal(bad.status, 1);
	assert.match(bad.stderr, /does not exist/);
});
