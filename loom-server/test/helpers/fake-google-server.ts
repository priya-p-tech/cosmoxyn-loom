import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
	type CryptoKey,
	exportJWK,
	generateKeyPair,
	type JWTPayload,
	SignJWT,
} from "jose";

export interface FakeTokenRequest {
	code: string | null;
	clientId: string | null;
	clientSecret: string | null;
	redirectUri: string | null;
	grantType: string | null;
	codeVerifier: string | null;
}

export interface FakeGoogleServer {
	url: string;
	requests: FakeTokenRequest[];
	nextIdToken: (claims: JWTPayload, options?: SignOptions) => void;
	nextResponse: (status: number, body: unknown) => void;
	close(): Promise<void>;
}

interface SignOptions {
	key?: CryptoKey;
	kid?: string;
	alg?: string;
}

function readBody(request: IncomingMessage): Promise<string> {
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = [];
		request.on("data", (chunk: Buffer) => chunks.push(chunk));
		request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
		request.on("error", reject);
	});
}

export async function startFakeGoogleServer(): Promise<FakeGoogleServer> {
	const { publicKey, privateKey } = await generateKeyPair("RS256");
	const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256" };
	const requests: FakeTokenRequest[] = [];
	let pending: Promise<{ status: number; body: unknown }> | null = null;

	const server: Server = createServer(async (request, response) => {
		if (request.url === "/certs") {
			response.writeHead(200, { "content-type": "application/json" });
			response.end(JSON.stringify({ keys: [jwk] }));
			return;
		}
		if (request.url === "/token" && request.method === "POST") {
			const form = new URLSearchParams(await readBody(request));
			requests.push({
				code: form.get("code"),
				clientId: form.get("client_id"),
				clientSecret: form.get("client_secret"),
				redirectUri: form.get("redirect_uri"),
				grantType: form.get("grant_type"),
				codeVerifier: form.get("code_verifier"),
			});
			const next = pending ?? Promise.resolve({ status: 400, body: {} });
			pending = null;
			const { status, body } = await next;
			response.writeHead(status, { "content-type": "application/json" });
			response.end(JSON.stringify(body));
			return;
		}
		response.writeHead(404);
		response.end();
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

	return {
		url,
		requests,
		nextIdToken(claims, options = {}) {
			pending = new SignJWT(claims)
				.setProtectedHeader({
					alg: options.alg ?? "RS256",
					kid: options.kid ?? "k1",
				})
				.sign(options.key ?? privateKey)
				.then((idToken) => ({
					status: 200,
					body: {
						access_token: "fake-at-123",
						id_token: idToken,
						expires_in: 3600,
						token_type: "Bearer",
					},
				}));
		},
		nextResponse(status, body) {
			pending = Promise.resolve({ status, body });
		},
		close() {
			return new Promise((resolve) => {
				server.closeAllConnections();
				server.close(() => resolve());
			});
		},
	};
}
