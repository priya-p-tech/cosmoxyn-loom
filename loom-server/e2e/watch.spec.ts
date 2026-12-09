import type { Page } from "@playwright/test";
import {
	FAKE_IFRAME_API_JS,
	fakeCalls,
	fakeYT,
	routeFakeYouTube,
	waitForFakePlayer,
	YOUTUBE_HOSTS_RE,
} from "./fixtures/fake-youtube.js";
import { signInAt } from "./fixtures/fakeGoogle.js";
import { expect, signInContext, test } from "./fixtures/harness.js";
import {
	closeSeed,
	deleteSessions,
	resetDb,
	seedComment,
	seedUser,
	seedVideo,
} from "./fixtures/seed.js";

const EMBED_MESSAGE =
	"YouTube won't play this video here: the owner turned off embedding, or YouTube blocked it.";
const REMOVED_MESSAGE = "This video was removed from YouTube or is private.";
const THIRTY_DAYS_SEC = 30 * 24 * 60 * 60;

let requests: string[] = [];

function trackRequests(page: Page) {
	page.on("request", (request) => requests.push(request.url()));
}

test.beforeAll(async () => {
	await resetDb();
	expect(FAKE_IFRAME_API_JS).toContain("onYouTubeIframeAPIReady");
});

test.afterAll(async () => {
	await closeSeed();
});

test.beforeEach(async ({ page }) => {
	requests = [];
	await routeFakeYouTube(page);
	trackRequests(page);
});

test.afterEach(async () => {
	const leaving = requests.filter(
		(url) =>
			!url.startsWith("http://127.0.0.1:") && !YOUTUBE_HOSTS_RE.test(url),
	);
	expect(leaving, "WP-35: no request leaves 127.0.0.1").toEqual([]);
});

async function ownerVideo(options: Parameters<typeof seedVideo>[1] = {}) {
	const owner = await seedUser({
		email: "owner@cosmoxyn.com",
		name: "Olu Owner",
	});
	return seedVideo(owner.id, options);
}

async function openSignedIn(
	page: Page,
	baseUrl: string,
	path: string,
	email = "ana@cosmoxyn.com",
	name: string | null = "Ana Rao",
) {
	const person = await signInContext(page.context(), baseUrl, email, name);
	await page.goto(path);
	await waitForFakePlayer(page);
	return person;
}

async function markerLeft(page: Page, time: number): Promise<number> {
	const style =
		(await page
			.locator(`[data-testid="marker"][data-time="${time}"]`)
			.getAttribute("style")) ?? "";
	const match = /left:\s*([\d.]+)%/.exec(style);
	return match?.[1] ? Number(match[1]) : Number.NaN;
}

async function seekCalls(page: Page): Promise<number[]> {
	return (await fakeCalls(page))
		.filter((call) => call.name === "seekTo")
		.map((call) => Number(call.args[0]));
}

test("WP-20, WP-22: signed out, sign in with Google, land on the video", async ({
	page,
	context,
	e2e,
}) => {
	const video = await ownerVideo({ title: "Quarterly numbers" });
	await page.goto(`/v/${video.id}`);
	await expect(
		page.getByRole("heading", { name: "Sign in to watch" }),
	).toBeVisible();
	await expect(page.getByText("Quarterly numbers")).toHaveCount(0);
	await page.getByRole("link", { name: "Sign in with Google" }).click();
	await signInAt(page, { email: "ana@cosmoxyn.com", name: "Ana Rao" });
	await expect(page).toHaveURL(`${e2e.baseUrl}/v/${video.id}`);
	await expect(page.getByTestId("video-title")).toHaveText("Quarterly numbers");
	await expect(page.getByTestId("fake-yt")).toBeAttached();

	const cookie = (await context.cookies()).find(
		(c) => c.name === "loom_session",
	);
	expect(cookie?.httpOnly).toBe(true);
	expect(cookie?.sameSite).toBe("Lax");
	const expected = Date.now() / 1000 + THIRTY_DAYS_SEC;
	expect(Math.abs((cookie?.expires ?? 0) - expected)).toBeLessThan(120);
});

