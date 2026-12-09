import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import {
	bundleArguments,
	bundleEnvironment,
	gpuiBinaryPath,
	gpuiDirectory,
	gpuiPlatformConfig,
	mainBinaryName,
	parseOptions,
	targetPlatform,
} from "./bundle-gpui.mjs";

const readJson = (relative) =>
	JSON.parse(readFileSync(new URL(relative, import.meta.url), "utf8"));

const gpuiConfig = readJson("../apps/desktop-gpui/tauri.conf.json");

test("targets map to their packaging platform and main binary", () => {
	assert.equal(targetPlatform("aarch64-apple-darwin"), "darwin");
	assert.equal(targetPlatform("x86_64-pc-windows-msvc"), "win32");
	assert.equal(targetPlatform("x86_64-unknown-linux-gnu"), "linux");
	assert.equal(targetPlatform("wasm32-unknown-unknown"), null);
	assert.equal(mainBinaryName("x86_64-pc-windows-msvc"), "CosmoxynLoom.exe");
	assert.equal(mainBinaryName("aarch64-apple-darwin"), "CosmoxynLoom");
	assert.equal(
		mainBinaryName("aarch64-apple-darwin"),
		gpuiConfig.mainBinaryName,
	);
	assert.equal(
		mainBinaryName("x86_64-pc-windows-msvc"),
		`${gpuiConfig.mainBinaryName}.exe`,
	);
	assert.equal(
		gpuiBinaryPath("x86_64-pc-windows-msvc"),
		path.join(
			gpuiDirectory,
			"target/x86_64-pc-windows-msvc/release/cap-gpui.exe",
		),
	);
});

test("the GPUI app has the Cosmoxyn Loom identity and no updater", () => {
	assert.equal(gpuiConfig.productName, "Cosmoxyn Loom");
	assert.equal(gpuiConfig.mainBinaryName, "CosmoxynLoom");
	assert.equal(gpuiConfig.identifier, "com.cosmoxyn.loom");
	assert.equal(gpuiConfig.plugins.updater, undefined);
	assert.deepEqual(gpuiConfig.plugins["deep-link"], {
		desktop: { schemes: ["cosmoxyn-loom"] },
	});
	assert.equal(gpuiConfig.bundle.createUpdaterArtifacts, false);
	assert.equal(gpuiConfig.bundle.fileAssociations, undefined);
	assert.doesNotMatch(gpuiConfig.bundle.longDescription, /^Cap\b/);
	const raw = readFileSync(
		new URL("../apps/desktop-gpui/tauri.conf.json", import.meta.url),
		"utf8",
	);
	assert.ok(!raw.includes("crabnebula"));
	assert.ok(!raw.includes("so.cap.desktop"));
	assert.ok(!raw.includes("cap-desktop"));
});

test("macOS permission prompts and document types name Cosmoxyn Loom", () => {
	const plist = readFileSync(path.join(gpuiDirectory, "Info.plist"), "utf8");
	assert.match(plist, /Cosmoxyn Loom uses your camera/);
	assert.match(plist, /Cosmoxyn Loom uses your microphone/);
	assert.match(plist, /Cosmoxyn Loom captures your screen/);
	assert.match(plist, /<string>Cosmoxyn Loom Recording<\/string>/);
	assert.match(
		plist,
		/<key>LSHandlerRank<\/key>\s*<string>Alternate<\/string>/,
	);
	assert.doesNotMatch(plist, /\bCap (uses|captures|Recording)\b/);
	for (const [served, source] of Object.entries(
		gpuiConfig.bundle.macOS.files,
	)) {
		assert.match(served, /^Resources\/[\w-]+\.lproj\/InfoPlist\.strings$/);
		const strings = readFileSync(path.join(gpuiDirectory, source), "utf8");
		const lines = strings.split("\n").filter(Boolean);
		assert.equal(lines.length, 3, source);
		for (const line of lines) {
			assert.match(
				line,
				/^NS\w+UsageDescription = "Cosmoxyn Loom.*";$/,
				source,
			);
			assert.doesNotMatch(line, /\bCap\b/, source);
		}
	}
});

test("every committed file the GPUI bundle references exists", () => {
	const files = [
		...gpuiConfig.bundle.icon,
		gpuiConfig.bundle.macOS.entitlements,
		gpuiConfig.bundle.macOS.dmg.background,
		gpuiConfig.bundle.windows.nsis.headerImage,
		gpuiConfig.bundle.windows.nsis.sidebarImage,
		gpuiConfig.bundle.windows.nsis.installerIcon,
		gpuiConfig.bundle.windows.nsis.installerHooks,
		"Info.plist",
	];
	for (const file of files) {
		assert.ok(existsSync(path.join(gpuiDirectory, file)), file);
	}
	for (const source of Object.keys(gpuiConfig.bundle.resources)) {
		assert.ok(
			existsSync(path.join(gpuiDirectory, path.dirname(source))),
			source,
		);
	}
	for (const binary of gpuiConfig.bundle.externalBin) {
		assert.ok(
			existsSync(path.join(gpuiDirectory, path.dirname(binary))),
			binary,
		);
	}
});

