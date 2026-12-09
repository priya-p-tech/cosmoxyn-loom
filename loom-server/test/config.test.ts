import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "../src/config.js";

const SECRET = randomBytes(32).toString("base64");
const CLIENT_SECRET = "client-secret-value-not-for-logs";

function baseEnv(): Record<string, string | undefined> {
	return {
		NODE_ENV: "test",
		MONGODB_URI: "mongodb://127.0.0.1:27017",
		PUBLIC_BASE_URL: "http://localhost:8080",
		WORKSPACE_DOMAIN: "cosmoxyn.com",
		GOOGLE_WEB_CLIENT_ID: "test-client.apps.googleusercontent.com",
		GOOGLE_WEB_CLIENT_SECRET: CLIENT_SECRET,
		STATE_SIGNING_SECRET: SECRET,
	};
}

function configError(env: Record<string, string | undefined>): ConfigError {
	try {
		loadConfig(env);
	} catch (error) {
		if (error instanceof ConfigError) return error;
		throw error;
	}
	throw new Error("loadConfig did not throw");
}

const REQUIRED = [
	"MONGODB_URI",
	"PUBLIC_BASE_URL",
	"WORKSPACE_DOMAIN",
	"GOOGLE_WEB_CLIENT_ID",
	"GOOGLE_WEB_CLIENT_SECRET",
	"STATE_SIGNING_SECRET",
] as const;

describe("SV-02 loadConfig fails fast on missing variables", () => {
	for (const name of REQUIRED) {
		it(`names ${name} when it is missing`, () => {
			const env = baseEnv();
			delete env[name];
			const error = configError(env);
			expect(error.message).toBe(
				`Missing required environment variable: ${name}`,
			);
			expect(error.variables).toEqual([name]);
		});

		it(`treats an empty ${name} as missing`, () => {
			const error = configError({ ...baseEnv(), [name]: "" });
			expect(error.message).toContain(name);
		});
	}

	it("lists every missing variable on one line", () => {
		const error = configError({ NODE_ENV: "test" });
		expect(error.message).toBe(
			`Missing required environment variable: ${REQUIRED.join(", ")}`,
		);
		expect(error.message).not.toContain("\n");
	});

	it("uses RENDER_EXTERNAL_URL when PUBLIC_BASE_URL is missing", () => {
		const env = baseEnv();
		delete env.PUBLIC_BASE_URL;
		env.RENDER_EXTERNAL_URL = "https://cosmoxyn-loom-api.onrender.com";
		const config = loadConfig(env);
		expect(config.publicBaseUrl).toBe("https://cosmoxyn-loom-api.onrender.com");
		expect(config.cookieSecure).toBe(true);
	});
});

describe("loadConfig defaults and derived values", () => {
	it("applies defaults", () => {
		const config = loadConfig(baseEnv());
		expect(config).toMatchObject({
			nodeEnv: "test",
			port: 8080,
			host: "0.0.0.0",
			mongodbDb: "loom",
			appLinkScheme: "cosmoxyn-loom",
			logLevel: "warn",
			allowFakeGoogle: false,
			googleAuthUrl: "https://accounts.google.com/o/oauth2/v2/auth",
			googleTokenUrl: "https://oauth2.googleapis.com/token",
			googleJwksUrl: "https://www.googleapis.com/oauth2/v3/certs",
			googleIssuers: ["https://accounts.google.com", "accounts.google.com"],
			testFirstRequestDelayMs: null,
			cookieSecure: false,
			redirectUri: "http://localhost:8080/auth/google/callback",
			trustProxy: true,
		});
		expect(config.stateSigningSecret.length).toBe(32);
	});

	it("defaults NODE_ENV to development with log level info", () => {
		const env = baseEnv();
		delete env.NODE_ENV;
		const config = loadConfig(env);
		expect(config.nodeEnv).toBe("development");
		expect(config.logLevel).toBe("info");
	});

	it("removes the trailing slash from PUBLIC_BASE_URL", () => {
		const config = loadConfig({
			...baseEnv(),
			PUBLIC_BASE_URL: "https://loom.example.com/",
		});
		expect(config.publicBaseUrl).toBe("https://loom.example.com");
		expect(config.redirectUri).toBe(
			"https://loom.example.com/auth/google/callback",
		);
	});

	it("lower-cases WORKSPACE_DOMAIN", () => {
		const config = loadConfig({
			...baseEnv(),
			WORKSPACE_DOMAIN: "Cosmoxyn.COM",
		});
		expect(config.workspaceDomain).toBe("cosmoxyn.com");
	});

	it("accepts a base64url STATE_SIGNING_SECRET", () => {
		const raw = randomBytes(48).toString("base64url");
		const config = loadConfig({ ...baseEnv(), STATE_SIGNING_SECRET: raw });
		expect(
			config.stateSigningSecret.equals(Buffer.from(raw, "base64url")),
		).toBe(true);
	});

	it("reads explicit optional values", () => {
		const config = loadConfig({
			...baseEnv(),
			PORT: "18080",
			HOST: "127.0.0.1",
			MONGODB_DB: "loom_e2e",
			APP_LINK_SCHEME: "cosmoxyn-loom-dev",
			LOG_LEVEL: "debug",
			LOOM_TEST_FIRST_REQUEST_DELAY_MS: "1500",
		});
		expect(config).toMatchObject({
			port: 18080,
			host: "127.0.0.1",
			mongodbDb: "loom_e2e",
			appLinkScheme: "cosmoxyn-loom-dev",
			logLevel: "debug",
			testFirstRequestDelayMs: 1500,
		});
	});
});

