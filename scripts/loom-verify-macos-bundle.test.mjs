import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
	appIdentity,
	checkBundle,
	parseCodesignDetails,
} from "./loom-verify-macos-bundle.mjs";

const script = fileURLToPath(
	new URL("./loom-verify-macos-bundle.mjs", import.meta.url),
);
const scratch = mkdtempSync(path.join(tmpdir(), "loom-verify-macos-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

const signedDetails = `Executable=/x/Cosmoxyn Loom.app/Contents/MacOS/CosmoxynLoom
Identifier=com.cosmoxyn.loom
Format=app bundle with Mach-O thin (arm64)
CodeDirectory v=20500 size=1 flags=0x10000(runtime) hashes=1+7 location=embedded
Signature size=1234
Authority=Cosmoxyn Loom Self-Signed
Timestamp=10 Dec 2026 at 10:00:00
TeamIdentifier=not set
Runtime Version=15.0.0
`;

test("codesign details are parsed, keeping every Authority", () => {
	const details = parseCodesignDetails(`${signedDetails}Authority=Second\n`);
	assert.equal(details.Identifier, "com.cosmoxyn.loom");
	assert.deepEqual(details.Authority, ["Cosmoxyn Loom Self-Signed", "Second"]);
	assert.equal(details.TeamIdentifier, "not set");
});

test("the expected identity comes from tauri.conf.json", () => {
	assert.deepEqual(appIdentity(), {
		identifier: "com.cosmoxyn.loom",
		mainBinary: "CosmoxynLoom",
	});
});

function goodFacts() {
	const executable = (name) => ({
		name,
		exists: true,
		executable: true,
		verifyError: null,
		archs: ["arm64"],
	});
	return {
		appVerifyError: null,
		dmgVerifyError: null,
		details: parseCodesignDetails(signedDetails),
		plist: {
			CFBundleIdentifier: "com.cosmoxyn.loom",
			CFBundleExecutable: "CosmoxynLoom",
		},
		executables: [
			executable("CosmoxynLoom"),
			executable("cap-cli"),
			executable("cap-muxer"),
		],
		forbidden: [],
	};
}

const expected = {
	identity: "Cosmoxyn Loom Self-Signed",
	identifier: "com.cosmoxyn.loom",
	mainBinary: "CosmoxynLoom",
	arch: "arm64",
};

test("a correctly signed bundle passes", () => {
	assert.deepEqual(checkBundle(goodFacts(), expected), []);
});

test("every bundle problem is reported", () => {
	const facts = goodFacts();
	facts.appVerifyError = "a sealed resource is missing or invalid";
	facts.dmgVerifyError = "code object is not signed at all";
	facts.details = parseCodesignDetails(
		"Identifier=so.cap.desktop\nSignature=adhoc\nTeamIdentifier=not set\n",
	);
	facts.plist.CFBundleIdentifier = "so.cap.desktop";
	facts.plist.CFBundleExecutable = "Cap";
	facts.executables[1] = {
		name: "cap-cli",
		exists: false,
		executable: false,
		verifyError: null,
		archs: [],
	};
	facts.executables[2].archs = ["x86_64"];
	facts.executables[2].verifyError = "invalid signature";
	facts.forbidden = ["cap-gpui"];
	const errors = checkBundle(facts, expected).join("\n");
	assert.match(errors, /codesign --verify --deep --strict failed for the app/);
	assert.match(errors, /disk image is not signed/);
	assert.match(errors, /not signed by "Cosmoxyn Loom Self-Signed"/);
	assert.match(errors, /ad-hoc/);
	assert.match(errors, /Identifier is so\.cap\.desktop/);
	assert.match(errors, /CFBundleIdentifier is so\.cap\.desktop/);
	assert.match(errors, /CFBundleExecutable is Cap/);
	assert.match(errors, /cap-cli is missing/);
	assert.match(errors, /cap-muxer is built for x86_64, expected arm64/);
	assert.match(errors, /cap-muxer signature: invalid signature/);
	assert.match(errors, /cap-gpui must not be bundled/);
});

test(
	"an ad-hoc signed bundle is refused",
	{ skip: process.platform !== "darwin" && "needs macOS codesign" },
	() => {
		const app = path.join(scratch, "Cosmoxyn Loom.app");
		const macos = path.join(app, "Contents", "MacOS");
		mkdirSync(macos, { recursive: true });
		writeFileSync(
			path.join(app, "Contents", "Info.plist"),
			`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>com.cosmoxyn.loom</string>
<key>CFBundleExecutable</key><string>CosmoxynLoom</string>
<key>CFBundlePackageType</key><string>APPL</string>
</dict></plist>
`,
		);
		for (const name of ["cap-cli", "cap-muxer", "CosmoxynLoom"]) {
			copyFileSync("/usr/bin/true", path.join(macos, name));
			const signed = spawnSync(
				"codesign",
				[
					"--force",
					"--sign",
					"-",
					"--identifier",
					"com.cosmoxyn.loom",
					path.join(macos, name),
				],
				{ encoding: "utf8" },
			);
			assert.equal(signed.status, 0, signed.stderr);
		}
		const sign = spawnSync("codesign", ["--force", "--sign", "-", app], {
			encoding: "utf8",
		});
		assert.equal(sign.status, 0, sign.stderr);
		const dmg = path.join(scratch, "fake.dmg");
		writeFileSync(dmg, "not a dmg");
		const archs = spawnSync("lipo", ["-archs", "/usr/bin/true"], {
			encoding: "utf8",
		}).stdout.trim();
		const result = spawnSync(
			process.execPath,
			[
				script,
				"--app",
				app,
				"--dmg",
				dmg,
				"--identity",
				"Cosmoxyn Loom Self-Signed",
				"--arch",
				archs.split(" ")[0],
			],
			{ encoding: "utf8" },
		);
		assert.equal(result.status, 1);
		assert.match(result.stderr, /not signed by "Cosmoxyn Loom Self-Signed"/);
		assert.match(result.stderr, /ad-hoc/);
		assert.match(result.stderr, /disk image is not signed/);
		assert.doesNotMatch(result.stderr, /CFBundle/);
		assert.doesNotMatch(result.stderr, /cap-cli is missing/);
		assert.match(result.stdout, /Identifier=com\.cosmoxyn\.loom/);
	},
);
