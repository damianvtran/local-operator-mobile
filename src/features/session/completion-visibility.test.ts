import { describe, expect, it } from "vitest";

import {
	anchorBottomVisible,
	entryComplete,
} from "@/features/session/completion-visibility";

/**
 * The arithmetic the ack gate is built on. The behaviour was learned from the
 * web client's failures, so the cases below are the FAILURES: a completion
 * scrolled off either edge must not count as seen, and a reading that cannot
 * be computed must resolve to NOT visible.
 */
describe("anchorBottomVisible", () => {
	const viewport = { top: 80, bottom: 880, width: 320 };
	const marker = (bottom: number) => ({ bottom, width: 320 });

	it("includes the end at the bottom edge and during overscroll", () => {
		expect(anchorBottomVisible(marker(880), viewport)).toBe(true);
		expect(anchorBottomVisible(marker(840), viewport)).toBe(true);
	});

	it("rejects a long answer whose end is still below the viewport", () => {
		expect(anchorBottomVisible(marker(910), viewport)).toBe(false);
		expect(anchorBottomVisible(marker(882), viewport)).toBe(false);
	});

	it("samples two points inside the end even with later rows", () => {
		expect(anchorBottomVisible(marker(580), viewport)).toBe(true);
		expect(anchorBottomVisible(marker(82), viewport)).toBe(true);
		expect(anchorBottomVisible(marker(81), viewport)).toBe(false);
		expect(anchorBottomVisible(marker(-1120), viewport)).toBe(false);
	});

	it("resolves missing or empty host measurements to NOT visible", () => {
		expect(anchorBottomVisible(null, viewport)).toBe(false);
		expect(anchorBottomVisible(marker(580), undefined)).toBe(false);
		expect(anchorBottomVisible({ bottom: 580, width: 0 }, viewport)).toBe(
			false,
		);
		expect(anchorBottomVisible(marker(580), { ...viewport, width: 0 })).toBe(
			false,
		);
	});
});

describe("entryComplete", () => {
	it("requires a finished row: final AND text-complete", () => {
		expect(entryComplete({ final: true, text_complete: true })).toBe(true);
		expect(entryComplete({ final: true, text_complete: false })).toBe(false);
		expect(entryComplete({ final: false, text_complete: true })).toBe(false);
	});
});
