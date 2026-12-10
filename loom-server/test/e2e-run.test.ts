import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	acquireRunLock,
	e2eRunPaths,
	releaseRunLock,
	stopOwnedServer,
} from "../e2e/fixtures/run.js";

const children: ChildProcess[] = [];

function sleeper(): ChildProcess {
	const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], {
		stdio: "ignore",
	});
	children.push(child);
	return child;
}

async function deadPid(): Promise<number> {
	const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
	await new Promise((resolve) => child.once("exit", resolve));
	return child.pid ?? -1;
}

function alive(child: ChildProcess): boolean {
	return child.exitCode === null && child.signalCode === null;
}

afterEach(() => {
	for (const child of children.splice(0)) {
		if (alive(child)) child.kill("SIGKILL");
	}
});

function tempDir(): string {
	return mkdtempSync(join(tmpdir(), "loom-e2e-run-"));
}

describe("e2e run paths", () => {
	it("keeps the default names on the default port", () => {
		const paths = e2eRunPaths(18080, "/pkg/");
		expect(paths.stateFile).toBe("/pkg/e2e/.state.json");
		expect(paths.serverLog).toBe("/pkg/e2e/.server.log");
		expect(paths.lockFile).toBe("/pkg/e2e/.run.lock");
		expect(paths.db).toBe("loom_e2e");
		expect(paths.outputDir).toBe("test-results");
		expect(paths.reportDir).toBe("playwright-report");
	});

	it("gives a run on another port its own files, database and folders", () => {
		const paths = e2eRunPaths(28080, "/pkg/");
		expect(paths.stateFile).toBe("/pkg/e2e/.state-28080.json");
		expect(paths.serverLog).toBe("/pkg/e2e/.server-28080.log");
		expect(paths.lockFile).toBe("/pkg/e2e/.run-28080.lock");
		expect(paths.db).toBe("loom_e2e_28080");
		expect(paths.outputDir).toBe("test-results-28080");
		expect(paths.reportDir).toBe("playwright-report-28080");
	});
});

describe("e2e run lock", () => {
	it("takes a free lock, refuses a live holder, and frees it on release", () => {
		const lock = join(tempDir(), ".run.lock");
		const env: Record<string, string | undefined> = {};
		acquireRunLock(lock, { pid: process.pid, env });
		expect(readFileSync(lock, "utf8")).toBe(String(process.pid));
		expect(env.LOOM_E2E_RUN_LOCK).toBe(String(process.pid));

		const other = sleeper();
		expect(() =>
			acquireRunLock(lock, { pid: other.pid ?? -1, env: {} }),
		).toThrow(/LOOM_E2E_PORT/);
		expect(readFileSync(lock, "utf8")).toBe(String(process.pid));

		releaseRunLock(lock, process.pid);
		expect(existsSync(lock)).toBe(false);
	});

	it("lets the holder's own child processes through", () => {
		const lock = join(tempDir(), ".run.lock");
		const holder = sleeper();
		writeFileSync(lock, String(holder.pid));
		expect(() =>
			acquireRunLock(lock, {
				pid: process.pid,
				env: { LOOM_E2E_RUN_LOCK: String(holder.pid) },
			}),
		).not.toThrow();
		expect(readFileSync(lock, "utf8")).toBe(String(holder.pid));
	});

	it("takes over a lock left by a run that died", async () => {
		const lock = join(tempDir(), ".run.lock");
		writeFileSync(lock, String(await deadPid()));
		acquireRunLock(lock, { pid: process.pid, env: {} });
		expect(readFileSync(lock, "utf8")).toBe(String(process.pid));
	});

	it("does not remove a lock another run holds", () => {
		const lock = join(tempDir(), ".run.lock");
		writeFileSync(lock, "12345");
		releaseRunLock(lock, process.pid);
		expect(readFileSync(lock, "utf8")).toBe("12345");
	});
});

describe("e2e global teardown", () => {
	it("never stops a server that another Playwright run started", async () => {
		const stateFile = join(tempDir(), ".state.json");
		const server = sleeper();
		writeFileSync(
			stateFile,
			JSON.stringify({ serverPid: server.pid, runnerPid: await deadPid() }),
		);
		stopOwnedServer(stateFile, process.pid);
		await new Promise((resolve) => setTimeout(resolve, 200));
		expect(alive(server)).toBe(true);
		expect(existsSync(stateFile)).toBe(true);
	});

	it("never stops a server from a state file without an owner", async () => {
		const stateFile = join(tempDir(), ".state.json");
		const server = sleeper();
		writeFileSync(stateFile, JSON.stringify({ serverPid: server.pid }));
		stopOwnedServer(stateFile, process.pid);
		await new Promise((resolve) => setTimeout(resolve, 200));
		expect(alive(server)).toBe(true);
	});

	it("stops its own server and removes its state file", async () => {
		const stateFile = join(tempDir(), ".state.json");
		const server = sleeper();
		const exited = new Promise((resolve) => server.once("exit", resolve));
		writeFileSync(
			stateFile,
			JSON.stringify({ serverPid: server.pid, runnerPid: process.pid }),
		);
		stopOwnedServer(stateFile, process.pid);
		await exited;
		expect(existsSync(stateFile)).toBe(false);
	});
});
