import type { FastifyPluginAsync } from "fastify";
import type { Db } from "mongodb";
import {
	apiKeyPrincipal,
	authenticated,
	requireApiKey,
	requireAuth,
} from "../auth/principal.js";
import type { Clock } from "../clock.js";
import { collections } from "../db.js";
import { ApiError } from "../errors.js";
import { toUserJson } from "../serialize.js";

export interface DesktopDeps {
	db: Db;
	clock: Clock;
}

export const desktopRoutes: FastifyPluginAsync<DesktopDeps> = async (
	app,
	{ db, clock },
) => {
	const keyOnly = { preHandler: requireApiKey };

	app.get("/api/desktop/plan", keyOnly, async () => ({ upgraded: true }));

	app.get("/api/desktop/organizations", keyOnly, async () => []);

	app.get("/api/desktop/user/profile", keyOnly, async (request) => {
		const { user } = apiKeyPrincipal(request);
		return { name: user.name, email: user.email, imageUrl: null };
	});

	app.get("/api/desktop/user/profile/image", keyOnly, async () => {
		throw new ApiError(404, "not_found");
	});

	app.get("/api/me", { preHandler: requireAuth }, async (request) =>
		toUserJson(authenticated(request).user),
	);

	app.register(async (signout) => {
		// Signout ignores its body, but Fastify rejects an empty JSON body before
		// the handler runs, so a client that always sends
		// `content-type: application/json` kept a valid key.
		const parseJson = signout.getDefaultJsonParser("error", "error");
		signout.removeContentTypeParser("application/json");
		signout.addContentTypeParser(
			"application/json",
			{ parseAs: "string" },
			(request, body, done) => {
				const text = body.toString();
				if (text === "") return done(null, undefined);
				parseJson(request, text, done);
			},
		);
		signout.post("/api/auth/signout", keyOnly, async (request, reply) => {
			const { keyId } = apiKeyPrincipal(request);
			await collections(db).apiKeys.updateOne(
				{ _id: keyId, revokedAt: null },
				{ $set: { revokedAt: clock.now() } },
			);
			return reply.code(204).send();
		});
	});

	app.get("/dashboard", async (_request, reply) =>
		reply.code(302).header("location", "/").send(),
	);
};
