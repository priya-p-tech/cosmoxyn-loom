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
	checkNotes,
	extractVersionSection,
	previousTag,
	releaseBodyProblems,
	renderFromBody,
	renderNotes,
} from "./loom-release-notes.mjs";

const script = fileURLToPath(
	new URL("./loom-release-notes.mjs", import.meta.url),
);
const scratch = mkdtempSync(path.join(tmpdir(), "loom-release-notes-test-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

const changelog = `# Changelog

Intro text.

## Unreleased

### New
### Improved
### Fixed
### Known issues

## [1.2.0] - 2026-12-20

Summary: Comments now jump to the right moment.

### Highlights
- **Timestamp comments.** Click a comment to jump to that moment.

### New
- Reply to a comment.
- Edit your own comment
  within five minutes.

### Improved
### Fixed
- Copy link works after a restart.

### Known issues

## [1.1.0] - 2026-12-01

Summary: Older release.

### New
- Something old.
`;

test("extracts a dated version section", () => {
	const section = extractVersionSection(changelog, "1.2.0");
	assert.deepEqual(section, {
		version: "1.2.0",
		date: "2026-12-20",
		summary: "Comments now jump to the right moment.",
		highlights: [
			"**Timestamp comments.** Click a comment to jump to that moment.",
		],
		new: ["Reply to a comment.", "Edit your own comment within five minutes."],
		improved: [],
		fixed: ["Copy link works after a restart."],
		knownIssues: [],
	});
});

test("refuses missing, undated or malformed sections", () => {
	assert.throws(
		() => extractVersionSection(changelog, "9.9.9"),
		/No "## \[9\.9\.9\] - YYYY-MM-DD" section/,
	);
	assert.throws(
		() =>
			extractVersionSection(
				"## [1.0.0] - 2026-12-DD\n\nSummary: x.\n",
				"1.0.0",
			),
		/No "## \[1\.0\.0\] - YYYY-MM-DD" section/,
	);
	assert.throws(
		() =>
			extractVersionSection(
				"## [1.0.0] - 2026-12-01\n\n### New\n- a\n",
				"1.0.0",
			),
		/Summary:/,
	);
	assert.throws(
		() =>
			extractVersionSection(
				"## [1.0.0] - 2026-12-01\n\nSummary: x.\n\n### Changes\n- a\n",
				"1.0.0",
			),
		/Unknown heading "### Changes"/,
	);
	assert.throws(
		() =>
			extractVersionSection(
				"## [1.0.0] - 2026-12-01\n\nSummary: x.\n\n### New\nloose text\n",
				"1.0.0",
			),
		/Unexpected line/,
	);
	assert.throws(
		() =>
			extractVersionSection(
				"## [1.0.0] - 2026-02-30\n\nSummary: x.\n",
				"1.0.0",
			),
		/not a real date/,
	);
});

test("finds the previous loom tag", () => {
	assert.equal(
		previousTag(
			[
				"loom-v1.1.0",
				"loom-v1.2.0",
				"loom-v1.10.0",
				"cap-v0.6.3",
				"loom-v0.9.0",
			],
			"1.2.0",
		),
		"loom-v1.1.0",
	);
	assert.equal(previousTag(["loom-v1.2.0"], "1.2.0"), null);
	assert.equal(previousTag([], "0.1.0"), null);
});

test("renders the 07 template in order", () => {
	const notes = renderNotes({
		section: extractVersionSection(changelog, "1.2.0"),
		repo: "acme/loom",
		tag: "loom-v1.2.0",
		previous: "loom-v1.1.0",
	});
	const headings = notes.match(/^#{1,2} .+$/gm);
	assert.deepEqual(headings, [
		"# Cosmoxyn Loom 1.2.0",
		"## Highlights",
		"## New",
		"## Improved",
		"## Fixed",
		"## Known issues",
		"## Download",
		"## Install or update",
		"## First-time setup",
		"## How sharing works",
		"## Checksums",
	]);
	assert.match(notes, /^# Cosmoxyn Loom 1\.2\.0\n\nComments now jump/);
	assert.match(notes, /## Improved\n- None\.\n/);
	assert.match(notes, /## Known issues\n- None\.\n/);
	assert.match(
		notes,
		/\| Mac with Apple Silicon \(M1–M4\) \| Cosmoxyn-Loom-1\.2\.0-mac-apple-silicon\.dmg \|/,
	);
	assert.match(
		notes,
		/\| Mac with Intel \| Cosmoxyn-Loom-1\.2\.0-mac-intel\.dmg \|/,
	);
	assert.match(
		notes,
		/\| Windows 10 or 11 \(64-bit\) \| Cosmoxyn-Loom-1\.2\.0-windows-x64-setup\.exe \|/,
	);
	assert.match(
		notes,
		/\| Windows, installer in a zip with the install steps \| Cosmoxyn-Loom-1\.2\.0-windows-x64\.zip \|/,
	);
	assert.match(
		notes,
		/\| Everything in one file \| Cosmoxyn-Loom-1\.2\.0-all-platforms\.zip \|/,
	);
	assert.match(notes, /Not sure which Mac you have\?/);
	assert.match(notes, /click\nOpen Anyway\./);
	assert.match(notes, /More info,\nthen Run anyway\./);
	assert.match(
		notes,
		/\*\*Full changelog:\*\* https:\/\/github\.com\/acme\/loom\/compare\/loom-v1\.1\.0\.\.\.loom-v1\.2\.0/,
	);
	assert.match(
		notes,
		/\*\*Source code:\*\* https:\/\/github\.com\/acme\/loom\/tree\/loom-v1\.2\.0 \(AGPL-3\.0\)/,
	);
	assert.deepEqual(checkNotes(notes), []);
});

test("omits Highlights when there are none and marks the first release", () => {
	const notes = renderNotes({
		section: extractVersionSection(changelog, "1.1.0"),
		repo: "acme/loom",
		tag: "loom-v1.1.0",
		previous: null,
	});
	assert.doesNotMatch(notes, /## Highlights/);
	assert.match(notes, /## Fixed\n- None\.\n/);
	assert.match(notes, /\*\*Full changelog:\*\* first release/);
});

test("check flags placeholders in the changelog text", () => {
	for (const bad of ["TODO", "TBD", "XXX", "<placeholder>", "<feature name>"]) {
		const text = changelog.replace("Reply to a comment.", `Reply ${bad}.`);
		const notes = renderNotes({
			section: extractVersionSection(text, "1.2.0"),
			repo: "acme/loom",
			tag: "loom-v1.2.0",
			previous: null,
		});
		assert.ok(checkNotes(notes).length > 0, bad);
	}
});

test("CLI writes notes and --check fails on a bad changelog", () => {
	const good = path.join(scratch, "CHANGELOG.md");
	writeFileSync(good, changelog);
	const out = path.join(scratch, "notes.md");
	const ok = spawnSync(
		process.execPath,
		[
			script,
			"--version",
			"1.2.0",
			"--changelog",
			good,
			"--repo",
			"acme/loom",
			"--previous",
			"loom-v1.1.0",
			"--out",
			out,
		],
		{ encoding: "utf8" },
	);
	assert.equal(ok.status, 0, ok.stderr);
	assert.match(readFileSync(out, "utf8"), /^# Cosmoxyn Loom 1\.2\.0/);

	const checked = spawnSync(
		process.execPath,
		[script, "--version", "1.2.0", "--changelog", good, "--check"],
		{ encoding: "utf8" },
	);
	assert.equal(checked.status, 0, checked.stderr);
	assert.match(checked.stdout, /Release notes for 1\.2\.0 are ready/);

	const bad = path.join(scratch, "BAD.md");
	writeFileSync(bad, changelog.replace("Reply to a comment.", "TODO"));
	const failed = spawnSync(
		process.execPath,
		[script, "--version", "1.2.0", "--changelog", bad, "--check"],
		{ encoding: "utf8" },
	);
	assert.equal(failed.status, 1);
	assert.match(failed.stderr, /placeholder/i);

	const missing = spawnSync(
		process.execPath,
		[script, "--version", "3.0.0", "--changelog", good, "--check"],
		{ encoding: "utf8" },
	);
	assert.equal(missing.status, 1);
	assert.match(missing.stderr, /No "## \[3\.0\.0\]/);
});

test("the repo CHANGELOG parses for every dated version", () => {
	const text = readFileSync(
		new URL("../CHANGELOG.md", import.meta.url),
		"utf8",
	);
	assert.match(text, /^## Unreleased$/m);
	for (const match of text.matchAll(/^## \[(\d+\.\d+\.\d+)\] - /gm)) {
		const notes = renderNotes({
			section: extractVersionSection(text, match[1]),
			repo: "acme/loom",
			tag: `loom-v${match[1]}`,
			previous: null,
		});
		assert.deepEqual(checkNotes(notes), []);
	}
});

function notesWith(line) {
	const text = changelog.replace("Copy link works after a restart.", line);
	return renderNotes({
		section: extractVersionSection(text, "1.2.0"),
		repo: "acme/loom",
		tag: "loom-v1.2.0",
		previous: null,
	});
}

test("placeholder check ignores words that merely contain TODO/TBD", () => {
	for (const fine of [
		"Links to Mastodon profiles open in the browser.",
		"Photodocument uploads keep their names.",
		"Press <kbd>Cmd</kbd>+<kbd>R</kbd> to record.",
		"Line breaks<br>and <enter> in titles are kept.",
		"The todo list app link previews correctly.",
		"Sizes XXXL are not affected.",
		'<a href="https://example.com">Docs</a> link fixed.',
	])
		assert.deepEqual(checkNotes(notesWith(fine)), [], fine);
});

test("placeholder check still flags real placeholders", () => {
	for (const [bad, found] of [
		["TODO write this", "TODO"],
		["- TBD", "TBD"],
		["Fix XXX later.", "XXX"],
		["FIXME: describe", "FIXME"],
		["<describe the fix>", "<describe the fix>"],
		["<Feature name> now works.", "<Feature name>"],
		["<placeholder>", "<placeholder>"],
		["<PLACEHOLDER>", "<PLACEHOLDER>"],
		["Done (TODO).", "TODO"],
	]) {
		const problems = checkNotes(notesWith(bad));
		assert.deepEqual(
			problems,
			[`Placeholder "${found}" in the release notes`],
			bad,
		);
	}
});

test("the notes open with the demo GIF from the loom branch, after the summary", () => {
	const notes = renderNotes({
		section: extractVersionSection(changelog, "1.2.0"),
		repo: "acme/loom",
		tag: "loom-v1.2.0",
		previous: null,
	});
	assert.match(
		notes,
		/^# Cosmoxyn Loom 1\.2\.0\n\nComments now jump to the right moment\.\n\n!\[Cosmoxyn Loom demo\]\(https:\/\/raw\.githubusercontent\.com\/acme\/loom\/loom\/docs\/assets\/hero\.gif\)\n\n## Highlights/,
	);
	assert.deepEqual(checkNotes(notes), []);
});

test("install, first-time setup and sharing are spelled out for Mac and Windows", () => {
	const notes = renderNotes({
		section: extractVersionSection(changelog, "1.2.0"),
		repo: "acme/loom",
		tag: "loom-v1.2.0",
		previous: null,
	});
	const section = (heading) => {
		const start = notes.indexOf(`\n## ${heading}\n`);
		assert.notEqual(start, -1, heading);
		const end = notes.indexOf("\n## ", start + 1);
		return notes.slice(start, end === -1 ? undefined : end);
	};
	const install = section("Install or update");
	assert.match(install, /\*\*Mac:\*\*/);
	assert.match(install, /not notarized/);
	assert.match(install, /System Settings › Privacy & Security/);
	assert.match(install, /Open Anyway/);
	assert.match(install, /\*\*Windows:\*\*/);
	assert.match(install, /SmartScreen/);
	assert.match(install, /More info/);
	assert.match(install, /Run anyway/);
	assert.match(install, /\*\*Updating:\*\*/);
	const setup = section("First-time setup");
	assert.match(setup, /company Google account/);
	assert.match(setup, /YouTube channel/);
	assert.match(setup, /Connect YouTube/);
	assert.ok(
		setup.indexOf("Sign in") < setup.indexOf("YouTube channel") &&
			setup.indexOf("YouTube channel") < setup.indexOf("Connect YouTube"),
		"sign in, create a channel, then connect",
	);
	const sharing = section("How sharing works");
	assert.match(sharing, /Unlisted/);
	assert.match(sharing, /watch link/);
	for (const shot of ["watch", "home", "team"])
		assert.match(
			sharing,
			new RegExp(
				`!\\[[^\\]]+\\]\\(https://raw\\.githubusercontent\\.com/acme/loom/loom/docs/assets/screenshots/${shot}\\.png\\)`,
			),
			shot,
		);
	const checksums = section("Checksums");
	assert.match(checksums, /shasum -a 256/);
	assert.match(checksums, /certutil -hashfile/);
	assert.match(checksums, /\*\*Source code:\*\*/);
});

const productBody = `# Cosmoxyn Loom 1.2.0

Record your screen, click Share, paste the link.

![Demo](https://raw.githubusercontent.com/acme/loom/loom/docs/assets/hero.gif)

## What you get
- **Timestamp comments.** Click one to jump there. [Guide](https://github.com/acme/loom/blob/loom/INSTALL.md)
`;

test("a release body file is the main text; downloads, checksums and source are appended", () => {
	const notes = renderFromBody({
		body: productBody,
		version: "1.2.0",
		repo: "acme/loom",
		tag: "loom-v1.2.0",
	});
	assert.ok(notes.startsWith(productBody.trimEnd()), notes);
	const rest = notes.slice(productBody.trimEnd().length);
	assert.deepEqual(rest.match(/^#{1,2} .+$/gm), [
		"## Download",
		"## Checksums",
	]);
	for (const name of [
		"Cosmoxyn-Loom-1.2.0-mac-apple-silicon.dmg",
		"Cosmoxyn-Loom-1.2.0-mac-intel.dmg",
		"Cosmoxyn-Loom-1.2.0-windows-x64-setup.exe",
		"Cosmoxyn-Loom-1.2.0-windows-x64.zip",
		"Cosmoxyn-Loom-1.2.0-all-platforms.zip",
	])
		assert.match(
			rest,
			new RegExp(`\\| ${name.replaceAll(".", "\\.")} \\|`),
			name,
		);
	assert.match(rest, /Not sure which Mac you have\?/);
	assert.match(rest, /SHA256SUMS\.txt lists every file/);
	assert.match(
		rest,
		/\n\*\*Source code:\*\* https:\/\/github\.com\/acme\/loom\/tree\/loom-v1\.2\.0 \(AGPL-3\.0\)\n$/,
	);
	assert.doesNotMatch(notes, /## New|## Known issues/);
	assert.deepEqual(releaseBodyProblems(productBody, "1.2.0"), []);
	assert.deepEqual(checkNotes(notes), []);
});

test("a body without a title gets the standard one; a wrong title is refused", () => {
	const untitled = productBody.replace("# Cosmoxyn Loom 1.2.0\n\n", "");
	const notes = renderFromBody({
		body: untitled,
		version: "1.2.0",
		repo: "acme/loom",
		tag: "loom-v1.2.0",
	});
	assert.match(notes, /^# Cosmoxyn Loom 1\.2\.0\n\nRecord your screen/);
	assert.deepEqual(releaseBodyProblems(untitled, "1.2.0"), []);
	assert.deepEqual(
		releaseBodyProblems(
			productBody.replace("Loom 1.2.0", "Loom 1.1.0"),
			"1.2.0",
		),
		[
			'The release body title is "# Cosmoxyn Loom 1.1.0", expected "# Cosmoxyn Loom 1.2.0"',
		],
	);
});

test("the release body check refuses empty text, its own Download or Checksums and relative links", () => {
	assert.deepEqual(releaseBodyProblems("  \n", "1.2.0"), [
		"The release body is empty",
	]);
	assert.deepEqual(releaseBodyProblems("# Cosmoxyn Loom 1.2.0\n", "1.2.0"), [
		"The release body is empty",
	]);
	for (const heading of ["## Download", "## Checksums"])
		assert.deepEqual(
			releaseBodyProblems(`${productBody}\n${heading}\n- x\n`, "1.2.0"),
			[`The release body has its own "${heading}"; the script adds it`],
			heading,
		);
	for (const [line, url] of [
		[
			"![Home](../assets/screenshots/home.png)",
			"../assets/screenshots/home.png",
		],
		["See [install](INSTALL.md).", "INSTALL.md"],
		['<img src="docs/assets/hero.gif" alt="x">', "docs/assets/hero.gif"],
	])
		assert.deepEqual(
			releaseBodyProblems(`${productBody}\n${line}\n`, "1.2.0"),
			[
				`The release body links to "${url}"; use a full https:// URL (relative links break on the release page)`,
			],
			line,
		);
	assert.deepEqual(
		releaseBodyProblems(`${productBody}\nJump to [setup](#setup).\n`, "1.2.0"),
		[],
	);
});

function cliWith(files, args) {
	const dir = mkdtempSync(path.join(scratch, "body-"));
	const releases = path.join(dir, "releases");
	mkdirSync(releases);
	const changelogFile = path.join(dir, "CHANGELOG.md");
	writeFileSync(changelogFile, files.changelog ?? changelog);
	if (files.body !== undefined)
		writeFileSync(path.join(releases, "v1.2.0.md"), files.body);
	return spawnSync(
		process.execPath,
		[
			script,
			"--version",
			"1.2.0",
			"--changelog",
			changelogFile,
			"--releases-dir",
			releases,
			"--repo",
			"acme/loom",
			...args,
		],
		{ encoding: "utf8" },
	);
}

test("CLI uses docs/releases/v<version>.md when it exists and --check validates it", () => {
	const out = cliWith({ body: productBody }, []);
	assert.equal(out.status, 0, out.stderr);
	assert.ok(out.stdout.startsWith(productBody.trimEnd()));
	assert.match(out.stdout, /## Download\n/);
	assert.doesNotMatch(out.stdout, /## New/);
	const checked = cliWith({ body: productBody }, ["--check"]);
	assert.equal(checked.status, 0, checked.stderr);
	assert.match(
		checked.stdout,
		/Release notes for 1\.2\.0 are ready .*v1\.2\.0\.md/,
	);
	const placeholder = cliWith(
		{ body: productBody.replace("paste the link", "TODO") },
		["--check"],
	);
	assert.equal(placeholder.status, 1);
	assert.match(placeholder.stderr, /Placeholder "TODO"/);
	const relative = cliWith(
		{ body: `${productBody}\n![x](screenshots/x.png)\n` },
		["--check"],
	);
	assert.equal(relative.status, 1);
	assert.match(relative.stderr, /use a full https:\/\/ URL/);
	const undated = cliWith(
		{
			body: productBody,
			changelog: changelog.replace(
				"## [1.2.0] - 2026-12-20",
				"## Unreleased 2",
			),
		},
		["--check"],
	);
	assert.equal(undated.status, 1);
	assert.match(undated.stderr, /No "## \[1\.2\.0\] - YYYY-MM-DD" section/);
});

test("CLI falls back to the CHANGELOG section without a release body file", () => {
	const out = cliWith({}, []);
	assert.equal(out.status, 0, out.stderr);
	assert.match(out.stdout, /^# Cosmoxyn Loom 1\.2\.0\n\nComments now jump/);
	assert.match(out.stdout, /## New\n- Reply to a comment\./);
	const checked = cliWith({}, ["--check"]);
	assert.equal(checked.status, 0, checked.stderr);
	assert.match(checked.stdout, /from CHANGELOG\.md/);
});

test("Mac-only notes name only available downloads", () => {
	const notes = renderNotes({
		section: extractVersionSection(changelog, "1.2.0"),
		repo: "owner/repo",
		tag: "loom-v1.2.0",
		previous: null,
		macOnly: true,
	});
	assert.match(notes, /mac-apple-silicon\.dmg/);
	assert.match(notes, /mac-intel\.dmg/);
	assert.doesNotMatch(notes, /Windows|windows|all-platforms/);
});

test("Mac-only notes from a release body append only the Mac downloads", () => {
	const notes = renderFromBody({
		body: productBody,
		version: "1.2.0",
		repo: "acme/loom",
		tag: "loom-v1.2.0",
		macOnly: true,
	});
	const rest = notes.slice(productBody.trimEnd().length);
	assert.match(rest, /mac-apple-silicon\.dmg/);
	assert.match(rest, /mac-intel\.dmg/);
	assert.doesNotMatch(rest, /Windows|windows|all-platforms|certutil/);
	assert.deepEqual(checkNotes(notes), []);
	const cli = cliWith({ body: productBody }, ["--mac-only"]);
	assert.equal(cli.status, 0, cli.stderr);
	assert.doesNotMatch(
		cli.stdout.slice(productBody.trimEnd().length),
		/windows|all-platforms/i,
	);
});
