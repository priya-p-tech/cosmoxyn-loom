import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	copyFileSync,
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

const scriptsDir = path.dirname(script);
const hostTriple =
	process.arch === "arm64" ? "aarch64-apple-darwin" : "x86_64-apple-darwin";
const capCliStub = `#!/bin/sh
case "$1" in
--version) echo "cap 0.1.0" ;;
targets) echo '{"screens":[],"windows":[],"cameras":[]}' ;;
*) exit 2 ;;
esac
`;

function writeExecutable(file, content) {
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, content);
	chmodSync(file, 0o755);
}

function fakeBin(root, tools) {
	const bin = path.join(root, "fake-bin");
	for (const [name, content] of Object.entries(tools))
		writeExecutable(path.join(bin, name), content);
	return { PATH: `${bin}:${process.env.PATH}` };
}

function bundleRepo({ cli = capCliStub, apps = 1, version = "0.1.0" } = {}) {
	const root = makeRepo({
		"apps/desktop-gpui/Cargo.toml": `[package]\nname = "cap-desktop-gpui"\nversion = "${version}"\n`,
		"scripts/bundle-gpui.mjs": `import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
const triple = process.argv[2];
const names = ${JSON.stringify(Array.from({ length: apps }, (_, index) => (index === 0 ? "Cosmoxyn Loom" : `Extra ${index}`)))};
for (const name of names) {
	const dir = \`apps/desktop-gpui/target/\${triple}/release/bundle/macos/\${name}.app/Contents/MacOS\`;
	mkdirSync(dir, { recursive: true });
	writeFileSync(\`\${dir}/cap-cli\`, ${JSON.stringify(cli)});
	chmodSync(\`\${dir}/cap-cli\`, 0o755);
}
console.log("bundled " + triple + " identity=" + process.env.APPLE_SIGNING_IDENTITY);
`,
	});
	writeExecutable(
		path.join(root, "scripts/build-desktop-binaries.sh"),
		'#!/bin/sh\necho "sidecars for $1 debug=$CARGO_PROFILE_RELEASE_DEBUG strip=$CARGO_PROFILE_RELEASE_STRIP"\n',
	);
	for (const name of ["loom-smoke-cli.mjs", "loom-release-lib.mjs"])
		copyFileSync(path.join(scriptsDir, name), path.join(root, "scripts", name));
	return root;
}

function codesignStub(root, status = 0) {
	return fakeBin(root, {
		codesign: `#!/bin/sh\necho "codesign $*" >> "${path.join(root, "codesign.log")}"\nexit ${status}\n`,
	});
}

const darwin = process.platform !== "darwin" && "macOS only";

test(
	"bundle step passes the smoke script a version and an arm64/x86_64 arch",
	{ skip: darwin },
	() => {
		const root = bundleRepo();
		const result = run(root, ["--only", "bundle"], {
			...codesignStub(root),
			GITHUB_STEP_SUMMARY: undefined,
		});
		const log = readFileSync(path.join(result.runDir, "01-bundle.log"), "utf8");
		assert.equal(result.status, 0, result.stdout + log);
		assert.deepEqual(result.rows[0].slice(0, 2), ["bundle", "PASS"]);
		const arch = hostTriple.startsWith("aarch64") ? "arm64" : "x86_64";
		assert.match(log, new RegExp(`Bundled binaries \\(${arch}\\)`));
		assert.match(log, /cap 0\.1\.0/);
		assert.match(log, /Smoke test passed/);
		assert.match(
			log,
			new RegExp(`sidecars for ${hostTriple} debug=0 strip=symbols`),
		);
		assert.match(log, /identity=-/);
		assert.match(
			readFileSync(path.join(root, "codesign.log"), "utf8"),
			/--verify --deep --strict .*Cosmoxyn Loom\.app/,
		);
	},
);

test(
	"bundle step maps an x86_64 target to the x86_64 smoke arch",
	{ skip: darwin },
	() => {
		const root = bundleRepo();
		const result = run(
			root,
			["--only", "bundle", "--target", "x86_64-apple-darwin"],
			{
				...codesignStub(root),
				GITHUB_STEP_SUMMARY: undefined,
			},
		);
		const log = readFileSync(path.join(result.runDir, "01-bundle.log"), "utf8");
		assert.equal(result.results.bundle, "PASS", log);
		assert.match(log, /Bundled binaries \(x86_64\)/);
		assert.match(log, /sidecars for x86_64-apple-darwin/);
	},
);

