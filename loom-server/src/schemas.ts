import { z } from "zod";
import { codePointLength } from "./text.js";

export const BODY_LIMIT = 1_048_576;
export const VIDEO_BODY_LIMIT = 4 * BODY_LIMIT;
export const TITLE_MAX = 200;
export const TRANSCRIPT_MAX = 200_000;
export const SEGMENTS_MAX = 20_000;
export const SEGMENT_TEXT_MAX = 2_000;
export const DURATION_MAX_SEC = 43_200;
export const COMMENT_MAX = 2_000;
export const SEARCH_MAX = 100;
export const LIST_LIMIT_MAX = 50;

export const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{11}$/;
export const WATCH_ID_RE = /^[A-Za-z0-9_-]{16}$/;
export const OBJECT_ID_RE = /^[0-9a-f]{24}$/;
export const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9_-]{16,64}$/;

const YOUTUBE_WATCH_HOSTS = new Set([
	"www.youtube.com",
	"youtube.com",
	"m.youtube.com",
]);

export function youtubeIdFromLink(link: string): string | null {
	let url: URL;
	try {
		url = new URL(link);
	} catch {
		return null;
	}
	if (url.protocol !== "https:" || url.username !== "" || url.port !== "") {
		return null;
	}
	if (url.hostname === "youtu.be") {
		const id = url.pathname.slice(1);
		return YOUTUBE_ID_RE.test(id) ? id : null;
	}
	if (YOUTUBE_WATCH_HOSTS.has(url.hostname) && url.pathname === "/watch") {
		const id = url.searchParams.get("v");
		return id !== null && YOUTUBE_ID_RE.test(id) ? id : null;
	}
	return null;
}

const finiteNumber = (label: string) =>
	z.number({ error: `${label} must be a number` }).finite();

export const TitleSchema = z
	.string({ error: "Title must be text" })
	.refine((value) => codePointLength(value.trim()) >= 1, {
		error: "Title can't be empty",
	})
	.refine((value) => codePointLength(value) <= TITLE_MAX, {
		error: `Title can be at most ${TITLE_MAX} characters`,
	});

const optionalText = (label: string, max: number) =>
	z
		.string({ error: `${label} must be text` })
		.refine((value) => codePointLength(value) <= max, {
			error: `${label} can be at most ${max} characters`,
		})
		.nullish();

const SegmentSchema = z
	.object({
		startSec: finiteNumber("startSec").min(0).max(DURATION_MAX_SEC),
		endSec: finiteNumber("endSec").min(0).max(DURATION_MAX_SEC),
		text: z
			.string({ error: "Segment text must be text" })
			.refine((value) => codePointLength(value) <= SEGMENT_TEXT_MAX, {
				error: `A transcript line can be at most ${SEGMENT_TEXT_MAX} characters`,
			}),
	})
	.refine((segment) => segment.startSec <= segment.endSec, {
		error: "A transcript line must end after it starts",
	});

export const CreateVideoSchema = z
	.object({
		youtubeVideoId: z
			.string({ error: "youtubeVideoId must be text" })
			.regex(YOUTUBE_ID_RE, { error: "youtubeVideoId must be 11 characters" }),
		link: z
			.string({ error: "link must be text" })
			.refine((value) => youtubeIdFromLink(value) !== null, {
				error: "link must be a YouTube video link",
			}),
		title: TitleSchema,
		durationSec: finiteNumber("durationSec")
			.min(0, { error: "durationSec can't be negative" })
			.max(DURATION_MAX_SEC, {
				error: `durationSec can be at most ${DURATION_MAX_SEC}`,
			}),
		channelId: optionalText("channelId", 64),
		channelTitle: optionalText("channelTitle", 200),
		recordedAt: z
			.string({ error: "recordedAt must be an ISO-8601 time" })
			.refine(
				(value) =>
					/^\d{4}-\d{2}-\d{2}T/.test(value) && !Number.isNaN(Date.parse(value)),
				{ error: "recordedAt must be an ISO-8601 time" },
			)
			.nullish(),
		transcript: z
			.string({ error: "transcript must be text" })
			.refine((value) => codePointLength(value) <= TRANSCRIPT_MAX, {
				error: `The transcript can be at most ${TRANSCRIPT_MAX} characters`,
			})
			.nullish(),
		transcriptSegments: z
			.array(SegmentSchema, { error: "transcriptSegments must be a list" })
			.max(SEGMENTS_MAX, {
				error: `transcriptSegments can have at most ${SEGMENTS_MAX} lines`,
			})
			.nullish(),
	})
	.superRefine((body, ctx) => {
		if (youtubeIdFromLink(body.link) !== body.youtubeVideoId) {
			ctx.addIssue({
				code: "custom",
				path: ["link"],
				message: "link must point at youtubeVideoId",
			});
		}
		const hasTranscript =
			body.transcript !== undefined && body.transcript !== null;
		const hasSegments =
			body.transcriptSegments !== undefined && body.transcriptSegments !== null;
		if (hasTranscript && hasSegments) {
			ctx.addIssue({
				code: "custom",
				path: ["transcript"],
				message: "Send transcript or transcriptSegments, not both",
			});
		}
	});

