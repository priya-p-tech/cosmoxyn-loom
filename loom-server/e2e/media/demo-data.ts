import { type Db, ObjectId } from "mongodb";
import { SESSION_TTL_SEC } from "../../src/auth/sessions.js";
import { collections, type TranscriptSegment } from "../../src/db.js";
import { randomToken, sha256Hex } from "../../src/security/crypto.js";
import type { SlideSpec } from "./scenes.js";

export type PersonKey = "priya" | "arjun" | "sara";

export const PEOPLE: Record<PersonKey, { name: string; email: string }> = {
	priya: { name: "Priya Patel", email: "priya.patel@cosmoxyn.com" },
	arjun: { name: "Arjun Mehta", email: "arjun.mehta@cosmoxyn.com" },
	sara: { name: "Sara Khan", email: "sara.khan@cosmoxyn.com" },
};

export const VIEWER: PersonKey = "priya";
export const SEARCH_WORD = "offline";

export interface DemoComment {
	key: string;
	author: PersonKey;
	timeSec: number | null;
	body: string;
	replyTo?: string;
	agoMin: number;
}

export interface DemoVideo {
	key: string;
	owner: PersonKey;
	title: string;
	durationSec: number;
	agoMin: number;
	commentCount: number;
	youtubeVideoId: string;
	transcript: TranscriptSegment[] | null;
	frames: { at: number; slide: SlideSpec }[];
	comments?: DemoComment[];
}

const HOUR = 60;
const DAY = 24 * HOUR;

function lines(rows: [number, string][], durationSec: number) {
	return rows.map(([startSec, text], index) => ({
		startSec,
		endSec: rows[index + 1]?.[0] ?? durationSec,
		text,
	}));
}

const ROADMAP_SEC = 304;

export const HERO_TRANSCRIPT = lines(
	[
		[0, "Hi all, this is the Q4 roadmap walkthrough for Cosmoxyn Loom."],
		[
			12,
			"I'll cover three themes, the timeline, and what we need from each team.",
		],
		[26, "Theme one is reliability: a recording should never get lost."],
		[
			41,
			"We're adding resumable uploads, so a dropped connection picks up where it left off.",
		],
		[
			57,
			"Theme two is search. Team search already covers titles and transcripts.",
		],
		[72, "Next we want filters by owner and date, and better ranking."],
		[88, "Theme three is offline mode, the most requested item this quarter."],
		[
			104,
			"You record on a plane, and the upload starts the moment you're back online.",
		],
		[121, "Let's look at the timeline."],
		[130, "October is resumable uploads and the new upload queue."],
		[146, "November is search filters, plus the offline beta behind a flag."],
		[163, "December is polish, Windows performance and the 0.2 release."],
		[179, "Now the risks."],
		[
			186,
			"The YouTube upload quota is the big one; we've asked for a higher limit.",
		],
		[203, "The second risk is recordings over an hour on older Macs."],
		[219, "Sara's team is profiling memory use this week."],
		[236, "What I need from you: try the beta and comment right on the video."],
		[254, "Timestamps make feedback much faster to act on."],
		[270, "Questions go in the comments, and I'll reply by Friday."],
		[288, "Thanks, everyone. See you at the planning review."],
	],
	ROADMAP_SEC,
);

export const HERO_CLICK_LINE = 146;

const THEMES = [
	{ label: "Reliability", text: "Resumable uploads and a sturdier queue" },
	{ label: "Search", text: "Owner and date filters, better ranking" },
	{ label: "Offline mode", text: "Record anywhere, upload when back online" },
];

