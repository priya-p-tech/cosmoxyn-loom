import type { CookieSerializeOptions } from "@fastify/cookie";
import { type Db, ObjectId } from "mongodb";
import type { Config } from "../config.js";
import { collections } from "../db.js";
import { randomToken, sha256Hex } from "../security/crypto.js";

export const SESSION_TTL_SEC = 30 * 24 * 60 * 60;
export const SESSION_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const USER_AGENT_MAX = 200;

export function cookieName(config: Pick<Config, "cookieSecure">): string {
	return config.cookieSecure ? "__Host-loom_session" : "loom_session";
}

export function cookieOptions(
	config: Pick<Config, "cookieSecure">,
): CookieSerializeOptions {
	return {
		httpOnly: true,
		sameSite: "lax",
		path: "/",
		maxAge: SESSION_TTL_SEC,
		secure: config.cookieSecure,
	};
}

export async function createWebSession(
	db: Db,
	userId: ObjectId,
	userAgent: string | undefined,
	now: Date,
): Promise<string> {
	const token = randomToken(32);
	await collections(db).webSessions.insertOne({
		_id: new ObjectId(),
		userId,
		tokenHash: sha256Hex(token),
		createdAt: now,
		expiresAt: new Date(now.getTime() + SESSION_TTL_SEC * 1000),
		userAgent:
			userAgent === undefined || userAgent === ""
				? null
				: [...userAgent].slice(0, USER_AGENT_MAX).join(""),
	});
	return token;
}
