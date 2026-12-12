export type HomeTab = "mine" | "team";

export const PAGE_SIZE = 24;

const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const WATCH_ID_RE = /^[A-Za-z0-9_-]{16}$/;

export interface OwnerJson {
	name: string | null;
	email: string;
}

export interface VideoCardJson {
	id: string;
	youtubeVideoId: string;
	title: string;
	durationSec: number;
	owner: OwnerJson;
	commentCount: number;
	createdAt: string;
}

export interface VideoListJson {
	items: VideoCardJson[];
	nextCursor: string | null;
}

export function thumbnailUrl(youtubeVideoId: string): string | null {
	return YOUTUBE_ID_RE.test(youtubeVideoId)
		? `https://i.ytimg.com/vi/${youtubeVideoId}/mqdefault.jpg`
		: null;
}

export function watchHref(watchId: string): string | null {
	return WATCH_ID_RE.test(watchId) ? `/v/${watchId}` : null;
}

export function commentLabel(count: number, locale?: string): string {
	if (!(count > 0)) return "No comments";
	const number = new Intl.NumberFormat(locale).format(count);
	return count === 1 ? `${number} comment` : `${number} comments`;
}

export function ownerLabel(owner: OwnerJson): string {
	if (owner.name !== null && owner.name !== "") return owner.name;
	return owner.email !== "" ? owner.email : "Former teammate";
}

export function homePath(tab: HomeTab, q: string): string {
	if (tab !== "team") return "/";
	const query = q.trim();
	return query === ""
		? "/?tab=team"
		: `/?tab=team&q=${encodeURIComponent(query)}`;
}

export function parseHomeSearch(search: string): { tab: HomeTab; q: string } {
	const params = new URLSearchParams(search);
	if (params.get("tab") !== "team") return { tab: "mine", q: "" };
	return { tab: "team", q: (params.get("q") ?? "").trim() };
}

export function listPath(
	tab: HomeTab,
	q: string,
	cursor: string | null,
	limit: number = PAGE_SIZE,
): string {
	const params = new URLSearchParams();
	if (tab === "mine") params.set("owner", "me");
	params.set("limit", String(limit));
	const query = q.trim();
	if (tab === "team" && query !== "") params.set("q", query);
	if (cursor !== null) params.set("cursor", cursor);
	return `/api/videos?${params}`;
}
