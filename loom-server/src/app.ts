import { setTimeout as sleep } from "node:timers/promises";
import fastifyCookie from "@fastify/cookie";
import Fastify from "fastify";
import { type GoogleClient, HttpGoogleClient } from "./auth/google.js";
import { registerPrincipal } from "./auth/principal.js";
import { type Clock, systemClock } from "./clock.js";
import type { Config } from "./config.js";
import type { Mongo } from "./db.js";
import { errorHandler, notFoundHandler } from "./errors.js";
import { type LogStream, loggerOptions } from "./log.js";
import { desktopRoutes } from "./routes/desktop.js";
import { healthRoutes } from "./routes/health.js";
import { signinRoutes } from "./routes/signin.js";
import { randomToken } from "./security/crypto.js";

export interface AppDeps {
	config: Config;
	mongo: Mongo;
	logStream?: LogStream;
	clock?: Clock;
	google?: GoogleClient;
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
		bodyLimit: 1_048_576,
		trustProxy: config.trustProxy,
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

	app.setErrorHandler(errorHandler);
	app.setNotFoundHandler(notFoundHandler);
	app.register(fastifyCookie);
	app.after(() => {
		registerPrincipal(app, { db: mongo.db, config, clock });
	});
	app.register(healthRoutes, { db: mongo.db });
	app.register(signinRoutes, {
		db: mongo.db,
		config,
		clock,
		google: googleClient,
	});
	app.register(desktopRoutes, { db: mongo.db, clock });

	return app;
}

export type App = ReturnType<typeof buildApp>;
