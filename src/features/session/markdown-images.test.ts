import { describe, expect, it } from "vitest";

import {
	blocksPlainText,
	parseInline,
	parseMarkdown,
} from "@/features/session/markdown";
import {
	rasterBytes,
	rasterMime,
	resolveMarkdownImage,
} from "@/features/session/markdown-images";
import { beatFromWire, filesFrom } from "@/features/session/supplements";

describe("standalone Markdown image regression", () => {
	it("parses the reported image line at its source position", () => {
		const src = "/workspace/artifacts/guide.png";
		const blocks = parseMarkdown(`## Before\n\n![Guide](${src})\n\n### After`);
		expect(blocks).toEqual([
			{ kind: "heading", level: 2, text: "Before" },
			{ kind: "image", alt: "Guide", src },
			{ kind: "heading", level: 3, text: "After" },
		]);
		expect(blocksPlainText(blocks)).toBe("Before\n\nGuide\n\nAfter");
	});

	it("supports multiple images and balanced or encoded destinations", () => {
		const blocks = parseMarkdown(
			"![One](artifacts/one.png)\n![Two](<artifacts/two (final).png>)\n![Three](artifacts/three%20final.png)",
		);
		expect(blocks).toEqual([
			{ kind: "image", alt: "One", src: "artifacts/one.png" },
			{ kind: "image", alt: "Two", src: "artifacts/two (final).png" },
			{ kind: "image", alt: "Three", src: "artifacts/three%20final.png" },
		]);
	});

	it("leaves fenced, escaped, incomplete and non-standalone syntax alone", () => {
		const fenced = parseMarkdown("```md\n![Guide](artifacts/guide.png)\n```");
		expect(fenced).toEqual([
			{
				kind: "code",
				language: "md",
				lines: ["![Guide](artifacts/guide.png)"],
			},
		]);
		for (const source of [
			"\\![Guide](artifacts/guide.png)",
			"![Guide](artifacts/guide.png",
			"Before ![Guide](artifacts/guide.png)",
		]) {
			expect(parseMarkdown(source)[0]?.kind).toBe("paragraph");
		}
		expect(parseInline("![Guide](artifacts/guide.png)")[0]?.text).toBe("!");
	});
});

describe("recorded Markdown image parser admission", () => {
	const recorded = () => {
		const parsed = beatFromWire({
			anchor: "answer-1",
			job: "job-1",
			version: 3,
			state: "done",
			files: [{ path: "artifacts/guide.png", kind: "image" }],
		});
		if (parsed === null) throw new Error("synthetic beat did not parse");
		return parsed;
	};

	it("admits an exact same-anchor recorded destination", () => {
		const beat = recorded();
		const resolve = (src: string) =>
			resolveMarkdownImage(src, beat, "/workspace", "answer-1") !== null;
		expect(
			parseMarkdown(
				"![Guide](/workspace/artifacts/guide.png)",
				undefined,
				undefined,
				undefined,
				resolve,
			),
		).toEqual([
			{
				kind: "image",
				alt: "Guide",
				src: "/workspace/artifacts/guide.png",
			},
		]);
	});

	it.each([
		["remote", "https://example.invalid/guide.png"],
		["unmatched local", "/workspace/artifacts/missing.png"],
	])(
		"preserves the raw legacy inline spans for %s destinations",
		(_kind, src) => {
			const source = `![Guide](${src})`;
			const beat = recorded();
			const resolve = (destination: string) =>
				resolveMarkdownImage(destination, beat, "/workspace", "answer-1") !==
				null;
			const legacy = parseMarkdown(
				source,
				undefined,
				undefined,
				undefined,
				false,
			);
			const blocks = parseMarkdown(
				source,
				undefined,
				undefined,
				undefined,
				resolve,
			);
			expect(blocks).toEqual(legacy);
			expect(blocks).toEqual([{ kind: "paragraph", text: source }]);
			const paragraph = blocks[0];
			if (paragraph?.kind !== "paragraph")
				throw new Error("legacy image source did not remain a paragraph");
			expect(parseInline(paragraph.text)).toMatchObject([
				{ text: "!" },
				{ text: "Guide", href: src },
			]);
		},
	);

	it("never shares row-specific resolver results through the markdown LRU", () => {
		const source = "![Guide](/workspace/artifacts/guide.png)";
		const allow = () => true;
		const deny = () => false;
		const allowed = parseMarkdown(
			source,
			undefined,
			undefined,
			undefined,
			allow,
		);
		const denied = parseMarkdown(source, undefined, undefined, undefined, deny);
		expect(allowed[0]?.kind).toBe("image");
		expect(denied).toEqual([{ kind: "paragraph", text: source }]);
		const allowedAgain = parseMarkdown(
			source,
			undefined,
			undefined,
			undefined,
			allow,
		);
		expect(allowedAgain[0]?.kind).toBe("image");
		expect(Object.is(allowed, allowedAgain)).toBe(false);
	});
});

