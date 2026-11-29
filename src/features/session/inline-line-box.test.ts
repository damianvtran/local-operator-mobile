import { describe, expect, it } from "vitest";

import {
	inlineChipLineHeight,
	typeStepOf,
} from "@/features/session/inline-line-box";

/**
 * The paragraph's own line box, which a nested code chip must take on native
 * (operator report 2026-11-28: paragraphs that start with inline code are tight).
 * Values are read from the token table's arithmetic, not copied from a screenshot:
 * body-read 14 x 1.55, body-sm 14 x 1.45, title 20 x 1.3, heading 17 x 1.35,
 * body-lg 17 x 1.5.
 */
describe("the line box an inline chip takes from its paragraph", () => {
	it("reads the type step out of the paragraph's classes", () => {
		expect(typeStepOf("text-body-read text-ink")).toBe("body-read");
		expect(typeStepOf("text-body-sm font-medium text-ink")).toBe("body-sm");
		expect(typeStepOf("text-body-lg font-medium text-ink")).toBe("body-lg");
		expect(typeStepOf("text-title text-ink")).toBe("title");
		expect(typeStepOf("text-heading text-ink")).toBe("heading");
		// `text-ink` is a colour, never a step; no step falls back to the body.
		expect(typeStepOf("text-ink-muted")).toBe("body-read");
		expect(typeStepOf(undefined)).toBe("body-read");
	});

	it("is size x line height x the PREFERENCE's scale", () => {
		expect(inlineChipLineHeight("text-body-read text-ink", 1)).toBeCloseTo(
			21.7,
			5,
		);
		expect(inlineChipLineHeight("text-body-read text-ink", 2)).toBeCloseTo(
			43.4,
			5,
		);
		expect(inlineChipLineHeight("text-body-sm text-ink", 1)).toBeCloseTo(
			20.3,
			5,
		);
		expect(inlineChipLineHeight("text-title text-ink", 1)).toBeCloseTo(26, 5);
	});
});