export type CreateVideoBody = z.infer<typeof CreateVideoSchema>;

export const PatchVideoSchema = z.object(
	{ title: TitleSchema },
	{ error: "Send a JSON object" },
);

export const ListVideosQuerySchema = z.object({
	q: z
		.string({ error: "q must be a single value" })
		.transform((value) => value.trim())
		.refine((value) => codePointLength(value) <= SEARCH_MAX, {
			error: `Search can be at most ${SEARCH_MAX} characters`,
		})
		.optional(),
	owner: z.literal("me", { error: "owner can only be me" }).optional(),
	limit: z
		.string({ error: "limit must be a single value" })
		.regex(/^\d{1,3}$/, { error: `limit must be 1 to ${LIST_LIMIT_MAX}` })
		.transform(Number)
		.refine((value) => value >= 1 && value <= LIST_LIMIT_MAX, {
			error: `limit must be 1 to ${LIST_LIMIT_MAX}`,
		})
		.optional(),
	cursor: z.string({ error: "cursor must be a single value" }).optional(),
});

export const CommentBodySchema = z
	.string({ error: "The comment must be text" })
	.transform((value) => value.trim())
	.refine((value) => codePointLength(value) >= 1, {
		error: "The comment can't be empty",
	})
	.refine((value) => codePointLength(value) <= COMMENT_MAX, {
		error: `A comment can be at most ${COMMENT_MAX} characters`,
	});

export const CreateCommentSchema = z.object(
	{
		body: CommentBodySchema,
		timeSec: z
			.number({ error: "timeSec must be whole seconds" })
			.int({ error: "timeSec must be whole seconds" })
			.min(0, { error: "timeSec can't be negative" })
			.nullish(),
		parentId: z
			.string({ error: "parentId must be a comment ID" })
			.regex(OBJECT_ID_RE, { error: "parentId must be a comment ID" })
			.nullish(),
	},
	{ error: "Send a JSON object" },
);

export const PatchCommentSchema = z.object(
	{ body: CommentBodySchema },
	{ error: "Send a JSON object" },
);

const IsoString = z.iso.datetime();

export const UserJsonSchema = z.strictObject({
	id: z.string().regex(OBJECT_ID_RE),
	email: z.string(),
	name: z.string().nullable(),
	pictureUrl: z.string().nullable(),
});

export const VideoJsonSchema = z.strictObject({
	id: z.string().regex(WATCH_ID_RE),
	watchUrl: z.url(),
	youtubeVideoId: z.string().regex(YOUTUBE_ID_RE),
	title: z.string(),
	durationSec: z.number().int().nonnegative(),
	channelId: z.string().nullable(),
	channelTitle: z.string().nullable(),
	owner: UserJsonSchema,
	isOwner: z.boolean(),
	hasTranscript: z.boolean(),
	commentCount: z.number().int().nonnegative(),
	recordedAt: IsoString,
	createdAt: IsoString,
	updatedAt: IsoString,
});

export const TranscriptSegmentSchema = z.strictObject({
	startSec: z.number().nonnegative(),
	endSec: z.number().nonnegative(),
	text: z.string(),
});

export const VideoDetailJsonSchema = VideoJsonSchema.extend({
	transcript: z.string().nullable(),
	transcriptSegments: z.array(TranscriptSegmentSchema).nullable(),
});

export const VideoListSchema = z.strictObject({
	items: z.array(VideoJsonSchema),
	nextCursor: z.string().nullable(),
});

export const CommentJsonSchema = z.strictObject({
	id: z.string().regex(OBJECT_ID_RE),
	videoId: z.string().regex(WATCH_ID_RE),
	parentId: z.string().regex(OBJECT_ID_RE).nullable(),
	timeSec: z.number().int().nonnegative().nullable(),
	body: z.string(),
	author: UserJsonSchema.nullable(),
	isAuthor: z.boolean(),
	createdAt: IsoString,
	editedAt: IsoString.nullable(),
	deleted: z.boolean(),
});

export const CommentListSchema = z.strictObject({
	items: z.array(CommentJsonSchema),
});

export const ErrorSchema = z.strictObject({
	error: z.string().regex(/^[a-z_]+$/),
	message: z.string().optional(),
	field: z.string().optional(),
});

export const MeSchema = UserJsonSchema;

export const PlanSchema = z.strictObject({ upgraded: z.boolean() });

export const OrganizationsSchema = z.array(z.unknown()).length(0);

export const ProfileSchema = z.strictObject({
	name: z.string().nullable(),
	email: z.string(),
	imageUrl: z.string().nullable(),
});
