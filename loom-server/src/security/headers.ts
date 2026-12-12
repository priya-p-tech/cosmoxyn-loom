import type { FastifyInstance } from "fastify";
import type { Config } from "../config.js";

export const AUTH_PAGE_CSP =
	"default-src 'none'; style-src 'self'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

export const WATCH_PAGE_CSP =
	"default-src 'self'; script-src 'self' https://www.youtube.com; frame-src https://www.youtube.com https://www.youtube-nocookie.com; img-src 'self' data: https://i.ytimg.com https://lh3.googleusercontent.com; style-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

export const HOME_PAGE_CSP =
	"default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' https://i.ytimg.com https://lh3.googleusercontent.com; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

const HSTS = "max-age=15552000";

export function registerSecurityHeaders(
	app: FastifyInstance,
	config: Pick<Config, "cookieSecure">,
) {
	app.addHook("onSend", async (_request, reply, payload) => {
		reply.header("x-content-type-options", "nosniff");
		reply.header("x-frame-options", "DENY");
		if (config.cookieSecure) reply.header("strict-transport-security", HSTS);
		const type = String(reply.getHeader("content-type") ?? "");
		if (type.startsWith("text/html")) {
			if (!reply.hasHeader("content-security-policy")) {
				reply.header("content-security-policy", AUTH_PAGE_CSP);
			}
			if (!reply.hasHeader("cache-control")) {
				reply.header("cache-control", "no-store");
			}
			if (!reply.hasHeader("x-robots-tag")) {
				reply.header("x-robots-tag", "noindex");
			}
		}
		return payload;
	});
}
