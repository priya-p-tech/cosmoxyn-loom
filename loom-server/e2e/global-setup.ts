import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { MongoMemoryServer } from "mongodb-memory-server";
import { startFakeGoogle } from "./fixtures/fakeGoogle.js";
import {
	baseServerEnv,
	E2E_CLIENT_ID,
	E2E_CLIENT_SECRET,
	type E2EState,
	SERVER_LOG,
	STATE_FILE,
	spawnServer,
	waitForHealthy,
} from "./fixtures/server.js";

export const E2E_PORT = Number(process.env.LOOM_E2E_PORT ?? "18080");
export const E2E_GOOGLE_PORT = Number(
	process.env.LOOM_E2E_GOOGLE_PORT ?? "18081",
);

export default async function globalSetup() {
	if (process.env.LOOM_LINKS === "1") return;

	const external = process.env.MONGODB_TEST_URI;
	const memory =
		external === undefined || external === ""
			? await MongoMemoryServer.create()
			: null;
	const mongoUri = memory?.getUri() ?? external ?? "";
	const google = await startFakeGoogle({
		port: E2E_GOOGLE_PORT,
		clientId: E2E_CLIENT_ID,
		clientSecret: E2E_CLIENT_SECRET,
	});
	const stateSecret = randomBytes(32).toString("base64");
	const db = "loom_e2e";
	const server = spawnServer(
		baseServerEnv({
			port: E2E_PORT,
			mongoUri,
			db,
			googleUrl: google.url,
			stateSecret,
		}),
		{ logFile: SERVER_LOG },
	);

	const teardown = async () => {
		await server.stop();
		await google.close();
		await memory?.stop();
	};

	try {
		await Promise.race([
			waitForHealthy(server.url, 30_000),
			server.exited.then(({ code }) => {
				throw new Error(`server exited with ${code}: ${server.logs()}`);
			}),
		]);
	} catch (error) {
		await teardown();
		throw error;
	}

	const state: E2EState = {
		baseUrl: server.url,
		mongoUri,
		db,
		googleUrl: google.url,
		stateSecret,
		serverPid: server.pid,
	};
	writeFileSync(STATE_FILE, JSON.stringify(state, null, "\t"));
	process.env.LOOM_E2E_STATE = STATE_FILE;
	return teardown;
}
