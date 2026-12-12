import { ObjectId } from "mongodb";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { safePictureUrl } from "../src/auth/picture.js";
import { collections } from "../src/db.js";
import { homeNext, validNext } from "../src/routes/signin.js";
import { HOME_PAGE_SIZE } from "../src/views/home-page.js";
import { createTestApp, type TestApp } from "./helpers/app.js";
import { bearer, createVideo } from "./helpers/factories.js";
import {
	completeSignIn,
	signInWithKey,
	startWebSignIn,
} from "./helpers/signin.js";

const AUTH_CSP =
	"default-src 'none'; style-src 'self'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";
const HOME_CSP =
	"default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' https://i.ytimg.com https://lh3.googleusercontent.com; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

type Person = { apiKey: string; userId: string; cookie: string };

interface HomeVideo {
	id: string;
	title: string;
	youtubeVideoId: string;
	owner: { email: string; name: string | null };
	isOwner: boolean;
}

interface HomeData {
	me: { name: string | null; email: string };
	tab: "mine" | "team";
	q: string;
	pageSize: number;
	list: { items: HomeVideo[]; nextCursor: string | null };
}

function sessionHeader(cookie: string) {
	return { cookie: `loom_session=${cookie}` };
}

function loomDataRaw(html: string): string {
	const match =
		/<script type="application\/json" id="loom-data">([^<]*)<\/script>/.exec(
			html,
		);
	if (match?.[1] === undefined) throw new Error("no loom-data block");
	return match[1];
}

function homeData(html: string): HomeData {
	return JSON.parse(loomDataRaw(html)) as HomeData;
}

describe("safePictureUrl", () => {
	it.each([
		[
			"https://lh3.googleusercontent.com/a/ACg8ocK=s96-c",
			"https://lh3.googleusercontent.com/a/ACg8ocK=s96-c",
		],
		[
			"https://lh5.googleusercontent.com/-abc/photo.jpg",
			"https://lh5.googleusercontent.com/-abc/photo.jpg",
		],
		[
			"https://LH3.GoogleUserContent.com/a/x",
			"https://lh3.googleusercontent.com/a/x",
		],
	])("keeps %s", (raw, expected) => {
		expect(safePictureUrl(raw)).toBe(expected);
	});

	it.each([
		null,
		"",
		"http://lh3.googleusercontent.com/a/x",
		"https://googleusercontent.com/a/x",
		"https://lh3.googleusercontent.com.evil.com/a/x",
		"https://evilgoogleusercontent.com/a/x",
		"https://evil.com/lh3.googleusercontent.com/a/x",
		"https://user:pw@lh3.googleusercontent.com/a/x",
		"https://lh3.googleusercontent.com:8443/a/x",
		"javascript:alert(1)//lh3.googleusercontent.com",
		"data:image/png;base64,AAAA",
		"//lh3.googleusercontent.com/a/x",
		"/a/x",
		"not a url",
		`https://lh3.googleusercontent.com/${"a".repeat(2100)}`,
	])("drops %s", (raw) => {
		expect(safePictureUrl(raw)).toBeNull();
	});
});

describe("validNext for the home page", () => {
	it.each([
		"/",
		"/?tab=team",
		"/?tab=team&q=invoice",
		"/?tab=team&q=invoice%20flow",
		"/?tab=team&q=%E0%A4%A8%E0%A4%AE",
		"/?tab=team&q=%2F%2Fevil.com",
		"/v/Q2xk3_9aZtLm0PqR",
		"/v/Q2xk3_9aZtLm0PqR?t=134",
	])("keeps %s", (next) => {
		expect(validNext(next)).toBe(next);
	});

	it.each([
		undefined,
		"",
		"?tab=team",
		"//evil.com",
		"//evil.com/?tab=team",
		"https://evil.com/?tab=team",
		"/\\evil.com",
		"/?tab=mine",
		"/?tab=Team",
		"/?tab=team&",
		"/?tab=team&q=",
		"/?q=invoice",
		"/?q=invoice&tab=team",
		"/?tab=team&q=a&x=1",
		"/?tab=team&q=a&q=b",
		"/?tab=team&q=a b",
		"/?tab=team&q=a+b",
		"/?tab=team&q=a#frag",
		"/?tab=team&q=%zz",
		"/?tab=team&q=%2f",
		"/?tab=team&q=%E0%A4",
		"/?tab=team&q=a\n",
		"/?tab=team\r\nLocation: https://evil.com",
		"/?tab=team&q=a%0D%0ALocation:%20x",
		`/?tab=team&q=${"a".repeat(200)}`,
		"/?tab=team/../../evil",
		"/home",
	])("sends %j back to /", (next) => {
		expect(validNext(next)).toBe("/");
	});

	it("builds next from the tab and search", () => {
		expect(homeNext("mine", "")).toBe("/");
		expect(homeNext("mine", "ignored")).toBe("/");
		expect(homeNext("team", "")).toBe("/?tab=team");
		expect(homeNext("team", "invoice flow")).toBe(
			"/?tab=team&q=invoice%20flow",
		);
		expect(homeNext("team", "a&b=c#d")).toBe("/?tab=team&q=a%26b%3Dc%23d");
		expect(homeNext("team", "नमस्ते".repeat(16))).toBe("/?tab=team");
	});
});

