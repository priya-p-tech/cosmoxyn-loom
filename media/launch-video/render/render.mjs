// Frame-exact renderer: loads scenes/index.html in headless Chromium, sets the
// time with window.__setTime(frame / 30) and takes one screenshot per frame.
//
//   node render/render.mjs stills            one still per scene -> out/stills/
//   node render/render.mjs review            ~20 peak/transition frames -> out/review/ + index.txt
//   node render/render.mjs at 12.5 40 61.2   chosen times -> out/frames/
//   node render/render.mjs video [--workers 4] [--from s] [--to s]
//                                            the silent MP4 -> out/cosmoxyn-loom-launch-silent.mp4
//
// Playwright comes from loom-server's node_modules (see README.md).
import { spawn } from "node:child_process";
import {
	createReadStream,
	existsSync,
	mkdirSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL("../", import.meta.url));
const REPO = fileURLToPath(new URL("../../../", import.meta.url));
const OUT = join(HERE, "out");
const FPS = 30;
const require = createRequire(join(REPO, "loom-server", "package.json"));
const { chromium } = require("@playwright/test");

const TYPES = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".svg": "image/svg+xml",
	".png": "image/png",
	".json": "application/json",
};

// Serves the repo read-only on 127.0.0.1, so the page can load the captures,
// the app's icons and the logo by path.
function serve() {
	const server = createServer((req, res) => {
		const path = decodeURIComponent(
			new URL(req.url ?? "/", "http://x").pathname,
		);
		const file = normalize(join(REPO, path));
		if (
			!file.startsWith(REPO) ||
			file.includes(`${sep}.git${sep}`) ||
			!existsSync(file) ||
			statSync(file).isDirectory()
		) {
			res.writeHead(404).end();
			return;
		}
		res.writeHead(200, {
			"content-type": TYPES[extname(file)] ?? "application/octet-stream",
			"cache-control": "max-age=3600",
		});
		createReadStream(file).pipe(res);
	});
	return new Promise((resolve) => {
		server.listen(0, "127.0.0.1", () => resolve(server));
	});
}

async function openPage(browser, base) {
	const page = await browser.newPage({
		viewport: { width: 1920, height: 1080 },
		deviceScaleFactor: 1,
	});
	page.on("pageerror", (error) =>
		process.stderr.write(`[page] ${error.message}\n`),
	);
	await page.goto(`${base}/media/launch-video/scenes/index.html`);
	await page.waitForFunction(
		() => window.__ready === true || window.__bootError,
		null,
		{ timeout: 120_000 },
	);
	const error = await page.evaluate(() => window.__bootError);
	if (error) throw new Error(error);
	return page;
}

async function frameAt(page, t, path) {
	await page.evaluate((time) => window.__setTime(time), t);
	return page.screenshot({
		type: "png",
		path,
		animations: "disabled",
		caret: "hide",
	});
}

const fmt = (t) => t.toFixed(2).padStart(6, "0");

async function stills(page, scenes) {
	const dir = join(OUT, "stills");
	rmSync(dir, { recursive: true, force: true });
	mkdirSync(dir, { recursive: true });
	const PEAKS = {
		hook: [0.0, 1.6, 6.6],
		record: [1.6, 4.4],
		export: [1.7, 4.0, 6.5, 9.5, 12.6],
		gate: [3.0, 4.3],
		moment: [1.0, 5.8, 9.2, 12.2, 15.0, 19.6],
		search: [1.9, 4.0, 8.2],
		proof: [4.0],
		endcard: [5.0],
	};
	for (const scene of scenes) {
		for (const [i, lt] of (PEAKS[scene.id] ?? [1]).entries()) {
			const t = scene.start + lt;
			const name = `${scene.id}-${i + 1}-t${fmt(t)}.png`;
			await frameAt(page, t, join(dir, name));
			process.stdout.write(`stills/${name}\n`);
		}
	}
}

async function review(page, scenes) {
	const dir = join(OUT, "review");
	rmSync(dir, { recursive: true, force: true });
	mkdirSync(dir, { recursive: true });
	const at = (id, lt) => scenes.find((s) => s.id === id).start + lt;
	const list = [
		[0.0, "1 hook: first frame (product on screen, problem line)"],
		[1.6, "1 hook: chat bubble “At which minute?”"],
		[4.1, "1 name card: crash-in and flash"],
		[6.6, "1 name card: logo, name, three chips"],
		[at("record", 0.2), "transition name card -> record"],
		[at("record", 1.6), "2 record: target overlay, Start Recording"],
		[at("record", 4.4), "2 record: recording bar"],
		[at("export", 1.7), "3 share: Destination YouTube picked"],
		[at("export", 4.0), "3 share: Share to YouTube button"],
		[at("export", 6.5), "3 share: Transcribing…"],
		[at("export", 9.5), "3 share: upload ring"],
		[at("export", 12.6), "3 share: Upload complete, Link copied"],
		[at("gate", 2.5), "4 company-only: Sign in to watch, click"],
		[at("gate", 4.3), "4 dip -> watch page"],
		[at("moment", 1.0), "5 moment: establishing"],
		[at("moment", 5.8), "5 moment: transcript click, jump to 1:12"],
		[at("moment", 9.2), "5 moment: typing at 1:12"],
		[at("moment", 12.2), "5 moment: marker alone"],
		[at("moment", 14.9), "5 moment: chat vs video panel"],
		[at("moment", 19.6), "5 moment: reply in the thread"],
		[at("search", 1.9), "6 search: typing invoice"],
		[at("search", 4.0), "6 search: the one result"],
		[at("search", 8.2), "6 search: invoice in the transcript"],
		[at("proof", 4.0), "7 proof"],
		[at("endcard", 5.0), "8 endcard"],
	];
	const lines = [];
	for (const [i, [t, beat]] of list.entries()) {
		const frame = Math.round(t * FPS);
		const name = `${String(i + 1).padStart(2, "0")}-t${fmt(frame / FPS)}.png`;
		await frameAt(page, frame / FPS, join(dir, name));
		lines.push(
			`${name}\t${(frame / FPS).toFixed(2)} s\tframe ${frame}\t${beat}`,
		);
	}
	writeFileSync(join(dir, "index.txt"), `${lines.join("\n")}\n`);
	process.stdout.write(`${lines.join("\n")}\n`);
}

