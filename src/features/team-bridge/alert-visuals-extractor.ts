/**
 * Deterministic fallback visual extractor for historical Team Bridge alerts
 * (Phase 2 Unified Spec §4 P3 & P4).
 *
 * When `alert_meta.visuals` is absent on pre-existing alerts, Desktop and
 * Mobile run the same strictly-guarded extractor against the sanitized alert
 * title/summary and pin parity via byte-identical `alert-visuals-vectors.json`.
 *
 * SECURITY & HONESTY INVARIANTS:
 * - Strictly returns `[]` when `bodyWithheld === true` (H3 completeness).
 * - Never fabricates synthetic multi-point curves from a single scalar or rule.
 * - Scans ONLY line 0 in Pass P4 (never paragraph 2+ runbook prose) and applies
 *   a strict pre-scan denylist so env tags, ticket IDs, pod hashes, dates,
 *   percentiles, and HTTP status codes are never mistaken for thresholds.
 */

import type {
	TeamBridgeVisual,
	TeamBridgeVisualThreshold,
	TeamBridgeVisualThresholdRule,
	TeamBridgeVisualTimeseries,
} from "@/team-bridge/contract";
import { sanitizeSingleLine } from "./alert-parser";

export type FallbackVisualInput = {
	source?: string;
	severity?: string;
	status?: string;
	title?: string;
	summary?: string;
	bodyWithheld?: boolean;
};

type ThresholdOperator = NonNullable<TeamBridgeVisualThresholdRule["operator"]>;

