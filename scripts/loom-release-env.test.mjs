import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(
	new URL("./loom-release-env.mjs", import.meta.url),
);
const scratch = mkdtempSync(path.join(tmpdir(), "loom-release-env-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

function run(args, env = {}) {
	const childEnv = { ...process.env, ...env };
	for (const [key, value] of Object.entries(env))
		if (value === undefined) delete childEnv[key];
	return spawnSync(process.execPath, [script, ...args], {
		encoding: "utf8",
		env: childEnv,
	});
}

function envFile(name, text) {
	const file = path.join(scratch, name);
	writeFileSync(file, text);
	return file;
}

test("check-server-url accepts a public https origin", () => {
	const result = run(["check-server-url"], {
		LOOM_SERVER_URL: "https://loom.example.com",
	});
	assert.equal(result.status, 0, result.stderr);
	assert.match(
		result.stdout,
		/LOOM_SERVER_URL is https:\/\/loom\.example\.com/,
	);
});

test("check-server-url refuses http, loopback, a path and an unset value", () => {
	for (const [value, pattern] of [
		["http://loom.example.com", /must be an https:\/\/ origin/],
		["http://localhost:8080", /must be an https:\/\/ origin/],
		["https://localhost:8080", /points at this computer/],
		["https://loom.example.com/", /no path/],
		["", /not set/],
		[undefined, /not set/],
	]) {
		const result = run(["check-server-url"], { LOOM_SERVER_URL: value });
		assert.equal(result.status, 1, String(value));
		assert.match(result.stderr, pattern, String(value));
	}
});

test("parse prints the settings as JSON for PowerShell", () => {
	const file = envFile(
		"parse.env",
		"# settings\nLOOM_SERVER_URL=https://loom.example.com # prod\nexport LOOM_GOOGLE_DESKTOP_CLIENT_ID=id.apps.googleusercontent.com\nLOOM_GOOGLE_DESKTOP_CLIENT_SECRET='s3cret value'\n",
	);
	const result = run(["parse", file]);
	assert.equal(result.status, 0, result.stderr);
	assert.deepEqual(JSON.parse(result.stdout), {
		LOOM_SERVER_URL: "https://loom.example.com",
		LOOM_GOOGLE_DESKTOP_CLIENT_ID: "id.apps.googleusercontent.com",
		LOOM_GOOGLE_DESKTOP_CLIENT_SECRET: "s3cret value",
	});
});

test("lint lists only the names and never a value", () => {
	const file = envFile(
		"lint.env",
		"LOOM_SERVER_URL=https://loom.example.com\nLOOM_GOOGLE_DESKTOP_CLIENT_SECRET=hunter2\n",
	);
	const result = run(["lint", file]);
	assert.equal(result.status, 0, result.stderr);
	assert.match(
		result.stdout,
		/2 settings: LOOM_SERVER_URL, LOOM_GOOGLE_DESKTOP_CLIENT_SECRET/,
	);
	assert.doesNotMatch(result.stdout + result.stderr, /hunter2|example\.com/);
});

test("a line bash would read differently fails parse and lint without printing the value", () => {
	const file = envFile(
		"bad.env",
		"LOOM_SERVER_URL=https://loom.example.com\nLOOM_GOOGLE_DESKTOP_CLIENT_SECRET=abc$def\n",
	);
	for (const command of ["parse", "lint"]) {
		const result = run([command, file]);
		assert.equal(result.status, 1, command);
		assert.match(result.stderr, /bad\.env line 2 uses \$ or a backtick/);
		assert.equal(result.stdout, "");
		assert.doesNotMatch(result.stderr, /abc|def/);
	}
});

test("a missing file and an unknown command fail with usage", () => {
	const missing = run(["parse", path.join(scratch, "nope.env")]);
	assert.equal(missing.status, 1);
	assert.match(missing.stderr, /nope\.env not found/);
	const unknown = run(["bogus"]);
	assert.equal(unknown.status, 1);
	assert.match(unknown.stderr, /Usage/);
});
