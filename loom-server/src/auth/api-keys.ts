import { randomToken, sha256Hex } from "../security/crypto.js";

export const API_KEY_PREFIX = "loom_";
export const API_KEY_RE = /^loom_[A-Za-z0-9_-]{43}$/;

export function mintApiKey(): string {
	return `${API_KEY_PREFIX}${randomToken(32)}`;
}

export function hashApiKey(raw: string): string {
	return sha256Hex(raw);
}
