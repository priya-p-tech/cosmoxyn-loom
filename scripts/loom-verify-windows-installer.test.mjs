import assert from "node:assert/strict";
import { test } from "node:test";
import {
	checkInstallerListing,
	REQUIRED_FILES,
	requiredFiles,
} from "./loom-verify-windows-installer.mjs";

function listing(paths) {
	return [
		"7-Zip 24.08 (x64)",
		"",
		"--",
		"Path = installer.exe",
		"Type = Nsis",
		"",
		"----------",
		...paths.flatMap((file) => [`Path = ${file}`, "Size = 10", ""]),
	].join("\r\n");
}

test("the main exe name comes from tauri.conf.json", () => {
	assert.equal(requiredFiles()[0], "CosmoxynLoom.exe");
	assert.ok(requiredFiles().includes("cap-cli.exe"));
	assert.ok(requiredFiles().includes("onnxruntime.dll"));
	assert.equal(requiredFiles().length, REQUIRED_FILES.length + 1);
});

test("a complete installer passes", () => {
	assert.deepEqual(
		checkInstallerListing(listing(requiredFiles()), "CosmoxynLoom"),
		[],
	);
});

test("missing and forbidden files are reported", () => {
	const files = requiredFiles().filter(
		(file) => file !== "cap-cli.exe" && file !== "dxil.dll",
	);
	const errors = checkInstallerListing(
		listing([...files, "cap-gpui.exe", "cap-exporter.exe"]),
		"CosmoxynLoom",
	);
	assert.deepEqual(errors, [
		"The installer is missing cap-cli.exe",
		"The installer is missing dxil.dll",
		"The installer must not contain cap-gpui.exe",
		"The installer must not contain cap-exporter.exe",
	]);
});

test("the old Cap.exe does not count as the main binary", () => {
	const files = requiredFiles().map((file) =>
		file === "CosmoxynLoom.exe" ? "Cap.exe" : file,
	);
	assert.deepEqual(checkInstallerListing(listing(files), "CosmoxynLoom"), [
		"The installer is missing CosmoxynLoom.exe",
	]);
});
