import { createHash } from "node:crypto";
import { expect, test } from "@playwright/test";
import {
	badgeShowsVersion,
	badgeUrl,
	DEFAULT_BRANCH,
	downloadLinkProblems,
	extractLinks,
	headingProblems,
	isVideoId,
	mapLimit,
	PRODUCT_NAME,
	parseSha256Sums,
	placeholderProblems,
	releaseAssetNames,
	repoSlug,
	resolveLink,
	versionFromTag,
} from "./fixtures/links.js";

const videoId = process.env.LOOM_TEST_VIDEO_ID?.trim() ?? "";
const videoTitle = process.env.LOOM_TEST_VIDEO_TITLE?.trim() ?? "";
const watchUrl = process.env.LOOM_WATCH_URL?.trim() ?? "";
const repo = repoSlug(process.env.LOOM_REPO);
const branch = process.env.LOOM_BRANCH?.trim() || DEFAULT_BRANCH;
const githubToken = process.env.GITHUB_TOKEN?.trim() ?? "";

interface ReleaseAsset {
	name: string;
	browser_download_url: string;
}

interface Release {
	tag_name: string;
	name: string;
	body: string;
	assets: ReleaseAsset[];
}

function githubApiHeaders(): Record<string, string> {
	const headers: Record<string, string> = {
		Accept: "application/vnd.github+json",
		"User-Agent": "cosmoxyn-loom-links",
	};
	if (githubToken !== "") headers.Authorization = `Bearer ${githubToken}`;
	return headers;
}

let releaseRequest: Promise<Release> | undefined;

function latestRelease(): Promise<Release> {
	releaseRequest ??= (async () => {
		const response = await fetch(
			`https://api.github.com/repos/${repo}/releases/latest`,
			{ headers: githubApiHeaders() },
		);
		expect(response.status, `latest release of ${repo}`).toBe(200);
		return (await response.json()) as Release;
	})();
	return releaseRequest;
}

async function rawFile(path: string): Promise<string> {
	const response = await fetch(
		`https://raw.githubusercontent.com/${repo}/${branch}/${path}`,
	);
	expect(response.status, `${path} on ${branch}`).toBe(200);
	return response.text();
}

async function sha256Of(url: string): Promise<string> {
	const response = await fetch(url, { redirect: "follow" });
	expect(response.status, url).toBe(200);
	const hash = createHash("sha256");
	if (response.body) {
		for await (const chunk of response.body) hash.update(chunk);
	}
	return hash.digest("hex");
}

async function linkStatus(url: string): Promise<number> {
	const head = await fetch(url, { method: "HEAD", redirect: "follow" });
	if (head.status !== 405) return head.status;
	const get = await fetch(url, { redirect: "follow" });
	await get.body?.cancel();
	return get.status;
}

