import { describe, expect, it } from "vitest";
import { formatRelative, formatTime } from "./format.js";

describe("formatTime (WP-14, GAPS G09)", () => {
	it.each([
		[0, 600, "0:00"],
		[59, 600, "0:59"],
		[134, 600, "2:14"],
		[599, 600, "9:59"],
		[3599, 3599, "59:59"],
		[0, 3725, "0:00:00"],
		[134, 3725, "0:02:14"],
		[3600, 3725, "1:00:00"],
		[3725, 3725, "1:02:05"],
		[3600, 0, "1:00:00"],
		[134, 0, "2:14"],
	])("formats %d s of a %d s video as %s", (sec, duration, expected) => {
		expect(formatTime(sec, duration)).toBe(expected);
	});

	it("floors fractions and clamps negatives and NaN to zero", () => {
		expect(formatTime(134.9, 600)).toBe("2:14");
		expect(formatTime(-5, 600)).toBe("0:00");
		expect(formatTime(Number.NaN, 600)).toBe("0:00");
	});
});

describe("formatRelative", () => {
	const now = new Date("2026-12-10T12:00:00.000Z");

	it.each([
		["2026-12-10T11:59:30.000Z", "now"],
		["2026-12-10T11:58:00.000Z", "2 minutes ago"],
		["2026-12-10T09:00:00.000Z", "3 hours ago"],
		["2026-12-08T12:00:00.000Z", "2 days ago"],
		["2026-10-10T12:00:00.000Z", "2 months ago"],
		["2024-12-10T12:00:00.000Z", "2 years ago"],
	])("describes %s as %s", (iso, expected) => {
		expect(formatRelative(iso, now, "en")).toBe(expected);
	});
});
