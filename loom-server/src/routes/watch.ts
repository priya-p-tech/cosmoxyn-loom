import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { FastifyPluginAsync, FastifyReply } from "fastify";
import type { Db } from "mongodb";
import { cookieName, cookieOptions } from "../auth/sessions.js";
import { listComments } from "../comment-list.js";
import type { Config } from "../config.js";
import { collections } from "../db.js";
import { ApiError } from "../errors.js";
import { DURATION_MAX_SEC, SEARCH_MAX, WATCH_ID_RE } from "../schemas.js";
import { HOME_PAGE_CSP, WATCH_PAGE_CSP } from "../security/headers.js";
import { toVideoDetailJson } from "../serialize.js";
import { codePointLength } from "../text.js";
import { listVideos } from "../video-list.js";
import { HOME_PAGE_SIZE, type HomeTab, homePage } from "../views/home-page.js";
import { notFoundPage, signInPage, watchPage } from "../views/watch-page.js";
import { homeNext, validNext } from "./signin.js";

export interface WatchDeps {
	db: Db;
	config: Config;
}

const PUBLIC_DIR = fileURLToPath(new URL("../../public/", import.meta.url));
const SCRIPT_RE = /^[a-z-]+\.js$/;
const START_RE = /^\d{1,5}$/;
const STATIC_CACHE = "public, max-age=300";
const ICON_FILES: ReadonlyArray<readonly [string, string]> = [
	["favicon.svg", "image/svg+xml"],
	["favicon.ico", "image/x-icon"],
	["apple-touch-icon.png", "image/png"],
];

function parseStartAt(raw: unknown): number | null {
	if (typeof raw !== "string" || !START_RE.test(raw)) return null;
	const value = Number(raw);
	return value <= DURATION_MAX_SEC ? value : null;
}

function parseHomeQuery(raw: unknown): { tab: HomeTab; q: string } {
	const query = (raw ?? {}) as Record<string, unknown>;
	const tab: HomeTab = query.tab === "team" ? "team" : "mine";
	if (tab !== "team" || typeof query.q !== "string") return { tab, q: "" };
	const q = query.q.trim();
	return { tab, q: codePointLength(q) <= SEARCH_MAX ? q : "" };
}

function sendHtml(reply: FastifyReply, status: number, html: string) {
	return reply.code(status).type("text/html; charset=utf-8").send(html);
}

interface StaticFile {
	content: Buffer;
	type: string;
}

async function readOptional(path: string): Promise<Buffer | null> {
	try {
		return await readFile(path);
	} catch {
		return null;
	}
}

async function loadStaticFiles(): Promise<Map<string, StaticFile>> {
	const files = new Map<string, StaticFile>();
	const css = await readOptional(`${PUBLIC_DIR}site.css`);
	if (css !== null) {
		files.set("site.css", { content: css, type: "text/css; charset=utf-8" });
	}
	for (const [name, type] of ICON_FILES) {
		const content = await readOptional(`${PUBLIC_DIR}${name}`);
		if (content !== null) files.set(name, { content, type });
	}
	const scripts = await readdir(`${PUBLIC_DIR}js`).catch(() => []);
	for (const name of scripts) {
		if (!SCRIPT_RE.test(name)) continue;
		const content = await readOptional(`${PUBLIC_DIR}js/${name}`);
		if (content === null) continue;
		files.set(`js/${name}`, {
			content,
			type: "text/javascript; charset=utf-8",
		});
	}
	return files;
}

function sendStatic(
	reply: FastifyReply,
	files: Map<string, StaticFile>,
	relative: string,
) {
	const file = files.get(relative);
	if (file === undefined) throw new ApiError(404, "not_found");
	return reply
		.code(200)
		.header("cache-control", STATIC_CACHE)
		.type(file.type)
		.send(file.content);
}

