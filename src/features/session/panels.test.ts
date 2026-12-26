import { describe, expect, it } from "vitest";

import {
	compactClauses,
	ROSTER_ROW_PT,
	rosterBody,
	rosterNeedsAttention,
} from "@/features/session/panels";

/**
 * The roster body's bound, pinned at the case it exists for: a six-row roster on a
 * 568 pt phone, where the fixed 256 pt body pushed the send button 16 pt below the
 * fold and cut the sixth row into a lone glyph.
 *
 * The assertions are on the RENDERED consequence — a body height that is a whole
 * number of rows, smaller than the constant it replaces on a short screen — rather
 * than on the arithmetic that produces it.
 */

describe("the roster body's bound", () => {
	it("leaves the composer room on a short phone", () => {
		// The D11 measurement: 320×568, six rows, panel open. The old body was a fixed
		// 256 pt; the send button has to stay on screen, so the body must shrink.
		const body = rosterBody({ viewportHeight: 568, rowCount: 6 });
		expect(body.maxHeight).toBeLessThan(256);
		expect(body.maxHeight).toBe(4 * ROSTER_ROW_PT);
	});

	it("hands the same roster more room on a tall screen, up to the old cap", () => {
		const phone = rosterBody({ viewportHeight: 568, rowCount: 6 });
		const tablet = rosterBody({ viewportHeight: 1024, rowCount: 6 });
		expect(tablet.visibleRows).toBeGreaterThan(phone.visibleRows);
		// Still bounded: the cap is what keeps a long roster from being scanned like a
		// page rather than a panel.
		expect(tablet.visibleRows).toBeLessThanOrEqual(6);
		expect(
			rosterBody({ viewportHeight: 2000, rowCount: 40 }).maxHeight,
		).toBeLessThanOrEqual(256);
	});

	it("never shows a partial row", () => {
		// D12: any cap that is not a multiple of the row height clips a row — the sixth
		// row rendered as a lone `–` with no label.
		for (const viewportHeight of [480, 568, 640, 667, 844, 1024, 1366]) {
			const body = rosterBody({ viewportHeight, rowCount: 6 });
			expect(body.maxHeight % ROSTER_ROW_PT, `${viewportHeight}pt`).toBe(0);
		}
	});

	it("says how many rows the cap hides", () => {
		const body = rosterBody({ viewportHeight: 568, rowCount: 6 });
		expect(body.hiddenRows).toBe(2);
		// A roster that fits hides nothing, so the cue never renders.
		expect(rosterBody({ viewportHeight: 568, rowCount: 3 }).hiddenRows).toBe(0);
	});

	it("follows the row height it is GIVEN, not the estimate", () => {
		// The rows are content-driven, so the panel measures one and passes it in: a
		// 56 pt row must produce a 56 pt multiple, not a 49 pt one with a sliver.
		const taller = rosterBody({ viewportHeight: 844, rowCount: 6, rowPt: 56 });
		expect(taller.maxHeight % 56).toBe(0);
		expect(taller.maxHeight).not.toBe(
			rosterBody({ viewportHeight: 844, rowCount: 6 }).maxHeight,
		);
	});

	it("shows a usable body even where the share would round to nothing", () => {
		const tiny = rosterBody({ viewportHeight: 120, rowCount: 4 });
		expect(tiny.visibleRows).toBeGreaterThanOrEqual(2);
		expect(rosterBody({ viewportHeight: 568, rowCount: 1 }).visibleRows).toBe(
			1,
		);
	});

	it("lands the cap on an exact cumulative row boundary when measured row heights differ (D3)", () => {
		/* Narrow 320×700 `fr` shape from design round 1 D3: row 0 rendered at 53.1 pt,
		 * rows 1–3 grew to 70 pt (before single-line subtitle, or under residual font
		 * metric differences). Row 0's height alone (53.1) gives maxHeight 212.4 for
		 * 4 rows while row 3's bottom is 263.1 — slicing row 4 to a fragment. */
		const heights = [53.1, 70, 70, 70];
		const legacy = rosterBody({
			viewportHeight: 700,
			rowCount: 4,
			rowPt: 53.1,
		});
		// Negative control: the old row-0-only multiple really cuts inside row 3
		// (row 3 spans [193.1, 263.1] while legacy cap is 4 * 53.1 = 212.4).
		const row3Top = 53.1 + 70 + 70;
		expect(legacy.maxHeight).toBeGreaterThan(row3Top);
		expect(legacy.maxHeight).toBeLessThan(row3Top + 70);

		const body = rosterBody({
			viewportHeight: 700,
			rowCount: 4,
			rowHeights: heights,
		});
		// Cap = round(700 * 0.35) = 245 -> first 3 rows sum to 193.1, row 3 starts there.
		expect(body.visibleRows).toBe(3);
		expect(body.maxHeight).toBeCloseTo(193.1, 6);
		expect(body.hiddenRows).toBe(1);

		// Every row is either 100% above the cap or starts AT/AFTER it: no partial row.
		let top = 0;
		heights.forEach((h, i) => {
			const bottom = top + h;
			const fullyAbove = bottom <= body.maxHeight + 1e-9;
			const fullyBelow = top >= body.maxHeight - 1e-9;
			expect(fullyAbove || fullyBelow, `row ${i}`).toBe(true);
			if (i < body.visibleRows) expect(fullyAbove).toBe(true);
			top = bottom;
		});
	});

	it("fills unmeasured row slots with the estimate until they lay out", () => {
		const body = rosterBody({
			viewportHeight: 700,
			rowCount: 3,
			rowPt: 50,
			rowHeights: [60, undefined],
		});
		// Prefix sums: 0, 60, 110, 160 — all 3 fit under cap 245.
		expect(body.maxHeight).toBe(160);
		expect(body.hiddenRows).toBe(0);
	});
});

describe("the compact subagents header", () => {
	const clauses = [
		{ status: "running", count: 1 },
		{ status: "queued", count: 1 },
		{ status: "parked", count: 1 },
		{ status: "failed", count: 12 },
		{ status: "completed", count: 1 },
		{ status: "cancelled", count: 1 },
	];

	it("leads with the urgent statuses and drops the settled ones while collapsed", () => {
		expect(compactClauses(clauses, false).map((c) => c.status)).toEqual([
			"failed",
			"parked",
			"running",
		]);
	});

	it("keeps every status, still urgency-ordered, once the panel is open", () => {
		expect(compactClauses(clauses, true).map((c) => c.status)).toEqual([
			"failed",
			"parked",
			"running",
			"queued",
			"completed",
			"cancelled",
		]);
	});

	it("never mutates the roster's own clause order", () => {
		const before = clauses.map((c) => c.status);
		compactClauses(clauses, true);
		expect(clauses.map((c) => c.status)).toEqual(before);
	});

	it("flags a roster with a failed or parked child as needing attention", () => {
		expect(rosterNeedsAttention(clauses)).toBe(true);
		expect(
			rosterNeedsAttention([{ status: "running" }, { status: "completed" }]),
		).toBe(false);
		expect(rosterNeedsAttention([])).toBe(false);
	});
});
