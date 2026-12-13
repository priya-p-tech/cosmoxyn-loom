import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
	badgeShowsVersion,
	badgeUrl,
	DEFAULT_REPO,
	downloadLinkProblems,
	extractLinks,
	headingProblems,
	isVideoId,
	mapLimit,
	parseSha256Sums,
	placeholderProblems,
	releaseAssetNames,
	repoSlug,
	resolveLink,
	versionFromTag,
} from "../e2e/fixtures/links.js";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

function scriptValue(expression: string): unknown {
	const lib = fileURLToPath(
		new URL("../../scripts/loom-release-lib.mjs", import.meta.url),
	);
	const notes = fileURLToPath(
		new URL("../../scripts/loom-release-notes.mjs", import.meta.url),
	);
	const result = spawnSync(
		process.execPath,
		[
			"--input-type=module",
			"-e",
			`const lib = await import(${JSON.stringify(`file://${lib}`)}); const notes = await import(${JSON.stringify(`file://${notes}`)}); console.log(JSON.stringify(${expression}));`,
		],
		{ encoding: "utf8" },
	);
	expect(result.status, result.stderr).toBe(0);
	return JSON.parse(result.stdout);
}

const sha = "a".repeat(64);

describe("LNK helpers", () => {
	it("asset names match the packaging script", () => {
		expect(releaseAssetNames("1.2.3")).toEqual(
			(scriptValue('lib.releaseFileList("1.2.3")') as string[]).sort(),
		);
		expect(releaseAssetNames("1.2.3")).toHaveLength(8);
	});

	it("rendered release notes pass the heading and placeholder checks", () => {
		const body = scriptValue(
			'notes.renderNotes({ section: { version: "1.2.3", summary: "Faster sharing.", highlights: ["Watch links"], new: ["A"], improved: [], fixed: [], knownIssues: [] }, repo: "o/r", tag: "loom-v1.2.3", previous: null })',
		) as string;
		expect(headingProblems(body, "1.2.3")).toEqual([]);
		expect(placeholderProblems(body)).toEqual([]);
	});

	it("notes made from a release body file pass the heading and placeholder checks", () => {
		const body = scriptValue(
			'notes.renderFromBody({ body: "# Cosmoxyn Loom 1.2.3\\n\\nRecord, share, done.\\n\\n## What you get\\n- Watch links\\n", version: "1.2.3", repo: "o/r", tag: "loom-v1.2.3" })',
		) as string;
		expect(body).not.toContain("## New");
		expect(headingProblems(body, "1.2.3")).toEqual([]);
		expect(placeholderProblems(body)).toEqual([]);
	});

	it("a release body still needs the title, then Download, then Checksums", () => {
		const good = [
			"# Cosmoxyn Loom 1.0.0",
			"## What you get",
			"## Download",
			"## Checksums",
		].join("\n");
		expect(headingProblems(good, "1.0.0")).toEqual([]);
		expect(
			headingProblems(
				good.replace("## What you get", "## Highlights"),
				"1.0.0",
			),
		).toEqual([]);
		expect(headingProblems(good.replace("## Download\n", ""), "1.0.0")).toEqual(
			['"## Download" is missing or out of order'],
		);
		expect(
			headingProblems(
				good.replace("## Download\n## Checksums", "## Checksums\n## Download"),
				"1.0.0",
			),
		).not.toEqual([]);
		expect(headingProblems(good, "1.0.1")).toContain(
			'"# Cosmoxyn Loom 1.0.1" is missing or out of order',
		);
	});

	it("headings must be present and in order", () => {
		const good = [
			"# Cosmoxyn Loom 1.0.0",
			"## Highlights",
			"## New",
			"## Improved",
			"## Fixed",
			"## Known issues",
			"## Download",
			"## Install or update",
			"## Checksums",
		].join("\n");
		expect(headingProblems(good, "1.0.0")).toEqual([]);
		expect(
			headingProblems(good.replace("## Highlights\n", ""), "1.0.0"),
		).toEqual([]);
		const outOfOrder = good
			.replace("## Improved", "## TEMP")
			.replace("## Fixed", "## Improved")
			.replace("## TEMP", "## Fixed");
		expect(headingProblems(outOfOrder, "1.0.0")).not.toEqual([]);
		expect(headingProblems(good, "1.0.1")).toContain(
			'"# Cosmoxyn Loom 1.0.1" is missing or out of order',
		);
		const lateHighlights = good
			.replace("## Highlights\n", "")
			.replace("## Checksums", "## Checksums\n## Highlights");
		expect(headingProblems(lateHighlights, "1.0.0")).toHaveLength(1);
	});

	it("placeholders are caught", () => {
		expect(placeholderProblems("All done.")).toEqual([]);
		for (const body of [
			"TODO: write",
			"TBD",
			"XXX",
			"<placeholder>",
			"<Your Name>",
		]) {
			expect(placeholderProblems(body)).toHaveLength(1);
		}
	});

	it("SHA256SUMS lines parse strictly", () => {
		const sums = parseSha256Sums(
			`${sha}  Cosmoxyn-Loom-1.0.0-mac-intel.dmg\n${"b".repeat(64)}  SHA256SUMS-not.txt\n`,
		);
		expect(sums.get("Cosmoxyn-Loom-1.0.0-mac-intel.dmg")).toBe(sha);
		expect(sums.size).toBe(2);
		expect(() => parseSha256Sums(`${sha} one-space.dmg`)).toThrow(/line 1/);
		expect(() => parseSha256Sums("nothex  file")).toThrow(/line 1/);
	});

	it("extracts Markdown and HTML links with their text", () => {
		const links = extractLinks(
			[
				"See [the guide](./INSTALL.md) and [mail](mailto:a@b.c) or [top](#top).",
				'![Banner](docs/assets/banner.png "Banner")',
				'<a href="https://github.com/o/r/releases/latest"><img src="x.svg" alt="Download for Mac"></a>',
				'<a href="LICENSE">Licence</a>',
			].join("\n"),
		);
		expect(links).toEqual([
			{ text: "the guide", url: "./INSTALL.md" },
			{ text: "mail", url: "mailto:a@b.c" },
			{ text: "top", url: "#top" },
			{ text: "Banner", url: "docs/assets/banner.png" },
			{
				text: "Download for Mac",
				url: "https://github.com/o/r/releases/latest",
			},
			{ text: "Licence", url: "LICENSE" },
		]);
	});

	it("resolves relative links to the branch on GitHub and skips anchors and mail", () => {
		expect(resolveLink("./INSTALL.md", "o/r", "loom")).toBe(
			"https://github.com/o/r/blob/loom/INSTALL.md",
		);
		expect(resolveLink("/docs/a.png", "o/r", "loom")).toBe(
			"https://github.com/o/r/blob/loom/docs/a.png",
		);
		expect(resolveLink("https://example.com/x", "o/r", "loom")).toBe(
			"https://example.com/x",
		);
		expect(resolveLink("#top", "o/r", "loom")).toBeNull();
		expect(resolveLink("mailto:a@b.c", "o/r", "loom")).toBeNull();
	});

	it("download links must point at the latest release", () => {
		expect(
			downloadLinkProblems(
				[
					{ text: "Download", url: "https://github.com/o/r/releases/latest" },
					{ text: "Guide", url: "https://example.com" },
				],
				"o/r",
			),
		).toEqual([]);
		expect(
			downloadLinkProblems(
				[
					{
						text: "Download for Windows",
						url: "https://example.com/setup.exe",
					},
				],
				"o/r",
			),
		).toHaveLength(1);
	});

	it("the repo README passes the download rule and has the version badge", () => {
		const readme = readFileSync(`${repoRoot}README.md`, "utf8");
		const install = readFileSync(`${repoRoot}INSTALL.md`, "utf8");
		expect(downloadLinkProblems(extractLinks(readme), DEFAULT_REPO)).toEqual(
			[],
		);
		expect(downloadLinkProblems(extractLinks(install), DEFAULT_REPO)).toEqual(
			[],
		);
		expect(badgeUrl(readme)).toMatch(
			/^https:\/\/img\.shields\.io\/github\/v\/release\//,
		);
	});

	it("the badge check accepts v-prefixed and bare versions", () => {
		expect(badgeShowsVersion("<svg><text>v1.2.0</text></svg>", "1.2.0")).toBe(
			true,
		);
		expect(badgeShowsVersion("<svg><text>1.2.0</text></svg>", "1.2.0")).toBe(
			true,
		);
		expect(badgeShowsVersion("<svg><text>v1.1.9</text></svg>", "1.2.0")).toBe(
			false,
		);
	});

	it("video IDs and tags are read the way the release uses them", () => {
		expect(isVideoId("dQw4w9WgXcQ")).toBe(true);
		expect(isVideoId("short")).toBe(false);
		expect(isVideoId("dQw4w9WgXc!")).toBe(false);
		expect(versionFromTag("loom-v0.2.0")).toBe("0.2.0");
		expect(versionFromTag("0.2.0")).toBe("0.2.0");
	});

	it("mapLimit keeps order and never runs more than the limit at once", async () => {
		let running = 0;
		let peak = 0;
		const results = await mapLimit([5, 1, 4, 2, 3, 0], 4, async (value) => {
			running += 1;
			peak = Math.max(peak, running);
			await new Promise((resolve) => setTimeout(resolve, value));
			running -= 1;
			return value * 2;
		});
		expect(results).toEqual([10, 2, 8, 4, 6, 0]);
		expect(peak).toBeLessThanOrEqual(4);
	});

	it("LOOM_REPO must be an owner/name slug, else the default repo", () => {
		expect(repoSlug("o/r")).toBe("o/r");
		expect(repoSlug(" o.x/r-y_z ")).toBe("o.x/r-y_z");
		expect(repoSlug(undefined)).toBe(DEFAULT_REPO);
		expect(repoSlug("/Users/me/cosmoxyn-loom")).toBe(DEFAULT_REPO);
		expect(repoSlug("o/r/extra")).toBe(DEFAULT_REPO);
	});
});
