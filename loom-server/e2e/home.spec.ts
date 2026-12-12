import type { Page } from "@playwright/test";
import { routeFakeYouTube, YOUTUBE_HOSTS_RE } from "./fixtures/fake-youtube.js";
import { signInAt } from "./fixtures/fakeGoogle.js";
import { expect, signInContext, test } from "./fixtures/harness.js";
import {
	closeSeed,
	resetDb,
	seedComment,
	seedUser,
	seedVideo,
} from "./fixtures/seed.js";

const DOWNLOAD_URL =
	"https://github.com/priya-p-tech/cosmoxyn-loom/releases/latest";
const PAGE_SIZE = 24;

let requests: string[] = [];

test.beforeEach(async ({ page }) => {
	await resetDb();
	requests = [];
	await routeFakeYouTube(page);
	page.on("request", (request) => requests.push(request.url()));
});

test.afterEach(async () => {
	const leaving = requests.filter(
		(url) =>
			!url.startsWith("http://127.0.0.1:") && !YOUTUBE_HOSTS_RE.test(url),
	);
	expect(leaving, "no request leaves 127.0.0.1").toEqual([]);
});

test.afterAll(async () => {
	await closeSeed();
});

function cards(page: Page) {
	return page.getByTestId("video-card");
}

function minutesAgo(minutes: number): Date {
	return new Date(Date.now() - minutes * 60_000);
}

async function teamFixture(anaId: string) {
	const olu = await seedUser({ email: "olu@cosmoxyn.com", name: "Olu Owner" });
	const mineLong = await seedVideo(anaId, {
		title: "Invoice flow walkthrough",
		durationSec: 3725,
		createdAt: minutesAgo(10),
	});
	const mineShort = await seedVideo(anaId, {
		title: "Quick fix demo",
		durationSec: 134,
		createdAt: minutesAgo(20),
	});
	const payroll = await seedVideo(olu.id, {
		title: "Payroll run",
		durationSec: 60,
		createdAt: minutesAgo(30),
	});
	const sync = await seedVideo(olu.id, {
		title: "Weekly sync",
		transcript: "We talked about the invoice backlog",
		createdAt: minutesAgo(40),
	});
	await seedVideo(olu.id, { title: "Deleted invoice", deleted: true });
	await seedComment(mineLong.id, olu.id, { body: "Nice", timeSec: 5 });
	return { olu, mineLong, mineShort, payroll, sync };
}

test("HP-01: signed out, sign in from the home page, land on / with the empty state", async ({
	page,
	e2e,
}) => {
	await page.goto("/");
	await expect(
		page.getByRole("heading", { name: "Sign in to Cosmoxyn Loom" }),
	).toBeVisible();
	await page.getByRole("link", { name: "Sign in with Google" }).click();
	await signInAt(page, { email: "hana@cosmoxyn.com", name: "Hana Ito" });
	await expect(page).toHaveURL(`${e2e.baseUrl}/`);

	await expect(page.getByTestId("user-name")).toHaveText("Hana Ito");
	await expect(page.getByTestId("user-email")).toHaveText("hana@cosmoxyn.com");
	await expect(page.getByTestId("avatar-initials")).toHaveText("HI");
	await expect(page.getByRole("button", { name: "Sign Out" })).toBeVisible();
	await expect(
		page.getByRole("link", { name: "Cosmoxyn Loom" }),
	).toHaveAttribute("href", "/");

	await expect(page.getByRole("tab", { name: "My videos" })).toHaveAttribute(
		"aria-selected",
		"true",
	);
	await expect(page.getByTestId("empty-mine")).toContainText(
		"No videos yet — record in the Cosmoxyn Loom app and click Share to YouTube",
	);
	await expect(
		page.getByRole("link", { name: "Download the app" }),
	).toHaveAttribute("href", DOWNLOAD_URL);
	await expect(cards(page)).toHaveCount(0);
	await expect(page.getByTestId("search-form")).toBeHidden();

	await page.getByRole("button", { name: "Sign Out" }).click();
	await expect(
		page.getByRole("heading", { name: "Sign in to Cosmoxyn Loom" }),
	).toBeVisible();
});

