import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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

// Images live on the default branch so a later screenshot refresh shows up in
// published notes too (D147).
const ASSET_BRANCH = "loom";

function assetUrl(repo, file) {
	return `https://raw.githubusercontent.com/${repo}/${ASSET_BRANCH}/docs/assets/${file}`;
}

function downloadParts(files, macOnly = false) {
	return [
		[
			"## Download",
			"| Your computer | File |",
			"| --- | --- |",
			`| Mac with Apple Silicon (M1–M4) | ${files.macAppleSiliconDmg} |`,
			`| Mac with Intel | ${files.macIntelDmg} |`,
			...(macOnly
				? []
				: [
						`| Windows 10 or 11 (64-bit) | ${files.windowsSetup} |`,
						`| Windows, installer in a zip with the install steps | ${files.windowsZip} |`,
						`| Everything in one file | ${files.allPlatformsZip} |`,
					]),
		].join("\n"),
		'Not sure which Mac you have? Apple menu › About This Mac. "Chip" means Apple\nSilicon; "Processor … Intel" means Intel.',
	];
}

function checksumsPart(files, macOnly = false) {
	return `## Checksums\n${files.checksums} lists every file. Mac: \`shasum -a 256 ${files.macAppleSiliconDmg}\`.${macOnly ? "" : ` Windows:\n\`certutil -hashfile ${files.windowsSetup} SHA256\`.`}`;
}

function sourcePart(repo, tag) {
	return `**Source code:** https://github.com/${repo}/tree/${tag} (AGPL-3.0)`;
}

export function renderNotes({ section, repo, tag, previous, macOnly = false }) {
	const version = section.version;
	const files = releaseFiles(version);
	const parts = [
		`# ${releaseTitle(version)}`,
		section.summary,
		`![Cosmoxyn Loom demo](${assetUrl(repo, "hero.gif")})`,
	];
	if (section.highlights.length > 0)
		parts.push(`## Highlights\n${list(section.highlights)}`);
	parts.push(
		`## New\n${list(section.new)}`,
		`## Improved\n${list(section.improved)}`,
		`## Fixed\n${list(section.fixed)}`,
		`## Known issues\n${list(section.knownIssues)}`,
		...downloadParts(files, macOnly),
		[
			"## Install or update",
			"**Mac:** open the .dmg and drag Cosmoxyn Loom to Applications. The first\ntime, macOS blocks it: go to System Settings › Privacy & Security and click\nOpen Anyway.",
			'The app is signed with our own certificate but not notarized by Apple, so the\nfirst launch goes like this: open Cosmoxyn Loom from Applications and click\n**Done** on the "can\'t be opened" message. Then open System Settings › Privacy &\nSecurity, scroll to Security, click **Open Anyway**, confirm with your password\nor Touch ID, and click **Open Anyway** again. You only do this once per install.\nThe first time you record, allow Screen Recording, Microphone and Camera; macOS\nmay ask you to reopen the app after Screen Recording.',
			...(macOnly
				? []
				: [
						"**Windows:** run the setup .exe. SmartScreen warns once: click More info,\nthen Run anyway.",
						'The installer is not code-signed, so Windows shows "Windows protected your PC".\nClick **More info**, then **Run anyway**, and follow the installer. Cosmoxyn Loom\nopens when it finishes. The zip holds the same installer plus INSTALL.txt.',
					]),
			"**Updating:** install the new version over the old one. Your sign-in,\nsettings and recordings stay.",
		].join("\n\n"),
		[
			"## First-time setup",
			'1. **Sign in.** Click Sign in. Your browser opens Google: pick your company\n   Google account (other accounts are refused). The first sign-in of the day can\n   show "Waking the server…" for up to a minute.',
			"2. **Create your YouTube channel.** Videos go to your own channel. If your\n   company Google account has no YouTube channel yet, open youtube.com signed in\n   with it and create one. To upload videos longer than 15 minutes, verify the\n   channel at youtube.com/verify.",
			"3. **Connect YouTube.** In the app, open Settings › YouTube and click Connect\n   YouTube, pick the same account and allow upload access. The page then shows\n   your channel name.",
		].join("\n"),
		[
			"## How sharing works",
			"Record, stop, and click **Share**. The app uploads the video to your YouTube\nchannel as **Unlisted** and saves it on our server, which gives it a company-only\nwatch link. Settings › Recordings shows the progress; when it says Shared, click\n**Copy link** and paste the watch link in Slack. You can keep working while it\nuploads.",
			`Teammates open the link and sign in with their company Google account. The watch\npage shows the video with its transcript (click a line to jump there) and\ncomments pinned to moments in the video, with replies.\n\n![The watch page with the transcript and timestamped comments](${assetUrl(repo, "screenshots/watch.png")})`,
			`The web home page lists My videos and Team videos, with search.\n\n![The web home page with My videos and Team videos](${assetUrl(repo, "screenshots/home.png")})`,
			`In the app, the Team videos page lists your teammates' videos with their\ntranscripts and comments.\n\n![Team videos in the app](${assetUrl(repo, "screenshots/team.png")})`,
			"Anyone with the YouTube link itself can watch an Unlisted video, so the app\nnever shows it; share the watch link instead. Keep passwords, keys, customer data\nand private messages off screen while you record.",
		].join("\n\n"),
		checksumsPart(files, macOnly),
		previous
			? `**Full changelog:** https://github.com/${repo}/compare/${previous}...${tag}`
			: "**Full changelog:** first release",
		sourcePart(repo, tag),
	);
	return `${parts.join("\n\n")}\n`;
}

