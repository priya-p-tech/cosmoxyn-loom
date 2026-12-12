import { type Db, type Filter, ObjectId } from "mongodb";
import type { Config } from "./config.js";
import { collections, type UserDoc, type VideoDoc } from "./db.js";
import { ApiError } from "./errors.js";
import { LIST_LIMIT_MAX } from "./schemas.js";
import { sha256Hex } from "./security/crypto.js";
import { decodeCursor, encodeCursor } from "./security/cursor.js";
import {
	toVideoJson,
	type VideoJson,
	type VideoSummaryDoc,
} from "./serialize.js";
import { escapeRegex } from "./text.js";

const SEARCH_MAX_TIME_MS = 1500;

export interface VideoListQuery {
	q?: string | undefined;
	owner?: "me" | undefined;
	limit?: number | undefined;
	cursor?: string | undefined;
}

export interface VideoList {
	items: VideoJson[];
	nextCursor: string | null;
}

function listFingerprint(q: string, ownerId: string | null, limit: number) {
	return sha256Hex(JSON.stringify([q, ownerId, limit])).slice(0, 16);
}

export async function listVideos(
	db: Db,
	config: Pick<Config, "publicBaseUrl" | "stateSigningSecret">,
	viewer: UserDoc,
	query: VideoListQuery,
): Promise<VideoList> {
	const c = collections(db);
	const q = query.q ?? "";
	const mine = query.owner === "me";
	const limit = query.limit ?? LIST_LIMIT_MAX;
	const fingerprint = listFingerprint(
		q,
		mine ? viewer._id.toHexString() : null,
		limit,
	);

	const filter: Filter<VideoDoc> = { deletedAt: null };
	const and: Filter<VideoDoc>[] = [];
	if (mine) filter.ownerId = viewer._id;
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
	const ownerIds = [
		...new Map(
			page.map((video) => [video.ownerId.toHexString(), video.ownerId]),
		).values(),
	];
	const owners = new Map<string, UserDoc>(
		(await c.users.find({ _id: { $in: ownerIds } }).toArray()).map((user) => [
			user._id.toHexString(),
			user,
		]),
	);
	return {
		items: page.map((video) =>
			toVideoJson(video, {
				publicBaseUrl: config.publicBaseUrl,
				viewerId: viewer._id,
				owner: owners.get(video.ownerId.toHexString()),
			}),
		),
		nextCursor,
	};
}
