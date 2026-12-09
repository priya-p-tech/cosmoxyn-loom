import { describe, expect, it } from "vitest";
import {
	type CommentJson,
	removeComment,
	threads,
	upsertComment,
} from "./comments.js";
import { markerGroups, markerLabel, markerPercent } from "./markers.js";
import { activeSegmentIndex } from "./transcript.js";

let seq = 0;

function comment(overrides: Partial<CommentJson> = {}): CommentJson {
	seq += 1;
	return {
		id: `c${String(seq).padStart(3, "0")}`,
		videoId: "Q2xk3_9aZtLm0PqR",
		parentId: null,
		timeSec: 10,
		body: "hi",
		author: {
			id: "u1",
			email: "ana@cosmoxyn.com",
			name: "Ana",
			pictureUrl: null,
		},
		isAuthor: true,
		createdAt: `2026-12-10T10:00:${String(seq % 60).padStart(2, "0")}.000Z`,
		editedAt: null,
		deleted: false,
		...overrides,
	};
}

describe("threads", () => {
	it("sorts top-level by time (general first), replies by creation", () => {
		const late = comment({ timeSec: 300 });
		const general = comment({ timeSec: null });
		const early = comment({ timeSec: 5 });
		const replyB = comment({
			parentId: late.id,
			timeSec: null,
			createdAt: "2026-12-10T11:00:02.000Z",
		});
		const replyA = comment({
			parentId: late.id,
			timeSec: null,
			createdAt: "2026-12-10T11:00:01.000Z",
		});
		const result = threads([late, replyB, general, early, replyA]);
		expect(result.map((t) => t.comment.id)).toEqual([
			general.id,
			early.id,
			late.id,
		]);
		expect(result[2]?.replies.map((r) => r.id)).toEqual([replyA.id, replyB.id]);
	});
});

describe("removeComment", () => {
	it("drops a comment without replies", () => {
		const a = comment();
		const b = comment();
		expect(removeComment([a, b], a.id)).toEqual([b]);
	});

	it("keeps a parent with replies as a deleted placeholder", () => {
		const parent = comment();
		const reply = comment({ parentId: parent.id, timeSec: null });
		const result = removeComment([parent, reply], parent.id);
		expect(result[0]).toMatchObject({
			id: parent.id,
			deleted: true,
			body: "",
			author: null,
			isAuthor: false,
		});
		expect(result[1]).toEqual(reply);
	});

	it("drops a placeholder parent once its last reply goes", () => {
		const parent = comment({ deleted: true, body: "", author: null });
		const reply = comment({ parentId: parent.id, timeSec: null });
		expect(removeComment([parent, reply], reply.id)).toEqual([]);
	});
});

describe("upsertComment", () => {
	it("replaces by id or appends", () => {
		const a = comment();
		const edited = { ...a, body: "changed" };
		expect(upsertComment([a], edited)).toEqual([edited]);
		const b = comment();
		expect(upsertComment([a], b)).toEqual([a, b]);
	});
});

describe("markers", () => {
	it("groups live top-level comments by second", () => {
		const items = [
			comment({ timeSec: 134 }),
			comment({ timeSec: 134 }),
			comment({ timeSec: 5 }),
			comment({ timeSec: null }),
			comment({ timeSec: 50, deleted: true }),
		];
		items.push(comment({ parentId: items[0]?.id ?? null, timeSec: null }));
		expect(markerGroups(items)).toEqual([
			{ timeSec: 5, count: 1 },
			{ timeSec: 134, count: 2 },
		]);
		expect(markerLabel({ timeSec: 134, count: 2 }, "2:14")).toBe(
			"2 comments at 2:14",
		);
		expect(markerLabel({ timeSec: 5, count: 1 }, "0:05")).toBe(
			"1 comment at 0:05",
		);
	});

	it("places markers by percent and clamps at 100", () => {
		expect(markerPercent(134, 312)).toBeCloseTo(42.95, 1);
		expect(markerPercent(3725, 3725)).toBe(100);
		expect(markerPercent(400, 312)).toBe(100);
		expect(markerPercent(10, 0)).toBe(0);
	});
});

describe("activeSegmentIndex", () => {
	const segments = [
		{ startSec: 0, endSec: 4, text: "a" },
		{ startSec: 4.5, endSec: 9, text: "b" },
		{ startSec: 12.4, endSec: 15, text: "c" },
	];

	it("picks the last line that has started", () => {
		expect(activeSegmentIndex(segments, 0)).toBe(0);
		expect(activeSegmentIndex(segments, 10)).toBe(1);
		expect(activeSegmentIndex(segments, 13)).toBe(2);
		expect(activeSegmentIndex([], 13)).toBe(-1);
	});
});
