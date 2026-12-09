import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import {
	checkReleaseServerUrl,
	isMain,
	parseEnvFile,
	runMain,
} from "./loom-release-lib.mjs";

const USAGE = `Usage:
  node scripts/loom-release-env.mjs check-server-url
  node scripts/loom-release-env.mjs parse <.env.loom>
  node scripts/loom-release-env.mjs lint <.env.loom>`;

function readEnvFile(file) {
	if (!file) throw new Error(USAGE);
	if (!existsSync(file)) throw new Error(`${file} not found`);
	return parseEnvFile(readFileSync(file, "utf8"), path.basename(file));
}

export async function main(args) {
	const [command, file] = args;
	if (command === "check-server-url") {
		const url = process.env.LOOM_SERVER_URL;
		const problem = checkReleaseServerUrl(url);
		if (problem) throw new Error(problem);
		console.log(`LOOM_SERVER_URL is ${url}`);
		return 0;
	}
	if (command === "parse") {
		process.stdout.write(`${JSON.stringify(readEnvFile(file))}\n`);
		return 0;
	}
	if (command === "lint") {
		const names = Object.keys(readEnvFile(file));
		console.log(`${names.length} settings: ${names.join(", ")}`);
		return 0;
	}
	throw new Error(USAGE);
}

if (isMain(import.meta.url)) await runMain(main);
