import type { FastifyPluginAsync } from "fastify";
import { type Db, type Filter, MongoServerError, ObjectId } from "mongodb";
import {
	authenticated,
	requireAuth,
	sameOriginGuard,
} from "../auth/principal.js";
import type { Clock } from "../clock.js";
import type { Config } from "../config.js";
import {
	collections,
	type TranscriptSegment,
	type UserDoc,
	type VideoDoc,
} from "../db.js";
import { ApiError } from "../errors.js";
import {
	type CreateVideoBody,
	CreateVideoSchema,
	LIST_LIMIT_MAX,
	ListVideosQuerySchema,
	PatchVideoSchema,
	TRANSCRIPT_MAX,
	VIDEO_BODY_LIMIT,
	WATCH_ID_RE,
} from "../schemas.js";
import { randomToken, sha256Hex } from "../security/crypto.js";
import { decodeCursor, encodeCursor } from "../security/cursor.js";
import {
	toVideoDetailJson,
	toVideoJson,
	type VideoSummaryDoc,
} from "../serialize.js";
import { codePointLength, escapeRegex } from "../text.js";

export interface VideoDeps {
	db: Db;
	config: Config;
	clock: Clock;
}

const SEARCH_MAX_TIME_MS = 1500;
const RECORDED_AT_MAX_SKEW_MS = 24 * 60 * 60 * 1000;
const WATCH_ID_ATTEMPTS = 3;
const CONFLICT_MESSAGE =
	"This YouTube video is already shared by another teammate.";

type VideoFields = Pick<
	VideoDoc,
	| "youtubeVideoId"
	| "link"
	| "title"
	| "durationSec"
	| "channelId"
	| "channelTitle"
	| "transcript"
	| "transcriptSegments"
	| "hasTranscript"
	| "recordedAt"
>;

function roundTime(value: number): number {
	return Math.round(value * 100) / 100;
}

function normalizeSegments(
	segments: TranscriptSegment[],
): TranscriptSegment[] | null {
	const kept = segments
		.map((segment) => ({
			startSec: roundTime(segment.startSec),
			endSec: roundTime(segment.endSec),
			text: segment.text.trim(),
		}))
		.filter((segment) => segment.text !== "")
		.sort((a, b) => a.startSec - b.startSec);
	return kept.length === 0 ? null : kept;
}

function invalid(field: string, message: string): ApiError {
	return new ApiError(400, "invalid_request", message, field);
}

function videoFields(body: CreateVideoBody, now: Date): VideoFields {
	let recordedAt = now;
	if (body.recordedAt !== undefined && body.recordedAt !== null) {
		recordedAt = new Date(body.recordedAt);
		if (recordedAt.getTime() > now.getTime() + RECORDED_AT_MAX_SKEW_MS) {
			throw invalid("recordedAt", "recordedAt can't be in the future");
		}
	}

	let transcript: string | null =
		body.transcript === undefined ||
		body.transcript === null ||
		body.transcript === ""
			? null
			: body.transcript;
	let transcriptSegments: TranscriptSegment[] | null = null;
	if (
		body.transcriptSegments !== undefined &&
		body.transcriptSegments !== null
	) {
		transcriptSegments = normalizeSegments(body.transcriptSegments);
		transcript =
			transcriptSegments === null
				? null
				: transcriptSegments.map((segment) => segment.text).join("\n");
		if (transcript !== null && codePointLength(transcript) > TRANSCRIPT_MAX) {
			throw invalid(
				"transcriptSegments",
				`The transcript can be at most ${TRANSCRIPT_MAX} characters`,
			);
		}
	}

	return {
		youtubeVideoId: body.youtubeVideoId,
		link: body.link,
		title: body.title,
		durationSec: Math.round(body.durationSec),
		channelId: body.channelId ?? null,
		channelTitle: body.channelTitle ?? null,
		transcript,
		transcriptSegments,
		hasTranscript: transcript !== null,
		recordedAt,
	};
}

