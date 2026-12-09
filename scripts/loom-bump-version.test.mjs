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
import { releaseChangelog } from "./loom-bump-version.mjs";
import { extractVersionSection } from "./loom-release-notes.mjs";

const script = fileURLToPath(
	new URL("./loom-bump-version.mjs", import.meta.url),
);
const scratch = mkdtempSync(path.join(tmpdir(), "loom-bump-version-test-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

const changelog = `# Changelog

Intro.

## Unreleased

Summary: First build.

### New
- Sign in.

### Fixed

## [0.0.9] - 2026-11-01

Summary: Old.
`;

test("the release renames Unreleased and starts a fresh one", () => {
	const next = releaseChangelog(changelog, "0.1.0", "2026-12-10");
	assert.match(
		next,
		/## Unreleased\n\n### New\n### Improved\n### Fixed\n### Known issues\n\n## \[0\.1\.0\] - 2026-12-10\n\nSummary: First build\./,
	);
	assert.equal(next.match(/^## Unreleased$/gm).length, 1);
	assert.deepEqual(extractVersionSection(next, "0.1.0").new, ["Sign in."]);
	assert.match(next, /## \[0\.0\.9\] - 2026-11-01/);
});

test("the release refuses a duplicate version, a missing Unreleased and a bad date", () => {
	const released = releaseChangelog(changelog, "0.1.0", "2026-12-10");
	assert.throws(
		() => releaseChangelog(released, "0.1.0", "2026-12-11"),
		/already has a \[0\.1\.0\] section/,
	);
	assert.throws(
		() => releaseChangelog("# Changelog\n", "0.1.0", "2026-12-10"),
		/## Unreleased/,
	);
	assert.throws(
		() => releaseChangelog(changelog, "0.1.0", "10/12/2026"),
		/YYYY-MM-DD/,
	);
});

function fixture() {
	const root = mkdtempSync(path.join(scratch, "repo-"));
	const files = {
		"apps/desktop-gpui/Cargo.toml": `[workspace]\nmembers = ["."]\n\n[package]\nname = "cap-desktop-gpui"\nversion = "0.6.3"\n\n[dependencies]\nserde = { version = "1.0.0" }\n`,
		"apps/cli/Cargo.toml": `[package]\nname = "cap"\nversion = "0.6.3"\nedition = "2024"\n`,
		"Cargo.lock": `version = 4\n\n[[package]]\nname = "cap"\nversion = "0.6.3"\n\n[[package]]\nname = "cap-audio"\nversion = "0.6.3"\n`,
		"apps/desktop-gpui/Cargo.lock": `version = 4\n\n[[package]]\nname = "cap-desktop-gpui"\nversion = "0.6.3"\n\n[[package]]\nname = "cap-glass"\nversion = "0.6.3"\n`,
		"CHANGELOG.md": changelog,
	};
	for (const [relative, content] of Object.entries(files)) {
		const file = path.join(root, relative);
		mkdirSync(path.dirname(file), { recursive: true });
		writeFileSync(file, content);
	}
	return root;
}

const read = (root, relative) =>
	readFileSync(path.join(root, relative), "utf8");

test("bumps both manifests, both lockfiles and the changelog", () => {
	const root = fixture();
	const result = spawnSync(
		process.execPath,
		[script, "0.1.0", "--root", root, "--date", "2026-12-10"],
		{ encoding: "utf8" },
	);
	assert.equal(result.status, 0, result.stderr);
	assert.match(
		read(root, "apps/desktop-gpui/Cargo.toml"),
		/^version = "0\.1\.0"$/m,
	);
	assert.match(
		read(root, "apps/desktop-gpui/Cargo.toml"),
		/serde = \{ version = "1\.0\.0" \}/,
	);
	assert.match(read(root, "apps/cli/Cargo.toml"), /^version = "0\.1\.0"$/m);
	assert.match(read(root, "Cargo.lock"), /name = "cap"\nversion = "0\.1\.0"/);
	assert.match(
		read(root, "Cargo.lock"),
		/name = "cap-audio"\nversion = "0\.6\.3"/,
	);
	assert.match(
		read(root, "apps/desktop-gpui/Cargo.lock"),
		/name = "cap-desktop-gpui"\nversion = "0\.1\.0"/,
	);
	assert.match(
		read(root, "apps/desktop-gpui/Cargo.lock"),
		/name = "cap-glass"\nversion = "0\.6\.3"/,
	);
	assert.match(read(root, "CHANGELOG.md"), /## \[0\.1\.0\] - 2026-12-10/);
	assert.match(result.stdout, /0\.6\.3 -> 0\.1\.0/);
});

test("--skip-changelog changes only the versions", () => {
	const root = fixture();
	const result = spawnSync(
		process.execPath,
		[script, "0.1.0", "--root", root, "--skip-changelog"],
		{ encoding: "utf8" },
	);
	assert.equal(result.status, 0, result.stderr);
	assert.match(
		read(root, "apps/desktop-gpui/Cargo.toml"),
		/^version = "0\.1\.0"$/m,
	);
	assert.equal(read(root, "CHANGELOG.md"), changelog);
});

test("an invalid version changes nothing", () => {
	const root = fixture();
	const result = spawnSync(process.execPath, [script, "0.1", "--root", root], {
		encoding: "utf8",
	});
	assert.equal(result.status, 1);
	assert.match(result.stderr, /Invalid version/);
	assert.match(
		read(root, "apps/desktop-gpui/Cargo.toml"),
		/^version = "0\.6\.3"$/m,
	);
});

test("a changelog problem changes nothing", () => {
	const root = fixture();
	writeFileSync(path.join(root, "CHANGELOG.md"), "# Changelog\n");
	const result = spawnSync(
		process.execPath,
		[script, "0.1.0", "--root", root, "--date", "2026-12-10"],
		{ encoding: "utf8" },
	);
	assert.equal(result.status, 1);
	assert.match(
		read(root, "apps/desktop-gpui/Cargo.toml"),
		/^version = "0\.6\.3"$/m,
	);
	assert.match(read(root, "Cargo.lock"), /name = "cap"\nversion = "0\.6\.3"/);
});
