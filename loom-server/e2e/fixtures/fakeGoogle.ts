import { createHash, randomBytes } from "node:crypto";
import {
	createServer,
	type IncomingMessage,
	type Server,
	type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import type { Page } from "@playwright/test";
import { exportJWK, generateKeyPair, SignJWT } from "jose";

export interface FakeGoogleOptions {
	port: number;
	clientId: string;
	clientSecret: string;
}

export interface FakeGoogle {
	url: string;
	issuedSecrets(): string[];
	close(): Promise<void>;
}

interface PendingCode {
	clientId: string;
	redirectUri: string;
	nonce: string;
	email: string;
	hd: string;
	emailVerified: boolean;
	name: string;
	codeChallenge: string;
}

function token(prefix: string): string {
	return `${prefix}${randomBytes(18).toString("base64url")}`;
}

function escapeHtml(value: string): string {
	return value
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;");
}

function readBody(request: IncomingMessage): Promise<string> {
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = [];
		request.on("data", (chunk: Buffer) => chunks.push(chunk));
		request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
		request.on("error", reject);
	});
}

function send(
	response: ServerResponse,
	status: number,
	type: string,
	body: string,
) {
	response.writeHead(status, {
		"content-type": type,
		"cache-control": "no-store",
	});
	response.end(body);
}

function redirect(response: ServerResponse, location: string) {
	response.writeHead(302, { location, "cache-control": "no-store" });
	response.end();
}

