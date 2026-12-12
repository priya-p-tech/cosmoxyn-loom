import { defineConfig, devices } from "@playwright/test";
import {
	acquireRunLock,
	E2E_PORT,
	RUN_PATHS,
	releaseRunLock,
} from "./e2e/fixtures/run.js";

// Playwright clears outputDir and runs globalTeardown even when globalSetup
// fails, so a second run in this folder used to wipe the first run's results
// and SIGTERM its server. Take the lock in the runner before any of that.
if (process.env.TEST_WORKER_INDEX === undefined) {
	acquireRunLock(RUN_PATHS.lockFile);
	process.once("exit", () => releaseRunLock(RUN_PATHS.lockFile));
}

export default defineConfig({
	testDir: "e2e",
	testMatch:
		process.env.LOOM_LINKS === "1"
			? ["links.spec.ts"]
			: ["signin.spec.ts", "api.spec.ts", "watch.spec.ts", "home.spec.ts"],
	workers: 1,
	fullyParallel: false,
	retries: 0,
	timeout: 60_000,
	globalSetup: "./e2e/global-setup.ts",
	globalTeardown: "./e2e/global-teardown.ts",
	reporter: [
		["list"],
		["html", { outputFolder: RUN_PATHS.reportDir, open: "never" }],
	],
	outputDir: RUN_PATHS.outputDir,
	use: {
		baseURL: `http://127.0.0.1:${E2E_PORT}`,
		trace: "retain-on-failure",
		screenshot: "only-on-failure",
	},
	projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
