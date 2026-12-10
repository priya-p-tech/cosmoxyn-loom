import type { FastifyPluginAsync } from "fastify";
import type { Db } from "mongodb";

export const HEALTH_PING_TIMEOUT_MS = 2000;
export const HEALTH_OK_CACHE_MS = 2000;

export async function pingWithin(db: Db, timeoutMs: number): Promise<boolean> {
	let timer: NodeJS.Timeout | undefined;
	const timeout = new Promise<boolean>((resolve) => {
		timer = setTimeout(() => resolve(false), timeoutMs);
	});
	const ping = db.command({ ping: 1 }).then(
		() => true,
		() => false,
	);
	try {
		return await Promise.race([ping, timeout]);
	} finally {
		clearTimeout(timer);
	}
}

export const healthRoutes: FastifyPluginAsync<{ db: Db }> = async (
	app,
	{ db },
) => {
	let inFlight: Promise<boolean> | null = null;
	let okUntil = 0;

	// /healthz skips auth and the rate limit (D11), so concurrent callers share
	// one ping and a success is reused briefly; a failure is never reused, so
	// recovery shows on the next request.
	async function healthy(): Promise<boolean> {
		if (performance.now() < okUntil) return true;
		if (inFlight === null) {
			inFlight = pingWithin(db, HEALTH_PING_TIMEOUT_MS).then((ok) => {
				if (ok) okUntil = performance.now() + HEALTH_OK_CACHE_MS;
				inFlight = null;
				return ok;
			});
		}
		return inFlight;
	}

	app.get("/healthz", async (_request, reply) => {
		const ok = await healthy();
		return reply
			.code(ok ? 200 : 503)
			.header("cache-control", "no-store")
			.send({ ok });
	});
};
