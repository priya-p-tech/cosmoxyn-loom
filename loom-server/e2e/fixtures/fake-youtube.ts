import type { Page } from "@playwright/test";

export const YOUTUBE_HOSTS_RE =
	/^https?:\/\/([a-z0-9-]+\.)*(youtube\.com|ytimg\.com|googlevideo\.com|youtube-nocookie\.com)(\/|$)/;

export const FAKE_IFRAME_API_JS = `(function () {
	var calls = [];
	var state = { time: 0, duration: 0, playerState: -1, ready: false };
	var api = {
		calls: calls,
		state: state,
		player: null,
		setTime: function (s) { state.time = s; },
		setDuration: function (s) { state.duration = s; },
		setPlaying: function (playing) { state.playerState = playing ? 1 : 2; },
		fireError: function (code) {
			var p = api.player;
			if (p && p._events.onError) p._events.onError({ target: p, data: code });
		}
	};
	function record(name, args) {
		calls.push({ name: name, args: Array.prototype.slice.call(args) });
	}
	function Player(target, options) {
		var el = typeof target === "string" ? document.getElementById(target) : target;
		var fake = document.createElement("div");
		fake.setAttribute("data-testid", "fake-yt");
		fake.id = el.id;
		el.replaceWith(fake);
		this._events = options.events || {};
		var vars = options.playerVars || {};
		state.time = vars.start || 0;
		calls.push({ name: "constructor", args: [{ videoId: options.videoId, playerVars: vars }] });
		api.player = this;
		var self = this;
		setTimeout(function () {
			state.ready = true;
			if (self._events.onReady) self._events.onReady({ target: self });
		}, 0);
	}
	Player.prototype.getCurrentTime = function () { return state.time; };
	Player.prototype.seekTo = function (s) { record("seekTo", arguments); state.time = s; };
	Player.prototype.playVideo = function () { record("playVideo", arguments); state.playerState = 1; };
	Player.prototype.pauseVideo = function () { record("pauseVideo", arguments); state.playerState = 2; };
	Player.prototype.getDuration = function () { return state.duration; };
	Player.prototype.getPlayerState = function () { return state.playerState; };
	window.YT = {
		Player: Player,
		PlayerState: { UNSTARTED: -1, ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 }
	};
	window.__fakeYT = api;
	if (typeof window.onYouTubeIframeAPIReady === "function") window.onYouTubeIframeAPIReady();
})();
`;

export async function routeFakeYouTube(page: Page) {
	await page.route(YOUTUBE_HOSTS_RE, (route) => {
		if (
			route.request().url().startsWith("https://www.youtube.com/iframe_api")
		) {
			return route.fulfill({
				status: 200,
				contentType: "text/javascript",
				body: FAKE_IFRAME_API_JS,
			});
		}
		return route.abort();
	});
}

export interface FakeCall {
	name: string;
	args: unknown[];
}

export async function fakeCalls(page: Page): Promise<FakeCall[]> {
	return page.evaluate(
		() =>
			(window as unknown as { __fakeYT: { calls: FakeCall[] } }).__fakeYT.calls,
	);
}

export async function waitForFakePlayer(page: Page) {
	await page.waitForFunction(
		() =>
			(window as unknown as { __fakeYT?: { state: { ready: boolean } } })
				.__fakeYT?.state.ready === true,
	);
}

export async function fakeYT(page: Page, action: string, value: number) {
	await page.evaluate(
		([name, arg]) => {
			const api = (
				window as unknown as {
					__fakeYT: Record<string, (value: number) => void>;
				}
			).__fakeYT;
			api[name as string]?.(arg as number);
		},
		[action, value] as const,
	);
}
