import { z } from "zod";
import { deriveKey, hmac, safeEqual } from "./crypto.js";

export const STATE_MAX_AGE_SEC = 600;
const STATE_MAX_SKEW_SEC = 60;
const VERSION = "v1";
export const DESKTOP_STATE_RE = /^[A-Za-z0-9_-]{16,128}$/;

const PayloadSchema = z.strictObject({
	n: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
	k: z.enum(["desktop", "web"]),
	p: z.number().int().min(1024).max(65535).nullable(),
	d: z.enum(["desktop", "web"]),
	x: z.string().max(200).nullable(),
	s: z.string().regex(DESKTOP_STATE_RE).optional(),
	iat: z.number().int().nonnegative(),
});

export type StatePayload = z.infer<typeof PayloadSchema>;

export type StateResult =
	| { ok: true; payload: StatePayload }
	| { ok: false; reason: "malformed" | "bad_signature" | "expired" };

function sign(secret: Buffer, signed: string): string {
	return hmac(deriveKey(secret, "state"), signed);
}

export function createState(secret: Buffer, payload: StatePayload): string {
	const body = Buffer.from(JSON.stringify(payload), "utf8").toString(
		"base64url",
	);
	const signed = `${VERSION}.${body}`;
	return `${signed}.${sign(secret, signed)}`;
}

function parseBody(body: string): StatePayload | null {
	try {
		const json: unknown = JSON.parse(
			Buffer.from(body, "base64url").toString("utf8"),
		);
		const parsed = PayloadSchema.safeParse(json);
		return parsed.success ? parsed.data : null;
	} catch {
		return null;
	}
}

export function verifyState(
	secret: Buffer,
	raw: string,
	now: Date,
): StateResult {
	const parts = raw.split(".");
	if (parts.length !== 3) return { ok: false, reason: "malformed" };
	const [version, body, signature] = parts;
	if (
		version !== VERSION ||
		body === undefined ||
		signature === undefined ||
		!/^[A-Za-z0-9_-]+$/.test(body) ||
		!/^[A-Za-z0-9_-]+$/.test(signature)
	) {
		return { ok: false, reason: "malformed" };
	}
	if (!safeEqual(signature, sign(secret, `${version}.${body}`))) {
		return { ok: false, reason: "bad_signature" };
	}
	const payload = parseBody(body);
	if (payload === null) return { ok: false, reason: "malformed" };
	const nowSec = Math.floor(now.getTime() / 1000);
	if (
		nowSec - payload.iat > STATE_MAX_AGE_SEC ||
		payload.iat > nowSec + STATE_MAX_SKEW_SEC
	) {
		return { ok: false, reason: "expired" };
	}
	return { ok: true, payload };
}
