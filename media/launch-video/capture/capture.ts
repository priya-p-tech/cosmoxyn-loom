// Captures the real Cosmoxyn Loom web pages for the launch video.
//
// It starts loom-server (dist/) against MongoDB with the demo data of
// loom-server/e2e/media (fake Google, fake YouTube player, made-up people),
// drives the pages with Playwright and saves PNG states plus the boxes of
// the elements the video's cursor points at, to out/captures/.
//
// Run with loom-server's tsx (see ../README.md): npm run capture
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { Browser, BrowserContext, Locator, Page } from "@playwright/test";
import type { Db } from "mongodb";
import { YOUTUBE_HOSTS_RE } from "../../../loom-server/e2e/fixtures/fake-youtube.js";
import { startFakeGoogle } from "../../../loom-server/e2e/fixtures/fakeGoogle.js";
import {
	baseServerEnv,
	E2E_CLIENT_ID,
	E2E_CLIENT_SECRET,
	spawnServer,
	waitForHealthy,
} from "../../../loom-server/e2e/fixtures/server.js";
import {
	HERO_KEY,
	type SeededDemo,
	seedDemo,
	seedReply,
	TRANSCRIPT_ONLY_WORD,
	VIDEOS,
} from "../../../loom-server/e2e/media/demo-data.js";
import {
	FAKE_PLAYER_JS,
	NO_FOCUS_RING_JS,
	slideHtml,
} from "../../../loom-server/e2e/media/scenes.js";

const SERVER_DIR = fileURLToPath(
	new URL("../../../loom-server/", import.meta.url),
);
const OUT = fileURLToPath(new URL("../out/captures/", import.meta.url));
const require = createRequire(join(SERVER_DIR, "package.json"));
const { chromium } =
	require("@playwright/test") as typeof import("@playwright/test");
const { MongoClient } = require("mongodb") as typeof import("mongodb");
const { MongoMemoryServer } =
	require("mongodb-memory-server") as typeof import("mongodb-memory-server");

const VIEWPORT = { width: 1440, height: 810 };
const SCALE = 2;
const LOGO = readFileSync(join(SERVER_DIR, "public/favicon.svg"), "utf8");
const HERO = VIDEOS.find((video) => video.key === HERO_KEY);
const BILLING = VIDEOS.find((video) => video.key === "billing");
const JUMP_LINE = 72;
const COMMENT = "Could the owner filter work on Team videos too?";
const REPLY = "Yes, same filter bar on both tabs.";
const REMOVED_COMMENT = "Could the owner filter work on Team videos too?";

type Box = { x: number; y: number; w: number; h: number };
interface Shot {
	file: string;
	width: number;
	height: number;
	boxes: Record<string, Box>;
	note?: string;
}
const manifest: Record<string, Shot> = {};

function log(message: string) {
	process.stdout.write(`[capture] ${message}\n`);
}

async function freePort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const server = createServer();
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const address = server.address();
			const port = typeof address === "object" && address ? address.port : 0;
			server.close(() => resolve(port));
		});
	});
}

interface Frames {
	images: Map<string, Buffer>;
	byVideo: Record<string, { at: number; src: string }[]>;
}

/** Slide frames for the fake player, as the harness makes them. */
async function renderFrames(browser: Browser): Promise<Frames> {
	const context = await browser.newContext({
		viewport: { width: 1280, height: 720 },
		deviceScaleFactor: 1.5,
	});
	const page = await context.newPage();
	const images = new Map<string, Buffer>();
	const byVideo: Frames["byVideo"] = {};
	mkdirSync(join(OUT, "slides"), { recursive: true });
	for (const [index, video] of VIDEOS.entries()) {
		const list: { at: number; src: string }[] = [];
		for (const [n, frame] of video.frames.entries()) {
			await page.setContent(slideHtml(frame.slide, LOGO, index));
			await page.evaluate(() => document.fonts.ready);
			const image = await page.screenshot({ type: "png" });
			const src = `https://i.ytimg.com/vi/${video.youtubeVideoId}/loom-frame-${n}.png`;
			images.set(src, image);
			if (n === 0) {
				images.set(
					`https://i.ytimg.com/vi/${video.youtubeVideoId}/mqdefault.jpg`,
					image,
				);
			}
			if (video.key === HERO_KEY) {
				writeFileSync(join(OUT, "slides", `roadmap-${frame.at}.png`), image);
			}
			list.push({ at: frame.at, src });
		}
		byVideo[video.youtubeVideoId] = list;
	}
	await context.close();
	return { images, byVideo };
}