describe("trustProxy (D30, D59)", () => {
	const production = {
		NODE_ENV: "production",
		PUBLIC_BASE_URL: "https://loom.example.com",
	};

	it("trusts exactly one proxy hop in production", () => {
		const config = loadConfig({ ...baseEnv(), ...production });
		expect(config.trustProxy).toBe(1);
		expect(config.trustProxy).not.toBe(true);
	});

	it("trusts exactly one proxy hop in development", () => {
		const env = baseEnv();
		delete env.NODE_ENV;
		expect(loadConfig(env).trustProxy).toBe(1);
	});

	it("trusts every X-Forwarded-For entry only when NODE_ENV=test (D53)", () => {
		expect(loadConfig(baseEnv()).trustProxy).toBe(true);
	});

	it("reads TRUST_PROXY_HOPS in any environment", () => {
		for (const [raw, hops] of [
			["0", 0],
			["2", 2],
			["10", 10],
		] as const) {
			expect(
				loadConfig({ ...baseEnv(), ...production, TRUST_PROXY_HOPS: raw })
					.trustProxy,
			).toBe(hops);
			expect(
				loadConfig({ ...baseEnv(), TRUST_PROXY_HOPS: raw }).trustProxy,
			).toBe(hops);
		}
	});

	for (const raw of ["true", "-1", "11", "1.5", "one", " 1"]) {
		it(`refuses TRUST_PROXY_HOPS=${JSON.stringify(raw)}`, () => {
			const error = configError({
				...baseEnv(),
				...production,
				TRUST_PROXY_HOPS: raw,
			});
			expect(error.variables).toEqual(["TRUST_PROXY_HOPS"]);
			expect(error.message).toContain("TRUST_PROXY_HOPS");
		});
	}
});

describe("loadConfig refuses invalid values and names the variable", () => {
	const cases: Array<[string, Record<string, string>]> = [
		["NODE_ENV", { NODE_ENV: "staging" }],
		["PORT", { PORT: "0" }],
		["PORT", { PORT: "65536" }],
		["PORT", { PORT: "80a" }],
		["MONGODB_URI", { MONGODB_URI: "postgres://db" }],
		["MONGODB_DB", { MONGODB_DB: "bad name" }],
		["MONGODB_DB", { MONGODB_DB: "a".repeat(39) }],
		["PUBLIC_BASE_URL", { PUBLIC_BASE_URL: "localhost:8080" }],
		["PUBLIC_BASE_URL", { PUBLIC_BASE_URL: "ftp://example.com" }],
		["PUBLIC_BASE_URL", { PUBLIC_BASE_URL: "https://example.com/app" }],
		["PUBLIC_BASE_URL", { PUBLIC_BASE_URL: "https://example.com/?a=1" }],
		[
			"PUBLIC_BASE_URL",
			{ NODE_ENV: "production", PUBLIC_BASE_URL: "http://example.com" },
		],
		["WORKSPACE_DOMAIN", { WORKSPACE_DOMAIN: "cosmoxyn" }],
		["WORKSPACE_DOMAIN", { WORKSPACE_DOMAIN: "@cosmoxyn.com" }],
		["STATE_SIGNING_SECRET", { STATE_SIGNING_SECRET: "short" }],
		[
			"STATE_SIGNING_SECRET",
			{ STATE_SIGNING_SECRET: randomBytes(31).toString("base64") },
		],
		["STATE_SIGNING_SECRET", { STATE_SIGNING_SECRET: `${"!".repeat(44)}` }],
		["APP_LINK_SCHEME", { APP_LINK_SCHEME: "Cosmoxyn" }],
		["APP_LINK_SCHEME", { APP_LINK_SCHEME: "1loom" }],
		["LOG_LEVEL", { LOG_LEVEL: "verbose" }],
		[
			"LOOM_TEST_FIRST_REQUEST_DELAY_MS",
			{ LOOM_TEST_FIRST_REQUEST_DELAY_MS: "120001" },
		],
		[
			"LOOM_TEST_FIRST_REQUEST_DELAY_MS",
			{ NODE_ENV: "development", LOOM_TEST_FIRST_REQUEST_DELAY_MS: "10" },
		],
	];

	for (const [name, overrides] of cases) {
		it(`${name}=${JSON.stringify(overrides)}`, () => {
			const error = configError({ ...baseEnv(), ...overrides });
			expect(error.variables).toEqual([name]);
			expect(error.message).toContain(name);
		});
	}

	it("STATE_SIGNING_SECRET error explains the requirement without echoing the value", () => {
		const error = configError({
			...baseEnv(),
			STATE_SIGNING_SECRET: "tooshort",
		});
		expect(error.message).toBe(
			"STATE_SIGNING_SECRET must be at least 32 random bytes, base64",
		);
	});

	it("never echoes the MONGODB_URI value", () => {
		const uri = "postgres://user:hunter2@db";
		const error = configError({ ...baseEnv(), MONGODB_URI: uri });
		expect(error.message).not.toContain("hunter2");
	});
});

