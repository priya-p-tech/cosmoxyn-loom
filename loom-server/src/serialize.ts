import type { ObjectId } from "mongodb";
import { safePictureUrl } from "./auth/picture.js";
import type { CommentDoc, TranscriptSegment, UserDoc, VideoDoc } from "./db.js";

export interface UserJson {
	id: string;
	email: string;
	name: string | null;
	pictureUrl: string | null;
}

export function toUserJson(user: UserDoc): UserJson {
	return {
		id: user._id.toHexString(),
		email: user.email,
		name: user.name,
		pictureUrl: safePictureUrl(user.pictureUrl),
	};
}

function ownerJson(id: ObjectId, user: UserDoc | undefined): UserJson {
	return user === undefined
		? { id: id.toHexString(), email: "", name: null, pictureUrl: null }
		: toUserJson(user);
}

export type VideoSummaryDoc = Omit<
	VideoDoc,
	"transcript" | "transcriptSegments"
>;

export interface VideoJson {
	id: string;
	watchUrl: string;
	youtubeVideoId: string;
	title: string;
	durationSec: number;
	channelId: string | null;
	channelTitle: string | null;
	owner: UserJson;
	isOwner: boolean;
	hasTranscript: boolean;
	commentCount: number;
	recordedAt: string;
	createdAt: string;
	updatedAt: string;
}

export interface VideoDetailJson extends VideoJson {
	transcript: string | null;
	transcriptSegments: TranscriptSegment[] | null;
}

export interface VideoContext {
	publicBaseUrl: string;
	viewerId: ObjectId;
	owner: UserDoc | undefined;
}

export function watchUrl(publicBaseUrl: string, watchId: string): string {
	return `${publicBaseUrl}/v/${watchId}`;
}

export function toVideoJson(
	video: VideoSummaryDoc,
	{ publicBaseUrl, viewerId, owner }: VideoContext,
): VideoJson {
	return {
		id: video.watchId,
		watchUrl: watchUrl(publicBaseUrl, video.watchId),
		youtubeVideoId: video.youtubeVideoId,
		title: video.title,
		durationSec: video.durationSec,
		channelId: video.channelId,
		channelTitle: video.channelTitle,
		owner: ownerJson(video.ownerId, owner),
		isOwner: video.ownerId.equals(viewerId),
		hasTranscript: video.hasTranscript,
		commentCount: Math.max(0, video.commentCount),
		recordedAt: video.recordedAt.toISOString(),
		createdAt: video.createdAt.toISOString(),
		updatedAt: video.updatedAt.toISOString(),
	};
}

export function toVideoDetailJson(
	video: VideoDoc,
	context: VideoContext,
): VideoDetailJson {
	return {
		...toVideoJson(video, context),
		transcript: video.transcript,
		transcriptSegments: video.transcriptSegments,
	};
}

export interface CommentJson {
	id: string;
	videoId: string;
	parentId: string | null;
	timeSec: number | null;
	body: string;
	author: UserJson | null;
	isAuthor: boolean;
	createdAt: string;
	editedAt: string | null;
	deleted: boolean;
}

export function toCommentJson(
	comment: CommentDoc,
	watchId: string,
	viewerId: ObjectId,
	author: UserDoc | undefined,
): CommentJson {
	const deleted = comment.deletedAt !== null;
	return {
		id: comment._id.toHexString(),
		videoId: watchId,
		parentId: comment.parentId?.toHexString() ?? null,
		timeSec: comment.timeSec,
		body: deleted ? "" : comment.body,
		author: deleted ? null : ownerJson(comment.authorId, author),
		isAuthor: !deleted && comment.authorId.equals(viewerId),
		createdAt: comment.createdAt.toISOString(),
		editedAt: deleted ? null : (comment.editedAt?.toISOString() ?? null),
		deleted,
	};
}
