import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
	assertVersion,
	CLI_MANIFEST,
	CLI_PACKAGE,
	DESKTOP_LOCKFILE,
	DESKTOP_MANIFEST,
	DESKTOP_PACKAGE,
	isMain,
	packageVersion,
	parseArgs,
	ROOT_LOCKFILE,
	replaceLockfilePackageVersion,
	replacePackageVersion,
	repoRoot,
	runMain,
} from "./loom-release-lib.mjs";

const FRESH_UNRELEASED =
	"## Unreleased\n\n### New\n### Improved\n### Fixed\n### Known issues\n\n";

export function releaseChangelog(source, version, date) {
	assertVersion(version);
	if (!/^\d{4}-\d{2}-\d{2}$/.test(date))
		throw new Error(`Date "${date}" must be YYYY-MM-DD`);
	const text = source.replace(/\r\n/g, "\n");
	if (new RegExp(`^## \\[${version.replace(/\./g, "\\.")}\\]`, "m").test(text))
		throw new Error(`CHANGELOG.md already has a [${version}] section`);
	const unreleased = /^## Unreleased[ \t]*\n/m.exec(text);
	if (!unreleased)
		throw new Error('CHANGELOG.md has no "## Unreleased" heading');
	return (
		text.slice(0, unreleased.index) +
		FRESH_UNRELEASED +
		`## [${version}] - ${date}\n` +
		text.slice(unreleased.index + unreleased[0].length)
	);
}

function today() {
	return new Date().toISOString().slice(0, 10);
}

export async function main(args) {
	const { positional, options } = parseArgs(args, {
		flags: ["skip-changelog"],
		values: ["root", "date"],
	});
	const version = assertVersion(positional[0]);
	const root = path.resolve(options.root ?? repoRoot);
	const file = (relative) => path.join(root, relative);
	const read = (relative) => readFileSync(file(relative), "utf8");

	const desktop = read(DESKTOP_MANIFEST);
	const previous = packageVersion(desktop);
	const updates = new Map([
		[DESKTOP_MANIFEST, replacePackageVersion(desktop, version)],
		[CLI_MANIFEST, replacePackageVersion(read(CLI_MANIFEST), version)],
		[
			ROOT_LOCKFILE,
			replaceLockfilePackageVersion(read(ROOT_LOCKFILE), CLI_PACKAGE, version),
		],
		[
			DESKTOP_LOCKFILE,
			replaceLockfilePackageVersion(
				read(DESKTOP_LOCKFILE),
				DESKTOP_PACKAGE,
				version,
			),
		],
	]);
	if (!options["skip-changelog"])
		updates.set(
			"CHANGELOG.md",
			releaseChangelog(read("CHANGELOG.md"), version, options.date ?? today()),
		);
	for (const [relative, content] of updates) {
		if (read(relative) !== content) {
			writeFileSync(file(relative), content);
			console.log(`updated ${relative}`);
		}
	}
	console.log(`Cosmoxyn Loom version ${previous} -> ${version}`);
	return 0;
}

if (isMain(import.meta.url)) await runMain(main);
