import { spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, readFileSync } from "node:fs";
import path from "node:path";
import {
	isMain,
	parseArgs,
	repoRoot,
	requireOptions,
	runMain,
} from "./loom-release-lib.mjs";

const SIDECARS = ["cap-cli", "cap-muxer"];
const FORBIDDEN = ["cap-gpui", "cap-exporter"];
const LOGGED = [
	"Authority",
	"Identifier",
	"TeamIdentifier",
	"Timestamp",
	"Runtime Version",
	"Signature",
];

export function appIdentity(root = repoRoot) {
	const config = JSON.parse(
		readFileSync(path.join(root, "apps/desktop-gpui/tauri.conf.json"), "utf8"),
	);
	return { identifier: config.identifier, mainBinary: config.mainBinaryName };
}

export function parseCodesignDetails(text) {
	const details = { Authority: [] };
	for (const line of text.split(/\r?\n/)) {
		const equals = line.indexOf("=");
		if (equals <= 0) continue;
		const key = line.slice(0, equals);
		const value = line.slice(equals + 1).trim();
		if (key === "Authority") details.Authority.push(value);
		else if (!(key in details)) details[key] = value;
	}
	return details;
}

export function checkBundle(facts, { identity, identifier, mainBinary, arch }) {
	const errors = [];
	if (facts.appVerifyError)
		errors.push(
			`codesign --verify --deep --strict failed for the app: ${facts.appVerifyError}`,
		);
	if (facts.dmgVerifyError)
		errors.push(`The disk image is not signed: ${facts.dmgVerifyError}`);
	if (!facts.details.Authority.includes(identity))
		errors.push(`The app is not signed by "${identity}"`);
	if (facts.details.Signature === "adhoc")
		errors.push(
			"The app has an ad-hoc signature; a release must use the self-signed certificate",
		);
	if (facts.details.Identifier !== identifier)
		errors.push(
			`Signature Identifier is ${facts.details.Identifier}, expected ${identifier}`,
		);
	if (facts.plist.CFBundleIdentifier !== identifier)
		errors.push(
			`Info.plist CFBundleIdentifier is ${facts.plist.CFBundleIdentifier}, expected ${identifier}`,
		);
	if (facts.plist.CFBundleExecutable !== mainBinary)
		errors.push(
			`Info.plist CFBundleExecutable is ${facts.plist.CFBundleExecutable}, expected ${mainBinary}`,
		);
	for (const executable of facts.executables) {
		if (!executable.exists) {
			errors.push(`Contents/MacOS/${executable.name} is missing`);
			continue;
		}
		if (!executable.executable)
			errors.push(`${executable.name} is not executable`);
		if (executable.verifyError)
			errors.push(`${executable.name} signature: ${executable.verifyError}`);
		if (executable.archs.join(" ") !== arch)
			errors.push(
				`${executable.name} is built for ${executable.archs.join(" ") || "nothing"}, expected ${arch}`,
			);
	}
	for (const name of facts.forbidden)
		errors.push(`Contents/MacOS/${name} must not be bundled`);
	return errors;
}

function run(command, args) {
	const result = spawnSync(command, args, { encoding: "utf8" });
	if (result.error) return { ok: false, output: result.error.message };
	return {
		ok: result.status === 0,
		output: `${result.stderr}${result.stdout}`.trim(),
		stdout: result.stdout,
		stderr: result.stderr,
	};
}

function plistValue(plist, key) {
	const result = run("plutil", ["-extract", key, "raw", "-o", "-", plist]);
	return result.ok ? result.stdout.trim() : null;
}

function isExecutable(file) {
	try {
		accessSync(file, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

export function collectFacts({ app, dmg, mainBinary }) {
	const macos = path.join(app, "Contents", "MacOS");
	const appVerify = run("codesign", [
		"--verify",
		"--deep",
		"--strict",
		"--verbose=2",
		app,
	]);
	const dmgVerify = run("codesign", ["--verify", dmg]);
	const details = run("codesign", ["-dv", "--verbose=4", app]);
	const plist = path.join(app, "Contents", "Info.plist");
	return {
		appVerifyError: appVerify.ok ? null : appVerify.output,
		dmgVerifyError: dmgVerify.ok ? null : dmgVerify.output,
		details: parseCodesignDetails(details.output),
		plist: {
			CFBundleIdentifier: plistValue(plist, "CFBundleIdentifier"),
			CFBundleExecutable: plistValue(plist, "CFBundleExecutable"),
		},
		executables: [mainBinary, ...SIDECARS].map((name) => {
			const file = path.join(macos, name);
			if (!existsSync(file))
				return {
					name,
					exists: false,
					executable: false,
					verifyError: null,
					archs: [],
				};
			const verify = run("codesign", ["--verify", "--strict", file]);
			const archs = run("lipo", ["-archs", file]);
			return {
				name,
				exists: true,
				executable: isExecutable(file),
				verifyError: verify.ok ? null : verify.output,
				archs: archs.ok ? archs.stdout.trim().split(/\s+/) : [],
			};
		}),
		forbidden: FORBIDDEN.filter((name) => existsSync(path.join(macos, name))),
	};
}

export async function main(args) {
	const { options } = parseArgs(args, {
		values: ["app", "dmg", "identity", "arch"],
	});
	requireOptions(options, ["app", "dmg", "identity", "arch"]);
	if (!["arm64", "x86_64"].includes(options.arch))
		throw new Error("--arch must be arm64 or x86_64");
	const identity = appIdentity();
	const facts = collectFacts({
		app: path.resolve(options.app),
		dmg: path.resolve(options.dmg),
		mainBinary: identity.mainBinary,
	});
	for (const key of LOGGED) {
		const value = facts.details[key];
		for (const item of Array.isArray(value) ? value : [value])
			if (item) console.log(`${key}=${item}`);
	}
	const errors = checkBundle(facts, {
		identity: options.identity,
		identifier: identity.identifier,
		mainBinary: identity.mainBinary,
		arch: options.arch,
	});
	if (errors.length > 0) {
		for (const error of errors) console.error(`error: ${error}`);
		return 1;
	}
	console.log(
		`${path.basename(options.app)} is signed by "${options.identity}" for ${options.arch}`,
	);
	return 0;
}

if (isMain(import.meta.url)) await runMain(main);
