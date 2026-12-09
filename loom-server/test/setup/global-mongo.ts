import { MongoMemoryServer } from "mongodb-memory-server";
import type { TestProject } from "vitest/node";

declare module "vitest" {
	export interface ProvidedContext {
		mongoUri: string;
	}
}

export default async function setup(project: TestProject) {
	const external = process.env.MONGODB_TEST_URI;
	if (external !== undefined && external !== "") {
		project.provide("mongoUri", external);
		return;
	}
	const server = await MongoMemoryServer.create();
	project.provide("mongoUri", server.getUri());
	return async () => {
		await server.stop();
	};
}
