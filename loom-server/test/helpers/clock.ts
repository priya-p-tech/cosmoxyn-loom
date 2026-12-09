import type { Clock } from "../../src/clock.js";

export class TestClock implements Clock {
	private current: number;

	constructor(start = Date.now()) {
		this.current = start;
	}

	now(): Date {
		return new Date(this.current);
	}

	advance(ms: number): void {
		this.current += ms;
	}
}
