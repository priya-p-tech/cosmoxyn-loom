import { readFileSync } from "node:fs";
import { type Db, MongoClient, ObjectId } from "mongodb";
import { hashApiKey, mintApiKey } from "../../src/auth/api-keys.js";
import { SESSION_TTL_SEC } from "../../src/auth/sessions.js";
import {
	collections,
	type TranscriptSegment,
	type VideoDoc,
} from "../../src/db.js";
import { randomToken, sha256Hex } from "../../src/security/crypto.js";
import { type E2EState, STATE_FILE } from "./server.js";

export type { E2EState };

let cachedState: E2EState | null = null;
let client: MongoClient | null = null;

export function e2eState(): E2EState {
	if (cachedState === null) {
		const path = process.env.LOOM_E2E_STATE ?? STATE_FILE;
		cachedState = JSON.parse(readFileSync(path, "utf8")) as E2EState;
	}
	return cachedState;
}

export async function db(): Promise<Db> {
	const state = e2eState();
	if (client === null) {
		client = new MongoClient(state.mongoUri, {
			serverSelectionTimeoutMS: 5_000,
		});
		await client.connect();
	}
	return client.db(state.db);
}

export async function closeSeed() {
	await client?.close();
	client = null;
}

export async function resetDb() {
	const c = collections(await db());
	await Promise.all([
		c.users.deleteMany({}),
		c.apiKeys.deleteMany({}),
		c.webSessions.deleteMany({}),
		c.oauthStates.deleteMany({}),
		c.videos.deleteMany({}),
		c.comments.deleteMany({}),
	]);
}

export interface SeededUser {
	id: string;
	_id: ObjectId;
	email: string;
	name: string | null;
}

export async function seedUser(options: {
	email: string;
	name?: string | null;
	disabled?: boolean;
}): Promise<SeededUser> {
	const c = collections(await db());
	const email = options.email.toLowerCase();
	const now = new Date();
	const user = await c.users.findOneAndUpdate(
		{ email },
		{
			$set: {
				name: options.name === undefined ? null : options.name,
				disabled: options.disabled ?? false,
				lastSeenAt: now,
			},
			$setOnInsert: {
				email,
				googleSub: `seed-${sha256Hex(email).slice(0, 16)}`,
				pictureUrl: null,
				createdAt: now,
			},
		},
		{ upsert: true, returnDocument: "after" },
	);
	if (user === null) throw new Error("seedUser failed");
	return { id: user._id.toHexString(), _id: user._id, email, name: user.name };
}

export async function seedApiKey(userId: string): Promise<string> {
	const raw = mintApiKey();
	await collections(await db()).apiKeys.insertOne({
		_id: new ObjectId(),
		userId: new ObjectId(userId),
		keyHash: hashApiKey(raw),
		deviceLabel: "desktop",
		createdAt: new Date(),
		lastUsedAt: null,
		revokedAt: null,
	});
	return raw;
}

export async function seedWebSession(
	userId: string,
	options: { expiresAt?: Date } = {},
): Promise<{ name: string; value: string }> {
	const token = randomToken(32);
	const now = new Date();
	await collections(await db()).webSessions.insertOne({
		_id: new ObjectId(),
		userId: new ObjectId(userId),
		tokenHash: sha256Hex(token),
		createdAt: now,
		expiresAt:
			options.expiresAt ?? new Date(now.getTime() + SESSION_TTL_SEC * 1000),
		userAgent: null,
	});
	return { name: "loom_session", value: token };
}

export async function deleteSessions(userId: string) {
	await collections(await db()).webSessions.deleteMany({
		userId: new ObjectId(userId),
	});
}

let youtubeCounter = 0;

export function uniqueYoutubeId(): string {
	youtubeCounter += 1;
	const stamp = `${Date.now().toString(36)}${youtubeCounter.toString(36)}`;
	return `y${stamp}xxxxxxxxxxx`.slice(0, 11).replace(/[^A-Za-z0-9_-]/g, "x");
}

export interface SeedVideoOptions {
	title?: string;
	durationSec?: number;
	youtubeVideoId?: string;
	transcript?: string | null;
	transcriptSegments?: TranscriptSegment[] | null;
	createdAt?: Date;
	deleted?: boolean;
}

export interface SeededVideo {
	id: string;
	_id: ObjectId;
	watchUrl: string;
	youtubeVideoId: string;
	title: string;
	durationSec: number;
}

export async function seedVideo(
	ownerId: string,
	options: SeedVideoOptions = {},
): Promise<SeededVideo> {
	const now = options.createdAt ?? new Date();
	const youtubeVideoId = options.youtubeVideoId ?? uniqueYoutubeId();
	const segments = options.transcriptSegments ?? null;
	const transcript =
		segments !== null
			? segments.map((segment) => segment.text).join("\n")
			: (options.transcript ?? null);
	const doc: VideoDoc = {
		_id: new ObjectId(),
		watchId: randomToken(12),
		ownerId: new ObjectId(ownerId),
		youtubeVideoId,
		link: `https://youtu.be/${youtubeVideoId}`,
		title: options.title ?? "Invoice flow walkthrough",
		durationSec: options.durationSec ?? 312,
		channelId: null,
		channelTitle: null,
		transcript,
		transcriptSegments: segments,
		hasTranscript: transcript !== null,
		commentCount: 0,
		recordedAt: now,
		createdAt: now,
		updatedAt: now,
		deletedAt: options.deleted ? now : null,
	};
	await collections(await db()).videos.insertOne(doc);
	return {
		id: doc.watchId,
		_id: doc._id,
		watchUrl: `${e2eState().baseUrl}/v/${doc.watchId}`,
		youtubeVideoId,
		title: doc.title,
		durationSec: doc.durationSec,
	};
}

export async function seedComment(
	videoWatchId: string,
	authorId: string,
	options: { body: string; timeSec?: number | null; parentId?: string | null },
): Promise<string> {
	const c = collections(await db());
	const video = await c.videos.findOne({ watchId: videoWatchId });
	if (video === null) throw new Error("seedComment: no such video");
	const id = new ObjectId();
	await c.comments.insertOne({
		_id: id,
		videoId: video._id,
		authorId: new ObjectId(authorId),
		parentId: options.parentId ? new ObjectId(options.parentId) : null,
		timeSec: options.timeSec === undefined ? null : options.timeSec,
		body: options.body,
		createdAt: new Date(),
		editedAt: null,
		deletedAt: null,
	});
	await c.videos.updateOne({ _id: video._id }, { $inc: { commentCount: 1 } });
	return id.toHexString();
}
