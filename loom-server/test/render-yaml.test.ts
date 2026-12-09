import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const RENDER_YAML = readFileSync(
	join(import.meta.dirname, "..", "..", "render.yaml"),
	"utf8",
);

function envKeys(yaml: string): string[] {
	return [...yaml.matchAll(/^\s+- key: ([A-Z_]+)$/gm)].map(
		(match) => match[1] ?? "",
	);
}

describe("render.yaml blueprint", () => {
	it("deploys loom-server on the free Node plan with the health check", () => {
		for (const line of [
			"runtime: node",
			"plan: free",
			"rootDir: loom-server",
			"healthCheckPath: /healthz",
			"startCommand: node dist/index.js",
			"buildCommand: npm ci --include=dev && npm run build && npm prune --omit=dev",
		]) {
			expect(RENDER_YAML).toContain(line);
		}
	});

	it("declares every required server variable once and never a literal secret", () => {
		const keys = envKeys(RENDER_YAML);
		expect(new Set(keys).size).toBe(keys.length);
		for (const name of [
			"NODE_VERSION",
			"NODE_ENV",
			"MONGOMS_DISABLE_POSTINSTALL",
			"MONGODB_URI",
			"PUBLIC_BASE_URL",
			"WORKSPACE_DOMAIN",
			"GOOGLE_WEB_CLIENT_ID",
			"GOOGLE_WEB_CLIENT_SECRET",
			"STATE_SIGNING_SECRET",
		]) {
			expect(keys).toContain(name);
		}
		for (const secret of [
			"MONGODB_URI",
			"GOOGLE_WEB_CLIENT_SECRET",
			"GOOGLE_WEB_CLIENT_ID",
		]) {
			expect(RENDER_YAML).toMatch(
				new RegExp(`- key: ${secret}\\n\\s+sync: false\\n`),
			);
		}
		expect(RENDER_YAML).toMatch(
			/- key: STATE_SIGNING_SECRET\n\s+generateValue: true\n/,
		);
		expect(RENDER_YAML).not.toContain("ALLOW_FAKE_GOOGLE");
		expect(RENDER_YAML).not.toContain("GOOGLE_TOKEN_URL");
	});
});
