import { type ChildProcess, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { MongoMemoryServer } from "mongodb-memory-server";
import {
	afterAll,
	afterEach,
	beforeAll,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { createMongo, type MongoStartup, startMongo } from "../src/db.js";
import { createTestApp, type TestApp, testEnv } from "./helpers/app.js";
import { freePort } from "./helpers/net.js";

describe("SV-01 GET /healthz", () => {
	let t: TestApp;

	beforeAll(async () => {
		t = await createTestApp();
	});

	afterAll(async () => {
		await t.close();
	});

	it("returns 200 {ok:true} without auth", async () => {
		const response = await t.app.inject({ method: "GET", url: "/healthz" });
		expect(response.statusCode).toBe(200);
		expect(response.body).toBe('{"ok":true}');
		expect(response.headers["content-type"]).toMatch(/^application\/json/);
		expect(response.headers["cache-control"]).toBe("no-store");
	});

	it("pings MongoDB at most once per cache window, however many callers", async () => {
		const own = await createTestApp();
		const command = vi.spyOn(own.db, "command");
		try {
			const responses = await Promise.all(
				Array.from({ length: 20 }, () =>
					own.app.inject({ method: "GET", url: "/healthz" }),
				),
			);
			for (let i = 0; i < 30; i++) {
				responses.push(
					await own.app.inject({ method: "GET", url: "/healthz" }),
				);
			}
			for (const response of responses) {
				expect(response.statusCode).toBe(200);
				expect(response.body).toBe('{"ok":true}');
			}
			expect(command).toHaveBeenCalledTimes(1);
		} finally {
			command.mockRestore();
			await own.close();
		}
	});

	it("answers HEAD", async () => {
		const response = await t.app.inject({ method: "HEAD", url: "/healthz" });
		expect(response.statusCode).toBe(200);
		expect(response.headers["cache-control"]).toBe("no-store");
	});
});

describe("GET /healthz while MongoDB is down", () => {
	const cleanups: Array<() => Promise<void>> = [];

	afterEach(async () => {
		while (cleanups.length > 0) await cleanups.pop()?.();
	});

	async function appAgainst(port: number) {
		const config = loadConfig(
			testEnv({
				MONGODB_URI: `mongodb://127.0.0.1:${port}/?directConnection=true`,
			}),
		);
		const mongo = createMongo(config);
		const logs: string[] = [];
		const app = buildApp({
			config: { ...config, logLevel: "info" },
			mongo,
			logStream: { write: (line) => logs.push(line) },
		});
		await app.ready();
		cleanups.push(async () => {
			await app.close();
			await mongo.client.close();
		});
		return { app, mongo, logs };
	}

	it("returns 503 {ok:false} within the 2 s ping budget when Mongo never answers", async () => {
		const { app } = await appAgainst(await freePort());
		const started = Date.now();
		const response = await app.inject({ method: "GET", url: "/healthz" });
		const elapsed = Date.now() - started;
		expect(response.statusCode).toBe(503);
		expect(response.body).toBe('{"ok":false}');
		expect(response.headers["cache-control"]).toBe("no-store");
		expect(elapsed).toBeGreaterThanOrEqual(1900);
		expect(elapsed).toBeLessThan(2900);
	});

	it("keeps retrying at boot, then recovers to 200 with indexes once Mongo comes up", async () => {
		const port = await freePort();
		const { app, mongo, logs } = await appAgainst(port);
		const startup: MongoStartup = await startMongo(mongo, app.log, 200);
		cleanups.push(() => startup.stop());

		expect(startup.connectedAtBoot).toBe(false);
		expect(logs.join("")).toContain("mongo unavailable at boot");
		const down = await app.inject({ method: "GET", url: "/healthz" });
		expect(down.statusCode).toBe(503);

		const server = await MongoMemoryServer.create({
			instance: { port, ip: "127.0.0.1" },
		});
		cleanups.unshift(async () => {
			await server.stop();
		});
		await startup.ready;

		const up = await app.inject({ method: "GET", url: "/healthz" });
		expect(up.statusCode).toBe(200);
		expect(up.body).toBe('{"ok":true}');
		const indexes = await mongo.db.collection("videos").indexes();
		expect(indexes.map((index) => index.name)).toContain("watchId_1");
		await mongo.db.dropDatabase();
	});
});

describe("server process boots with MongoDB down", () => {
	let child: ChildProcess | undefined;

	afterEach(() => {
		if (child && child.exitCode === null) child.kill("SIGKILL");
	});

	it("listens, answers /healthz with 503 and exits cleanly on SIGTERM", async () => {
		const packageRoot = fileURLToPath(new URL("..", import.meta.url));
		const httpPort = await freePort();
		const mongoPort = await freePort();
		const base = testEnv({
			MONGODB_URI: `mongodb://127.0.0.1:${mongoPort}/?directConnection=true`,
			PORT: String(httpPort),
			HOST: "127.0.0.1",
			LOG_LEVEL: "info",
		});
		const env = {
			...base,
			PATH: process.env.PATH ?? "",
			HOME: process.env.HOME ?? "",
		};
		const proc = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
			cwd: packageRoot,
			env,
			stdio: ["ignore", "pipe", "pipe"],
		});
		child = proc;
		let output = "";
		proc.stdout?.on("data", (chunk: Buffer) => {
			output += chunk.toString();
		});
		proc.stderr?.on("data", (chunk: Buffer) => {
			output += chunk.toString();
		});
		const exited = new Promise<number | null>((resolve) => {
			proc.on("exit", (code) => resolve(code));
		});

		let status = 0;
		const deadline = Date.now() + 20_000;
		while (Date.now() < deadline && proc.exitCode === null) {
			try {
				const response = await fetch(`http://127.0.0.1:${httpPort}/healthz`);
				status = response.status;
				expect(await response.json()).toEqual({ ok: false });
				break;
			} catch (error) {
				if (!(error instanceof TypeError)) throw error;
				await new Promise((resolve) => setTimeout(resolve, 100));
			}
		}
		expect(status).toBe(503);
		expect(output).toContain("mongo unavailable at boot");

		proc.kill("SIGTERM");
		expect(await exited).toBe(0);
		for (const name of ["STATE_SIGNING_SECRET", "GOOGLE_WEB_CLIENT_SECRET"]) {
			const secret = base[name];
			expect(secret).toBeDefined();
			expect(output).not.toContain(secret);
		}
	});
});
