import { spawnSync } from "node:child_process";
import {
	appendFileSync,
	existsSync,
	readdirSync,
	readFileSync,
	statSync,
} from "node:fs";
import path from "node:path";
import {
	isMain,
	PRODUCT_NAME,
	parseArgs,
	requireOptions,
	runMain,
} from "./loom-release-lib.mjs";

const FORBIDDEN_BYTES = ["LOOM_TEST_YOUTUBE_API_BASE", "cdn.crabnebula.app"];
const CAP_SO = "https://cap.so";
const SECRET_PATTERNS = [
	{
		label: "a MongoDB URI with credentials",
		pattern: /mongodb(?:\+srv)?:\/\/[^\s:/@"'<>\0]+:[^\s/@"'<>\0]+@/,
	},
	{
		label: "a private key",
		pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----\r?\n[A-Za-z0-9+/=]{40}/,
	},
];
const EXACT_SECRET_ENV = ["GOOGLE_WEB_CLIENT_SECRET"];
const MIN_EXACT_SECRET_LENGTH = 12;

export function checkVersionOutput(stdout, version) {
	const line = stdout.trim();
	return line === `cap ${version}`
		? null
		: `cap-cli --version printed "${line}", expected "cap ${version}"`;
}

export function checkTargetsJson(stdout) {
	let parsed;
	try {
		parsed = JSON.parse(stdout);
	} catch {
		return [
			`cap-cli targets --json printed something that is not JSON: ${stdout.slice(0, 200)}`,
		];
	}
	return ["screens", "windows", "cameras"]
		.filter((key) => !Array.isArray(parsed?.[key]))
		.map((key) => `"${key}" is not an array`);
}

function countOccurrences(buffer, needle) {
	let count = 0;
	let index = buffer.indexOf(needle);
	while (index !== -1) {
		count += 1;
		index = buffer.indexOf(needle, index + needle.length);
	}
	return count;
}

export function scanBytes(buffer, env = {}) {
	const text = buffer.toString("latin1");
	const exact = EXACT_SECRET_ENV.filter((name) => {
		const value = env[name]?.trim();
		return (
			value !== undefined &&
			value.length >= MIN_EXACT_SECRET_LENGTH &&
			buffer.includes(value)
		);
	}).map((name) => `the ${name} value`);
	return {
		forbidden: [
			...FORBIDDEN_BYTES.filter((needle) => buffer.includes(needle)),
			...SECRET_PATTERNS.filter(({ pattern }) => pattern.test(text)).map(
				({ label }) => label,
			),
			...exact,
		],
		capSoCount: countOccurrences(buffer, CAP_SO),
	};
}

export function canRunArch(arch, { hostArch, rosetta }) {
	if (arch === "arm64") return hostArch === "arm64";
	return hostArch === "x64" || rosetta;
}

export function installDirCandidates(localAppData, productName) {
	return [
		path.join(localAppData, "Programs", productName),
		path.join(localAppData, productName),
	];
}

export function windowsSmokePlan({ candidates, exists }) {
	const existing = candidates.find(
		(dir) =>
			exists(path.join(dir, "cap-cli.exe")) ||
			exists(path.join(dir, "uninstall.exe")),
	);
	if (existing)
		return {
			error: `${PRODUCT_NAME} is already installed in ${existing}. The smoke test installs this build and then uninstalls it, which would remove that install. Uninstall it first (or use a clean Windows user), then reinstall the previous version for the upgrade check.`,
			uninstallAfter: false,
		};
	return { error: null, uninstallAfter: true };
}

function localAppDataDir() {
	const localAppData = process.env.LOCALAPPDATA;
	if (!localAppData) throw new Error("LOCALAPPDATA is not set");
	return localAppData;
}

function windowsPreflight() {
	const localAppData = localAppDataDir();
	const plan = windowsSmokePlan({
		candidates: installDirCandidates(localAppData, PRODUCT_NAME),
		exists: existsSync,
	});
	if (plan.error) throw new Error(plan.error);
	return plan;
}

function shippedBinaries(dir) {
	return readdirSync(dir)
		.map((name) => path.join(dir, name))
		.filter((file) => statSync(file).isFile())
		.filter(
			(file) => process.platform !== "win32" || /\.(exe|dll)$/i.test(file),
		);
}

function scanDirectory(dir) {
	const errors = [];
	const counts = [];
	for (const file of shippedBinaries(dir)) {
		const { forbidden, capSoCount } = scanBytes(
			readFileSync(file),
			process.env,
		);
		for (const needle of forbidden)
			errors.push(`${path.basename(file)} contains ${needle}`);
		counts.push({ name: path.basename(file), capSoCount });
	}
	return { errors, counts };
}

function runCli(cli, args) {
	const result = spawnSync(cli, args, { encoding: "utf8", timeout: 60_000 });
	if (result.error)
		return {
			error: `${path.basename(cli)} ${args.join(" ")}: ${result.error.message}`,
		};
	if (result.status !== 0)
		return {
			error: `${path.basename(cli)} ${args.join(" ")} exited ${result.status}: ${result.stderr.trim()}`,
		};
	return { stdout: result.stdout };
}

export function smokeCli(cli, version) {
	const errors = [];
	const versionRun = runCli(cli, ["--version"]);
	if (versionRun.error) errors.push(versionRun.error);
	else {
		const problem = checkVersionOutput(versionRun.stdout, version);
		if (problem) errors.push(problem);
		else console.log(versionRun.stdout.trim());
	}
	const targetsRun = runCli(cli, ["targets", "--json"]);
	if (targetsRun.error) errors.push(targetsRun.error);
	else errors.push(...checkTargetsJson(targetsRun.stdout));
	return errors;
}

function writeSummary(file, title, counts) {
	const lines = [
		`### ${title}`,
		"",
		"| Binary | `https://cap.so` occurrences |",
		"| --- | --- |",
		...counts.map(({ name, capSoCount }) => `| ${name} | ${capSoCount} |`),
		"",
	];
	if (file) appendFileSync(file, `${lines.join("\n")}\n`);
	else console.log(lines.join("\n"));
}

function rosettaAvailable() {
	return spawnSync("arch", ["-x86_64", "/usr/bin/true"]).status === 0;
}

function smokeMac(options, summary) {
	if (!["arm64", "x86_64"].includes(options.arch))
		throw new Error("--arch must be arm64 or x86_64");
	const cli = path.resolve(options.cli);
	if (!existsSync(cli)) throw new Error(`${cli} not found`);
	const scan = scanDirectory(options["scan-dir"] ?? path.dirname(cli));
	writeSummary(summary, `Bundled binaries (${options.arch})`, scan.counts);
	const errors = [...scan.errors];
	const runnable = canRunArch(options.arch, {
		hostArch: process.arch,
		rosetta:
			options.arch === "x86_64" && process.arch !== "x64" && rosettaAvailable(),
	});
	if (runnable) errors.push(...smokeCli(cli, options.version));
	else
		console.log(
			"::notice::Intel build is smoke-tested by hand on the Intel Mac before Publish",
		);
	return errors;
}

function smokeWindows(options, summary) {
	const installer = path.resolve(options["windows-installer"]);
	if (!existsSync(installer)) throw new Error(`${installer} not found`);
	const localAppData = localAppDataDir();
	const plan = windowsPreflight();
	const install = spawnSync(installer, ["/S"], { timeout: 600_000 });
	if (install.error || install.status !== 0)
		throw new Error(
			`Silent install failed: ${install.error?.message ?? `exit ${install.status}`}`,
		);
	const dir = installDirCandidates(localAppData, PRODUCT_NAME).find(
		(candidate) => existsSync(path.join(candidate, "cap-cli.exe")),
	);
	if (!dir)
		throw new Error(
			`cap-cli.exe not found after install under ${localAppData}`,
		);
	try {
		const scan = scanDirectory(dir);
		writeSummary(summary, "Installed binaries (Windows x64)", scan.counts);
		return [
			...scan.errors,
			...smokeCli(path.join(dir, "cap-cli.exe"), options.version),
		];
	} finally {
		const uninstaller = path.join(dir, "uninstall.exe");
		if (plan.uninstallAfter && existsSync(uninstaller))
			spawnSync(uninstaller, ["/S"], { timeout: 300_000 });
	}
}

export async function main(args) {
	const { options } = parseArgs(args, {
		flags: ["windows-preflight"],
		values: [
			"cli",
			"version",
			"arch",
			"windows-installer",
			"summary",
			"scan-dir",
		],
	});
	if (options["windows-preflight"]) {
		windowsPreflight();
		console.log(
			`No ${PRODUCT_NAME} install in ${localAppDataDir()}: the smoke test can install and uninstall`,
		);
		return 0;
	}
	requireOptions(options, ["version"]);
	const summary = options.summary ?? process.env.GITHUB_STEP_SUMMARY;
	let errors;
	if (options["windows-installer"]) errors = smokeWindows(options, summary);
	else {
		requireOptions(options, ["cli", "arch"]);
		errors = smokeMac(options, summary);
	}
	if (errors.length > 0) {
		for (const error of errors) console.error(`error: ${error}`);
		return 1;
	}
	console.log("Smoke test passed");
	return 0;
}

if (isMain(import.meta.url)) await runMain(main);
