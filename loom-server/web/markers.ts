import type { CommentJson } from "./comments.js";
import { h } from "./dom.js";

export interface MarkerGroup {
	timeSec: number;
	count: number;
}

export function markerGroups(items: CommentJson[]): MarkerGroup[] {
	const counts = new Map<number, number>();
	for (const item of items) {
		if (item.parentId !== null || item.deleted || item.timeSec === null) {
			continue;
		}
		counts.set(item.timeSec, (counts.get(item.timeSec) ?? 0) + 1);
	}
	return [...counts.entries()]
		.sort((a, b) => a[0] - b[0])
		.map(([timeSec, count]) => ({ timeSec, count }));
}

export function markerPercent(timeSec: number, durationSec: number): number {
	if (!(durationSec > 0)) return 0;
	return Math.min(100, (timeSec / durationSec) * 100);
}

export function markerLabel(group: MarkerGroup, time: string): string {
	return group.count === 1
		? `1 comment at ${time}`
		: `${group.count} comments at ${time}`;
}

export function renderMarkers(
	container: HTMLElement,
	items: CommentJson[],
	durationSec: number,
	format: (sec: number) => string,
	onSelect: (timeSec: number) => void,
) {
	const groups = markerGroups(items);
	container.replaceChildren(
		...groups.map((group) => {
			const time = format(group.timeSec);
			const marker = h("button", {
				type: "button",
				class: "marker",
				"data-testid": "marker",
				"data-time": group.timeSec,
				"aria-label": markerLabel(group, time),
				title: markerLabel(group, time),
			});
			marker.style.left = `${markerPercent(group.timeSec, durationSec)}%`;
			marker.addEventListener("click", () => onSelect(group.timeSec));
			return marker;
		}),
	);
}
