import { safePictureUrl } from "../auth/picture.js";
import type { UserDoc } from "../db.js";
import { SEARCH_MAX } from "../schemas.js";
import { escapeHtml, jsonForScript } from "../text.js";
import type { VideoList } from "../video-list.js";
import { page } from "./layout.js";
import { signOutForm } from "./watch-page.js";

export type HomeTab = "mine" | "team";

export const HOME_PAGE_SIZE = 24;

export const DOWNLOAD_URL =
	"https://github.com/priya-p-tech/cosmoxyn-loom/releases/latest";

export interface HomePageData {
	me: { name: string | null; email: string };
	tab: HomeTab;
	q: string;
	pageSize: number;
	list: VideoList;
}

export function initials(name: string | null, email: string): string {
	const parts = (name ?? email)
		.replace(/@.*/, "")
		.split(/[\s._-]+/)
		.filter((part) => part !== "");
	const letters = parts
		.slice(0, 2)
		.map((part) => [...part][0] ?? "")
		.join("");
	return letters.toUpperCase() || "?";
}

function avatar(user: UserDoc): string {
	const letters = `<span class="avatar avatar-initials" data-testid="avatar-initials" aria-hidden="true">${escapeHtml(initials(user.name, user.email))}</span>`;
	const picture = safePictureUrl(user.pictureUrl);
	const image =
		picture === null
			? ""
			: `<img class="avatar-img" data-testid="avatar-img" src="${escapeHtml(picture)}" alt="" width="36" height="36" referrerpolicy="no-referrer" decoding="async">`;
	return `<span class="avatar-wrap">${letters}${image}</span>`;
}

function tab(id: HomeTab, label: string, selected: HomeTab): string {
	const on = id === selected;
	return `<button type="button" role="tab" id="tab-${id}" aria-controls="panel-videos" aria-selected="${on}"${on ? "" : ' tabindex="-1"'} data-testid="tab-${id}">${label}</button>`;
}

export function homePage(user: UserDoc, data: HomePageData): string {
	const name = user.name ?? user.email;
	const team = data.tab === "team";
	const body = `<a class="skip-link" href="#main">Skip to content</a>
<header class="topbar home-topbar">
<a class="brand brand-logo" href="/" translate="no"><img src="/static/favicon.svg" alt="" width="28" height="28">Cosmoxyn Loom</a>
<div class="topbar-user">${avatar(user)}<span class="who-block"><span class="who-name" data-testid="user-name">${escapeHtml(name)}</span><span class="who-email" data-testid="user-email">${escapeHtml(user.email)}</span></span>${signOutForm("Sign Out")}</div>
</header>
<main id="main" class="home-main">
<h1 class="home-title">Videos</h1>
<div class="tabs home-tabs" role="tablist" aria-label="Videos">${tab("mine", "My videos", data.tab)}${tab("team", "Team videos", data.tab)}</div>
<section id="panel-videos" class="home-panel" role="tabpanel" aria-labelledby="tab-${data.tab}" data-testid="panel-videos">
<form class="home-search" role="search" action="/" method="get" data-testid="search-form"${team ? "" : " hidden"}>
<input type="hidden" name="tab" value="team">
<label class="visually-hidden" for="search-input">Search team videos</label>
<input id="search-input" type="search" name="q" value="${escapeHtml(data.q)}" maxlength="${SEARCH_MAX}" placeholder="Search titles and transcripts…" autocomplete="off" spellcheck="false" enterkeyhint="search" data-testid="search-input">
</form>
<p class="list-status" data-testid="list-status" role="status" aria-live="polite"></p>
<ul class="video-grid" data-testid="video-grid" aria-label="${team ? "Team videos" : "My videos"}"></ul>
<div class="empty-state" data-testid="empty-mine" hidden><p>No videos yet — record in the Cosmoxyn Loom app and click Share to YouTube</p><p><a class="button" href="${escapeHtml(DOWNLOAD_URL)}" data-testid="download-app">Download the app</a></p></div>
<p class="empty-state" data-testid="empty-team" hidden>No team videos yet.</p>
<p class="empty-state" data-testid="empty-search" hidden>No videos match</p>
<p class="load-more-row"><button type="button" class="button-quiet" data-testid="load-more" hidden>Load More</button></p>
</section>
</main>
<div class="status-banner" data-testid="status-banner" role="status" aria-live="polite" hidden></div>
<script type="application/json" id="loom-data">${jsonForScript(data)}</script>
<script type="module" src="/static/js/home.js"></script>`;
	return page("Videos", body, { bodyClass: "home", bare: true });
}
