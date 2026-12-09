import { h } from "./dom.js";

export interface TranscriptSegment {
	startSec: number;
	endSec: number;
	text: string;
}

export interface TranscriptSource {
	transcript: string | null;
	transcriptSegments: TranscriptSegment[] | null;
}

export function activeSegmentIndex(
	segments: TranscriptSegment[],
	timeSec: number,
): number {
	let active = -1;
	for (let i = 0; i < segments.length; i++) {
		const segment = segments[i];
		if (segment === undefined || segment.startSec > timeSec) break;
		active = i;
	}
	return active;
}

export function renderTranscript(
	container: HTMLElement,
	source: TranscriptSource,
	format: (sec: number) => string,
	seek: (sec: number) => void,
) {
	const segments = source.transcriptSegments ?? [];
	if (segments.length > 0) {
		const buttons = segments.map((segment) => {
			const start = Math.floor(segment.startSec);
			const button = h(
				"button",
				{
					type: "button",
					class: "transcript-line",
					"data-testid": "transcript-line",
					"data-time": start,
				},
				h("span", { class: "time-chip is-static" }, format(start)),
				h("span", { class: "line-text" }, segment.text),
			);
			button.addEventListener("click", () => seek(start));
			return button;
		});
		container.replaceChildren(
			h(
				"ol",
				{ class: "transcript-lines" },
				...buttons.map((button) => h("li", {}, button)),
			),
		);
		let current = -1;
		return {
			highlight(timeSec: number) {
				const next = activeSegmentIndex(segments, timeSec);
				if (next === current) return;
				buttons[current]?.removeAttribute("aria-current");
				buttons[next]?.setAttribute("aria-current", "true");
				current = next;
			},
		};
	}
	const text = source.transcript?.trim() ?? "";
	if (text !== "") {
		container.replaceChildren(
			h(
				"div",
				{ class: "transcript-text" },
				...text
					.split(/\n+/)
					.filter((line) => line.trim() !== "")
					.map((line) => h("p", {}, line)),
			),
		);
	} else {
		container.replaceChildren(
			h(
				"p",
				{ class: "empty", "data-testid": "transcript-empty" },
				"No transcript for this video.",
			),
		);
	}
	return { highlight(_timeSec: number) {} };
}