export const VIDEOS: DemoVideo[] = [
	{
		key: "onboarding",
		owner: "priya",
		title: "Onboarding: setting up YouTube sharing",
		durationSec: 252,
		agoMin: 2 * HOUR + 10,
		commentCount: 3,
		youtubeVideoId: "cxDemoOnb01",
		transcript: lines(
			[
				[0, "Welcome! This takes about two minutes."],
				[14, "Open Settings, then YouTube, and click Connect YouTube."],
				[38, "Pick your cosmoxyn.com account and allow upload access."],
				[61, "Every share goes to your own channel as Unlisted."],
			],
			252,
		),
		frames: [{ at: 0, slide: { kind: "app", variant: "youtube" } }],
	},
	{
		key: "design",
		owner: "priya",
		title: "Design review – watch page",
		durationSec: 408,
		agoMin: 1 * DAY + 3 * HOUR,
		commentCount: 7,
		youtubeVideoId: "cxDemoDes02",
		transcript: lines(
			[
				[0, "Let's walk through the watch page layout."],
				[22, "Markers sit under the player, one per comment time."],
				[51, "The transcript tab follows the video as it plays."],
			],
			408,
		),
		frames: [{ at: 0, slide: { kind: "wireframe" } }],
	},
	{
		key: "release",
		owner: "priya",
		title: "Release checklist for v0.1.0",
		durationSec: 185,
		agoMin: 3 * DAY + 5 * HOUR,
		commentCount: 2,
		youtubeVideoId: "cxDemoRel03",
		transcript: lines(
			[
				[0, "Here's the checklist before we tag the first release."],
				[30, "Installers for both Mac chips and Windows, then checksums."],
			],
			185,
		),
		frames: [
			{
				at: 0,
				slide: {
					kind: "list",
					eyebrow: "Release",
					title: "v0.1.0 checklist",
					items: [
						{ text: "Mac installers: Apple Silicon and Intel", done: true },
						{ text: "Windows x64 setup", done: true },
						{ text: "SHA256 checksums published", done: true },
						{ text: "Install guide screenshots", done: false },
						{ text: "Announce in #general", done: false },
					],
				},
			},
		],
	},
	{
		key: "bug",
		owner: "priya",
		title: "Bug repro: export stalls at 99%",
		durationSec: 112,
		agoMin: 5 * DAY + 2 * HOUR,
		commentCount: 4,
		youtubeVideoId: "cxDemoBug04",
		transcript: lines(
			[
				[0, "This is the export bug from yesterday."],
				[9, "I trim the clip, click Export, and it climbs to 99 percent."],
				[27, "Then it just sits there. The log shows the muxer waiting."],
			],
			112,
		),
		frames: [{ at: 0, slide: { kind: "app", variant: "export" } }],
	},
	{
		key: "roadmap",
		owner: "arjun",
		title: "Q4 roadmap walkthrough",
		durationSec: ROADMAP_SEC,
		agoMin: 5 * HOUR + 40,
		commentCount: 5,
		youtubeVideoId: "cxDemoQ4r05",
		transcript: HERO_TRANSCRIPT,
		frames: [
			{
				at: 0,
				slide: {
					kind: "title",
					eyebrow: "Product · Q4 planning",
					title: "Q4 roadmap",
					subtitle: "Reliability, search and offline mode",
				},
			},
			{
				at: 26,
				slide: {
					kind: "cards",
					title: "Three themes",
					cards: THEMES,
					active: 0,
				},
			},
			{
				at: 57,
				slide: {
					kind: "cards",
					title: "Three themes",
					cards: THEMES,
					active: 1,
				},
			},
			{
				at: 88,
				slide: {
					kind: "cards",
					title: "Three themes",
					cards: THEMES,
					active: 2,
				},
			},
			{ at: 121, slide: { kind: "timeline" } },
			{
				at: 179,
				slide: {
					kind: "list",
					eyebrow: "Risks",
					title: "What could slow us down",
					items: [
						{ text: "YouTube upload quota", done: false },
						{ text: "Hour-long recordings on older Macs", done: false },
						{ text: "Offline queue edge cases", done: false },
					],
					warn: true,
				},
			},
			{
				at: 236,
				slide: {
					kind: "title",
					eyebrow: "Next steps",
					title: "Try the beta",
					subtitle: "Comment right on the video: timestamps help",
				},
			},
		],
		comments: [
			{
				key: "c1",
				author: "sara",
				timeSec: 41,
				body: "Resumable uploads would have saved my 40-minute demo last week.",
				agoMin: 4 * HOUR + 50,
			},
			{
				key: "c1r",
				author: "arjun",
				timeSec: null,
				replyTo: "c1",
				body: "That's exactly the case we're testing against.",
				agoMin: 4 * HOUR + 20,
			},
			{
				key: "c2",
				author: "priya",
				timeSec: 60,
				body: "Could the owner filter work on Team videos too?",
				agoMin: 3 * HOUR + 5,
			},
			{
				key: "c2r",
				author: "arjun",
				timeSec: null,
				replyTo: "c2",
				body: "Yes, same filter bar on both tabs.",
				agoMin: 2 * HOUR + 45,
			},
			{
				key: "c3",
				author: "sara",
				timeSec: 186,
				body: "I can share the quota numbers from the pilot.",
				agoMin: 1 * HOUR + 15,
			},
		],
	},
	{
		key: "sync",
		owner: "arjun",
		title: "Sync engine deep dive",
		durationSec: 740,
		agoMin: 4 * DAY + 1 * HOUR,
		commentCount: 6,
		youtubeVideoId: "cxDemoSyn06",
		transcript: lines(
			[
				[0, "Today: how the upload queue works under the hood."],
				[40, "Each chunk is retried with backoff, so offline gaps are fine."],
				[95, "When the app restarts, the queue resumes from the last chunk."],
			],
			740,
		),
		frames: [{ at: 0, slide: { kind: "code" } }],
	},
	{
		key: "billing",
		owner: "sara",
		title: "Billing process walkthrough",
		durationSec: 435,
		agoMin: 2 * DAY + 4 * HOUR,
		commentCount: 4,
		youtubeVideoId: "cxDemoBil07",
		transcript: lines(
			[
				[0, "This is how we handle billing questions each month."],
				[25, "First, open the customer's account and check their plan."],
				[60, "Then compare the charges with the usage report."],
				[
					94,
					"For an invoice dispute, record your screen and link the exact moment in the ticket.",
				],
			],
			435,
		),
		frames: [
			{
				at: 0,
				slide: {
					kind: "list",
					eyebrow: "Finance",
					title: "Billing process",
					items: [
						{ text: "Check the customer's plan", done: true },
						{ text: "Compare charges with usage", done: true },
						{ text: "Record the disputed screen", done: false },
						{ text: "Link the moment in the ticket", done: false },
					],
				},
			},
		],
	},
	{
		key: "metrics",
		owner: "sara",
		title: "Weekly metrics: activation and retention",
		durationSec: 482,
		agoMin: 6 * DAY + 3 * HOUR,
		commentCount: 1,
		youtubeVideoId: "cxDemoMet08",
		transcript: lines(
			[
				[0, "Here are this week's numbers."],
				[18, "Activation is up after the new onboarding video."],
			],
			482,
		),
		frames: [{ at: 0, slide: { kind: "chart" } }],
	},
	{
		key: "sprint",
		owner: "priya",
		title: "Sprint 14 demo",
		durationSec: 552,
		agoMin: 8 * DAY + 2 * HOUR,
		commentCount: 5,
		youtubeVideoId: "cxDemoSpr09",
		transcript: lines(
			[
				[0, "Welcome to the sprint 14 demo."],
				[20, "First up, the new home page with My videos and Team videos."],
			],
			552,
		),
		frames: [
			{
				at: 0,
				slide: {
					kind: "title",
					eyebrow: "Sprint demo",
					title: "Sprint 14",
					subtitle: "Home page, upload queue and search",
				},
			},
		],
	},
	{
		key: "triage",
		owner: "priya",
		title: "How we triage bug reports",
		durationSec: 365,
		agoMin: 10 * DAY + 6 * HOUR,
		commentCount: 3,
		youtubeVideoId: "cxDemoTri10",
		transcript: lines(
			[
				[0, "This is how we triage incoming bug reports."],
				[25, "Always attach a recording and point to the exact second."],
			],
			365,
		),
		frames: [
			{
				at: 0,
				slide: {
					kind: "list",
					eyebrow: "Process",
					title: "Bug triage in four steps",
					items: [
						{ text: "Reproduce it on a recording", done: true },
						{ text: "Comment at the exact second", done: true },
						{ text: "Label the severity", done: true },
						{ text: "Assign an owner", done: false },
					],
				},
			},
		],
	},
	{
		key: "standup",
		owner: "priya",
		title: "Weekly product sync",
		durationSec: 1335,
		agoMin: 12 * DAY + 1 * HOUR,
		commentCount: 8,
		youtubeVideoId: "cxDemoSyc11",
		transcript: lines(
			[
				[0, "Morning everyone, here's the weekly product sync."],
				[30, "Three things shipped, two are in progress, one is blocked."],
			],
			1335,
		),
		frames: [
			{
				at: 0,
				slide: {
					kind: "cards",
					title: "This week",
					cards: [
						{ label: "Shipped", text: "Home page, team search, transcripts" },
						{ label: "In progress", text: "Upload queue and Windows polish" },
						{ label: "Blocked", text: "Quota increase from Google" },
					],
					active: 0,
				},
			},
		],
	},
	{
		key: "installer",
		owner: "priya",
		title: "Windows installer walkthrough",
		durationSec: 280,
		agoMin: 13 * DAY + 4 * HOUR,
		commentCount: 2,
		youtubeVideoId: "cxDemoWin12",
		transcript: lines(
			[
				[0, "Let's install Cosmoxyn Loom on a Windows laptop."],
				[18, "SmartScreen warns once. Click More info, then Run anyway."],
			],
			280,
		),
		frames: [
			{
				at: 0,
				slide: {
					kind: "title",
					eyebrow: "How-to",
					title: "Install on Windows",
					subtitle: "Setup, SmartScreen and first sign-in",
				},
			},
		],
	},
];

