import { describe, expect, it } from "vitest";
import type { TeamBridgeVisual } from "@/team-bridge/contract";
import { extractFallbackAlertVisuals } from "./alert-visuals-extractor";
import fixture from "./alert-visuals-vectors.json";

type VisualGoldenVector = {
	id: string;
	source: string;
	severity: string;
	status: string;
	title: string;
	summary: string;
	expected: TeamBridgeVisual | null;
};

describe("Shared golden alert visuals vectors (alert-visuals-vectors.json)", () => {
	const vectors = fixture.vectors as unknown as VisualGoldenVector[];

	it("pins all 20 golden vectors", () => {
		expect(vectors).toHaveLength(20);
	});

	it.each(vectors)(
		"$id ($source)",
		({ source, severity, status, title, summary, expected }) => {
			const visuals = extractFallbackAlertVisuals({
				source,
				severity,
				status,
				title,
				summary,
			});
			if (expected === null) {
				expect(visuals).toEqual([]);
			} else {
				expect(visuals).toHaveLength(1);
				expect(visuals[0]).toEqual(expected);
			}
		},
	);

	it("strictly returns [] when bodyWithheld is true (H3 gate)", () => {
		const sample = vectors[0];
		if (!sample) throw new Error("missing sample vector");
		expect(
			extractFallbackAlertVisuals({
				source: sample.source,
				severity: sample.severity,
				status: sample.status,
				title: sample.title,
				summary: sample.summary,
				bodyWithheld: true,
			}),
		).toEqual([]);
	});

	it("handles Datadog explicit key-value thresholds and converts compatible units in 4a", () => {
		const ddKv = extractFallbackAlertVisuals({
			source: "datadog",
			severity: "sev2",
			status: "firing",
			title: "[Triggered] Checkout latency",
			summary:
				"Current value: `1850ms`\nWarn threshold: > 1000ms\nAlert threshold: > 1500ms",
		});
		expect(ddKv).toEqual([
			{
				kind: "threshold",
				title: "Checkout latency",
				unit: "ms",
				current_value: 1850,
				breached_level: "critical",
				thresholds: [
					{ level: "warning", value: 1000, operator: ">" },
					{ level: "critical", value: 1500, operator: ">" },
				],
			},
		]);

		const converted = extractFallbackAlertVisuals({
			source: "alertmanager",
			severity: "sev1",
			status: "firing",
			title: "LatencyHigh",
			summary: "API p99 latency is 1500ms (threshold >1s) for 5m",
		});
		expect(converted).toEqual([
			{
				kind: "threshold",
				title: "API p99 latency",
				unit: "s",
				window: "5m",
				current_value: 1.5,
				breached_level: "critical",
				thresholds: [{ level: "critical", value: 1, operator: ">" }],
			},
		]);

		// Incompatible units (ms vs %) are rejected cleanly.
		expect(
			extractFallbackAlertVisuals({
				source: "alertmanager",
				severity: "sev2",
				status: "firing",
				title: "MixedUnits",
				summary: "API latency is 500ms (threshold >80%)",
			}),
		).toEqual([]);
	});

	it("never fabricates a timeseries from a single CloudWatch datapoint", () => {
		const single = extractFallbackAlertVisuals({
			source: "generic",
			severity: "sev1",
			status: "firing",
			title: "ALB 5XX",
			summary:
				"Threshold Crossed: 1 out of the last 1 datapoint [9.2 (13/12/26 15:31:00)] were greater than the threshold (5.0).",
		});
		expect(single).toEqual([
			{
				kind: "threshold",
				title: "ALB 5XX",
				current_value: 9.2,
				breached_level: "critical",
				thresholds: [{ level: "critical", value: 5, operator: ">" }],
			},
		]);
	});

	it("converts compatible Datadog units (ms/s), drops cross-family mixes, and handles non-BMP prefixes safely", () => {
		// Compatible units in Datadog eval clause: 1500ms current vs 1s threshold -> 1.5s vs 1s
		const ddEval = extractFallbackAlertVisuals({
			source: "datadog",
			severity: "sev2",
			status: "firing",
			title: "API latency",
			summary:
				"**http.latency** over **env:prod** was **> 1s** during the **last 5m**\nCurrent value: 1500ms",
		});
		expect(ddEval).toEqual([
			{
				kind: "threshold",
				title: "http.latency",
				metric: "http.latency",
				unit: "s",
				window: "5m",
				current_value: 1.5,
				breached_level: "critical",
				thresholds: [{ level: "critical", value: 1, operator: ">" }],
			},
		]);

		// Compatible units in Datadog KV + two-stage: current 1500ms, warn 800ms, crit 1s
		const ddKv = extractFallbackAlertVisuals({
			source: "datadog",
			severity: "sev1",
			status: "firing",
			title: "DB query latency",
			summary:
				"Current value: 1500ms\nWarning threshold: > 800ms\nCritical threshold: > 1s",
		});
		expect(ddKv).toEqual([
			{
				kind: "threshold",
				title: "DB query latency",
				unit: "s",
				current_value: 1.5,
				breached_level: "critical",
				thresholds: [
					{ level: "warning", value: 0.8, operator: ">" },
					{ level: "critical", value: 1, operator: ">" },
				],
			},
		]);

		// Cross-family unit mix (ms vs %) drops incompatible current_value rather than mixing scales.
		const ddCross = extractFallbackAlertVisuals({
			source: "datadog",
			severity: "sev2",
			status: "firing",
			title: "Mixed monitor",
			summary:
				"**http.errors** over **env:prod** was **> 5%** during the **last 5m**\nCurrent value: 250ms",
		});
		expect(ddCross).toEqual([
			{
				kind: "threshold",
				title: "http.errors",
				metric: "http.errors",
				unit: "%",
				window: "5m",
				min: 0,
				max: 100,
				breached_level: "critical",
				thresholds: [{ level: "critical", value: 5, operator: ">" }],
			},
		]);

		// Non-BMP surrogate pair before a P4b breach verb clause keeps UTF-16 index alignment.
		const surrogatePrefix = extractFallbackAlertVisuals({
			source: "generic",
			severity: "sev2",
			status: "firing",
			title: "Error rate",
			summary: "\u{1D400} checkout error rate exceeded 5%",
		});
		expect(surrogatePrefix).toEqual([
			{
				kind: "threshold",
				title: "\u{1D400} checkout error rate",
				unit: "%",
				min: 0,
				max: 100,
				breached_level: "critical",
				thresholds: [{ level: "critical", value: 5, operator: ">" }],
			},
		]);

		// Surrogate pair before an ISO date still ignores the date year as a threshold.
		const surrogateIsoDate = extractFallbackAlertVisuals({
			source: "generic",
			severity: "sev2",
			status: "firing",
			title: "Release notice",
			summary: "\u{1D400} incident exceeded 2026-12-13 window",
		});
		expect(surrogateIsoDate).toEqual([]);
	});
});
