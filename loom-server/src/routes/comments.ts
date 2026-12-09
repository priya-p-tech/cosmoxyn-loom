import type { FastifyPluginAsync } from "fastify";
import { type Db, MongoServerError, ObjectId } from "mongodb";
import {
	authenticated,
	requireAuth,
	sameOriginGuard,
} from "../auth/principal.js";
import type { Clock } from "../clock.js";
import { listComments } from "../comment-list.js";
import type { Config } from "../config.js";
import { type CommentDoc, collections, type VideoDoc } from "../db.js";
import { ApiError } from "../errors.js";
import {
	CreateCommentSchema,
	DURATION_MAX_SEC,
	IDEMPOTENCY_KEY_RE,
	OBJECT_ID_RE,
	PatchCommentSchema,
	WATCH_ID_RE,
} from "../schemas.js";
import { toCommentJson } from "../serialize.js";

export interface CommentDeps {
	db: Db;
	config: Config;
	clock: Clock;
}

function notFound(): ApiError {
	return new ApiError(404, "not_found");
}

const KEY_REUSED_MESSAGE =
	"This Idempotency-Key was already used for a different comment";

function readIdempotencyKey(raw: string | string[] | undefined) {
	if (raw === undefined) return null;
	if (typeof raw !== "string" || !IDEMPOTENCY_KEY_RE.test(raw)) {
		throw new ApiError(
			400,
			"invalid_request",
			"Idempotency-Key must be 16 to 64 letters, digits, - or _",
		);
	}
	return raw;
}

function isDuplicateKey(error: unknown): boolean {
	return error instanceof MongoServerError && error.code === 11000;
}

function sameRequest(
	existing: CommentDoc,
	videoId: ObjectId,
	request: { body: string; timeSec: number | null; parentId: string | null },
): boolean {
	return (
		existing.deletedAt === null &&
		existing.videoId.equals(videoId) &&
		existing.body === request.body &&
		existing.timeSec === request.timeSec &&
		(existing.parentId?.toHexString() ?? null) === request.parentId
	);
}

function maxTimeSec(video: VideoDoc): number {
	return video.durationSec > 0 ? video.durationSec + 1 : DURATION_MAX_SEC;
}

export const commentRoutes: FastifyPluginAsync<CommentDeps> = async (
	app,
	{ db, config, clock },
) => {
	const c = collections(db);
	const requireSameOrigin = sameOriginGuard(config);
	const read = { preHandler: requireAuth };
	const write = { preHandler: [requireAuth, requireSameOrigin] };

	async function liveVideoByWatchId(id: string): Promise<VideoDoc> {
		if (!WATCH_ID_RE.test(id)) throw notFound();
		const video = await c.videos.findOne({ watchId: id, deletedAt: null });
		if (!video) throw notFound();
		return video;
	}

	async function liveComment(id: string) {
		if (!OBJECT_ID_RE.test(id)) throw notFound();
		const comment = await c.comments.findOne({
			_id: new ObjectId(id),
			deletedAt: null,
		});
		if (!comment) throw notFound();
		const video = await c.videos.findOne({
			_id: comment.videoId,
			deletedAt: null,
		});
		if (!video) throw notFound();
		return { comment, video };
	}

	app.get<{ Params: { id: string } }>(
		"/api/videos/:id/comments",
		read,
		async (request) => {
			const { user } = authenticated(request);
			const video = await liveVideoByWatchId(request.params.id);
			return { items: await listComments(db, video, user._id) };
		},
	);

	app.post<{ Params: { id: string } }>(
		"/api/videos/:id/comments",
		write,
		async (request, reply) => {
			const { user } = authenticated(request);
			const idempotencyKey = readIdempotencyKey(
				request.headers["idempotency-key"],
			);
			const video = await liveVideoByWatchId(request.params.id);
			const body = CreateCommentSchema.parse(request.body);
			const timeSec = body.timeSec ?? null;
			const parentId = body.parentId ?? null;
			const replay = async () => {
				if (idempotencyKey === null) return null;
				const existing = await c.comments.findOne({
					authorId: user._id,
					idempotencyKey,
				});
				if (existing === null) return null;
				if (
					!sameRequest(existing, video._id, {
						body: body.body,
						timeSec,
						parentId,
					})
				) {
					throw new ApiError(409, "conflict", KEY_REUSED_MESSAGE);
				}
				return reply
					.code(201)
					.send(toCommentJson(existing, video.watchId, user._id, user));
			};
			const replayed = await replay();
			if (replayed !== null) return replayed;
			if (timeSec !== null && timeSec > maxTimeSec(video)) {
				throw new ApiError(
					400,
					"invalid_request",
					"timeSec is past the end of the video",
					"timeSec",
				);
			}
			let parent: ObjectId | null = null;
			if (parentId !== null) {
				if (timeSec !== null) {
					throw new ApiError(
						400,
						"invalid_request",
						"Replies use their parent's time",
						"timeSec",
					);
				}
				const found = await c.comments.findOne({
					_id: new ObjectId(parentId),
					videoId: video._id,
					parentId: null,
					deletedAt: null,
				});
				if (!found) throw notFound();
				parent = found._id;
			}
			const comment: CommentDoc = {
				_id: new ObjectId(),
				videoId: video._id,
				authorId: user._id,
				parentId: parent,
				timeSec,
				body: body.body,
				createdAt: clock.now(),
				editedAt: null,
				deletedAt: null,
			};
			if (idempotencyKey !== null) comment.idempotencyKey = idempotencyKey;
			try {
				await c.comments.insertOne(comment);
			} catch (error) {
				if (idempotencyKey === null || !isDuplicateKey(error)) throw error;
				const raced = await replay();
				if (raced !== null) return raced;
				throw error;
			}
			await c.videos.updateOne(
				{ _id: video._id },
				{ $inc: { commentCount: 1 } },
			);
			return reply
				.code(201)
				.send(toCommentJson(comment, video.watchId, user._id, user));
		},
	);

	app.patch<{ Params: { id: string } }>(
		"/api/comments/:id",
		write,
		async (request) => {
			const { user } = authenticated(request);
			const { comment, video } = await liveComment(request.params.id);
			if (!comment.authorId.equals(user._id)) {
				throw new ApiError(403, "forbidden");
			}
			const { body } = PatchCommentSchema.parse(request.body);
			const updated = await c.comments.findOneAndUpdate(
				{ _id: comment._id, deletedAt: null },
				{ $set: { body, editedAt: clock.now() } },
				{ returnDocument: "after" },
			);
			if (!updated) throw notFound();
			return toCommentJson(updated, video.watchId, user._id, user);
		},
	);

	app.delete<{ Params: { id: string } }>(
		"/api/comments/:id",
		write,
		async (request, reply) => {
			const { user } = authenticated(request);
			const { comment, video } = await liveComment(request.params.id);
			if (!comment.authorId.equals(user._id)) {
				throw new ApiError(403, "forbidden");
			}
			const result = await c.comments.updateOne(
				{ _id: comment._id, deletedAt: null },
				{ $set: { deletedAt: clock.now() } },
			);
			if (result.modifiedCount === 0) throw notFound();
			await c.videos.updateOne(
				{ _id: video._id },
				{ $inc: { commentCount: -1 } },
			);
			return reply.code(204).send();
		},
	);
};
