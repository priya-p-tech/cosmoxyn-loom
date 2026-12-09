import type { TestApp } from "./app.js";

const ID_ALPHABET =
	"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

let counter = 4096;

export function youtubeId(seed?: number): string {
	let n = seed ?? counter++;
	let id = "";
	for (let i = 0; i < 11; i++) {
		id = (ID_ALPHABET[n % 64] ?? "A") + id;
		n = Math.floor(n / 64);
	}
	return id;
}

export function videoBody(overrides: Record<string, unknown> = {}) {
	const id =
		typeof overrides.youtubeVideoId === "string"
			? overrides.youtubeVideoId
			: youtubeId();
	return {
		youtubeVideoId: id,
		link: `https://youtu.be/${id}`,
		title: "Invoice flow walkthrough",
		durationSec: 312,
		channelId: "UCxxxxxxxxxxxxxxxxxxxxxx",
		channelTitle: "Ana Rao",
		recordedAt: "2026-12-10T09:12:00.000Z",
		...overrides,
	};
}

export function bearer(key: string): Record<string, string> {
	return { authorization: `Bearer ${key}` };
}

export async function createVideo(
	t: TestApp,
	key: string,
	overrides: Record<string, unknown> = {},
) {
	const response = await t.app.inject({
		method: "POST",
		url: "/api/videos",
		headers: bearer(key),
		payload: videoBody(overrides),
	});
	if (response.statusCode !== 201 && response.statusCode !== 200) {
		throw new Error(`create video returned ${response.statusCode}`);
	}
	return response.json() as { id: string; watchUrl: string };
}
