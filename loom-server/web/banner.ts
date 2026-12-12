import type { BannerState } from "./api.js";
import { h } from "./dom.js";

export interface BannerOptions {
	expiredText: string;
	signInHref: () => string;
}

export function createBanner(banner: HTMLElement, options: BannerOptions) {
	return function show(state: BannerState) {
		if (state.kind === "hidden") {
			banner.hidden = true;
			banner.replaceChildren();
			banner.className = "status-banner";
			return;
		}
		banner.hidden = false;
		banner.className = `status-banner is-${state.kind}`;
		if (state.kind === "waking") {
			banner.replaceChildren(
				h("span", { class: "spinner", "aria-hidden": "true" }),
				"Waking the server…",
			);
		} else if (state.kind === "offline") {
			const retry = h(
				"button",
				{ type: "button", class: "button", "data-testid": "banner-retry" },
				"Retry",
			);
			retry.addEventListener("click", state.retry);
			banner.replaceChildren(
				h("span", {}, "Couldn't reach the server."),
				retry,
			);
		} else if (state.kind === "expired") {
			banner.replaceChildren(
				h("span", {}, options.expiredText),
				h(
					"a",
					{
						class: "button",
						href: options.signInHref(),
						"data-testid": "signin-again",
					},
					"Sign In Again",
				),
			);
		} else {
			banner.replaceChildren(
				h("span", {}, "Too many requests, try again in a minute."),
			);
		}
	};
}
