import { type ChildProcess, spawn } from "node:child_process";
import { createWriteStream, type WriteStream } from "node:fs";
import { connect } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

export const PACKAGE_DIR = fileURLToPath(new URL("../../", import.meta.url));
export const STATE_FILE = fileURLToPath(
	new URL("../.state.json", import.meta.url),
);
export const SERVER_LOG = fileURLToPath(
	new URL("../.server.log", import.meta.url),
);

export const E2E_CLIENT_ID = "e2e-client.apps.googleusercontent.com";
export const E2E_CLIENT_SECRET = "e2e-client-secret";

export interface E2EState {
	baseUrl: string;
	mongoUri: string;
	db: string;
	googleUrl: string;
	stateSecret: string;
	serverPid: number;
}

export interface BaseEnvOptions {
	port: number;
	mongoUri: string;
	db: string;
	googleUrl: string;
	stateSecret: string;
}

export function baseServerEnv(options: BaseEnvOptions): Record<string, string> {
	return {
		NODE_ENV: "test",
		ALLOW_FAKE_GOOGLE: "1",
		GOOGLE_AUTH_URL: `${options.googleUrl}/o/oauth2/v2/auth`,
		GOOGLE_TOKEN_URL: `${options.googleUrl}/token`,
		GOOGLE_JWKS_URL: `${options.googleUrl}/certs`,
		GOOGLE_ISSUER: options.googleUrl,
		PUBLIC_BASE_URL: `http://127.0.0.1:${options.port}`,
		PORT: String(options.port),
		HOST: "127.0.0.1",
		MONGODB_URI: options.mongoUri,
		MONGODB_DB: options.db,
		STATE_SIGNING_SECRET: options.stateSecret,
		GOOGLE_WEB_CLIENT_ID: E2E_CLIENT_ID,
		GOOGLE_WEB_CLIENT_SECRET: E2E_CLIENT_SECRET,
		WORKSPACE_DOMAIN: "cosmoxyn.com",
		LOG_LEVEL: "info",
	};
}

export interface SpawnedServer {
	url: string;
	pid: number;
	logs(): string;
	exited: Promise<{ code: number | null; stderr: string }>;
	stop(): Promise<void>;
}

const INHERITED = ["PATH", "HOME", "TMPDIR", "SYSTEMROOT", "LANG"];

export function spawnServer(
	env: Record<string, string | undefined>,
	options: { logFile?: string } = {},
): SpawnedServer {
	const childEnv: Record<string, string> = {};
	for (const name of INHERITED) {
		const value = process.env[name];
		if (value !== undefined) childEnv[name] = value;
	}
	for (const [name, value] of Object.entries(env)) {
		if (value !== undefined) childEnv[name] = value;
	}
	const child: ChildProcess = spawn(process.execPath, ["dist/index.js"], {
		cwd: PACKAGE_DIR,
		env: childEnv,
		stdio: ["ignore", "pipe", "pipe"],
	});
	let output = "";
	let stderr = "";
	const file: WriteStream | null =
		options.logFile === undefined
			? null
			: createWriteStream(options.logFile, { flags: "w" });
	child.stdout?.on("data", (chunk: Buffer) => {
		output += chunk.toString("utf8");
		file?.write(chunk);
	});
	child.stderr?.on("data", (chunk: Buffer) => {
		const text = chunk.toString("utf8");
		output += text;
		stderr += text;
		file?.write(chunk);
	});
	const exited = new Promise<{ code: number | null; stderr: string }>(
		(resolve) => {
			child.once("exit", (code) => {
				file?.end();
				resolve({ code, stderr });
			});
		},
	);
	let done = false;
	void exited.then(() => {
		done = true;
	});
	return {
		url: env.PUBLIC_BASE_URL ?? `http://127.0.0.1:${env.PORT ?? "8080"}`,
		pid: child.pid ?? -1,
		logs: () => output,
		exited,
		async stop() {
			if (done) return;
			child.kill("SIGTERM");
			const timer = setTimeout(() => child.kill("SIGKILL"), 5_000);
			await exited;
			clearTimeout(timer);
		},
	};
}

export async function waitForHealthy(url: string, timeoutMs = 30_000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		try {
			const response = await fetch(`${url}/healthz`);
			if (response.status === 200) return;
		} catch {}
		await sleep(200);
	}
	throw new Error(`server at ${url} was not healthy within ${timeoutMs} ms`);
}

export async function waitForStatus(
	url: string,
	status: number,
	timeoutMs: number,
): Promise<number> {
	const started = Date.now();
	while (Date.now() - started < timeoutMs) {
		try {
			const response = await fetch(`${url}/healthz`, {
				signal: AbortSignal.timeout(5_000),
			});
			if (response.status === status) return Date.now() - started;
		} catch {}
		await sleep(250);
	}
	throw new Error(`/healthz did not return ${status} within ${timeoutMs} ms`);
}

export async function waitForPort(port: number, timeoutMs = 30_000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const open = await new Promise<boolean>((resolve) => {
			const socket = connect(port, "127.0.0.1");
			socket.once("connect", () => {
				socket.destroy();
				resolve(true);
			});
			socket.once("error", () => resolve(false));
		});
		if (open) return;
		await sleep(200);
	}
	throw new Error(`nothing listened on ${port} within ${timeoutMs} ms`);
}
