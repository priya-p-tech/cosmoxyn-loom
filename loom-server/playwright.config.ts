import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
	testDir: "e2e",
	testMatch:
		process.env.LOOM_LINKS === "1"
			? ["links.spec.ts"]
			: ["signin.spec.ts", "api.spec.ts", "watch.spec.ts"],
	workers: 1,
	fullyParallel: false,
	retries: 0,
	timeout: 60_000,
	globalSetup: "./e2e/global-setup.ts",
	globalTeardown: "./e2e/global-teardown.ts",
	reporter: [
		["list"],
		["html", { outputFolder: "playwright-report", open: "never" }],
	],
	outputDir: "test-results",
	use: {
		baseURL: `http://127.0.0.1:${process.env.LOOM_E2E_PORT ?? "18080"}`,
		trace: "retain-on-failure",
		screenshot: "only-on-failure",
	},
	projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
