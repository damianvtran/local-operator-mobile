import type {
	AlertMeta,
	Message,
	TeamBridgeVisual,
	TeamBridgeVisualThresholdRule,
} from "@/team-bridge/contract";
import type { SemanticTone } from "@/ui/variants";
import {
	type AlertContextData,
	type AlertLabel,
	type AlertTextRun,
	parseAlertRoot,
	sanitizeSingleLine,
	shortFingerprint,
	sortAlertLabels,
	sortAlertLinks,
	type VerifiedAlertLink,
	verifyAlertLink,
} from "./alert-parser";
import { extractFallbackAlertVisuals } from "./alert-visuals-extractor";
import { sanitizeVisualThresholds } from "./bridge-visual-model";

export type { AlertContextData, AlertLabel, AlertTextRun, TeamBridgeVisual };
export { shortFingerprint };

const SEVERITY = /^sev([1-4])$/;
const TIGHT_UNITS = new Set([
	"%",
	"ms",
	"s",
	"m",
	"h",
	"d",
	"‰",
	"°",
	"°C",
	"°F",
]);

export type BridgeAlertLink = VerifiedAlertLink;

export type BridgeAlertRailTone =
	| "danger"
	| "warning"
	| "info"
	| "dim"
	| "success";

export type BridgeAlertClaim =
	| { kind: "unclaimed" }
	| {
			kind: "claimed" | "waiting" | "escalated";
			holder: string | undefined;
			owner: string | undefined;
	  };

function hasAlertMetaData(meta: AlertMeta): boolean {
	return Object.entries(meta).some(([key, value]) => {
		if (value === undefined) return false;
		if (key === "context" && typeof value === "object" && value !== null) {
			return Object.values(value).some((leaf) => leaf !== undefined);
		}
		if (key === "visuals" && Array.isArray(value)) {
			return value.length > 0;
		}
		return true;
	});
}

function projectClaim(
	claim: AlertMeta["claim_summary"],
): BridgeAlertClaim | null {
	if (!claim) return null;
	if (claim.state === "held") {
		return {
			kind: claim.waiting_approval === true ? "waiting" : "claimed",
			holder: sanitizeSingleLine(claim.holder_name),
			owner: sanitizeSingleLine(claim.owner_name),
		};
	}
	if (claim.state === "escalated") {
		return {
			kind: "escalated",
			holder: sanitizeSingleLine(claim.holder_name),
			owner: sanitizeSingleLine(claim.owner_name),
		};
	}
	if (claim.state === "released" || claim.state === "expired") {
		return { kind: "unclaimed" };
	}
	return null;
}

function sanitizeThresholdRule(
	rule: TeamBridgeVisualThresholdRule,
): TeamBridgeVisualThresholdRule {
	const label = sanitizeSingleLine(rule.label);
	return {
		level: rule.level,
		value: rule.value,
		...(rule.operator ? { operator: rule.operator } : {}),
		...(label ? { label } : {}),
	};
}

/** Defense-in-depth display sanitization for wire visuals (strips bidi/control
 * characters from every vendor string before rendering or copying). */
