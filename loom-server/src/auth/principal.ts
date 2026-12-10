import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Db, ObjectId } from "mongodb";
import type { Clock } from "../clock.js";
import type { Config } from "../config.js";
import { collections, type UserDoc } from "../db.js";
import { ApiError } from "../errors.js";
import { serializeError } from "../log.js";
import { sha256Hex } from "../security/crypto.js";
import { stripQuery } from "../text.js";
import { cookieName, SESSION_TOKEN_RE } from "./sessions.js";

export type Principal =
	| { kind: "anonymous" }
	| { kind: "invalid" }
	| { kind: "apiKey"; user: UserDoc; keyId: ObjectId }
	| { kind: "session"; user: UserDoc; sessionId: ObjectId };

export type AuthenticatedPrincipal = Extract<
	Principal,
	{ kind: "apiKey" | "session" }
>;

declare module "fastify" {
	interface FastifyRequest {
		principal: Principal;
	}
}

const BEARER_RE = /^Bearer (loom_[A-Za-z0-9_-]{43})$/;
const LAST_USED_INTERVAL_MS = 60_000;
const ANONYMOUS: Principal = { kind: "anonymous" };
const INVALID: Principal = { kind: "invalid" };

export interface PrincipalDeps {
	db: Db;
	config: Pick<Config, "cookieSecure">;
	clock: Clock;
	skipLookup?: (request: FastifyRequest) => boolean;
}

export function skipsAuth(url: string): boolean {
	const path = stripQuery(url);
	return path === "/healthz" || path.startsWith("/static/");
}

async function fromApiKey(
	request: FastifyRequest,
	header: string,
	{ db, clock }: PrincipalDeps,
): Promise<Principal> {
	const match = BEARER_RE.exec(header);
	if (!match?.[1]) return INVALID;
	const c = collections(db);
	const key = await c.apiKeys.findOne({
		keyHash: sha256Hex(match[1]),
		revokedAt: null,
	});
	if (!key) return INVALID;
	const user = await c.users.findOne({ _id: key.userId, disabled: false });
	if (!user) return INVALID;

	const now = clock.now();
	const staleBefore = new Date(now.getTime() - LAST_USED_INTERVAL_MS);
	if (key.lastUsedAt === null || key.lastUsedAt <= staleBefore) {
		c.apiKeys
			.updateOne(
				{
					_id: key._id,
					$or: [{ lastUsedAt: null }, { lastUsedAt: { $lte: staleBefore } }],
				},
				{ $set: { lastUsedAt: now } },
			)
			.catch((error: unknown) => {
				request.log.warn(
					{ err: serializeError(error) },
					"api key lastUsedAt update failed",
				);
			});
	}
	return { kind: "apiKey", user, keyId: key._id };
}

async function fromSession(
	request: FastifyRequest,
	{ db, config, clock }: PrincipalDeps,
): Promise<Principal> {
	const token = request.cookies[cookieName(config)];
	if (token === undefined || !SESSION_TOKEN_RE.test(token)) return ANONYMOUS;
	const c = collections(db);
	const session = await c.webSessions.findOne({
		tokenHash: sha256Hex(token),
		expiresAt: { $gt: clock.now() },
	});
	if (!session) return ANONYMOUS;
	const user = await c.users.findOne({ _id: session.userId, disabled: false });
	if (!user) return ANONYMOUS;
	return { kind: "session", user, sessionId: session._id };
}

export function registerPrincipal(app: FastifyInstance, deps: PrincipalDeps) {
	app.decorateRequest("principal");
	app.addHook("onRequest", async (request) => {
		request.principal = ANONYMOUS;
		if (skipsAuth(request.url)) return;
		if (deps.skipLookup?.(request)) return;
		const header = request.headers.authorization;
		request.principal =
			header !== undefined
				? await fromApiKey(request, header, deps)
				: await fromSession(request, deps);
	});
}

function unauthorized(): ApiError {
	return new ApiError(401, "unauthorized");
}

export function authenticated(request: FastifyRequest): AuthenticatedPrincipal {
	const principal = request.principal;
	if (principal.kind !== "apiKey" && principal.kind !== "session") {
		throw unauthorized();
	}
	return principal;
}

export function apiKeyPrincipal(
	request: FastifyRequest,
): Extract<Principal, { kind: "apiKey" }> {
	const principal = request.principal;
	if (principal.kind !== "apiKey") throw unauthorized();
	return principal;
}

export async function requireAuth(request: FastifyRequest) {
	authenticated(request);
}

export async function requireApiKey(request: FastifyRequest) {
	apiKeyPrincipal(request);
}

const UNSAFE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export function sameOriginGuard(config: Pick<Config, "publicBaseUrl">) {
	const expected = new URL(config.publicBaseUrl).origin;
	return async function requireSameOrigin(request: FastifyRequest) {
		if (request.principal.kind !== "session") return;
		if (!UNSAFE_METHODS.has(request.method)) return;
		if (request.headers.origin !== expected) {
			throw new ApiError(403, "forbidden");
		}
	};
}
