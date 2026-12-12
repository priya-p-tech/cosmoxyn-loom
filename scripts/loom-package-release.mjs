import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
	assertVersion,
	FILE_PREFIX,
	isMain,
	parseArgs,
	releaseFileList,
	releaseFiles,
	requireOptions,
	runMain,
	sha256File,
	writeZip,
} from "./loom-release-lib.mjs";

const MAC_ARCHES = {
	"apple-silicon": { dmg: "macAppleSiliconDmg", zip: "macAppleSiliconZip" },
	intel: { dmg: "macIntelDmg", zip: "macIntelZip" },
};

const BUILD_KEYS = [
	"macAppleSiliconDmg",
	"macIntelDmg",
	"windowsSetup",
	"macAppleSiliconZip",
	"macIntelZip",
	"windowsZip",
];

export function formatChecksums(entries) {
	return entries.map(({ name, hash }) => `${hash}  ${name}\n`).join("");
}

export function parseChecksums(text) {
	return text
		.split(/\r?\n/)
		.map((line, index) => ({ line, index }))
		.filter(({ line }) => line.trim() !== "")
		.map(({ line, index }) => {
			const match = /^([0-9a-f]{64}) [ *](.+)$/.exec(line);
			if (!match)
				throw new Error(
					`SHA256SUMS.txt line ${index + 1} is not "<sha256>  <name>"`,
				);
			return { name: match[2], hash: match[1] };
		});
}

function isPlainName(name) {
	return (
		name !== "" &&
		name !== "." &&
		name !== ".." &&
		!name.includes("/") &&
		!name.includes("\\")
	);
}

const RELEASE_NAME = new RegExp(
	`^${FILE_PREFIX}-((?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*))-`,
);

export function releaseVersionIn(names) {
	const versions = [
		...new Set(
			names
				.map((name) => RELEASE_NAME.exec(name)?.[1])
				.filter((version) => version !== undefined),
		),
	].sort();
	if (versions.length === 1) return { version: versions[0] };
	if (versions.length === 0)
		return {
			error:
				"Cannot tell the release version from the file names; pass --version X.Y.Z",
		};
	return {
		error: `dist holds files for several versions (${versions.join(", ")}); pass --version X.Y.Z`,
	};
}

export function verifyChecksums(dist, version, macOnly = false) {
	const sums = path.join(dist, "SHA256SUMS.txt");
	if (!existsSync(sums)) return [`${sums} is missing`];
	let entries;
	try {
		entries = parseChecksums(readFileSync(sums, "utf8"));
	} catch (error) {
		return [error.message];
	}
	const problems = [];
	if (entries.length === 0) problems.push("SHA256SUMS.txt lists no files");
	const seen = new Set();
	for (const { name, hash } of entries) {
		if (!isPlainName(name)) {
			problems.push(`"${name}" in SHA256SUMS.txt is not a plain file name`);
			continue;
		}
		if (seen.has(name)) {
			problems.push(`${name} is listed twice in SHA256SUMS.txt`);
			continue;
		}
		seen.add(name);
		const file = path.join(dist, name);
		if (!existsSync(file)) problems.push(`${name} is listed but missing`);
		else if (sha256File(file) !== hash)
			problems.push(`${name} does not match its checksum`);
	}
	const found = version
		? { version }
		: releaseVersionIn([...readdirSync(dist), ...seen]);
	if (found.error) {
		problems.push(found.error);
		return problems;
	}
	const expected = releaseFileList(found.version, macOnly).filter(
		(name) => name !== "SHA256SUMS.txt",
	);
	for (const name of expected)
		if (!seen.has(name))
			problems.push(`${name} is not listed in SHA256SUMS.txt`);
	for (const name of seen)
		if (!expected.includes(name))
			problems.push(`${name} is not a release file for ${found.version}`);
	return problems;
}

function requireFile(file, label) {
	if (!file || !existsSync(file))
		throw new Error(`${label} not found: ${file}`);
	return path.resolve(file);
}

function exec(command, args) {
	const result = spawnSync(command, args, { encoding: "utf8" });
	if (result.error)
		throw new Error(`${command} could not run: ${result.error.message}`);
	if (result.status !== 0)
		throw new Error(
			`${command} ${args.join(" ")} failed (exit ${result.status}): ${`${result.stderr}${result.stdout}`.trim()}`,
		);
	return result.stdout;
}

export function packageMac({ version, arch, app, dmg, out }) {
	const keys = MAC_ARCHES[arch];
	if (!keys) throw new Error("--arch must be apple-silicon or intel");
	const files = releaseFiles(version);
	const appPath = requireFile(app, "App bundle");
	if (!statSync(appPath).isDirectory() || !appPath.endsWith(".app"))
		throw new Error(`${appPath} is not an .app bundle`);
	const dmgPath = requireFile(dmg, "Disk image");
	mkdirSync(out, { recursive: true });
	const dmgOut = path.join(out, files[keys.dmg]);
	const zipOut = path.join(out, files[keys.zip]);
	rmSync(zipOut, { force: true });
	const check = mkdtempSync(path.join(tmpdir(), "loom-ditto-check-"));
	try {
		copyFileSync(dmgPath, dmgOut);
		exec("ditto", ["-c", "-k", "--keepParent", appPath, zipOut]);
		exec("ditto", ["-x", "-k", zipOut, check]);
		exec("codesign", [
			"--verify",
			"--deep",
			"--strict",
			path.join(check, path.basename(appPath)),
		]);
	} catch (error) {
		rmSync(dmgOut, { force: true });
		rmSync(zipOut, { force: true });
		throw error;
	} finally {
		rmSync(check, { recursive: true, force: true });
	}
	console.log(
		`${files[keys.dmg]}\n${files[keys.zip]} (signature survives the zip)`,
	);
}