function duplicateKeyField(error: unknown): string | null {
	if (!(error instanceof MongoServerError) || error.code !== 11000) return null;
	const pattern: unknown = error.keyPattern;
	if (typeof pattern !== "object" || pattern === null) return "unknown";
	if ("watchId" in pattern) return "watchId";
	if ("youtubeVideoId" in pattern) return "youtubeVideoId";
	return "unknown";
}

function listFingerprint(q: string, ownerId: string | null, limit: number) {
	return sha256Hex(JSON.stringify([q, ownerId, limit])).slice(0, 16);
}

function notFound(): ApiError {
	return new ApiError(404, "not_found");
}

function forbidden(): ApiError {
	return new ApiError(403, "forbidden");
}

export const videoRoutes: FastifyPluginAsync<VideoDeps> = async (
	app,
	{ db, config, clock },
) => {
	const c = collections(db);
	const requireSameOrigin = sameOriginGuard(config);
	const read = { preHandler: requireAuth };
	const write = { preHandler: [requireAuth, requireSameOrigin] };

	async function ownersById(ids: ObjectId[]) {
		const unique = [
			...new Map(ids.map((id) => [id.toHexString(), id])).values(),
		];
		const users = await c.users.find({ _id: { $in: unique } }).toArray();
		return new Map<string, UserDoc>(
			users.map((user) => [user._id.toHexString(), user]),
		);
	}

	async function ownerOf(video: VideoSummaryDoc) {
		return (await c.users.findOne({ _id: video.ownerId })) ?? undefined;
	}

	async function summaryJson(video: VideoSummaryDoc, viewerId: ObjectId) {
		return toVideoJson(video, {
			publicBaseUrl: config.publicBaseUrl,
			viewerId,
			owner: await ownerOf(video),
		});
	}

	async function liveVideo(id: string): Promise<VideoDoc> {
		if (!WATCH_ID_RE.test(id)) throw notFound();
		const video = await c.videos.findOne({ watchId: id, deletedAt: null });
		if (!video) throw notFound();
		return video;
	}

	async function resolveExisting(
		existing: VideoDoc,
		userId: ObjectId,
		fields: VideoFields,
	): Promise<VideoDoc> {
		if (!existing.ownerId.equals(userId)) {
			throw new ApiError(409, "conflict", CONFLICT_MESSAGE);
		}
		if (existing.deletedAt === null) return existing;
		const revived = await c.videos.findOneAndUpdate(
			{ _id: existing._id, ownerId: userId },
			{ $set: { ...fields, deletedAt: null, updatedAt: clock.now() } },
			{ returnDocument: "after" },
		);
		if (!revived) throw notFound();
		return revived;
	}

	app.post(
		"/api/videos",
		{ ...write, bodyLimit: VIDEO_BODY_LIMIT },
		async (request, reply) => {
			const { user } = authenticated(request);
			const body = CreateVideoSchema.parse(request.body);
			const now = clock.now();
			const fields = videoFields(body, now);

			for (let attempt = 1; attempt <= WATCH_ID_ATTEMPTS; attempt++) {
				const existing = await c.videos.findOne({
					youtubeVideoId: fields.youtubeVideoId,
				});
				if (existing) {
					const video = await resolveExisting(existing, user._id, fields);
					return reply.code(200).send(await summaryJson(video, user._id));
				}
				const doc: VideoDoc = {
					_id: new ObjectId(),
					watchId: randomToken(12),
					ownerId: user._id,
					...fields,
					commentCount: 0,
					createdAt: now,
					updatedAt: now,
					deletedAt: null,
				};
				try {
					await c.videos.insertOne(doc);
					return reply.code(201).send(
						toVideoJson(doc, {
							publicBaseUrl: config.publicBaseUrl,
							viewerId: user._id,
							owner: user,
						}),
					);
				} catch (error) {
					const field = duplicateKeyField(error);
					if (field !== "watchId" && field !== "youtubeVideoId") throw error;
				}
			}
			throw new Error("could not store the video after several attempts");
		},
	);

	app.get("/api/videos", read, async (request) => {
		const { user } = authenticated(request);
		const query = ListVideosQuerySchema.parse(request.query ?? {});
		const q = query.q ?? "";
		const mine = query.owner === "me";
		const limit = query.limit ?? LIST_LIMIT_MAX;
		const fingerprint = listFingerprint(
			q,
			mine ? user._id.toHexString() : null,
			limit,
		);

		const filter: Filter<VideoDoc> = { deletedAt: null };
		const and: Filter<VideoDoc>[] = [];
		if (mine) filter.ownerId = user._id;
		if (q !== "") {
			const pattern = escapeRegex(q);
			and.push({
				$or: [
					{ title: { $regex: pattern, $options: "i" } },
					{ transcript: { $regex: pattern, $options: "i" } },
				],
			});
		}
		if (query.cursor !== undefined) {
			const cursor = decodeCursor(
				config.stateSigningSecret,
				query.cursor,
				fingerprint,
			);
			if (cursor === null) throw new ApiError(400, "invalid_cursor");
			const at = new Date(cursor.t);
			and.push({
				$or: [
					{ createdAt: { $lt: at } },
					{ createdAt: at, _id: { $lt: new ObjectId(cursor.i) } },
				],
			});
		}
		if (and.length > 0) filter.$and = and;

		const rows: VideoSummaryDoc[] = await c.videos
			.find(filter, {
				projection: { transcript: 0, transcriptSegments: 0 },
			})
			.sort({ createdAt: -1, _id: -1 })
			.limit(limit + 1)
			.maxTimeMS(SEARCH_MAX_TIME_MS)
			.toArray();

		const page = rows.slice(0, limit);
		const last = page.at(-1);
		const nextCursor =
			rows.length > limit && last !== undefined
				? encodeCursor(config.stateSigningSecret, {
						t: last.createdAt.getTime(),
						i: last._id.toHexString(),
						f: fingerprint,
					})
				: null;
		const owners = await ownersById(page.map((video) => video.ownerId));
		return {
			items: page.map((video) =>
				toVideoJson(video, {
					publicBaseUrl: config.publicBaseUrl,
					viewerId: user._id,
					owner: owners.get(video.ownerId.toHexString()),
				}),
			),
			nextCursor,
		};
	});

	app.get<{ Params: { id: string } }>(
		"/api/videos/:id",
		read,
		async (request) => {
			const { user } = authenticated(request);
			const video = await liveVideo(request.params.id);
			return toVideoDetailJson(video, {
				publicBaseUrl: config.publicBaseUrl,
				viewerId: user._id,
				owner: await ownerOf(video),
			});
		},
	);

	app.patch<{ Params: { id: string } }>(
		"/api/videos/:id",
		write,
		async (request) => {
			const { user } = authenticated(request);
			const video = await liveVideo(request.params.id);
			if (!video.ownerId.equals(user._id)) throw forbidden();
			const { title } = PatchVideoSchema.parse(request.body);
			const updated = await c.videos.findOneAndUpdate(
				{ _id: video._id, deletedAt: null },
				{ $set: { title, updatedAt: clock.now() } },
				{ returnDocument: "after" },
			);
			if (!updated) throw notFound();
			return toVideoJson(updated, {
				publicBaseUrl: config.publicBaseUrl,
				viewerId: user._id,
				owner: user,
			});
		},
	);

	app.delete<{ Params: { id: string } }>(
		"/api/videos/:id",
		write,
		async (request, reply) => {
			const { user } = authenticated(request);
			const video = await liveVideo(request.params.id);
			if (!video.ownerId.equals(user._id)) throw forbidden();
			const now = clock.now();
			const result = await c.videos.updateOne(
				{ _id: video._id, deletedAt: null },
				{ $set: { deletedAt: now, updatedAt: now } },
			);
			if (result.modifiedCount === 0) throw notFound();
			return reply.code(204).send();
		},
	);
};
