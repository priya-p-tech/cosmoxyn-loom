import { ApiFailure, createApi } from "./api.js";
import { createBanner } from "./banner.js";
import { byTestId, h } from "./dom.js";
import { formatDate, formatRelative, formatTime } from "./format.js";
import {
	commentLabel,
	type HomeTab,
	homePath,
	listPath,
	ownerLabel,
	thumbnailUrl,
	type VideoCardJson,
	type VideoListJson,
	watchHref,
} from "./library.js";

interface HomeData {
	me: { name: string | null; email: string };
	tab: HomeTab;
	q: string;
	pageSize: number;
	list: VideoListJson;
}

const SEARCH_DEBOUNCE_MS = 300;
const TAB_LABELS: Record<HomeTab, string> = {
	mine: "My videos",
	team: "Team videos",
};

function readData(): HomeData {
	const node = document.getElementById("loom-data");
	return JSON.parse(node?.textContent ?? "null") as HomeData;
}

function keepInitialsWhenPictureFails() {
	const image = document.querySelector<HTMLImageElement>(
		'[data-testid="avatar-img"]',
	);
	if (image === null) return;
	const drop = () => image.remove();
	if (image.complete && image.naturalWidth === 0) drop();
	else image.addEventListener("error", drop, { once: true });
}

function thumbnail(src: string | null): HTMLImageElement | null {
	if (src === null) return null;
	const image = h("img", {
		src,
		alt: "",
		width: 320,
		height: 180,
		loading: "lazy",
		decoding: "async",
		referrerpolicy: "no-referrer",
		"data-testid": "card-thumb",
	});
	image.addEventListener("error", () => image.remove(), { once: true });
	return image;
}

function card(video: VideoCardJson, showOwner: boolean): HTMLLIElement | null {
	const href = watchHref(video.id);
	if (href === null) return null;
	const thumb = thumbnailUrl(video.youtubeVideoId);
	const meta = h("p", { class: "card-meta" });
	if (showOwner) {
		meta.append(
			h(
				"span",
				{ class: "card-owner", "data-testid": "card-owner" },
				ownerLabel(video.owner),
			),
			h("span", { "aria-hidden": "true" }, " · "),
		);
	}
	meta.append(
		h(
			"time",
			{
				datetime: video.createdAt,
				title: formatDate(video.createdAt),
				"data-testid": "card-date",
			},
			formatRelative(video.createdAt),
		),
		h("span", { "aria-hidden": "true" }, " · "),
		h(
			"span",
			{ "data-testid": "card-comments" },
			commentLabel(video.commentCount),
		),
	);
	return h(
		"li",
		{},
		h(
			"a",
			{
				class: "video-card",
				href,
				"data-testid": "video-card",
				"data-video-id": video.id,
			},
			h(
				"span",
				{ class: "thumb" },
				thumbnail(thumb),
				h(
					"span",
					{ class: "duration", "data-testid": "card-duration" },
					formatTime(video.durationSec, video.durationSec),
				),
			),
			h(
				"span",
				{ class: "card-body" },
				h(
					"span",
					{ class: "card-title", "data-testid": "card-title" },
					video.title,
				),
				meta,
			),
		),
	);
}

