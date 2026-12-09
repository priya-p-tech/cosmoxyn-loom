export interface Freshness {
	snapshot(): () => boolean;
	touch(): void;
}

export function createFreshness(): Freshness {
	let generation = 0;
	return {
		snapshot() {
			const at = generation;
			return () => at === generation;
		},
		touch() {
			generation += 1;
		},
	};
}
