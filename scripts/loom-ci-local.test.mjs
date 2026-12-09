import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./loom-ci-local.sh", import.meta.url));
const scratch = mkdtempSync(path.join(tmpdir(), "loom-ci-local-test-"));

after(() => rmSync(scratch, { recursive: true, force: true }));

const validWorkflow = `name: ok
on: push
permissions: {}
jobs:
  ok:
    runs-on: ubuntu-latest
    steps:
      - run: echo ok
`;

let repoCount = 0;

function makeRepo(files = {}) {
	repoCount += 1;
	const root = path.join(scratch, `repo-${repoCount}`);
	mkdirSync(root, { recursive: true });
	const all = { ".github/workflows/ok.yml": validWorkflow, ...files };
	for (const [relative, content] of Object.entries(all)) {
		const file = path.join(root, relative);
		mkdirSync(path.dirname(file), { recursive: true });
		writeFileSync(file, content);
	}
	spawnSync("git", ["init", "--quiet"], { cwd: root });
	spawnSync("git", ["add", "-A"], { cwd: root });
	return root;
}

function run(root, args, env = {}) {
	const outBase = path.join(root, "ci-out");
	const childEnv = { ...process.env, ...env };
	for (const [key, value] of Object.entries(env)) {
		if (value === undefined) delete childEnv[key];
	}
	const result = spawnSync("bash", [script, "--ci", ...args], {
		encoding: "utf8",
		env: {
			...childEnv,
			LOOM_CI_REPO_ROOT: root,
			LOOM_CI_OUT_DIR: outBase,
		},
	});
	const runs = existsSync(outBase)
		? readdirSync(outBase).filter((entry) => entry !== "latest")
		: [];
	const runDir = runs.length > 0 ? path.join(outBase, runs.sort().at(-1)) : "";
	const rows =
		runDir && existsSync(path.join(runDir, "summary.tsv"))
			? readFileSync(path.join(runDir, "summary.tsv"), "utf8")
					.trim()
					.split("\n")
					.filter(Boolean)
					.map((line) => line.split("\t"))
			: [];
	const results = Object.fromEntries(
		rows.map(([step, label]) => [step, label]),
	);
	return { ...result, runDir, rows, results };
}

function serverPackage(scripts) {
	return JSON.stringify({ name: "loom-server", private: true, scripts });
}

test("--help lists the default and opt-in steps and exits 0", () => {
	const result = spawnSync("bash", [script, "--help"], { encoding: "utf8" });
	assert.equal(result.status, 0);
	assert.match(result.stdout, /default steps: env secret-scan actionlint/);
	assert.match(result.stdout, /opt-in steps: .*clippy/);
});

test("an unknown option or step exits 2", () => {
	const root = makeRepo();
	assert.equal(run(root, ["--bogus"]).status, 2);
	const unknownStep = run(root, ["--only", "no-such-step"]);
	assert.equal(unknownStep.status, 2);
	assert.match(unknownStep.stderr, /unknown step: no-such-step/);
});

test("passing steps write numbered logs and every summary format", () => {
	const root = makeRepo();
	const result = run(root, ["--only", "actionlint,secret-scan"]);
	assert.equal(result.status, 0, result.stdout + result.stderr);
	assert.deepEqual(result.results, {
		actionlint: "PASS",
		"secret-scan": "PASS",
	});
	assert.ok(existsSync(path.join(result.runDir, "01-actionlint.log")));
	assert.ok(existsSync(path.join(result.runDir, "02-secret-scan.log")));
	const summary = JSON.parse(
		readFileSync(path.join(result.runDir, "summary.json"), "utf8"),
	);
	assert.deepEqual(
		summary.rows.map((row) => [row.step, row.result]),
		[
			["actionlint", "PASS"],
			["secret-scan", "PASS"],
		],
	);
	assert.equal(summary.result, "PASS");
	const markdown = readFileSync(path.join(result.runDir, "summary.md"), "utf8");
	assert.match(markdown, /\| actionlint \| PASS \|/);
	assert.match(result.stdout, /PASS 2 · FAIL 0 · SKIP 0/);
	assert.ok(existsSync(path.join(root, "ci-out", "latest", "summary.md")));
});