test("HP-02: My videos shows only mine; Team shows everyone with owners and searches", async ({
	page,
	e2e,
}) => {
	const ana = await signInContext(
		page.context(),
		e2e.baseUrl,
		"ana@cosmoxyn.com",
		"Ana Rao",
	);
	const { mineLong, mineShort, payroll, sync } = await teamFixture(ana.id);

	await page.goto("/");
	await expect(cards(page)).toHaveCount(2);
	await expect(page.getByTestId("card-title")).toHaveText([
		"Invoice flow walkthrough",
		"Quick fix demo",
	]);
	await expect(page.getByTestId("card-owner")).toHaveCount(0);
	const first = cards(page).first();
	await expect(first).toHaveAttribute("href", `/v/${mineLong.id}`);
	await expect(first.getByTestId("card-duration")).toHaveText("1:02:05");
	await expect(cards(page).nth(1).getByTestId("card-duration")).toHaveText(
		"2:14",
	);
	await expect(first.getByTestId("card-comments")).toHaveText("1 comment");
	await expect(cards(page).nth(1).getByTestId("card-comments")).toHaveText(
		"No comments",
	);
	await expect(first.getByTestId("card-date")).toHaveText("10 minutes ago");
	await expect(first.getByTestId("card-date")).toHaveAttribute("title", /\d/);
	await expect(first.getByTestId("card-thumb")).toHaveCount(0);
	const thumbs = requests.filter((url) =>
		url.startsWith("https://i.ytimg.com/"),
	);
	expect(thumbs).toContain(
		`https://i.ytimg.com/vi/${mineLong.youtubeVideoId}/mqdefault.jpg`,
	);

	await page.getByRole("tab", { name: "Team videos" }).click();
	await expect(page).toHaveURL(`${e2e.baseUrl}/?tab=team`);
	await expect(cards(page)).toHaveCount(4);
	await expect(page.getByTestId("card-owner")).toHaveText([
		"Ana Rao",
		"Ana Rao",
		"Olu Owner",
		"Olu Owner",
	]);

	const searches = () =>
		requests.filter((url) => /\/api\/videos\?.*\bq=/.test(url)).length;
	const search = page.getByRole("searchbox", { name: "Search team videos" });
	await search.pressSequentially("invoice", { delay: 10 });
	await expect(page).toHaveURL(`${e2e.baseUrl}/?tab=team&q=invoice`);
	await expect(cards(page)).toHaveCount(2);
	await expect(page.getByTestId("card-title")).toHaveText([
		"Invoice flow walkthrough",
		"Weekly sync",
	]);
	expect(searches(), "the search is debounced to one request").toBe(1);
	await expect(cards(page).nth(1)).toHaveAttribute("href", `/v/${sync.id}`);

	await search.fill("no such video here");
	await expect(page.getByTestId("empty-search")).toHaveText("No videos match");
	await expect(cards(page)).toHaveCount(0);
	await expect(page.getByTestId("empty-mine")).toBeHidden();

	await search.fill("payroll");
	await expect(page).toHaveURL(`${e2e.baseUrl}/?tab=team&q=payroll`);
	await expect(cards(page)).toHaveCount(1);
	await page.reload();
	await expect(page.getByRole("tab", { name: "Team videos" })).toHaveAttribute(
		"aria-selected",
		"true",
	);
	await expect(search).toHaveValue("payroll");
	await expect(cards(page)).toHaveCount(1);
	await expect(cards(page).first()).toHaveAttribute("href", `/v/${payroll.id}`);

	await page.getByRole("tab", { name: "My videos" }).click();
	await expect(page).toHaveURL(`${e2e.baseUrl}/`);
	await expect(cards(page)).toHaveCount(2);
	await expect(cards(page).nth(1)).toHaveAttribute(
		"href",
		`/v/${mineShort.id}`,
	);
});

test("HP-03: Load More pages through the team list", async ({ page, e2e }) => {
	const ana = await signInContext(
		page.context(),
		e2e.baseUrl,
		"ana@cosmoxyn.com",
		"Ana Rao",
	);
	const total = PAGE_SIZE + 6;
	for (let i = 0; i < total; i++) {
		await seedVideo(ana.id, {
			title: `Video ${String(i).padStart(2, "0")}`,
			createdAt: minutesAgo(i + 1),
		});
	}
	await page.goto("/?tab=team");
	await expect(cards(page)).toHaveCount(PAGE_SIZE);
	const more = page.getByRole("button", { name: "Load More" });
	await expect(more).toBeVisible();
	await more.click();
	await expect(cards(page)).toHaveCount(total);
	await expect(more).toBeHidden();
	await expect(cards(page).nth(PAGE_SIZE)).toBeFocused();
	await expect(page.getByTestId("card-title").last()).toHaveText(
		`Video ${total - 1}`,
	);
	const titles = await page.getByTestId("card-title").allTextContents();
	expect(new Set(titles).size).toBe(total);
});

test("HP-04: opening a card lands on the watch page", async ({ page, e2e }) => {
	const ana = await signInContext(
		page.context(),
		e2e.baseUrl,
		"ana@cosmoxyn.com",
		"Ana Rao",
	);
	const { payroll } = await teamFixture(ana.id);
	await page.goto("/?tab=team");
	await page.getByRole("link", { name: /Payroll run/ }).click();
	await expect(page).toHaveURL(`${e2e.baseUrl}/v/${payroll.id}`);
	await expect(page.getByTestId("video-title")).toHaveText("Payroll run");
	await page.getByRole("link", { name: "Cosmoxyn Loom" }).click();
	await expect(page).toHaveURL(`${e2e.baseUrl}/`);
});

