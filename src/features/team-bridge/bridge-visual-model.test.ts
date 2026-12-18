import { describe, expect, it } from "vitest";
import {
	buildPiecewisePaths,
	formatVisualValue,
	planBarDomain,
	planInPlotThresholdTags,
	planThresholdGaugeDomain,
	planTimeseriesDomain,
	planUnderTrackLabels,
	sanitizeVisualThresholds,
	timeseriesPlotHeight,
} from "./bridge-visual-model";

describe("bridge-visual-model pure geometry and invariants", () => {
	it("clamps mobile timeseries plot height and caps secondary visuals at 132px", () => {
		expect(timeseriesPlotHeight(260, false)).toBe(144);
		expect(timeseriesPlotHeight(320, false)).toBe(154);
		expect(timeseriesPlotHeight(420, false)).toBe(164);
		expect(timeseriesPlotHeight(320, true)).toBe(132);
	});

	it("drops contradictory warning/critical threshold pairs so inverted bands never render", () => {
		expect(
			sanitizeVisualThresholds([
				{ level: "warning", value: 90, operator: ">" },
				{ level: "critical", value: 50, operator: ">" },
				{ level: "info", value: 20, operator: ">" },
			]),
		).toEqual([{ level: "info", value: 20, operator: ">" }]);

		expect(
			sanitizeVisualThresholds([
				{ level: "warning", value: 10, operator: "<" },
				{ level: "critical", value: 20, operator: "<" },
			]),
		).toEqual([]);

		expect(
			sanitizeVisualThresholds([
				{ level: "warning", value: 25, operator: ">" },
				{ level: "critical", value: 250_000, operator: ">" },
			]),
		).toHaveLength(2);
	});

	it("protects timeseries curves from off-scale thresholds (> 3x active span)", () => {
		const domain = planTimeseriesDomain({
			kind: "timeseries",
			title: "Removals",
			unit: "count",
			timestamps: ["2026-12-13T15:00:00Z", "2026-12-13T15:05:00Z"],
			series: [{ label: "Removals", values: [20, 42] }],
			thresholds: [
				{ level: "warning", value: 25, operator: ">" },
				{ level: "critical", value: 250_000, operator: ">" },
			],
		});
		expect(domain.inScale.map((t) => t.level)).toEqual(["warning"]);
		expect(domain.offScale).toEqual([
			{
				rule: { level: "critical", value: 250_000, operator: ">" },
				direction: "up",
			},
		]);
		expect(domain.hi).toBeLessThan(100);
	});

	it("protects threshold B1 bullet gauges and bars from off-scale thresholds", () => {
		const gauge = planThresholdGaugeDomain({
			kind: "threshold",
			title: "Removals",
			unit: "count",
			current_value: 32,
			thresholds: [
				{ level: "warning", value: 25, operator: ">" },
				{ level: "critical", value: 250_000, operator: ">" },
			],
		});
		expect(gauge.inScale).toHaveLength(1);
		expect(gauge.offScale).toHaveLength(1);
		expect(gauge.offScale[0]?.direction).toBe("up");
		expect(gauge.hi).toBeLessThan(100);

		const bar = planBarDomain({
			kind: "bar",
			title: "Queue lag",
			items: [
				{ label: "a", value: 12 },
				{ label: "b", value: 30 },
			],
			thresholds: [{ level: "critical", value: 500, operator: ">" }],
		});
		expect(bar.inScale).toEqual([]);
		expect(bar.offScale).toHaveLength(1);
	});

	it("promotes threshold tags to keyRow at AX3, on off-scale, or on horizontal collision", () => {
		const rules = [
			{ level: "warning" as const, value: 8, operator: ">" as const },
			{ level: "critical" as const, value: 8.2, operator: ">" as const },
		];
		// AX3 always promotes to keyRow.
		expect(
			planInPlotThresholdTags({
				thresholds: rules,
				yOf: (v) => 120 - v * 10,
				plotWidth: 260,
				y0: 10,
				y1: 150,
				fontScale: 2,
				largeText: true,
				hasOffScale: false,
				formatTag: (r) => `${r.level} ${r.value}s`,
			}).mode,
		).toBe("keyRow");

		// Narrow width + vertically close warning/critical moves warning to left when it fits.
		const shifted = planInPlotThresholdTags({
			thresholds: rules,
			yOf: (v) => 120 - v * 10,
			plotWidth: 260,
			y0: 10,
			y1: 150,
			fontScale: 1,
			largeText: false,
			hasOffScale: false,
			formatTag: (r) => (r.level === "critical" ? "Crit 8.2s" : "Warn 8s"),
		});
		expect(shifted.mode).toBe("inPlot");
		expect(shifted.tags.find((t) => t.rule.level === "warning")?.side).toBe(
			"left",
		);
		expect(shifted.tags.find((t) => t.rule.level === "critical")?.side).toBe(
			"right",
		);

		// When left+right would horizontally collide, promote to keyRow.
		expect(
			planInPlotThresholdTags({
				thresholds: rules,
				yOf: (v) => 120 - v * 10,
				plotWidth: 130,
				y0: 10,
				y1: 150,
				fontScale: 1,
				largeText: false,
				hasOffScale: false,
				formatTag: (r) => `${r.level} threshold ${r.value}s`,
			}).mode,
		).toBe("keyRow");
	});

	it("relaxes under-track labels and collapses to keyRow on collision or AX3", () => {
		const roomy = planUnderTrackLabels({
			items: [
				{ key: "w", text: "Warn 50%", level: "warning", x: 120 },
				{ key: "c", text: "Crit 90%", level: "critical", x: 240 },
			],
			trackWidth: 300,
			fontScale: 1,
			largeText: false,
			hasOffScale: false,
		});
		expect(roomy.mode).toBe("underTrack");
		expect(roomy.boxes).toHaveLength(2);

		const ax3 = planUnderTrackLabels({
			items: [{ key: "c", text: "Crit 90%", level: "critical", x: 240 }],
			trackWidth: 300,
			fontScale: 1.8,
			largeText: true,
			hasOffScale: false,
		});
		expect(ax3.mode).toBe("keyRow");
	});

	it("builds piecewise-linear paths broken at null gaps without cubic splines", () => {
		const { linePath, areaPath } = buildPiecewisePaths(
			[
				{ x: 10, y: 80 },
				{ x: 40, y: 60 },
				null,
				{ x: 100, y: 40 },
				{ x: 130, y: 20 },
			],
			120,
		);
		expect(linePath).toBe("M10.0 80.0 L40.0 60.0 M100.0 40.0 L130.0 20.0");
		expect(linePath).not.toMatch(/[CcQqSs]/);
		expect(areaPath).toContain("L40.0 120.0 L10.0 120.0 Z");
		expect(areaPath).toContain("L130.0 120.0 L100.0 120.0 Z");
	});

	it("formats tight units, spaced units, and omits count suffix cleanly", () => {
		expect(formatVisualValue(8, "s", "en")).toBe("8s");
		expect(formatVisualValue(94.2, "%", "en")).toBe("94.2%");
		expect(formatVisualValue(250_000, "count", "en", { compact: true })).toBe(
			"250K",
		);
		expect(formatVisualValue(42, "req/s", "en")).toBe("42 req/s");
	});
});
