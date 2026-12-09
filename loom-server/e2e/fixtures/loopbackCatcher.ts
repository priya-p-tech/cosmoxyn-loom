import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

export interface Catcher {
	port: number;
	hits: URLSearchParams[];
	waitForHit(ms?: number): Promise<URLSearchParams>;
	close(): Promise<void>;
}

export async function startCatcher(): Promise<Catcher> {
	const hits: URLSearchParams[] = [];
	const waiters: ((hit: URLSearchParams) => void)[] = [];
	const server = createServer((request, response) => {
		const url = new URL(request.url ?? "/", "http://127.0.0.1");
		if (url.pathname === "/favicon.ico") {
			response.writeHead(404);
			response.end();
			return;
		}
		const params = url.searchParams;
		hits.push(params);
		for (const waiter of waiters.splice(0)) waiter(params);
		if (params.get("api_key") && params.get("user_id")) {
			response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
			response.end(
				"<!doctype html><html><head><title>Signed in</title></head><body><h1>You're signed in</h1><p>You can close this tab.</p></body></html>",
			);
			return;
		}
		response.writeHead(404, { "content-type": "text/plain" });
		response.end("not found");
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const port = (server.address() as AddressInfo).port;

	return {
		port,
		hits,
		waitForHit(ms = 30_000) {
			const first = hits[0];
			if (first) return Promise.resolve(first);
			return new Promise((resolve, reject) => {
				const timer = setTimeout(
					() => reject(new Error("loopback catcher got no request")),
					ms,
				);
				waiters.push((hit) => {
					clearTimeout(timer);
					resolve(hit);
				});
			});
		},
		close: () =>
			new Promise<void>((resolve) => {
				server.closeAllConnections();
				server.close(() => resolve());
			}),
	};
}
