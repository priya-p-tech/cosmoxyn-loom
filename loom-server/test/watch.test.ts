import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { collections } from "../src/db.js";
import { sha256Hex } from "../src/security/crypto.js";
import { createTestApp, type TestApp } from "./helpers/app.js";
import { bearer, createVideo } from "./helpers/factories.js";
import {
	completeSignIn,
	signInWithKey,
	startWebSignIn,
} from "./helpers/signin.js";

const ORIGIN = "http://localhost:8080";
const WATCH_CSP =
	"default-src 'self'; script-src 'self' https://www.youtube.com; frame-src https://www.youtube.com https://www.youtube-nocookie.com; img-src 'self' data: https://i.ytimg.com https://lh3.googleusercontent.com; style-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const AUTH_CSP =
	"default-src 'none'; style-src 'self'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

type Person = { apiKey: string; userId: string; cookie: string };

function sessionHeader(cookie: string) {
	return { cookie: `loom_session=${cookie}` };
}

function loomData(html: string): unknown {
	const match =
		/<script type="application\/json" id="loom-data">([^<]*)<\/script>/.exec(
			html,
		);
	if (!match?.[1]) throw new Error("no loom-data block");
	return JSON.parse(match[1]);
}

describe("watch page", () => {
	let t: TestApp;
	let ana: Person;
	let raj: Person;
	let videoId: string;
	const youtubeVideoId = "dQw4w9WgXcQ";
	const title = `Invoice <b>"flow"</b> & </script><script>alert(1)</script>`;

	beforeAll(async () => {
		t = await createTestApp();
		ana = await signInWithKey(t, "ana@cosmoxyn.com");
		raj = await signInWithKey(t, "raj@cosmoxyn.com");
		const video = await createVideo(t, ana.apiKey, {
			youtubeVideoId,
			link: `https://youtu.be/${youtubeVideoId}`,
			title,
			transcriptSegments: [
				{ startSec: 12.4, endSec: 15, text: "Open the <invoice> page" },
			],
		});
		videoId = video.id;
		await t.app.inject({
			method: "POST",
			url: `/api/videos/${videoId}/comments`,
			headers: bearer(raj.apiKey),
			payload: { body: "Total looks </script> wrong", timeSec: 134 },
		});
	});

	afterAll(async () => {
		await t.close();
	});

	function get(url: string, headers: Record<string, string> = {}) {
		return t.app.inject({ method: "GET", url, headers });
	}

	describe("signed out (WP-01, WP-02)", () => {
		it("shows only the sign-in page for a real video", async () => {
			const response = await get(`/v/${videoId}`);
			expect(response.statusCode).toBe(200);
			expect(response.headers["content-type"]).toContain("text/html");
			expect(response.headers["cache-control"]).toBe("no-store");
			expect(response.headers["x-robots-tag"]).toBe("noindex");
			expect(response.headers["content-security-policy"]).toBe(AUTH_CSP);
			expect(response.body).toContain(
				`href="/auth/web/start?next=%2Fv%2F${videoId}"`,
			);
			expect(response.body).toContain(
				'<meta property="og:title" content="Cosmoxyn Loom: sign in to watch">',
			);
			expect(response.body).not.toContain("Invoice");
			expect(response.body).not.toContain(youtubeVideoId);
			expect(response.body).not.toContain("ana@cosmoxyn.com");
			expect(response.body).not.toContain("loom-data");
		});

		it("keeps a valid t in next", async () => {
			const response = await get(`/v/${videoId}?t=134`);
			expect(response.body).toContain(
				`href="/auth/web/start?next=%2Fv%2F${videoId}%3Ft%3D134"`,
			);
		});

		it("shows the same page for unknown and deleted IDs", async () => {
			const known = await get(`/v/${videoId}`);
			const unknownId = "AAAAAAAAAAAAAAAA";
			const unknown = await get(`/v/${unknownId}`);
			const deleted = await createVideo(t, ana.apiKey);
			await t.app.inject({
				method: "DELETE",
				url: `/api/videos/${deleted.id}`,
				headers: bearer(ana.apiKey),
			});
			const gone = await get(`/v/${deleted.id}`);
			expect(unknown.statusCode).toBe(200);
			expect(gone.statusCode).toBe(200);
			expect(unknown.body).toBe(known.body.replaceAll(videoId, unknownId));
			expect(gone.body).toBe(known.body.replaceAll(videoId, deleted.id));
		});

		it("drops a malformed t and sends a malformed ID's sign-in back to /", async () => {
			const badT = await get(`/v/${videoId}?t=99999`);
			expect(badT.body).toContain(
				`href="/auth/web/start?next=%2Fv%2F${videoId}"`,
			);
			const badId = await get("/v/short");
			expect(badId.statusCode).toBe(200);
			expect(badId.body).toContain('href="/auth/web/start?next=%2F"');
		});
	});

	describe("signed in (WP-05, WP-06)", () => {
		it("renders the watch page with escaped data and the watch CSP", async () => {
			const response = await get(
				`/v/${videoId}?t=134`,
				sessionHeader(raj.cookie),
			);
			expect(response.statusCode).toBe(200);
			expect(response.headers["content-security-policy"]).toBe(WATCH_CSP);
			expect(response.headers["referrer-policy"]).toBe(
				"strict-origin-when-cross-origin",
			);
			expect(response.headers["cache-control"]).toBe("no-store");
			expect(response.headers["x-robots-tag"]).toBe("noindex");
			expect(response.headers["x-frame-options"]).toBe("DENY");
			expect(response.headers["x-content-type-options"]).toBe("nosniff");

			const h1 = /<h1[^>]*data-testid="video-title"[^>]*>([^<]*)<\/h1>/.exec(
				response.body,
			);
			expect(h1?.[1]).toBe(
				"Invoice &lt;b&gt;&quot;flow&quot;&lt;/b&gt; &amp; &lt;/script&gt;&lt;script&gt;alert(1)&lt;/script&gt;",
			);
			expect(response.body).not.toContain("<script>alert(1)");
			expect(response.body).toContain(
				'<script type="module" src="/static/js/watch.js"></script>',
			);
			expect(response.body).toContain(
				'<link rel="stylesheet" href="/static/site.css">',
			);
			expect(response.body).toContain(
				'<link rel="icon" href="/static/favicon.svg" type="image/svg+xml">',
			);
			expect(response.body).toContain(
				'<link rel="icon" href="/favicon.ico" sizes="48x48">',
			);
			expect(response.body).toContain(
				'<link rel="apple-touch-icon" href="/static/apple-touch-icon.png">',
			);
			expect(response.body).not.toMatch(/<script>(?!<\/script>)/);
			expect(response.body).not.toMatch(/\sstyle="/);
			expect(response.body).not.toMatch(/\son[a-z]+="/);

			const block =
				/<script type="application\/json" id="loom-data">([\s\S]*?)<\/script>/.exec(
					response.body,
				)?.[1] ?? "";
			expect(block).not.toContain("<");
			expect(block).not.toContain(">");
			const data = loomData(response.body) as {
				video: {
					id: string;
					title: string;
					youtubeVideoId: string;
					isOwner: boolean;
					transcriptSegments: unknown[];
				};
				comments: { body: string; timeSec: number; isAuthor: boolean }[];
				me: { id: string; email: string };
				startAt: number | null;
			};
			expect(data.video).toMatchObject({
				id: videoId,
				title,
				youtubeVideoId,
				isOwner: false,
			});
			expect(data.video.transcriptSegments).toEqual([
				{ startSec: 12.4, endSec: 15, text: "Open the <invoice> page" },
			]);
			expect(data.comments).toHaveLength(1);
			expect(data.comments[0]).toMatchObject({
				body: "Total looks </script> wrong",
				timeSec: 134,
				isAuthor: true,
			});
			expect(data.me).toEqual({
				id: raj.userId,
				name: "Ana Rao",
				email: "raj@cosmoxyn.com",
			});
			expect(data.startAt).toBe(134);
		});

		it("sets startAt to null without a valid t", async () => {
			for (const query of ["", "?t=abc", "?t=43201", "?t=-1", "?t=1.5"]) {
				const response = await get(
					`/v/${videoId}${query}`,
					sessionHeader(ana.cookie),
				);
				expect((loomData(response.body) as { startAt: unknown }).startAt).toBe(
					null,
				);
			}
		});

		it("says an unknown or deleted video doesn't exist", async () => {
			const deleted = await createVideo(t, ana.apiKey);
			await t.app.inject({
				method: "DELETE",
				url: `/api/videos/${deleted.id}`,
				headers: bearer(ana.apiKey),
			});
			for (const id of ["AAAAAAAAAAAAAAAA", deleted.id, "short"]) {
				const response = await get(`/v/${id}`, sessionHeader(ana.cookie));
				expect(response.statusCode).toBe(404);
				expect(response.headers["content-type"]).toContain("text/html");
				expect(response.body).toContain(
					"This video doesn&#39;t exist or was deleted.",
				);
				expect(response.headers["content-security-policy"]).toBe(AUTH_CSP);
			}
		});

		it("treats a Bearer key as signed out on the HTML page", async () => {
			const response = await get(`/v/${videoId}`, bearer(ana.apiKey));
			expect(response.statusCode).toBe(200);
			expect(response.body).not.toContain("loom-data");
		});
	});

	describe("sessions (WP-03, WP-07, WP-08)", () => {
		it("signs in on the web with a 30-day cookie and no API key (WP-03)", async () => {
			const keysBefore = await collections(t.db).apiKeys.countDocuments();
			const start = await startWebSignIn(t, `/v/${videoId}`);
			const result = await completeSignIn(t, start, {
				email: "mei@cosmoxyn.com",
			});
			expect(result.response.statusCode).toBe(302);
			expect(result.location).toBe(`/v/${videoId}`);
			const setCookies = result.response.headers["set-cookie"];
			const raw =
				(Array.isArray(setCookies) ? setCookies : [String(setCookies)]).find(
					(line) => line.startsWith("loom_session="),
				) ?? "";
			expect(raw).toMatch(/^loom_session=[A-Za-z0-9_-]{43};/);
			expect(raw).toContain("Max-Age=2592000");
			expect(raw).toContain("Path=/");
			expect(raw).toContain("HttpOnly");
			expect(raw).toContain("SameSite=Lax");
			expect(raw).not.toContain("Secure");
			expect(raw).not.toContain("Domain");
			const token = result.cookie ?? "";
			const stored = await collections(t.db).webSessions.findOne({
				tokenHash: sha256Hex(token),
			});
			expect(stored).not.toBeNull();
			const dump = JSON.stringify(
				await collections(t.db).webSessions.find().toArray(),
			);
			expect(dump).not.toContain(token);
			expect(await collections(t.db).apiKeys.countDocuments()).toBe(keysBefore);
		});

		it("shows the sign-in page and gives 401 for an expired session (WP-07)", async () => {
			const person = await signInWithKey(t, "exp@cosmoxyn.com");
			await collections(t.db).webSessions.updateOne(
				{ tokenHash: sha256Hex(person.cookie) },
				{ $set: { expiresAt: new Date(t.clock.now().getTime() - 1000) } },
			);
			const page = await get(`/v/${videoId}`, sessionHeader(person.cookie));
			expect(page.statusCode).toBe(200);
			expect(page.body).not.toContain("loom-data");
			const api = await get("/api/me", sessionHeader(person.cookie));
			expect(api.statusCode).toBe(401);
		});

		it("shows the sign-in page and gives 401 for a disabled user (WP-08)", async () => {
			const person = await signInWithKey(t, "off@cosmoxyn.com");
			await collections(t.db).users.updateOne(
				{ email: "off@cosmoxyn.com" },
				{ $set: { disabled: true } },
			);
			const page = await get(`/v/${videoId}`, sessionHeader(person.cookie));
			expect(page.body).not.toContain("loom-data");
			const api = await get(
				`/api/videos/${videoId}/comments`,
				sessionHeader(person.cookie),
			);
			expect(api.statusCode).toBe(401);
		});
	});

	describe("sign out (WP-15)", () => {
		it("deletes the session, clears the cookie and goes home", async () => {
			const person = await signInWithKey(t, "bye@cosmoxyn.com");
			const response = await t.app.inject({
				method: "POST",
				url: "/auth/web/signout",
				headers: {
					...sessionHeader(person.cookie),
					origin: ORIGIN,
					"content-type": "application/x-www-form-urlencoded",
				},
				payload: "",
			});
			expect(response.statusCode).toBe(303);
			expect(response.headers.location).toBe("/");
			const raw = String(response.headers["set-cookie"]);
			expect(raw).toMatch(/^loom_session=;/);
			expect(raw).toContain("Max-Age=0");
			expect(
				await collections(t.db).webSessions.findOne({
					tokenHash: sha256Hex(person.cookie),
				}),
			).toBeNull();
			const page = await get(`/v/${videoId}`, sessionHeader(person.cookie));
			expect(page.body).not.toContain("loom-data");
		});

		it("refuses a cross-site sign-out and keeps the session", async () => {
			const person = await signInWithKey(t, "stay@cosmoxyn.com");
			for (const headers of [{}, { origin: "https://evil.com" }]) {
				const response = await t.app.inject({
					method: "POST",
					url: "/auth/web/signout",
					headers: { ...sessionHeader(person.cookie), ...headers },
				});
				expect(response.statusCode).toBe(403);
			}
			const me = await get("/api/me", sessionHeader(person.cookie));
			expect(me.statusCode).toBe(200);
		});

		it("just clears the cookie when nobody is signed in", async () => {
			const response = await t.app.inject({
				method: "POST",
				url: "/auth/web/signout",
				headers: { origin: ORIGIN },
			});
			expect(response.statusCode).toBe(303);
			expect(String(response.headers["set-cookie"])).toContain("Max-Age=0");
		});

		it("refuses a cross-site form POST that arrives without the cookie (logout CSRF)", async () => {
			for (const origin of ["https://evil.example", "null", undefined]) {
				const headers: Record<string, string> = {
					"content-type": "application/x-www-form-urlencoded",
				};
				if (origin !== undefined) headers.origin = origin;
				const response = await t.app.inject({
					method: "POST",
					url: "/auth/web/signout",
					headers,
					payload: "",
				});
				expect(response.statusCode, String(origin)).toBe(403);
				expect(response.headers["set-cookie"]).toBeUndefined();
			}
		});

		it("refuses a cross-site sign-out with a stale cookie and keeps it", async () => {
			const response = await t.app.inject({
				method: "POST",
				url: "/auth/web/signout",
				headers: {
					...sessionHeader("not-a-real-session-token"),
					origin: "https://evil.example",
				},
			});
			expect(response.statusCode).toBe(403);
			expect(response.headers["set-cookie"]).toBeUndefined();
		});

		it("clears a stale cookie on a same-origin sign-out", async () => {
			const response = await t.app.inject({
				method: "POST",
				url: "/auth/web/signout",
				headers: {
					...sessionHeader("not-a-real-session-token"),
					origin: ORIGIN,
					"content-type": "application/x-www-form-urlencoded",
				},
				payload: "",
			});
			expect(response.statusCode).toBe(303);
			expect(response.headers.location).toBe("/");
			expect(String(response.headers["set-cookie"])).toMatch(
				/^loom_session=;.*Max-Age=0/,
			);
		});

		it("signs out only the session that asked, not the user's other sessions", async () => {
			const first = await signInWithKey(t, "two@cosmoxyn.com");
			const second = await signInWithKey(t, "two@cosmoxyn.com");
			const response = await t.app.inject({
				method: "POST",
				url: "/auth/web/signout",
				headers: { ...sessionHeader(first.cookie), origin: ORIGIN },
			});
			expect(response.statusCode).toBe(303);
			expect(
				(await get("/api/me", sessionHeader(first.cookie))).statusCode,
			).toBe(401);
			expect(
				(await get("/api/me", sessionHeader(second.cookie))).statusCode,
			).toBe(200);
			expect((await get("/api/me", bearer(first.apiKey))).statusCode).toBe(200);
		});
	});

	describe("home page", () => {
		it("shows a sign-in page when signed out", async () => {
			const response = await get("/");
			expect(response.statusCode).toBe(200);
			expect(response.body).toContain('href="/auth/web/start?next=%2F"');
			expect(response.headers["content-security-policy"]).toBe(AUTH_CSP);
		});

		it("shows who is signed in and a sign-out form", async () => {
			const response = await get("/", sessionHeader(ana.cookie));
			expect(response.statusCode).toBe(200);
			expect(response.body).toContain("ana@cosmoxyn.com");
			expect(response.body).toContain("Open a watch link from Slack.");
			expect(response.body).toContain(
				'<form method="post" action="/auth/web/signout"',
			);
		});
	});

	describe("static files and misc routes", () => {
		it("serves site.css and compiled browser modules", async () => {
			const css = await get("/static/site.css");
			expect(css.statusCode).toBe(200);
			expect(css.headers["content-type"]).toBe("text/css; charset=utf-8");
			expect(css.headers["cache-control"]).toBe("public, max-age=300");
			expect(css.headers["x-content-type-options"]).toBe("nosniff");
			const js = await get("/static/js/watch.js");
			expect(js.statusCode).toBe(200);
			expect(js.headers["content-type"]).toBe("text/javascript; charset=utf-8");
			expect(js.body).toContain("loom-data");
		});

		it.each([
			"/static/js/nope.js",
			"/static/js/..%2F..%2Fpackage.json",
			"/static/js/format.test.js",
			"/static/js/Watch.js",
			"/static/../package.json",
			"/static/package.json",
			"/static/js/watch.js.map",
		])("gives 404 for %s", async (url) => {
			const response = await get(url);
			expect(response.statusCode).toBe(404);
		});

		it("serves robots.txt, the Cosmoxyn Loom icons and the /dashboard redirect", async () => {
			const robots = await get("/robots.txt");
			expect(robots.statusCode).toBe(200);
			expect(robots.body).toBe("User-agent: *\nDisallow: /\n");
			const favicon = await get("/favicon.ico");
			expect(favicon.statusCode).toBe(200);
			expect(favicon.headers["content-type"]).toBe("image/x-icon");
			expect(favicon.headers["cache-control"]).toBe("public, max-age=300");
			expect(favicon.rawPayload.subarray(0, 4)).toEqual(
				Buffer.from([0, 0, 1, 0]),
			);
			const svg = await get("/static/favicon.svg");
			expect(svg.statusCode).toBe(200);
			expect(svg.headers["content-type"]).toBe("image/svg+xml");
			expect(svg.headers["x-content-type-options"]).toBe("nosniff");
			expect(svg.body).toContain('aria-label="Cosmoxyn Loom"');
			expect(svg.body).not.toMatch(/<script|\son[a-z]+=|href=/i);
			const touch = await get("/static/apple-touch-icon.png");
			expect(touch.statusCode).toBe(200);
			expect(touch.headers["content-type"]).toBe("image/png");
			expect(touch.rawPayload.subarray(1, 4).toString("latin1")).toBe("PNG");
			const dashboard = await get("/dashboard");
			expect(dashboard.statusCode).toBe(302);
			expect(dashboard.headers.location).toBe("/");
		});

		it("adds nosniff and DENY to JSON too", async () => {
			const response = await get("/api/me", bearer(ana.apiKey));
			expect(response.headers["x-content-type-options"]).toBe("nosniff");
			expect(response.headers["x-frame-options"]).toBe("DENY");
			expect(response.headers["strict-transport-security"]).toBeUndefined();
		});

		it("gives HTML error pages no-store, noindex and the strict CSP", async () => {
			const response = await get("/nope");
			expect(response.statusCode).toBe(404);
			expect(response.headers["content-type"]).toContain("text/html");
			expect(response.headers["cache-control"]).toBe("no-store");
			expect(response.headers["x-robots-tag"]).toBe("noindex");
			expect(response.headers["content-security-policy"]).toBe(AUTH_CSP);
		});
	});
});

describe("watch page over https", () => {
	let secure: TestApp;

	beforeAll(async () => {
		secure = await createTestApp({
			env: { PUBLIC_BASE_URL: "https://loom.example.com" },
		});
	});

	afterAll(async () => {
		await secure.close();
	});

	it("adds HSTS to every response", async () => {
		const response = await secure.app.inject({
			method: "GET",
			url: "/healthz",
		});
		expect(response.headers["strict-transport-security"]).toBe(
			"max-age=15552000",
		);
	});
});
