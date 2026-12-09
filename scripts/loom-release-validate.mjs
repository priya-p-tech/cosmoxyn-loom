import { spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import path from "node:path";
import {
	CLI_MANIFEST,
	CLI_PACKAGE,
	DESKTOP_LOCKFILE,
	DESKTOP_MANIFEST,
	DESKTOP_PACKAGE,
	isMain,
	lockfilePackageVersion,
	packageVersion,
	parseArgs,
	ROOT_LOCKFILE,
	repoRoot,
	requireOptions,
	runMain,
	versionFromTag,
} from "./loom-release-lib.mjs";
import { extractVersionSection } from "./loom-release-notes.mjs";

function git(root, args) {
	return spawnSync("git", args, { cwd: root, encoding: "utf8" });
}

export function parseReleaseState(result) {
	if (result.status === 0)
		return JSON.parse(result.stdout).isDraft ? "draft" : "published";
	const message = `${result.stderr ?? ""}${result.stdout ?? ""}`.trim();
	if (/release not found/i.test(message)) return "none";
	throw new Error(`gh release view failed: ${message}`);
}

export function ghReleaseState(tag) {
	return parseReleaseState(
		spawnSync("gh", ["release", "view", tag, "--json", "isDraft"], {
			encoding: "utf8",
		}),
	);
}

export function parseLsRemoteTag(stdout, tag) {
	const refs = new Map(
		stdout
			.split("\n")
			.map((line) => line.split("\t"))
			.filter((parts) => parts.length === 2)
			.map(([sha, ref]) => [ref.trim(), sha.trim()]),
	);
	return (
		refs.get(`refs/tags/${tag}^{}`) ?? refs.get(`refs/tags/${tag}`) ?? null
	);
}

export function lsRemoteTag(root, remote, tag) {
	const result = git(root, [
		"ls-remote",
		"--tags",
		remote,
		`refs/tags/${tag}`,
		`refs/tags/${tag}^{}`,
	]);
	if (result.status !== 0)
		throw new Error(
			`Could not read tags from ${remote}: ${`${result.stderr}`.trim()}`,
		);
	return parseLsRemoteTag(result.stdout, tag);
}

function checkRemoteTag(remoteTag, tag, sha) {
	let remoteSha;
	try {
		remoteSha = remoteTag(tag);
	} catch (error) {
		return error.message;
	}
	if (remoteSha === null)
		return `Tag ${tag} is not pushed to origin. Push it first: git push origin ${tag}`;
	if (remoteSha !== sha)
		return `origin has ${tag} at ${remoteSha.slice(0, 12)} but the local tag is at ${sha.slice(0, 12)}. Use origin's tag (git fetch origin --force tag ${tag}) or bump the version`;
	return null;
}

export function validateRelease({
	root,
	tag,
	branch,
	releaseState,
	remoteTag,
}) {
	let version;
	try {
		version = versionFromTag(tag);
	} catch (error) {
		return { version: null, sha: null, errors: [error.message] };
	}
	const resolved = git(root, [
		"rev-parse",
		"--verify",
		"--quiet",
		`refs/tags/${tag}^{commit}`,
	]);
	if (resolved.status !== 0)
		return {
			version,
			sha: null,
			errors: [
				`Tag ${tag} does not exist here. Fetch it (git fetch origin tag ${tag}), or create it on loom and push it`,
			],
		};
	const sha = resolved.stdout.trim();
	const errors = [];

	if (remoteTag) {
		const problem = checkRemoteTag(remoteTag, tag, sha);
		if (problem) errors.push(problem);
	}

	const onBranch = git(root, ["merge-base", "--is-ancestor", sha, branch]);
	if (onBranch.status === 1)
		errors.push(
			`Tag ${tag} points at ${sha.slice(0, 12)}, which is not on ${branch}`,
		);
	else if (onBranch.status !== 0)
		errors.push(`Could not check ${branch}: ${onBranch.stderr.trim()}`);

	const show = (file) => {
		const result = git(root, ["show", `${sha}:${file}`]);
		if (result.status !== 0) {
			errors.push(`${file} is missing at ${tag}`);
			return null;
		}
		return result.stdout;
	};

	for (const manifest of [DESKTOP_MANIFEST, CLI_MANIFEST]) {
		const source = show(manifest);
		if (source === null) continue;
		try {
			const found = packageVersion(source);
			if (found !== version)
				errors.push(
					`${manifest} has version ${found}, the tag says ${version}. Run node scripts/loom-bump-version.mjs ${version}`,
				);
		} catch (error) {
			errors.push(`${manifest}: ${error.message}`);
		}
	}

	for (const [lockfile, name] of [
		[ROOT_LOCKFILE, CLI_PACKAGE],
		[DESKTOP_LOCKFILE, DESKTOP_PACKAGE],
	]) {
		const source = show(lockfile);
		if (source === null) continue;
		const found = lockfilePackageVersion(source, name);
		if (found === null) errors.push(`${lockfile} has no "${name}" package`);
		else if (found !== version)
			errors.push(`${lockfile} has ${name} ${found}, the tag says ${version}`);
	}

	const changelog = show("CHANGELOG.md");
	if (changelog !== null) {
		try {
			extractVersionSection(changelog, version);
		} catch (error) {
			errors.push(error.message);
		}
	}

	if (releaseState) {
		try {
			if (releaseState(tag) === "published")
				errors.push(
					`Release ${tag} is already published. Bump the version and tag again`,
				);
		} catch (error) {
			errors.push(error.message);
		}
	}

	return { version, sha, errors };
}

export async function main(args) {
	const { options } = parseArgs(args, {
		flags: ["check-published", "skip-remote-check"],
		values: ["tag", "branch", "root", "github-output"],
	});
	requireOptions(options, ["tag"]);
	const root = path.resolve(options.root ?? repoRoot);
	const result = validateRelease({
		root,
		tag: options.tag,
		branch: options.branch ?? "origin/loom",
		releaseState: options["check-published"] ? ghReleaseState : undefined,
		remoteTag: options["skip-remote-check"]
			? undefined
			: (tag) => lsRemoteTag(root, "origin", tag),
	});
	if (result.errors.length > 0) {
		for (const error of result.errors) console.error(`error: ${error}`);
		return 1;
	}
	if (options["github-output"])
		appendFileSync(
			options["github-output"],
			`version=${result.version}\nsha=${result.sha}\n`,
		);
	console.log(
		`${options.tag} is ready to build: version ${result.version}, commit ${result.sha}`,
	);
	return 0;
}

if (isMain(import.meta.url)) await runMain(main);
