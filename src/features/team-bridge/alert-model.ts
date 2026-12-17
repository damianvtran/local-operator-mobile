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
} from "./alert-parser";

export type { AlertContextData, AlertLabel, AlertTextRun };
export { shortFingerprint };

const URL_UNSAFE = /[\s\\\p{Cc}\p{Cf}]/u;
const HTTPS_AUTHORITY =
	/^https:\/\/([a-z0-9.-]+)(?::([0-9]{1,5}))?(?=[/?#]|$)/i;
const DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const NUMERIC_END = /^(?:\d+|0x[\da-f]*)$/;
const IPV4_OCTET = /^(?:0|[1-9]\d{0,2})$/;
const SEVERITY = /^sev([1-4])$/;

export type BridgeAlertLink = {
	label: string | undefined;
	host: string;
	url: string;
};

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

/** RN's URL shim does not implement the WHATWG authority parser. Accept only
 * unambiguous ASCII DNS (the hub verifies and exposes its punycode form) or
 * canonical IPv4, HTTPS, and no credentials on every runtime. */
function verifiedLink(
	link: NonNullable<NonNullable<AlertMeta["links"]>[number]>,
): BridgeAlertLink | null {
	if (URL_UNSAFE.test(link.url)) return null;
	const [, authorityHost, port] = HTTPS_AUTHORITY.exec(link.url) ?? [];
	const host = authorityHost?.toLowerCase();
	if (!host || host !== link.host.toLowerCase()) return null;
	if (port && (Number(port) < 1 || Number(port) > 65535)) return null;
	const parts = (host.endsWith(".") ? host.slice(0, -1) : host).split(".");
	if (!parts.every((part) => DNS_LABEL.test(part))) return null;
	// Some URL parsers reinterpret numeric names/aliases as a different IPv4
	// host. Only accept an explicitly written, canonical dotted IPv4 name.
	if (
		NUMERIC_END.test(parts.at(-1) ?? "") &&
		(host !== parts.join(".") ||
			parts.length !== 4 ||
			!parts.every((part) => IPV4_OCTET.test(part) && Number(part) <= 255))
	)
		return null;
	return {
		label: sanitizeSingleLine(link.label),
		host: port && Number(port) !== 443 ? `${host}:${Number(port)}` : host,
		url: link.url,
	};
}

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
		const verified = link && verifiedLink(link);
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
