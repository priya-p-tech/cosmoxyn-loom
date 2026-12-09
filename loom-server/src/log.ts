import type { Config } from "./config.js";
import { stripQuery } from "./text.js";

export interface LogStream {
	write(line: string): void;
}

interface LoggedRequest {
	method?: string;
	url?: string;
	id?: string;
}

interface LoggedReply {
	statusCode?: number;
}

function errorField(
	error: unknown,
	key: "name" | "code" | "message" | "stack",
): unknown {
	if (typeof error !== "object" || error === null) return undefined;
	return (error as Record<string, unknown>)[key];
}

const STACK_FRAMES = 5;

function stackFrames(error: unknown): string {
	const stack = errorField(error, "stack");
	if (typeof stack !== "string") return "";
	return stack
		.split("\n")
		.filter((line) => line.startsWith("    at "))
		.slice(0, STACK_FRAMES)
		.join("\n");
}

export function serializeError(error: unknown) {
	const code = errorField(error, "code");
	return {
		type: String(errorField(error, "name") ?? "Error"),
		code:
			typeof code === "string" || typeof code === "number" ? code : undefined,
		message: String(errorField(error, "message") ?? "").slice(0, 300),
		stack: stackFrames(error),
	};
}

export function loggerOptions(
	config: Pick<Config, "logLevel">,
	stream?: LogStream,
) {
	return {
		level: config.logLevel,
		redact: {
			paths: [
				"req.headers.authorization",
				"req.headers.cookie",
				'res.headers["set-cookie"]',
				"res.headers.location",
			],
			censor: "[redacted]",
		},
		serializers: {
			req: (req: LoggedRequest) => ({
				method: req.method,
				url: stripQuery(req.url ?? ""),
				id: req.id,
			}),
			res: (res: LoggedReply) => ({ statusCode: res.statusCode }),
			err: serializeError,
		},
		...(stream ? { stream } : {}),
	};
}
