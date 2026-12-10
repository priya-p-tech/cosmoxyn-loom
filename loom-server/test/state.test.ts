import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
	deriveKey,
	hmac,
	safeEqual,
	sha256Hex,
} from "../src/security/crypto.js";
import {
	createState,
	type StatePayload,
	verifyState,
} from "../src/security/state.js";

const secret = randomBytes(32);
const now = new Date("2026-12-10T10:00:00.000Z");
const iat = Math.floor(now.getTime() / 1000);

function payload(overrides: Partial<StatePayload> = {}): StatePayload {
	return {
		n: "nonce-value-1234",
		k: "desktop",
		p: 4280,
		d: "desktop",
		x: null,
		iat,
		...overrides,
	};
}

function b64(value: unknown): string {
	return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function signRaw(body: string): string {
	const signed = `v1.${body}`;
	return `${signed}.${hmac(deriveKey(secret, "state"), signed)}`;
}

describe("crypto helpers", () => {
	it("sha256Hex is lower-case hex of SHA-256", () => {
		expect(sha256Hex("abc")).toBe(
			"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
		);
	});

	it("deriveKey gives distinct 32-byte keys per purpose", () => {
		const state = deriveKey(secret, "state");
		const cursor = deriveKey(secret, "cursor");
		expect(state).toHaveLength(32);
		expect(cursor).toHaveLength(32);
		expect(state.equals(cursor)).toBe(false);
		expect(state.equals(secret)).toBe(false);
	});

	it("safeEqual compares strings of any length", () => {
		expect(safeEqual("abc", "abc")).toBe(true);
		expect(safeEqual("abc", "abd")).toBe(false);
		expect(safeEqual("abc", "abcd")).toBe(false);
		expect(safeEqual("", "")).toBe(true);
	});
});

describe("OAuth state", () => {
	it("round-trips a desktop payload", () => {
		const raw = createState(secret, payload());
		expect(raw.startsWith("v1.")).toBe(true);
		expect(verifyState(secret, raw, now)).toEqual({
			ok: true,
			payload: payload(),
		});
	});

	it("round-trips a web payload without a port", () => {
		const web = payload({ k: "web", p: null, d: "web", x: "/v/abc" });
		expect(verifyState(secret, createState(secret, web), now)).toEqual({
			ok: true,
			payload: web,
		});
	});

	it("round-trips a desktop payload with the app's per-attempt state", () => {
		const withState = payload({ s: "A-_9".repeat(11) });
		expect(verifyState(secret, createState(secret, withState), now)).toEqual({
			ok: true,
			payload: withState,
		});
	});

	it("rejects one flipped character anywhere", () => {
		const raw = createState(secret, payload());
		for (const index of [3, 10, raw.length - 2]) {
			const flipped =
				raw.slice(0, index) +
				(raw[index] === "A" ? "B" : "A") +
				raw.slice(index + 1);
			const result = verifyState(secret, flipped, now);
			expect(result.ok).toBe(false);
		}
	});

	it("rejects a state signed with another secret", () => {
		const raw = createState(randomBytes(32), payload());
		expect(verifyState(secret, raw, now)).toEqual({
			ok: false,
			reason: "bad_signature",
		});
	});

	it("expires after 600 s and refuses an iat more than 60 s ahead", () => {
		const raw = createState(secret, payload());
		const at = (seconds: number) => new Date(now.getTime() + seconds * 1000);
		expect(verifyState(secret, raw, at(600)).ok).toBe(true);
		expect(verifyState(secret, raw, at(601))).toEqual({
			ok: false,
			reason: "expired",
		});
		expect(verifyState(secret, raw, at(-60)).ok).toBe(true);
		expect(verifyState(secret, raw, at(-61))).toEqual({
			ok: false,
			reason: "expired",
		});
	});

	it("rejects malformed input", () => {
		for (const raw of [
			"",
			"v1",
			"v1.",
			"v1..",
			"v2.abc.def",
			"garbage",
			`v1.${b64(payload())}`,
			`${createState(secret, payload())}.extra`,
		]) {
			expect(verifyState(secret, raw, now)).toEqual({
				ok: false,
				reason: "malformed",
			});
		}
	});

	it("rejects a correctly signed body that is not a valid payload", () => {
		for (const body of [
			b64({ ...payload(), k: "admin" }),
			b64({ ...payload(), p: 70000 }),
			b64({ ...payload(), n: 5 }),
			b64({ ...payload(), s: "short" }),
			b64({ ...payload(), s: "a".repeat(129) }),
			b64({ ...payload(), s: `${"a".repeat(20)}&api_key=x` }),
			b64({ ...payload(), s: null }),
			b64([1, 2]),
			Buffer.from("not json").toString("base64url"),
		]) {
			expect(verifyState(secret, signRaw(body), now)).toEqual({
				ok: false,
				reason: "malformed",
			});
		}
	});
});