interface Server {
	baseUrl: string;
	db: Db;
	seeded: SeededDemo;
	stop(): Promise<void>;
}

async function startServer(): Promise<Server> {
	const external = process.env.MONGODB_TEST_URI;
	const memory = external ? null : await MongoMemoryServer.create();
	const mongoUri = memory?.getUri() ?? external ?? "";
	const dbName = `loom_launch_video_${Date.now()}`;
	const google = await startFakeGoogle({
		port: 0,
		clientId: E2E_CLIENT_ID,
		clientSecret: E2E_CLIENT_SECRET,
	});
	const port = await freePort();
	const server = spawnServer(
		baseServerEnv({
			port,
			mongoUri,
			db: dbName,
			googleUrl: google.url,
			stateSecret: randomBytes(32).toString("base64"),
		}),
	);
	const client = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 5_000 });
	const stop = async () => {
		await server.stop();
		await google.close();
		try {
			await client.db(dbName).dropDatabase();
		} catch {}
		await client.close();
		await memory?.stop();
	};
	try {
		await Promise.race([
			waitForHealthy(server.url, 30_000),
			server.exited.then(({ code }) => {
				throw new Error(`server exited with ${code}: ${server.logs()}`);
			}),
		]);
		await client.connect();
		const db = client.db(dbName);
		const seeded = await seedDemo(db);
		// The video's own comment at 1:12 is typed on screen, so the seeded
		// copy of it (and its reply) is taken out first.
		const removed = await db
			.collection("comments")
			.findOne({ body: REMOVED_COMMENT });
		if (removed) {
			const gone = await db
				.collection("comments")
				.deleteMany({ $or: [{ _id: removed._id }, { parentId: removed._id }] });
			await db
				.collection("videos")
				.updateOne(
					{ _id: removed.videoId },
					{ $inc: { commentCount: -gone.deletedCount } },
				);
		}
		log(`server on ${server.url}, database ${dbName}`);
		return { baseUrl: server.url, db, seeded, stop };
	} catch (error) {
		await stop();
		throw error;
	}
}

async function appContext(
	browser: Browser,
	server: Server,
	frames: Frames,
	signedIn: boolean,
): Promise<BrowserContext> {
	const context = await browser.newContext({
		viewport: VIEWPORT,
		deviceScaleFactor: SCALE,
		colorScheme: "dark",
		locale: "en-US",
		timezoneId: "America/New_York",
		bypassCSP: true,
		baseURL: server.baseUrl,
	});
	if (signedIn) {
		await context.addCookies([
			{
				name: "loom_session",
				value: server.seeded.sessionToken,
				url: server.baseUrl,
				httpOnly: true,
				sameSite: "Lax",
			},
		]);
	}
	await context.addInitScript(
		`window.__loomMediaFrames = ${JSON.stringify(frames.byVideo)};`,
	);
	await context.addInitScript(NO_FOCUS_RING_JS);
	await context.route(YOUTUBE_HOSTS_RE, (route) => {
		const url = route.request().url();
		if (url.startsWith("https://www.youtube.com/iframe_api")) {
			return route.fulfill({
				status: 200,
				contentType: "text/javascript",
				body: FAKE_PLAYER_JS,
			});
		}
		const image = frames.images.get(url.split("?")[0] ?? url);
		if (image !== undefined) {
			return route.fulfill({
				status: 200,
				contentType: "image/png",
				body: image,
			});
		}
		return route.fulfill({ status: 404, body: "" });
	});
	return context;
}

