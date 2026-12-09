import type { Db, ObjectId } from "mongodb";
import { type CommentDoc, collections, type VideoDoc } from "./db.js";
import { type CommentJson, toCommentJson } from "./serialize.js";

export const COMMENT_LIST_MAX = 2_000;

function compareComments(a: CommentDoc, b: CommentDoc): number {
	const byTime = a.createdAt.getTime() - b.createdAt.getTime();
	if (byTime !== 0) return byTime;
	return a._id.toHexString().localeCompare(b._id.toHexString());
}

export function newestThreadsWindow(
	newestFirst: CommentDoc[],
	parents: Map<string, CommentDoc>,
	max: number,
): CommentDoc[] {
	const kept = new Map<string, CommentDoc>();
	for (const comment of newestFirst) {
		const id = comment._id.toHexString();
		const parentKey = comment.parentId?.toHexString() ?? null;
		const parent = parentKey === null ? undefined : parents.get(parentKey);
		const needsParent =
			parent !== undefined && parentKey !== null && !kept.has(parentKey);
		const cost = (kept.has(id) ? 0 : 1) + (needsParent ? 1 : 0);
		if (kept.size + cost > max) break;
		kept.set(id, comment);
		if (needsParent && parentKey !== null) kept.set(parentKey, parent);
	}
	return [...kept.values()].sort(compareComments);
}

export async function listComments(
	db: Db,
	video: Pick<VideoDoc, "_id" | "watchId">,
	viewerId: ObjectId,
): Promise<CommentJson[]> {
	const c = collections(db);
	const live = await c.comments
		.find({ videoId: video._id, deletedAt: null })
		.sort({ createdAt: -1, _id: -1 })
		.limit(COMMENT_LIST_MAX)
		.toArray();
	const inWindow = new Set(live.map((comment) => comment._id.toHexString()));
	const parentIds = [
		...new Map(
			live
				.map((comment) => comment.parentId)
				.filter(
					(id): id is ObjectId =>
						id !== null && !inWindow.has(id.toHexString()),
				)
				.map((id) => [id.toHexString(), id]),
		).values(),
	];
	const parents =
		parentIds.length === 0
			? []
			: await c.comments
					.find({
						_id: { $in: parentIds },
						videoId: video._id,
						parentId: null,
					})
					.toArray();
	const topLevel = [
		...live.filter((comment) => comment.parentId === null),
		...parents,
	];
	const items = newestThreadsWindow(
		live,
		new Map(topLevel.map((parent) => [parent._id.toHexString(), parent])),
		COMMENT_LIST_MAX,
	);
	const authorIds = [
		...new Map(
			items
				.filter((comment) => comment.deletedAt === null)
				.map((comment) => [comment.authorId.toHexString(), comment.authorId]),
		).values(),
	];
	const users = await c.users.find({ _id: { $in: authorIds } }).toArray();
	const authors = new Map(users.map((user) => [user._id.toHexString(), user]));
	return items.map((comment) =>
		toCommentJson(
			comment,
			video.watchId,
			viewerId,
			authors.get(comment.authorId.toHexString()),
		),
	);
}