async function video(browser, base, duration, options) {
	const from = Math.round((options.from ?? 0) * FPS);
	const to = Math.round((options.to ?? duration) * FPS);
	const out = options.out ?? join(OUT, "cosmoxyn-loom-launch-silent.mp4");
	const workers = options.workers ?? 4;
	const ffmpeg = spawn(
		"ffmpeg",
		[
			"-loglevel",
			"error",
			"-y",
			"-f",
			"image2pipe",
			"-framerate",
			String(FPS),
			"-c:v",
			"png",
			"-i",
			"-",
			"-c:v",
			"libx264",
			"-preset",
			"slow",
			"-crf",
			"18",
			"-pix_fmt",
			"yuv420p",
			"-r",
			String(FPS),
			"-movflags",
			"+faststart",
			out,
		],
		{ stdio: ["pipe", "inherit", "inherit"] },
	);
	const done = new Promise((resolve, reject) => {
		ffmpeg.on("exit", (code) =>
			code === 0 ? resolve() : reject(new Error(`ffmpeg exited ${code}`)),
		);
	});
	const total = to - from;
	const results = new Array(total);
	const resolvers = new Array(total);
	for (let i = 0; i < total; i++)
		results[i] = new Promise((r) => {
			resolvers[i] = r;
		});
	let written = 0;
	const pages = await Promise.all(
		Array.from({ length: workers }, () => openPage(browser, base)),
	);
	const started = Date.now();
	const work = pages.map(async (page, w) => {
		for (let i = w; i < total; i += workers) {
			// Stay close to the writer so memory stays flat.
			while (i - written > workers * 8)
				await new Promise((r) => setTimeout(r, 20));
			resolvers[i](await frameAt(page, (from + i) / FPS));
		}
	});
	for (let i = 0; i < total; i++) {
		const buffer = await results[i];
		results[i] = null;
		if (!ffmpeg.stdin.write(buffer))
			await new Promise((r) => ffmpeg.stdin.once("drain", r));
		written = i + 1;
		if (written % 150 === 0 || written === total) {
			const rate = written / ((Date.now() - started) / 1000);
			process.stdout.write(
				`frame ${written}/${total} (${rate.toFixed(1)} fps)\n`,
			);
		}
	}
	await Promise.all(work);
	ffmpeg.stdin.end();
	await done;
	process.stdout.write(`${out}\n`);
}

async function main() {
	const [mode = "stills", ...rest] = process.argv.slice(2);
	const opt = {};
	const times = [];
	for (let i = 0; i < rest.length; i++) {
		const arg = rest[i];
		if (arg === "--workers") opt.workers = Number(rest[++i]);
		else if (arg === "--from") opt.from = Number(rest[++i]);
		else if (arg === "--to") opt.to = Number(rest[++i]);
		else if (arg === "--out") opt.out = rest[++i];
		else times.push(Number(arg));
	}
	mkdirSync(OUT, { recursive: true });
	if (!existsSync(join(OUT, "captures", "manifest.json"))) {
		throw new Error("no captures: run npm run capture first");
	}
	const server = await serve();
	const base = `http://127.0.0.1:${server.address().port}`;
	const browser = await chromium.launch();
	try {
		const page = await openPage(browser, base);
		const scenes = await page.evaluate(() => V.scenes());
		const duration = await page.evaluate(() => V.duration());
		if (mode === "stills") await stills(page, scenes);
		else if (mode === "review") await review(page, scenes);
		else if (mode === "at") {
			const dir = join(OUT, "frames");
			mkdirSync(dir, { recursive: true });
			for (const t of times) {
				const name = `t${fmt(t)}.png`;
				await frameAt(page, t, join(dir, name));
				process.stdout.write(`frames/${name}\n`);
			}
		} else if (mode === "video") {
			await page.close();
			await video(browser, base, duration, opt);
		} else if (mode === "info") {
			process.stdout.write(
				`${JSON.stringify({ duration, scenes, captions: await page.evaluate(() => V.captionsAt()) }, null, 2)}\n`,
			);
		} else throw new Error(`unknown mode ${mode}`);
	} finally {
		await browser.close();
		server.close();
	}
}

main().catch((error) => {
	process.stderr.write(`${error.stack ?? error}\n`);
	process.exit(1);
});
