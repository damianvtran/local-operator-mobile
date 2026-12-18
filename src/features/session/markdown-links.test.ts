import { describe, expect, it, vi } from "vitest";
import {
	isSessionScheme,
	openMarkdownLink,
	parseSessionHref,
	safeMarkdownHref,
} from "./markdown-links";

describe("untrusted markdown URL activation", () => {
	it.each([
		"https://www.reuters.com/world/",
		"https://www.youtube.com/watch?v=abc123",
		"https://youtu.be/abc123",
		"http://example.com/a_(b)",
		"HTTPS://example.com/path?q=a%20b",
	])("opens the exact safe destination %s", async (href) => {
		const open = vi.fn(async () => undefined);
		expect(safeMarkdownHref(href)).toBe(href);
		expect(await openMarkdownLink(href, open)).toBe(true);
		expect(open).toHaveBeenCalledExactlyOnceWith(href);
	});
	it.each([
		"mailto:hello@example.com",
		"javascript:alert(1)",
		"JaVaScRiPt:alert(1)",
		"data:text/html,<script>alert(1)</script>",
		"file:///etc/passwd",
		"intent://example",
		"vbscript:run()",
		"//example.com",
		"/relative",
		"https://",
		" javaScript:alert(1)",
		"java\nscript:alert(1)",
		"https://example.com/\u0000",
		"https://user:password@example.com",
		"javascript&#58;alert(1)",
	])("does not dispatch unsafe or incomplete %s", async (href) => {
		const open = vi.fn(async () => undefined);
		expect(safeMarkdownHref(href)).toBeNull();
		expect(await openMarkdownLink(href, open)).toBe(false);
		expect(open).not.toHaveBeenCalled();
	});
	it("contains failed OS handoffs", async () => {
		expect(
			await openMarkdownLink("https://example.com", async () => {
				throw new Error("unavailable");
			}),
		).toBe(false);
	});
});

describe("inline session mention href parsing and isolation", () => {
	it.each([
		["session://abc123", "abc123"],
		["session://A", "A"],
		["session://0123456789abcdef_xyz-99", "0123456789abcdef_xyz-99"],
		["SESSION://CasePreserved_1", "CasePreserved_1"],
		["Session://s-1", "s-1"],
		[`session://${"a".repeat(64)}`, "a".repeat(64)],
	])("accepts valid session href %s -> %s", async (href, expectedId) => {
		const open = vi.fn(async () => undefined);
		expect(isSessionScheme(href)).toBe(true);
		expect(parseSessionHref(href)).toBe(expectedId);
		// Session mentions must NEVER leak into OS URL opening.
		expect(safeMarkdownHref(href)).toBeNull();
		expect(await openMarkdownLink(href, open)).toBe(false);
		expect(open).not.toHaveBeenCalled();
	});

	it.each([
		"session://",
		"session:abc123",
		"session://-leading-dash",
		"session://_leading_underscore",
		`session://${"a".repeat(65)}`,
		"session://foo/bar",
		"session://.",
		"session://..",
		"session://../etc/passwd",
		"session://abc.def",
		"session://abc?owner=x",
		"session://abc#frag",
		"session://abc%2Fdef",
		"session://abc def",
		"session://abc\n",
		"session://abc\r",
		"session://abc\u0000",
		" session://abc",
		"https://example.com",
		"javascript:alert(1)",
	])("rejects invalid or non-session href %j", async (href) => {
		const open = vi.fn(async () => undefined);
		expect(parseSessionHref(href)).toBeNull();
		if (href.toLowerCase().startsWith("session:")) {
			expect(isSessionScheme(href)).toBe(true);
			expect(safeMarkdownHref(href)).toBeNull();
			expect(await openMarkdownLink(href, open)).toBe(false);
			expect(open).not.toHaveBeenCalled();
		}
	});
});
