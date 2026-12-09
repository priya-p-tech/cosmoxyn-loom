import { createHash } from "node:crypto";
import {
	closeSync,
	openSync,
	readFileSync,
	statSync,
	writeSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateRawSync } from "node:zlib";

export const repoRoot = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	"..",
);
export const DEFAULT_REPO = "priya-p-tech/cosmoxyn-loom";
export const PRODUCT_NAME = "Cosmoxyn Loom";
export const FILE_PREFIX = "Cosmoxyn-Loom";
export const DESKTOP_MANIFEST = "apps/desktop-gpui/Cargo.toml";
export const CLI_MANIFEST = "apps/cli/Cargo.toml";
export const ROOT_LOCKFILE = "Cargo.lock";
export const DESKTOP_LOCKFILE = "apps/desktop-gpui/Cargo.lock";
export const DESKTOP_PACKAGE = "cap-desktop-gpui";
export const CLI_PACKAGE = "cap";

const VERSION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const TAG_PATTERN = /^loom-v((0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*))$/;

export const RELEASE_FILE_KEYS = [
	"macAppleSiliconDmg",
	"macIntelDmg",
	"windowsSetup",
	"macAppleSiliconZip",
	"macIntelZip",
	"windowsZip",
	"allPlatformsZip",
	"checksums",
];

export function isVersion(version) {
	return typeof version === "string" && VERSION_PATTERN.test(version);
}

export function assertVersion(version) {
	if (!isVersion(version))
		throw new Error(
			`Invalid version "${version}": use MAJOR.MINOR.PATCH, e.g. 1.2.0`,
		);
	return version;
}

export function versionFromTag(tag) {
	const match = typeof tag === "string" ? TAG_PATTERN.exec(tag) : null;
	if (!match)
		throw new Error(
			`Tag "${tag}" must look like loom-v1.2.0 (no prefix other than loom-v, no suffix)`,
		);
	return match[1];
}

export function tagForVersion(version) {
	return `loom-v${assertVersion(version)}`;
}

export function compareVersions(a, b) {
	const left = assertVersion(a).split(".").map(Number);
	const right = assertVersion(b).split(".").map(Number);
	for (let index = 0; index < 3; index += 1) {
		if (left[index] !== right[index])
			return left[index] < right[index] ? -1 : 1;
	}
	return 0;
}

export function releaseTitle(version) {
	return `${PRODUCT_NAME} ${assertVersion(version)}`;
}

export function releaseFiles(version) {
	const base = `${FILE_PREFIX}-${assertVersion(version)}`;
	return {
		macAppleSiliconDmg: `${base}-mac-apple-silicon.dmg`,
		macIntelDmg: `${base}-mac-intel.dmg`,
		windowsSetup: `${base}-windows-x64-setup.exe`,
		macAppleSiliconZip: `${base}-mac-apple-silicon.zip`,
		macIntelZip: `${base}-mac-intel.zip`,
		windowsZip: `${base}-windows-x64.zip`,
		allPlatformsZip: `${base}-all-platforms.zip`,
		checksums: "SHA256SUMS.txt",
	};
}

export function releaseFileList(version) {
	const files = releaseFiles(version);
	return RELEASE_FILE_KEYS.map((key) => files[key]);
}

function packageSection(source) {
	const start = source.search(/^\[package\][ \t]*$/m);
	if (start === -1) throw new Error("No [package] section found");
	const next = source.slice(start + 1).search(/^\[/m);
	const end = next === -1 ? source.length : start + 1 + next;
	return { start, end, section: source.slice(start, end) };
}

export function packageVersion(source) {
	const { section } = packageSection(source);
	const match = /^version\s*=\s*"([^"]+)"[ \t]*$/m.exec(section);
	if (!match) throw new Error("No version in the [package] section");
	return match[1];
}