async function settle(page: Page) {
	await page.waitForLoadState("networkidle");
	await page.evaluate(async () => {
		await document.fonts.ready;
		await Promise.all(
			[...document.images].map((image) =>
				image.complete ? null : image.decode().catch(() => null),
			),
		);
	});
	await sleep(300);
}

async function boxOf(target: Locator): Promise<Box> {
	const box = await target.evaluate((element) => {
		const r = element.getBoundingClientRect();
		return {
			x: r.x + window.scrollX,
			y: r.y + window.scrollY,
			w: r.width,
			h: r.height,
		};
	});
	return box;
}

async function boxes(
	targets: Record<string, Locator>,
): Promise<Record<string, Box>> {
	const out: Record<string, Box> = {};
	for (const [name, target] of Object.entries(targets)) {
		if ((await target.count()) === 0) continue;
		out[name] = await boxOf(target.first());
	}
	return out;
}

/** Freezes the fake player at a time, so a still shows exactly that time. */
async function freezePlayer(page: Page, time: number, playing: boolean) {
	await page.evaluate(
		([t, p]) => {
			const state = (
				window as unknown as {
					__fakePlayer: { time: number; playerState: number };
				}
			).__fakePlayer;
			state.time = t as number;
			state.playerState = p ? 1 : 2;
		},
		[time, playing] as const,
	);
	await sleep(160);
}

async function shoot(
	page: Page,
	name: string,
	targets: Record<string, Locator>,
	options: { fullPage?: boolean; clip?: Box; note?: string } = {},
) {
	const file = `${name}.png`;
	// A click into the comment box scrolls the page; the sticky side panel
	// would then sit lower in a full-page still than in the one before it.
	await page.evaluate(() => window.scrollTo(0, 0));
	await sleep(120);
	const found = await boxes(targets);
	const size = await page.evaluate(() => ({
		width: document.documentElement.scrollWidth,
		height: document.documentElement.scrollHeight,
	}));
	if (options.clip) {
		await page.screenshot({
			path: join(OUT, file),
			clip: {
				x: options.clip.x,
				y: options.clip.y,
				width: options.clip.w,
				height: options.clip.h,
			},
			fullPage: true,
		});
		manifest[name] = {
			file,
			width: options.clip.w,
			height: options.clip.h,
			boxes: { ...found, clip: options.clip },
			note: options.note,
		};
	} else {
		await page.screenshot({
			path: join(OUT, file),
			fullPage: options.fullPage ?? false,
		});
		manifest[name] = {
			file,
			width: VIEWPORT.width,
			height: options.fullPage ? size.height : VIEWPORT.height,
			boxes: found,
			note: options.note,
		};
	}
	log(`${file}`);
}

async function playerReady(page: Page) {
	await page.waitForFunction(
		() =>
			(window as unknown as { __fakePlayer?: { ready: boolean } }).__fakePlayer
				?.ready === true,
	);
}

