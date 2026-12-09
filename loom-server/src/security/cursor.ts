import { z } from "zod";
import { deriveKey, hmac, safeEqual } from "./crypto.js";

const CursorSchema = z.strictObject({
	t: z.number().int().nonnegative(),
	i: z.string().regex(/^[0-9a-f]{24}$/),
	f: z.string().regex(/^[0-9a-f]{16}$/),
});

export type CursorPayload = z.infer<typeof CursorSchema>;

const PART_RE = /^[A-Za-z0-9_-]+$/;

function sign(secret: Buffer, body: string): string {
	return hmac(deriveKey(secret, "cursor"), body);
}

export function encodeCursor(secret: Buffer, payload: CursorPayload): string {
	const body = Buffer.from(JSON.stringify(payload), "utf8").toString(
		"base64url",
	);
	return `${body}.${sign(secret, body)}`;
}

export function decodeCursor(
	secret: Buffer,
	raw: string,
	fingerprint: string,
): CursorPayload | null {
	const parts = raw.split(".");
	if (parts.length !== 2) return null;
	const [body, signature] = parts;
	if (
		body === undefined ||
		signature === undefined ||
		!PART_RE.test(body) ||
		!PART_RE.test(signature)
	) {
		return null;
	}
	if (!safeEqual(signature, sign(secret, body))) return null;
	let json: unknown;
	try {
		json = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
	} catch {
		return null;
	}
	const parsed = CursorSchema.safeParse(json);
	if (!parsed.success || parsed.data.f !== fingerprint) return null;
	return parsed.data;
}
