import { existsSync, readFileSync } from "node:fs";
import { type E2EState, STATE_FILE } from "./fixtures/server.js";

function isRunning(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

export default async function globalTeardown() {
	if (process.env.LOOM_LINKS === "1" || !existsSync(STATE_FILE)) return;
	const state = JSON.parse(readFileSync(STATE_FILE, "utf8")) as E2EState;
	if (state.serverPid > 0 && isRunning(state.serverPid)) {
		process.kill(state.serverPid, "SIGTERM");
	}
}
