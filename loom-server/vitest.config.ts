import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		include: ["test/**/*.test.ts", "web/**/*.test.ts"],
		globalSetup: ["test/setup/global-mongo.ts"],
		pool: "forks",
		testTimeout: 30_000,
		hookTimeout: 180_000,
	},
});