function sanitizeVisual(visual: TeamBridgeVisual): TeamBridgeVisual | null {
	const title = sanitizeSingleLine(visual.title);
	if (!title) return null;
	const subtitle = sanitizeSingleLine(visual.subtitle);
	const unit = sanitizeSingleLine(visual.unit);
	const window = sanitizeSingleLine(visual.window);
	const metric = sanitizeSingleLine(visual.metric);
	const common = {
		title,
		...(subtitle ? { subtitle } : {}),
		...(unit ? { unit } : {}),
		...(window ? { window } : {}),
		...(metric ? { metric } : {}),
	};

	switch (visual.kind) {
		case "timeseries": {
			const series = visual.series
				.map((s) => {
					const label = sanitizeSingleLine(s.label);
					if (!label) return null;
					return {
						label,
						values: s.values,
						...(s.tone ? { tone: s.tone } : {}),
					};
				})
				.filter((s): s is NonNullable<typeof s> => s !== null);
			if (series.length === 0) return null;
			const labels = visual.labels
				?.map((l) => sanitizeSingleLine(l) ?? "")
				.filter((l) => l.length > 0);
			if (visual.labels && labels?.length !== visual.labels.length) return null;
			const timestamps = visual.timestamps
				?.map((ts) => sanitizeSingleLine(ts) ?? "")
				.filter((ts) => ts.length > 0);
			if (
				visual.timestamps &&
				timestamps?.length !== visual.timestamps.length
			) {
				return null;
			}
			const thresholds = sanitizeVisualThresholds(
				visual.thresholds?.map(sanitizeThresholdRule),
			);
			return {
				kind: "timeseries",
				...common,
				...(timestamps ? { timestamps } : {}),
				...(labels ? { labels } : {}),
				series,
				...(visual.sparse ? { sparse: true } : {}),
				...(thresholds.length > 0 ? { thresholds } : {}),
				...(visual.current_value !== undefined
					? { current_value: visual.current_value }
					: {}),
				...(visual.breached_level
					? { breached_level: visual.breached_level }
					: {}),
				...(visual.min !== undefined ? { min: visual.min } : {}),
				...(visual.max !== undefined ? { max: visual.max } : {}),
			};
		}
		case "threshold": {
			const thresholds = sanitizeVisualThresholds(
				visual.thresholds.map(sanitizeThresholdRule),
			);
			if (thresholds.length === 0) return null;
			return {
				kind: "threshold",
				...common,
				thresholds,
				...(visual.current_value !== undefined
					? { current_value: visual.current_value }
					: {}),
				...(visual.breached_level
					? { breached_level: visual.breached_level }
					: {}),
				...(visual.min !== undefined ? { min: visual.min } : {}),
				...(visual.max !== undefined ? { max: visual.max } : {}),
			};
		}
		case "bar": {
			const items = visual.items
				.map((item) => {
					const label = sanitizeSingleLine(item.label);
					if (!label) return null;
					return {
						label,
						value: item.value,
						...(item.tone ? { tone: item.tone } : {}),
					};
				})
				.filter((item): item is NonNullable<typeof item> => item !== null);
			if (items.length === 0) return null;
			const thresholds = sanitizeVisualThresholds(
				visual.thresholds?.map(sanitizeThresholdRule),
			);
			return {
				kind: "bar",
				...common,
				items,
				...(visual.orientation ? { orientation: visual.orientation } : {}),
				...(visual.palette ? { palette: visual.palette } : {}),
				...(thresholds.length > 0 ? { thresholds } : {}),
				...(visual.min !== undefined ? { min: visual.min } : {}),
				...(visual.max !== undefined ? { max: visual.max } : {}),
			};
		}
		case "metrics": {
			const stats = visual.stats
				.map((stat) => {
					const label = sanitizeSingleLine(stat.label);
					if (!label) return null;
					const statUnit = sanitizeSingleLine(stat.unit);
					const deltaLabel = sanitizeSingleLine(stat.delta_label);
					return {
						label,
						value: stat.value,
						...(statUnit ? { unit: statUnit } : {}),
						...(stat.delta !== undefined ? { delta: stat.delta } : {}),
						...(deltaLabel ? { delta_label: deltaLabel } : {}),
						...(stat.tone ? { tone: stat.tone } : {}),
					};
				})
				.filter((stat): stat is NonNullable<typeof stat> => stat !== null);
			if (stats.length === 0) return null;
			return {
				kind: "metrics",
				...common,
				stats,
			};
		}
	}
}

function formatPlainValue(value: number, unit?: string): string {
	const num = Number.isInteger(value)
		? String(value)
		: String(Number(value.toFixed(3)));
	if (!unit || unit === "count") return num;
	return TIGHT_UNITS.has(unit) ? `${num}${unit}` : `${num} ${unit}`;
}

