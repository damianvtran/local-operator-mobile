import type { AlertMeta, Message } from "@/team-bridge/contract";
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

export type { AlertContextData, AlertLabel, AlertTextRun };
export { shortFingerprint };

const SEVERITY = /^sev([1-4])$/;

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

export function bridgeAlertCard(
	message: Pick<Message, "origin" | "thread_root_id" | "alert_meta" | "body">,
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
