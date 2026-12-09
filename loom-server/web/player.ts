declare global {
	interface Window {
		onYouTubeIframeAPIReady?: () => void;
	}
}

export interface PlayerOptions {
	elementId: string;
	videoId: string;
	startAt: number | null;
	fallbackDurationSec: number;
	onReady: () => void;
	onError: (message: string) => void;
}

export interface PlayerHandle {
	getTime(): number;
	seek(sec: number): void;
	pause(): void;
	duration(): number;
	isPlaying(): boolean;
}

const PLAYING = 1;
const IFRAME_API_URL = "https://www.youtube.com/iframe_api";

const ERROR_MESSAGES: Record<number, string> = {
	100: "This video was removed from YouTube or is private.",
	101: "YouTube won't play this video here: the owner turned off embedding, or YouTube blocked it.",
	150: "YouTube won't play this video here: the owner turned off embedding, or YouTube blocked it.",
	153: "YouTube refused to load the player here. Reload the page; if it keeps happening, tell your admin.",
};

const GENERIC_ERROR = "YouTube can't play this video right now.";
export const LOAD_ERROR =
	"The YouTube player didn't load. Check your connection, then reload the page.";

export function playerErrorMessage(code: number): string {
	return ERROR_MESSAGES[code] ?? GENERIC_ERROR;
}

export function createPlayer(options: PlayerOptions): PlayerHandle {
	let player: YT.Player | null = null;
	let ready = false;
	let pendingSeek: number | null = null;

	window.onYouTubeIframeAPIReady = () => {
		player = new YT.Player(options.elementId, {
			videoId: options.videoId,
			width: "100%",
			height: "100%",
			playerVars: {
				playsinline: 1,
				rel: 0,
				start: options.startAt ?? 0,
				origin: location.origin,
			},
			events: {
				onReady: () => {
					ready = true;
					if (pendingSeek !== null) {
						const sec = pendingSeek;
						pendingSeek = null;
						player?.seekTo(sec, true);
						player?.playVideo();
					}
					options.onReady();
				},
				onError: (event) => options.onError(playerErrorMessage(event.data)),
			},
		});
	};

	const script = document.createElement("script");
	script.src = IFRAME_API_URL;
	script.async = true;
	script.addEventListener("error", () => options.onError(LOAD_ERROR));
	document.head.append(script);

	return {
		getTime() {
			if (!ready || player === null) return options.startAt ?? 0;
			return Math.floor(player.getCurrentTime());
		},
		seek(sec) {
			if (!ready || player === null) {
				pendingSeek = sec;
				return;
			}
			player.seekTo(sec, true);
			player.playVideo();
		},
		pause() {
			if (ready && player !== null) player.pauseVideo();
		},
		duration() {
			const fromPlayer = ready && player !== null ? player.getDuration() : 0;
			return fromPlayer > 0 ? fromPlayer : options.fallbackDurationSec;
		},
		isPlaying() {
			return ready && player !== null && player.getPlayerState() === PLAYING;
		},
	};
}
