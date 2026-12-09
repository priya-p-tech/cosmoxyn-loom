import type { FastifyPluginAsync } from "fastify";
import type { Db } from "mongodb";

export const HEALTH_PING_TIMEOUT_MS = 2000;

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
	app.get("/healthz", async (_request, reply) => {
		const ok = await pingWithin(db, HEALTH_PING_TIMEOUT_MS);
		return reply
			.code(ok ? 200 : 503)
			.header("cache-control", "no-store")
			.send({ ok });
	});
};
