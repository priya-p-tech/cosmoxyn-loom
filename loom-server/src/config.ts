export type NodeEnv = "production" | "development" | "test";

export type LogLevel =
	| "fatal"
	| "error"
	| "warn"
	| "info"
	| "debug"
	| "trace"
	| "silent";

export interface Config {
	nodeEnv: NodeEnv;
	port: number;
	host: string;
	mongodbUri: string;
	mongodbDb: string;
	publicBaseUrl: string;
	workspaceDomain: string;
	googleWebClientId: string;
	googleWebClientSecret: string;
	stateSigningSecret: Buffer;
	appLinkScheme: string;
	logLevel: LogLevel;
	allowFakeGoogle: boolean;
	googleAuthUrl: string;
	googleTokenUrl: string;
	googleJwksUrl: string;
	googleIssuers: string[];
	testFirstRequestDelayMs: number | null;
	cookieSecure: boolean;
	redirectUri: string;
	trustProxy: true | number;
}

export class ConfigError extends Error {
	readonly variables: string[];

	constructor(message: string, variables: string[]) {
		super(message);
		this.name = "ConfigError";
		this.variables = variables;
	}
}

type Env = Record<string, string | undefined>;

const NODE_ENVS: readonly NodeEnv[] = ["production", "development", "test"];
const LOG_LEVELS: readonly LogLevel[] = [
	"fatal",
	"error",
	"warn",
	"info",
	"debug",
	"trace",
	"silent",
];
const REQUIRED = [
	"MONGODB_URI",
	"PUBLIC_BASE_URL",
	"WORKSPACE_DOMAIN",
	"GOOGLE_WEB_CLIENT_ID",
	"GOOGLE_WEB_CLIENT_SECRET",
	"STATE_SIGNING_SECRET",
] as const;

const DEFAULT_GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const DEFAULT_GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const DEFAULT_GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const DEFAULT_GOOGLE_ISSUERS = [
	"https://accounts.google.com",
	"accounts.google.com",
];
const MIN_SECRET_BYTES = 32;
const MAX_FIRST_REQUEST_DELAY_MS = 120_000;
const DEFAULT_TRUST_PROXY_HOPS = 1;
const MAX_TRUST_PROXY_HOPS = 10;

function read(env: Env, name: string): string | undefined {
	const value = env[name];
	return value === undefined || value === "" ? undefined : value;
}

function fail(name: string, message: string): never {
	throw new ConfigError(message, [name]);
}

function parseNodeEnv(env: Env): NodeEnv {
	const raw = read(env, "NODE_ENV") ?? "development";
	const match = NODE_ENVS.find((value) => value === raw);
	if (!match) {
		fail("NODE_ENV", "NODE_ENV must be one of production, development, test");
	}
	return match;
}

function parseIntegerInRange(
	env: Env,
	name: string,
	min: number,
	max: number,
): number | undefined {
	const raw = read(env, name);
	if (raw === undefined) return undefined;
	const value = /^\d{1,9}$/.test(raw) ? Number(raw) : Number.NaN;
	if (!Number.isInteger(value) || value < min || value > max) {
		fail(name, `${name} must be an integer from ${min} to ${max}`);
	}
	return value;
}

function parseMongoUri(raw: string): string {
	if (!raw.startsWith("mongodb://") && !raw.startsWith("mongodb+srv://")) {
		fail(
			"MONGODB_URI",
			"MONGODB_URI must start with mongodb:// or mongodb+srv://",
		);
	}
	return raw;
}

function parsePublicBaseUrl(
	name: string,
	raw: string,
	nodeEnv: NodeEnv,
): string {
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		fail(name, `${name} must be an absolute http or https URL`);
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") {
		fail(name, `${name} must be an absolute http or https URL`);
	}
	if (url.username !== "" || url.password !== "") {
		fail(name, `${name} must not contain credentials`);
	}
	if (url.pathname !== "/" || url.search !== "" || url.hash !== "") {
		fail(name, `${name} must not have a path, query or fragment`);
	}
	if (nodeEnv === "production" && url.protocol !== "https:") {
		fail(name, `${name} must use https when NODE_ENV=production`);
	}
	return url.origin;
}

function parseWorkspaceDomain(raw: string): string {
	const value = raw.toLowerCase();
	if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(value)) {
		fail(
			"WORKSPACE_DOMAIN",
			"WORKSPACE_DOMAIN must be a domain name such as cosmoxyn.com",
		);
	}
	return value;
}

function parseSigningSecret(raw: string): Buffer {
	const message = `STATE_SIGNING_SECRET must be at least ${MIN_SECRET_BYTES} random bytes, base64`;
	if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(raw)) {
		fail("STATE_SIGNING_SECRET", message);
	}
	const bytes = Buffer.from(raw, "base64");
	if (bytes.length < MIN_SECRET_BYTES) {
		fail("STATE_SIGNING_SECRET", message);
	}
	return bytes;
}

function parseLogLevel(env: Env, nodeEnv: NodeEnv): LogLevel {
	const raw = read(env, "LOG_LEVEL");
	if (raw === undefined) return nodeEnv === "test" ? "warn" : "info";
	const match = LOG_LEVELS.find((value) => value === raw);
	if (!match) {
		fail("LOG_LEVEL", `LOG_LEVEL must be one of ${LOG_LEVELS.join(", ")}`);
	}
	return match;
}

function isLoopbackHttpUrl(raw: string): boolean {
	if (
		!raw.startsWith("http://127.0.0.1:") &&
		!raw.startsWith("http://localhost:")
	) {
		return false;
	}
	try {
		new URL(raw);
		return true;
	} catch {
		return false;
	}
}