export const HERO_KEY = "roadmap";

const GENERIC_COMMENTS = [
	"Nice, this is much clearer than the doc.",
	"Can we add this to the onboarding checklist?",
	"Good catch here.",
	"I hit the same thing on Windows last week.",
	"Let's pick this up in Thursday's sync.",
	"Agreed.",
	"Could you share the link to the ticket?",
	"This part answers my question, thanks.",
	"Love it.",
];
export const TRANSCRIPT_ONLY_WORD = "invoice";

const EXTRA_TITLES = [
	"Customer interview notes: onboarding",
	"Refactor plan for the upload queue",
	"Accessibility pass on the home page",
	"Retro: sprint 13",
	"Pricing page copy review",
	"How to record a good bug report",
	"Support macros walkthrough",
	"Keyboard shortcuts tour",
	"Dark mode QA notes",
	"Sprint 13 demo",
	"Hiring loop: take-home review",
	"Mac permissions troubleshooting",
	"Transcript accuracy spot check",
	"Q3 metrics recap",
	"Sales deck walkthrough",
	"API key rotation how-to",
	"Release notes draft review",
	"Design tokens cleanup",
	"Office hours: Q&A",
	"Sprint 12 demo",
];

export const EXTRA_VIDEOS: DemoVideo[] = EXTRA_TITLES.map((title, index) => ({
	key: `extra${index}`,
	owner: "priya",
	title,
	durationSec: 150 + ((index * 97) % 600),
	agoMin: (15 + index * 2) * DAY + index * 37,
	commentCount: (index * 3) % 7,
	youtubeVideoId: `cxDemoX${String(index).padStart(4, "0")}`,
	transcript: null,
	frames: [
		{
			at: 0,
			slide: {
				kind: "title",
				eyebrow: index % 2 === 0 ? "Internal" : "Walkthrough",
				title: title.split(":")[0] ?? title,
				subtitle: "Recorded with Cosmoxyn Loom",
			},
		},
	],
}));

