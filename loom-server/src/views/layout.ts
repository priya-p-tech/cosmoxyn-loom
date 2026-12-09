import { escapeHtml } from "../text.js";

export function page(title: string, body: string): string {
	return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${escapeHtml(title)} · Cosmoxyn Loom</title><link rel="stylesheet" href="/static/site.css"></head><body><main class="auth-page">${body}</main></body></html>`;
}