test("WP-21: a Gmail account gets the company-account page and no cookie", async ({
	page,
	context,
}) => {
	const video = await ownerVideo();
	await page.goto(`/v/${video.id}`);
	await page.getByRole("link", { name: "Sign in with Google" }).click();
	await signInAt(page, { email: "ana@gmail.com", hd: "" });
	await expect(
		page.getByRole("heading", { name: "Use your company account" }),
	).toBeVisible();
	const cookies = await context.cookies();
	expect(cookies.find((c) => c.name === "loom_session")).toBeUndefined();
});

test("WP-23: ?t=134 starts the player at 134", async ({ page, e2e }) => {
	const video = await ownerVideo();
	await openSignedIn(page, e2e.baseUrl, `/v/${video.id}?t=134`);
	const calls = await fakeCalls(page);
	const constructed = calls.find((call) => call.name === "constructor");
	expect(constructed?.args[0]).toMatchObject({
		videoId: video.youtubeVideoId,
		playerVars: { start: 134, playsinline: 1, rel: 0 },
	});
});

test("WP-24: comment at the paused time with Ctrl+Enter, then a marker", async ({
	page,
	e2e,
}) => {
	const video = await ownerVideo({ durationSec: 312 });
	await openSignedIn(page, e2e.baseUrl, `/v/${video.id}`);
	await fakeYT(page, "setPlaying", 1);
	await fakeYT(page, "setTime", 134);
	await expect(page.getByTestId("composer-time")).toHaveText("2:14");
	await page.getByTestId("composer-input").focus();
	const posted = page.waitForRequest(
		(request) =>
			request.method() === "POST" &&
			request.url().endsWith(`/api/videos/${video.id}/comments`),
	);
	await page.getByTestId("composer-input").fill("The total looks wrong");
	await page.getByTestId("composer-input").press("Control+Enter");
	const request = await posted;
	expect(request.postDataJSON()).toEqual({
		body: "The total looks wrong",
		timeSec: 134,
	});
	const calls = await fakeCalls(page);
	expect(calls.some((call) => call.name === "pauseVideo")).toBe(true);

	const comment = page.getByTestId("comment").filter({
		hasText: "The total looks wrong",
	});
	await expect(comment.getByTestId("comment-time")).toHaveText("2:14");
	await expect(page.getByTestId("composer-input")).toHaveValue("");
	await expect(
		page.locator('[data-testid="marker"][data-time="134"]'),
	).toHaveAttribute("aria-label", "1 comment at 2:14");
	expect(await markerLeft(page, 134)).toBeCloseTo((134 / 312) * 100, 1);
});

test("WP-25: marker, comment time and transcript line all seek", async ({
	page,
	e2e,
}) => {
	const video = await ownerVideo({
		transcriptSegments: [
			{ startSec: 1, endSec: 4, text: "Hello team" },
			{ startSec: 12.4, endSec: 15, text: "Open the invoice page" },
		],
	});
	const raj = await seedUser({ email: "raj@cosmoxyn.com", name: "Raj" });
	await seedComment(video.id, raj.id, { body: "Look here", timeSec: 134 });
	await openSignedIn(page, e2e.baseUrl, `/v/${video.id}`);

	await page.locator('[data-testid="marker"][data-time="134"]').click();
	await expect(
		page.getByTestId("comment").filter({ hasText: "Look here" }),
	).toHaveClass(/is-highlighted/);
	await page.getByTestId("comment-time").first().click();
	await page.getByRole("tab", { name: "Transcript" }).click();
	await page
		.getByTestId("transcript-line")
		.filter({ hasText: "Open the invoice page" })
		.click();
	expect(await seekCalls(page)).toEqual([134, 134, 12]);
});

