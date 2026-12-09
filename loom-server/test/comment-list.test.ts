import { ObjectId } from "mongodb";
import { describe, expect, it } from "vitest";
import { newestThreadsWindow } from "../src/comment-list.js";
import type { CommentDoc } from "../src/db.js";

const VIDEO = new ObjectId();
const AUTHOR = new ObjectId();
const START = Date.UTC(2026, 11, 10, 9, 0, 0);

function comment(
	label: number,
	overrides: Partial<CommentDoc> = {},
): CommentDoc {
	return {
		_id: new ObjectId(),
		videoId: VIDEO,
		authorId: AUTHOR,
		parentId: null,
		timeSec: label,
		body: `c${label}`,
		createdAt: new Date(START + label * 1000),
		editedAt: null,
		deletedAt: null,
		...overrides,
	};
}

function newestFirst(items: CommentDoc[]): CommentDoc[] {
	return [...items].sort(
		(a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
	);
}

function byId(items: CommentDoc[]): Map<string, CommentDoc> {
	return new Map(items.map((item) => [item._id.toHexString(), item]));
}

function bodies(items: CommentDoc[]): string[] {
	return items.map((item) => item.body);
}

describe("newestThreadsWindow", () => {
	it("returns everything, oldest first, when under the cap", () => {
		const items = [comment(1), comment(2), comment(3)];
		const result = newestThreadsWindow(newestFirst(items), byId([]), 10);
		expect(bodies(result)).toEqual(["c1", "c2", "c3"]);
	});

	it("keeps the newest comments when over the cap", () => {
		const items = [1, 2, 3, 4, 5].map((n) => comment(n));
		const result = newestThreadsWindow(newestFirst(items), byId([]), 3);
		expect(bodies(result)).toEqual(["c3", "c4", "c5"]);
	});

	it("brings an older live parent along with its reply", () => {
		const parent = comment(1);
		const items = [
			parent,
			comment(2),
			comment(3),
			comment(4, { parentId: parent._id, timeSec: null }),
		];
		const result = newestThreadsWindow(
			newestFirst(items.slice(1)),
			byId([parent]),
			3,
		);
		expect(bodies(result)).toEqual(["c1", "c3", "c4"]);
	});

	it("brings a deleted parent placeholder along with its reply", () => {
		const parent = comment(1, { deletedAt: new Date(START) });
		const reply = comment(5, { parentId: parent._id, timeSec: null });
		const result = newestThreadsWindow(
			newestFirst([comment(2), comment(3), comment(4), reply]),
			byId([parent]),
			3,
		);
		expect(bodies(result)).toEqual(["c1", "c4", "c5"]);
	});

	it("counts a parent once for several replies", () => {
		const parent = comment(1);
		const replies = [2, 3, 4].map((n) =>
			comment(n, { parentId: parent._id, timeSec: null }),
		);
		const result = newestThreadsWindow(newestFirst(replies), byId([parent]), 4);
		expect(bodies(result)).toEqual(["c1", "c2", "c3", "c4"]);
	});

	it("a parent already brought in by a reply costs nothing when its own turn comes", () => {
		const parent = comment(1);
		const items = [
			parent,
			comment(2, { parentId: parent._id, timeSec: null }),
			comment(3),
		];
		const result = newestThreadsWindow(newestFirst(items), byId([parent]), 3);
		expect(bodies(result)).toEqual(["c1", "c2", "c3"]);
	});

	it("never keeps a reply without its in-window parent, even at the break", () => {
		const parent = comment(1);
		const outside = comment(0, { deletedAt: new Date(START) });
		const items = [
			parent,
			comment(2, { parentId: outside._id, timeSec: null }),
			comment(3, { parentId: parent._id, timeSec: null }),
		];
		const result = newestThreadsWindow(
			newestFirst(items),
			byId([parent, outside]),
			3,
		);
		const ids = new Set(result.map((item) => item._id.toHexString()));
		for (const item of result) {
			if (item.parentId !== null) {
				expect(ids.has(item.parentId.toHexString())).toBe(true);
			}
		}
		expect(result.length).toBeLessThanOrEqual(3);
		expect(bodies(result)).toEqual(["c1", "c3"]);
	});

	it("stops at the first comment that does not fit, so the window has no gaps", () => {
		const parent = comment(1, { deletedAt: new Date(START) });
		const items = [
			comment(2),
			comment(3, { parentId: parent._id, timeSec: null }),
			comment(4),
		];
		const result = newestThreadsWindow(newestFirst(items), byId([parent]), 2);
		expect(bodies(result)).toEqual(["c4"]);
	});

	it("keeps a reply whose parent cannot be found", () => {
		const reply = comment(2, { parentId: new ObjectId(), timeSec: null });
		const result = newestThreadsWindow([reply], byId([]), 5);
		expect(bodies(result)).toEqual(["c2"]);
	});

	it("breaks createdAt ties by _id", () => {
		const at = new Date(START);
		const items = [
			comment(1, { createdAt: at }),
			comment(2, { createdAt: at }),
		];
		const result = newestThreadsWindow(items, byId([]), 5);
		const ids = result.map((item) => item._id.toHexString());
		expect(ids).toEqual([...ids].sort());
	});

	it("returns nothing for a cap of zero", () => {
		expect(newestThreadsWindow([comment(1)], byId([]), 0)).toEqual([]);
	});
});
