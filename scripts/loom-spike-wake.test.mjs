import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./loom-spike-wake.sh", import.meta.url));
const scratch = mkdtempSync(path.join(tmpdir(), "loom-spike-wake-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

const windows = process.platform === "win32" && "needs bash";

function fakeCurl() {
	const bin = path.join(scratch, "bin");
	mkdirSync(bin, { recursive: true });
	const curl = path.join(bin, "curl");
	writeFileSync(
		curl,
		'#!/bin/sh\nprintf "args: %s\\n" "$*" >> "$WAKE_LOG"\nprintf "200 1.234567\\n"\n',
	);
	chmodSync(curl, 0o755);
	return bin;
}

function run(args, env = {}) {
	return spawnSync("bash", [script, ...args], {
		encoding: "utf8",
		env: { ...process.env, ...env },
	});
}

test(
	"without an https or loopback base URL it prints usage and exits 2",
	{ skip: windows },
	() => {
		for (const args of [
			[],
			["ftp://x"],
			["http://loom.example.com"],
			["a", "b"],
		]) {
			const result = run(args);
			assert.equal(result.status, 2, args.join(" "));
			assert.match(
				result.stderr,
				/Usage: scripts\/loom-spike-wake\.sh <base-url>/,
			);
		}
	},
);

test(
	"measures /healthz twice with a 180 s limit and labels both lines",
	{ skip: windows },
	() => {
		const log = path.join(scratch, "curl.log");
		const result = run(["https://loom.example.com/"], {
			PATH: `${fakeCurl()}:${process.env.PATH}`,
			WAKE_LOG: log,
		});
		assert.equal(result.status, 0, result.stderr);
		assert.deepEqual(result.stdout.trim().split("\n"), [
			"cold: 200 1.234567",
			"warm: 200 1.234567",
		]);
		const calls = spawnSync("cat", [log], { encoding: "utf8" })
			.stdout.trim()
			.split("\n");
		assert.equal(calls.length, 2);
		for (const call of calls) {
			assert.match(call, /--max-time 180/);
			assert.match(call, /https:\/\/loom\.example\.com\/healthz$/);
			assert.match(call, /-w %\{http_code\} %\{time_total\}\\n/);
		}
	},
);
