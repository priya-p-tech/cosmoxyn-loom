import { spawnSync } from "node:child_process";
import path from "node:path";
import {
	isMain,
	parseArgs,
	requireOptions,
	runMain,
} from "./loom-release-lib.mjs";
import { appIdentity } from "./loom-verify-macos-bundle.mjs";

export const REQUIRED_FILES = [
	"cap-muxer.exe",
	"cap-cli.exe",
	"avcodec-61.dll",
	"avdevice-61.dll",
	"avfilter-10.dll",
	"avformat-61.dll",
	"avutil-59.dll",
	"postproc-58.dll",
	"swresample-5.dll",
	"swscale-8.dll",
	"dxcompiler.dll",
	"dxil.dll",
	"onnxruntime.dll",
	"onnxruntime_providers_shared.dll",
];
const FORBIDDEN_FILES = ["cap-gpui.exe", "cap-exporter.exe"];

export function requiredFiles(mainBinary = appIdentity().mainBinary) {
	return [`${mainBinary}.exe`, ...REQUIRED_FILES];
}

export function checkInstallerListing(listing, mainBinary) {
	const paths = new Set(
		listing
			.split(/\r?\n/)
			.map((line) => /^Path = (.+)$/.exec(line)?.[1])
			.filter(Boolean),
	);
	const errors = [];
	for (const file of requiredFiles(mainBinary))
		if (!paths.has(file)) errors.push(`The installer is missing ${file}`);
	for (const file of FORBIDDEN_FILES)
		if (paths.has(file)) errors.push(`The installer must not contain ${file}`);
	return errors;
}

export async function main(args) {
	const { options } = parseArgs(args, { values: ["installer", "seven-zip"] });
	requireOptions(options, ["installer"]);
	const sevenZip = options["seven-zip"] ?? "7z";
	const result = spawnSync(
		sevenZip,
		["l", "-slt", path.resolve(options.installer)],
		{
			encoding: "utf8",
			maxBuffer: 64 * 1024 * 1024,
		},
	);
	if (result.error)
		throw new Error(`${sevenZip} could not run: ${result.error.message}`);
	if (result.status !== 0)
		throw new Error(
			`Could not inspect ${options.installer}: ${result.stderr.trim()}`,
		);
	const errors = checkInstallerListing(result.stdout, appIdentity().mainBinary);
	if (errors.length > 0) {
		for (const error of errors) console.error(`error: ${error}`);
		return 1;
	}
	console.log(
		`${path.basename(options.installer)} contains every required file`,
	);
	return 0;
}

if (isMain(import.meta.url)) await runMain(main);
