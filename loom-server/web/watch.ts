import { ApiFailure, type BannerState, createApi } from "./api.js";
import {
	COMMENT_MAX,
	type CommentJson,
	CommentsView,
	removeComment,
	type UserJson,
	upsertComment,
} from "./comments.js";
import { byTestId, h } from "./dom.js";
import { formatDate, formatTime } from "./format.js";
import { createFreshness } from "./freshness.js";
import { renderMarkers } from "./markers.js";
import { createPlayer } from "./player.js";
import { renderTranscript, type TranscriptSegment } from "./transcript.js";

interface VideoDetail {
	id: string;
	youtubeVideoId: string;
	title: string;
	durationSec: number;
	owner: UserJson;
	recordedAt: string;
	transcript: string | null;
	transcriptSegments: TranscriptSegment[] | null;
}

interface LoomData {
	video: VideoDetail;
	comments: CommentJson[];
	me: { id: string; name: string | null; email: string };
	startAt: number | null;
}

const POLL_MS = 30_000;
const TIME_TICK_MS = 250;
const TRANSCRIPT_TICK_MS = 500;

function readData(): LoomData {
	const node = document.getElementById("loom-data");
	return JSON.parse(node?.textContent ?? "null") as LoomData;
}

function draftKey(videoId: string): string {
	return `loom-draft:${videoId}`;
}

function readDraft(videoId: string): string {
	try {
		return sessionStorage.getItem(draftKey(videoId)) ?? "";
	} catch {
		return "";
	}
}

function writeDraft(videoId: string, value: string) {
	try {
		if (value === "") sessionStorage.removeItem(draftKey(videoId));
		else sessionStorage.setItem(draftKey(videoId), value);
	} catch {}
}