test("a failing step exits 1 and prints the end of its log", () => {
	const root = makeRepo({
		".github/workflows/bad.yml":
			"name: bad\non: push\njobs:\n  bad:\n    needs: missing-job\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo bad\n",
	});
	const result = run(root, ["--only", "actionlint,secret-scan"]);
	assert.equal(result.status, 1);
	assert.equal(result.results.actionlint, "FAIL");
	assert.equal(result.results["secret-scan"], "PASS");
	assert.match(result.stdout, /bad\.yml/);
});

test("--fail-fast stops at the first failure", () => {
	const root = makeRepo({ ".github/workflows/bad.yml": "on: [nope\n" });
	const result = run(root, ["--fail-fast", "--only", "actionlint,secret-scan"]);
	assert.equal(result.status, 1);
	assert.deepEqual(result.results, { actionlint: "FAIL" });
});

test("secret-scan reports file and line but never the secret", () => {
	const secret = `GOCSPX-${"q".repeat(28)}`;
	const root = makeRepo({ "src/config.txt": `a\nclient_secret=${secret}\n` });
	const result = run(root, ["--only", "secret-scan"]);
	assert.equal(result.status, 1);
	assert.equal(result.results["secret-scan"], "FAIL");
	assert.match(result.stdout, /src\/config\.txt:2/);
	const log = readFileSync(
		path.join(result.runDir, "01-secret-scan.log"),
		"utf8",
	);
	assert.ok(!result.stdout.includes(secret));
	assert.ok(!log.includes(secret));
});

test("secret-scan fails when an env file is tracked", () => {
	const root = makeRepo({ "loom-server/.env": "PORT=8080\n" });
	const result = run(root, ["--only", "secret-scan"]);
	assert.equal(result.results["secret-scan"], "FAIL");
	assert.match(result.stdout, /loom-server\/\.env is tracked/);
});

test("server steps SKIP before loom-server exists and --strict turns SKIP into exit 1", () => {
	const root = makeRepo();
	const steps = "server-lint,server-typecheck,server-test,e2e-web";
	const relaxed = run(root, ["--only", steps]);
	assert.equal(relaxed.status, 0);
	assert.deepEqual(Object.values(relaxed.results), [
		"SKIP",
		"SKIP",
		"SKIP",
		"SKIP",
	]);
	assert.match(relaxed.stdout, /PASS 0 · FAIL 0 · SKIP 4/);
	const strict = run(root, ["--strict", "--only", steps]);
	assert.equal(strict.status, 1);
	assert.match(strict.stderr, /strict: 4 step\(s\) skipped/);
});

test("--skip records the step as skipped without running it", () => {
	const root = makeRepo({ ".github/workflows/bad.yml": "on: [nope\n" });
	const result = run(root, [
		"--only",
		"actionlint,secret-scan",
		"--skip",
		"actionlint",
	]);
	assert.equal(result.status, 0);
	assert.deepEqual(result.results, {
		actionlint: "SKIP",
		"secret-scan": "PASS",
	});
});

test("server steps run the loom-server npm scripts and SKIP missing ones", () => {
	const root = makeRepo({
		"loom-server/package.json": serverPackage({
			lint: "node -e \"const e = String.fromCharCode(27); console.log(e + '[34mChecked 1 file' + e + '[0m' + e + '(B')\"",
			test: "node -e \"console.log('uri=' + (process.env.MONGODB_TEST_URI || 'none'))\"",
		}),
		"loom-server/node_modules/.keep": "",
	});
	const result = run(
		root,
		["--only", "server-lint,server-typecheck,server-test", "--mongo", "memory"],
		{ MONGODB_TEST_URI: undefined },
	);
	assert.equal(result.status, 0, result.stdout + result.stderr);
	assert.deepEqual(result.results, {
		"server-lint": "PASS",
		"server-typecheck": "SKIP",
		"server-test": "PASS",
	});
	const log = readFileSync(
		path.join(result.runDir, "03-server-test.log"),
		"utf8",
	);
	assert.match(log, /uri=none/);
	assert.deepEqual(result.rows[0], [
		"server-lint",
		"PASS",
		result.rows[0][2],
		"Checked 1 file",
	]);
});