test("WP-26: reply, edit and delete your own; no edit or delete on others'", async ({
	page,
	e2e,
}) => {
	const video = await ownerVideo();
	const raj = await seedUser({ email: "raj@cosmoxyn.com", name: "Raj" });
	await seedComment(video.id, raj.id, { body: "Raj's note", timeSec: 20 });
	const ana = await signInContext(
		page.context(),
		e2e.baseUrl,
		"ana@cosmoxyn.com",
		"Ana Rao",
	);
	await seedComment(video.id, ana.id, { body: "Mine to edit", timeSec: 30 });
	await seedComment(video.id, ana.id, { body: "Mine to delete", timeSec: 40 });
	await page.goto(`/v/${video.id}`);
	await waitForFakePlayer(page);

	const rajs = page.getByTestId("comment").filter({ hasText: "Raj's note" });
	await expect(rajs.getByTestId("comment-reply")).toBeVisible();
	await expect(rajs.getByTestId("comment-edit")).toHaveCount(0);
	await expect(rajs.getByTestId("comment-delete")).toHaveCount(0);

	await rajs.getByTestId("comment-reply").click();
	await expect(page.getByTestId("reply-input")).toBeFocused();
	await page.getByTestId("reply-input").fill("Agreed, fixing it");
	await rajs
		.locator(".reply-form")
		.getByRole("button", { name: "Reply" })
		.click();
	await expect(rajs.locator(".replies").getByTestId("comment-body")).toHaveText(
		"Agreed, fixing it",
	);

	const mine = page
		.locator('[data-testid="comment"]')
		.filter({ hasText: "Mine to edit" });
	await mine.getByTestId("comment-edit").click();
	await page.getByTestId("edit-input").fill("Edited words");
	await page.getByRole("button", { name: "Save" }).click();
	const edited = page
		.getByTestId("comment")
		.filter({ hasText: "Edited words" });
	await expect(edited.getByTestId("comment-edited")).toHaveText("(edited)");

	const doomed = page
		.getByTestId("comment")
		.filter({ hasText: "Mine to delete" });
	await doomed.getByTestId("comment-delete").click();
	await expect(doomed.getByTestId("comment-delete-confirm")).toBeVisible();
	await doomed.getByTestId("comment-delete-confirm").click();
	await expect(
		page.getByTestId("comment").filter({ hasText: "Mine to delete" }),
	).toHaveCount(0);

	await page.reload();
	await waitForFakePlayer(page);
	await expect(
		page.getByTestId("comment").filter({ hasText: "Edited words" }),
	).toHaveCount(1);
	await expect(
		page.getByTestId("comment").filter({ hasText: "Mine to delete" }),
	).toHaveCount(0);
});

test("WP-27: a second teammate sees the first one's comment and marker", async ({
	page,
	browser,
	e2e,
	forwardedFor,
}) => {
	const video = await ownerVideo({ durationSec: 600 });
	await openSignedIn(page, e2e.baseUrl, `/v/${video.id}`);
	await fakeYT(page, "setTime", 90);
	await page.getByTestId("composer-input").fill("Check 1:30");
	await page.getByTestId("composer-submit").click();
	await expect(
		page.getByTestId("comment").filter({ hasText: "Check 1:30" }),
	).toBeVisible();

	const other = await browser.newContext({
		baseURL: e2e.baseUrl,
		extraHTTPHeaders: { "x-forwarded-for": forwardedFor },
	});
	const pageB = await other.newPage();
	await routeFakeYouTube(pageB);
	trackRequests(pageB);
	await signInContext(other, e2e.baseUrl, "bo@cosmoxyn.com", "Bo");
	await pageB.goto(`/v/${video.id}`);
	await waitForFakePlayer(pageB);
	const seen = pageB.getByTestId("comment").filter({ hasText: "Check 1:30" });
	await expect(seen.getByTestId("comment-time")).toHaveText("1:30");
	await expect(seen.getByTestId("comment-edit")).toHaveCount(0);
	await expect(
		pageB.locator('[data-testid="marker"][data-time="90"]'),
	).toBeVisible();
	await other.close();
});

test("WP-28: player errors say why the video won't play", async ({
	page,
	e2e,
}) => {
	const video = await ownerVideo();
	await openSignedIn(page, e2e.baseUrl, `/v/${video.id}`);
	await expect(page.getByTestId("player-error")).toBeHidden();
	await fakeYT(page, "fireError", 150);
	await expect(page.getByTestId("player-error")).toHaveText(EMBED_MESSAGE);
	await page.reload();
	await waitForFakePlayer(page);
	await fakeYT(page, "fireError", 100);
	await expect(page.getByTestId("player-error")).toHaveText(REMOVED_MESSAGE);
});

