import { escapeHtml } from "../text.js";

export interface PageOptions {
	head?: string;
	bodyClass?: string;
	bare?: boolean;
}

export function page(
	title: string,
	body: string,
	options: PageOptions = {},
): string {
	const bodyClass =
		options.bodyClass === undefined
			? ""
			: ` class="${escapeHtml(options.bodyClass)}"`;
	const content = options.bare
		? body
		: `<main class="auth-page" id="main"><p class="brand" translate="no">Cosmoxyn Loom</p>${body}</main>`;
	return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><meta name="color-scheme" content="light dark"><title>${escapeHtml(title)} · Cosmoxyn Loom</title><link rel="stylesheet" href="/static/site.css"><link rel="icon" href="/static/favicon.svg" type="image/svg+xml"><link rel="icon" href="/favicon.ico" sizes="48x48"><link rel="apple-touch-icon" href="/static/apple-touch-icon.png">${options.head ?? ""}</head><body${bodyClass}>${content}</body></html>`;
}