function formatPlainThresholds(
	thresholds: readonly TeamBridgeVisualThresholdRule[] | undefined,
	unit?: string,
): string {
	if (!thresholds?.length) return "";
	return thresholds
		.map((rule) => {
			const op = rule.operator ?? ">";
			const val = formatPlainValue(rule.value, unit);
			const prefix =
				rule.label ||
				(rule.level === "warning"
					? "Warn"
					: rule.level === "critical"
						? "Crit"
						: "Target");
			return `${prefix} ${op}${val}`;
		})
		.join(", ");
}

/** Concise deterministic 1-line plain-text summary for `<SelectableMessage>`
 * copy-all / text selection so copied alert text preserves every visual figure. */
export function formatAlertVisualPlainSummary(
	visual: TeamBridgeVisual,
): string {
	const winSuffix = visual.window ? ` (${visual.window})` : "";
	switch (visual.kind) {
		case "timeseries": {
			const firstSeries = visual.series[0];
			const lastPoint =
				visual.current_value ??
				firstSeries?.values.filter((v): v is number => v !== null).at(-1);
			const currentPart =
				lastPoint !== undefined
					? formatPlainValue(lastPoint, visual.unit)
					: `${firstSeries?.values.length ?? 0} pts`;
			const thrPart = formatPlainThresholds(visual.thresholds, visual.unit);
			return thrPart
				? `${visual.title}: ${currentPart} [${thrPart}]${winSuffix}`
				: `${visual.title}: ${currentPart}${winSuffix}`;
		}
		case "threshold": {
			const thrPart = formatPlainThresholds(visual.thresholds, visual.unit);
			if (visual.current_value !== undefined) {
				const cur = formatPlainValue(visual.current_value, visual.unit);
				return `${visual.title}: ${cur} [${thrPart}]${winSuffix}`;
			}
			return `${visual.title}: ${thrPart}${winSuffix}`;
		}
		case "bar": {
			const shown = visual.items.slice(0, 6);
			const pairs = shown
				.map(
					(item) =>
						`${item.label} ${formatPlainValue(item.value, visual.unit)}`,
				)
				.join(", ");
			const extra =
				visual.items.length > 6 ? ` (+${visual.items.length - 6} more)` : "";
			return `${visual.title}: ${pairs}${extra}${winSuffix}`;
		}
		case "metrics": {
			const pairs = visual.stats
				.map((stat) => {
					const val = formatPlainValue(stat.value, stat.unit ?? visual.unit);
					const delta =
						stat.delta !== undefined
							? ` (${stat.delta > 0 ? "+" : ""}${formatPlainValue(stat.delta, stat.unit ?? visual.unit)}${stat.delta_label ? ` ${stat.delta_label}` : ""})`
							: stat.delta_label
								? ` (${stat.delta_label})`
								: "";
					return `${stat.label} ${val}${delta}`;
				})
				.join(" · ");
			return `${visual.title}: ${pairs}${winSuffix}`;
		}
	}
}

/**
 * Rule-Only B2 anti-duplication (§5.1): when the card's ONLY visual is a
 * rule-only threshold AND Zone 3's concise preview is just a single-line restatement
 * of that same threshold (with no extra prose beyond line 0), suppress Zone 3's
 * redundant preview so Zone 3 keeps the headline and Zone 3.5 carries the structured
 * metric + condition chip + window.
 */
function shouldSuppressDuplicateConciseSummary(
	visuals: readonly TeamBridgeVisual[],
	headline: string | undefined,
	conciseSummary: string,
	hasDistinctFullSummary: boolean,
): boolean {
	if (visuals.length !== 1) return false;
	const only = visuals[0];
	if (only?.kind !== "threshold" || only.current_value !== undefined) {
		return false;
	}
	if (!headline || !conciseSummary || hasDistinctFullSummary) return false;
	if (conciseSummary.includes("\n")) return false;
	const lowerConcise = conciseSummary.toLowerCase();
	const lowerTitle = only.title.toLowerCase();
	if (!lowerConcise.includes(lowerTitle)) return false;
	return only.thresholds.some((rule) =>
		lowerConcise.includes(String(rule.value).toLowerCase()),
	);
}

