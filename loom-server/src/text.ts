export function stripQuery(url: string): string {
	const index = url.indexOf("?");
	return index === -1 ? url : url.slice(0, index);
}

const HTML_ESCAPES: Record<string, string> = {
	"&": "&amp;",
	"<": "&lt;",
	">": "&gt;",
	'"': "&quot;",
	"'": "&#39;",
};

export function escapeHtml(value: string): string {
	return value.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char] ?? char);
}

export function codePointLength(value: string): number {
	let count = 0;
	for (const _ of value) count += 1;
	return count;
}

export function escapeRegex(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