test("server-test passes an existing MONGODB_TEST_URI through and fails with the suite", () => {
	const root = makeRepo({
		"loom-server/package.json": serverPackage({
			test: "node -e \"console.log('uri=' + process.env.MONGODB_TEST_URI); process.exit(3)\"",
		}),
		"loom-server/node_modules/.keep": "",
	});
	const result = run(root, ["--only", "server-test"], {
		MONGODB_TEST_URI: "mongodb://127.0.0.1:27999",
	});
	assert.equal(result.status, 1);
	assert.equal(result.results["server-test"], "FAIL");
	const log = readFileSync(
		path.join(result.runDir, "01-server-test.log"),
		"utf8",
	);
	assert.match(log, /uri=mongodb:\/\/127\.0\.0\.1:27999/);
});

test("e2e-web SKIPs until loom-server has a Playwright config", () => {
	const root = makeRepo({
		"loom-server/package.json": serverPackage({ "test:e2e": "exit 0" }),
		"loom-server/node_modules/.keep": "",
	});
	const result = run(root, ["--only", "e2e-web"]);
	assert.equal(result.results["e2e-web"], "SKIP");
	const log = readFileSync(path.join(result.runDir, "01-e2e-web.log"), "utf8");
	assert.match(log, /playwright\.config\.ts/);
});

test("gpui-fmt checks only Rust files added since the upstream base", () => {
	const root = makeRepo({
		"apps/desktop-gpui/src/upstream.rs":
			"fn   upstream_is_not_rustfmt_clean() {}\n",
	});
	const git = (...args) =>
		spawnSync(
			"git",
			["-c", "user.name=ci", "-c", "user.email=ci@example.invalid", ...args],
			{ cwd: root, encoding: "utf8" },
		);
	git("commit", "--quiet", "-m", "upstream");
	git("tag", "upstream-base");
	const env = { LOOM_UPSTREAM_BASE: "upstream-base" };
	assert.equal(
		run(root, ["--only", "gpui-fmt"], env).results["gpui-fmt"],
		"SKIP",
	);
	writeFileSync(
		path.join(root, "apps/desktop-gpui/src/loom.rs"),
		"pub fn loom() -> u8 {\n    1\n}\n",
	);
	assert.equal(
		run(root, ["--only", "gpui-fmt"], env).results["gpui-fmt"],
		"PASS",
	);
	writeFileSync(
		path.join(root, "apps/desktop-gpui/src/loom.rs"),
		"pub fn loom()->u8{1}\n",
	);
	const failing = run(root, ["--only", "gpui-fmt"], env);
	assert.equal(failing.results["gpui-fmt"], "FAIL");
	assert.match(failing.stdout, /loom\.rs/);
});

test("native-deps reruns setup.js unless every native dylib is in target/debug", () => {
	const root = makeRepo({
		".cargo/config.toml": "[env]\n",
		"target/native-deps/Spacedrive.framework/Libraries/.keep": "",
		"target/Frameworks/Spacedrive.framework/Libraries/.keep": "",
		"target/native-deps/lib/libavcodec.dylib": "",
		"scripts/setup.js":
			'console.log("setup ran for " + process.env.RUST_TARGET_TRIPLE);\n',
	});
	const missing = run(root, ["--only", "native-deps"]);
	assert.equal(missing.results["native-deps"], "PASS");
	const log = readFileSync(
		path.join(missing.runDir, "01-native-deps.log"),
		"utf8",
	);
	assert.match(log, /setup ran for (aarch64|x86_64)-apple-darwin/);
	mkdirSync(path.join(root, "target/debug"), { recursive: true });
	writeFileSync(path.join(root, "target/debug/libavcodec.dylib"), "");
	const present = run(root, ["--only", "native-deps"]);
	assert.equal(present.results["native-deps"], "PASS");
	assert.match(present.rows[0][3], /native deps present/);
});