export function bridgeAlertCard(
	message: Pick<Message, "origin" | "thread_root_id" | "alert_meta" | "body">,
	options: { bodyWithheld?: boolean } = {},
) {
	const meta = message.alert_meta;
	if (
		message.origin !== "integration" ||
		message.thread_root_id ||
		!message.body?.trim() ||
		!meta ||
		!hasAlertMetaData(meta)
	) {
		return null;
	}
	const rawSeverity = meta.severity?.trim().toLowerCase();
	const level = SEVERITY.exec(rawSeverity ?? "")?.[1];
	const rawStatus = meta.status?.trim().toLowerCase();
	const status =
		rawStatus === "firing" ||
		rawStatus === "mitigated" ||
		rawStatus === "resolved"
			? rawStatus
			: "unknown";
	const tone: SemanticTone =
		status === "resolved"
			? "success"
			: level === "1"
				? "danger"
				: level === "2"
					? "warning"
					: level === "3"
						? "info"
						: "neutral";
	const railTone: BridgeAlertRailTone = tone === "neutral" ? "dim" : tone;

	const total = meta.grouped_count;
	const group =
		meta.storm && total
			? { total, resolved: Math.min(meta.group_resolved_count ?? 0, total) }
			: null;
	const batchCount =
		meta.storm !== true && (total ?? 1) > 1 ? total : undefined;

	const verifiedLinks = new Map<string, BridgeAlertLink>();
	for (const link of meta.links ?? []) {
		const verified = link && verifyAlertLink(link);
		if (verified && !verifiedLinks.has(verified.url)) {
			verifiedLinks.set(verified.url, verified);
		}
	}

	const parsed = parseAlertRoot(message.body, meta);

	// H3 completeness: when bodyWithheld is true, visuals MUST strictly be [].
	// Otherwise prefer authoritative `meta.visuals` when non-empty; fall back to
	// the deterministic body/summary extractor for historical alerts.
	const wireVisuals = (meta.visuals ?? [])
		.map(sanitizeVisual)
		.filter((v): v is TeamBridgeVisual => v !== null)
		.slice(0, 4);
	const visuals: TeamBridgeVisual[] =
		options.bodyWithheld === true
			? []
			: wireVisuals.length > 0
				? wireVisuals
				: extractFallbackAlertVisuals({
						source: meta.source,
						severity: meta.severity,
						status: meta.status,
						title: parsed.rawTitle ?? parsed.headline,
						summary: parsed.rawSummary,
						bodyWithheld: options.bodyWithheld,
					});

	const suppressDuplicateConciseSummary = shouldSuppressDuplicateConciseSummary(
		visuals,
		parsed.headline,
		parsed.conciseSummary,
		parsed.hasDistinctFullSummary,
	);

	return {
		context: parsed.context,
		headline: parsed.headline,
		// Alias kept for existing callers/tests reading `card.title`.
		title: parsed.headline,
		ruleSubtitle: parsed.ruleSubtitle,
		conciseSummary: parsed.conciseSummaryRuns,
		fullSummary: parsed.fullSummaryRuns,
		conciseSummaryText: parsed.conciseSummary,
		fullSummaryText: parsed.fullSummary,
		hasHiddenBody: parsed.hasHiddenBody,
		hasDistinctFullSummary: parsed.hasDistinctFullSummary,
		suppressDuplicateConciseSummary,
		visuals,
		isProd: parsed.isProd,
		level,
		status,
		tone,
		railTone,
		group,
		batchCount,
		fireCount:
			!meta.storm && (meta.fire_count ?? 0) > 1 ? meta.fire_count : undefined,
		clock:
			status === "resolved"
				? meta.resolved_at
				: (meta.last_fired_at ?? meta.first_fired_at),
		isTest: meta.is_test === true,
		labels: sortAlertLabels(meta.labels),
		links: sortAlertLinks([...verifiedLinks.values()]),
		fingerprint: sanitizeSingleLine(meta.incident_key),
		claim: projectClaim(meta.claim_summary),
	};
}

export type BridgeAlertView = NonNullable<ReturnType<typeof bridgeAlertCard>>;