async function captureWatch(browser: Browser, server: Server, frames: Frames) {
	const context = await appContext(browser, server, frames, true);
	const page = await context.newPage();
	const watchId = server.seeded.watchIds[HERO_KEY];
	await page.goto(`/v/${watchId}`);
	await playerReady(page);
	await settle(page);
	await page.mouse.move(1300, 780);
	const line = page.locator(
		`[data-testid="transcript-line"][data-time="${JUMP_LINE}"]`,
	);
	const common = {
		tabTranscript: page.getByTestId("tab-transcript"),
		tabComments: page.getByTestId("tab-comments"),
		player: page.getByTestId("player"),
		markers: page.getByTestId("markers"),
		composer: page.getByTestId("composer"),
		composerInput: page.getByTestId("composer-input"),
		composerSubmit: page.getByTestId("composer-submit"),
		composerTime: page.getByTestId("composer-time"),
		side: page.locator(".side"),
		title: page.getByTestId("video-title"),
		playerTime: page.locator(".fp-time"),
		playerTrack: page.locator(".fp-track"),
	};
	await freezePlayer(page, 0, false);
	await shoot(page, "watch-open", common, { fullPage: true });

	await page.getByTestId("tab-transcript").click();
	await sleep(500);
	await freezePlayer(page, 0, false);
	await shoot(
		page,
		"watch-transcript",
		{ ...common, line },
		{ fullPage: true },
	);

	await line.click();
	await sleep(400);
	await freezePlayer(page, JUMP_LINE + 0.2, true);
	await shoot(page, "watch-jump", { ...common, line }, { fullPage: true });

	await page.getByTestId("composer-input").click();
	await sleep(400);
	await freezePlayer(page, JUMP_LINE + 0.4, false);
	await shoot(page, "watch-focus", { ...common, line }, { fullPage: true });

	// Typing: the composer box only, one still per two letters.
	const composerBox = await boxOf(page.getByTestId("composer"));
	const pad = 4;
	const clip = {
		x: composerBox.x - pad,
		y: composerBox.y - pad,
		w: composerBox.w + pad * 2,
		h: composerBox.h + pad * 2,
	};
	const steps: number[] = [];
	for (let n = 2; n < COMMENT.length; n += 2) steps.push(n);
	steps.push(COMMENT.length);
	let typed = 0;
	for (const n of steps) {
		await page.keyboard.type(COMMENT.slice(typed, n));
		typed = n;
		await freezePlayer(page, JUMP_LINE + 0.4, false);
		await shoot(page, `type-${String(n).padStart(2, "0")}`, {}, { clip });
	}
	manifest.typing = {
		file: "",
		width: clip.w,
		height: clip.h,
		boxes: { clip },
		note: JSON.stringify(steps),
	};
	await freezePlayer(page, JUMP_LINE + 0.4, false);
	await shoot(page, "watch-typed", { ...common, line }, { fullPage: true });

	await page.getByTestId("composer-submit").click();
	const marker = page.locator(
		`[data-testid="marker"][data-time="${JUMP_LINE}"]`,
	);
	await marker.waitFor();
	await sleep(600);
	await freezePlayer(page, JUMP_LINE + 0.4, false);
	await shoot(
		page,
		"watch-posted",
		{ ...common, line, marker },
		{ fullPage: true },
	);

	await page.getByTestId("tab-comments").click();
	await sleep(500);
	const mine = page.getByTestId("comment").filter({ hasText: COMMENT }).first();
	await page.evaluate(() => {
		const panel = document.querySelector("#panel-comments, .panel");
		if (panel) panel.scrollTop = 0;
	});
	await freezePlayer(page, JUMP_LINE + 0.4, false);
	await shoot(
		page,
		"watch-comments",
		{ ...common, marker, mine, mineTime: mine.getByTestId("comment-time") },
		{ fullPage: true },
	);

	await seedReply(server.db, server.seeded.userIds, COMMENT, "arjun", REPLY);
	await page.evaluate(() =>
		document.dispatchEvent(new Event("visibilitychange")),
	);
	const reply = page.getByTestId("comment-body").filter({ hasText: REPLY });
	await reply.waitFor();
	await sleep(700);
	await freezePlayer(page, JUMP_LINE + 0.4, false);
	await shoot(
		page,
		"watch-reply",
		{
			...common,
			marker,
			mine,
			mineTime: mine.getByTestId("comment-time"),
			reply,
		},
		{ fullPage: true },
	);
	await context.close();
}

