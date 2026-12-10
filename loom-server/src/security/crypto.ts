import {
	createHash,
	createHmac,
	hkdfSync,
	randomBytes,
	timingSafeEqual,
} from "node:crypto";

export type KeyPurpose = "state" | "cursor";

export function randomToken(bytes = 32): string {
	return randomBytes(bytes).toString("base64url");
}

export function pkceChallenge(verifier: string): string {
	return createHash("sha256").update(verifier, "ascii").digest("base64url");
}

export function sha256Hex(value: string): string {
	return createHash("sha256").update(value, "utf8").digest("hex");
}

export function deriveKey(secret: Buffer, purpose: KeyPurpose): Buffer {
	return Buffer.from(
		hkdfSync(
			"sha256",
			secret,
			Buffer.alloc(0),
			`cosmoxyn-loom/${purpose}/v1`,
			32,
		),
	);
}

export function hmac(key: Buffer, data: string): string {
	return createHmac("sha256", key).update(data, "utf8").digest("base64url");
}

export function safeEqual(a: string, b: string): boolean {
	const left = Buffer.from(a, "utf8");
	const right = Buffer.from(b, "utf8");
	if (left.length !== right.length) return false;
	return timingSafeEqual(left, right);
}