export const watchRoutes: FastifyPluginAsync<WatchDeps> = async (
	app,
	{ db, config },
) => {
	const c = collections(db);
	const expectedOrigin = new URL(config.publicBaseUrl).origin;
	const staticFiles = await loadStaticFiles();

	app.addContentTypeParser(
		"application/x-www-form-urlencoded",
		{ parseAs: "string", bodyLimit: 4096 },
		(_request, _body, done) => done(null, {}),
	);

	app.get("/", async (request, reply) => {
		const principal = request.principal;
		const { tab, q } = parseHomeQuery(request.query);
		if (principal.kind !== "session") {
			return sendHtml(
				reply,
				200,
				signInPage(homeNext(tab, q), config.workspaceDomain),
			);
		}
		const { user } = principal;
		const list = await listVideos(db, config, user, {
			owner: tab === "mine" ? "me" : undefined,
			q,
			limit: HOME_PAGE_SIZE,
		});
		const html = homePage(user, {
			me: { name: user.name, email: user.email },
			tab,
			q,
			pageSize: HOME_PAGE_SIZE,
			list,
		});
		return reply
			.header("content-security-policy", HOME_PAGE_CSP)
			.header("referrer-policy", "strict-origin-when-cross-origin")
			.code(200)
			.type("text/html; charset=utf-8")
			.send(html);
	});

	app.get<{ Params: { id: string }; Querystring: { t?: unknown } }>(
		"/v/:id",
		async (request, reply) => {
			const { id } = request.params;
			const startAt = parseStartAt(request.query.t);
			const principal = request.principal;
			if (principal.kind !== "session") {
				const next = validNext(
					startAt === null ? `/v/${id}` : `/v/${id}?t=${startAt}`,
				);
				return sendHtml(reply, 200, signInPage(next, config.workspaceDomain));
			}
			const video = WATCH_ID_RE.test(id)
				? await c.videos.findOne({ watchId: id, deletedAt: null })
				: null;
			if (!video) return sendHtml(reply, 404, notFoundPage());
			const { user } = principal;
			const owner = await c.users.findOne({ _id: video.ownerId });
			const html = watchPage({
				video: toVideoDetailJson(video, {
					publicBaseUrl: config.publicBaseUrl,
					viewerId: user._id,
					owner: owner ?? undefined,
				}),
				comments: await listComments(db, video, user._id),
				me: { id: user._id.toHexString(), name: user.name, email: user.email },
				startAt,
			});
			return reply
				.header("content-security-policy", WATCH_PAGE_CSP)
				.header("referrer-policy", "strict-origin-when-cross-origin")
				.code(200)
				.type("text/html; charset=utf-8")
				.send(html);
		},
	);

	app.post("/auth/web/signout", async (request, reply) => {
		if (request.headers.origin !== expectedOrigin) {
			throw new ApiError(403, "forbidden");
		}
		const principal = request.principal;
		if (principal.kind === "session") {
			await c.webSessions.deleteOne({ _id: principal.sessionId });
		}
		return reply
			.clearCookie(cookieName(config), cookieOptions(config))
			.header("cache-control", "no-store")
			.header("referrer-policy", "no-referrer")
			.code(303)
			.header("location", "/")
			.send();
	});

	app.get("/static/site.css", async (_request, reply) =>
		sendStatic(reply, staticFiles, "site.css"),
	);

	app.get<{ Params: { file: string } }>(
		"/static/js/:file",
		async (request, reply) => {
			const { file } = request.params;
			if (!SCRIPT_RE.test(file)) throw new ApiError(404, "not_found");
			return sendStatic(reply, staticFiles, `js/${file}`);
		},
	);

	app.get("/robots.txt", async (_request, reply) =>
		reply
			.type("text/plain; charset=utf-8")
			.header("cache-control", STATIC_CACHE)
			.send("User-agent: *\nDisallow: /\n"),
	);

	app.get("/favicon.ico", async (_request, reply) =>
		sendStatic(reply, staticFiles, "favicon.ico"),
	);

	app.get("/static/favicon.svg", async (_request, reply) =>
		sendStatic(reply, staticFiles, "favicon.svg"),
	);

	app.get("/static/apple-touch-icon.png", async (_request, reply) =>
		sendStatic(reply, staticFiles, "apple-touch-icon.png"),
	);
};
