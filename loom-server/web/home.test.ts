import { describe, expect, it } from "vitest";
import {
	commentLabel,
	homePath,
	listPath,
	ownerLabel,
	PAGE_SIZE,
	parseHomeSearch,
	thumbnailUrl,
	watchHref,
} from "./library.js";

describe("thumbnailUrl", () => {
	it("builds the YouTube mqdefault URL for an 11-character ID", () => {
		expect(thumbnailUrl("dQw4w9WgXcQ")).toBe(
			"https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg",
		);
		expect(thumbnailUrl("a-_0123456Z")).toBe(
			"https://i.ytimg.com/vi/a-_0123456Z/mqdefault.jpg",
		);
	});

	it.each([
		"",
		"short",
		"dQw4w9WgXcQx",
		"dQw4w9WgXc/",
		"../../evil0",
		"dQw4w9WgX c",
		"dQw4w9WgXc\n",
	])("refuses %j", (id) => {
		expect(thumbnailUrl(id)).toBeNull();
	});
});

describe("watchHref", () => {
	it("links a 16-character watch ID and refuses anything else", () => {
		expect(watchHref("Q2xk3_9aZtLm0PqR")).toBe("/v/Q2xk3_9aZtLm0PqR");
		expect(watchHref("//evil.com/aaaaaa")).toBeNull();
		expect(watchHref("short")).toBeNull();
	});
});

describe("commentLabel", () => {
	it.each([
		[0, "No comments"],
		[1, "1 comment"],
		[2, "2 comments"],
		[1200, "1,200 comments"],
		[-3, "No comments"],
	])("%d → %s", (count, expected) => {
		expect(commentLabel(count, "en")).toBe(expected);
	});
});

describe("ownerLabel", () => {
	it("uses the name, then the email, then a fallback", () => {
		expect(ownerLabel({ name: "Ana Rao", email: "ana@cosmoxyn.com" })).toBe(
			"Ana Rao",
		);
		expect(ownerLabel({ name: null, email: "ana@cosmoxyn.com" })).toBe(
			"ana@cosmoxyn.com",
		);
		expect(ownerLabel({ name: null, email: "" })).toBe("Former teammate");
	});
});

describe("homePath and parseHomeSearch", () => {
	it("keeps only the team tab and its search in the URL", () => {
		expect(homePath("mine", "")).toBe("/");
		expect(homePath("mine", "ignored")).toBe("/");
		expect(homePath("team", "")).toBe("/?tab=team");
		expect(homePath("team", "  ")).toBe("/?tab=team");
		expect(homePath("team", "invoice flow")).toBe(
			"/?tab=team&q=invoice%20flow",
		);
		expect(homePath("team", "a&b=c#d")).toBe("/?tab=team&q=a%26b%3Dc%23d");
	});

	it("reads the tab and q back", () => {
		expect(parseHomeSearch("")).toEqual({ tab: "mine", q: "" });
		expect(parseHomeSearch("?tab=team")).toEqual({ tab: "team", q: "" });
		expect(parseHomeSearch("?tab=team&q=invoice%20flow")).toEqual({
			tab: "team",
			q: "invoice flow",
		});
		expect(parseHomeSearch("?q=x")).toEqual({ tab: "mine", q: "" });
		expect(parseHomeSearch("?tab=other&q=x")).toEqual({ tab: "mine", q: "" });
	});
});

describe("listPath", () => {
	it("asks the list API for the right scope, search and page", () => {
		expect(listPath("mine", "ignored", null)).toBe(
			`/api/videos?owner=me&limit=${PAGE_SIZE}`,
		);
		expect(listPath("team", "", null)).toBe(`/api/videos?limit=${PAGE_SIZE}`);
		expect(listPath("team", " invoice & co ", "abc.def")).toBe(
			`/api/videos?limit=${PAGE_SIZE}&q=invoice+%26+co&cursor=abc.def`,
		);
	});
});
