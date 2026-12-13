import assert from "node:assert/strict";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import {
	checkDraft,
	publishDraft,
	summaryTable,
} from "./loom-publish-draft.mjs";
import { releaseFileList } from "./loom-release-lib.mjs";

const scratch = mkdtempSync(path.join(tmpdir(), "loom-publish-draft-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

let distCount = 0;
function makeDist(version = "1.2.0") {
	distCount += 1;
	const dist = path.join(scratch, `dist-${distCount}`);
	mkdirSync(dist, { recursive: true });
	for (const name of releaseFileList(version))
		writeFileSync(path.join(dist, name), `data ${name}`);
	const notes = path.join(dist, "RELEASE_NOTES.md");
	writeFileSync(notes, "# Cosmoxyn Loom 1.2.0\n");
	return { dist, notes };
}

function assets(version = "1.2.0", size = 2_500_000) {
	return releaseFileList(version).map((name) => ({ name, size }));
}

function fakeGh(views) {
	const calls = [];
	const queue = [...views];
	const gh = (args) => {
		calls.push(args);
		if (args[0] === "release" && args[1] === "view") {
			const next = queue.shift();
			if (next === "missing")
				return { status: 1, stdout: "", stderr: "release not found" };
			return { status: 0, stdout: JSON.stringify(next), stderr: "" };
		}
		return { status: 0, stdout: "", stderr: "" };
	};
	return { gh, calls };
}

const finalView = {
	isDraft: true,
	name: "Cosmoxyn Loom 1.2.0",
	assets: assets(),
};

test("creates a new draft with all eight files", () => {
	const { dist, notes } = makeDist();
	const summary = path.join(scratch, "summary-create.md");
	const { gh, calls } = fakeGh(["missing", finalView]);
	publishDraft({
		tag: "loom-v1.2.0",
		version: "1.2.0",
		dist,
		notes,
		summary,
		gh,
	});
	const create = calls.find((args) => args[1] === "create");
	assert.deepEqual(create.slice(0, 10), [
		"release",
		"create",
		"loom-v1.2.0",
		"--draft",
		"--verify-tag",
		"--title",
		"Cosmoxyn Loom 1.2.0",
		"--notes-file",
		notes,
		path.join(dist, releaseFileList("1.2.0")[0]),
	]);
	assert.equal(create.length, 17);
	assert.ok(!calls.some((args) => args[1] === "upload"));
	const table = readFileSync(summary, "utf8");
	assert.match(table, /\| File \| Size \(MB\) \|/);
	assert.match(table, /\| Cosmoxyn-Loom-1\.2\.0-mac-intel\.dmg \| 2\.4 \|/);
});

test("refreshes an existing draft in place", () => {
	const { dist, notes } = makeDist();
	const { gh, calls } = fakeGh([
		{ isDraft: true, name: "old", assets: [] },
		finalView,
	]);
	publishDraft({
		tag: "loom-v1.2.0",
		version: "1.2.0",
		dist,
		notes,
		summary: path.join(scratch, "s2.md"),
		gh,
	});
	const upload = calls.find((args) => args[1] === "upload");
	assert.equal(upload.at(-1), "--clobber");
	const edit = calls.find((args) => args[1] === "edit");
	assert.deepEqual(edit, [
		"release",
		"edit",
		"loom-v1.2.0",
		"--title",
		"Cosmoxyn Loom 1.2.0",
		"--notes-file",
		notes,
		"--draft",
	]);
	assert.ok(!calls.some((args) => args[1] === "create"));
});

test("never touches a published release", () => {
	const { dist, notes } = makeDist();
	const { gh, calls } = fakeGh([{ isDraft: false, name: "x", assets: [] }]);
	assert.throws(
		() =>
			publishDraft({
				tag: "loom-v1.2.0",
				version: "1.2.0",
				dist,
				notes,
				summary: null,
				gh,
			}),
		/already published/,
	);
	assert.equal(calls.length, 1);
});

test("refuses to upload when a local file is missing", () => {
	const { dist, notes } = makeDist();
	rmSync(path.join(dist, "SHA256SUMS.txt"));
	const { gh, calls } = fakeGh(["missing"]);
	assert.throws(
		() =>
			publishDraft({
				tag: "loom-v1.2.0",
				version: "1.2.0",
				dist,
				notes,
				summary: null,
				gh,
			}),
		/SHA256SUMS\.txt/,
	);
	assert.equal(calls.length, 0);
});

test("the draft check wants exactly the eight files, non-empty, as a draft", () => {
	assert.deepEqual(checkDraft(finalView, "1.2.0"), []);
	const bad = {
		isDraft: false,
		name: "Cap 1.2.0",
		assets: [
			...assets()
				.slice(1)
				.map((asset, index) => (index === 0 ? { ...asset, size: 0 } : asset)),
			{ name: "Cap_0.6.3.dmg", size: 1 },
		],
	};
	assert.deepEqual(checkDraft(bad, "1.2.0"), [
		"The release is not a draft",
		'The release title is "Cap 1.2.0", expected "Cosmoxyn Loom 1.2.0"',
		"Missing asset Cosmoxyn-Loom-1.2.0-mac-apple-silicon.dmg",
		"Unexpected asset Cap_0.6.3.dmg",
		"Asset Cosmoxyn-Loom-1.2.0-mac-intel.dmg is empty",
	]);
});

test("the summary lists names and sizes", () => {
	assert.equal(
		summaryTable([{ name: "a.dmg", size: 1048576 * 3 }]),
		"| File | Size (MB) |\n| --- | --- |\n| a.dmg | 3.0 |\n",
	);
});

test("Mac-only draft uploads and checks only Mac assets", () => {
	const { dist, notes } = makeDist();
	const macAssets = releaseFileList("1.2.0", true).map((name) => ({
		name,
		size: 1,
	}));
	const { gh, calls } = fakeGh([
		"missing",
		{ ...finalView, assets: macAssets },
	]);
	publishDraft({
		tag: "loom-v1.2.0",
		version: "1.2.0",
		dist,
		notes,
		macOnly: true,
		gh,
	});
	const create = calls.find((args) => args[1] === "create");
	assert.equal(
		create.filter((arg) => arg.startsWith(dist)).length,
		macAssets.length + 1,
	);
	assert.deepEqual(
		checkDraft({ ...finalView, assets: macAssets }, "1.2.0", true),
		[],
	);
	assert.notDeepEqual(
		checkDraft({ ...finalView, assets: assets() }, "1.2.0", true),
		[],
	);
});