test("the GPUI bundle ships one CLI sidecar instead of two identical copies", () => {
	const names = gpuiConfig.bundle.externalBin.map((binary) =>
		path.basename(binary),
	);
	assert.deepEqual(names, ["cap-muxer", "cap-cli"]);
	assert.equal(gpuiConfig.bundle.windows.webviewInstallMode.type, "skip");
	assert.ok(
		!Object.values(gpuiConfig.bundle.resources).some((destination) =>
			destination.includes("rive"),
		),
	);
});

test("the Windows installer compresses with a window large enough to span both binaries", () => {
	assert.equal(gpuiConfig.bundle.windows.nsis.compression, "lzma");
	const hooks = readFileSync(
		path.join(gpuiDirectory, gpuiConfig.bundle.windows.nsis.installerHooks),
		"utf8",
	);
	const directives = hooks
		.split(/\r?\n/)
		.filter((line) => line.trim() && !line.trim().startsWith(";"));
	assert.equal(directives[0], "SetCompressorDictSize 128");
	assert.ok(
		directives.indexOf("SetCompressorDictSize 128") <
			directives.findIndex((line) => line.startsWith("!macro")),
	);
});

test("the Windows installer ends idle MCP servers but never a CLI recording", () => {
	const hooks = readFileSync(
		path.join(gpuiDirectory, gpuiConfig.bundle.windows.nsis.installerHooks),
		"utf8",
	);
	const macro = (name) =>
		hooks.match(
			new RegExp(`!macro ${name}\\r?\\n([\\s\\S]*?)!macroend`),
		)?.[1] ?? "";
	for (const hook of ["NSIS_HOOK_PREINSTALL", "NSIS_HOOK_PREUNINSTALL"]) {
		assert.match(macro(hook), /!insertmacro EndCapMcpServers/, hook);
	}
	assert.match(
		macro("NSIS_HOOK_PREINSTALL"),
		/CheckIfAppIsRunning "cap-gpui\.exe"/,
	);
	assert.doesNotMatch(hooks, /CheckIfAppIsRunning "cap-cli\.exe"/);
	const end = macro("EndCapMcpServers");
	assert.match(end, /\$\$_\.ExecutablePath -eq \$\$cli/);
	assert.match(end, /-match '\\smcp\\s\+serve\(\\s\|\$\$\)'/);
	assert.match(end, /Join-Path \$\$env:CAP_INSTALL_DIR 'cap-cli\.exe'/);
	const lines = end
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter(Boolean);
	assert.equal(lines[0], "Push $0");
	assert.deepEqual(lines.slice(-2), ["Pop $0", "Pop $0"]);
	assert.equal(lines.filter((line) => line.startsWith("Push ")).length, 1);
});

test("platform resources point at the shared native dependencies", () => {
	assert.deepEqual(gpuiPlatformConfig("darwin"), {
		bundle: {
			resources: {
				"../../target/native-deps/onnxruntime/lib/libonnxruntime.dylib":
					"onnxruntime/lib/libonnxruntime.dylib",
			},
		},
	});
	const windows = gpuiPlatformConfig("win32").bundle.resources;
	assert.equal(windows["../../target/ffmpeg/bin/*.dll"], "./");
	assert.equal(windows["../../target/native-deps/onnxruntime/lib/*.dll"], "./");
	assert.equal(gpuiPlatformConfig("linux"), null);
});

test("tauri bundle runs against the GPUI crate with its pinned toolchain", () => {
	assert.deepEqual(bundleArguments("x86_64-unknown-linux-gnu", ["--verbose"]), [
		"tauri",
		"bundle",
		"--target",
		"x86_64-unknown-linux-gnu",
		"--verbose",
	]);
	const environment = bundleEnvironment({ PATH: "/bin" });
	assert.equal(environment.PATH, "/bin");
	assert.equal(environment.TAURI_APP_PATH, gpuiDirectory);
	assert.match(environment.RUSTUP_TOOLCHAIN, /^\d+\.\d+\.\d+$/);
});

test("signing builds can stop before bundling and rebundle without rebuilding", () => {
	assert.deepEqual(parseOptions(["--no-bundle"]), {
		skipBuild: false,
		noBundle: true,
		bundleArgs: [],
	});
	assert.deepEqual(parseOptions(["--skip-build", "--bundles", "nsis"]), {
		skipBuild: true,
		noBundle: false,
		bundleArgs: ["--bundles", "nsis"],
	});
});
