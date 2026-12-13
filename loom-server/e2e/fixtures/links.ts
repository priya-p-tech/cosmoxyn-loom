export const PRODUCT_NAME = "Cosmoxyn Loom";
export const DEFAULT_REPO = "priya-p-tech/cosmoxyn-loom";
export const DEFAULT_BRANCH = "loom";

export const NOTE_HEADINGS = [
	"## New",
	"## Improved",
	"## Fixed",
	"## Known issues",
	"## Download",
	"## Install or update",
	"## Checksums",
];

const PLACEHOLDERS = [
	/\b(?:TODO|TBD|XXX|FIXME)\b/,
	/<placeholder>/i,
	/<[A-Za-z]+(?: [A-Za-z]+)+>/,
];

export function repoSlug(value: string | undefined): string {
	const trimmed = value?.trim() ?? "";
	return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(trimmed)
		? trimmed
		: DEFAULT_REPO;
}

export function isVideoId(value: string): boolean {
	return /^[A-Za-z0-9_-]{11}$/.test(value);
}

export function versionFromTag(tag: string): string {
	return tag.replace(/^loom-v/, "");
}

export function releaseAssetNames(version: string): string[] {
	const base = `Cosmoxyn-Loom-${version}`;
	return [
		`${base}-mac-apple-silicon.dmg`,
		`${base}-mac-intel.dmg`,
		`${base}-windows-x64-setup.exe`,
		`${base}-mac-apple-silicon.zip`,
		`${base}-mac-intel.zip`,
		`${base}-windows-x64.zip`,
		`${base}-all-platforms.zip`,
		"SHA256SUMS.txt",
	].sort();
}

export function parseSha256Sums(text: string): Map<string, string> {
	const sums = new Map<string, string>();
	const lines = text.split(/\r?\n/).filter((line) => line.trim() !== "");
	for (const [index, line] of lines.entries()) {
		const match = /^([0-9a-f]{64}) {2}(\S(?:.*\S)?)$/.exec(line);
		if (!match?.[1] || !match[2]) {
			throw new Error(
				`SHA256SUMS.txt line ${index + 1} is not "<sha256>  <name>"`,
			);
		}
		sums.set(match[2], match[1]);
	}
	return sums;
}

// Notes made from docs/releases/v<version>.md (D146) have their own sections;
// the script always appends Download and Checksums after them.
export const BODY_NOTE_HEADINGS = ["## Download", "## Checksums"];

export function headingProblems(body: string, version: string): string[] {
	const lines = body.split(/\r?\n/).map((line) => line.trimEnd());
	const fromChangelog = lines.includes("## New");
	const expected = [
		`# ${PRODUCT_NAME} ${version}`,
		...(fromChangelog ? NOTE_HEADINGS : BODY_NOTE_HEADINGS),
	];
	const problems: string[] = [];
	let cursor = 0;
	for (const heading of expected) {
		const found = lines.indexOf(heading, cursor);
		if (found === -1) {
			problems.push(`"${heading}" is missing or out of order`);
			continue;
		}
		cursor = found + 1;
	}
	const title = lines.indexOf(expected[0] ?? "");
	const highlights = lines.indexOf("## Highlights");
	const firstSection = lines.indexOf("## New");
	if (
		fromChangelog &&
		highlights !== -1 &&
		(highlights < title || highlights > firstSection)
	) {
		problems.push('"## Highlights" must come between the title and "## New"');
	}
	return problems;
}

export function placeholderProblems(body: string): string[] {
	return PLACEHOLDERS.flatMap((pattern) => {
		const match = pattern.exec(body);
		return match ? [`placeholder "${match[0]}" in the release notes`] : [];
	});
}

export interface DocLink {
	text: string;
	url: string;
}

function stripTags(html: string): string {
	const alts = [...html.matchAll(/\balt="([^"]*)"/g)].map((match) => match[1]);
	const text = html.replace(/<[^>]*>/g, " ");
	return [text, ...alts].join(" ").replace(/\s+/g, " ").trim();
}

export function extractLinks(source: string): DocLink[] {
	const links: DocLink[] = [];
	for (const match of source.matchAll(
		/\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g,
	)) {
		if (match[2]) links.push({ text: match[1] ?? "", url: match[2] });
	}
	for (const match of source.matchAll(
		/<a\b[^>]*\bhref="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g,
	)) {
		if (match[1])
			links.push({ text: stripTags(match[2] ?? ""), url: match[1] });
	}
	return links;
}

export function resolveLink(
	url: string,
	repo: string,
	branch: string,
): string | null {
	const trimmed = url.trim();
	if (trimmed === "" || trimmed.startsWith("#") || /^mailto:/i.test(trimmed)) {
		return null;
	}
	if (/^https?:\/\//i.test(trimmed)) return trimmed;
	const path = trimmed.replace(/^\.\//, "").replace(/^\//, "");
	return `https://github.com/${repo}/blob/${branch}/${path}`;
}

export function downloadLinkProblems(links: DocLink[], repo: string): string[] {
	const latest = `https://github.com/${repo}/releases/latest`;
	return links
		.filter((link) => /download/i.test(link.text))
		.filter((link) => !link.url.startsWith(latest))
		.map((link) => `"${link.text}" links to ${link.url}, not ${latest}`);
}

export function badgeUrl(readme: string): string | undefined {
	return /https:\/\/img\.shields\.io\/github\/v\/release\/[^"')\s]+/.exec(
		readme,
	)?.[0];
}

export function badgeShowsVersion(svg: string, version: string): boolean {
	return svg.includes(`v${version}`) || svg.includes(version);
}

export async function mapLimit<T, R>(
	items: T[],
	limit: number,
	work: (item: T) => Promise<R>,
): Promise<R[]> {
	const results: R[] = new Array(items.length);
	let next = 0;
	const runners = Array.from(
		{ length: Math.min(limit, items.length) },
		async () => {
			while (next < items.length) {
				const index = next;
				next += 1;
				results[index] = await work(items[index] as T);
			}
		},
	);
	await Promise.all(runners);
	return results;
}