describe("home page", () => {
	let t: TestApp;
	let ana: Person;
	let raj: Person;
	let anaVideoId: string;
	let rajVideoId: string;
	let transcriptVideoId: string;
	const xssTitle = `Invoice <img src=x onerror="window.__xss=1"> & </script><script>alert(1)</script>`;

	beforeAll(async () => {
		t = await createTestApp();
		ana = await signInWithKey(t, "ana@cosmoxyn.com");
		raj = await signInWithKey(t, "raj@cosmoxyn.com");
		anaVideoId = (
			await createVideo(t, ana.apiKey, {
				title: xssTitle,
				youtubeVideoId: "dQw4w9WgXcQ",
				link: "https://youtu.be/dQw4w9WgXcQ",
			})
		).id;
		rajVideoId = (await createVideo(t, raj.apiKey, { title: "Payroll run" }))
			.id;
		transcriptVideoId = (
			await createVideo(t, raj.apiKey, {
				title: "Weekly sync",
				transcript: "We talked about the invoice backlog",
			})
		).id;
		const deleted = await createVideo(t, ana.apiKey, {
			title: "Invoice draft",
		});
		await t.app.inject({
			method: "DELETE",
			url: `/api/videos/${deleted.id}`,
			headers: bearer(ana.apiKey),
		});
	});

	afterAll(async () => {
		await t.close();
	});

	function get(url: string, headers: Record<string, string> = {}) {
		return t.app.inject({ method: "GET", url, headers });
	}

	describe("signed out", () => {
		it("keeps the sign-in page with the auth CSP and next=/", async () => {
			const response = await get("/");
			expect(response.statusCode).toBe(200);
			expect(response.headers["content-security-policy"]).toBe(AUTH_CSP);
			expect(response.headers["cache-control"]).toBe("no-store");
			expect(response.body).toContain("Sign in to Cosmoxyn Loom");
			expect(response.body).toContain('href="/auth/web/start?next=%2F"');
			expect(response.body).not.toContain("loom-data");
			expect(response.body).not.toContain("Payroll");
			expect(response.body).not.toContain("home.js");
		});

		it("keeps the team tab and search in next", async () => {
			const response = await get("/?tab=team&q=invoice%20flow");
			expect(response.body).toContain(
				'href="/auth/web/start?next=%2F%3Ftab%3Dteam%26q%3Dinvoice%2520flow"',
			);
		});

		it("drops an unknown tab and a repeated q", async () => {
			const bad = await get("/?tab=admin&q=x");
			expect(bad.body).toContain('href="/auth/web/start?next=%2F"');
			const repeated = await get("/?tab=team&q=a&q=b");
			expect(repeated.body).toContain(
				'href="/auth/web/start?next=%2F%3Ftab%3Dteam"',
			);
		});

		it("answers 401 to the list API without a session", async () => {
			const response = await get("/api/videos?owner=me");
			expect(response.statusCode).toBe(401);
			expect(response.json()).toMatchObject({ error: "unauthorized" });
		});

		it("lands back on the home page after web sign-in", async () => {
			const start = await startWebSignIn(t, "/?tab=team&q=invoice%20flow");
			const result = await completeSignIn(t, start, {
				email: "ana@cosmoxyn.com",
			});
			expect(result.response.statusCode).toBe(302);
			expect(result.location).toBe("/?tab=team&q=invoice%20flow");
			const plain = await completeSignIn(t, await startWebSignIn(t, "/"));
			expect(plain.location).toBe("/");
		});
	});

	describe("signed in", () => {
		it("sends the home CSP and no-store", async () => {
			const response = await get("/", sessionHeader(ana.cookie));
			expect(response.statusCode).toBe(200);
			expect(response.headers["content-type"]).toBe("text/html; charset=utf-8");
			expect(response.headers["content-security-policy"]).toBe(HOME_CSP);
			expect(response.headers["cache-control"]).toBe("no-store");
			expect(response.headers["x-robots-tag"]).toBe("noindex");
			expect(response.headers["referrer-policy"]).toBe(
				"strict-origin-when-cross-origin",
			);
			expect(response.headers["x-frame-options"]).toBe("DENY");
		});

		it("does not loosen the CSP of other pages", async () => {
			const watch = await get(`/v/${rajVideoId}`, sessionHeader(ana.cookie));
			expect(watch.headers["content-security-policy"]).not.toBe(HOME_CSP);
			const missing = await get(
				"/v/AAAAAAAAAAAAAAAA",
				sessionHeader(ana.cookie),
			);
			expect(missing.headers["content-security-policy"]).toBe(AUTH_CSP);
			const start = await startWebSignIn(t, "/");
			expect(start.response.headers["content-security-policy"]).toBe(undefined);
		});

		it("renders the header: logo, name, email, initials and sign out", async () => {
			const response = await get("/", sessionHeader(ana.cookie));
			const body = response.body;
			expect(body).toContain('src="/static/favicon.svg"');
			expect(body).toContain(">Cosmoxyn Loom</a>");
			expect(body).toContain('data-testid="user-name">Ana Rao<');
			expect(body).toContain('data-testid="user-email">ana@cosmoxyn.com<');
			expect(body).toContain('data-testid="avatar-initials"');
			expect(body).toContain(">AR</span>");
			expect(body).not.toContain('data-testid="avatar-img"');
			expect(body).toContain('<form method="post" action="/auth/web/signout"');
			expect(body).toContain('<script type="module" src="/static/js/home.js">');
			const markup = body.replace(loomDataRaw(body), "");
			expect(markup).not.toMatch(/<script>/);
			expect(markup).not.toMatch(/\son[a-z]+=/i);
			expect(markup).not.toContain("style=");
		});

		it("escapes the title, name and email (no raw HTML from data)", async () => {
			const evil = await signInWithKey(t, "evil@cosmoxyn.com");
			await collections(t.db).users.updateOne(
				{ email: "evil@cosmoxyn.com" },
				{ $set: { name: `<b>Eve</b> "<script>alert(1)</script>` } },
			);
			const response = await get("/?tab=team", sessionHeader(evil.cookie));
			const body = response.body;
			expect(body).toContain(
				"&lt;b&gt;Eve&lt;/b&gt; &quot;&lt;script&gt;alert(1)&lt;/script&gt;",
			);
			expect(body).not.toContain("<b>Eve</b>");
			expect(body).not.toContain("<script>alert(1)");
			expect(body).not.toContain('onerror="window.__xss=1"');
			const raw = loomDataRaw(body);
			expect(raw).not.toMatch(/[<>]/);
			expect(raw).toContain("\\u003c/script\\u003e");
			const data = homeData(body);
			const video = data.list.items.find((item) => item.id === anaVideoId);
			expect(video?.title).toBe(xssTitle);
			expect(data.me.name).toBe(`<b>Eve</b> "<script>alert(1)</script>`);
		});

		it("My videos lists only the viewer's own live videos", async () => {
			const data = homeData((await get("/", sessionHeader(ana.cookie))).body);
			expect(data.tab).toBe("mine");
			expect(data.q).toBe("");
			expect(data.pageSize).toBe(HOME_PAGE_SIZE);
			expect(data.list.items.map((item) => item.id)).toEqual([anaVideoId]);
			expect(data.list.items[0]?.isOwner).toBe(true);
			expect(data.me).toEqual({ name: "Ana Rao", email: "ana@cosmoxyn.com" });
		});

		it("Team videos lists every live company video with its owner", async () => {
			const response = await get("/?tab=team", sessionHeader(ana.cookie));
			const data = homeData(response.body);
			expect(data.tab).toBe("team");
			const ids = data.list.items.map((item) => item.id);
			expect(ids).toEqual(
				expect.arrayContaining([anaVideoId, rajVideoId, transcriptVideoId]),
			);
			expect(ids).toHaveLength(3);
			const raj = data.list.items.find((item) => item.id === rajVideoId);
			expect(raj?.owner.email).toBe("raj@cosmoxyn.com");
			expect(raj?.isOwner).toBe(false);
			expect(response.body).toMatch(
				/id="tab-team"[^>]*aria-selected="true"|aria-selected="true"[^>]*id="tab-team"/,
			);
		});

		it("searches team videos by title and transcript", async () => {
			const data = homeData(
				(await get("/?tab=team&q=invoice", sessionHeader(ana.cookie))).body,
			);
			expect(data.q).toBe("invoice");
			expect(data.list.items.map((item) => item.id).sort()).toEqual(
				[anaVideoId, transcriptVideoId].sort(),
			);
			const none = homeData(
				(await get("/?tab=team&q=zzzz-nothing", sessionHeader(ana.cookie)))
					.body,
			);
			expect(none.list.items).toEqual([]);
			expect(none.list.nextCursor).toBeNull();
		});

		it("treats regex characters in the search as text", async () => {
			const data = homeData(
				(await get("/?tab=team&q=.*", sessionHeader(ana.cookie))).body,
			);
			expect(data.list.items).toEqual([]);
		});

		it("ignores q on My videos and a too-long q on Team videos", async () => {
			const mine = homeData(
				(await get("/?q=payroll", sessionHeader(ana.cookie))).body,
			);
			expect(mine.tab).toBe("mine");
			expect(mine.q).toBe("");
			expect(mine.list.items.map((item) => item.id)).toEqual([anaVideoId]);
			const long = homeData(
				(
					await get(
						`/?tab=team&q=${"a".repeat(101)}`,
						sessionHeader(ana.cookie),
					)
				).body,
			);
			expect(long.q).toBe("");
			expect(long.list.items).toHaveLength(3);
		});

		it("lets the cookie session call the list API with GET and no Origin", async () => {
			const response = await get(
				`/api/videos?owner=me&limit=${HOME_PAGE_SIZE}`,
				sessionHeader(raj.cookie),
			);
			expect(response.statusCode).toBe(200);
			const ids = (response.json() as { items: { id: string }[] }).items.map(
				(item) => item.id,
			);
			expect(ids.sort()).toEqual([rajVideoId, transcriptVideoId].sort());
		});

		it("serves the home module", async () => {
			const js = await get("/static/js/home.js");
			expect(js.statusCode).toBe(200);
			expect(js.headers["content-type"]).toBe("text/javascript; charset=utf-8");
			expect(js.body).toContain("loom-data");
		});
	});

	describe("paging", () => {
		it("renders the first page and continues with the API cursor", async () => {
			const p = await createTestApp();
			try {
				const owner = await signInWithKey(p, "pat@cosmoxyn.com");
				const other = await signInWithKey(p, "olu@cosmoxyn.com");
				const total = HOME_PAGE_SIZE + 5;
				const base = new Date("2026-12-01T00:00:00.000Z").getTime();
				const ownerDoc = await collections(p.db).users.findOne({
					email: "pat@cosmoxyn.com",
				});
				const docs = Array.from({ length: total }, (_, i) => ({
					_id: new ObjectId(),
					watchId: `W${String(i).padStart(15, "0")}`,
					ownerId: ownerDoc?._id ?? new ObjectId(),
					youtubeVideoId: `Y${String(i).padStart(10, "0")}`,
					link: `https://youtu.be/Y${String(i).padStart(10, "0")}`,
					title: `Video ${i}`,
					durationSec: 60,
					channelId: null,
					channelTitle: null,
					transcript: null,
					transcriptSegments: null,
					hasTranscript: false,
					commentCount: i,
					recordedAt: new Date(base + i * 1000),
					createdAt: new Date(base + i * 1000),
					updatedAt: new Date(base + i * 1000),
					deletedAt: null,
				}));
				await collections(p.db).videos.insertMany(docs);
				await createVideo(p, other.apiKey, { title: "Not mine" });

				const first = homeData(
					(
						await p.app.inject({
							method: "GET",
							url: "/",
							headers: sessionHeader(owner.cookie),
						})
					).body,
				);
				expect(first.list.items).toHaveLength(HOME_PAGE_SIZE);
				expect(first.list.items[0]?.title).toBe(`Video ${total - 1}`);
				expect(first.list.nextCursor).toEqual(expect.any(String));

				const rest = await p.app.inject({
					method: "GET",
					url: `/api/videos?owner=me&limit=${HOME_PAGE_SIZE}&cursor=${encodeURIComponent(first.list.nextCursor ?? "")}`,
					headers: sessionHeader(owner.cookie),
				});
				expect(rest.statusCode).toBe(200);
				const page = rest.json() as {
					items: { title: string }[];
					nextCursor: string | null;
				};
				expect(page.items.map((item) => item.title)).toEqual(
					Array.from({ length: 5 }, (_, i) => `Video ${4 - i}`),
				);
				expect(page.nextCursor).toBeNull();

				const wrongScope = await p.app.inject({
					method: "GET",
					url: `/api/videos?limit=${HOME_PAGE_SIZE}&cursor=${encodeURIComponent(first.list.nextCursor ?? "")}`,
					headers: sessionHeader(owner.cookie),
				});
				expect(wrongScope.statusCode).toBe(400);
				expect(wrongScope.json()).toMatchObject({ error: "invalid_cursor" });
			} finally {
				await p.close();
			}
		});
	});

	describe("profile picture", () => {
		it("stores a Google picture and shows it, drops anything else", async () => {
			const p = await createTestApp();
			try {
				const good = "https://lh3.googleusercontent.com/a/ACg8oc=s96-c";
				const start = await startWebSignIn(p, "/");
				const signedIn = await signInWebWithPicture(p, start, good);
				const user = await collections(p.db).users.findOne({
					email: "pic@cosmoxyn.com",
				});
				expect(user?.pictureUrl).toBe(good);
				const home = await p.app.inject({
					method: "GET",
					url: "/",
					headers: sessionHeader(signedIn),
				});
				expect(home.body).toContain(
					`src="https://lh3.googleusercontent.com/a/ACg8oc=s96-c"`,
				);
				expect(home.body).toContain('data-testid="avatar-img"');
				expect(home.body).toContain('referrerpolicy="no-referrer"');
				expect(home.body).toContain('data-testid="avatar-initials"');

				const again = await signInWebWithPicture(
					p,
					await startWebSignIn(p, "/"),
					"http://evil.com/pic.png",
				);
				const after = await collections(p.db).users.findOne({
					email: "pic@cosmoxyn.com",
				});
				expect(after?.pictureUrl).toBeNull();
				const homeAfter = await p.app.inject({
					method: "GET",
					url: "/",
					headers: sessionHeader(again),
				});
				expect(homeAfter.body).not.toContain('data-testid="avatar-img"');
				expect(homeAfter.body).not.toContain("evil.com");
			} finally {
				await p.close();
			}
		});

		it("gives an existing user without a picture one on the next sign-in", async () => {
			const p = await createTestApp();
			try {
				const first = await signInWebWithPicture(
					p,
					await startWebSignIn(p, "/"),
					null,
				);
				expect(
					(
						await collections(p.db).users.findOne({
							email: "pic@cosmoxyn.com",
						})
					)?.pictureUrl,
				).toBeNull();
				const before = await p.app.inject({
					method: "GET",
					url: "/",
					headers: sessionHeader(first),
				});
				expect(before.body).toContain(">PR</span>");
				await signInWebWithPicture(
					p,
					await startWebSignIn(p, "/"),
					"https://lh3.googleusercontent.com/a/new",
				);
				expect(
					(
						await collections(p.db).users.findOne({
							email: "pic@cosmoxyn.com",
						})
					)?.pictureUrl,
				).toBe("https://lh3.googleusercontent.com/a/new");
			} finally {
				await p.close();
			}
		});

		it("never serves a stored picture URL that is not Google's", async () => {
			const p = await createTestApp();
			try {
				const person = await signInWithKey(p, "old@cosmoxyn.com");
				await collections(p.db).users.updateOne(
					{ email: "old@cosmoxyn.com" },
					{ $set: { pictureUrl: 'https://evil.com/x.png" onerror="alert(1)' } },
				);
				const home = await p.app.inject({
					method: "GET",
					url: "/",
					headers: sessionHeader(person.cookie),
				});
				expect(home.body).not.toContain("evil.com");
				const me = await p.app.inject({
					method: "GET",
					url: "/api/me",
					headers: bearer(person.apiKey),
				});
				expect(me.json()).toMatchObject({ pictureUrl: null });
			} finally {
				await p.close();
			}
		});
	});
});

async function signInWebWithPicture(
	p: TestApp,
	start: Awaited<ReturnType<typeof startWebSignIn>>,
	picture: string | null,
): Promise<string> {
	const code = p.google.issue(
		{
			email: "pic@cosmoxyn.com",
			name: "Pia Rao",
			nonce: start.nonce,
			picture,
		},
		start.location.searchParams.get("code_challenge"),
	);
	const response = await p.app.inject({
		method: "GET",
		url: `/auth/google/callback?${new URLSearchParams({ code, state: start.state })}`,
		headers: { cookie: start.cookie },
	});
	const cookie = response.cookies.find((c) => c.name === "loom_session");
	if (cookie === undefined) {
		throw new Error(`sign-in failed with ${response.statusCode}`);
	}
	return cookie.value;
}
