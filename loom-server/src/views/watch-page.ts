import type { CommentJson, VideoDetailJson } from "../serialize.js";
import { escapeHtml, jsonForScript } from "../text.js";
import { page } from "./layout.js";

export interface WatchViewer {
	id: string;
	name: string | null;
	email: string;
}

export interface WatchPageData {
	video: VideoDetailJson;
	comments: CommentJson[];
	me: WatchViewer;
	startAt: number | null;
}

export const SIGN_IN_OG_TITLE = "Cosmoxyn Loom: sign in to watch";

const SERVER_DATE = new Intl.DateTimeFormat("en", {
	dateStyle: "medium",
	timeZone: "UTC",
});

function signInHref(next: string): string {
	return `/auth/web/start?next=${encodeURIComponent(next)}`;
}

export function signInPage(next: string, workspaceDomain: string): string {
	const forVideo = next.startsWith("/v/");
	const title = forVideo ? "Sign in to watch" : "Sign in to Cosmoxyn Loom";
	const intro = forVideo
		? "This video is shared with your team only."
		: "Cosmoxyn Loom is for your team only.";
	return page(
		title,
		`<h1>${escapeHtml(title)}</h1><p>${escapeHtml(intro)} Sign in with your ${escapeHtml(workspaceDomain)} Google account. Your browser stays signed in for 30 days.</p><p><a class="button" href="${escapeHtml(signInHref(next))}">Sign in with Google</a></p>`,
		{
			head: `<meta property="og:title" content="${escapeHtml(SIGN_IN_OG_TITLE)}">`,
		},
	);
}

function signOutForm(label: string): string {
	return `<form method="post" action="/auth/web/signout" class="signout"><button type="submit" class="button-quiet">${escapeHtml(label)}</button></form>`;
}

export function homePage(email: string): string {
	return page(
		"Signed in",
		`<h1>You're signed in</h1><p>Signed in as <strong>${escapeHtml(email)}</strong>. Open a watch link from Slack.</p>${signOutForm("Sign Out")}`,
	);
}

export function notFoundPage(): string {
	return page(
		"Video not found",
		`<h1>Video not found</h1><p>${escapeHtml("This video doesn't exist or was deleted.")} Ask the person who shared the link for a new one.</p><p><a href="/">Go to Cosmoxyn Loom</a></p>`,
	);
}

export function watchPage(data: WatchPageData): string {
	const { video, me } = data;
	const owner = video.owner.name ?? video.owner.email;
	const recorded = new Date(video.recordedAt);
	const body = `<a class="skip-link" href="#main">Skip to content</a>
<header class="topbar"><a class="brand" href="/" translate="no">Cosmoxyn Loom</a><div class="topbar-user"><span class="who" title="${escapeHtml(me.email)}">${escapeHtml(me.name ?? me.email)}</span>${signOutForm("Sign Out")}</div></header>
<main id="main" class="watch-main">
<div class="video-head"><h1 data-testid="video-title">${escapeHtml(video.title)}</h1><p class="meta"><span data-testid="video-owner">${escapeHtml(owner)}</span><span aria-hidden="true"> · </span><time data-testid="video-date" datetime="${escapeHtml(video.recordedAt)}">${escapeHtml(SERVER_DATE.format(recorded))}</time></p></div>
<div class="watch-grid">
<section class="stage" aria-label="Video">
<div class="player-frame" data-testid="player"><div id="player"></div></div>
<div class="player-error" data-testid="player-error" role="alert" hidden></div>
<div class="markers" data-testid="markers" role="group" aria-label="Comments on the timeline"></div>
<form class="composer" data-testid="composer" novalidate>
<label class="composer-label" for="composer-input">Comment at <span class="time-chip is-static" data-testid="composer-time">0:00</span></label>
<textarea id="composer-input" name="comment" data-testid="composer-input" maxlength="2000" rows="3" autocomplete="off" placeholder="Add a comment at this moment…"></textarea>
<div class="composer-foot"><span class="hint">The video pauses while you type. <kbd>Ctrl</kbd>/<kbd>⌘</kbd>&nbsp;+&nbsp;<kbd>Enter</kbd> to post.</span><span class="counter" data-testid="composer-counter">0/2000</span><button type="submit" class="button" data-testid="composer-submit">Post Comment</button></div>
<p class="form-error" data-testid="composer-error" role="alert" hidden></p>
</form>
</section>
<aside class="side" aria-label="Comments and transcript">
<div class="tabs" role="tablist" aria-label="Side panel">
<button type="button" role="tab" id="tab-comments" aria-controls="panel-comments" aria-selected="true" data-testid="tab-comments">Comments</button><button type="button" role="tab" id="tab-transcript" aria-controls="panel-transcript" aria-selected="false" tabindex="-1" data-testid="tab-transcript">Transcript</button>
</div>
<section id="panel-comments" class="panel" role="tabpanel" aria-labelledby="tab-comments"><p class="empty" data-testid="comments-empty" hidden>No comments yet. Pause the video and add the first one.</p><ol class="comment-list" data-testid="comments"></ol></section>
<section id="panel-transcript" class="panel" role="tabpanel" aria-labelledby="tab-transcript" hidden><div data-testid="transcript"></div></section>
</aside>
</div>
</main>
<div class="status-banner" data-testid="status-banner" role="status" aria-live="polite" hidden></div>
<script type="application/json" id="loom-data">${jsonForScript(data)}</script>
<script type="module" src="/static/js/watch.js"></script>`;
	return page(video.title, body, { bodyClass: "watch", bare: true });
}
