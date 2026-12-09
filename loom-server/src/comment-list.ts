import type { Db, ObjectId } from "mongodb";
import { type CommentDoc, collections, type VideoDoc } from "./db.js";
import { type CommentJson, toCommentJson } from "./serialize.js";

export const COMMENT_LIST_MAX = 2_000;

function compareComments(a: CommentDoc, b: CommentDoc): number {
	const byTime = a.createdAt.getTime() - b.createdAt.getTime();
	if (byTime !== 0) return byTime;
	return a._id.toHexString().localeCompare(b._id.toHexString());
}

export async function listComments(
	db: Db,
	video: Pick<VideoDoc, "_id" | "watchId">,
	viewerId: ObjectId,
): Promise<CommentJson[]> {
	const c = collections(db);
	const live = await c.comments
		.find({ videoId: video._id, deletedAt: null })
		.sort({ createdAt: 1, _id: 1 })
		.limit(COMMENT_LIST_MAX)
		.toArray();
	const parentIds = live
		.map((comment) => comment.parentId)
		.filter((id): id is ObjectId => id !== null);
	const deletedParents =
		parentIds.length === 0
			? []
			: await c.comments
					.find({
						_id: { $in: parentIds },
						videoId: video._id,
						parentId: null,
						deletedAt: { $ne: null },
					})
					.toArray();
	const items = [...live, ...deletedParents]
		.sort(compareComments)
		.slice(0, COMMENT_LIST_MAX);
	const authorIds = [
		...new Map(
			live.map((comment) => [comment.authorId.toHexString(), comment.authorId]),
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