test(
	"bundle step fails when the CLI version differs from apps/desktop-gpui",
	{ skip: darwin },
	() => {
		const root = bundleRepo({ version: "0.2.0" });
		const result = run(root, ["--only", "bundle"], {
			...codesignStub(root),
			GITHUB_STEP_SUMMARY: undefined,
		});
		assert.equal(result.status, 1);
		assert.equal(result.results.bundle, "FAIL");
		assert.match(result.stdout, /expected "cap 0\.2\.0"/);
	},
);

test(
	"bundle step fails on a bad signature or more than one app",
	{ skip: darwin },
	() => {
		const unsigned = bundleRepo();
		const badSignature = run(unsigned, ["--only", "bundle"], {
			...codesignStub(unsigned, 1),
			GITHUB_STEP_SUMMARY: undefined,
		});
		assert.equal(badSignature.results.bundle, "FAIL");
		assert.doesNotMatch(badSignature.stdout, /Smoke test passed/);
		const twoApps = bundleRepo({ apps: 2 });
		const ambiguous = run(twoApps, ["--only", "bundle"], {
			...codesignStub(twoApps),
			GITHUB_STEP_SUMMARY: undefined,
		});
		assert.equal(ambiguous.results.bundle, "FAIL");
		assert.match(ambiguous.stdout, /expected one \.app/);
	},
);

test("the smoke arch for a target triple is arm64 or x86_64", () => {
	const lipo = (triple) =>
		spawnSync(
			"bash",
			[
				"-c",
				`eval "$(sed -n '/^lipo_arch()/,/^}/p' "$0")"; lipo_arch "$1"`,
				script,
				triple,
			],
			{ encoding: "utf8" },
		);
	assert.equal(lipo("aarch64-apple-darwin").stdout, "arm64\n");
	assert.equal(lipo("x86_64-apple-darwin").stdout, "x86_64\n");
	const unknown = lipo("riscv64gc-unknown-linux-gnu");
	assert.equal(unknown.status, 1);
	assert.equal(unknown.stdout, "");
});

test("the default steps include cli-tests so --strict covers the CLI and loom-core suites", () => {
	const result = spawnSync("bash", [script, "--help"], { encoding: "utf8" });
	const line = (label) =>
		new RegExp(`^${label} steps: (.*)$`, "m").exec(result.stdout)[1].split(" ");
	assert.ok(line("default").includes("cli-tests"));
	assert.ok(!line("opt-in").includes("cli-tests"));
	assert.ok(line("opt-in").includes("clippy"));
	assert.ok(line("opt-in").includes("bundle"));
	assert.ok(
		line("default").indexOf("cli-tests") >
			line("default").indexOf("cap-regression-root"),
	);
});

test("cli-tests runs the CLI suite and adds loom-core and the test-endpoints upload tests when present", () => {
	const cargo = `#!/bin/sh\necho "cargo $*" >> "$LOOM_FAKE_CARGO_LOG"\n`;
	const plain = makeRepo({
		"apps/cli/Cargo.toml": '[package]\nname = "cap"\n',
	});
	const plainLog = path.join(plain, "cargo.log");
	const first = run(plain, ["--only", "cli-tests"], {
		...fakeBin(plain, { cargo }),
		LOOM_FAKE_CARGO_LOG: plainLog,
	});
	assert.equal(first.results["cli-tests"], "PASS");
	assert.equal(readFileSync(plainLog, "utf8"), "cargo test --locked -p cap\n");
	const full = makeRepo({
		"apps/cli/Cargo.toml":
			'[package]\nname = "cap"\n[features]\nloom-test-endpoints = []\n',
		"crates/loom-core/Cargo.toml": '[package]\nname = "loom-core"\n',
	});
	const fullLog = path.join(full, "cargo.log");
	const second = run(full, ["--only", "cli-tests"], {
		...fakeBin(full, { cargo }),
		LOOM_FAKE_CARGO_LOG: fullLog,
	});
	assert.equal(second.results["cli-tests"], "PASS");
	assert.equal(
		readFileSync(fullLog, "utf8"),
		"cargo test --locked -p cap -p loom-core\ncargo test --locked -p cap --features loom-test-endpoints --test cli -- upload test_endpoints\n",
	);
});

test("cli-tests runs the mock YouTube upload tests, not only a build, with the test endpoints feature", () => {
	const body = readFileSync(script, "utf8");
	const step = body.slice(
		body.indexOf("step_cli_tests() {"),
		body.indexOf("\n}\n", body.indexOf("step_cli_tests() {")),
	);
	const featured = step
		.split("\n")
		.filter((line) => line.includes("--features loom-test-endpoints"));
	assert.equal(featured.length, 1);
	assert.match(
		featured[0],
		/cargo test --locked -p cap --features loom-test-endpoints --test cli -- /,
	);
	const filters = featured[0].split(" -- ")[1].trim().split(/\s+/);
	for (const name of [
		"upload_against_mock_youtube_prints_watch_link",
		"test_endpoints_must_be_loopback",
		"upload_interrupted_by_sigint_resumes_the_same_youtube_session",
		"upload_progress_json_against_a_failing_server_stays_ndjson_and_finishes_on_rerun",
	])
		assert.ok(
			filters.some((filter) => name.includes(filter)),
			name,
		);
	assert.doesNotMatch(step, /cargo build/);
	assert.doesNotMatch(step, /--skip/);
});