function parseGoogleOverride(
	env: Env,
	name: string,
	allowFakeGoogle: boolean,
): string | undefined {
	const raw = read(env, name);
	if (raw === undefined) return undefined;
	if (!allowFakeGoogle) {
		fail(
			name,
			`${name} can only be overridden when NODE_ENV=test and ALLOW_FAKE_GOOGLE=1`,
		);
	}
	if (!isLoopbackHttpUrl(raw)) {
		fail(
			name,
			`${name} override must be an http://127.0.0.1: or http://localhost: URL`,
		);
	}
	return raw;
}

export function loadConfig(env: Env): Config {
	const missing = REQUIRED.filter((name) => {
		if (name === "PUBLIC_BASE_URL") {
			return (
				read(env, "PUBLIC_BASE_URL") === undefined &&
				read(env, "RENDER_EXTERNAL_URL") === undefined
			);
		}
		return read(env, name) === undefined;
	});
	if (missing.length > 0) {
		throw new ConfigError(
			`Missing required environment variable: ${missing.join(", ")}`,
			[...missing],
		);
	}

	const nodeEnv = parseNodeEnv(env);
	const port = parseIntegerInRange(env, "PORT", 1, 65535) ?? 8080;
	const host = read(env, "HOST") ?? "0.0.0.0";
	const mongodbUri = parseMongoUri(read(env, "MONGODB_URI") ?? "");
	const mongodbDb = read(env, "MONGODB_DB") ?? "loom";
	if (!/^[A-Za-z0-9_-]{1,38}$/.test(mongodbDb)) {
		fail("MONGODB_DB", "MONGODB_DB must be 1 to 38 letters, digits, _ or -");
	}

	const explicitBaseUrl = read(env, "PUBLIC_BASE_URL");
	const publicBaseUrl =
		explicitBaseUrl !== undefined
			? parsePublicBaseUrl("PUBLIC_BASE_URL", explicitBaseUrl, nodeEnv)
			: parsePublicBaseUrl(
					"RENDER_EXTERNAL_URL",
					read(env, "RENDER_EXTERNAL_URL") ?? "",
					nodeEnv,
				);

	const workspaceDomain = parseWorkspaceDomain(
		read(env, "WORKSPACE_DOMAIN") ?? "",
	);
	const googleWebClientId = read(env, "GOOGLE_WEB_CLIENT_ID") ?? "";
	const googleWebClientSecret = read(env, "GOOGLE_WEB_CLIENT_SECRET") ?? "";
	const stateSigningSecret = parseSigningSecret(
		read(env, "STATE_SIGNING_SECRET") ?? "",
	);

	const appLinkScheme = read(env, "APP_LINK_SCHEME") ?? "cosmoxyn-loom";
	if (!/^[a-z][a-z0-9+.-]*$/.test(appLinkScheme)) {
		fail("APP_LINK_SCHEME", "APP_LINK_SCHEME must be a lower-case URL scheme");
	}

	const logLevel = parseLogLevel(env, nodeEnv);

	const allowFakeGoogleRaw = read(env, "ALLOW_FAKE_GOOGLE");
	if (allowFakeGoogleRaw !== undefined && nodeEnv !== "test") {
		fail(
			"ALLOW_FAKE_GOOGLE",
			"ALLOW_FAKE_GOOGLE is only allowed when NODE_ENV=test",
		);
	}
	const allowFakeGoogle = nodeEnv === "test" && allowFakeGoogleRaw === "1";

	const googleAuthUrl =
		parseGoogleOverride(env, "GOOGLE_AUTH_URL", allowFakeGoogle) ??
		DEFAULT_GOOGLE_AUTH_URL;
	const googleTokenUrl =
		parseGoogleOverride(env, "GOOGLE_TOKEN_URL", allowFakeGoogle) ??
		DEFAULT_GOOGLE_TOKEN_URL;
	const googleJwksUrl =
		parseGoogleOverride(env, "GOOGLE_JWKS_URL", allowFakeGoogle) ??
		DEFAULT_GOOGLE_JWKS_URL;
	const issuerOverride = parseGoogleOverride(
		env,
		"GOOGLE_ISSUER",
		allowFakeGoogle,
	);
	const googleIssuers =
		issuerOverride !== undefined
			? [issuerOverride]
			: [...DEFAULT_GOOGLE_ISSUERS];

	const delay = parseIntegerInRange(
		env,
		"LOOM_TEST_FIRST_REQUEST_DELAY_MS",
		0,
		MAX_FIRST_REQUEST_DELAY_MS,
	);
	if (delay !== undefined && nodeEnv !== "test") {
		fail(
			"LOOM_TEST_FIRST_REQUEST_DELAY_MS",
			"LOOM_TEST_FIRST_REQUEST_DELAY_MS is only allowed when NODE_ENV=test",
		);
	}

	const trustProxyHops = parseIntegerInRange(
		env,
		"TRUST_PROXY_HOPS",
		0,
		MAX_TRUST_PROXY_HOPS,
	);
	const trustProxy =
		trustProxyHops ??
		(nodeEnv === "test" ? (true as const) : DEFAULT_TRUST_PROXY_HOPS);

	return {
		nodeEnv,
		port,
		host,
		mongodbUri,
		mongodbDb,
		publicBaseUrl,
		workspaceDomain,
		googleWebClientId,
		googleWebClientSecret,
		stateSigningSecret,
		appLinkScheme,
		logLevel,
		allowFakeGoogle,
		googleAuthUrl,
		googleTokenUrl,
		googleJwksUrl,
		googleIssuers,
		testFirstRequestDelayMs: delay ?? null,
		cookieSecure: publicBaseUrl.startsWith("https:"),
		redirectUri: `${publicBaseUrl}/auth/google/callback`,
		trustProxy,
	};
}
