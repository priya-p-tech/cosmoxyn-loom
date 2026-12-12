import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
	assertVersion,
	compareVersions,
	DEFAULT_REPO,
	isMain,
	isVersion,
	parseArgs,
	releaseFiles,
	releaseTitle,
	repoRoot,
	runMain,
	tagForVersion,
} from "./loom-release-lib.mjs";

const HEADINGS = new Map([
	["Highlights", "highlights"],
	["New", "new"],
	["Improved", "improved"],
	["Fixed", "fixed"],
	["Known issues", "knownIssues"],
]);

const PLACEHOLDERS = [
	/\b(?:TODO|TBD|XXX|FIXME)\b/g,
	/<placeholder>/gi,
	/<[A-Za-z]+(?: [A-Za-z]+)+>/g,
];

function escapeRegExp(text) {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isRealDate(date) {
	const parsed = new Date(`${date}T00:00:00Z`);
	return (
		!Number.isNaN(parsed.getTime()) &&
		parsed.toISOString().slice(0, 10) === date
	);
}

export function extractVersionSection(changelog, version) {
	assertVersion(version);
	const lines = changelog.replace(/\r\n/g, "\n").split("\n");
	const heading = new RegExp(
		`^## \\[${escapeRegExp(version)}\\] - (\\d{4}-\\d{2}-\\d{2})\\s*$`,
	);
	const start = lines.findIndex((line) => heading.test(line));
	if (start === -1)
		throw new Error(
			`No "## [${version}] - YYYY-MM-DD" section in CHANGELOG.md. Rename "## Unreleased" with scripts/loom-bump-version.mjs ${version}`,
		);
	const date = heading.exec(lines[start])[1];
	if (!isRealDate(date))
		throw new Error(`CHANGELOG date ${date} for ${version} is not a real date`);
	const section = {
		version,
		date,
		summary: "",
		highlights: [],
		new: [],
		improved: [],
		fixed: [],
		knownIssues: [],
	};
	const seen = new Set();
	let current = null;
	for (let index = start + 1; index < lines.length; index += 1) {
		const line = lines[index];
		if (/^##? /.test(line)) break;
		if (line.trim() === "") continue;
		const subheading = /^### (.+?)\s*$/.exec(line);
		if (subheading) {
			const key = HEADINGS.get(subheading[1]);
			if (!key)
				throw new Error(
					`Unknown heading "### ${subheading[1]}" in ${version}: use Highlights, New, Improved, Fixed or Known issues`,
				);
			if (seen.has(key))
				throw new Error(
					`Heading "### ${subheading[1]}" appears twice in ${version}`,
				);
			seen.add(key);
			current = section[key];
			continue;
		}
		if (current === null) {
			const summary = /^Summary:\s*(.*)$/.exec(line);
			if (summary && section.summary === "") {
				section.summary = summary[1].trim();
				continue;
			}
		} else if (line.startsWith("- ")) {
			current.push(line.slice(2).trim());
			continue;
		} else if (/^\s+\S/.test(line) && current.length > 0) {
			current[current.length - 1] += ` ${line.trim()}`;
			continue;
		}
		throw new Error(
			`Unexpected line ${index + 1} in the ${version} section: "${line}"`,
		);
	}
	if (section.summary === "")
		throw new Error(
			`The ${version} section needs a "Summary: <one sentence>" line under its heading`,
		);
	return section;
}

export function previousTag(tags, version) {
	let best = null;
	for (const tag of tags) {
		const match = /^loom-v(.+)$/.exec(tag.trim());
		if (!match || !isVersion(match[1])) continue;
		if (compareVersions(match[1], version) >= 0) continue;
		if (best === null || compareVersions(match[1], best) > 0) best = match[1];
	}
	return best === null ? null : `loom-v${best}`;
}

function list(items) {
	return items.length > 0
		? items.map((item) => `- ${item}`).join("\n")
		: "- None.";
}

export function renderNotes({ section, repo, tag, previous, macOnly = false }) {
	const version = section.version;
	const files = releaseFiles(version);
	const parts = [`# ${releaseTitle(version)}`, section.summary];
	if (section.highlights.length > 0)
		parts.push(`## Highlights\n${list(section.highlights)}`);
	parts.push(
		`## New\n${list(section.new)}`,
		`## Improved\n${list(section.improved)}`,
		`## Fixed\n${list(section.fixed)}`,
		`## Known issues\n${list(section.knownIssues)}`,
		[
			"## Download",
			"| Your computer | File |",
			"| --- | --- |",
			`| Mac with Apple Silicon (M1–M4) | ${files.macAppleSiliconDmg} |`,
			`| Mac with Intel | ${files.macIntelDmg} |`,
			...(!macOnly
				? [`| Windows 10 or 11 (64-bit) | ${files.windowsSetup} |`]
				: []),
			...(!macOnly
				? [`| Everything in one file | ${files.allPlatformsZip} |`]
				: []),
		].join("\n"),
		'Not sure which Mac you have? Apple menu › About This Mac. "Chip" means Apple\nSilicon; "Processor … Intel" means Intel.',
		[
			"## Install or update",
			"**Mac:** open the .dmg and drag Cosmoxyn Loom to Applications. The first\ntime, macOS blocks it: go to System Settings › Privacy & Security and click\nOpen Anyway.",
			...(!macOnly
				? [
						"**Windows:** run the setup .exe. SmartScreen warns once: click More info,\nthen Run anyway.",
					]
				: []),
			"**Updating:** install the new version over the old one. Your sign-in,\nsettings and recordings stay.",
		].join("\n\n"),
		`## Checksums\n${files.checksums} lists every file. Mac: \`shasum -a 256 ${files.macAppleSiliconDmg}\`.${macOnly ? "" : ` Windows:\n\`certutil -hashfile ${files.windowsSetup} SHA256\`.`}`,
		previous
			? `**Full changelog:** https://github.com/${repo}/compare/${previous}...${tag}`
			: "**Full changelog:** first release",
		`**Source code:** https://github.com/${repo}/tree/${tag} (AGPL-3.0)`,
	);
	return `${parts.join("\n\n")}\n`;
}

export function checkNotes(notes) {
	const problems = [];
	const matches = PLACEHOLDERS.flatMap((pattern) => [
		...notes.matchAll(pattern),
	]).sort((a, b) => a.index - b.index);
	for (const match of matches)
		problems.push(`Placeholder "${match[0]}" in the release notes`);
	if (!/^# .+\n\n\S/.test(notes))
		problems.push("The summary sentence is empty");
	return problems;
}

function gitTags(root) {
	const result = spawnSync("git", ["tag", "--list", "loom-v*"], {
		cwd: root,
		encoding: "utf8",
	});
	return result.status === 0 ? result.stdout.split("\n").filter(Boolean) : [];
}

export async function main(args) {
	const { options } = parseArgs(args, {
		flags: ["check", "mac-only"],
		values: ["version", "tag", "repo", "out", "changelog", "previous"],
	});
	const version =
		typeof options.version === "string" ? assertVersion(options.version) : null;
	if (!version)
		throw new Error(
			"Usage: node scripts/loom-release-notes.mjs --version X.Y.Z [--tag loom-vX.Y.Z] [--repo owner/repo] [--changelog CHANGELOG.md] [--previous loom-vA.B.C] [--out file] [--check]",
		);
	const tag = options.tag ?? tagForVersion(version);
	const repo = options.repo ?? process.env.GITHUB_REPOSITORY ?? DEFAULT_REPO;
	const changelogPath = path.resolve(
		options.changelog ?? path.join(repoRoot, "CHANGELOG.md"),
	);
	const section = extractVersionSection(
		readFileSync(changelogPath, "utf8"),
		version,
	);
	const previous = options.previous ?? previousTag(gitTags(repoRoot), version);
	const notes = renderNotes({
		section,
		repo,
		tag,
		previous,
		macOnly: options["mac-only"],
	});
	const problems = checkNotes(notes);
	if (problems.length > 0) throw new Error(problems.join("\n"));
	if (options.check) {
		console.log(`Release notes for ${version} are ready (${section.date}).`);
		return 0;
	}
	if (options.out) {
		mkdirSync(path.dirname(path.resolve(options.out)), { recursive: true });
		writeFileSync(options.out, notes);
		console.log(`Wrote ${options.out}`);
	} else {
		process.stdout.write(notes);
	}
	return 0;
}

if (isMain(import.meta.url)) await runMain(main);
