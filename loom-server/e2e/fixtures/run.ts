import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const DEFAULT_E2E_PORT = 18080;
export const DEFAULT_E2E_GOOGLE_PORT = 18081;

export const E2E_PORT = Number(
	process.env.LOOM_E2E_PORT ?? String(DEFAULT_E2E_PORT),
);
export const E2E_GOOGLE_PORT = Number(
	process.env.LOOM_E2E_GOOGLE_PORT ?? String(DEFAULT_E2E_GOOGLE_PORT),
);

const PACKAGE_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const LOCK_OWNER_ENV = "LOOM_E2E_RUN_LOCK";

export interface E2ERunPaths {
	stateFile: string;
	serverLog: string;
	lockFile: string;
	db: string;
	outputDir: string;
	reportDir: string;
}

export function e2eRunPaths(port: number, packageRoot: string): E2ERunPaths {
	const suffix = port === DEFAULT_E2E_PORT ? "" : `-${port}`;
	return {
		stateFile: `${packageRoot}e2e/.state${suffix}.json`,
		serverLog: `${packageRoot}e2e/.server${suffix}.log`,
		lockFile: `${packageRoot}e2e/.run${suffix}.lock`,
		db: port === DEFAULT_E2E_PORT ? "loom_e2e" : `loom_e2e_${port}`,
		outputDir: `test-results${suffix}`,
		reportDir: `playwright-report${suffix}`,
	};
}

export const RUN_PATHS = e2eRunPaths(E2E_PORT, PACKAGE_ROOT);

function isRunning(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

function readPid(path: string): number | null {
	try {
		const pid = Number(readFileSync(path, "utf8").trim());
		return Number.isInteger(pid) && pid > 0 ? pid : null;
	} catch {
		return null;
	}
}

export interface RunLockOptions {
	pid?: number;
	env?: Record<string, string | undefined>;
}

export function acquireRunLock(path: string, options: RunLockOptions = {}) {
	const pid = options.pid ?? process.pid;
	const env = options.env ?? process.env;
	for (let attempt = 0; attempt < 2; attempt++) {
		try {
			writeFileSync(path, String(pid), { flag: "wx" });
			env[LOCK_OWNER_ENV] = String(pid);
			return;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
		}
		const holder = readPid(path);
		if (
			holder === pid ||
			(holder !== null && env[LOCK_OWNER_ENV] === String(holder))
		) {
			return;
		}
		if (holder === null || isRunning(holder)) {
			throw new Error(
				`Another loom-server Playwright run (pid ${holder ?? "unknown"}) holds ${path}. Wait for it to finish, or give this run its own ports with LOOM_E2E_PORT and LOOM_E2E_GOOGLE_PORT (its state file, server log, database and output folders are then named after the port). Delete the file only if no such run exists.`,
			);
		}
		rmSync(path, { force: true });
	}
	throw new Error(`could not take the e2e run lock at ${path}`);
}

export function releaseRunLock(path: string, pid = process.pid) {
	if (readPid(path) === pid) rmSync(path, { force: true });
}

export function stopOwnedServer(stateFile: string, runnerPid = process.pid) {
	if (!existsSync(stateFile)) return;
	let state: { serverPid?: unknown; runnerPid?: unknown };
	try {
		state = JSON.parse(readFileSync(stateFile, "utf8"));
	} catch {
		return;
	}
	if (state.runnerPid !== runnerPid) return;
	const serverPid = state.serverPid;
	if (typeof serverPid === "number" && serverPid > 0 && isRunning(serverPid)) {
		process.kill(serverPid, "SIGTERM");
	}
	rmSync(stateFile, { force: true });
}