// D146: docs/releases/v<version>.md, when it exists, is the release page text.
// The script still appends the parts that must match the built files.
export function releaseBodyPath(
	version,
	dir = path.join(repoRoot, "docs", "releases"),
) {
	return path.join(dir, `v${assertVersion(version)}.md`);
}

function splitTitle(body) {
	const text = body.replace(/\r\n/g, "\n").trim();
	const first = /^# .*$/m.exec(text);
	if (first && first.index === 0)
		return {
			title: first[0].trimEnd(),
			rest: text.slice(first[0].length).trim(),
		};
	return { title: null, rest: text };
}

const BODY_LINKS = [
	/!?\[[^\]]*\]\(\s*<?([^)\s>]+)/g,
	/^\s*\[[^\]]+\]:\s*<?(\S+?)>?\s*$/gm,
	/\b(?:src|href)\s*=\s*"([^"]*)"/g,
	/\b(?:src|href)\s*=\s*'([^']*)'/g,
];

export function releaseBodyProblems(body, version) {
	const problems = [];
	const expected = `# ${releaseTitle(version)}`;
	const { title, rest } = splitTitle(body);
	if (title !== null && title !== expected)
		problems.push(
			`The release body title is "${title}", expected "${expected}"`,
		);
	if (rest === "") {
		problems.push("The release body is empty");
		return problems;
	}
	for (const heading of ["## Download", "## Checksums"])
		if (new RegExp(`^${heading}\\s*$`, "m").test(rest))
			problems.push(
				`The release body has its own "${heading}"; the script adds it`,
			);
	const urls = BODY_LINKS.flatMap((pattern) =>
		[...rest.matchAll(pattern)].map((match) => ({
			index: match.index,
			url: match[1],
		})),
	).sort((a, b) => a.index - b.index);
	for (const { url } of urls)
		if (!/^(https:\/\/|mailto:|#)/.test(url))
			problems.push(
				`The release body links to "${url}"; use a full https:// URL (relative links break on the release page)`,
			);
	return problems;
}

export function renderFromBody({ body, version, repo, tag, macOnly = false }) {
	const problems = releaseBodyProblems(body, version);
	if (problems.length > 0) throw new Error(problems.join("\n"));
	const files = releaseFiles(version);
	const { rest } = splitTitle(body);
	const parts = [
		`# ${releaseTitle(version)}`,
		rest,
		...downloadParts(files, macOnly),
		checksumsPart(files, macOnly),
		sourcePart(repo, tag),
	];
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
		values: [
			"version",
			"tag",
			"repo",
			"out",
			"changelog",
			"previous",
			"releases-dir",
		],
	});
	const version =
		typeof options.version === "string" ? assertVersion(options.version) : null;
	if (!version)
		throw new Error(
			"Usage: node scripts/loom-release-notes.mjs --version X.Y.Z [--tag loom-vX.Y.Z] [--repo owner/repo] [--changelog CHANGELOG.md] [--releases-dir docs/releases] [--previous loom-vA.B.C] [--mac-only] [--out file] [--check]",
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
	const bodyFile = releaseBodyPath(
		version,
		options["releases-dir"] === undefined
			? undefined
			: path.resolve(options["releases-dir"]),
	);
	let notes;
	let source;
	if (existsSync(bodyFile)) {
		notes = renderFromBody({
			body: readFileSync(bodyFile, "utf8"),
			version,
			repo,
			tag,
			macOnly: options["mac-only"] === true,
		});
		source = path.relative(process.cwd(), bodyFile) || bodyFile;
	} else {
		const previous =
			options.previous ?? previousTag(gitTags(repoRoot), version);
		notes = renderNotes({
			section,
			repo,
			tag,
			previous,
			macOnly: options["mac-only"] === true,
		});
		source = "CHANGELOG.md";
	}
	const problems = checkNotes(notes);
	if (problems.length > 0) throw new Error(problems.join("\n"));
	if (options.check) {
		console.log(
			`Release notes for ${version} are ready (${section.date}, from ${source}).`,
		);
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
