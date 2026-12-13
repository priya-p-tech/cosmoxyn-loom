import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
	formatChecksums,
	parseChecksums,
	verifyChecksums,
} from "./loom-package-release.mjs";
import {
	readZipEntries,
	releaseFileList,
	releaseFiles,
	sha256File,
} from "./loom-release-lib.mjs";

const script = fileURLToPath(
	new URL("./loom-package-release.mjs", import.meta.url),
);
const scratch = mkdtempSync(path.join(tmpdir(), "loom-package-release-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

function run(args) {
	return spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
}

function dir(name) {
	const target = path.join(scratch, name);
	mkdirSync(target, { recursive: true });
	return target;
}

test("checksum lines use the shasum format and round-trip", () => {
	const text = formatChecksums([
		{ name: "a.dmg", hash: "a".repeat(64) },
		{ name: "b.exe", hash: "b".repeat(64) },
	]);
	assert.equal(text, `${"a".repeat(64)}  a.dmg\n${"b".repeat(64)}  b.exe\n`);
	assert.deepEqual(parseChecksums(text), [
		{ name: "a.dmg", hash: "a".repeat(64) },
		{ name: "b.exe", hash: "b".repeat(64) },
	]);
	assert.throws(() => parseChecksums("nothex  a.dmg\n"), /line 1/);
});

test("windows packaging renames the installer and zips it with INSTALL.txt", () => {
	const work = dir("windows");
	const installer = path.join(work, "Cosmoxyn Loom_0.6.3_x64-setup.exe");
	writeFileSync(installer, "MZ fake installer");
	const installTxt = path.join(work, "INSTALL.txt");
	writeFileSync(installTxt, "Run anyway\r\n");
	const out = path.join(work, "dist");
	const result = run([
		"windows",
		"--version",
		"1.2.0",
		"--installer",
		installer,
		"--install-txt",
		installTxt,
		"--out",
		out,
	]);
	assert.equal(result.status, 0, result.stderr);
	const files = releaseFiles("1.2.0");
	assert.deepEqual(
		readdirSync(out).sort(),
		[files.windowsSetup, files.windowsZip].sort(),
	);
	assert.equal(
		readFileSync(path.join(out, files.windowsSetup), "utf8"),
		"MZ fake installer",
	);
	assert.deepEqual(
		readZipEntries(path.join(out, files.windowsZip)).map((entry) => entry.name),
		[files.windowsSetup, "INSTALL.txt"],
	);
});

test("windows packaging refuses a missing installer", () => {
	const result = run([
		"windows",
		"--version",
		"1.2.0",
		"--installer",
		path.join(scratch, "nope.exe"),
		"--install-txt",
		path.join(scratch, "nope.txt"),
		"--out",
		path.join(scratch, "nope-dist"),
	]);
	assert.equal(result.status, 1);
	assert.match(result.stderr, /nope\.exe/);
});

function sixFiles(version, dist) {
	const files = releaseFiles(version);
	for (const key of [
		"macAppleSiliconDmg",
		"macIntelDmg",
		"windowsSetup",
		"macAppleSiliconZip",
		"macIntelZip",
		"windowsZip",
	]) {
		writeFileSync(path.join(dist, files[key]), `content of ${key}`);
	}
	return files;
}

function finalizeInputs(name) {
	const work = dir(name);
	const dist = dir(`${name}/dist`);
	const installMd = path.join(work, "INSTALL.md");
	writeFileSync(installMd, "# Install\n");
	const notes = path.join(dist, "RELEASE_NOTES.md");
	writeFileSync(notes, "# Cosmoxyn Loom 1.2.0\n");
	return { dist, installMd, notes };
}

test("finalize writes SHA256SUMS and the all-platforms zip", () => {
	const { dist, installMd, notes } = finalizeInputs("finalize");
	const files = sixFiles("1.2.0", dist);
	const result = run([
		"finalize",
		"--version",
		"1.2.0",
		"--dist",
		dist,
		"--install-md",
		installMd,
		"--notes",
		notes,
	]);
	assert.equal(result.status, 0, result.stderr);
	assert.deepEqual(
		readdirSync(dist).sort(),
		[...releaseFileList("1.2.0"), "RELEASE_NOTES.md"].sort(),
	);
	const sums = parseChecksums(
		readFileSync(path.join(dist, files.checksums), "utf8"),
	);
	assert.deepEqual(
		sums.map((line) => line.name),
		releaseFileList("1.2.0").slice(0, 7),
	);
	for (const line of sums)
		assert.equal(line.hash, sha256File(path.join(dist, line.name)));
	const entries = readZipEntries(path.join(dist, files.allPlatformsZip)).map(
		(entry) => entry.name,
	);
	assert.deepEqual(entries, [
		files.macAppleSiliconDmg,
		files.macIntelDmg,
		files.windowsSetup,
		"INSTALL.md",
		"RELEASE_NOTES.md",
		"SHA256SUMS.txt",
	]);
	const inner = spawnSync(
		"unzip",
		["-p", path.join(dist, files.allPlatformsZip), "SHA256SUMS.txt"],
		{ encoding: "utf8" },
	);
	if (!inner.error) {
		assert.equal(parseChecksums(inner.stdout).length, 6);
		assert.doesNotMatch(inner.stdout, /all-platforms/);
	}
	assert.deepEqual(verifyChecksums(dist), []);
	const verify = run(["verify", "--dist", dist]);
	assert.equal(verify.status, 0, verify.stderr);
	assert.match(verify.stdout, /7 files match SHA256SUMS\.txt/);
	writeFileSync(path.join(dist, files.macIntelDmg), "tampered");
	const tampered = run(["verify", "--dist", dist]);
	assert.equal(tampered.status, 1);
	assert.match(tampered.stderr, /mac-intel\.dmg does not match/);
});

test("finalize refuses missing and unexpected files", () => {
	const missing = finalizeInputs("finalize-missing");
	const files = sixFiles("1.2.0", missing.dist);
	rmSync(path.join(missing.dist, files.macIntelZip));
	const missingResult = run([
		"finalize",
		"--version",
		"1.2.0",
		"--dist",
		missing.dist,
		"--install-md",
		missing.installMd,
		"--notes",
		missing.notes,
	]);
	assert.equal(missingResult.status, 1);
	assert.match(missingResult.stderr, /Missing .*mac-intel\.zip/);
	assert.ok(!existsSync(path.join(missing.dist, "SHA256SUMS.txt")));

	const extra = finalizeInputs("finalize-extra");
	sixFiles("1.2.0", extra.dist);
	writeFileSync(path.join(extra.dist, "Cap_0.6.3_aarch64.dmg"), "x");
	const extraResult = run([
		"finalize",
		"--version",
		"1.2.0",
		"--dist",
		extra.dist,
		"--install-md",
		extra.installMd,
		"--notes",
		extra.notes,
	]);
	assert.equal(extraResult.status, 1);
	assert.match(
		extraResult.stderr,
		/Unexpected file\(s\) .*Cap_0\.6\.3_aarch64\.dmg/,
	);
});

test("unknown subcommands and arches are refused", () => {
	assert.equal(run(["publish"]).status, 1);
	const result = run([
		"mac",
		"--version",
		"1.2.0",
		"--arch",
		"arm",
		"--app",
		"x.app",
		"--dmg",
		"x.dmg",
		"--out",
		"dist",
	]);
	assert.equal(result.status, 1);
	assert.match(result.stderr, /--arch must be apple-silicon or intel/);
});

test(
	"mac packaging keeps the signature through ditto",
	{ skip: process.platform !== "darwin" && "needs macOS ditto and codesign" },
	() => {
		const work = dir("mac");
		const app = path.join(work, "Cosmoxyn Loom.app");
		mkdirSync(path.join(app, "Contents", "MacOS"), { recursive: true });
		writeFileSync(
			path.join(app, "Contents", "Info.plist"),
			`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>com.cosmoxyn.loom.test</string>
<key>CFBundleExecutable</key><string>CosmoxynLoom</string>
<key>CFBundlePackageType</key><string>APPL</string>
</dict></plist>
`,
		);
		copyFileSync(
			"/usr/bin/true",
			path.join(app, "Contents", "MacOS", "CosmoxynLoom"),
		);
		const sign = spawnSync("codesign", ["--force", "--sign", "-", app], {
			encoding: "utf8",
		});
		assert.equal(sign.status, 0, sign.stderr);
		const dmg = path.join(work, "Cosmoxyn Loom_1.2.0_aarch64.dmg");
		writeFileSync(dmg, "fake dmg");
		const out = path.join(work, "dist");
		const result = run([
			"mac",
			"--version",
			"1.2.0",
			"--arch",
			"apple-silicon",
			"--app",
			app,
			"--dmg",
			dmg,
			"--out",
			out,
		]);
		assert.equal(result.status, 0, result.stderr);
		const files = releaseFiles("1.2.0");
		assert.deepEqual(
			readdirSync(out).sort(),
			[files.macAppleSiliconDmg, files.macAppleSiliconZip].sort(),
		);
		assert.match(result.stdout, /signature survives the zip/);
		const names = readZipEntries(path.join(out, files.macAppleSiliconZip)).map(
			(entry) => entry.name,
		);
		assert.ok(names.some((name) => name.startsWith("Cosmoxyn Loom.app/")));
		assert.ok(
			names.includes("Cosmoxyn Loom.app/Contents/_CodeSignature/CodeResources"),
		);

		writeFileSync(
			path.join(app, "Contents", "MacOS", "CosmoxynLoom"),
			"broken",
		);
		const broken = run([
			"mac",
			"--version",
			"1.2.0",
			"--arch",
			"intel",
			"--app",
			app,
			"--dmg",
			dmg,
			"--out",
			path.join(work, "dist-broken"),
		]);
		assert.equal(broken.status, 1);
		assert.match(broken.stderr, /codesign/);
	},
);

function finalizedDist(name) {
	const { dist, installMd, notes } = finalizeInputs(name);
	sixFiles("1.2.0", dist);
	const result = run([
		"finalize",
		"--version",
		"1.2.0",
		"--dist",
		dist,
		"--install-md",
		installMd,
		"--notes",
		notes,
	]);
	assert.equal(result.status, 0, result.stderr);
	return dist;
}

test("verify fails when SHA256SUMS.txt is empty or omits a release file", () => {
	const dist = finalizedDist("verify-partial");
	const sums = path.join(dist, "SHA256SUMS.txt");
	const lines = readFileSync(sums, "utf8").split("\n").filter(Boolean);
	assert.deepEqual(verifyChecksums(dist, "1.2.0"), []);
	writeFileSync(sums, `${lines[0]}\n`);
	const partial = run(["verify", "--dist", dist, "--version", "1.2.0"]);
	assert.equal(partial.status, 1);
	assert.match(
		partial.stderr,
		/Cosmoxyn-Loom-1\.2\.0-mac-intel\.dmg is not listed in SHA256SUMS\.txt/,
	);
	assert.match(partial.stderr, /all-platforms\.zip is not listed/);
	const inferred = run(["verify", "--dist", dist]);
	assert.equal(inferred.status, 1);
	assert.match(inferred.stderr, /mac-intel\.dmg is not listed/);
	writeFileSync(sums, "");
	const empty = run(["verify", "--dist", dist, "--version", "1.2.0"]);
	assert.equal(empty.status, 1);
	assert.match(empty.stderr, /SHA256SUMS\.txt lists no files/);
});

test("verify refuses names that leave dist, duplicates and files of another release", () => {
	const dist = finalizedDist("verify-unsafe");
	const sums = path.join(dist, "SHA256SUMS.txt");
	const original = readFileSync(sums, "utf8");
	const outside = path.join(dist, "..", "outside.txt");
	writeFileSync(outside, "outside");
	const hash = sha256File(outside);
	for (const name of ["../outside.txt", "/etc/hosts", "sub/../x", "a\\b"]) {
		writeFileSync(sums, `${original}${hash}  ${name}\n`);
		const result = run(["verify", "--dist", dist, "--version", "1.2.0"]);
		assert.equal(result.status, 1, name);
		assert.match(result.stderr, /is not a plain file name/, name);
		assert.doesNotMatch(result.stderr, /does not match|is listed but missing/);
	}
	writeFileSync(sums, `${original}${original.split("\n")[0]}\n`);
	const twice = run(["verify", "--dist", dist, "--version", "1.2.0"]);
	assert.equal(twice.status, 1);
	assert.match(twice.stderr, /mac-apple-silicon\.dmg is listed twice/);
	writeFileSync(path.join(dist, "notes.txt"), "extra");
	writeFileSync(
		sums,
		`${original}${sha256File(path.join(dist, "notes.txt"))}  notes.txt\n`,
	);
	const extra = run(["verify", "--dist", dist, "--version", "1.2.0"]);
	assert.equal(extra.status, 1);
	assert.match(extra.stderr, /notes\.txt is not a release file for 1\.2\.0/);
	writeFileSync(sums, original);
	const wrongVersion = run(["verify", "--dist", dist, "--version", "1.3.0"]);
	assert.equal(wrongVersion.status, 1);
	assert.match(wrongVersion.stderr, /1\.3\.0-mac-intel\.dmg is not listed/);
});

test("verify needs a version it can trust", () => {
	const empty = dir("verify-no-version");
	writeFileSync(path.join(empty, "SHA256SUMS.txt"), "");
	const unknown = run(["verify", "--dist", empty]);
	assert.equal(unknown.status, 1);
	assert.match(unknown.stderr, /pass --version/);
	const mixed = dir("verify-mixed");
	writeFileSync(path.join(mixed, "Cosmoxyn-Loom-1.2.0-mac-intel.dmg"), "a");
	writeFileSync(path.join(mixed, "Cosmoxyn-Loom-1.1.0-mac-intel.dmg"), "b");
	writeFileSync(path.join(mixed, "SHA256SUMS.txt"), "");
	const several = run(["verify", "--dist", mixed]);
	assert.equal(several.status, 1);
	assert.match(several.stderr, /several versions \(1\.1\.0, 1\.2\.0\)/);
	assert.equal(run(["verify", "--dist", mixed, "--version", "1.2"]).status, 1);
});

test("Mac-only finalization checks exactly the four Mac files", () => {
	const { dist, installMd, notes } = finalizeInputs("mac-only");
	const files = releaseFiles("1.2.0");
	for (const name of releaseFileList("1.2.0", true).filter(
		(name) => name !== files.checksums,
	))
		writeFileSync(path.join(dist, name), `content ${name}`);
	const args = [
		"finalize",
		"--version",
		"1.2.0",
		"--dist",
		dist,
		"--install-md",
		installMd,
		"--notes",
		notes,
		"--mac-only",
	];
	assert.equal(run(args).status, 0);
	assert.deepEqual(verifyChecksums(dist, "1.2.0", true), []);
	assert.notDeepEqual(verifyChecksums(dist, "1.2.0"), []);
	writeFileSync(path.join(dist, files.macIntelDmg), "tampered");
	assert.match(
		verifyChecksums(dist, "1.2.0", true).join("\n"),
		/does not match/,
	);
});
