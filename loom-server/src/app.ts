import { setTimeout as sleep } from "node:timers/promises";
import Fastify from "fastify";
import type { Config } from "./config.js";
import type { Mongo } from "./db.js";
import { errorHandler, notFoundHandler } from "./errors.js";
import { type LogStream, loggerOptions } from "./log.js";
import { healthRoutes } from "./routes/health.js";
import { randomToken } from "./security/crypto.js";

export interface AppDeps {
	config: Config;
	mongo: Mongo;
	logStream?: LogStream;
}

export function buildApp({ config, mongo, logStream }: AppDeps) {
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
	app.register(healthRoutes, { db: mongo.db });

	return app;
}

export type App = ReturnType<typeof buildApp>;