function chooserPage(query: URLSearchParams): string {
	const hidden = [
		"client_id",
		"redirect_uri",
		"state",
		"nonce",
		"code_challenge",
		"code_challenge_method",
	]
		.map(
			(name) =>
				`<input type="hidden" name="${name}" value="${escapeHtml(query.get(name) ?? "")}">`,
		)
		.join("");
	return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Choose an account</title></head><body><h1>Choose an account</h1><form method="post" action="/o/oauth2/v2/auth/decide">${hidden}<label>Email <input name="email" type="email" value=""></label><label>Hosted domain <input name="hd" value="${escapeHtml(query.get("hd") ?? "")}"></label><label><input name="email_verified" type="checkbox" value="1" checked> Email verified</label><label>Name <input name="name" value="Test Person"></label><button type="submit" name="action" value="continue">Continue</button><button type="submit" name="action" value="cancel">Cancel</button></form></body></html>`;
}

function withParams(base: string, params: Record<string, string>): string {
	const url = new URL(base);
	for (const [name, value] of Object.entries(params)) {
		url.searchParams.set(name, value);
	}
	return url.toString();
}

export async function startFakeGoogle(
	options: FakeGoogleOptions,
): Promise<FakeGoogle> {
	const { publicKey, privateKey } = await generateKeyPair("RS256");
	const jwk = { ...(await exportJWK(publicKey)), kid: "fake-1", alg: "RS256" };
	const codes = new Map<string, PendingCode>();
	const secrets: string[] = [];
	let base = "";

	async function handle(request: IncomingMessage, response: ServerResponse) {
		const url = new URL(request.url ?? "/", base);
		if (request.method === "GET" && url.pathname === "/o/oauth2/v2/auth") {
			if (url.searchParams.get("client_id") !== options.clientId) {
				return send(response, 400, "text/plain", "unknown client");
			}
			if (
				url.searchParams.has("code_challenge") &&
				url.searchParams.get("code_challenge_method") !== "S256"
			) {
				return send(response, 400, "text/plain", "unsupported PKCE method");
			}
			return send(
				response,
				200,
				"text/html; charset=utf-8",
				chooserPage(url.searchParams),
			);
		}
		if (
			request.method === "POST" &&
			url.pathname === "/o/oauth2/v2/auth/decide"
		) {
			const form = new URLSearchParams(await readBody(request));
			const redirectUri = form.get("redirect_uri") ?? "";
			const state = form.get("state") ?? "";
			if (form.get("action") === "cancel") {
				return redirect(
					response,
					withParams(redirectUri, { error: "access_denied", state }),
				);
			}
			const code = token("fake-code-");
			secrets.push(code);
			codes.set(code, {
				clientId: form.get("client_id") ?? "",
				redirectUri,
				nonce: form.get("nonce") ?? "",
				email: form.get("email") ?? "",
				hd: form.get("hd") ?? "",
				emailVerified: form.get("email_verified") === "1",
				name: form.get("name") ?? "",
				codeChallenge: form.get("code_challenge") ?? "",
			});
			return redirect(response, withParams(redirectUri, { code, state }));
		}
		if (request.method === "POST" && url.pathname === "/token") {
			const form = new URLSearchParams(await readBody(request));
			const code = form.get("code") ?? "";
			const pending = codes.get(code);
			codes.delete(code);
			if (
				pending === undefined ||
				form.get("client_id") !== options.clientId ||
				form.get("client_secret") !== options.clientSecret ||
				form.get("redirect_uri") !== pending.redirectUri ||
				form.get("grant_type") !== "authorization_code" ||
				(pending.codeChallenge !== "" &&
					createHash("sha256")
						.update(form.get("code_verifier") ?? "")
						.digest("base64url") !== pending.codeChallenge)
			) {
				return send(
					response,
					400,
					"application/json",
					JSON.stringify({ error: "invalid_grant" }),
				);
			}
			const now = Math.floor(Date.now() / 1000);
			const claims: Record<string, unknown> = {
				sub: createHash("sha256")
					.update(pending.email.toLowerCase())
					.digest("hex")
					.slice(0, 21),
				email: pending.email,
				email_verified: pending.emailVerified,
				name: pending.name,
				picture: null,
				nonce: pending.nonce,
			};
			if (pending.hd !== "") claims.hd = pending.hd;
			const idToken = await new SignJWT(claims)
				.setProtectedHeader({ alg: "RS256", kid: "fake-1" })
				.setIssuer(base)
				.setAudience(pending.clientId)
				.setIssuedAt(now)
				.setExpirationTime(now + 3600)
				.sign(privateKey);
			const accessToken = token("fake-at-");
			secrets.push(accessToken, idToken);
			return send(
				response,
				200,
				"application/json",
				JSON.stringify({
					access_token: accessToken,
					id_token: idToken,
					expires_in: 3600,
					token_type: "Bearer",
					scope: "openid email profile",
				}),
			);
		}
		if (request.method === "GET" && url.pathname === "/certs") {
			return send(
				response,
				200,
				"application/json",
				JSON.stringify({ keys: [jwk] }),
			);
		}
		if (request.method === "GET" && url.pathname === "/__issued") {
			return send(response, 200, "application/json", JSON.stringify(secrets));
		}
		return send(response, 404, "text/plain", "not found");
	}

	const server: Server = createServer((request, response) => {
		handle(request, response).catch(() => {
			if (!response.headersSent) send(response, 500, "text/plain", "error");
		});
	});
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(options.port, "127.0.0.1", resolve);
	});
	base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

	return {
		url: base,
		issuedSecrets: () => [...secrets],
		close: () =>
			new Promise<void>((resolve) => {
				server.closeAllConnections();
				server.close(() => resolve());
			}),
	};
}

export async function fetchIssuedSecrets(googleUrl: string): Promise<string[]> {
	const response = await fetch(`${googleUrl}/__issued`);
	return (await response.json()) as string[];
}

export interface SignInAtOptions {
	email: string;
	hd?: string;
	verified?: boolean;
	name?: string;
	cancel?: boolean;
}

export function defaultHd(email: string): string {
	return email.toLowerCase().endsWith("@cosmoxyn.com") ? "cosmoxyn.com" : "";
}

export async function signInAt(page: Page, options: SignInAtOptions) {
	await page.getByRole("heading", { name: "Choose an account" }).waitFor();
	if (options.cancel) {
		await page.getByRole("button", { name: "Cancel" }).click();
		return;
	}
	await page.getByLabel("Email", { exact: true }).fill(options.email);
	await page
		.getByLabel("Hosted domain")
		.fill(options.hd ?? defaultHd(options.email));
	if (options.verified === false) {
		await page.getByLabel("Email verified").uncheck();
	}
	if (options.name !== undefined) {
		await page.getByLabel("Name").fill(options.name);
	}
	await page.getByRole("button", { name: "Continue" }).click();
}