test("WP-29: HTML in titles and comments stays text", async ({ page, e2e }) => {
	const payload = `<img src=x onerror="window.__xss=1">`;
	const video = await ownerVideo({ title: payload });
	const raj = await seedUser({ email: "raj@cosmoxyn.com", name: payload });
	await seedComment(video.id, raj.id, { body: payload, timeSec: 3 });
	await openSignedIn(page, e2e.baseUrl, `/v/${video.id}`);
	await expect(page.getByTestId("video-title")).toHaveText(payload);
	await expect(page.getByTestId("comment-body").first()).toHaveText(payload);
	await expect(page.locator("img")).toHaveCount(0);
	expect(
		await page.evaluate(() => (window as unknown as { __xss?: number }).__xss),
	).toBeUndefined();
});

test("WP-30: a slow server shows Waking the server, then the comment posts", async ({
	page,
	e2e,
}) => {
	const video = await ownerVideo();
	await page.route(`**/api/videos/${video.id}/comments`, async (route) => {
		if (route.request().method() === "POST") {
			await new Promise((resolve) => setTimeout(resolve, 6_000));
		}
		await route.continue();
	});
	await openSignedIn(page, e2e.baseUrl, `/v/${video.id}`);
	await page.getByTestId("composer-input").fill("Slow but sure");
	await page.getByTestId("composer-submit").click();
	await expect(page.getByTestId("composer-submit")).toHaveText("Posting…");
	await expect(page.getByTestId("status-banner")).toHaveText(
		"Waking the server…",
		{ timeout: 6_000 },
	);
	await expect(
		page.getByTestId("comment").filter({ hasText: "Slow but sure" }),
	).toBeVisible({ timeout: 10_000 });
	await expect(page.getByTestId("status-banner")).toBeHidden();
});

test("WP-31: an expired session keeps the draft and offers Sign in again", async ({
	page,
	e2e,
}) => {
	const video = await ownerVideo();
	const person = await openSignedIn(page, e2e.baseUrl, `/v/${video.id}`);
	await deleteSessions(person.id);
	await page.getByTestId("composer-input").fill("Do not lose me");
	await page.getByTestId("composer-submit").click();
	const again = page.getByTestId("signin-again");
	await expect(again).toBeVisible();
	await expect(again).toHaveAttribute(
		"href",
		`/auth/web/start?next=${encodeURIComponent(`/v/${video.id}`)}`,
	);
	await expect(page.getByTestId("composer-input")).toHaveValue(
		"Do not lose me",
	);
	await page.reload();
	await expect(
		page.getByRole("heading", { name: "Sign in to watch" }),
	).toBeVisible();
});

test("WP-32: an unknown ID says it doesn't exist", async ({ page, e2e }) => {
	await signInContext(page.context(), e2e.baseUrl, "ana@cosmoxyn.com");
	const response = await page.goto("/v/AAAAAAAAAAAAAAAA");
	expect(response?.status()).toBe(404);
	await expect(
		page.getByText("This video doesn't exist or was deleted."),
	).toBeVisible();
});

test("WP-33: no transcript, then a plain transcript without seek buttons", async ({
	page,
	e2e,
}) => {
	const none = await ownerVideo({ transcript: null });
	await openSignedIn(page, e2e.baseUrl, `/v/${none.id}`);
	await page.getByRole("tab", { name: "Transcript" }).click();
	await expect(page.getByTestId("transcript-empty")).toHaveText(
		"No transcript for this video.",
	);

	const plain = await ownerVideo({
		transcript: "First paragraph here\nSecond paragraph here",
	});
	await page.goto(`/v/${plain.id}`);
	await waitForFakePlayer(page);
	await page.getByRole("tab", { name: "Transcript" }).click();
	await expect(page.getByText("Second paragraph here")).toBeVisible();
	await expect(page.getByTestId("transcript-line")).toHaveCount(0);
	await expect(page.getByTestId("transcript-empty")).toHaveCount(0);
});

test("WP-34: a comment at the end of a long video", async ({ page, e2e }) => {
	const video = await ownerVideo({ durationSec: 3725 });
	const raj = await seedUser({ email: "raj@cosmoxyn.com", name: "Raj" });
	await seedComment(video.id, raj.id, { body: "The very end", timeSec: 3725 });
	await openSignedIn(page, e2e.baseUrl, `/v/${video.id}`);
	await expect(page.getByTestId("comment-time")).toHaveText("1:02:05");
	await expect(page.getByTestId("composer-time")).toHaveText("0:00:00");
	expect(await markerLeft(page, 3725)).toBe(100);
});