test("HP-05: the tabs and cards work from the keyboard with a visible focus ring", async ({
	page,
	e2e,
}) => {
	const ana = await signInContext(
		page.context(),
		e2e.baseUrl,
		"ana@cosmoxyn.com",
		"Ana Rao",
	);
	const { mineLong } = await teamFixture(ana.id);
	await page.goto("/");
	await expect(cards(page)).toHaveCount(2);

	const mine = page.getByRole("tab", { name: "My videos" });
	const team = page.getByRole("tab", { name: "Team videos" });
	await expect(team).toHaveAttribute("tabindex", "-1");
	await page.keyboard.press("Tab");
	await expect(
		page.getByRole("link", { name: "Skip to content" }),
	).toBeFocused();
	await page.keyboard.press("Tab");
	await expect(page.getByRole("link", { name: "Cosmoxyn Loom" })).toBeFocused();
	await page.keyboard.press("Tab");
	await expect(page.getByRole("button", { name: "Sign Out" })).toBeFocused();
	await page.keyboard.press("Tab");
	await expect(mine).toBeFocused();

	await page.keyboard.press("ArrowRight");
	await expect(team).toBeFocused();
	await expect(team).toHaveAttribute("aria-selected", "true");
	await expect(mine).toHaveAttribute("aria-selected", "false");
	await expect(page).toHaveURL(`${e2e.baseUrl}/?tab=team`);
	await expect(cards(page)).toHaveCount(4);

	await page.keyboard.press("Home");
	await expect(mine).toBeFocused();
	await expect(cards(page)).toHaveCount(2);
	await page.keyboard.press("End");
	await expect(team).toBeFocused();
	await page.keyboard.press("ArrowLeft");
	await expect(mine).toBeFocused();
	await expect(page.getByTestId("panel-videos")).toHaveAttribute(
		"aria-labelledby",
		"tab-mine",
	);
	await expect(cards(page)).toHaveCount(2);

	await page.keyboard.press("Tab");
	const firstCard = cards(page).first();
	await expect(firstCard).toBeFocused();
	const outline = await firstCard.evaluate((node) => {
		const style = getComputedStyle(node);
		return { style: style.outlineStyle, width: style.outlineWidth };
	});
	expect(outline.style).toBe("solid");
	expect(Number.parseFloat(outline.width)).toBeGreaterThanOrEqual(2);
	await page.keyboard.press("Enter");
	await expect(page).toHaveURL(`${e2e.baseUrl}/v/${mineLong.id}`);
});

test("HP-06: titles and names with HTML show as text", async ({
	page,
	e2e,
}) => {
	const ana = await signInContext(
		page.context(),
		e2e.baseUrl,
		"ana@cosmoxyn.com",
		`<img src=x onerror="window.__xss=1">Ana`,
	);
	const title = `<img src=x onerror="window.__xss=2"></script><script>window.__xss=3</script>`;
	await seedVideo(ana.id, { title });
	await page.goto("/");
	await expect(page.getByTestId("card-title")).toHaveText(title);
	await expect(page.getByTestId("user-name")).toHaveText(
		`<img src=x onerror="window.__xss=1">Ana`,
	);
	expect(await page.evaluate(() => "__xss" in window)).toBe(false);
	await expect(page.locator("img[src='x']")).toHaveCount(0);
});

test("HP-07: signing in from a team search link lands back on that search", async ({
	page,
	e2e,
}) => {
	const owner = await seedUser({ email: "olu@cosmoxyn.com", name: "Olu" });
	await seedVideo(owner.id, { title: "Invoice flow walkthrough" });
	await seedVideo(owner.id, { title: "Payroll run" });
	await page.goto("/?tab=team&q=invoice%20flow");
	await page.getByRole("link", { name: "Sign in with Google" }).click();
	await signInAt(page, { email: "ana@cosmoxyn.com", name: "Ana Rao" });
	await expect(page).toHaveURL(`${e2e.baseUrl}/?tab=team&q=invoice%20flow`);
	await expect(
		page.getByRole("searchbox", { name: "Search team videos" }),
	).toHaveValue("invoice flow");
	await expect(cards(page)).toHaveCount(1);
	await expect(page.getByTestId("card-title")).toHaveText(
		"Invoice flow walkthrough",
	);
});

test("HP-08: an expired session shows Sign In Again on the next list call", async ({
	page,
	e2e,
}) => {
	const ana = await signInContext(
		page.context(),
		e2e.baseUrl,
		"ana@cosmoxyn.com",
		"Ana Rao",
	);
	await teamFixture(ana.id);
	await page.goto("/");
	await expect(cards(page)).toHaveCount(2);
	await page.context().clearCookies();
	await page.getByRole("tab", { name: "Team videos" }).click();
	await expect(page.getByTestId("signin-again")).toHaveAttribute(
		"href",
		"/auth/web/start?next=%2F%3Ftab%3Dteam",
	);
});
