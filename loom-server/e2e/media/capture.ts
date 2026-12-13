import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
	type Browser,
	type BrowserContext,
	chromium,
	type Locator,
	type Page,
} from "@playwright/test";
import { type Db, MongoClient } from "mongodb";
import { MongoMemoryServer } from "mongodb-memory-server";
import { YOUTUBE_HOSTS_RE } from "../fixtures/fake-youtube.js";
import { startFakeGoogle } from "../fixtures/fakeGoogle.js";
import {
	baseServerEnv,
	E2E_CLIENT_ID,
	E2E_CLIENT_SECRET,
	spawnServer,
	waitForHealthy,
} from "../fixtures/server.js";
import {
	EXTRA_VIDEOS,
	HERO_CLICK_LINE,
	HERO_KEY,
	PEOPLE,
	SEARCH_WORD,
	type SeededDemo,
	seedDemo,
	seedReply,
	TRANSCRIPT_ONLY_WORD,
	VIDEOS,
	VIEWER,
} from "./demo-data.js";
import {
	bannerHtml,
	CURSOR_JS,
	chooserHtml,
	compareHtml,
	DIAGRAMS,
	diagramHtml,
	FAKE_PLAYER_JS,
	NO_FOCUS_RING_JS,
	slideHtml,
	socialHtml,
	stepHtml,
} from "./scenes.js";

const PACKAGE_DIR = fileURLToPath(new URL("../../", import.meta.url));
const ASSETS = fileURLToPath(new URL("../../../docs/assets/", import.meta.url));
const SHOTS = join(ASSETS, "screenshots");
const HERO_VIEWPORT = { width: 1280, height: 800 };
const FEATURE_VIEWPORT = { width: 1120, height: 760 };
const GIF_FPS = 15;
const MB = 1024 * 1024;
const LOGO = readFileSync(join(PACKAGE_DIR, "public/favicon.svg"), "utf8");
const ALL_VIDEOS = [...VIDEOS, ...EXTRA_VIDEOS];
const HERO = VIDEOS.find((video) => video.key === HERO_KEY);

const PARTS = [
	"shots",
	"hero",
	"comments",
	"transcript",
	"search",
	"home",
	"steps",
	"brand",
	"diagrams",
	"compare",
] as const;
type Part = (typeof PARTS)[number];
const SERVER_PARTS: Part[] = [
	"shots",
	"hero",
	"comments",
	"transcript",
	"search",
	"home",
	"steps",
];

function log(message: string) {
	process.stdout.write(`[media] ${message}\n`);
}

function selectedParts(): Set<Part> {
	const asked = process.argv
		.slice(2)
		.filter((arg): arg is Part => PARTS.includes(arg as Part));
	return new Set(asked.length > 0 ? asked : PARTS);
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

function requireTool(name: string) {
	try {
		execFileSync("which", [name], { stdio: "ignore" });
	} catch {
		throw new Error(`${name} is not installed (brew install ${name})`);
	}
}

function pngDataUrl(image: Buffer): string {
	return `data:image/png;base64,${image.toString("base64")}`;
}

function sizeLabel(path: string): string {
	const bytes = statSync(path).size;
	return bytes >= MB
		? `${(bytes / MB).toFixed(2)} MB`
		: `${Math.round(bytes / 1024)} KB`;
}

interface Frames {
	images: Map<string, Buffer>;
	byVideo: Record<string, { at: number; src: string }[]>;
	heroTimeline: Buffer;
}

async function renderFrames(browser: Browser): Promise<Frames> {
	const context = await browser.newContext({
		viewport: { width: 1280, height: 720 },
		deviceScaleFactor: 1,
	});
	const page = await context.newPage();
	const images = new Map<string, Buffer>();
	const byVideo: Frames["byVideo"] = {};
	let heroTimeline: Buffer | null = null;
	for (const [index, video] of ALL_VIDEOS.entries()) {
		const list: { at: number; src: string }[] = [];
		for (const [n, frame] of video.frames.entries()) {
			await page.setContent(slideHtml(frame.slide, LOGO, index));
			const image = await page.screenshot({ type: "png" });
			const src = `https://i.ytimg.com/vi/${video.youtubeVideoId}/loom-frame-${n}.png`;
			images.set(src, image);
			if (n === 0) {
				images.set(
					`https://i.ytimg.com/vi/${video.youtubeVideoId}/mqdefault.jpg`,
					image,
				);
			}
			if (video.key === HERO_KEY && frame.slide.kind === "timeline") {
				heroTimeline = image;
			}
			list.push({ at: frame.at, src });
		}
		byVideo[video.youtubeVideoId] = list;
	}
	await context.close();
	if (heroTimeline === null) throw new Error("hero video has no timeline");
	return { images, byVideo, heroTimeline };
}

interface Server {
	baseUrl: string;
	googleUrl: string;
	db: Db;
	seeded: SeededDemo;
	reseed(options?: { manyOfMine?: boolean }): Promise<SeededDemo>;
	stop(): Promise<void>;
}

async function startServer(): Promise<Server> {
	const external = process.env.MONGODB_TEST_URI;
	const memory =
		external === undefined || external === ""
			? await MongoMemoryServer.create()
			: null;
	const mongoUri = memory?.getUri() ?? external ?? "";
	const dbName = `loom_media_${Date.now()}`;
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
			log(`dropped database ${dbName}`);
		} catch (error) {
			log(`could not drop ${dbName}: ${String(error)}`);
		}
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
		const handle: Server = {
			baseUrl: server.url,
			googleUrl: google.url,
			db,
			seeded: await seedDemo(db),
			async reseed(options = {}) {
				handle.seeded = await seedDemo(db, options);
				return handle.seeded;
			},
			stop,
		};
		log(`server on ${server.url}, database ${dbName}`);
		return handle;
	} catch (error) {
		await stop();
		throw error;
	}
}