test("keyboard: tabs move with the arrow keys", async ({ page, e2e }) => {
	const video = await ownerVideo();
	await openSignedIn(page, e2e.baseUrl, `/v/${video.id}`);
	const comments = page.getByRole("tab", { name: /Comments/ });
	const transcript = page.getByRole("tab", { name: "Transcript" });
	await comments.focus();
	await page.keyboard.press("ArrowRight");
	await expect(transcript).toBeFocused();
	await expect(transcript).toHaveAttribute("aria-selected", "true");
	await expect(page.locator("#panel-transcript")).toBeVisible();
	await expect(page.locator("#panel-comments")).toBeHidden();
});

test("a slow poll does not remove a comment posted meanwhile", async ({
	page,
	e2e,
}) => {
	const video = await ownerVideo({ durationSec: 600 });
	let holdNextPoll = false;
	let pollFetched: () => void = () => {};
	let releasePoll: () => void = () => {};
	const fetched = new Promise<void>((resolve) => {
		pollFetched = resolve;
	});
	const released = new Promise<void>((resolve) => {
		releasePoll = resolve;
	});
	await page.route(`**/api/videos/${video.id}/comments`, async (route) => {
		if (route.request().method() !== "GET" || !holdNextPoll) {
			await route.continue();
			return;
		}
		holdNextPoll = false;
		const stale = await route.fetch();
		pollFetched();
		await released;
		await route.fulfill({ response: stale });
	});
	await openSignedIn(page, e2e.baseUrl, `/v/${video.id}`);
	await fakeYT(page, "setTime", 42);

	holdNextPoll = true;
	await page.evaluate(() =>
		document.dispatchEvent(new Event("visibilitychange")),
	);
	await fetched;

	const created = page.waitForResponse(
		(response) =>
			response.request().method() === "POST" &&
			response.url().endsWith(`/api/videos/${video.id}/comments`),
	);
	await page.getByTestId("composer-input").fill("Posted during a poll");
	await page.getByTestId("composer-input").press("Control+Enter");
	expect((await created).status()).toBe(201);
	const comment = page
		.getByTestId("comment")
		.filter({ hasText: "Posted during a poll" });
	await expect(comment).toBeVisible();

	const pollAnswered = page.waitForResponse(
		(response) =>
			response.request().method() === "GET" &&
			response.url().endsWith(`/api/videos/${video.id}/comments`),
	);
	releasePoll();
	await pollAnswered;
	await page.waitForTimeout(500);
	await expect(comment).toBeVisible();
	await expect(
		page.locator('[data-testid="marker"][data-time="42"]'),
	).toBeVisible();
});

test("a retried comment POST after a dropped connection makes one comment", async ({
	page,
	e2e,
}) => {
	const video = await ownerVideo({ durationSec: 600 });
	let dropFirst = true;
	const keys: (string | undefined)[] = [];
	await page.route(`**/api/videos/${video.id}/comments`, async (route) => {
		if (route.request().method() !== "POST") {
			await route.continue();
			return;
		}
		keys.push(route.request().headers()["idempotency-key"]);
		if (dropFirst) {
			dropFirst = false;
			await route.fetch();
			await route.abort("connectionreset");
			return;
		}
		await route.continue();
	});
	await openSignedIn(page, e2e.baseUrl, `/v/${video.id}`);
	await fakeYT(page, "setTime", 30);
	await page.getByTestId("composer-input").fill("Only once please");
	await page.getByTestId("composer-submit").click();
	const comment = page
		.getByTestId("comment")
		.filter({ hasText: "Only once please" });
	await expect(comment).toHaveCount(1, { timeout: 10_000 });
	expect(keys).toHaveLength(2);
	expect(keys[0]).toMatch(/^[0-9a-f]{32}$/);
	expect(keys[1]).toBe(keys[0]);

	await page.reload();
	await waitForFakePlayer(page);
	await expect(
		page.getByTestId("comment").filter({ hasText: "Only once please" }),
	).toHaveCount(1);
	await expect(page.getByRole("tab", { name: /Comments/ })).toHaveText(
		"Comments (1)",
	);
});
