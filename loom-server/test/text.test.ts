import { describe, expect, it } from "vitest";
import { escapeHtml, jsonForScript } from "../src/text.js";

describe("escapeHtml", () => {
	it("escapes the five HTML characters", () => {
		expect(escapeHtml(`<a href="x">'&'</a>`)).toBe(
			"&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;",
		);
	});
});

describe("jsonForScript", () => {
	it("leaves no character that could end a script block", () => {
		const value = {
			title: "</script><script>alert(1)</script>",
			body: "a & b <!-- c --> \u2028\u2029",
		};
		const encoded = jsonForScript(value);
		expect(encoded).not.toMatch(/[<>&\u2028\u2029]/);
		expect(JSON.parse(encoded)).toEqual(value);
	});
});
