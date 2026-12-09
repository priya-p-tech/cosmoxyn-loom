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
	private readonly codes = new Map<string, GoogleIdentity>();
	private readonly secrets: string[] = [];
	failNext = false;
	exchanges = 0;

	issue(claims: IssueClaims): string {
		const code = `fake-code-${randomToken(12)}`;
		this.secrets.push(code);
		this.codes.set(code, {
			sub: claims.sub ?? `sub-${claims.email.toLowerCase()}`,
			email: claims.email,
			emailVerified: claims.emailVerified ?? true,
			hd: claims.hd === undefined ? "cosmoxyn.com" : claims.hd,
			name: claims.name ?? "Ana Rao",
			picture: claims.picture ?? null,
			nonce: claims.nonce,
		});
		return code;
	}

	async exchangeCode(code: string): Promise<GoogleIdentity> {
		this.exchanges += 1;
		if (this.failNext) {
			this.failNext = false;
			throw new GoogleAuthError("token_request_failed");
		}
		const identity = this.codes.get(code);
		if (identity === undefined) {
			throw new GoogleAuthError("token_request_failed");
		}
		this.codes.delete(code);
		this.secrets.push(`fake-at-${randomToken(12)}`, `fake-id-${code}`);
		return identity;
	}

	issuedSecrets(): string[] {
		return [...this.secrets];
	}
}
