import { describe, expect, it } from "vitest";
import {
	ALL_DEVICES,
	CELL_DEVICE_SCOPE,
	CI_DEVICES,
	DEVICES,
	deviceHasSplit,
} from "../../tools/visual/matrix.ts";
import { layoutFor } from "./size-class";

/**
 * The split cell's device predicate (PR #417 design round 1, harness lead):
 * `S5/subagent-split` was planned on every profile and NOT MEASURABLE on every
 * phone, failing the `--tier ci --devices iphone-se` leg for a state a phone is
 * right not to have. The predicate mirrors the app's `layoutFor().split`, and
 * this test is what pins the mirror to the rule it copies. It lives under
 * `src/ui/` (the app's tsconfig) rather than `tools/visual/` because the rule
 * it imports reaches `@/` aliases the harness tsconfig does not resolve.
 */
describe("CELL_DEVICE_SCOPE", () => {
	it("agrees with the app's own split rule on every declared profile", () => {
		for (const name of ALL_DEVICES) {
			const device = DEVICES[name];
			if (!device) throw new Error(`unknown device '${name}'`);
			expect(deviceHasSplit(device), name).toBe(
				layoutFor(device.width, device.height).split,
			);
		}
	});

	it("leaves the split cell off the ci tier's phone (and a portrait tablet under the split floor) and keeps it on a landscape tablet", () => {
		const scope = CELL_DEVICE_SCOPE["S5/subagent-split"];
		if (!scope) throw new Error("the split cell declares no device scope");
		const se = DEVICES["iphone-se"];
		const portrait = DEVICES["tablet-768"];
		const landscape = DEVICES["tablet-768-landscape"];
		if (!se || !portrait || !landscape)
			throw new Error("the matrix lost a profile this test names");
		expect(scope.applies(se)).toBe(false);
		// 768 wide is under SPLIT_MIN_WIDTH: the app pushes there too.
		expect(scope.applies(portrait)).toBe(false);
		expect(scope.applies(landscape)).toBe(true);
		// The ci tier captures at least one profile the cell applies to, so the
		// cell is still measured on every push rather than skipped everywhere.
		expect(
			CI_DEVICES.some((name) => {
				const device = DEVICES[name];
				return device !== undefined && scope.applies(device);
			}),
		).toBe(true);
	});

	it("every scoped cell names its reason", () => {
		for (const [cell, scope] of Object.entries(CELL_DEVICE_SCOPE))
			expect(scope.reason.trim().length, cell).toBeGreaterThan(20);
	});
});
