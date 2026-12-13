import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, statSync } from "node:fs";
import path from "node:path";
import {
	assertVersion,
	isMain,
	parseArgs,
	releaseFileList,
	releaseTitle,
	requireOptions,
	runMain,
	tagForVersion,
} from "./loom-release-lib.mjs";

function runGh(args) {
	const result = spawnSync("gh", args, { encoding: "utf8" });
	if (result.error)
		throw new Error(`gh could not run: ${result.error.message}`);
	return result;
}

function ghOrThrow(gh, args) {
	const result = gh(args);
	if (result.status !== 0)
		throw new Error(
			`gh ${args.slice(0, 3).join(" ")} failed: ${`${result.stderr}${result.stdout}`.trim()}`,
		);
	return result.stdout;
}

function viewRelease(gh, tag, fields) {
	const result = gh(["release", "view", tag, "--json", fields]);
	if (result.status === 0) return JSON.parse(result.stdout);
	if (/release not found/i.test(`${result.stderr}${result.stdout}`))
		return null;
	throw new Error(
		`gh release view ${tag} failed: ${`${result.stderr}${result.stdout}`.trim()}`,
	);
}

export function checkDraft(view, version, macOnly = false) {
	const errors = [];
	if (!view.isDraft) errors.push("The release is not a draft");
	if (view.name !== releaseTitle(version))
		errors.push(
			`The release title is "${view.name}", expected "${releaseTitle(version)}"`,
		);
	const expected = releaseFileList(version, macOnly);
	const names = view.assets.map((asset) => asset.name);
	for (const name of expected)
		if (!names.includes(name)) errors.push(`Missing asset ${name}`);
	for (const name of names)
		if (!expected.includes(name)) errors.push(`Unexpected asset ${name}`);
	for (const asset of view.assets)
		if (expected.includes(asset.name) && !(asset.size > 0))
			errors.push(`Asset ${asset.name} is empty`);
	return errors;
}

export function summaryTable(assets) {
	return `| File | Size (MB) |\n| --- | --- |\n${assets
		.map(
			(asset) =>
				`| ${asset.name} | ${(asset.size / 1024 / 1024).toFixed(1)} |\n`,
		)
		.join("")}`;
}

export function publishDraft({
	tag,
	version,
	dist,
	notes,
	summary,
	macOnly = false,
	gh = runGh,
}) {
	const title = releaseTitle(version);
	const files = releaseFileList(version, macOnly).map((name) =>
		path.join(dist, name),
	);
	const missing = files.filter(
		(file) => !existsSync(file) || statSync(file).size === 0,
	);
	if (missing.length > 0)
		throw new Error(
			`Missing or empty: ${missing.map((file) => path.basename(file)).join(", ")}`,
		);
	if (!existsSync(notes)) throw new Error(`${notes} not found`);

	const existing = viewRelease(gh, tag, "isDraft,assets");
	if (existing && !existing.isDraft)
		throw new Error(
			`Release ${tag} is already published; a published release is never changed`,
		);
	if (existing) {
		ghOrThrow(gh, ["release", "upload", tag, ...files, "--clobber"]);
		ghOrThrow(gh, [
			"release",
			"edit",
			tag,
			"--title",
			title,
			"--notes-file",
			notes,
			"--draft",
		]);
	} else {
		ghOrThrow(gh, [
			"release",
			"create",
			tag,
			"--draft",
			"--verify-tag",
			"--title",
			title,
			"--notes-file",
			notes,
			...files,
		]);
	}

	const final = viewRelease(gh, tag, "assets,name,isDraft");
	if (!final) throw new Error(`Release ${tag} was not found after upload`);
	const errors = checkDraft(final, version, macOnly);
	if (errors.length > 0) throw new Error(errors.join("\n"));
	const order = releaseFileList(version, macOnly);
	const table = `## ${title} (draft)\n\n${summaryTable(
		[...final.assets].sort(
			(a, b) => order.indexOf(a.name) - order.indexOf(b.name),
		),
	)}`;
	if (summary) appendFileSync(summary, `${table}\n`);
	else console.log(table);
	console.log(
		`Draft ${tag} has all ${order.length} files. Read it, test the builds, then click Publish release.`,
	);
}

export async function main(args) {
	const { options } = parseArgs(args, {
		flags: ["mac-only"],
		values: ["tag", "version", "dist", "notes", "summary"],
	});
	requireOptions(options, ["version", "dist", "notes"]);
	const version = assertVersion(options.version);
	publishDraft({
		tag: options.tag ?? tagForVersion(version),
		version,
		dist: path.resolve(options.dist),
		notes: path.resolve(options.notes),
		macOnly: options["mac-only"],
		summary: options.summary ?? process.env.GITHUB_STEP_SUMMARY,
	});
	return 0;
}

if (isMain(import.meta.url)) await runMain(main);