test("cli-tests fails when the test-endpoints upload tests fail", () => {
	const root = makeRepo({
		"apps/cli/Cargo.toml":
			'[package]\nname = "cap"\n[features]\nloom-test-endpoints = []\n',
	});
	const cargo = `#!/bin/sh\ncase "$*" in *loom-test-endpoints*) exit 101 ;; esac\nexit 0\n`;
	const result = run(root, ["--only", "cli-tests"], {
		...fakeBin(root, { cargo }),
	});
	assert.equal(result.status, 1);
	assert.equal(result.results["cli-tests"], "FAIL");
});

test("cli-tests fails when the CLI suite fails", () => {
	const root = makeRepo({
		"apps/cli/Cargo.toml": '[package]\nname = "cap"\n',
	});
	const result = run(root, ["--only", "cli-tests"], {
		...fakeBin(root, { cargo: "#!/bin/sh\nexit 101\n" }),
	});
	assert.equal(result.status, 1);
	assert.equal(result.results["cli-tests"], "FAIL");
});

test("secret-scan catches a secret in a new file that is not committed yet", () => {
	const root = makeRepo({});
	const secret = `GOCSPX-${"q".repeat(28)}`;
	mkdirSync(path.join(root, "src"), { recursive: true });
	writeFileSync(path.join(root, "src/new.txt"), `client_secret=${secret}\n`);
	const result = run(root, ["--only", "secret-scan"]);
	assert.equal(result.results["secret-scan"], "FAIL");
	assert.match(result.stdout, /src\/new\.txt:1/);
	const log = readFileSync(
		path.join(result.runDir, "01-secret-scan.log"),
		"utf8",
	);
	assert.ok(!result.stdout.includes(secret));
	assert.ok(!log.includes(secret));
});

test("secret-scan never reads files that .gitignore excludes", () => {
	const root = makeRepo({ ".gitignore": ".env.loom\nci-out/\n" });
	const secret = `GOCSPX-${"r".repeat(28)}`;
	writeFileSync(
		path.join(root, ".env.loom"),
		`LOOM_GOOGLE_DESKTOP_CLIENT_SECRET=${secret}\n`,
	);
	const result = run(root, ["--only", "secret-scan"]);
	assert.equal(result.results["secret-scan"], "PASS", result.stdout);
	assert.ok(!result.stdout.includes(".env.loom"));
	assert.ok(!result.stdout.includes(secret));
});

test("secret-scan flags each secret pattern and skips the excluded paths", () => {
	const dashes = "-".repeat(5);
	const root = makeRepo({
		"a.txt": `mongodb+srv://${"user"}:hunter2@cluster0.example.net/loom\n`,
		"b.txt": `${dashes}BEGIN RSA PRIVATE KEY${dashes}\n`,
		"c.txt": `key=AIza${"x".repeat(35)}\n`,
		"d.txt": "mongodb+srv://user:<password>@cluster0.example.net/loom\n",
		"docs/loom/brief.txt": `GOCSPX-${"s".repeat(28)}\n`,
	});
	const result = run(root, ["--only", "secret-scan"]);
	assert.equal(result.results["secret-scan"], "FAIL");
	assert.match(result.stdout, /a\.txt:1/);
	assert.match(result.stdout, /b\.txt:1/);
	assert.match(result.stdout, /c\.txt:1/);
	assert.doesNotMatch(result.stdout, /d\.txt/);
	assert.doesNotMatch(result.stdout, /brief\.txt/);
	assert.doesNotMatch(result.stdout, /hunter2/);
});

test("--quick and --full choose their step sets", () => {
	const result = spawnSync("bash", [script, "--help"], { encoding: "utf8" });
	assert.match(result.stdout, /--full {16}default steps plus clippy/);
	const quick = /^quick steps: (.*)$/m.exec(result.stdout)[1].split(" ");
	assert.deepEqual(quick.slice(0, 2), ["env", "secret-scan"]);
	assert.ok(!quick.includes("gpui-test"));
});

test("an option without a value and an unknown --mongo mode exit 2", () => {
	const root = makeRepo();
	const missing = run(root, ["--only"]);
	assert.equal(missing.status, 2);
	assert.match(missing.stderr, /option --only needs a value/);
	const mongo = run(root, ["--mongo", "cloud", "--only", "secret-scan"]);
	assert.equal(mongo.status, 2);
	assert.match(mongo.stderr, /unknown --mongo mode: cloud/);
});

