import type { FastifyReply, FastifyRequest } from "fastify";
import {
	MongoNetworkError,
	MongoNotConnectedError,
	MongoServerError,
	MongoServerSelectionError,
	MongoTopologyClosedError,
} from "mongodb";
import { ZodError } from "zod";
import { serializeError } from "./log.js";
import { stripQuery } from "./text.js";

export interface ErrorBody {
	error: string;
	message?: string;
	field?: string;
}

export class ApiError extends Error {
	readonly status: number;
	readonly code: string;
	readonly field: string | undefined;
	readonly publicMessage: string | undefined;

	constructor(status: number, code: string, message?: string, field?: string) {
		super(message ?? code);
		this.name = "ApiError";
		this.status = status;
		this.code = code;
		this.publicMessage = message;
		this.field = field;
	}
}

export function isMongoUnavailable(error: unknown): boolean {
	return (
		error instanceof MongoServerSelectionError ||
		error instanceof MongoNetworkError ||
		error instanceof MongoNotConnectedError ||
		error instanceof MongoTopologyClosedError
	);
}

const MAX_TIME_MS_EXPIRED = 50;

export function isMongoTimeout(error: unknown): boolean {
	return (
		error instanceof MongoServerError && error.code === MAX_TIME_MS_EXPIRED
	);
}

function fastifyCode(error: unknown): string | undefined {
	if (typeof error !== "object" || error === null) return undefined;
	const code = (error as Record<string, unknown>).code;
	return typeof code === "string" ? code : undefined;
}

function fastifyStatus(error: unknown): number | undefined {
	if (typeof error !== "object" || error === null) return undefined;
	const status = (error as Record<string, unknown>).statusCode;
	return typeof status === "number" ? status : undefined;
}

interface Classified {
	status: number;
	body: ErrorBody;
	unexpected: boolean;
}

function withOptional(
	code: string,
	message: string | undefined,
	field: string | undefined,
): ErrorBody {
	const body: ErrorBody = { error: code };
	if (message !== undefined) body.message = message;
	if (field !== undefined) body.field = field;
	return body;
}

export function classifyError(error: unknown): Classified {
	if (error instanceof ApiError) {
		return {
			status: error.status,
			body: withOptional(error.code, error.publicMessage, error.field),
			unexpected: false,
		};
	}
	if (error instanceof ZodError) {
		const issue = error.issues[0];
		const path = issue?.path.map(String).join(".") ?? "";
		return {
			status: 400,
			body: withOptional(
				"invalid_request",
				issue?.message ?? "Invalid request",
				path === "" ? "body" : path,
			),
			unexpected: false,
		};
	}
	if (isMongoUnavailable(error) || isMongoTimeout(error)) {
		return { status: 503, body: { error: "unavailable" }, unexpected: false };
	}
	const code = fastifyCode(error);
	if (
		code === "FST_ERR_CTP_INVALID_JSON_BODY" ||
		code === "FST_ERR_CTP_EMPTY_JSON_BODY" ||
		(error instanceof SyntaxError && fastifyStatus(error) === 400)
	) {
		return { status: 400, body: { error: "invalid_json" }, unexpected: false };
	}
	if (code === "FST_ERR_CTP_INVALID_MEDIA_TYPE") {
		return {
			status: 400,
			body: { error: "invalid_content_type" },
			unexpected: false,
		};
	}
	if (code === "FST_ERR_CTP_BODY_TOO_LARGE") {
		return {
			status: 413,
			body: { error: "payload_too_large" },
			unexpected: false,
		};
	}
	return { status: 500, body: { error: "internal" }, unexpected: true };
}

export function isApiPath(url: string): boolean {
	const path = stripQuery(url);
	return path === "/api" || path.startsWith("/api/");
}

const HTML_TEXT: Record<number, { title: string; text: string }> = {
	400: {
		title: "Something is wrong with this link",
		text: "Check the link and try again.",
	},
	404: {
		title: "Page not found",
		text: "This page does not exist or was removed.",
	},
	413: { title: "Request too large", text: "Try again with less data." },
	429: {
		title: "Too many requests",
		text: "Try again in a minute.",
	},
	503: {
		title: "Cosmoxyn Loom is unavailable",
		text: "Try again in a minute.",
	},
};

const FALLBACK_HTML_TEXT = {
	title: "Something went wrong",
	text: "Try again in a minute.",
};

export function htmlErrorPage(status: number): string {
	const { title, text } = HTML_TEXT[status] ?? FALLBACK_HTML_TEXT;
	return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title} · Cosmoxyn Loom</title></head><body><main><h1>${title}</h1><p>${text}</p></main></body></html>`;
}

export function sendError(
	request: FastifyRequest,
	reply: FastifyReply,
	status: number,
	body: ErrorBody,
) {
	reply.code(status);
	if (isApiPath(request.url)) {
		return reply.type("application/json; charset=utf-8").send(body);
	}
	return reply.type("text/html; charset=utf-8").send(htmlErrorPage(status));
}

export function errorHandler(
	error: unknown,
	request: FastifyRequest,
	reply: FastifyReply,
) {
	const { status, body, unexpected } = classifyError(error);
	if (unexpected) {
		request.log.error({ err: serializeError(error) }, "request failed");
	} else if (status === 503) {
		request.log.warn({ err: serializeError(error) }, "mongo unavailable");
	}
	return sendError(request, reply, status, body);
}

export function notFoundHandler(request: FastifyRequest, reply: FastifyReply) {
	return sendError(request, reply, 404, { error: "not_found" });
}
