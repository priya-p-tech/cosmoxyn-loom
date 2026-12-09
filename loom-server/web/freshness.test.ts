import { describe, expect, it } from "vitest";
import { createFreshness } from "./freshness.js";

describe("createFreshness (a poll never undoes a newer write)", () => {
	it("a snapshot stays fresh while nothing changes", () => {
		const freshness = createFreshness();
		const isFresh = freshness.snapshot();
		expect(isFresh()).toBe(true);
		expect(isFresh()).toBe(true);
	});

	it("a write that finishes after the poll started makes the poll stale", () => {
		const freshness = createFreshness();
		const poll = freshness.snapshot();
		freshness.touch();
		expect(poll()).toBe(false);
	});

	it("a poll started after the write is fresh", () => {
		const freshness = createFreshness();
		freshness.touch();
		const poll = freshness.snapshot();
		expect(poll()).toBe(true);
	});

	it("applying one poll makes an older in-flight poll stale", () => {
		const freshness = createFreshness();
		const older = freshness.snapshot();
		const newer = freshness.snapshot();
		expect(newer()).toBe(true);
		freshness.touch();
		expect(older()).toBe(false);
	});

	it("every touch counts, however many", () => {
		const freshness = createFreshness();
		const poll = freshness.snapshot();
		for (let i = 0; i < 3; i++) freshness.touch();
		expect(poll()).toBe(false);
		expect(freshness.snapshot()()).toBe(true);
	});
});