const NEWLINES = /\r\n?/g;
const HUB_ESCAPES = /\\([\\`*_[\]()<>#!|~{}&+=.-])/g;
const LEADING_BRACKET_RE = /^\[([^\]\n]{1,160})\](?:\s+|(?=\[))/;
const LEADING_ALERT_EMOJI =
	/^(?:(?:\u{1F534}|\u{1F7E0}|\u{1F7E1}|\u{1F7E2}|\u{1F6A8}|\u26A0\uFE0F?)\s*)+/u;
const TRAILING_PAREN_RE = /\s+\([^()\n]{1,64}\)\s*$/;
const K8S_RESOURCE_PREFIX_RE =
	/^(?:Platform\s+)?(?:Container|Pod|Deployment|StatefulSet|DaemonSet|Workload|CronJob|Job)\s+\S+(?:\s+\([^)\n]*\))?\s+/i;

const UNIT_ALIASES: Readonly<Record<string, string>> = {
	"%": "%",
	percent: "%",
	pct: "%",
	ms: "ms",
	msec: "ms",
	msecs: "ms",
	millisecond: "ms",
	milliseconds: "ms",
	s: "s",
	sec: "s",
	secs: "s",
	second: "s",
	seconds: "s",
	m: "m",
	min: "m",
	mins: "m",
	minute: "m",
	minutes: "m",
	h: "h",
	hr: "h",
	hrs: "h",
	hour: "h",
	hours: "h",
	d: "d",
	day: "d",
	days: "d",
	ratio: "ratio",
	b: "B",
	byte: "B",
	bytes: "B",
	kb: "KB",
	mb: "MB",
	gb: "GB",
	tb: "TB",
	kib: "KiB",
	mib: "MiB",
	gib: "GiB",
	"req/s": "req/s",
	rps: "req/s",
	"err/s": "err/s",
	"ops/s": "ops/s",
	count: "count",
	removal: "count",
	removals: "count",
	call: "count",
	calls: "count",
	event: "count",
	events: "count",
	error: "count",
	errors: "count",
	row: "count",
	rows: "count",
	message: "count",
	messages: "count",
	item: "count",
	items: "count",
	job: "count",
	jobs: "count",
	pod: "count",
	pods: "count",
};

const DURATION_MS: Readonly<Record<string, number>> = {
	ms: 1,
	s: 1_000,
	m: 60_000,
	h: 3_600_000,
	d: 86_400_000,
};

const DECIMAL_BYTES: Readonly<Record<string, number>> = {
	B: 1,
	KB: 1_000,
	MB: 1_000_000,
	GB: 1_000_000_000,
	TB: 1_000_000_000_000,
};

const BINARY_BYTES: Readonly<Record<string, number>> = {
	B: 1,
	KiB: 1024,
	MiB: 1024 ** 2,
	GiB: 1024 ** 3,
};

const CLOUDWATCH_REASON_RE =
	/Threshold Crossed:\s*(\d+)\s+(?:out\s+of\s+the\s+last\s+(\d+)\s+)?datapoints?\s+\[([^\]]+)\]\s+were\s+(greater\s+than\s+or\s+equal\s+to|greater\s+than|less\s+than\s+or\s+equal\s+to|less\s+than)\s+the\s+threshold\s+\((-?\d+(?:\.\d+)?)\)/i;
const CLOUDWATCH_POINT_RE =
	/(-?\d+(?:\.\d+)?)\s*\((\d{2})\/(\d{2})\/(\d{2})\s+(\d{2}):(\d{2}):(\d{2})\)/g;

const DD_CHANGE_RE =
	/The\s+change\s+in\s+\*\*([a-zA-Z0-9_.-]+)\*\*[^\n]*?for\s+a\s+\*\*(\d+[smhdw])\*\*\s+(?:avg|max|min|sum|last|count)\s+was\s+\*\*(>=|<=|>|<)\s*(-?\d+(?:,\d{3})*(?:\.\d+)?)\s*([%a-zA-Z/]*)\*\*\s+compared\s+to\s+\*\*(\d+[smhdw])\s+ago\*\*/i;
const DD_EVAL_RE =
	/\*\*([a-zA-Z0-9_.-]+)\*\*\s+over\s+\*\*[^*\n]+\*\*\s+was\s+\*\*(>=|<=|>|<)\s*(-?\d+(?:,\d{3})*(?:\.\d+)?)\s*([%a-zA-Z/]*)\*\*\s+(?:at\s+all\s+times\s+|on\s+average\s+|at\s+least\s+once\s+)?during\s+the\s+\*\*last\s+(\d+[smhdw])\*\*/i;
const DD_CURRENT_DELTA_LINE_RE =
	/^\s*[-*•]?\s*Current\s+metric\s+(?:value|delta)\s*:\s*`?(-?\d+(?:,\d{3})*(?:\.\d+)?)\s*([%a-zA-Z/]*)`?\s*$/im;
const DD_CURRENT_VAL_LINE_RE =
	/^\s*[-*•]?\s*Current\s+value\s*:\s*`?(-?\d+(?:,\d{3})*(?:\.\d+)?)\s*([%a-zA-Z/]*)`?\s*$/im;
const DD_CRIT_KV_LINE_RE =
	/^\s*[-*•]?\s*(?:Alert|Critical)\s+threshold\s*:\s*`?(>=|<=|>|<)?\s*(-?\d+(?:,\d{3})*(?:\.\d+)?)\s*([%a-zA-Z/]*)`?\s*$/im;
const DD_WARN_KV_LINE_RE =
	/^\s*[-*•]?\s*Warn(?:ing)?\s+threshold\s*:\s*`?(>=|<=|>|<)?\s*(-?\d+(?:,\d{3})*(?:\.\d+)?)\s*([%a-zA-Z/]*)`?\s*$/im;
const DD_TWO_STAGE_LINE_RE =
	/^\s*[-*•]?\s*(?:\*\*)?(WARNING|WARN|CRITICAL|CRIT|ALERT)(?:\*\*)?\s+at\s+(more\s+than|greater\s+than\s+or\s+equal\s+to|greater\s+than|at\s+least|less\s+than\s+or\s+equal\s+to|less\s+than|at\s+most|below|above|>=|<=|>|<)\s+(-?\d+(?:,\d{3})*(?:\.\d+)?)(?:\s+([%a-zA-Z/]+))?(?:\s+(?:in|over|for|during)\s+(.+))?$/i;

const P4A_PAIR_RE =
	/^(.+?)\s+(?:is|at|was|=|:)\s*(-?\d+(?:,\d{3})*(?:\.\d+)?)\s*([%a-zA-Z/]+)?\s*\(\s*(?:(?:alert|critical|warning|warn)?\s*threshold\s*)?(>=|<=|>|<)\s*(-?\d+(?:,\d{3})*(?:\.\d+)?)\s*([%a-zA-Z/]+)?\s*\)(?:\s+(?:for|in|over|during)\s+(.+?))?\.?$/i;
const P4B_BREACH_VERB_RE =
	/^(.+?)\s+(exceeded|exceeds|breached|reached|crossed|dropped\s+below|fell\s+below)\s+(-?\d+(?:,\d{3})*(?:\.\d+)?)(?:\s*([%a-zA-Z/]+))?(?:\s+of\s+limit)?(?:\s+(?:in|for|over|during)\s+(.+?))?\.?$/i;
const P4C_NOT_SUCCEEDED_RE =
	/^(?:.+?\s+)?(?:has\s+)?not\s+succeeded\s+(?:in|for)\s+(>=|>)?\s*(\d+(?:\.\d+)?)\s*(ms|msecs?|milliseconds?|s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?)\b/i;
const P4C_ABSENCE_RE =
	/^(.+?)\s+(absent|missing|stale|no\s+data)\s+(?:for|in)\s+(>=|>)?\s*(\d+(?:\.\d+)?)\s*(ms|msecs?|milliseconds?|s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?)\b/i;
const P4D_DIRECT_OP_RE =
	/^(.+?)\s*(>=|<=|>|<)\s*(-?\d+(?:,\d{3})*(?:\.\d+)?)\s*(%|ms|msecs?|milliseconds?|s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?|KiB|MiB|GiB|KB|MB|GB|TB|B|req\/s|err\/s|ops\/s|rps)(?:\s+of\s+limit)?(?:\s+(?:for|in|over|during)\s+(.+?))?\.?$/i;

const WARN_TITLE_RE = /^\s*\[(?:warn|warning)\b/i;
const SYNTHETIC_MONITOR_STATE_RE = /@monitor_state\b/i;
const TRAILING_PUNCT_RE = /[.,;:]+$/;
const LEADING_THE_LAST_RE = /^the\s+last\s+/i;
const LEADING_LAST_RE = /^last\s+/i;
const WORD_WINDOW_RE =
	/^(?:one|an|a)\s+(second|sec|minute|min|hour|hr|day|week)$/i;
const NUM_WINDOW_RE =
	/^(\d+)\s*(ms|s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?|w|weeks?)$/i;
const TRAILING_PREPOSITION_RE = /\s+(?:is|at|was|of|for|in)\s*$/i;
const TRAILING_SEPARATOR_RE = /[:\-–—\s]+$/;
const TRAILING_DOTS_RE = /\.+$/;
const ANGLE_OP_RE = /[<>]/;
const BARE_LONG_ID_RE = /^\d{7,}$/;
const ISO_DATE_PREFIX_RE = /^\d{4}-\d{2}-\d{2}/;
const WHITESPACE_COLLAPSE_RE = /\s+/g;

function unescapeVendorText(raw: string): string {
	return raw
		.replace(NEWLINES, "\n")
		.replaceAll("\u2060", "")
		.replace(HUB_ESCAPES, "$1");
}

function parseFiniteNumber(raw: string | undefined): number | undefined {
	if (!raw) return undefined;
	const cleaned = raw.replaceAll(",", "").trim();
	if (!cleaned) return undefined;
	const value = Number(cleaned);
	if (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER) {
		return undefined;
	}
	return value;
}

export function normalizeCanonicalUnit(raw: string | undefined): string {
	if (!raw) return "";
	const trimmed = raw.trim().replace(TRAILING_PUNCT_RE, "");
	if (!trimmed) return "";
	return UNIT_ALIASES[trimmed.toLowerCase()] ?? "";
}

function normalizeWindowToken(raw: string | undefined): string | undefined {
	if (!raw) return undefined;
	const cleaned = raw
		.trim()
		.replace(TRAILING_PUNCT_RE, "")
		.replace(LEADING_THE_LAST_RE, "")
		.replace(LEADING_LAST_RE, "")
		.trim();
	if (!cleaned) return undefined;
	const wordMatch = WORD_WINDOW_RE.exec(cleaned);
	if (wordMatch?.[1]) {
		const unit = wordMatch[1].toLowerCase();
		if (unit.startsWith("sec")) return "1s";
		if (unit.startsWith("min")) return "1m";
		if (unit.startsWith("h")) return "1h";
		if (unit.startsWith("d")) return "1d";
		if (unit.startsWith("w")) return "1w";
	}
	const numMatch = NUM_WINDOW_RE.exec(cleaned);
	if (!numMatch?.[1] || !numMatch[2]) return undefined;
	const rawUnit = numMatch[2].toLowerCase();
	const unit = rawUnit.startsWith("w")
		? "w"
		: normalizeCanonicalUnit(numMatch[2]);
	if (!unit) return undefined;
	return `${numMatch[1]}${unit}`;
}

function convertCompatibleUnit(
	value: number,
	fromUnit: string,
	toUnit: string,
): number | undefined {
	if (fromUnit === toUnit) return value;
	if (!fromUnit || !toUnit) return undefined;
	for (const table of [DURATION_MS, DECIMAL_BYTES, BINARY_BYTES]) {
		const fromFactor = table[fromUnit];
		const toFactor = table[toUnit];
		if (fromFactor !== undefined && toFactor !== undefined) {
			const converted = (value * fromFactor) / toFactor;
			return Number.isFinite(converted) ? converted : undefined;
		}
	}
	return undefined;
}

function stripLeadingBrackets(text: string): string {
	let current = text.replace(LEADING_ALERT_EMOJI, "").trim();
	for (;;) {
		const match = LEADING_BRACKET_RE.exec(current);
		if (!match) break;
		const rest = current.slice(match[0].length).trim();
		if (!rest) break;
		current = rest;
	}
	return current;
}

function cleanMetricTitle(raw: string): string {
	let cleaned = stripLeadingBrackets(raw)
		.replace(K8S_RESOURCE_PREFIX_RE, "")
		.replace(TRAILING_PREPOSITION_RE, "")
		.replace(TRAILING_SEPARATOR_RE, "")
		.trim();
	cleaned = sanitizeSingleLine(cleaned) ?? "";
	return cleaned;
}

function phraseToOperator(raw: string): ThresholdOperator {
	const normalized = raw
		.trim()
		.toLowerCase()
		.replace(WHITESPACE_COLLAPSE_RE, " ");
	switch (normalized) {
		case ">=":
		case "greater than or equal to":
		case "at least":
		case "reached":
			return ">=";
		case "<=":
		case "less than or equal to":
		case "at most":
			return "<=";
		case "<":
		case "less than":
		case "below":
		case "dropped below":
		case "fell below":
			return "<";
		default:
			return ">";
	}
}

function isBreached(
	value: number,
	threshold: TeamBridgeVisualThresholdRule,
): boolean {
	const op = threshold.operator ?? ">";
	switch (op) {
		case ">":
			return value > threshold.value;
		case ">=":
			return value >= threshold.value;
		case "<":
			return value < threshold.value;
		case "<=":
			return value <= threshold.value;
		case "==":
			return value === threshold.value;
		case "!=":
			return value !== threshold.value;
	}
}

function hasConsistentThresholdDirection(
	thresholds: readonly TeamBridgeVisualThresholdRule[],
): boolean {
	const warn = thresholds.find((t) => t.level === "warning");
	const crit = thresholds.find((t) => t.level === "critical");
	if (!warn || !crit) return true;
	const op = crit.operator ?? warn.operator ?? ">";
	if (op === "<" || op === "<=") return warn.value > crit.value;
	if (op === ">" || op === ">=") return warn.value < crit.value;
	return true;
}

function inferBreachedLevel(
	input: FallbackVisualInput,
	thresholds: readonly TeamBridgeVisualThresholdRule[],
	currentValue?: number,
): "ok" | "warning" | "critical" {
	if (currentValue !== undefined) {
		const crit = thresholds.find((t) => t.level === "critical");
		if (crit && isBreached(currentValue, crit)) return "critical";
		const warn = thresholds.find((t) => t.level === "warning");
		if (warn && isBreached(currentValue, warn)) return "warning";
		return "ok";
	}
	const hasWarn = thresholds.some((t) => t.level === "warning");
	const hasCrit = thresholds.some((t) => t.level === "critical");
	if (hasWarn && !hasCrit) return "warning";
	if (
		hasWarn &&
		(WARN_TITLE_RE.test(input.title ?? "") ||
			input.severity?.trim().toLowerCase() === "sev3")
	) {
		return "warning";
	}
	return "critical";
}

type ThresholdVisualFields = {
	title: string;
	subtitle?: string;
	unit?: string;
	window?: string;
	metric?: string;
	thresholds: TeamBridgeVisualThresholdRule[];
	current_value?: number;
	breached_level?: "ok" | "warning" | "critical";
	min?: number;
	max?: number;
};

function buildThresholdVisual(
	base: ThresholdVisualFields,
): TeamBridgeVisualThreshold {
	const out: TeamBridgeVisualThreshold = {
		kind: "threshold",
		title: base.title,
		thresholds: base.thresholds,
	};
	if (base.subtitle) out.subtitle = base.subtitle;
	if (base.unit) out.unit = base.unit;
	if (base.window) out.window = base.window;
	if (base.metric) out.metric = base.metric;
	if (base.current_value !== undefined) out.current_value = base.current_value;
	if (base.breached_level) out.breached_level = base.breached_level;
	if (base.min !== undefined) out.min = base.min;
	if (base.max !== undefined) out.max = base.max;
	return out;
}

function extractCloudWatch(
	input: FallbackVisualInput,
	summary: string,
	cleanTitle: string,
): TeamBridgeVisualTimeseries | TeamBridgeVisualThreshold | null {
	const match = CLOUDWATCH_REASON_RE.exec(summary);
	if (!match) return null;
	const crossedCount = Number(match[1]);
	const totalWindowPoints = match[2] ? Number(match[2]) : undefined;
	const rawPoints = match[3] ?? "";
	const operator = phraseToOperator(match[4] ?? "greater than");
	const thresholdValue = parseFiniteNumber(match[5]);
	if (thresholdValue === undefined) return null;

	const parsedPoints: { iso: string; ms: number; value: number }[] = [];
	for (const pt of rawPoints.matchAll(CLOUDWATCH_POINT_RE)) {
		const value = parseFiniteNumber(pt[1]);
		const day = Number(pt[2]);
		const month = Number(pt[3]);
		const year = 2000 + Number(pt[4]);
		const hour = Number(pt[5]);
		const minute = Number(pt[6]);
		const second = Number(pt[7]);
		if (
			value === undefined ||
			month < 1 ||
			month > 12 ||
			day < 1 ||
			day > 31 ||
			hour > 23 ||
			minute > 59 ||
			second > 59
		) {
			continue;
		}
		const ms = Date.UTC(year, month - 1, day, hour, minute, second);
		const date = new Date(ms);
		// Verify calendar round-trip (reject e.g. 31/02/26).
		if (
			date.getUTCFullYear() !== year ||
			date.getUTCMonth() !== month - 1 ||
			date.getUTCDate() !== day
		) {
			continue;
		}
		const iso = date.toISOString().replace(".000Z", "Z");
		parsedPoints.push({ iso, ms, value });
	}

	if (parsedPoints.length === 0) return null;
	parsedPoints.sort((a, b) => a.ms - b.ms);

	const title = cleanTitle || "CloudWatch metric";
	const thresholds: TeamBridgeVisualThresholdRule[] = [
		{ level: "critical", value: thresholdValue, operator },
	];
	const lastPoint = parsedPoints.at(-1);
	if (!lastPoint) return null;
	const breached_level = inferBreachedLevel(input, thresholds, lastPoint.value);

	if (parsedPoints.length === 1) {
		return buildThresholdVisual({
			title,
			thresholds,
			current_value: lastPoint.value,
			breached_level,
		});
	}

	const sparse =
		(totalWindowPoints !== undefined && crossedCount < totalWindowPoints) ||
		rawPoints.includes("...");
	const visual: TeamBridgeVisualTimeseries = {
		kind: "timeseries",
		title,
		timestamps: parsedPoints.map((p) => p.iso),
		series: [{ label: title, values: parsedPoints.map((p) => p.value) }],
		thresholds,
		current_value: lastPoint.value,
		breached_level,
	};
	if (sparse) visual.sparse = true;
	return visual;
}

function extractDatadog(
	input: FallbackVisualInput,
	summary: string,
	cleanTitle: string,
): TeamBridgeVisualThreshold | null {
	if (SYNTHETIC_MONITOR_STATE_RE.test(summary)) return null;

	const currentDeltaMatch =
		DD_CURRENT_DELTA_LINE_RE.exec(summary) ??
		DD_CURRENT_VAL_LINE_RE.exec(summary);
	const currentVal = parseFiniteNumber(currentDeltaMatch?.[1]);
	const currentUnit = normalizeCanonicalUnit(currentDeltaMatch?.[2]);

	const alignValueToUnit = (
		value: number | undefined,
		fromUnit: string,
		targetUnit: string,
	): number | undefined => {
		if (value === undefined) return undefined;
		if (!fromUnit || !targetUnit || fromUnit === targetUnit) return value;
		return convertCompatibleUnit(value, fromUnit, targetUnit);
	};

	// 1. Datadog change monitor
	const changeMatch = DD_CHANGE_RE.exec(summary);
	if (changeMatch) {
		const metric = sanitizeSingleLine(changeMatch[1]);
		const window = normalizeWindowToken(changeMatch[2]);
		const operator = phraseToOperator(changeMatch[3] ?? ">");
		const thresholdValue = parseFiniteNumber(changeMatch[4]);
		const evalUnit = normalizeCanonicalUnit(changeMatch[5]);
		const unit = evalUnit || currentUnit;
		const alignedCurrent = alignValueToUnit(currentVal, currentUnit, unit);
		if (metric && thresholdValue !== undefined) {
			const thresholds: TeamBridgeVisualThresholdRule[] = [
				{ level: "critical", value: thresholdValue, operator },
			];
			return buildThresholdVisual({
				title: metric,
				metric,
				window,
				unit: unit || undefined,
				current_value: alignedCurrent,
				breached_level: inferBreachedLevel(input, thresholds, alignedCurrent),
				thresholds,
				...(unit === "%" ? { min: 0, max: 100 } : {}),
			});
		}
	}

	// 2. Datadog standard metric evaluation line
	const evalMatch = DD_EVAL_RE.exec(summary);
	if (evalMatch) {
		const metric = sanitizeSingleLine(evalMatch[1]);
		const operator = phraseToOperator(evalMatch[2] ?? ">");
		const thresholdValue = parseFiniteNumber(evalMatch[3]);
		const evalUnit = normalizeCanonicalUnit(evalMatch[4]);
		const unit = evalUnit || currentUnit;
		const alignedCurrent = alignValueToUnit(currentVal, currentUnit, unit);
		const window = normalizeWindowToken(evalMatch[5]);
		if (metric && thresholdValue !== undefined) {
			const thresholds: TeamBridgeVisualThresholdRule[] = [];
			const warnKv = DD_WARN_KV_LINE_RE.exec(summary);
			const warnRawVal = parseFiniteNumber(warnKv?.[2]);
			const warnUnit = normalizeCanonicalUnit(warnKv?.[3]);
			const alignedWarn = alignValueToUnit(warnRawVal, warnUnit, unit);
			if (alignedWarn !== undefined) {
				thresholds.push({
					level: "warning",
					value: alignedWarn,
					operator: warnKv?.[1] ? phraseToOperator(warnKv[1]) : operator,
				});
			}
			thresholds.push({ level: "critical", value: thresholdValue, operator });
			const validThresholds = hasConsistentThresholdDirection(thresholds)
				? thresholds
				: [{ level: "critical" as const, value: thresholdValue, operator }];
			return buildThresholdVisual({
				title: metric,
				metric,
				window,
				unit: unit || undefined,
				current_value: alignedCurrent,
				breached_level: inferBreachedLevel(
					input,
					validThresholds,
					alignedCurrent,
				),
				thresholds: validThresholds,
				...(unit === "%" ? { min: 0, max: 100 } : {}),
			});
		}
	}

	// 3. Datadog explicit key-value threshold lines
	const critKv = DD_CRIT_KV_LINE_RE.exec(summary);
	const warnKv = DD_WARN_KV_LINE_RE.exec(summary);
	if (critKv || warnKv) {
		const critRawVal = parseFiniteNumber(critKv?.[2]);
		const critUnit = normalizeCanonicalUnit(critKv?.[3]);
		const warnRawVal = parseFiniteNumber(warnKv?.[2]);
		const warnUnit = normalizeCanonicalUnit(warnKv?.[3]);
		const unit = critUnit || warnUnit || currentUnit;
		const alignedCurrent = alignValueToUnit(currentVal, currentUnit, unit);
		const thresholds: TeamBridgeVisualThresholdRule[] = [];
		const alignedWarn = alignValueToUnit(warnRawVal, warnUnit, unit);
		if (alignedWarn !== undefined) {
			thresholds.push({
				level: "warning",
				value: alignedWarn,
				operator: warnKv?.[1] ? phraseToOperator(warnKv[1]) : ">",
			});
		}
		const alignedCrit = alignValueToUnit(critRawVal, critUnit, unit);
		if (alignedCrit !== undefined) {
			thresholds.push({
				level: "critical",
				value: alignedCrit,
				operator: critKv?.[1] ? phraseToOperator(critKv[1]) : ">",
			});
		}
		if (thresholds.length > 0 && hasConsistentThresholdDirection(thresholds)) {
			return buildThresholdVisual({
				title: cleanTitle || "Alert threshold",
				unit: unit || undefined,
				current_value: alignedCurrent,
				breached_level: inferBreachedLevel(input, thresholds, alignedCurrent),
				thresholds,
				...(unit === "%" ? { min: 0, max: 100 } : {}),
			});
		}
	}

	// 4. Datadog line-anchored two-stage trigger lines (strip trailing `: ...`
	// commentary first so historical rows/dates are never parsed).
	let warnRule: TeamBridgeVisualThresholdRule | undefined;
	let critRule: TeamBridgeVisualThresholdRule | undefined;
	let stageUnit = "";
	let stageWindow: string | undefined;
	for (const rawLine of summary.split("\n")) {
		const colonIdx = rawLine.indexOf(":");
		const candidate = (colonIdx > 0 ? rawLine.slice(0, colonIdx) : rawLine)
			.trim()
			.replace(TRAILING_DOTS_RE, "");
		const match = DD_TWO_STAGE_LINE_RE.exec(candidate);
		if (!match) continue;
		const levelToken = (match[1] ?? "").toUpperCase();
		const operator = phraseToOperator(match[2] ?? ">");
		const rawVal = parseFiniteNumber(match[3]);
		if (rawVal === undefined) continue;
		const rawUnit = normalizeCanonicalUnit(match[4]);
		const rawWin = normalizeWindowToken(match[5]);
		let value = rawVal;
		if (stageUnit && rawUnit && rawUnit !== stageUnit) {
			const converted = convertCompatibleUnit(rawVal, rawUnit, stageUnit);
			if (converted === undefined) continue;
			value = converted;
		} else if (!stageUnit && rawUnit) {
			stageUnit = rawUnit;
		}
		if (!stageWindow && rawWin) stageWindow = rawWin;
		if (levelToken === "WARNING" || levelToken === "WARN") {
			warnRule = { level: "warning", value, operator };
		} else {
			critRule = { level: "critical", value, operator };
		}
	}
	const stageThresholds = [warnRule, critRule].filter(
		(rule): rule is TeamBridgeVisualThresholdRule => rule !== undefined,
	);
	if (
		stageThresholds.length > 0 &&
		hasConsistentThresholdDirection(stageThresholds)
	) {
		const alignedCurrent = alignValueToUnit(currentVal, currentUnit, stageUnit);
		return buildThresholdVisual({
			title: cleanTitle || "Alert threshold",
			unit: stageUnit || undefined,
			window: stageWindow,
			current_value: alignedCurrent,
			breached_level: inferBreachedLevel(
				input,
				stageThresholds,
				alignedCurrent,
			),
			thresholds: stageThresholds,
			...(stageUnit === "%" ? { min: 0, max: 100 } : {}),
		});
	}

	return null;
}

function extractLineZeroSummary(
	input: FallbackVisualInput,
	summary: string,
	rawTitle: string,
): TeamBridgeVisualThreshold | null {
	const firstRawLine =
		summary
			.split("\n")
			.map((line) => line.trim())
			.find((line) => line.length > 0) ?? rawTitle.trim();
	if (!firstRawLine || SYNTHETIC_MONITOR_STATE_RE.test(firstRawLine)) {
		return null;
	}
	let line0 = stripLeadingBrackets(firstRawLine);
	// Strip trailing non-threshold parentheticals like `(Traefik log)` or `(ENG-3064)`,
	// while keeping threshold parentheticals like `(threshold >8s)` or `(>90%)`.
	const trailingParen = TRAILING_PAREN_RE.exec(line0);
	if (trailingParen && !ANGLE_OP_RE.test(trailingParen[0])) {
		line0 = line0.slice(0, trailingParen.index).trim();
	}
	if (!line0) return null;

	// Sub-pass 4a: Explicit Current + Threshold Pair
	const pairMatch = P4A_PAIR_RE.exec(line0);
	if (pairMatch) {
		const metric = cleanMetricTitle(pairMatch[1] ?? "");
		const curVal = parseFiniteNumber(pairMatch[2]);
		const curUnitRaw = normalizeCanonicalUnit(pairMatch[3]);
		const operator = phraseToOperator(pairMatch[4] ?? ">");
		const thrVal = parseFiniteNumber(pairMatch[5]);
		const thrUnitRaw = normalizeCanonicalUnit(pairMatch[6]);
		const window = normalizeWindowToken(pairMatch[7]);
		if (
			metric &&
			curVal !== undefined &&
			thrVal !== undefined &&
			(curUnitRaw || thrUnitRaw)
		) {
			const unit = thrUnitRaw || curUnitRaw;
			const current =
				curUnitRaw && thrUnitRaw && curUnitRaw !== thrUnitRaw
					? convertCompatibleUnit(curVal, curUnitRaw, thrUnitRaw)
					: curVal;
			if (current !== undefined) {
				const thresholds: TeamBridgeVisualThresholdRule[] = [
					{ level: "critical", value: thrVal, operator },
				];
				return buildThresholdVisual({
					title: metric,
					unit,
					window,
					current_value: current,
					breached_level: inferBreachedLevel(input, thresholds, current),
					thresholds,
					...(unit === "%" ? { min: 0, max: 100 } : {}),
				});
			}
		}
	}

	// Sub-pass 4b: Explicit Breach Verb Clause (MUST run before 4d!)
	const verbMatch = P4B_BREACH_VERB_RE.exec(line0);
	if (verbMatch) {
		const metric = cleanMetricTitle(verbMatch[1] ?? "");
		const operator = phraseToOperator(verbMatch[2] ?? "exceeded");
		const rawNum = verbMatch[3] ?? "";
		const thrVal = parseFiniteNumber(rawNum);
		const explicitUnit = normalizeCanonicalUnit(verbMatch[4]);
		const unit = explicitUnit || "count";
		const window = normalizeWindowToken(verbMatch[5]);
		// Reject bare unpunctuated 7+ digit IDs (e.g. account/monitor IDs) and
		// ISO-date fragments when no explicit unit is present.
		const numSearchStart =
			(verbMatch[1]?.length ?? 0) + (verbMatch[2]?.length ?? 0);
		const numOffset = line0.indexOf(rawNum, numSearchStart);
		const looksLikeBareId =
			!explicitUnit && BARE_LONG_ID_RE.test(rawNum) && !rawNum.includes(",");
		const looksLikeDate =
			numOffset >= 0 && ISO_DATE_PREFIX_RE.test(line0.slice(numOffset));
		if (metric && thrVal !== undefined && !looksLikeBareId && !looksLikeDate) {
			const thresholds: TeamBridgeVisualThresholdRule[] = [
				{ level: "critical", value: thrVal, operator },
			];
			return buildThresholdVisual({
				title: metric,
				unit,
				window,
				breached_level: inferBreachedLevel(input, thresholds),
				thresholds,
				...(unit === "%" ? { min: 0, max: 100 } : {}),
			});
		}
	}

	// Sub-pass 4c: Absence / Staleness Duration Clause
	const notSucceededMatch = P4C_NOT_SUCCEEDED_RE.exec(line0);
	if (notSucceededMatch) {
		const operator: ThresholdOperator = notSucceededMatch[1]
			? phraseToOperator(notSucceededMatch[1])
			: ">=";
		const thrVal = parseFiniteNumber(notSucceededMatch[2]);
		const unit = normalizeCanonicalUnit(notSucceededMatch[3]);
		if (thrVal !== undefined && unit) {
			const thresholds: TeamBridgeVisualThresholdRule[] = [
				{ level: "critical", value: thrVal, operator },
			];
			return buildThresholdVisual({
				title: "Time since last success",
				unit,
				breached_level: inferBreachedLevel(input, thresholds),
				thresholds,
			});
		}
	}

	const absenceMatch = P4C_ABSENCE_RE.exec(line0);
	if (absenceMatch) {
		const subject = cleanMetricTitle(absenceMatch[1] ?? "");
		const verb = (absenceMatch[2] ?? "").toLowerCase();
		const operator: ThresholdOperator = absenceMatch[3]
			? phraseToOperator(absenceMatch[3])
			: ">=";
		const thrVal = parseFiniteNumber(absenceMatch[4]);
		const unit = normalizeCanonicalUnit(absenceMatch[5]);
		if (subject && thrVal !== undefined && unit) {
			const title = verb === "absent" ? `${subject} absence` : subject;
			const thresholds: TeamBridgeVisualThresholdRule[] = [
				{ level: "critical", value: thrVal, operator },
			];
			return buildThresholdVisual({
				title,
				unit,
				breached_level: inferBreachedLevel(input, thresholds),
				thresholds,
			});
		}
	}

	// Sub-pass 4d: Direct Comparison Operator Clause (REQUIRES explicit canonical unit!)
	const directMatch = P4D_DIRECT_OP_RE.exec(line0);
	if (directMatch) {
		const metric = cleanMetricTitle(directMatch[1] ?? "");
		const operator = phraseToOperator(directMatch[2] ?? ">");
		const thrVal = parseFiniteNumber(directMatch[3]);
		const unit = normalizeCanonicalUnit(directMatch[4]);
		const window = normalizeWindowToken(directMatch[5]);
		if (metric && thrVal !== undefined && unit) {
			const thresholds: TeamBridgeVisualThresholdRule[] = [
				{ level: "critical", value: thrVal, operator },
			];
			return buildThresholdVisual({
				title: metric,
				unit,
				window,
				breached_level: inferBreachedLevel(input, thresholds),
				thresholds,
				...(unit === "%" ? { min: 0, max: 100 } : {}),
			});
		}
	}

	return null;
}

/**
 * Extract deterministic fallback visuals from an alert's body/summary when
 * `alert_meta.visuals` is absent (historical alerts). Strictly returns `[]`
 * when `bodyWithheld === true` (H3 completeness).
 */
export function extractFallbackAlertVisuals(
	input: FallbackVisualInput,
): TeamBridgeVisual[] {
	if (input.bodyWithheld === true) return [];
	const rawSummary = unescapeVendorText(input.summary ?? "").trim();
	const rawTitle = unescapeVendorText(input.title ?? "").trim();
	if (!rawSummary && !rawTitle) return [];

	const cleanTitle = stripLeadingBrackets(rawTitle);

	// Pass P3a: CloudWatch NewStateReason (inside Generic or Alertmanager)
	const cw = extractCloudWatch(input, rawSummary, cleanTitle);
	if (cw) return [cw];

	// Pass P3b: Datadog boilerplate extractors
	if (input.source === "datadog" || !input.source) {
		const dd = extractDatadog(input, rawSummary, cleanTitle);
		if (dd) return [dd];
	}

	// Pass P4: Strictly-guarded line-0 summary extractor
	const line0 = extractLineZeroSummary(input, rawSummary, rawTitle);
	if (line0) return [line0];

	return [];
}
