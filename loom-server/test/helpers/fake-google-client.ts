import { createHash } from "node:crypto";
import {
	GoogleAuthError,
	type GoogleClient,
	type GoogleIdentity,
} from "../../src/auth/google.js";
import { randomToken } from "../../src/security/crypto.js";

export type IssueClaims = Partial<GoogleIdentity> & {
	email: string;
	nonce: string;
};

export class FakeGoogleClient implements GoogleClient {
	private readonly codes = new Map<
		string,
		{ identity: GoogleIdentity; challenge: string | null }
	>();
	private readonly secrets: string[] = [];
	failNext = false;
	exchanges = 0;
	verifiers: Array<string | undefined> = [];

	issue(claims: IssueClaims, codeChallenge: string | null = null): string {
		const code = `fake-code-${randomToken(12)}`;
		this.secrets.push(code);
		const identity: GoogleIdentity = {
			sub: claims.sub ?? `sub-${claims.email.toLowerCase()}`,
			email: claims.email,
			emailVerified: claims.emailVerified ?? true,
			hd: claims.hd === undefined ? "cosmoxyn.com" : claims.hd,
			name: claims.name ?? "Ana Rao",
			picture: claims.picture ?? null,
			nonce: claims.nonce,
		};
		this.codes.set(code, { identity, challenge: codeChallenge });
		return code;
	}

	async exchangeCode(
		code: string,
		codeVerifier?: string,
	): Promise<GoogleIdentity> {
		this.exchanges += 1;
		this.verifiers.push(codeVerifier);
		if (this.failNext) {
			this.failNext = false;
			throw new GoogleAuthError("token_request_failed");
		}
		const pending = this.codes.get(code);
		if (pending === undefined) {
			throw new GoogleAuthError("token_request_failed");
		}
		this.codes.delete(code);
		if (
			pending.challenge !== null &&
			(codeVerifier === undefined ||
				createHash("sha256").update(codeVerifier).digest("base64url") !==
					pending.challenge)
		) {
			throw new GoogleAuthError("token_request_failed");
		}
		this.secrets.push(`fake-at-${randomToken(12)}`, `fake-id-${code}`);
		return pending.identity;
	}

	issuedSecrets(): string[] {
		return [...this.secrets];
	}
}