describe("SI-14 fake Google guards", () => {
	it("refuses ALLOW_FAKE_GOOGLE outside NODE_ENV=test", () => {
		for (const nodeEnv of ["production", "development"]) {
			const error = configError({
				...baseEnv(),
				NODE_ENV: nodeEnv,
				PUBLIC_BASE_URL: "https://loom.example.com",
				ALLOW_FAKE_GOOGLE: "1",
			});
			expect(error.message).toBe(
				"ALLOW_FAKE_GOOGLE is only allowed when NODE_ENV=test",
			);
		}
	});

	it("allows loopback Google overrides when NODE_ENV=test and ALLOW_FAKE_GOOGLE=1", () => {
		const config = loadConfig({
			...baseEnv(),
			ALLOW_FAKE_GOOGLE: "1",
			GOOGLE_AUTH_URL: "http://127.0.0.1:18081/o/oauth2/v2/auth",
			GOOGLE_TOKEN_URL: "http://127.0.0.1:18081/token",
			GOOGLE_JWKS_URL: "http://localhost:18081/certs",
			GOOGLE_ISSUER: "http://127.0.0.1:18081",
		});
		expect(config).toMatchObject({
			allowFakeGoogle: true,
			googleAuthUrl: "http://127.0.0.1:18081/o/oauth2/v2/auth",
			googleTokenUrl: "http://127.0.0.1:18081/token",
			googleJwksUrl: "http://localhost:18081/certs",
			googleIssuers: ["http://127.0.0.1:18081"],
		});
	});

	const overrides = [
		"GOOGLE_AUTH_URL",
		"GOOGLE_TOKEN_URL",
		"GOOGLE_JWKS_URL",
		"GOOGLE_ISSUER",
	] as const;

	for (const name of overrides) {
		it(`refuses ${name} without ALLOW_FAKE_GOOGLE=1`, () => {
			const error = configError({
				...baseEnv(),
				[name]: "http://127.0.0.1:18081/x",
			});
			expect(error.variables).toEqual([name]);
		});

		it(`refuses ${name} with ALLOW_FAKE_GOOGLE set to something other than 1`, () => {
			const error = configError({
				...baseEnv(),
				ALLOW_FAKE_GOOGLE: "yes",
				[name]: "http://127.0.0.1:18081/x",
			});
			expect(error.variables).toEqual([name]);
		});

		it(`refuses a non-loopback ${name}`, () => {
			for (const url of [
				"https://evil.example.com/x",
				"http://127.0.0.1.evil.com/x",
				"http://localhost/x",
			]) {
				const error = configError({
					...baseEnv(),
					ALLOW_FAKE_GOOGLE: "1",
					[name]: url,
				});
				expect(error.variables).toEqual([name]);
			}
		});
	}
});

describe("SV-02 the server process exits when configuration is missing", () => {
	it("exits with code 1 and names MONGODB_URI on stderr", async () => {
		const packageRoot = fileURLToPath(new URL("..", import.meta.url));
		const env: Record<string, string> = {
			PATH: process.env.PATH ?? "",
			HOME: process.env.HOME ?? "",
			NODE_ENV: "test",
			PUBLIC_BASE_URL: "http://localhost:8080",
			WORKSPACE_DOMAIN: "cosmoxyn.com",
			GOOGLE_WEB_CLIENT_ID: "test-client.apps.googleusercontent.com",
			GOOGLE_WEB_CLIENT_SECRET: CLIENT_SECRET,
			STATE_SIGNING_SECRET: SECRET,
		};
		const child = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
			cwd: packageRoot,
			env,
			stdio: ["ignore", "pipe", "pipe"],
		});
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (chunk: Buffer) => {
			stdout += chunk.toString();
		});
		child.stderr.on("data", (chunk: Buffer) => {
			stderr += chunk.toString();
		});
		const code = await new Promise<number | null>((resolve) => {
			child.on("exit", (exitCode) => resolve(exitCode));
		});
		expect(code).toBe(1);
		expect(stderr).toContain(
			"Config error: Missing required environment variable: MONGODB_URI",
		);
		expect(stderr + stdout).not.toContain(CLIENT_SECRET);
		expect(stderr + stdout).not.toContain(SECRET);
	});
});
