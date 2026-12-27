import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));

const readSource = (rel: string): string =>
	readFileSync(`${ROOT}${rel}`, "utf8");

/**
 * Pins `LocationStatusBanner` to the measured `after` band (between AskBar and
 * `DrawerSwipeClaim`) so:
 * - `<DrawerSwipeClaim>` directly wraps `<Composer>` (drawer-swipe ledger witness);
 * - `sessionColumn` direct child slots stay unchanged (transcript-footer pins);
 * - banner height is charged to `recoveryBudget`'s `after` measurement;
 * - banner controls sit outside `Gesture.Native().blocksExternalGesture`.
 */
describe("LocationStatusBanner session mount placement", () => {
	it("mounts inside the measured after stack and outside DrawerSwipeClaim", () => {
		const source = readSource("app/(app)/session/[id].tsx");

		// DrawerSwipeClaim's immediate child is Composer again.
		expect(source).toMatch(/<DrawerSwipeClaim>\s*<Composer\b/);

		const claimStart = source.indexOf("<DrawerSwipeClaim>");
		const claimEnd = source.indexOf("</DrawerSwipeClaim>", claimStart);
		expect(claimStart).toBeGreaterThan(0);
		expect(claimEnd).toBeGreaterThan(claimStart);
		expect(source.slice(claimStart, claimEnd)).not.toContain(
			"<LocationStatusBanner",
		);

		// Banner sits before DrawerSwipeClaim, after the measureRecovery("after", ...) View opens.
		const afterMeasure = source.indexOf('measureRecovery("after"');
		const bannerAt = source.indexOf("<LocationStatusBanner", afterMeasure);
		expect(afterMeasure).toBeGreaterThan(0);
		expect(bannerAt).toBeGreaterThan(afterMeasure);
		expect(bannerAt).toBeLessThan(claimStart);

		// Banner and Composer remain descendants of one column (zero extra root siblings).
		expect(source.match(/<LocationStatusBanner\b/g)).toHaveLength(1);
	});

	it("aligns banner root gutter with the after stack and leaf button import", () => {
		const banner = readSource(
			"src/features/session/components/location-status-banner.tsx",
		);
		expect(banner).toContain('import { Button } from "@/ui/components/button"');
		expect(banner).not.toContain('from "@/ui/components"');
		expect(banner).toContain("mx-0 rounded-md border");
	});
});