async function captureHome(browser: Browser, server: Server, frames: Frames) {
	const context = await appContext(browser, server, frames, true);
	const page = await context.newPage();
	await page.goto("/");
	await page.getByTestId("video-card").first().waitFor();
	await settle(page);
	await page.mouse.move(1300, 780);
	const targets = {
		tabTeam: page.getByTestId("tab-team"),
		tabMine: page.getByTestId("tab-mine"),
		search: page.getByTestId("search-input"),
		grid: page.getByTestId("video-grid"),
		firstCard: page.getByTestId("video-card"),
	};
	await shoot(page, "home-mine", targets);
	await page.getByTestId("tab-team").click();
	await page.getByTestId("card-owner").first().waitFor();
	await settle(page);
	await shoot(page, "home-team", targets);

	await page.getByTestId("search-input").click();
	const searchBox = await boxOf(page.getByTestId("search-input"));
	const clip = {
		x: searchBox.x - 4,
		y: searchBox.y - 4,
		w: searchBox.w + 8,
		h: searchBox.h + 8,
	};
	await shoot(page, "search-0", {}, { clip });
	for (let n = 1; n <= TRANSCRIPT_ONLY_WORD.length; n++) {
		await page
			.getByTestId("search-input")
			.fill(TRANSCRIPT_ONLY_WORD.slice(0, n));
		await shoot(page, `search-${n}`, {}, { clip });
	}
	const expected = VIDEOS.filter(
		(video) =>
			video.title.toLowerCase().includes(TRANSCRIPT_ONLY_WORD) ||
			video.transcript?.some((l) =>
				l.text.toLowerCase().includes(TRANSCRIPT_ONLY_WORD),
			),
	).length;
	await page.waitForFunction(
		(count) =>
			document.querySelectorAll('[data-testid="video-card"]').length === count,
		expected,
	);
	await settle(page);
	await shoot(page, "home-results", {
		...targets,
		card: page.getByTestId("video-card"),
	});

	await page.getByTestId("video-card").first().click();
	await page.waitForURL(/\/v\//);
	await playerReady(page);
	await settle(page);
	await page.getByTestId("tab-transcript").click();
	await sleep(500);
	await freezePlayer(page, 0, false);
	const spoken = page
		.getByTestId("transcript-line")
		.filter({ hasText: TRANSCRIPT_ONLY_WORD })
		.first();
	// The box of the searched word itself, for the highlight.
	const word = await spoken.evaluate((element, needle) => {
		const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			const at = (node.textContent ?? "").toLowerCase().indexOf(needle);
			if (at < 0) continue;
			const range = document.createRange();
			range.setStart(node, at);
			range.setEnd(node, at + needle.length);
			const r = range.getBoundingClientRect();
			return { x: r.x + scrollX, y: r.y + scrollY, w: r.width, h: r.height };
		}
		return null;
	}, TRANSCRIPT_ONLY_WORD);
	if (word === null) throw new Error("searched word not on the page");
	await shoot(
		page,
		"billing-transcript",
		{
			tabTranscript: page.getByTestId("tab-transcript"),
			spoken,
			side: page.locator(".side"),
			player: page.getByTestId("player"),
			title: page.getByTestId("video-title"),
		},
		{ note: BILLING?.title },
	);
	manifest["billing-transcript"].boxes.word = word;
	await context.close();
}

async function captureSignedOut(
	browser: Browser,
	server: Server,
	frames: Frames,
) {
	const context = await appContext(browser, server, frames, false);
	const page = await context.newPage();
	await page.goto(`/v/${server.seeded.watchIds[HERO_KEY]}`);
	await settle(page);
	await shoot(page, "signed-out", {
		button: page.getByRole("link", { name: "Sign in with Google" }),
		heading: page.locator("h1"),
		card: page.locator("h1").locator("xpath=.."),
	});
	await context.close();
}

async function main() {
	if (HERO === undefined || BILLING === undefined)
		throw new Error("demo data changed");
	rmSync(OUT, { recursive: true, force: true });
	mkdirSync(OUT, { recursive: true });
	const browser = await chromium.launch();
	let server: Server | null = null;
	try {
		const frames = await renderFrames(browser);
		server = await startServer();
		await captureSignedOut(browser, server, frames);
		await captureWatch(browser, server, frames);
		await captureHome(browser, server, frames);
		writeFileSync(
			join(OUT, "manifest.json"),
			`${JSON.stringify({ viewport: VIEWPORT, scale: SCALE, shots: manifest }, null, "\t")}\n`,
		);
		log(`manifest.json, ${Object.keys(manifest).length} shots`);
	} finally {
		await browser.close();
		await server?.stop();
	}
}

main().catch((error: unknown) => {
	process.stderr.write(
		`[capture] ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
	);
	process.exit(1);
});
