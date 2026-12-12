import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { type Db, MongoServerError, ObjectId } from "mongodb";
import { hashApiKey, mintApiKey } from "../auth/api-keys.js";
import {
	buildGoogleAuthUrl,
	GoogleAuthError,
	type GoogleClient,
	type GoogleIdentity,
} from "../auth/google.js";
import { safePictureUrl } from "../auth/picture.js";
import {
	cookieName,
	cookieOptions,
	createWebSession,
} from "../auth/sessions.js";
import type { Clock } from "../clock.js";
import type { Config } from "../config.js";
import { collections, type UserDoc } from "../db.js";
import { pkceChallenge, randomToken } from "../security/crypto.js";
import { AUTH_PAGE_CSP } from "../security/headers.js";
import {
	createState,
	DESKTOP_STATE_RE,
	STATE_MAX_AGE_SEC,
	type StatePayload,
	verifyState,
} from "../security/state.js";
import {
	accountConflictPage,
	BROKEN_LINK_MESSAGE,
	badLinkPage,
	cancelledPage,
	disabledPage,
	EXPIRED_LINK_MESSAGE,
	googleErrorPage,
	notCompanyPage,
} from "../views/auth-pages.js";
import type { HomeTab } from "../views/home-page.js";

export interface SigninDeps {
	db: Db;
	config: Config;
	clock: Clock;
	google: GoogleClient;
}

