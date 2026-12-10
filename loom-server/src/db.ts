import { type Db, MongoClient, type ObjectId } from "mongodb";
import { type Config, ConfigError } from "./config.js";
import { serializeError } from "./log.js";

export interface UserDoc {
	_id: ObjectId;
	email: string;
	googleSub: string;
	name: string | null;
	pictureUrl: string | null;
	createdAt: Date;
	lastSeenAt: Date;
	disabled: boolean;
}

export interface ApiKeyDoc {
	_id: ObjectId;
	userId: ObjectId;
	keyHash: string;
	deviceLabel: "desktop" | "web";
	createdAt: Date;
	lastUsedAt: Date | null;
	revokedAt: Date | null;
}

export interface WebSessionDoc {
	_id: ObjectId;
	userId: ObjectId;
	tokenHash: string;
	createdAt: Date;
	expiresAt: Date;
	userAgent: string | null;
}

export interface OAuthStateDoc {
	_id: string;
	kind: "desktop" | "web";
	codeVerifier?: string;
	createdAt: Date;
	expiresAt: Date;
}

export interface TranscriptSegment {
	startSec: number;
	endSec: number;
	text: string;
}

export interface VideoDoc {
	_id: ObjectId;
	watchId: string;
	ownerId: ObjectId;
	youtubeVideoId: string;
	link: string;
	title: string;
	durationSec: number;
	channelId: string | null;
	channelTitle: string | null;
	transcript: string | null;
	transcriptSegments: TranscriptSegment[] | null;
	hasTranscript: boolean;
	commentCount: number;
	recordedAt: Date;
	createdAt: Date;
	updatedAt: Date;
	deletedAt: Date | null;
}

export interface CommentDoc {
	_id: ObjectId;
	videoId: ObjectId;
	authorId: ObjectId;
	parentId: ObjectId | null;
	timeSec: number | null;
	body: string;
	createdAt: Date;
	editedAt: Date | null;
	deletedAt: Date | null;
	idempotencyKey?: string;
}

export interface Mongo {
	client: MongoClient;
	db: Db;
}

export interface MongoLog {
	info(message: string): void;
	warn(details: object, message: string): void;
}

export const MONGO_CLIENT_OPTIONS = {
	appName: "cosmoxyn-loom",
	serverSelectionTimeoutMS: 3000,
	connectTimeoutMS: 5000,
	maxPoolSize: 10,
} as const;

export const INDEX_RETRY_INTERVAL_MS = 10_000;

export function createMongo(
	config: Pick<Config, "mongodbUri" | "mongodbDb">,
): Mongo {
	let client: MongoClient;
	try {
		client = new MongoClient(config.mongodbUri, MONGO_CLIENT_OPTIONS);
	} catch {
		throw new ConfigError(
			"MONGODB_URI is not a valid MongoDB connection string",
			["MONGODB_URI"],
		);
	}
	return { client, db: client.db(config.mongodbDb) };
}

export function collections(db: Db) {
	return {
		users: db.collection<UserDoc>("users"),
		apiKeys: db.collection<ApiKeyDoc>("api_keys"),
		webSessions: db.collection<WebSessionDoc>("web_sessions"),
		oauthStates: db.collection<OAuthStateDoc>("oauth_states"),
		videos: db.collection<VideoDoc>("videos"),
		comments: db.collection<CommentDoc>("comments"),
	};
}

export async function ensureIndexes(db: Db): Promise<void> {
	const c = collections(db);
	await Promise.all([
		c.users.createIndexes([
			{ key: { email: 1 }, unique: true },
			{
				key: { googleSub: 1 },
				unique: true,
				partialFilterExpression: { googleSub: { $type: "string" } },
			},
		]),
		c.apiKeys.createIndexes([
			{ key: { keyHash: 1 }, unique: true },
			{ key: { userId: 1 } },
		]),
		c.webSessions.createIndexes([
			{ key: { tokenHash: 1 }, unique: true },
			{ key: { userId: 1 } },
			{ key: { expiresAt: 1 }, expireAfterSeconds: 0 },
		]),
		c.oauthStates.createIndexes([
			{ key: { expiresAt: 1 }, expireAfterSeconds: 0 },
		]),
		c.videos.createIndexes([
			{ key: { youtubeVideoId: 1 }, unique: true },
			{ key: { watchId: 1 }, unique: true },
			{ key: { deletedAt: 1, createdAt: -1, _id: -1 } },
			{ key: { ownerId: 1, deletedAt: 1, createdAt: -1, _id: -1 } },
		]),
		c.comments.createIndexes([
			{ key: { videoId: 1, createdAt: 1, _id: 1 } },
			{
				key: { authorId: 1, idempotencyKey: 1 },
				unique: true,
				partialFilterExpression: { idempotencyKey: { $type: "string" } },
			},
		]),
	]);
}

export interface MongoStartup {
	connectedAtBoot: boolean;
	ready: Promise<void>;
	stop(): Promise<void>;
}

async function connectAndIndex(mongo: Mongo): Promise<void> {
	await mongo.client.connect();
	await ensureIndexes(mongo.db);
}

export async function startMongo(
	mongo: Mongo,
	log: MongoLog,
	intervalMs = INDEX_RETRY_INTERVAL_MS,
): Promise<MongoStartup> {
	let stopped = false;
	let timer: NodeJS.Timeout | undefined;
	let attempt: Promise<void> = Promise.resolve();
	let resolveReady: () => void = () => {};
	const ready = new Promise<void>((resolve) => {
		resolveReady = resolve;
	});

	const tryOnce = async (): Promise<boolean> => {
		try {
			await connectAndIndex(mongo);
			log.info("mongo ready");
			resolveReady();
			return true;
		} catch (error) {
			log.warn({ err: serializeError(error) }, "mongo unavailable");
			return false;
		}
	};

	const schedule = () => {
		if (stopped) return;
		timer = setTimeout(() => {
			attempt = tryOnce().then((ok) => {
				if (!ok) schedule();
			});
		}, intervalMs);
		timer.unref();
	};

	const connectedAtBoot = await tryOnce();
	if (!connectedAtBoot) {
		log.warn({}, "mongo unavailable at boot");
		schedule();
	}

	return {
		connectedAtBoot,
		ready,
		async stop() {
			stopped = true;
			clearTimeout(timer);
			await attempt;
		},
	};
}
