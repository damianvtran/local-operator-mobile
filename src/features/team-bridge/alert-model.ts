import type { AlertMeta, Message } from "@/team-bridge/contract";
import type { SemanticTone } from "@/ui/variants";

const VENDOR_NAMES: Readonly<Record<string, string>> = {
	grafana: "Grafana",
	alertmanager: "Alertmanager",
	datadog: "Datadog",
	incidentio: "incident.io",
	generic: "Generic",
};

const DISPLAY_CONTROLS = /[\p{Cc}\p{Bidi_Control}]/gu;
const URL_UNSAFE = /[\s\\\p{Cc}\p{Cf}]/u;
const HTTPS_AUTHORITY =
	/^https:\/\/([a-z0-9.-]+)(?::([0-9]{1,5}))?(?=[/?#]|$)/i;
const DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const NUMERIC_END = /^(?:\d+|0x[\da-f]*)$/;
const IPV4_OCTET = /^(?:0|[1-9]\d{0,2})$/;
const HUB_ESCAPES = /\\([\\`*_[\]()<>#!|~{}&+=.-])/g;
const SUMMARY_STYLE = /`([^`\n]+)`|\*\*([^*\n]+)\*\*/g;
const DATADOG_HOST_NOTE =
	/\[\[([^[\]\n]+)\]\(((?:[a-z0-9-]+\.)+[a-z0-9-]+)\)\]/gi;
const DATADOG_RULE = /^[\t ]*- - -[\t ]*$/gm;
const ROOT_HEADER =
	/^\[(?:SEV[1-4]|ALERT)\] (?:FIRING|RESOLVED) · (.+?)(?: · [1-9]\d* alerts)?$/;
const SEVERITY = /^sev([1-4])$/;

type AlertLink = { label: string | undefined; host: string; url: string };

function displayText(value: string | undefined): string | undefined {
	return value?.replace(DISPLAY_CONTROLS, "").trim() || undefined;
}

/** RN's URL shim does not implement the WHATWG authority parser. Accept only
 * unambiguous ASCII DNS (the hub verifies and exposes its punycode form) or
 * canonical IPv4, HTTPS, and no credentials on every runtime. */
function verifiedLink(
	link: NonNullable<NonNullable<AlertMeta["links"]>[number]>,
): AlertLink | null {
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
		label: displayText(link.label),
		host: port && Number(port) !== 443 ? `${host}:${Number(port)}` : host,
		url: link.url,
	};
}

/** Reverse RenderRoot's punctuation escapes for DISPLAY ONLY. Nothing in this
 * body, including recognized vendor formatting, is passed to Markdown, link
 * handling, or a mention parser. Keep the hub's invisible @/www joiners. */
function canonicalText(text: string): string {
	return text.replace(HUB_ESCAPES, "$1");
}

export type AlertTextRun = { text: string; style?: "strong" | "code" };

/** Two non-interactive text styles are enough for Datadog's metric and no-data
 * prose. Unknown formatting (links, mentions, images, HTML, etc.) stays text. */
function summaryRuns(text: string): AlertTextRun[] {
	const runs: AlertTextRun[] = [];
	let end = 0;
	for (const match of text.matchAll(SUMMARY_STYLE)) {
		const marker = match[0][0];
		const before = text[match.index - 1];
		const after = text[match.index + match[0].length];
		if (before === "\\" || before === marker || after === marker) continue;
		if (match.index > end) runs.push({ text: text.slice(end, match.index) });
		runs.push(
			match[1] === undefined
				? { text: match[2] ?? "", style: "strong" }
				: { text: match[1], style: "code" },
		);
		end = match.index + match[0].length;
	}
	if (end < text.length) runs.push({ text: text.slice(end) });
	return runs;
}

function readBody(
	body: string,
	meta: AlertMeta,
): { title: string | undefined; summary: AlertTextRun[] } {
	const [header = "", title, ...rest] = body.split("\n");
	const source =
		meta.source && Object.hasOwn(VENDOR_NAMES, meta.source)
			? VENDOR_NAMES[meta.source]
			: undefined;
	const canonicalHeader = ROOT_HEADER.exec(header);
	// Don't infer a status from the text. A recognized RenderRoot envelope for
	// this vendor only describes how to split the immutable body for display.
	if (!title?.trim() || !source || canonicalHeader?.[1] !== source) {
		// RenderStormRoot is prose, not a two-line RenderRoot envelope.
		const storm =
			meta.storm && body.startsWith("[STORM] Alert burst in this channel. ");
		return {
			title: undefined,
			summary: [
				{ text: storm ? canonicalText(body.slice("[STORM] ".length)) : body },
			],
		};
	}
	// Strip only an exact trailing mirror of metadata we can still show. In
	// particular, a vendor summary line beginning with "Links:" is not a footer.
	const hosts = meta.links?.map((link) =>
		link && verifiedLink(link) ? link.host : null,
	);
	if (
		hosts?.length &&
		hosts.every(Boolean) &&
		canonicalText(rest.at(-1) ?? "").replaceAll("\u2060", "") ===
			`Links: ${hosts.join(", ")}`
	) {
		rest.pop();
	}
	const labels = meta.labels?.map(
		(label) => label && `${label.key}=${label.value}`,
	);
	if (
		labels?.length &&
		labels.every(Boolean) &&
		canonicalText(rest.at(-1) ?? "").replaceAll("\u2060", "") ===
			labels.join(" · ").normalize("NFC")
	) {
		rest.pop();
	}
	let summary = canonicalText(rest.join("\n").trim());
	if (meta.source === "datadog") {
		// Datadog's template emits a bracketed label/host note and an ASCII
		// divider. Retain the note as text and the divider as paragraph space;
		// neither obtains the link authority of the separate metadata action.
		summary = summary
			.replace(DATADOG_HOST_NOTE, "$1 ($2)")
			.replace(DATADOG_RULE, "");
	}
	return { title: canonicalText(title), summary: summaryRuns(summary) };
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
		!Object.values(meta).some((value) => value !== undefined)
	)
		return null;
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
	const total = meta.grouped_count;
	const group =
		meta.storm && total
			? { total, resolved: Math.min(meta.group_resolved_count ?? 0, total) }
			: null;
	const claim = meta.claim_summary;
	const links = new Map<string, AlertLink>();
	for (const link of meta.links ?? []) {
		const verified = link && verifiedLink(link);
		if (verified && !links.has(verified.url)) links.set(verified.url, verified);
	}
	return {
		...readBody(message.body, meta),
		level,
		status,
		tone,
		group,
		fireCount:
			!meta.storm && (meta.fire_count ?? 0) > 1 ? meta.fire_count : undefined,
		clock:
			status === "resolved"
				? meta.resolved_at
				: (meta.last_fired_at ?? meta.first_fired_at),
		isTest: meta.is_test === true,
		labels:
			meta.labels?.flatMap((label) => {
				const key = displayText(label?.key);
				return key ? [`${key}=${displayText(label?.value) ?? ""}`] : [];
			}) ?? [],
		links: [...links.values()],
		claim:
			claim?.state === "held"
				? {
						kind:
							claim.waiting_approval === true
								? ("waiting" as const)
								: ("claimed" as const),
						holder: displayText(claim.holder_name),
						owner: displayText(claim.owner_name),
					}
				: claim?.state === "released" || claim?.state === "expired"
					? { kind: "unclaimed" as const }
					: null,
	};
}

export type BridgeAlertView = NonNullable<ReturnType<typeof bridgeAlertCard>>;
