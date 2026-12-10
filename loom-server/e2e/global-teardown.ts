import { RUN_PATHS, stopOwnedServer } from "./fixtures/run.js";

export default async function globalTeardown() {
	if (process.env.LOOM_LINKS === "1") return;
	stopOwnedServer(RUN_PATHS.stateFile);
}
