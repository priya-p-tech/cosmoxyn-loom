import { randomBytes } from "node:crypto";
import { inject } from "vitest";
import { type App, buildApp } from "../../src/app.js";
import { type Config, loadConfig } from "../../src/config.js";
import { createMongo, ensureIndexes } from "../../src/db.js";
import { randomToken } from "../../src/security/crypto.js";
import { TestClock } from "./clock.js";
import { FakeGoogleClient } from "./fake-google-client.js";

export function testEnv(
	overrides: Record<string, string> = {},
): Record<string, string> {
	return {
		NODE_ENV: "test",
		MONGODB_URI: inject("mongoUri"),
		MONGODB_DB: `loom_test_${randomToken(6)}`,
		PUBLIC_BASE_URL: "http://localhost:8080",
		WORKSPACE_DOMAIN: "cosmoxyn.com",
		GOOGLE_WEB_CLIENT_ID: "test-client.apps.googleusercontent.com",
		GOOGLE_WEB_CLIENT_SECRET: "test-secret",
		STATE_SIGNING_SECRET: randomBytes(32).toString("base64"),
		...overrides,
	};
}

export interface CreateTestAppOptions {
	env?: Record<string, string>;
	configOverrides?: Partial<Config>;
	beforeReady?: (app: App) => void;
	clock?: TestClock;
}

export async function createTestApp(options: CreateTestAppOptions = {}) {
	const config: Config = {
		...loadConfig(testEnv({ ALLOW_FAKE_GOOGLE: "1", ...options.env })),
		...options.configOverrides,
	};
	const mongo = createMongo(config);
	await mongo.client.connect();
	await ensureIndexes(mongo.db);
	const logs: string[] = [];
	const clock = options.clock ?? new TestClock();
	const google = new FakeGoogleClient();
	const app = buildApp({
		config,
		mongo,
		clock,
		google,
		logStream: { write: (line) => logs.push(line) },
	});
	options.beforeReady?.(app);
	await app.ready();
	return {
		app,
		db: mongo.db,
		config,
		logs,
		clock,
		google,
		async close() {
			await app.close();
			await mongo.db.dropDatabase();
			await mongo.client.close();
		},
	};
}

export type TestApp = Awaited<ReturnType<typeof createTestApp>>;