export interface SeededDemo {
	sessionToken: string;
	watchIds: Record<string, string>;
	userIds: Record<PersonKey, ObjectId>;
}

function genericComments(video: DemoVideo): DemoComment[] {
	const others = (Object.keys(PEOPLE) as PersonKey[]).filter(
		(person) => person !== video.owner,
	);
	return Array.from({ length: video.commentCount }, (_, index) => {
		const reply = index % 3 === 2;
		return {
			key: `g${index}`,
			author: reply ? video.owner : (others[index % others.length] ?? "sara"),
			timeSec: reply
				? null
				: Math.round(
						((index + 1) / (video.commentCount + 1)) * video.durationSec,
					),
			body: GENERIC_COMMENTS[index % GENERIC_COMMENTS.length] ?? "Agreed.",
			replyTo: reply ? `g${index - 1}` : undefined,
			agoMin: Math.max(1, video.agoMin - 30 - index * 20),
		};
	});
}

function minutesAgo(now: number, minutes: number): Date {
	return new Date(now - minutes * 60_000);
}

export async function seedDemo(
	db: Db,
	options: { manyOfMine?: boolean } = {},
): Promise<SeededDemo> {
	const c = collections(db);
	await Promise.all(
		Object.values(c).map((collection) => collection.deleteMany({})),
	);
	const now = Date.now();
	const userIds = {} as Record<PersonKey, ObjectId>;
	for (const [key, person] of Object.entries(PEOPLE) as [
		PersonKey,
		{ name: string; email: string },
	][]) {
		const _id = new ObjectId();
		userIds[key] = _id;
		await c.users.insertOne({
			_id,
			email: person.email,
			googleSub: `media-${sha256Hex(person.email).slice(0, 16)}`,
			name: person.name,
			pictureUrl: null,
			createdAt: minutesAgo(now, 30 * DAY),
			lastSeenAt: new Date(now),
			disabled: false,
		});
	}

	const sessionToken = randomToken(32);
	await c.webSessions.insertOne({
		_id: new ObjectId(),
		userId: userIds[VIEWER],
		tokenHash: sha256Hex(sessionToken),
		createdAt: new Date(now),
		expiresAt: new Date(now + SESSION_TTL_SEC * 1000),
		userAgent: null,
	});

	const watchIds: Record<string, string> = {};
	const videos = options.manyOfMine ? [...VIDEOS, ...EXTRA_VIDEOS] : VIDEOS;
	for (const video of videos) {
		const created = minutesAgo(now, video.agoMin);
		const _id = new ObjectId();
		const watchId = randomToken(12);
		watchIds[video.key] = watchId;
		const transcript = video.transcript?.map((line) => line.text).join("\n");
		await c.videos.insertOne({
			_id,
			watchId,
			ownerId: userIds[video.owner],
			youtubeVideoId: video.youtubeVideoId,
			link: `https://youtu.be/${video.youtubeVideoId}`,
			title: video.title,
			durationSec: video.durationSec,
			channelId: null,
			channelTitle: PEOPLE[video.owner].name,
			transcript: transcript ?? null,
			transcriptSegments: video.transcript,
			hasTranscript: transcript !== undefined,
			commentCount: video.commentCount,
			recordedAt: created,
			createdAt: created,
			updatedAt: created,
			deletedAt: null,
		});
		const commentIds: Record<string, ObjectId> = {};
		for (const comment of video.comments ?? genericComments(video)) {
			const id = new ObjectId();
			commentIds[comment.key] = id;
			await c.comments.insertOne({
				_id: id,
				videoId: _id,
				authorId: userIds[comment.author],
				parentId:
					comment.replyTo === undefined
						? null
						: (commentIds[comment.replyTo] ?? null),
				timeSec: comment.timeSec,
				body: comment.body,
				createdAt: minutesAgo(now, comment.agoMin),
				editedAt: null,
				deletedAt: null,
			});
		}
	}
	return { sessionToken, watchIds, userIds };
}

export async function seedReply(
	db: Db,
	userIds: Record<PersonKey, ObjectId>,
	parentBody: string,
	author: PersonKey,
	body: string,
) {
	const c = collections(db);
	const parent = await c.comments.findOne({ body: parentBody });
	if (parent === null) throw new Error(`no comment "${parentBody}"`);
	await c.comments.insertOne({
		_id: new ObjectId(),
		videoId: parent.videoId,
		authorId: userIds[author],
		parentId: parent._id,
		timeSec: null,
		body,
		createdAt: new Date(),
		editedAt: null,
		deletedAt: null,
	});
	await c.videos.updateOne(
		{ _id: parent.videoId },
		{ $inc: { commentCount: 1 } },
	);
}
