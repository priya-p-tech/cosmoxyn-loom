import { createRemoteJWKSet, type JWTPayload, jwtVerify } from "jose";
import type { Config } from "../config.js";

export interface GoogleIdentity {
	sub: string;
	email: string;
	emailVerified: boolean;
	hd: string | null;
	name: string | null;
	picture: string | null;
	nonce: string | null;
}

export interface GoogleClient {
	exchangeCode(code: string): Promise<GoogleIdentity>;
}

export type GoogleFailure =
	| "token_request_failed"
	| "token_response_invalid"
	| "id_token_invalid";

export class GoogleAuthError extends Error {
	readonly reason: GoogleFailure;
	readonly causeType: string | null;

	constructor(reason: GoogleFailure, cause?: unknown) {
		super(`Google sign-in failed: ${reason}`);
		this.name = "GoogleAuthError";
		this.reason = reason;
		this.causeType = cause instanceof Error ? cause.name : null;
	}
}

const TOKEN_TIMEOUT_MS = 10_000;
const CLOCK_TOLERANCE_SEC = 60;

type GoogleConfig = Pick<
	Config,
	| "googleAuthUrl"
	| "googleTokenUrl"
	| "googleJwksUrl"
	| "googleIssuers"
	| "googleWebClientId"
	| "googleWebClientSecret"
	| "redirectUri"
	| "workspaceDomain"
>;

export function buildGoogleAuthUrl(
	config: GoogleConfig,
	{ state, nonce }: { state: string; nonce: string },
): string {
	const query = new URLSearchParams({
		client_id: config.googleWebClientId,
		redirect_uri: config.redirectUri,
		response_type: "code",
		scope: "openid email profile",
		hd: config.workspaceDomain,
		state,
		nonce,
		prompt: "select_account",
		access_type: "online",
	});
	return `${config.googleAuthUrl}?${query.toString().replaceAll("+", "%20")}`;
}

function optionalString(value: unknown): string | null {
	return typeof value === "string" && value !== "" ? value : null;
}

function requiredString(value: unknown): string {
	if (typeof value !== "string" || value === "") {
		throw new GoogleAuthError("id_token_invalid");
	}
	return value;
}

function toIdentity(payload: JWTPayload): GoogleIdentity {
	return {
		sub: requiredString(payload.sub),
		email: requiredString(payload.email),
		emailVerified: payload.email_verified === true,
		hd: optionalString(payload.hd),
		name: optionalString(payload.name),
		picture: optionalString(payload.picture),
		nonce: optionalString(payload.nonce),
	};
}

export class HttpGoogleClient implements GoogleClient {
	private readonly config: GoogleConfig;
	private readonly jwks: ReturnType<typeof createRemoteJWKSet>;

	constructor(config: GoogleConfig) {
		this.config = config;
		this.jwks = createRemoteJWKSet(new URL(config.googleJwksUrl));
	}

	private async requestIdToken(code: string): Promise<string> {
		let response: Response;
		try {
			response = await fetch(this.config.googleTokenUrl, {
				method: "POST",
				headers: {
					"content-type": "application/x-www-form-urlencoded",
					accept: "application/json",
				},
				body: new URLSearchParams({
					code,
					client_id: this.config.googleWebClientId,
					client_secret: this.config.googleWebClientSecret,
					redirect_uri: this.config.redirectUri,
					grant_type: "authorization_code",
				}),
				signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
			});
		} catch (error) {
			throw new GoogleAuthError("token_request_failed", error);
		}
		if (!response.ok) {
			await response.body?.cancel();
			throw new GoogleAuthError("token_request_failed");
		}
		let body: unknown;
		try {
			body = await response.json();
		} catch (error) {
			throw new GoogleAuthError("token_response_invalid", error);
		}
		const idToken =
			typeof body === "object" && body !== null
				? (body as Record<string, unknown>).id_token
				: undefined;
		if (typeof idToken !== "string" || idToken === "") {
			throw new GoogleAuthError("token_response_invalid");
		}
		return idToken;
	}

	async exchangeCode(code: string): Promise<GoogleIdentity> {
		const idToken = await this.requestIdToken(code);
		let payload: JWTPayload;
		try {
			({ payload } = await jwtVerify(idToken, this.jwks, {
				issuer: this.config.googleIssuers,
				audience: this.config.googleWebClientId,
				algorithms: ["RS256"],
				clockTolerance: CLOCK_TOLERANCE_SEC,
			}));
		} catch (error) {
			throw new GoogleAuthError("id_token_invalid", error);
		}
		return toIdentity(payload);
	}
}