test("links skips the browser install when the workflow already did it, and installs it otherwise", () => {
	const npx = `#!/bin/sh\necho "npx $* LOOM_LINKS=\${LOOM_LINKS:-}" >> "$LOOM_FAKE_NPX_LOG"\n`;
	const root = makeRepo({
		"loom-server/package.json": serverPackage({}),
		"loom-server/node_modules/.keep": "",
	});
	const log = path.join(root, "npx.log");
	const ready = run(root, ["--only", "links"], {
		...fakeBin(root, { npx }),
		LOOM_FAKE_NPX_LOG: log,
		LOOM_TEST_VIDEO_ID: "dQw4w9WgXcQ",
		LOOM_PLAYWRIGHT_READY: "1",
	});
	assert.equal(ready.results.links, "PASS");
	assert.equal(
		readFileSync(log, "utf8"),
		"npx playwright test links LOOM_LINKS=1\n",
	);
	rmSync(log);
	const local = run(root, ["--only", "links"], {
		...fakeBin(root, { npx }),
		LOOM_FAKE_NPX_LOG: log,
		LOOM_TEST_VIDEO_ID: "dQw4w9WgXcQ",
		LOOM_PLAYWRIGHT_READY: undefined,
	});
	assert.equal(local.results.links, "PASS");
	assert.equal(
		readFileSync(log, "utf8"),
		"npx playwright install chromium LOOM_LINKS=\nnpx playwright test links LOOM_LINKS=1\n",
	);
});

test("links fails when the browser install fails", () => {
	const root = makeRepo({
		"loom-server/package.json": serverPackage({}),
		"loom-server/node_modules/.keep": "",
	});
	const npx = `#!/bin/sh\ncase "$*" in *install*) exit 1 ;; esac\nexit 0\n`;
	const result = run(root, ["--only", "links"], {
		...fakeBin(root, { npx }),
		LOOM_TEST_VIDEO_ID: "dQw4w9WgXcQ",
		LOOM_PLAYWRIGHT_READY: undefined,
	});
	assert.equal(result.results.links, "FAIL");
});

test(".env.loom reaches only the build steps, never a later step", () => {
	const root = makeRepo({
		".gitignore": ".env.loom\nci-out/\nfake-bin/\nseen.txt\n",
	});
	writeExecutable(
		path.join(root, "scripts/prepare-gpui-dependency.sh"),
		"#!/bin/sh\nexit 0\n",
	);
	writeFileSync(
		path.join(root, ".env.loom"),
		"LOOM_GOOGLE_DESKTOP_CLIENT_SECRET=from-env-loom\n",
	);
	const seen = path.join(root, "seen.txt");
	const result = run(root, ["--only", "gpui-check,cli-tests"], {
		LOOM_GOOGLE_DESKTOP_CLIENT_SECRET: undefined,
		...fakeBin(root, {
			cargo: `#!/bin/sh\necho "$1 \${LOOM_GOOGLE_DESKTOP_CLIENT_SECRET:-unset}" >> "${seen}"\nexit 0\n`,
		}),
	});
	assert.equal(result.results["gpui-check"], "PASS", result.stdout);
	assert.equal(result.results["cli-tests"], "PASS", result.stdout);
	const lines = readFileSync(seen, "utf8").trim().split("\n");
	assert.deepEqual(lines, ["+1.95.0 from-env-loom", "test unset"]);
});

test("real-server needs a MongoDB URI and passes --out to the script", () => {
	const root = makeRepo({
		".gitignore": "ci-out/\nseen-args.txt\n",
		"loom-server/package.json": serverPackage({}),
		"loom-server/node_modules/.keep": "",
		"scripts/loom-e2e-real-server.mjs":
			'import { writeFileSync } from "node:fs";\nwriteFileSync("seen-args.txt", process.argv.slice(2).join(" "));\n',
	});
	const skipped = run(root, ["--mongo", "memory", "--only", "real-server"], {
		MONGODB_TEST_URI: undefined,
	});
	assert.equal(skipped.results["real-server"], "SKIP", skipped.stdout);
	assert.ok(!existsSync(path.join(root, "seen-args.txt")));

	const ran = run(root, ["--only", "real-server"], {
		MONGODB_TEST_URI: "mongodb://127.0.0.1:1/?directConnection=true",
	});
	assert.equal(ran.results["real-server"], "PASS", ran.stdout);
	assert.match(
		readFileSync(path.join(root, "seen-args.txt"), "utf8"),
		/^--out .*real-server\.json$/,
	);
});
