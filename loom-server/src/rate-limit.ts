import type { Clock } from "./clock.js";

export const RATE_LIMIT_MAX = 120;
export const RATE_LIMIT_WINDOW_MS = 60_000;

export type RateLimitResult =
	| { allowed: true }
	| { allowed: false; retryAfterSec: number };

export interface RateLimiter {
	hit(key: string): RateLimitResult;
	isLimited(key: string): boolean;
	sweep(): void;
	size(): number;
	stop(): void;
}

export interface RateLimiterOptions {
	max: number;
	windowMs: number;
	clock: Clock;
}

interface Bucket {
	count: number;
	resetAt: number;
}

export function createRateLimiter({
	max,
	windowMs,
	clock,
}: RateLimiterOptions): RateLimiter {
	const buckets = new Map<string, Bucket>();

	const sweep = () => {
		const now = clock.now().getTime();
		for (const [key, bucket] of buckets) {
			if (now >= bucket.resetAt) buckets.delete(key);
		}
	};

	const timer = setInterval(sweep, windowMs);
	timer.unref();

	return {
		hit(key) {
			const now = clock.now().getTime();
			let bucket = buckets.get(key);
			if (bucket === undefined || now >= bucket.resetAt) {
				bucket = { count: 0, resetAt: now + windowMs };
				buckets.set(key, bucket);
			}
			bucket.count += 1;
			if (bucket.count <= max) return { allowed: true };
			return {
				allowed: false,
				retryAfterSec: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)),
			};
		},
		isLimited(key) {
			const bucket = buckets.get(key);
			if (bucket === undefined) return false;
			return clock.now().getTime() < bucket.resetAt && bucket.count >= max;
		},
		sweep,
		size: () => buckets.size,
		stop: () => clearInterval(timer),
	};
}