const PORT_RE = /^\d{1,5}$/;
const MIN_PORT = 1024;
const MAX_PORT = 65535;
const NEXT_RE = /^\/v\/[A-Za-z0-9_-]{16}(\?t=\d{1,5})?$/;
const HOME_NEXT_RE =
	/^\/(?:\?tab=team(?:&q=(?:[A-Za-z0-9_.!~*'()-]|%[0-9A-F]{2})+)?)?$/;
const NEXT_MAX = 200;

type Platform = "desktop" | "web";

const CALLBACK_PATH = "/auth/google/callback";

function bindingCookieName(nonce: string): string {
	return `loom_oauth_${nonce}`;
}

function noStore(reply: FastifyReply): FastifyReply {
	return reply
		.header("cache-control", "no-store")
		.header("referrer-policy", "no-referrer")
		.header("x-robots-tag", "noindex");
}

export function sendAuthPage(
	reply: FastifyReply,
	status: number,
	html: string,
) {
	return noStore(reply)
		.code(status)
		.header("content-security-policy", AUTH_PAGE_CSP)
		.type("text/html; charset=utf-8")
		.send(html);
}

function sendRedirect(reply: FastifyReply, location: string) {
	return noStore(reply).code(302).header("location", location).send();
}

function readQuery<K extends string>(
	request: FastifyRequest,
	names: readonly K[],
): Record<K, string | undefined> | null {
	const query = (request.query ?? {}) as Record<string, unknown>;
	const result = {} as Record<K, string | undefined>;
	for (const name of names) {
		const value = query[name];
		if (value !== undefined && typeof value !== "string") return null;
		result[name] = value;
	}
	return result;
}

function parsePort(raw: string | undefined): number | null | undefined {
	if (raw === undefined) return null;
	if (!PORT_RE.test(raw)) return undefined;
	const port = Number(raw);
	return port >= MIN_PORT && port <= MAX_PORT ? port : undefined;
}

function parseDesktopState(raw: string | undefined): string | null | undefined {
	if (raw === undefined) return null;
	return DESKTOP_STATE_RE.test(raw) ? raw : undefined;
}

function parsePlatform(raw: string | undefined): Platform | undefined {
	if (raw === undefined) return "desktop";
	return raw === "desktop" || raw === "web" ? raw : undefined;
}

function decodesCleanly(value: string): boolean {
	try {
		decodeURIComponent(value);
		return true;
	} catch {
		return false;
	}
}

export function validNext(raw: string | undefined): string {
	if (raw === undefined || raw.length > NEXT_MAX) return "/";
	if (NEXT_RE.test(raw)) return raw;
	return HOME_NEXT_RE.test(raw) && decodesCleanly(raw) ? raw : "/";
}

export function homeNext(tab: HomeTab, q: string): string {
	if (tab !== "team") return "/";
	if (q === "") return "/?tab=team";
	const next = `/?tab=team&q=${encodeURIComponent(q)}`;
	return validNext(next) === next ? next : "/?tab=team";
}

function retryHref(payload: StatePayload): string {
	if (payload.k === "web") {
		return `/auth/web/start?next=${encodeURIComponent(payload.x ?? "/")}`;
	}
	const port = payload.p === null ? "" : `&port=${payload.p}`;
	const state = payload.s === undefined ? "" : `&state=${payload.s}`;
	return `/api/desktop/session/request?type=api_key${port}&platform=${payload.d}${state}`;
}

function isDuplicateKey(error: unknown): boolean {
	return error instanceof MongoServerError && error.code === 11000;
}

function isCompanyIdentity(
	identity: GoogleIdentity,
	workspaceDomain: string,
): boolean {
	return (
		identity.emailVerified === true &&
		(identity.hd ?? "").toLowerCase() === workspaceDomain
	);
}

export const signinRoutes: FastifyPluginAsync<SigninDeps> = async (
	app,
	{ db, config, clock, google },
) => {
	const c = collections(db);

	async function startSignIn(
		reply: FastifyReply,
		fields: Omit<StatePayload, "n" | "iat">,
	) {
		const now = clock.now();
		const nonce = randomToken(16);
		const codeVerifier = randomToken(32);
		await c.oauthStates.insertOne({
			_id: nonce,
			kind: fields.k,
			codeVerifier,
			createdAt: now,
			expiresAt: new Date(now.getTime() + STATE_MAX_AGE_SEC * 1000),
		});
		const state = createState(config.stateSigningSecret, {
			...fields,
			n: nonce,
			iat: Math.floor(now.getTime() / 1000),
		});
		reply.setCookie(bindingCookieName(nonce), "1", {
			httpOnly: true,
			sameSite: "lax",
			path: CALLBACK_PATH,
			maxAge: STATE_MAX_AGE_SEC,
			secure: config.cookieSecure,
		});
		return sendRedirect(
			reply,
			buildGoogleAuthUrl(config, {
				state,
				nonce,
				codeChallenge: pkceChallenge(codeVerifier),
			}),
		);
	}

	async function upsertUser(
		identity: GoogleIdentity,
		now: Date,
	): Promise<UserDoc | null> {
		const email = identity.email.toLowerCase();
		const profile = {
			name: identity.name,
			pictureUrl: safePictureUrl(identity.picture),
			lastSeenAt: now,
		};
		const run = async () => {
			const bySub = await c.users.findOneAndUpdate(
				{ googleSub: identity.sub },
				{ $set: { email, ...profile } },
				{ returnDocument: "after" },
			);
			if (bySub !== null) return bySub;
			return c.users.findOneAndUpdate(
				{ email },
				{
					$set: { googleSub: identity.sub, ...profile },
					$setOnInsert: { email, createdAt: now, disabled: false },
				},
				{ upsert: true, returnDocument: "after" },
			);
		};
		let user: UserDoc | null;
		try {
			user = await run();
		} catch (error) {
			if (!isDuplicateKey(error)) throw error;
			try {
				user = await run();
			} catch (retryError) {
				if (!isDuplicateKey(retryError)) throw retryError;
				return null;
			}
		}
		if (user === null) throw new Error("user upsert returned no document");
		return user;
	}

	async function mintKey(
		userId: ObjectId,
		deviceLabel: Platform,
		now: Date,
	): Promise<string> {
		const apiKey = mintApiKey();
		await c.apiKeys.insertOne({
			_id: new ObjectId(),
			userId,
			keyHash: hashApiKey(apiKey),
			deviceLabel,
			createdAt: now,
			lastUsedAt: null,
			revokedAt: null,
		});
		return apiKey;
	}

	app.get("/api/desktop/session/request", async (request, reply) => {
		const query = readQuery(request, [
			"type",
			"port",
			"platform",
			"state",
		] as const);
		if (query === null) {
			return sendAuthPage(reply, 400, badLinkPage(BROKEN_LINK_MESSAGE));
		}
		const port = parsePort(query.port);
		const platform = parsePlatform(query.platform);
		const desktopState = parseDesktopState(query.state);
		if (
			(query.type !== undefined && query.type !== "api_key") ||
			port === undefined ||
			platform === undefined ||
			desktopState === undefined
		) {
			return sendAuthPage(reply, 400, badLinkPage(BROKEN_LINK_MESSAGE));
		}
		return startSignIn(reply, {
			k: "desktop",
			p: port,
			d: platform,
			x: null,
			...(desktopState === null ? {} : { s: desktopState }),
		});
	});

	app.get("/auth/web/start", async (request, reply) => {
		const query = readQuery(request, ["next"] as const);
		return startSignIn(reply, {
			k: "web",
			p: null,
			d: "web",
			x: validNext(query?.next),
		});
	});

	app.get(CALLBACK_PATH, async (request, reply) => {
		const expired = () =>
			sendAuthPage(reply, 400, badLinkPage(EXPIRED_LINK_MESSAGE));
		const refuse = (reason: string) =>
			request.log.info({ reason }, "sign-in refused");

		const query = readQuery(request, ["code", "state", "error"] as const);
		if (query === null || query.state === undefined) return expired();

		const now = clock.now();
		const verified = verifyState(config.stateSigningSecret, query.state, now);
		if (!verified.ok) {
			refuse(`state_${verified.reason}`);
			return expired();
		}
		const payload = verified.payload;
		const binding = bindingCookieName(payload.n);
		if (request.cookies[binding] !== "1") {
			refuse("other_browser");
			return expired();
		}
		reply.clearCookie(binding, {
			httpOnly: true,
			sameSite: "lax",
			path: CALLBACK_PATH,
			secure: config.cookieSecure,
		});
		const consumed = await c.oauthStates.findOneAndDelete({
			_id: payload.n,
			expiresAt: { $gt: now },
		});
		if (consumed === null || consumed.kind !== payload.k) {
			refuse("state_not_found");
			return expired();
		}

		if (query.error !== undefined) {
			if (query.error === "access_denied") {
				return sendAuthPage(reply, 200, cancelledPage(retryHref(payload)));
			}
			refuse("google_error");
			return sendAuthPage(reply, 400, googleErrorPage());
		}
		if (query.code === undefined || query.code === "") return expired();

		let identity: GoogleIdentity;
		try {
			identity = await google.exchangeCode(query.code, consumed.codeVerifier);
		} catch (error) {
			request.log.warn(
				{
					reason:
						error instanceof GoogleAuthError ? error.reason : "exchange_failed",
					causeType:
						error instanceof GoogleAuthError
							? error.causeType
							: error instanceof Error
								? error.name
								: null,
				},
				"google code exchange failed",
			);
			return sendAuthPage(reply, 502, googleErrorPage());
		}

		if (identity.nonce !== payload.n) {
			refuse("nonce_mismatch");
			return expired();
		}
		if (!isCompanyIdentity(identity, config.workspaceDomain)) {
			refuse("not_company_account");
			return sendAuthPage(reply, 403, notCompanyPage(config.workspaceDomain));
		}

		const user = await upsertUser(identity, now);
		if (user === null) {
			refuse("email_taken");
			return sendAuthPage(reply, 409, accountConflictPage());
		}
		if (user.disabled) {
			refuse("user_disabled");
			return sendAuthPage(reply, 403, disabledPage());
		}

		const token = await createWebSession(
			db,
			user._id,
			request.headers["user-agent"],
			now,
		);
		reply.setCookie(cookieName(config), token, cookieOptions(config));

		if (payload.k === "web") {
			return sendRedirect(reply, validNext(payload.x ?? undefined));
		}
		const apiKey = await mintKey(user._id, payload.d, now);
		const state = payload.s === undefined ? "" : `&state=${payload.s}`;
		const params = `api_key=${apiKey}&user_id=${user._id.toHexString()}${state}`;
		const location =
			payload.p === null
				? `${config.appLinkScheme}://signin?${params}`
				: `http://127.0.0.1:${payload.p}/?type=api_key&${params}`;
		return sendRedirect(reply, location);
	});
};
