import { setTimeout as sleep } from "node:timers/promises";
import fastifyCookie from "@fastify/cookie";
import Fastify, { type FastifyRequest } from "fastify";
import { type GoogleClient, HttpGoogleClient } from "./auth/google.js";
import { registerPrincipal, skipsAuth } from "./auth/principal.js";
import { type Clock, systemClock } from "./clock.js";
import type { Config } from "./config.js";
import type { Mongo } from "./db.js";
import { errorHandler, notFoundHandler, sendError } from "./errors.js";
import { type LogStream, loggerOptions } from "./log.js";
import {
	createRateLimiter,
	RATE_LIMIT_MAX,
	RATE_LIMIT_WINDOW_MS,
} from "./rate-limit.js";
import { commentRoutes } from "./routes/comments.js";
import { desktopRoutes } from "./routes/desktop.js";
import { healthRoutes } from "./routes/health.js";
import { signinRoutes } from "./routes/signin.js";
import { videoRoutes } from "./routes/videos.js";
import { watchRoutes } from "./routes/watch.js";
import { BODY_LIMIT } from "./schemas.js";
import { randomToken } from "./security/crypto.js";
import { registerSecurityHeaders } from "./security/headers.js";

export interface AppDeps {
	config: Config;
	mongo: Mongo;
	logStream?: LogStream;
	clock?: Clock;
	google?: GoogleClient;
}

function ipKey(request: FastifyRequest): string {
	return `ip:${request.ip}`;
}

function rateLimitKey(request: FastifyRequest): string {
	const principal = request.principal;
	if (principal.kind === "apiKey") return `key:${principal.keyId}`;
	if (principal.kind === "session") return `session:${principal.sessionId}`;
	return ipKey(request);
}

export function trustProxyOption(trustProxy: Config["trustProxy"]) {
	if (trustProxy === true) return true;
	return (_address: string, hop: number) => hop < trustProxy;
}

function resolveGoogle(config: Config, google: GoogleClient | undefined) {
	if (google === undefined) return new HttpGoogleClient(config);
	if (!config.allowFakeGoogle) {
		throw new Error(
			"A custom Google client needs NODE_ENV=test and ALLOW_FAKE_GOOGLE=1",
		);
	}
	return google;
}

export function buildApp({
	config,
	mongo,
	logStream,
	clock = systemClock,
	google,
}: AppDeps) {
	const googleClient = resolveGoogle(config, google);
	const app = Fastify({
		logger: loggerOptions(config, logStream),
		bodyLimit: BODY_LIMIT,
		trustProxy: trustProxyOption(config.trustProxy),
		return503OnClosing: true,
		genReqId: () => randomToken(8),
	});

	let firstRequestDelayMs = config.testFirstRequestDelayMs;
	if (firstRequestDelayMs !== null) {
		app.addHook("onRequest", async () => {
			if (firstRequestDelayMs === null) return;
			const delay = firstRequestDelayMs;
			firstRequestDelayMs = null;
			await sleep(delay);
		});
	}

	app.removeContentTypeParser("text/plain");
	registerSecurityHeaders(app, config);
	app.setErrorHandler(errorHandler);
	app.setNotFoundHandler(notFoundHandler);
	app.register(fastifyCookie);
	const limiter = createRateLimiter({
		max: RATE_LIMIT_MAX,
		windowMs: RATE_LIMIT_WINDOW_MS,
		clock,
	});
	app.addHook("onClose", async () => limiter.stop());
	app.after(() => {
		registerPrincipal(app, {
			db: mongo.db,
			config,
			clock,
			skipLookup: (request) => limiter.isLimited(ipKey(request)),
		});
		app.addHook("onRequest", async (request, reply) => {
			if (skipsAuth(request.url)) return;
			const result = limiter.hit(rateLimitKey(request));
			if (result.allowed) return;
			reply
				.header("retry-after", String(result.retryAfterSec))
				.header("x-ratelimit-limit", String(RATE_LIMIT_MAX))
				.header("x-ratelimit-remaining", "0");
			return sendError(request, reply, 429, { error: "rate_limited" });
		});
	});
	app.register(healthRoutes, { db: mongo.db });
	app.register(signinRoutes, {
		db: mongo.db,
		config,
		clock,
		google: googleClient,
	});
	app.register(desktopRoutes, { db: mongo.db, clock });
	app.register(videoRoutes, { db: mongo.db, config, clock });
	app.register(commentRoutes, { db: mongo.db, config, clock });
	app.register(watchRoutes, { db: mongo.db, config });

	return app;
}

export type App = ReturnType<typeof buildApp>;