interface ContextOptions {
	cursor: boolean;
	signedIn?: boolean;
	viewport?: { width: number; height: number };
}

async function appContext(
	browser: Browser,
	server: Server,
	frames: Frames,
	options: ContextOptions,
): Promise<BrowserContext> {
	const context = await browser.newContext({
		viewport: options.viewport ?? HERO_VIEWPORT,
		deviceScaleFactor: 2,
		colorScheme: "dark",
		locale: "en-US",
		bypassCSP: true,
		baseURL: server.baseUrl,
	});
	if (options.signedIn ?? true) {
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
	if (options.cursor) {
		await context.addInitScript(CURSOR_JS);
		await context.addInitScript(NO_FOCUS_RING_JS);
	}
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
	await context.route(
		(url) => url.href.startsWith(`${server.baseUrl}/auth/web/start?`),
		async (route) => {
			const start = await route.fetch({ maxRedirects: 0 });
			const location = start.headers().location ?? "";
			if (!location.startsWith(server.googleUrl)) {
				return route.fulfill({ response: start });
			}
			const chooser = await route.fetch({ url: location, maxRedirects: 0 });
			const hidden =
				/action="\/o\/oauth2\/v2\/auth\/decide">((?:<input type="hidden"[^>]*>)*)/.exec(
					await chooser.text(),
				)?.[1] ?? "";
			const headers: Record<string, string> = {};
			const cookies = start.headers()["set-cookie"];
			if (cookies !== undefined) headers["set-cookie"] = cookies;
			await route.fulfill({
				status: 200,
				contentType: "text/html; charset=utf-8",
				headers,
				body: chooserHtml(
					hidden,
					PEOPLE[VIEWER],
					LOGO,
					`${server.googleUrl}/o/oauth2/v2/auth/decide`,
				),
			});
		},
	);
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
	await sleep(250);
}

async function playerReady(page: Page) {
	await page.waitForFunction(
		() =>
			(window as unknown as { __fakePlayer?: { ready: boolean } }).__fakePlayer
				?.ready === true,
	);
}

async function openWatch(page: Page, server: Server, query = "") {
	const watchId = server.seeded.watchIds[HERO_KEY];
	await page.goto(`/v/${watchId}${query}`);
	await playerReady(page);
	await settle(page);
}

async function captureScreenshots(
	browser: Browser,
	server: Server,
	frames: Frames,
) {
	mkdirSync(SHOTS, { recursive: true });
	const context = await appContext(browser, server, frames, { cursor: false });
	const page = await context.newPage();

	await page.goto("/");
	await page.getByTestId("video-card").first().waitFor();
	await settle(page);
	await page.screenshot({ path: join(SHOTS, "home.png") });

	await page.goto("/?tab=team");
	await page.getByTestId("card-owner").first().waitFor();
	await settle(page);
	await page.screenshot({ path: join(SHOTS, "team.png") });

	await openWatch(page, server, `?t=${HERO_CLICK_LINE}`);
	await page.screenshot({ path: join(SHOTS, "watch.png") });
	await context.close();
	for (const name of ["home", "team", "watch"]) {
		log(`screenshots/${name}.png ${sizeLabel(join(SHOTS, `${name}.png`))}`);
	}
}

async function threadCrop(
	browser: Browser,
	server: Server,
	frames: Frames,
): Promise<Buffer> {
	const context = await appContext(browser, server, frames, { cursor: false });
	const page = await context.newPage();
	await openWatch(page, server);
	const side = await page.locator(".side").boundingBox();
	const thread = await page
		.locator('[data-testid="comments"] > li')
		.first()
		.boundingBox();
	if (side === null || thread === null) throw new Error("no comment thread");
	const crop = await page.screenshot({
		clip: {
			x: side.x,
			y: side.y,
			width: side.width,
			height: thread.y + thread.height - side.y + 8,
		},
	});
	await context.close();
	return crop;
}

class Pointer {
	x: number;
	y: number;
	constructor(
		private readonly page: Page,
		start: { x: number; y: number },
	) {
		this.x = start.x;
		this.y = start.y;
	}

	async glide(x: number, y: number, ms: number) {
		const from = { x: this.x, y: this.y };
		const start = Date.now();
		for (;;) {
			const t = Math.min(1, (Date.now() - start) / ms);
			const ease = t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
			this.x = from.x + (x - from.x) * ease;
			this.y = from.y + (y - from.y) * ease;
			await this.page.mouse.move(this.x, this.y);
			if (t >= 1) return;
			await sleep(12);
		}
	}

	async to(target: Locator, ms: number, fx = 0.5, fy = 0.5) {
		let box = await target.boundingBox();
		if (box === null) throw new Error(`no box for ${target}`);
		const height = this.page.viewportSize()?.height ?? 800;
		if (box.y < 0 || box.y + box.height > height - 8) {
			await target.evaluate((element) =>
				element.scrollIntoView({ behavior: "smooth", block: "nearest" }),
			);
			await sleep(500);
			box = await target.boundingBox();
			if (box === null) throw new Error(`no box for ${target}`);
		}
		await this.glide(box.x + box.width * fx, box.y + box.height * fy, ms);
	}

	async click() {
		await this.page.mouse.down();
		await sleep(60);
		await this.page.mouse.up();
	}

	async clickOn(target: Locator, ms: number, fx = 0.5, fy = 0.5) {
		await this.to(target, ms, fx, fy);
		await sleep(90);
		await this.click();
	}
}

async function scrollPanelTo(target: Locator) {
	await target.evaluate((element) => {
		const panel = element.closest(".panel");
		if (panel === null) return;
		const top =
			element.getBoundingClientRect().top -
			panel.getBoundingClientRect().top +
			panel.scrollTop -
			panel.clientHeight / 2;
		panel.scrollTo({ top, behavior: "smooth" });
	});
	await sleep(450);
}

interface ScreencastFrame {
	t: number;
	path: string;
}

async function screencast(
	context: BrowserContext,
	page: Page,
	dir: string,
	script: () => Promise<void>,
): Promise<ScreencastFrame[]> {
	mkdirSync(dir, { recursive: true });
	const captured: ScreencastFrame[] = [];
	const cdp = await context.newCDPSession(page);
	cdp.on("Page.screencastFrame", (frame) => {
		const path = join(dir, `${String(captured.length).padStart(5, "0")}.jpg`);
		writeFileSync(path, Buffer.from(frame.data, "base64"));
		captured.push({ t: frame.metadata.timestamp ?? Date.now() / 1000, path });
		void cdp
			.send("Page.screencastFrameAck", { sessionId: frame.sessionId })
			.catch(() => {});
	});
	const viewport = page.viewportSize() ?? HERO_VIEWPORT;
	await cdp.send("Page.startScreencast", {
		format: "jpeg",
		quality: 95,
		maxWidth: viewport.width,
		maxHeight: viewport.height,
		everyNthFrame: 1,
	});
	await script();
	const end = Date.now() / 1000;
	await cdp.send("Page.stopScreencast");
	if (captured.length === 0) throw new Error("screencast captured no frames");
	const first = captured[0]?.t ?? end;
	return captured
		.filter((frame) => frame.t <= end)
		.map((frame) => ({ t: frame.t - first, path: frame.path }))
		.concat([{ t: end - first, path: captured.at(-1)?.path ?? "" }]);
}

interface GifOptions {
	width: number;
	maxBytes: number;
	maxSeconds: number;
}

function encodeGif(
	captured: ScreencastFrame[],
	work: string,
	out: string,
	options: GifOptions,
) {
	requireTool("ffmpeg");
	requireTool("gifski");
	const seq = join(work, "seq");
	const png = join(work, "png");
	rmSync(seq, { recursive: true, force: true });
	rmSync(png, { recursive: true, force: true });
	mkdirSync(seq, { recursive: true });
	mkdirSync(png, { recursive: true });
	const duration = captured.at(-1)?.t ?? 0;
	const speed = Math.max(1, duration / options.maxSeconds);
	if (speed > 1.35) {
		throw new Error(
			`${out} recording is ${duration.toFixed(1)} s; shorten the script`,
		);
	}
	const count = Math.floor((duration / speed) * GIF_FPS);
	let cursor = 0;
	for (let i = 0; i < count; i++) {
		const t = (i / GIF_FPS) * speed;
		while (cursor + 1 < captured.length && (captured[cursor + 1]?.t ?? 0) <= t)
			cursor++;
		copyFileSync(
			captured[cursor]?.path ?? "",
			join(seq, `${String(i).padStart(5, "0")}.jpg`),
		);
	}
	execFileSync("ffmpeg", [
		"-loglevel",
		"error",
		"-y",
		"-framerate",
		String(GIF_FPS),
		"-i",
		join(seq, "%05d.jpg"),
		"-vf",
		`scale=${options.width}:-2:flags=lanczos`,
		join(png, "%05d.png"),
	]);
	const files = readdirSync(png)
		.filter((name) => name.endsWith(".png"))
		.sort();
	const last = join(png, files.at(-1) ?? "");
	const first = join(png, files[0] ?? "");
	const fade = 6;
	for (let i = 1; i <= fade; i++) {
		const a = (i / (fade + 1)).toFixed(3);
		execFileSync("ffmpeg", [
			"-loglevel",
			"error",
			"-y",
			"-i",
			last,
			"-i",
			first,
			"-filter_complex",
			`[0][1]blend=all_expr='A*(1-${a})+B*${a}'`,
			join(png, `${String(files.length + i).padStart(5, "0")}.png`),
		]);
	}
	const all = readdirSync(png)
		.filter((name) => name.endsWith(".png"))
		.sort()
		.map((name) => join(png, name));
	for (const quality of [90, 82, 74, 66, 58]) {
		execFileSync("gifski", [
			"--quiet",
			"--fps",
			String(GIF_FPS),
			"--width",
			String(options.width),
			"--quality",
			String(quality),
			"-o",
			out,
			...all,
		]);
		log(
			`${out.replace(ASSETS, "")}: ${all.length} frames, ${(all.length / GIF_FPS).toFixed(1)} s (recorded ${duration.toFixed(1)} s, ${speed.toFixed(2)}x), quality ${quality}, ${sizeLabel(out)}`,
		);
		if (statSync(out).size <= options.maxBytes) return;
	}
	throw new Error(`${out} is still too large at the lowest quality`);
}

interface Recording {
	name: string;
	viewport: { width: number; height: number };
	width: number;
	maxBytes: number;
	maxSeconds: number;
	manyOfMine?: boolean;
	signedIn?: boolean;
	prepare(page: Page, server: Server): Promise<void>;
	script(page: Page, pointer: Pointer, server: Server): Promise<void>;
}

async function record(
	browser: Browser,
	server: Server,
	frames: Frames,
	work: string,
	recording: Recording,
) {
	await server.reseed({ manyOfMine: recording.manyOfMine ?? false });
	const context = await appContext(browser, server, frames, {
		cursor: true,
		signedIn: recording.signedIn ?? true,
		viewport: recording.viewport,
	});
	const page = await context.newPage();
	const pointer = new Pointer(page, {
		x: recording.viewport.width * 0.6,
		y: recording.viewport.height * 0.58,
	});
	await recording.prepare(page, server);
	await page.mouse.move(pointer.x, pointer.y);
	await sleep(300);
	const captured = await screencast(
		context,
		page,
		join(work, recording.name, "raw"),
		() => recording.script(page, pointer, server),
	);
	await context.close();
	encodeGif(
		captured,
		join(work, recording.name),
		join(ASSETS, `${recording.name}.gif`),
		{
			width: recording.width,
			maxBytes: recording.maxBytes,
			maxSeconds: recording.maxSeconds,
		},
	);
}

async function waitForCards(page: Page, word: string) {
	const expected = VIDEOS.filter(
		(video) =>
			video.title.toLowerCase().includes(word) ||
			video.transcript?.some((line) => line.text.toLowerCase().includes(word)),
	).length;
	await page.waitForFunction(
		(count) =>
			document.querySelectorAll('[data-testid="video-card"]').length === count,
		expected,
	);
}

async function waitForNewMarker(page: Page): Promise<string> {
	const known = (HERO?.comments ?? [])
		.map((comment) => comment.timeSec)
		.filter((time) => time !== null)
		.map(String);
	const handle = await page.waitForFunction(
		(seeded) =>
			[...document.querySelectorAll('[data-testid="marker"]')]
				.map((marker) => marker.getAttribute("data-time") ?? "")
				.find((time) => !seeded.includes(time)) ?? false,
		known,
	);
	return String(await handle.jsonValue());
}

async function waitForPlayerTime(page: Page, sec: number) {
	await page.waitForFunction(
		(target) =>
			((window as unknown as { __fakePlayer?: { time: number } }).__fakePlayer
				?.time ?? 0) >= target,
		sec,
		{ polling: 16 },
	);
}

const heroRecording: Recording = {
	name: "hero",
	viewport: HERO_VIEWPORT,
	width: 1200,
	maxBytes: 5_900_000,
	maxSeconds: 14.5,
	async prepare(page) {
		await page.goto("/");
		await page.getByTestId("video-card").first().waitFor();
		await settle(page);
	},
	async script(page, pointer) {
		await sleep(800);
		await pointer.clickOn(page.getByTestId("tab-team"), 550);
		await page.getByTestId("card-owner").first().waitFor();
		await sleep(550);

		await pointer.clickOn(page.getByTestId("search-input"), 500, 0.25);
		await page.keyboard.type(SEARCH_WORD, { delay: 75 });
		await waitForCards(page, SEARCH_WORD);
		await sleep(700);

		await pointer.clickOn(
			page.getByTestId("video-card").filter({ hasText: HERO?.title ?? "" }),
			550,
			0.5,
			0.4,
		);
		await page.waitForURL(/\/v\//);
		await playerReady(page);
		await sleep(600);

		await pointer.clickOn(page.getByTestId("tab-transcript"), 550);
		await sleep(300);
		const line = page.locator(
			`[data-testid="transcript-line"][data-time="${HERO_CLICK_LINE}"]`,
		);
		await scrollPanelTo(line);
		await pointer.clickOn(line, 500, 0.35);
		await sleep(1050);

		await pointer.clickOn(page.getByTestId("composer-input"), 500, 0.3);
		await sleep(200);
		await page.keyboard.type("Can the sales team join the offline beta?", {
			delay: 22,
		});
		await sleep(200);
		await pointer.clickOn(page.getByTestId("composer-submit"), 450);
		const fresh = await waitForNewMarker(page);
		await sleep(450);

		await pointer.clickOn(
			page.locator(`[data-testid="marker"][data-time="${fresh}"]`),
			550,
		);
		await sleep(600);

		const thread = page
			.getByTestId("comment")
			.filter({ hasText: "Resumable uploads would have saved" })
			.first();
		await pointer.clickOn(thread.getByTestId("comment-reply").first(), 500);
		await page.getByTestId("reply-input").waitFor();
		await sleep(200);
		await page.keyboard.type("Same here. Happy to test the beta.", {
			delay: 22,
		});
		await sleep(200);
		await pointer.clickOn(
			page.locator(".reply-form").getByRole("button", { name: "Reply" }),
			400,
		);
		await page
			.getByTestId("comment-body")
			.filter({ hasText: "Happy to test the beta" })
			.waitFor();
		await sleep(1100);
	},
};

const COMMENT_TEXT = "Can we ship this today?";

const featureRecordings: Recording[] = [
	{
		name: "comments",
		viewport: FEATURE_VIEWPORT,
		width: 960,
		maxBytes: 3_900_000,
		maxSeconds: 9.3,
		async prepare(page, server) {
			await openWatch(page, server, "?t=70");
		},
		async script(page, pointer, server) {
			await sleep(500);
			await pointer.clickOn(page.locator(".fp-btn"), 550);
			await waitForPlayerTime(page, 72.05);
			await pointer.click();
			await sleep(350);
			await pointer.clickOn(page.getByTestId("composer-input"), 500, 0.3);
			await sleep(150);
			await page.keyboard.type(COMMENT_TEXT, { delay: 40 });
			await sleep(200);
			await pointer.clickOn(page.getByTestId("composer-submit"), 450);
			const fresh = await waitForNewMarker(page);
			await pointer.to(
				page.locator(`[data-testid="marker"][data-time="${fresh}"]`),
				500,
			);
			await sleep(600);
			await seedReply(
				server.db,
				server.seeded.userIds,
				COMMENT_TEXT,
				"arjun",
				"Yes, once the last check passes.",
			);
			await page.evaluate(() =>
				document.dispatchEvent(new Event("visibilitychange")),
			);
			const reply = page
				.getByTestId("comment-body")
				.filter({ hasText: "once the last check passes" });
			await reply.waitFor();
			await pointer.to(reply, 500, 0.3);
			await sleep(700);
			const badge = page
				.getByTestId("comment")
				.filter({ hasText: "Resumable uploads would have saved" })
				.getByTestId("comment-time")
				.first();
			await pointer.clickOn(badge, 550);
			await sleep(1600);
		},
	},
	{
		name: "transcript",
		viewport: FEATURE_VIEWPORT,
		width: 960,
		maxBytes: 3_900_000,
		maxSeconds: 9.3,
		async prepare(page, server) {
			await openWatch(page, server);
		},
		async script(page, pointer) {
			await sleep(500);
			await pointer.clickOn(page.getByTestId("tab-transcript"), 550);
			await sleep(500);
			const panel = await page.locator("#panel-transcript").boundingBox();
			if (panel === null) throw new Error("no transcript panel");
			await pointer.glide(panel.x + panel.width / 2, panel.y + 260, 450);
			for (let i = 0; i < 18; i++) {
				await page.mouse.wheel(0, 28);
				await sleep(40);
			}
			await sleep(500);
			const line = page.locator(
				'[data-testid="transcript-line"][data-time="186"]',
			);
			await pointer.clickOn(line, 550, 0.4);
			await page.waitForSelector(
				'[data-testid="transcript-line"][data-time="186"][aria-current="true"]',
			);
			await sleep(2200);
		},
	},
	{
		name: "search",
		viewport: FEATURE_VIEWPORT,
		width: 960,
		maxBytes: 3_900_000,
		maxSeconds: 9.3,
		async prepare(page) {
			await page.goto("/?tab=team");
			await page.getByTestId("card-owner").first().waitFor();
			await settle(page);
		},
		async script(page, pointer) {
			await sleep(700);
			await pointer.clickOn(page.getByTestId("search-input"), 550, 0.25);
			await page.keyboard.type(TRANSCRIPT_ONLY_WORD, { delay: 85 });
			await waitForCards(page, TRANSCRIPT_ONLY_WORD);
			await sleep(900);
			await pointer.clickOn(
				page.getByTestId("video-card").first(),
				550,
				0.5,
				0.4,
			);
			await page.waitForURL(/\/v\//);
			await playerReady(page);
			await sleep(400);
			await pointer.clickOn(page.getByTestId("tab-transcript"), 500);
			await sleep(1600);
		},
	},
	{
		name: "home",
		viewport: FEATURE_VIEWPORT,
		width: 960,
		maxBytes: 3_900_000,
		maxSeconds: 9.3,
		manyOfMine: true,
		signedIn: false,
		async prepare(page) {
			await page.goto("/");
			await settle(page);
		},
		async script(page, pointer) {
			await sleep(700);
			await pointer.clickOn(
				page.getByRole("link", { name: "Sign in with Google" }),
				550,
			);
			const account = page.getByTestId("choose-account");
			await account.waitFor();
			await sleep(400);
			await pointer.clickOn(account, 500);
			await page.getByTestId("video-card").first().waitFor();
			await settle(page);
			await sleep(700);
			await page.evaluate(() =>
				window.scrollTo({
					top: document.documentElement.scrollHeight,
					behavior: "smooth",
				}),
			);
			await sleep(1300);
			await pointer.clickOn(page.getByTestId("load-more"), 500);
			await page.waitForFunction(
				(count) =>
					document.querySelectorAll('[data-testid="video-card"]').length >
					count,
				24,
			);
			await settle(page);
			await page.evaluate(() =>
				window.scrollTo({
					top: document.documentElement.scrollHeight,
					behavior: "smooth",
				}),
			);
			await sleep(1500);
		},
	},
];

async function renderPage(
	browser: Browser,
	html: string,
	size: { width: number; height: number },
	out: string,
	scale = 1,
) {
	const context = await browser.newContext({
		viewport: size,
		deviceScaleFactor: scale,
	});
	const page = await context.newPage();
	await page.setContent(html);
	await settle(page);
	mkdirSync(join(out, ".."), { recursive: true });
	await page.screenshot({ path: out });
	await context.close();
	log(`${out.replace(ASSETS, "")} ${sizeLabel(out)}`);
}

async function renderBrand(browser: Browser) {
	const watch = pngDataUrl(readFileSync(join(SHOTS, "watch.png")));
	await renderPage(
		browser,
		socialHtml(LOGO, watch),
		{ width: 1280, height: 640 },
		join(ASSETS, "social-preview.png"),
	);
	await renderPage(
		browser,
		bannerHtml(LOGO, watch),
		{ width: 1720, height: 600 },
		join(ASSETS, "banner.png"),
	);
}

async function renderDiagrams(browser: Browser, frames: Frames) {
	const assets = {
		watchShot: pngDataUrl(readFileSync(join(SHOTS, "watch.png"))),
		slide: pngDataUrl(frames.heroTimeline),
	};
	for (const name of DIAGRAMS) {
		await renderPage(
			browser,
			diagramHtml(name, LOGO, assets),
			{ width: 1280, height: 720 },
			join(ASSETS, `${name}.png`),
		);
	}
}

async function renderSteps(browser: Browser, crop: Buffer) {
	for (const step of [1, 2, 3] as const) {
		await renderPage(
			browser,
			stepHtml(step, LOGO, step === 3 ? pngDataUrl(crop) : null),
			{ width: 520, height: 360 },
			join(ASSETS, `step-${step}.png`),
			2,
		);
	}
}

async function main() {
	const parts = selectedParts();
	const needsServer = SERVER_PARTS.some((part) => parts.has(part));
	if (needsServer && !existsSync(join(PACKAGE_DIR, "dist/index.js"))) {
		throw new Error("run npm run build first (npm run media:capture does)");
	}
	const work = mkdtempSync(join(tmpdir(), "loom-media-"));
	const browser = await chromium.launch();
	let server: Server | null = null;
	try {
		const frames = await renderFrames(browser);
		if (needsServer) server = await startServer();
		if (server !== null) {
			if (parts.has("shots")) {
				await captureScreenshots(browser, server, frames);
			}
			if (parts.has("steps")) {
				await renderSteps(browser, await threadCrop(browser, server, frames));
			}
			if (parts.has("hero")) {
				await record(browser, server, frames, work, heroRecording);
			}
			for (const recording of featureRecordings) {
				if (parts.has(recording.name as Part)) {
					await record(browser, server, frames, work, recording);
				}
			}
		}
		if (parts.has("brand")) await renderBrand(browser);
		if (parts.has("diagrams")) await renderDiagrams(browser, frames);
		if (parts.has("compare")) {
			await renderPage(
				browser,
				compareHtml(LOGO),
				{ width: 1600, height: 700 },
				join(ASSETS, "compare.png"),
				2,
			);
		}
	} finally {
		await browser.close();
		await server?.stop();
		if (process.env.LOOM_MEDIA_KEEP_WORK === "1") log(`work files in ${work}`);
		else rmSync(work, { recursive: true, force: true });
	}
}

main().catch((error: unknown) => {
	process.stderr.write(
		`[media] ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
	);
	process.exit(1);
});
