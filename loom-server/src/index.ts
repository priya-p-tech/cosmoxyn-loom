import { buildApp } from "./app.js";
import { ConfigError, loadConfig } from "./config.js";
import { createMongo, startMongo } from "./db.js";
import { serializeError } from "./log.js";

async function main() {
	const config = loadConfig(process.env);
	const mongo = createMongo(config);
	const app = buildApp({ config, mongo });
	const startup = await startMongo(mongo, app.log);
	await app.listen({ port: config.port, host: config.host });

	let shuttingDown = false;
	const shutdown = async (signal: NodeJS.Signals) => {
		if (shuttingDown) return;
		shuttingDown = true;
		app.log.info({ signal }, "shutting down");
		await startup.stop();
		await app.close();
		await mongo.client.close();
		process.exit(0);
	};
	process.once("SIGTERM", shutdown);
	process.once("SIGINT", shutdown);
}

main().catch((error: unknown) => {
	if (error instanceof ConfigError) {
		process.stderr.write(`Config error: ${error.message}\n`);
	} else {
		const { type, message } = serializeError(error);
		process.stderr.write(`Startup failed: ${type}: ${message}\n`);
	}
	process.exit(1);
});