function main() {
	const data = readData();
	const state = {
		tab: data.tab,
		q: data.q,
		cursor: data.list.nextCursor,
		seq: 0,
	};

	const tabs: Record<HomeTab, HTMLButtonElement> = {
		mine: byTestId<HTMLButtonElement>("tab-mine"),
		team: byTestId<HTMLButtonElement>("tab-team"),
	};
	const panel = byTestId("panel-videos");
	const searchForm = byTestId<HTMLFormElement>("search-form");
	const searchInput = byTestId<HTMLInputElement>("search-input");
	const status = byTestId("list-status");
	const grid = byTestId<HTMLUListElement>("video-grid");
	const emptyMine = byTestId("empty-mine");
	const emptyTeam = byTestId("empty-team");
	const emptySearch = byTestId("empty-search");
	const loadMore = byTestId<HTMLButtonElement>("load-more");

	const api = createApi({
		banner: {
			show: createBanner(byTestId("status-banner"), {
				expiredText: "Your sign-in expired.",
				signInHref: () =>
					`/auth/web/start?next=${encodeURIComponent(homePath(state.tab, state.q))}`,
			}),
		},
	});

	function showEmptyState() {
		const empty = grid.childElementCount === 0;
		emptyMine.hidden = !(empty && state.tab === "mine");
		emptyTeam.hidden = !(empty && state.tab === "team" && state.q === "");
		emptySearch.hidden = !(empty && state.tab === "team" && state.q !== "");
	}

	function showItems(items: VideoCardJson[], append: boolean): HTMLElement[] {
		if (!append) grid.replaceChildren();
		const added: HTMLElement[] = [];
		for (const video of items) {
			const item = card(video, state.tab === "team");
			if (item === null) continue;
			grid.append(item);
			added.push(item);
		}
		loadMore.hidden = state.cursor === null;
		showEmptyState();
		return added;
	}

	function setBusy(busy: boolean, append: boolean) {
		grid.setAttribute("aria-busy", String(busy));
		loadMore.disabled = busy;
		loadMore.textContent = busy && append ? "Loading…" : "Load More";
		if (!append) status.textContent = busy ? "Loading…" : "";
	}

	async function load(append: boolean) {
		const seq = append ? state.seq : ++state.seq;
		const cursor = append ? state.cursor : null;
		if (!append) {
			grid.replaceChildren();
			loadMore.hidden = true;
			emptyMine.hidden = emptyTeam.hidden = emptySearch.hidden = true;
		}
		setBusy(true, append);
		try {
			const result = await api.get<VideoListJson>(
				listPath(state.tab, state.q, cursor, data.pageSize),
			);
			if (seq !== state.seq || result === null) return;
			state.cursor = result.nextCursor;
			const added = showItems(result.items, append);
			if (append) added[0]?.querySelector("a")?.focus();
			setBusy(false, append);
		} catch (error) {
			if (seq !== state.seq) return;
			setBusy(false, append);
			if (
				error instanceof ApiFailure &&
				(error.status === 401 || error.status === 429)
			) {
				return;
			}
			status.textContent =
				error instanceof Error
					? error.message
					: "Couldn't load videos. Try again.";
		}
	}

	function selectTab(tab: HomeTab) {
		if (tab === state.tab) return;
		state.tab = tab;
		for (const [id, button] of Object.entries(tabs)) {
			const on = id === tab;
			button.setAttribute("aria-selected", String(on));
			button.tabIndex = on ? 0 : -1;
		}
		panel.setAttribute("aria-labelledby", `tab-${tab}`);
		grid.setAttribute("aria-label", TAB_LABELS[tab]);
		searchForm.hidden = tab !== "team";
		history.replaceState(null, "", homePath(tab, state.q));
		void load(false);
	}

	for (const [id, button] of Object.entries(tabs) as [
		HomeTab,
		HTMLButtonElement,
	][]) {
		button.addEventListener("click", () => selectTab(id));
		button.addEventListener("keydown", (event) => {
			let next: HomeTab | null = null;
			if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
				next = id === "mine" ? "team" : "mine";
			} else if (event.key === "Home") {
				next = "mine";
			} else if (event.key === "End") {
				next = "team";
			}
			if (next === null) return;
			event.preventDefault();
			selectTab(next);
			tabs[next].focus();
		});
	}

	let searchTimer: ReturnType<typeof setTimeout> | undefined;

	function applySearch() {
		clearTimeout(searchTimer);
		const q = searchInput.value.trim();
		if (q === state.q) return;
		state.q = q;
		history.replaceState(null, "", homePath(state.tab, q));
		void load(false);
	}

	searchInput.addEventListener("input", () => {
		clearTimeout(searchTimer);
		searchTimer = setTimeout(applySearch, SEARCH_DEBOUNCE_MS);
	});
	searchForm.addEventListener("submit", (event) => {
		event.preventDefault();
		applySearch();
	});

	loadMore.addEventListener("click", () => {
		if (state.cursor !== null) void load(true);
	});

	keepInitialsWhenPictureFails();
	history.replaceState(null, "", homePath(state.tab, state.q));
	showItems(data.list.items, false);
}

main();