export function replacePackageVersion(source, version) {
	assertVersion(version);
	const { start, end, section } = packageSection(source);
	const next = section.replace(
		/^version\s*=\s*"[^"]+"[ \t]*$/m,
		`version = "${version}"`,
	);
	if (next === section && !section.includes(`version = "${version}"`))
		throw new Error("No version in the [package] section");
	return source.slice(0, start) + next + source.slice(end);
}

function lockfileEntryPattern(name) {
	const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	return new RegExp(
		`(\\[\\[package\\]\\]\\nname = "${escaped}"\\nversion = ")([^"]+)(")`,
	);
}

export function lockfilePackageVersion(source, name) {
	const match = lockfileEntryPattern(name).exec(source.replace(/\r\n/g, "\n"));
	return match ? match[2] : null;
}

export function replaceLockfilePackageVersion(source, name, version) {
	assertVersion(version);
	const pattern = lockfileEntryPattern(name);
	if (!pattern.test(source))
		throw new Error(`Package "${name}" not found in the lockfile`);
	return source.replace(pattern, `$1${version}$3`);
}

export function desktopManifestVersion(root = repoRoot) {
	return packageVersion(
		readFileSync(path.join(root, DESKTOP_MANIFEST), "utf8"),
	);
}

export function parseArgs(args, { flags = [], values = [] } = {}) {
	const positional = [];
	const options = {};
	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index];
		if (!arg.startsWith("--")) {
			positional.push(arg);
			continue;
		}
		const equals = arg.indexOf("=");
		if (equals !== -1) {
			options[arg.slice(2, equals)] = arg.slice(equals + 1);
			continue;
		}
		const name = arg.slice(2);
		const next = args[index + 1];
		if (flags.includes(name)) {
			options[name] = true;
		} else if (next !== undefined && !next.startsWith("--")) {
			options[name] = next;
			index += 1;
		} else if (values.includes(name)) {
			throw new Error(`--${name} needs a value`);
		} else {
			options[name] = true;
		}
	}
	return { positional, options };
}

export function requireOptions(options, names) {
	const missing = names.filter(
		(name) => typeof options[name] !== "string" || options[name] === "",
	);
	if (missing.length > 0)
		throw new Error(
			`Missing ${missing.map((name) => `--${name} <value>`).join(", ")}`,
		);
}