test.describe("LNK public links", () => {
	test.skip(
		process.env.LOOM_LINKS !== "1",
		"Set LOOM_LINKS=1 to run the nightly link checks",
	);
	test.skip(
		!isVideoId(videoId),
		"LOOM_TEST_VIDEO_ID (an 11-character YouTube ID) is required",
	);

	test("LNK-01 the test video plays on YouTube while signed out", async ({
		browser,
	}) => {
		test.setTimeout(120_000);
		const context = await browser.newContext();
		const page = await context.newPage();
		await page.goto(`https://youtu.be/${videoId}`, {
			waitUntil: "domcontentloaded",
		});
		if (page.url().includes("consent.youtube.com")) {
			await page
				.getByRole("button", { name: /Accept all|Reject all/ })
				.first()
				.click();
			await page.waitForURL(/youtube\.com\/watch/);
		}
		await expect(page.locator("#movie_player")).toBeVisible({
			timeout: 30_000,
		});
		const text = await page.locator("body").innerText();
		expect(text).not.toMatch(/Video unavailable/);
		expect(text).not.toMatch(/Private video/);
		await context.close();
	});

	test("LNK-02 oEmbed knows the test video", async () => {
		test.setTimeout(120_000);
		const response = await fetch(
			`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://youtu.be/${videoId}`)}`,
		);
		test.skip(
			[401, 403, 404].includes(response.status),
			"oEmbed refused for Unlisted; LNK-01 counts",
		);
		expect(response.status).toBe(200);
		const json = (await response.json()) as { title?: string };
		if (videoTitle !== "") expect(json.title).toBe(videoTitle);
	});

	test("LNK-03 the latest release has the standard name and eight files", async () => {
		test.setTimeout(120_000);
		const release = await latestRelease();
		const version = versionFromTag(release.tag_name);
		expect(release.name).toBe(`${PRODUCT_NAME} ${version}`);
		expect(release.assets.map((asset) => asset.name).sort()).toEqual(
			releaseAssetNames(version),
		);
	});

	test("LNK-04 every release file matches SHA256SUMS.txt", async () => {
		test.setTimeout(600_000);
		const release = await latestRelease();
		const sumsAsset = release.assets.find(
			(asset) => asset.name === "SHA256SUMS.txt",
		);
		expect(sumsAsset, "SHA256SUMS.txt asset").toBeDefined();
		if (!sumsAsset) return;
		const sumsResponse = await fetch(sumsAsset.browser_download_url, {
			redirect: "follow",
		});
		expect(sumsResponse.status).toBe(200);
		const sums = parseSha256Sums(await sumsResponse.text());
		const files = release.assets.filter(
			(asset) => asset.name !== "SHA256SUMS.txt",
		);
		for (const asset of files) {
			const expected = sums.get(asset.name);
			expect(
				expected,
				`${asset.name} is listed in SHA256SUMS.txt`,
			).toBeDefined();
			expect(await sha256Of(asset.browser_download_url), asset.name).toBe(
				expected,
			);
		}
	});

	test("LNK-05 the release notes follow the template or a release body", async () => {
		test.setTimeout(120_000);
		const release = await latestRelease();
		const version = versionFromTag(release.tag_name);
		expect(headingProblems(release.body ?? "", version)).toEqual([]);
		expect(placeholderProblems(release.body ?? "")).toEqual([]);
	});

	test("LNK-06 README and INSTALL links all answer", async () => {
		test.setTimeout(120_000);
		const problems: string[] = [];
		for (const file of ["README.md", "INSTALL.md"]) {
			const links = extractLinks(await rawFile(file));
			problems.push(...downloadLinkProblems(links, repo));
			const urls = [
				...new Set(
					links
						.map((link) => resolveLink(link.url, repo, branch))
						.filter((url): url is string => url !== null),
				),
			];
			const statuses = await mapLimit(urls, 4, async (url) => ({
				url,
				status: await linkStatus(url).catch(() => 0),
			}));
			for (const { url, status } of statuses) {
				if (status === 0 || status >= 400) {
					problems.push(`${file}: ${url} answered ${status}`);
				}
			}
		}
		expect(problems).toEqual([]);
	});

	test("LNK-07 the README version badge shows the latest release", async () => {
		test.setTimeout(120_000);
		const release = await latestRelease();
		const badge = badgeUrl(await rawFile("README.md"));
		expect(badge, "README version badge").toBeDefined();
		if (!badge) return;
		const response = await fetch(badge);
		expect(response.status).toBe(200);
		expect(
			badgeShowsVersion(
				await response.text(),
				versionFromTag(release.tag_name),
			),
		).toBe(true);
	});

	test("LNK-08 a real watch link shows only the sign-in page when signed out", async ({
		browser,
	}) => {
		test.skip(watchUrl === "", "LOOM_WATCH_URL not set");
		test.setTimeout(120_000);
		const context = await browser.newContext();
		const page = await context.newPage();
		const response = await page.goto(watchUrl, { timeout: 120_000 });
		expect(response?.status()).toBe(200);
		await expect(
			page.getByRole("link", { name: "Sign in with Google" }),
		).toBeVisible();
		const html = await page.content();
		expect(html).not.toContain("youtube.com/embed");
		expect(html).not.toContain(videoId);
		await expect(page.locator('meta[property="og:title"]')).toHaveAttribute(
			"content",
			"Cosmoxyn Loom: sign in to watch",
		);
		await context.close();
	});
});
