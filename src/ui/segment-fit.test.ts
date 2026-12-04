import { describe, expect, it } from "vitest";
import { SEGMENT_FIT_MARGIN, segmentMode } from "./segment-fit";

/*
 * The shared fit rule for any n-segment track (issue #427). The two-segment
 * drawer cases stay pinned in `mode-bar-fit.test.ts`; these pin the same rule
 * at the counts `Segmented` renders: two (Notifications Unread / All), three
 * (Theme System / Light / Dark) and four.
 */
describe("segmentMode (issue #427)", () => {
	it("splits the track equally when every segment fits an equal share", () => {
		// 2 × (60 + 1) = 122 ≤ 122.
		expect(segmentMode(122, [40, 60], 0)).toBe("equal");
		// 3 × (80 + 1) + 2 × 4 = 251 ≤ 251.
		expect(segmentMode(251, [80, 64, 64], 4)).toBe("equal");
		// 4 × (70 + 1) = 284 ≤ 300.
		expect(segmentMode(300, [50, 70, 60, 55], 0)).toBe("equal");
	});

	it("stays proportional when the widest segment is too wide for its share", () => {
		expect(segmentMode(121, [40, 60], 0)).toBe("proportional");
		expect(segmentMode(250, [80, 64, 64], 4)).toBe("proportional");
		/* Large text: the same three labels at 200 % no longer fit thirds of a
		 *  358 pt track, so the control keeps its proportional, wrapping layout. */
		expect(segmentMode(358, [160, 128, 128], 0)).toBe("proportional");
		expect(segmentMode(283, [50, 70, 60, 55], 0)).toBe("proportional");
	});

	it("uses the widest segment wherever it sits", () => {
		expect(segmentMode(251, [64, 64, 80], 4)).toBe("equal");
		expect(segmentMode(250, [64, 80, 64], 4)).toBe("proportional");
	});

	it("keeps the measurement margin per segment", () => {
		expect(SEGMENT_FIT_MARGIN).toBe(1);
		// An exact fit of the raw widths (3 × 80 = 240) is not a fit.
		expect(segmentMode(240, [80, 80, 80], 0)).toBe("proportional");
		expect(segmentMode(243, [80, 80, 80], 0)).toBe("equal");
	});

	it("stays proportional until the track and every segment are measured", () => {
		expect(segmentMode(null, [40, 60, 50], 0)).toBe("proportional");
		expect(segmentMode(300, [40, null, 50], 0)).toBe("proportional");
		expect(segmentMode(300, [null, null, null, null], 0)).toBe("proportional");
		expect(segmentMode(0, [40, 60], 0)).toBe("proportional");
		expect(segmentMode(300, [40, 0, 50], 0)).toBe("proportional");
		expect(segmentMode(300, [], 0)).toBe("proportional");
	});
});