export function sha256File(file) {
	return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function dosDateTime(date) {
	const year = Math.max(date.getFullYear(), 1980);
	return {
		time:
			(date.getHours() << 11) |
			(date.getMinutes() << 5) |
			Math.floor(date.getSeconds() / 2),
		date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
	};
}

const ZIP_LIMIT = 0xffffffff;

export function writeZip(zipPath, entries) {
	const seen = new Set();
	for (const entry of entries) {
		const parts = entry.name.split("/");
		if (
			entry.name.startsWith("/") ||
			entry.name.includes("\\") ||
			parts.some((part) => part === ".." || part === "" || part === ".")
		)
			throw new Error(`Unsafe zip entry name "${entry.name}"`);
		if (seen.has(entry.name))
			throw new Error(`Duplicate zip entry "${entry.name}"`);
		seen.add(entry.name);
	}
	if (entries.length > 0xffff) throw new Error("Too many zip entries");
	const fd = openSync(zipPath, "w");
	const central = [];
	let offset = 0;
	const write = (buffer) => {
		writeSync(fd, buffer);
		offset += buffer.length;
	};
	try {
		for (const entry of entries) {
			const data = readFileSync(entry.path);
			const deflated = deflateRawSync(data, { level: 9 });
			const useDeflate = deflated.length < data.length;
			const body = useDeflate ? deflated : data;
			if (data.length >= ZIP_LIMIT || offset + body.length >= ZIP_LIMIT)
				throw new Error(`Zip would exceed 4 GB at "${entry.name}"`);
			const name = Buffer.from(entry.name, "utf8");
			const checksum = crc32(data);
			const stamp = dosDateTime(statSync(entry.path).mtime);
			const method = useDeflate ? 8 : 0;
			const header = Buffer.alloc(30);
			header.writeUInt32LE(0x04034b50, 0);
			header.writeUInt16LE(20, 4);
			header.writeUInt16LE(0x0800, 6);
			header.writeUInt16LE(method, 8);
			header.writeUInt16LE(stamp.time, 10);
			header.writeUInt16LE(stamp.date, 12);
			header.writeUInt32LE(checksum, 14);
			header.writeUInt32LE(body.length, 18);
			header.writeUInt32LE(data.length, 22);
			header.writeUInt16LE(name.length, 26);
			header.writeUInt16LE(0, 28);
			const localOffset = offset;
			write(header);
			write(name);
			write(body);
			const record = Buffer.alloc(46);
			record.writeUInt32LE(0x02014b50, 0);
			record.writeUInt16LE((3 << 8) | 20, 4);
			record.writeUInt16LE(20, 6);
			record.writeUInt16LE(0x0800, 8);
			record.writeUInt16LE(method, 10);
			record.writeUInt16LE(stamp.time, 12);
			record.writeUInt16LE(stamp.date, 14);
			record.writeUInt32LE(checksum, 16);
			record.writeUInt32LE(body.length, 20);
			record.writeUInt32LE(data.length, 24);
			record.writeUInt16LE(name.length, 28);
			record.writeUInt32LE(((0o100644 << 16) >>> 0) >>> 0, 38);
			record.writeUInt32LE(localOffset, 42);
			central.push(record, name);
		}
		const centralStart = offset;
		for (const buffer of central) write(buffer);
		const end = Buffer.alloc(22);
		end.writeUInt32LE(0x06054b50, 0);
		end.writeUInt16LE(entries.length, 8);
		end.writeUInt16LE(entries.length, 10);
		end.writeUInt32LE(offset - centralStart, 12);
		end.writeUInt32LE(centralStart, 16);
		write(end);
	} finally {
		closeSync(fd);
	}
}

export function readZipEntries(zipPath) {
	const raw = readFileSync(zipPath);
	let endOffset = -1;
	for (let index = raw.length - 22; index >= 0; index -= 1) {
		if (raw.readUInt32LE(index) === 0x06054b50) {
			endOffset = index;
			break;
		}
	}
	if (endOffset === -1) throw new Error(`${zipPath} is not a zip file`);
	const count = raw.readUInt16LE(endOffset + 10);
	let cursor = raw.readUInt32LE(endOffset + 16);
	const entries = [];
	for (let index = 0; index < count; index += 1) {
		if (raw.readUInt32LE(cursor) !== 0x02014b50)
			throw new Error(`${zipPath} has a broken central directory`);
		const method = raw.readUInt16LE(cursor + 10);
		const compressedSize = raw.readUInt32LE(cursor + 20);
		const size = raw.readUInt32LE(cursor + 24);
		const nameLength = raw.readUInt16LE(cursor + 28);
		const extraLength = raw.readUInt16LE(cursor + 30);
		const commentLength = raw.readUInt16LE(cursor + 32);
		const localOffset = raw.readUInt32LE(cursor + 42);
		const name = raw
			.subarray(cursor + 46, cursor + 46 + nameLength)
			.toString("utf8");
		const localNameLength = raw.readUInt16LE(localOffset + 26);
		const localExtraLength = raw.readUInt16LE(localOffset + 28);
		entries.push({
			name,
			method,
			compressedSize,
			size,
			dataOffset: localOffset + 30 + localNameLength + localExtraLength,
		});
		cursor += 46 + nameLength + extraLength + commentLength;
	}
	return entries;
}

export function isMain(metaUrl) {
	return (
		Boolean(process.argv[1]) &&
		path.resolve(process.argv[1]) === fileURLToPath(metaUrl)
	);
}

export async function runMain(main) {
	try {
		const code = await main(process.argv.slice(2));
		process.exitCode = typeof code === "number" ? code : 0;
	} catch (error) {
		console.error(`error: ${error instanceof Error ? error.message : error}`);
		process.exitCode = 1;
	}
}