describe("recorded Markdown image resolution", () => {
	const beat = (files: unknown[], anchor = "answer-1") => {
		const parsed = beatFromWire({
			anchor,
			job: "job-1",
			version: 3,
			state: "done",
			files,
		});
		if (parsed === null) throw new Error("synthetic beat did not parse");
		return parsed;
	};

	it("matches only exact cwd-relative identity, including encoded spaces", () => {
		const recorded = beat([
			{ path: "artifacts/guide final.png", kind: "image" },
		]);
		expect(
			resolveMarkdownImage(
				"/workspace/artifacts/guide%20final.png",
				recorded,
				"/workspace",
				"answer-1",
			)?.wireIndex,
		).toBe(0);
		expect(
			resolveMarkdownImage(
				"/workspace/artifacts/other.png",
				recorded,
				"/workspace",
				"answer-1",
			),
		).toBeNull();
		expect(
			resolveMarkdownImage(
				"/workspace/artifacts/guide%20final.png",
				recorded,
				"/workspace",
				"another-answer",
			),
		).toBeNull();
	});

	it("decodes only the Markdown destination, never raw recorded paths or cwd", () => {
		const literal = beat([
			{ path: "artifacts/literal%2Fname.png", kind: "image" },
		]);
		expect(
			resolveMarkdownImage(
				"/workspace/artifacts/literal/name.png",
				literal,
				"/workspace",
				"answer-1",
			),
		).toBeNull();
		expect(
			resolveMarkdownImage(
				"/workspace/artifacts/literal%2Fname.png",
				literal,
				"/workspace",
				"answer-1",
			),
		).toBeNull();
		expect(
			resolveMarkdownImage(
				"/workspace/artifacts/literal%252Fname.png",
				literal,
				"/workspace",
				"answer-1",
			)?.wireIndex,
		).toBe(0);

		const percent = beat([{ path: "artifacts/100%.png", kind: "image" }]);
		expect(
			resolveMarkdownImage(
				"/workspace/artifacts/100%25.png",
				percent,
				"/workspace",
				"answer-1",
			)?.wireIndex,
		).toBe(0);
		expect(
			resolveMarkdownImage(
				"/workspace/artifacts/100%.png",
				percent,
				"/workspace",
				"answer-1",
			),
		).toBeNull();

		const guide = beat([{ path: "artifacts/guide.png", kind: "image" }]);
		expect(
			resolveMarkdownImage(
				"/workspace/literal%252Froot/artifacts/guide.png",
				guide,
				"/workspace/literal%2Froot",
				"answer-1",
			)?.wireIndex,
		).toBe(0);
		expect(
			resolveMarkdownImage(
				"/workspace/literal/root/artifacts/guide.png",
				guide,
				"/workspace/literal%2Froot",
				"answer-1",
			),
		).toBeNull();
	});

	it("refuses ambiguous paths and home identity without wire authority", () => {
		const duplicate = beat([
			{ path: "artifacts/guide.png", kind: "image" },
			{ path: "./artifacts/guide.png", kind: "image" },
		]);
		expect(
			resolveMarkdownImage(
				"/workspace/artifacts/guide.png",
				duplicate,
				"/workspace",
				"answer-1",
			),
		).toBeNull();
		const home = beat([{ path: "~/artifacts/guide.png", kind: "image" }]);
		expect(
			resolveMarkdownImage("~/artifacts/guide.png", home, undefined, "answer-1")
				?.wireIndex,
		).toBe(0);
		expect(
			resolveMarkdownImage(
				"/home/other/artifacts/guide.png",
				home,
				"/home/other",
				"answer-1",
			),
		).toBeNull();
	});

	it("accepts raster bytes and rejects SVG or mislabeled content", () => {
		const png = new Uint8Array([
			0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
		]);
		expect(rasterMime("image/png; charset=binary")).toBe("image/png");
		expect(rasterMime("image/svg+xml")).toBeNull();
		expect(rasterBytes(png, "image/png")).toBe(true);
		expect(rasterBytes(new Uint8Array([1, 2, 3]), "image/png")).toBe(false);
	});
});

describe("supplement file wire identity", () => {
	it("retains original route indexes when malformed entries are dropped", () => {
		const files = filesFrom([
			null,
			{ name: "missing-path.png" },
			{ path: "artifacts/guide.png", name: "guide.png", kind: "image" },
			{ path: "artifacts/other.png", name: "other.png", kind: "image" },
		]);
		expect(files.map((file) => file.wireIndex)).toEqual([2, 3]);
	});
});
