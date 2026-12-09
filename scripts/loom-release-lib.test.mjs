import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { inflateRawSync } from "node:zlib";
import {
	checkReleaseServerUrl,
	compareVersions,
	DEFAULT_REPO,
	desktopManifestVersion,
	lockfilePackageVersion,
	packageVersion,
	parseArgs,
	parseEnvFile,
	RELEASE_FILE_KEYS,
	readZipEntries,
	releaseFileList,
	releaseFiles,
	releaseTitle,
	replaceLockfilePackageVersion,
	replacePackageVersion,
	sha256File,
	versionFromTag,
	writeZip,
} from "./loom-release-lib.mjs";

const scratch = mkdtempSync(path.join(tmpdir(), "loom-release-lib-test-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

test("tags must look exactly like loom-vX.Y.Z", () => {
	assert.equal(versionFromTag("loom-v1.2.0"), "1.2.0");
	assert.equal(versionFromTag("loom-v0.1.0"), "0.1.0");
	assert.equal(versionFromTag("loom-v10.20.30"), "10.20.30");
	for (const bad of [
		"loom-v1.2",
		"loom-v1.2.0-beta",
		"loom-v01.2.0",
		"v1.2.0",
		"cap-v0.6.3",
		"loom-v1.2.0\n",
		"",
		undefined,
	]) {
		assert.throws(() => versionFromTag(bad), /must look like loom-v1\.2\.0/);
	}
});

test("versions compare numerically", () => {
	assert.equal(compareVersions("1.2.0", "1.10.0"), -1);
	assert.equal(compareVersions("2.0.0", "1.99.99"), 1);
	assert.equal(compareVersions("0.1.0", "0.1.0"), 0);
});

test("release file names follow the 07 standard", () => {
	const files = releaseFiles("1.2.0");
	assert.deepEqual(files, {
		macAppleSiliconDmg: "Cosmoxyn-Loom-1.2.0-mac-apple-silicon.dmg",
		macIntelDmg: "Cosmoxyn-Loom-1.2.0-mac-intel.dmg",
		windowsSetup: "Cosmoxyn-Loom-1.2.0-windows-x64-setup.exe",
		macAppleSiliconZip: "Cosmoxyn-Loom-1.2.0-mac-apple-silicon.zip",
		macIntelZip: "Cosmoxyn-Loom-1.2.0-mac-intel.zip",
		windowsZip: "Cosmoxyn-Loom-1.2.0-windows-x64.zip",
		allPlatformsZip: "Cosmoxyn-Loom-1.2.0-all-platforms.zip",
		checksums: "SHA256SUMS.txt",
	});
	assert.deepEqual(Object.keys(files), RELEASE_FILE_KEYS);
	assert.equal(releaseFileList("1.2.0").length, 8);
	assert.equal(releaseTitle("1.2.0"), "Cosmoxyn Loom 1.2.0");
	assert.throws(() => releaseFiles("1.2"), /Invalid version/);
	assert.equal(DEFAULT_REPO, "priya-p-tech/cosmoxyn-loom");
});

test("package versions are read and replaced only in [package]", () => {
	const manifest = `[workspace]\nmembers = ["."]\n\n[package]\nname = "x"\nversion = "0.6.3"\n\n[dependencies]\nfoo = { version = "1.0.0" }\n`;
	assert.equal(packageVersion(manifest), "0.6.3");
	const next = replacePackageVersion(manifest, "0.1.0");
	assert.equal(packageVersion(next), "0.1.0");
	assert.match(next, /foo = \{ version = "1\.0\.0" \}/);
	assert.throws(() => packageVersion("[dependencies]\n"), /\[package\]/);
	assert.throws(
		() => replacePackageVersion("[package]\nname = 'x'\n", "1.0.0"),
		/version/,
	);
});

test("the desktop manifest version is readable", () => {
	assert.match(desktopManifestVersion(), /^\d+\.\d+\.\d+$/);
});

test("lockfile versions are read and replaced for one local package", () => {
	const lock = `[[package]]\nname = "cap"\nversion = "0.6.3"\ndependencies = [\n "serde",\n]\n\n[[package]]\nname = "cap-audio"\nversion = "0.6.3"\n\n[[package]]\nname = "serde"\nversion = "1.0.0"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\n`;
	assert.equal(lockfilePackageVersion(lock, "cap"), "0.6.3");
	assert.equal(lockfilePackageVersion(lock, "missing"), null);
	const next = replaceLockfilePackageVersion(lock, "cap", "0.1.0");
	assert.equal(lockfilePackageVersion(next, "cap"), "0.1.0");
	assert.equal(lockfilePackageVersion(next, "cap-audio"), "0.6.3");
	assert.throws(
		() => replaceLockfilePackageVersion(lock, "missing", "0.1.0"),
		/missing/,
	);
});

test("argument parsing keeps flags and values", () => {
	assert.deepEqual(
		parseArgs(["mac", "--version", "1.0.0", "--check", "--out=dist"]),
		{
			positional: ["mac"],
			options: { version: "1.0.0", check: true, out: "dist" },
		},
	);
	assert.throws(
		() => parseArgs(["--version"], { values: ["version"] }),
		/--version needs a value/,
	);
});

test("sha256 of a file matches shasum", () => {
	const file = path.join(scratch, "hash.txt");
	writeFileSync(file, "hello\n");
	assert.equal(
		sha256File(file),
		"5891b5b522d5df086d0ff0b110fbd9d21bb4fc7163af34d08286a2e846f6be03",
	);
});

test("zips written in Node can be listed and extracted by unzip", () => {
	const a = path.join(scratch, "a.txt");
	const b = path.join(scratch, "b.bin");
	writeFileSync(a, "alpha ".repeat(1000));
	writeFileSync(b, Buffer.from([0, 1, 2, 3, 255]));
	const zip = path.join(scratch, "out.zip");
	writeZip(zip, [
		{ name: "a.txt", path: a },
		{ name: "folder/b.bin", path: b },
	]);
	const entries = readZipEntries(zip);
	assert.deepEqual(
		entries.map((entry) => entry.name),
		["a.txt", "folder/b.bin"],
	);
	const raw = readFileSync(zip);
	const first = entries[0];
	const data =
		first.method === 8
			? inflateRawSync(
					raw.subarray(
						first.dataOffset,
						first.dataOffset + first.compressedSize,
					),
				)
			: raw.subarray(first.dataOffset, first.dataOffset + first.compressedSize);
	assert.equal(data.toString(), "alpha ".repeat(1000));
	const listing = spawnSync("unzip", ["-l", zip], { encoding: "utf8" });
	if (listing.error) return;
	assert.equal(listing.status, 0, listing.stderr);
	assert.match(listing.stdout, /folder\/b\.bin/);
	const check = spawnSync("unzip", ["-t", zip], { encoding: "utf8" });
	assert.equal(check.status, 0, check.stdout);
	const extracted = spawnSync("unzip", ["-p", zip, "folder/b.bin"]);
	assert.deepEqual([...extracted.stdout], [0, 1, 2, 3, 255]);
});

test("zips refuse duplicate or unsafe entry names", () => {
	const a = path.join(scratch, "dup.txt");
	writeFileSync(a, "x");
	assert.throws(
		() =>
			writeZip(path.join(scratch, "dup.zip"), [
				{ name: "x.txt", path: a },
				{ name: "x.txt", path: a },
			]),
		/Duplicate/,
	);
	assert.throws(
		() =>
			writeZip(path.join(scratch, "unsafe.zip"), [
				{ name: "../x.txt", path: a },
			]),
		/Unsafe/,
	);
});

test("a release server URL must be a public https origin", () => {
	for (const good of [
		"https://loom.example.com",
		"https://loom.onrender.com",
		"https://loom.example.com:8443",
		"https://xn--lm-fka.example",
	])
		assert.equal(checkReleaseServerUrl(good), null, good);
	for (const bad of [
		"",
		undefined,
		"http://loom.example.com",
		"http://localhost:8080",
		"https://localhost:8080",
		"https://LOCALHOST",
		"https://app.localhost",
		"https://127.0.0.1",
		"https://127.10.0.3:9000",
		"https://0.0.0.0",
		"https://[::1]:8080",
		"https://[::]",
		"https://[::ffff:127.0.0.1]",
		"https://x.com/",
		"https://x.com/api",
		"https://x.com?x=1",
		"https://x.com#top",
		"https://user:pass@x.com",
		"https://x.com ",
		" https://x.com",
		"HTTPS://x.com",
		"https://",
		"https://x.com # prod",
	])
		assert.notEqual(checkReleaseServerUrl(bad), null, String(bad));
	assert.match(checkReleaseServerUrl("http://loom.example.com"), /https:\/\//);
	assert.match(
		checkReleaseServerUrl("https://localhost:8080"),
		/this computer/,
	);
	assert.match(checkReleaseServerUrl(""), /not set/);
});

function bashEnv(file, names) {
	const result = spawnSync(
		"bash",
		[
			"-c",
			'set -a; . "$0"; shift; for n in "$@"; do eval "v=\\"\\$$n\\""; printf "%s=%s\\0" "$n" "$v"; done',
			file,
			"--",
			...names,
		],
		{ encoding: "utf8", env: { PATH: process.env.PATH } },
	);
	assert.equal(result.status, 0, result.stderr);
	return Object.fromEntries(
		result.stdout
			.split("\0")
			.filter(Boolean)
			.map((pair) => [
				pair.slice(0, pair.indexOf("=")),
				pair.slice(pair.indexOf("=") + 1),
			]),
	);
}

test("env file parsing matches bash for comments, quotes and export", () => {
	const text = [
		"# Cosmoxyn Loom build settings",
		"",
		"A=x # c",
		"export B=y",
		'C="z # not comment"',
		"D='q'",
		"   E=indented",
		"F=",
		"G=a#b",
		"H=#hash",
		'I="dq \\" \\\\ \\$ end"',
		"J='single $HOME `x` \\n'",
		"K=mixed'part one'\"part two\"tail",
		"L=esc\\ aped",
		"M=https://loom.example.com\t# tab comment",
		"export\tN=tabbed",
		"O=\"a 'b' c\"",
		"P=client-abc_DEF-123.apps",
		"A=last-one-wins",
		"",
	].join("\n");
	const file = path.join(scratch, "env-parity");
	writeFileSync(file, text);
	const parsed = parseEnvFile(text);
	assert.deepEqual(parsed, bashEnv(file, Object.keys(parsed)));
	assert.equal(parsed.A, "last-one-wins");
	assert.equal(parsed.C, "z # not comment");
	assert.equal(parsed.M, "https://loom.example.com");
	assert.deepEqual(Object.keys(parsed), [
		"A",
		"B",
		"C",
		"D",
		"E",
		"F",
		"G",
		"H",
		"I",
		"J",
		"K",
		"L",
		"M",
		"N",
		"O",
		"P",
	]);
});

test("env file lines that bash would read differently are refused without echoing values", () => {
	const cases = [
		["A = x", /line 1 is not NAME=value/],
		["export", /line 1 is not NAME=value/],
		["1A=x", /line 1 is not NAME=value/],
		["A=x y", /line 1 has text after the value/],
		['A="unterminated', /line 1 has an unterminated quote/],
		["A='unterminated", /line 1 has an unterminated quote/],
		["A=$HOME/x", /line 1 uses \$ or a backtick/],
		['A="$SECRET_PART"', /line 1 uses \$ or a backtick/],
		['A="pre$(whoami)"', /line 1 uses \$ or a backtick/],
		["A=`whoami`", /line 1 uses \$ or a backtick/],
		["A=~/secret", /line 1 starts with ~/],
		["A=x;B=y", /line 1 uses a shell operator/],
		["A=x|y", /line 1 uses a shell operator/],
		["A=trailing\\", /line 1 ends with a backslash/],
		["ok=1\nA=$x", /line 2 uses/],
	];
	for (const [text, pattern] of cases) {
		assert.throws(() => parseEnvFile(text), pattern, text);
		try {
			parseEnvFile(text);
		} catch (error) {
			assert.doesNotMatch(error.message, /SECRET_PART|whoami|secret/);
		}
	}
});

test("env files written on Windows with CRLF line ends parse the same", () => {
	assert.deepEqual(parseEnvFile("A=1\r\nB='two'\r\n# c\r\n"), {
		A: "1",
		B: "two",
	});
});
