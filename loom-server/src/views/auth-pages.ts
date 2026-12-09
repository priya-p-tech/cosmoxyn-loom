import { escapeHtml } from "../text.js";
import { page } from "./layout.js";

export const BROKEN_LINK_MESSAGE =
	"This sign-in link is broken. Start sign-in again from the app.";
export const EXPIRED_LINK_MESSAGE =
	"This sign-in link expired or was already used. Start sign-in again from the app.";

function simplePage(title: string, text: string, extra = ""): string {
	return page(
		title,
		`<h1>${escapeHtml(title)}</h1><p>${escapeHtml(text)}</p>${extra}`,
	);
}

export function badLinkPage(message: string): string {
	return simplePage("Something is wrong with this link", message);
}

export function notCompanyPage(workspaceDomain: string): string {
	return simplePage(
		"Use your company account",
		`Use your ${workspaceDomain} account. Personal Gmail accounts can't use Cosmoxyn Loom.`,
	);
}

export function cancelledPage(retryHref: string): string {
	return simplePage(
		"Sign-in cancelled",
		"You cancelled the Google sign-in.",
		`<p><a class="button" href="${escapeHtml(retryHref)}">Try again</a></p>`,
	);
}

export function disabledPage(): string {
	return simplePage(
		"Account disabled",
		"Your account is disabled. Ask your admin.",
	);
}

export function accountConflictPage(): string {
	return simplePage(
		"Account needs attention",
		"Your Google account's email is already used by another Loom account. Ask your admin.",
	);
}

export function googleErrorPage(): string {
	return simplePage("Sign-in failed", "Google sign-in failed. Try again.");
}