function main() {
	const data = readData();
	const { video } = data;
	const commentsPath = `/api/videos/${encodeURIComponent(video.id)}/comments`;

	const banner = byTestId("status-banner");
	const playerError = byTestId("player-error");
	const markers = byTestId("markers");
	const composer = byTestId<HTMLFormElement>("composer");
	const composerInput = byTestId<HTMLTextAreaElement>("composer-input");
	const composerTime = byTestId("composer-time");
	const composerSubmit = byTestId<HTMLButtonElement>("composer-submit");
	const composerCounter = byTestId("composer-counter");
	const composerError = byTestId("composer-error");
	const commentsList = byTestId<HTMLOListElement>("comments");
	const commentsEmpty = byTestId("comments-empty");
	const transcriptBox = byTestId("transcript");
	const commentsTab = byTestId<HTMLButtonElement>("tab-comments");
	const transcriptTab = byTestId<HTMLButtonElement>("tab-transcript");
	const commentsPanel = document.getElementById("panel-comments");
	const transcriptPanel = document.getElementById("panel-transcript");

	const videoDate = byTestId("video-date");
	videoDate.textContent = formatDate(video.recordedAt);

	let player: ReturnType<typeof createPlayer> | null = null;
	const durationForFormat = () =>
		video.durationSec > 0 ? video.durationSec : (player?.duration() ?? 0);
	const format = (sec: number) => formatTime(sec, durationForFormat());

	function signInAgainHref(): string {
		const time = player?.getTime() ?? 0;
		const next =
			time > 0 ? `${location.pathname}?t=${time}` : location.pathname;
		return `/auth/web/start?next=${encodeURIComponent(next)}`;
	}

	function showBanner(state: BannerState) {
		if (state.kind === "hidden") {
			banner.hidden = true;
			banner.replaceChildren();
			banner.className = "status-banner";
			return;
		}
		banner.hidden = false;
		banner.className = `status-banner is-${state.kind}`;
		if (state.kind === "waking") {
			banner.replaceChildren(
				h("span", { class: "spinner", "aria-hidden": "true" }),
				"Waking the server…",
			);
		} else if (state.kind === "offline") {
			const retry = h(
				"button",
				{ type: "button", class: "button", "data-testid": "banner-retry" },
				"Retry",
			);
			retry.addEventListener("click", state.retry);
			banner.replaceChildren(
				h("span", {}, "Couldn't reach the server."),
				retry,
			);
		} else if (state.kind === "expired") {
			banner.replaceChildren(
				h("span", {}, "Your sign-in expired. Your draft is kept."),
				h(
					"a",
					{
						class: "button",
						href: signInAgainHref(),
						"data-testid": "signin-again",
					},
					"Sign In Again",
				),
			);
		} else {
			banner.replaceChildren(
				h("span", {}, "Too many requests, try again in a minute."),
			);
		}
	}

	const api = createApi({ banner: { show: showBanner } });
	const freshness = createFreshness();

	async function write<T>(run: () => Promise<T>): Promise<T> {
		try {
			return await run();
		} finally {
			freshness.touch();
		}
	}

	function selectTab(which: "comments" | "transcript") {
		const comments = which === "comments";
		commentsTab.setAttribute("aria-selected", String(comments));
		transcriptTab.setAttribute("aria-selected", String(!comments));
		commentsTab.tabIndex = comments ? 0 : -1;
		transcriptTab.tabIndex = comments ? -1 : 0;
		if (commentsPanel) commentsPanel.hidden = !comments;
		if (transcriptPanel) transcriptPanel.hidden = comments;
	}

	commentsTab.addEventListener("click", () => selectTab("comments"));
	transcriptTab.addEventListener("click", () => selectTab("transcript"));
	for (const tab of [commentsTab, transcriptTab]) {
		tab.addEventListener("keydown", (event) => {
			if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
			event.preventDefault();
			const next = tab === commentsTab ? transcriptTab : commentsTab;
			selectTab(next === commentsTab ? "comments" : "transcript");
			next.focus();
		});
	}

	function seek(sec: number) {
		player?.seek(sec);
	}

	function updateTabCount(items: CommentJson[]) {
		const live = items.filter((item) => !item.deleted).length;
		commentsTab.textContent = live > 0 ? `Comments (${live})` : "Comments";
	}

	const view: CommentsView = new CommentsView(
		commentsList,
		commentsEmpty,
		format,
		{
			seek,
			async reply(parentId, body) {
				const created = await write(() =>
					api.post<CommentJson>(commentsPath, { body, parentId }),
				);
				if (created) view.setItems(upsertComment(view.all, created));
			},
			async edit(id, body) {
				const updated = await write(() =>
					api.patch<CommentJson>(`/api/comments/${encodeURIComponent(id)}`, {
						body,
					}),
				);
				if (updated) view.setItems(upsertComment(view.all, updated));
			},
			async remove(id) {
				await write(() =>
					api.delete(`/api/comments/${encodeURIComponent(id)}`),
				);
				view.setItems(removeComment(view.all, id));
			},
		},
		(items) => {
			drawMarkers(items);
			updateTabCount(items);
		},
	);

	function drawMarkers(items: CommentJson[]) {
		renderMarkers(
			markers,
			items,
			player?.duration() ?? video.durationSec,
			format,
			(timeSec) => {
				seek(timeSec);
				selectTab("comments");
				view.highlightAt(timeSec);
			},
		);
	}

	player = createPlayer({
		elementId: "player",
		videoId: video.youtubeVideoId,
		startAt: data.startAt,
		fallbackDurationSec: video.durationSec,
		onReady: () => drawMarkers(view.all),
		onError: (message) => {
			playerError.textContent = message;
			playerError.hidden = false;
		},
	});

	view.setItems(data.comments);
	view.render();
	updateTabCount(view.all);
	drawMarkers(view.all);

	const transcript = renderTranscript(transcriptBox, video, format, seek);
	setInterval(() => {
		if (player?.isPlaying()) transcript.highlight(player.getTime());
	}, TRANSCRIPT_TICK_MS);

	function refreshComposer() {
		const length = [...composerInput.value].length;
		composerCounter.textContent = `${length}/${COMMENT_MAX}`;
	}

	function setComposerError(message: string | null) {
		composerError.textContent = message ?? "";
		composerError.hidden = message === null;
	}

	composerInput.value = readDraft(video.id);
	refreshComposer();
	composerTime.textContent = format(player.getTime());
	setInterval(() => {
		composerTime.textContent = format(player?.getTime() ?? 0);
	}, TIME_TICK_MS);

	composerInput.addEventListener("focus", () => player?.pause());
	composerInput.addEventListener("input", () => {
		player?.pause();
		refreshComposer();
		writeDraft(video.id, composerInput.value);
		if (!composerError.hidden) setComposerError(null);
	});
	composerInput.addEventListener("keydown", (event) => {
		if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
			event.preventDefault();
			composer.requestSubmit();
		}
	});

	let posting = false;
	composer.addEventListener("submit", async (event) => {
		event.preventDefault();
		if (posting) return;
		const body = composerInput.value.trim();
		if (body === "") {
			setComposerError("Write a comment first.");
			composerInput.focus();
			return;
		}
		posting = true;
		setComposerError(null);
		composerSubmit.disabled = true;
		composerSubmit.textContent = "Posting…";
		composerInput.readOnly = true;
		const timeSec = player?.getTime() ?? 0;
		try {
			const created = await write(() =>
				api.post<CommentJson>(commentsPath, { body, timeSec }),
			);
			if (created) view.setItems(upsertComment(view.all, created));
			composerInput.value = "";
			writeDraft(video.id, "");
			refreshComposer();
		} catch (error) {
			if (error instanceof ApiFailure && error.status === 401) {
				setComposerError(null);
			} else {
				setComposerError(
					error instanceof Error ? error.message : "Couldn't post.",
				);
			}
		} finally {
			posting = false;
			composerSubmit.disabled = false;
			composerSubmit.textContent = "Post Comment";
			composerInput.readOnly = false;
		}
	});

	async function poll() {
		if (document.visibilityState !== "visible") return;
		const isFresh = freshness.snapshot();
		try {
			const result = await api.get<{ items: CommentJson[] }>(commentsPath, {
				quiet: true,
			});
			if (!result || !isFresh()) return;
			freshness.touch();
			view.setItems(result.items);
		} catch {}
	}

	setInterval(poll, POLL_MS);
	document.addEventListener("visibilitychange", () => {
		if (document.visibilityState === "visible") void poll();
	});
}

main();