export function packageWindows({ version, installer, installTxt, out }) {
	const files = releaseFiles(version);
	const installerPath = requireFile(installer, "Installer");
	const installTxtPath = requireFile(installTxt, "INSTALL.txt");
	mkdirSync(out, { recursive: true });
	const setupOut = path.join(out, files.windowsSetup);
	copyFileSync(installerPath, setupOut);
	writeZip(path.join(out, files.windowsZip), [
		{ name: files.windowsSetup, path: setupOut },
		{ name: "INSTALL.txt", path: installTxtPath },
	]);
	console.log(`${files.windowsSetup}\n${files.windowsZip}`);
}

export function finalize({ version, dist, installMd, notes, macOnly = false }) {
	const files = releaseFiles(version);
	const installMdPath = requireFile(installMd, "INSTALL.md");
	const notesPath = requireFile(notes, "Release notes");
	const allowed = new Set(releaseFileList(version, macOnly));
	const buildKeys = macOnly
		? BUILD_KEYS.filter((key) => !key.startsWith("windows"))
		: BUILD_KEYS;
	if (path.dirname(notesPath) === path.resolve(dist))
		allowed.add(path.basename(notesPath));
	const present = readdirSync(dist);
	const unexpected = present.filter((name) => !allowed.has(name));
	if (unexpected.length > 0)
		throw new Error(`Unexpected file(s) in ${dist}: ${unexpected.join(", ")}`);
	const missing = buildKeys
		.map((key) => files[key])
		.filter((name) => !present.includes(name));
	if (missing.length > 0)
		throw new Error(`Missing ${missing.join(", ")} in ${dist}`);
	const empty = buildKeys
		.map((key) => files[key])
		.filter((name) => statSync(path.join(dist, name)).size === 0);
	if (empty.length > 0) throw new Error(`Empty file(s): ${empty.join(", ")}`);

	const sumsPath = path.join(dist, files.checksums);
	const allPath = path.join(dist, files.allPlatformsZip);
	rmSync(sumsPath, { force: true });
	rmSync(allPath, { force: true });
	const entries = buildKeys.map((key) => ({
		name: files[key],
		hash: sha256File(path.join(dist, files[key])),
	}));
	if (!macOnly) {
		const staging = mkdtempSync(path.join(tmpdir(), "loom-finalize-"));
		try {
			const innerSums = path.join(staging, files.checksums);
			writeFileSync(innerSums, formatChecksums(entries));
			writeZip(allPath, [
				{
					name: files.macAppleSiliconDmg,
					path: path.join(dist, files.macAppleSiliconDmg),
				},
				{ name: files.macIntelDmg, path: path.join(dist, files.macIntelDmg) },
				{ name: files.windowsSetup, path: path.join(dist, files.windowsSetup) },
				{ name: "INSTALL.md", path: installMdPath },
				{ name: "RELEASE_NOTES.md", path: notesPath },
				{ name: files.checksums, path: innerSums },
			]);
		} finally {
			rmSync(staging, { recursive: true, force: true });
		}
		entries.push({ name: files.allPlatformsZip, hash: sha256File(allPath) });
	}
	writeFileSync(sumsPath, formatChecksums(entries));
	for (const name of releaseFileList(version, macOnly)) {
		const size = statSync(path.join(dist, name)).size;
		console.log(`${name}  ${(size / 1024 / 1024).toFixed(1)} MB`);
	}
}

const USAGE = `Usage:
  node scripts/loom-package-release.mjs mac --version X.Y.Z --arch apple-silicon|intel --app <.app> --dmg <.dmg> --out dist
  node scripts/loom-package-release.mjs windows --version X.Y.Z --installer <setup.exe> --install-txt packaging/loom/INSTALL.txt --out dist
  node scripts/loom-package-release.mjs finalize --version X.Y.Z --dist dist --install-md INSTALL.md --notes dist/RELEASE_NOTES.md
  node scripts/loom-package-release.mjs verify --dist dist [--version X.Y.Z]`;

export async function main(args) {
	const { positional, options } = parseArgs(args, {
		flags: ["mac-only"],
		values: [
			"version",
			"arch",
			"app",
			"dmg",
			"out",
			"installer",
			"install-txt",
			"dist",
			"install-md",
			"notes",
		],
	});
	const command = positional[0];
	if (command === "verify") {
		requireOptions(options, ["dist"]);
		const version =
			options.version === undefined
				? undefined
				: assertVersion(options.version);
		const problems = verifyChecksums(
			options.dist,
			version,
			options["mac-only"],
		);
		if (problems.length > 0) throw new Error(problems.join("\n"));
		const count = parseChecksums(
			readFileSync(path.join(options.dist, "SHA256SUMS.txt"), "utf8"),
		).length;
		console.log(`${count} files match SHA256SUMS.txt`);
		return 0;
	}
	if (command === "mac") {
		requireOptions(options, ["version", "arch", "app", "dmg", "out"]);
		packageMac({ ...options, version: assertVersion(options.version) });
		return 0;
	}
	if (command === "windows") {
		requireOptions(options, ["version", "installer", "install-txt", "out"]);
		packageWindows({
			version: assertVersion(options.version),
			installer: options.installer,
			installTxt: options["install-txt"],
			out: options.out,
		});
		return 0;
	}
	if (command === "finalize") {
		requireOptions(options, ["version", "dist", "install-md", "notes"]);
		finalize({
			version: assertVersion(options.version),
			dist: options.dist,
			installMd: options["install-md"],
			notes: options.notes,
			macOnly: options["mac-only"],
		});
		return 0;
	}
	throw new Error(USAGE);
}

if (isMain(import.meta.url)) await runMain(main);
