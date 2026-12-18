/**
 * Deterministic alert parser and display-hygiene pipeline shared in design
 * with Desktop (`local-operator-ui`) and backed by `alert-parser-vectors.json`.
 *
 * SECURITY INVARIANTS (S-28, S-30, S-35):
 * - Zero dependency on Markdown, HTML, or mention linkifiers. Only plain text
 *   plus non-interactive inline `strong` and `code` runs are produced.
 * - All vendor-derived strings strip C0/C1 control characters, Unicode bidi
 *   controls, and invisible format characters (`\p{Cf}`), preserving `\n`,
 *   `\t`, and the hub's `\u2060` defang joiners in multi-line summaries.
 * - Clickable link authority belongs exclusively to verified `alert_meta.links`,
 *   never to anything parsed out of titles, summaries, or labels.
 */

export type AlertTextRun = { text: string; style?: "strong" | "code" };

export type AlertLabel = { key: string; value: string };

export type AlertLinkCandidate = {
	label?: string | null;
	host: string;
	url: string;
};

export type VerifiedAlertLink = {
	label: string | undefined;
	host: string;
	url: string;
};

export type AlertContextWire = {
	service?: string;
	environment?: string;
	cluster?: string;
	region?: string;
	namespace?: string;
	resource?: string;
	resource_kind?: string;
	rule?: string;
	team?: string;
	feature?: string;
};

export type AlertContextData = {
	service?: string;
	environment?: string;
	cluster?: string;
	region?: string;
	namespace?: string;
	resource?: string;
	resourceKind?: string;
	rule?: string;
	team?: string;
	feature?: string;
};

export type AlertParserMetaInput = {
	source?: string;
	severity?: string;
	status?: string;
	storm?: boolean;
	title?: string;
	summary?: string;
	context?: AlertContextWire;
	labels?: readonly (AlertLabel | null | undefined)[];
	links?: readonly (AlertLinkCandidate | null | undefined)[];
	visuals?: readonly ({ title?: string } | null | undefined)[];
};

export type ParsedAlertRoot = {
	context: AlertContextData;
	rawTitle: string | undefined;
	rawSummary: string;
	headline: string | undefined;
	ruleSubtitle: string | undefined;
	conciseSummary: string;
	fullSummary: string;
	conciseSummaryRuns: AlertTextRun[];
	fullSummaryRuns: AlertTextRun[];
	hasHiddenBody: boolean;
	hasDistinctFullSummary: boolean;
	isProd: boolean;
};

const VENDOR_NAMES: Readonly<Record<string, string>> = {
	grafana: "Grafana",
	alertmanager: "Alertmanager",
	datadog: "Datadog",
	incidentio: "incident.io",
	generic: "Generic",
};

const NEWLINES = /\r\n?/g;
const SINGLE_LINE_BREAKS = /[\r\n]+/g;
const DISPLAY_CONTROLS = /[\p{Cc}\p{Cf}\p{Bidi_Control}]/gu;
const MULTILINE_CONTROLS =
	/(?![\n\t])\p{Cc}|(?!\u2060)[\p{Cf}\p{Bidi_Control}]/gu;
const WHITESPACE = /\s+/g;
const HAS_WHITESPACE = /\s/;
const BLANK_LINE_SPLIT = /\n{2,}/;
const COLLAPSE_BLANK_LINES = /\n{3,}/g;

const HUB_ESCAPES = /\\([\\`*_[\]()<>#!|~{}&+=.-])/g;
const SUMMARY_STYLE = /`([^`\n]+)`|\*\*([^*\n]+)\*\*/g;
const ROOT_HEADER =
	/^\[(?:SEV[1-4]|ALERT)\] (?:FIRING|RESOLVED) · (.+?)(?: · [1-9]\d* alerts)?$/;

const URL_UNSAFE = /[\s\\\p{Cc}\p{Cf}]/u;
const HTTPS_AUTHORITY =
	/^https:\/\/([a-z0-9.-]+)(?::([0-9]{1,5}))?(?=[/?#]|$)/i;
const DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const NUMERIC_END = /^(?:\d+|0x[\da-f]*)$/;
const IPV4_OCTET = /^(?:0|[1-9]\d{0,2})$/;

const STRICT_ENV_RE =
	/^(?:prod(?:uction)?|prd|staging|stg|qa|dev(?:elopment)?|sandbox|preprod|uat|canary)(?:[-_][a-z0-9-]+)?$/i;
const ORTHOGONAL_ROLLOUT_RE = /^(?:canary|blue|green|preview)$/i;
const PROD_ENV_RE = /^(?:prod(?:uction)?|prd)(?:[-_].+)?$/i;

const SIDECAR_CONTAINERS = new Set([
	"istio-proxy",
	"envoy",
	"linkerd-proxy",
	"otel-collector",
	"fluent-bit",
	"vector",
	"datadog-agent",
	"cloud-sql-proxy",
	"vault-agent",
	"permit-renewer",
	"main",
	"app",
	"server",
	"worker",
	"web",
	"proxy",
	"init",
]);

const K8S_POD_SUFFIXES: readonly RegExp[] = [
	/-[a-f0-9]{7,10}-[bcdfghjklmnpqrstvwxz2456789]{5}$/,
	/-\d{7,10}-[a-z0-9]{5}$/,
	/-[bcdfghjklmnpqrstvwxz2456789]{5}$/,
	/-\d{1,3}$/,
];

const WORKLOAD_OWNER_KEYS = [
	"pod",
	"pod_name",
	"kube_pod_name",
	"kube_cronjob",
	"cronjob",
	"job_name",
	"job",
	"kube_job",
] as const;

const RESOURCE_GROUPS: readonly {
	readonly keys: readonly string[];
	readonly kind: string | undefined;
}[] = [
	{ keys: ["kube_cronjob", "cronjob"], kind: "cronjob" },
	{
		keys: ["dimension_queuename", "queue", "queue_name", "sqs_queue"],
		kind: "queue",
	},
	{ keys: ["scraper", "scraper_name", "scraper_group"], kind: "scraper" },
	{ keys: ["pod", "pod_name", "kube_pod_name"], kind: "pod" },
	{
		keys: ["container", "container_name", "kube_container_name"],
		kind: "container",
	},
	{
		keys: [
			"deployment",
			"kube_deployment",
			"statefulset",
			"daemonset",
			"job_name",
			"kube_job",
		],
		kind: "workload",
	},
	{
		keys: ["dimension_dbinstanceidentifier", "db_instance", "database", "db"],
		kind: "db",
	},
	{ keys: ["host", "hostname", "node", "kube_node", "instance"], kind: "host" },
	{ keys: ["resource", "target"], kind: undefined },
];

// Anchored leading bracket tokens must be followed by whitespace or another
// opening bracket so Markdown-shaped `[click](https://...)` stays untouched.
const LEADING_BRACKET_RE = /^\[([^\]\n]{1,160})\](?:\s+|(?=\[))/;
const PRIORITY_BRACKET_RE =
	/^(?:P[1-5]|SEV-?[1-4]|S[1-4]|CRITICAL|HIGH|WARNING|INFO)$/i;
const TRANSITION_BRACKET_RE =
	/^(?:Triggered|Re-?Triggered|Renotify|Warn|Warning|No Data|Recovered|Resolved|OK|Alert)$/i;
const TRANSITION_ON_BRACKET_RE =
	/^(?:Triggered|Re-?Triggered|Warn|Warning|Recovered|Resolved|No Data)\s+on\s+\{[^}]*\}$/i;
const GENERIC_SCOPE_BRACKETS = new Set([
	"infra",
	"k8s",
	"k8",
	"aws",
	"gcp",
	"azure",
]);
const LOWER_SLUG_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const COMPOUND_SLUG_RE = /^[a-z0-9]+(?:[-_][a-z0-9]+)+$/;
const MACHINE_ID_RE = /^[A-Za-z][A-Za-z0-9_:-]{2,}$/;
const GRAFANA_PAREN_TITLE_RE = /^\([^)]+\)$/;

const DATADOG_HOST_NOTE =
	/\[\[([^[\]\n]+)\]\(((?:[a-z0-9-]+\.)+[a-z0-9-]+)\)\]/gi;
const DATADOG_DIVIDER_RE = /^[\t ]*- - -[\t ]*$/;
const DATADOG_DIVIDER_GLOBAL = /^[\t ]*- - -[\t ]*$/gm;
// Match one or more whitespace-separated Datadog notification handles on a line;
// `@` and `[\t ]` are disjoint from handle characters so matching stays linear-time.
const DD_HANDLE_LINE =
	/^[\t ]*@\u2060?(?:webhook|slack|pagerduty|opsgenie|msteams|teams|email|jira|servicenow|case|incident|team|handle)-[A-Za-z0-9._:/-]+(?:[\t ]+@\u2060?(?:webhook|slack|pagerduty|opsgenie|msteams|teams|email|jira|servicenow|case|incident|team|handle)-[A-Za-z0-9._:/-]+)*[\t ]*$/i;
const DD_IMAGE_STUB_LINE = /^\s*\[!\[[^\]]*\]\([^)]+\)\]\([^)]+\)\s*$/;
const DD_FOOTER_LINK_LINE =
	/^\s*(?:\[\[[^\]]+\]\([^)]+\)\](?:\s*[·•|]\s*)?)+\s*$/;
const DD_TRIGGERED_AT_LINE = /^\s*The monitor was last triggered at .+\.\s*$/i;
const DD_EVAL_LINE =
	/^(?:\*\*[a-zA-Z0-9_.-]+\*\*\s+over\s+\*\*|The\s+\*\*(?:max|min|avg|sum|count|value)\s+of\s+|No data was received for\s+|The monitor evaluated\s+)/i;
const LEADING_ALERT_EMOJI = /^(?:(?:🔴|🟠|🟡|🟢|🚨|⚠️|⚠)\s*)+/u;

const LONG_CONCISE_THRESHOLD = 300;
const PROMOTED_SUMMARY_MAX = 160;
const STORM_PREFIX = "[STORM] ";

const PRIORITY_LABEL_KEYS: readonly string[] = [
	"service",
	"service_name",
	"dd_service",
	"app",
	"app_kubernetes_io_name",
	"environment",
	"env",
	"rollout",
	"cluster",
	"kube_cluster_name",
	"region",
	"aws_region",
	"namespace",
	"kube_namespace",
	"kube_cronjob",
	"cronjob",
	"pod",
	"kube_pod_name",
	"container",
	"kube_container_name",
	"dimension_queuename",
	"queue",
	"scraper_group",
	"host",
	"hostname",
	"feature",
	"team",
	"signal",
	"alertname",
];

const PRIORITY_LABEL_RANK = new Map(
	PRIORITY_LABEL_KEYS.map((key, index) => [key, index]),
);

const DEMOTED_LABEL_KEYS = new Set([
	"minerva_alert",
	"prometheus",
	"managed_by",
	"managed_key",
	"change",
	"incident",
	"incident_id",
	"severity",
	"priority",
	"infra",
]);

const VENDOR_LINK_LABELS = new Set([
	"monitor",
	"datadog",
	"grafana",
	"alertmanager",
	"incident.io",
	"source",
	"related logs",
	"logs",
]);

function compareCodeUnits(left: string, right: string): number {
	return left < right ? -1 : left > right ? 1 : 0;
}

export function sanitizeSingleLine(
	value: string | null | undefined,
): string | undefined {
	if (typeof value !== "string") return undefined;
	const cleaned = value
		.replace(SINGLE_LINE_BREAKS, " ")
		.replace(DISPLAY_CONTROLS, "")
		.trim();
	return cleaned.length > 0 ? cleaned : undefined;
}

function sanitizeMultiLine(value: string | null | undefined): string {
	if (typeof value !== "string") return "";
	return value.replace(NEWLINES, "\n").replace(MULTILINE_CONTROLS, "").trim();
}

/** Reverse RenderRoot's punctuation escapes for DISPLAY ONLY. */
function canonicalText(text: string): string {
	return text.replace(HUB_ESCAPES, "$1");
}

/** RN's URL shim does not implement the WHATWG authority parser. Accept only
 * unambiguous ASCII DNS (the hub verifies and exposes its punycode form) or
 * canonical IPv4, HTTPS, and no credentials on every runtime. Shared by both
 * envelope stripping and card link projection so S-28 checks cannot drift. */
export function verifyAlertLink(
	link: AlertLinkCandidate,
): VerifiedAlertLink | null {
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
	) {
		return null;
	}
	return {
		label: sanitizeSingleLine(link.label),
		host: port && Number(port) !== 443 ? `${host}:${Number(port)}` : host,
		url: link.url,
	};
}

function labelMap(
	labels: readonly (AlertLabel | null | undefined)[] | undefined,
): Map<string, string> {
	const map = new Map<string, string>();
	for (const label of labels ?? []) {
		if (!label) continue;
		const key = sanitizeSingleLine(label.key);
		const value = sanitizeSingleLine(label.value);
		if (!key || !value) continue;
		const lower = key.toLowerCase();
		if (!map.has(lower)) map.set(lower, value);
	}
	return map;
}

function firstLabel(
	map: ReadonlyMap<string, string>,
	keys: readonly string[],
): string | undefined {
	for (const key of keys) {
		const value = map.get(key);
		if (value) return value;
	}
	return undefined;
}

function stripK8sPodSuffix(pod: string): string {
	for (const pattern of K8S_POD_SUFFIXES) {
		const stripped = pod.replace(pattern, "");
		if (stripped !== pod && stripped.length >= 2) return stripped;
	}
	return pod;
}

function refineEnvironmentWithRollout(
	env: string,
	rollout: string | undefined,
): string {
	if (!rollout || ORTHOGONAL_ROLLOUT_RE.test(rollout)) return env;
	const lowerEnv = env.toLowerCase();
	const lowerRollout = rollout.toLowerCase();
	if (
		lowerRollout.startsWith(`${lowerEnv}-`) ||
		lowerRollout.startsWith(`${lowerEnv}_`)
	) {
		return rollout;
	}
	return env;
}

function compactContext(ctx: AlertContextData): AlertContextData {
	const out: AlertContextData = {};
	if (ctx.service) out.service = ctx.service;
	if (ctx.environment) out.environment = ctx.environment;
	if (ctx.cluster) out.cluster = ctx.cluster;
	if (ctx.region) out.region = ctx.region;
	if (ctx.namespace) out.namespace = ctx.namespace;
	if (ctx.resource) {
		out.resource = ctx.resource;
		if (ctx.resourceKind) out.resourceKind = ctx.resourceKind;
	}
	if (ctx.rule) out.rule = ctx.rule;
	if (ctx.team) out.team = ctx.team;
	if (
		ctx.feature &&
		(!ctx.service || ctx.feature.toLowerCase() !== ctx.service.toLowerCase())
	) {
		out.feature = ctx.feature;
	}
	return out;
}

export function extractAlertContext(
	labels: readonly (AlertLabel | null | undefined)[] | undefined,
): AlertContextData {
	const map = labelMap(labels);
	if (map.size === 0) return {};

	const rollout = map.get("rollout");
	let environment = map.get("environment");
	if (environment) {
		environment = refineEnvironmentWithRollout(environment, rollout);
	} else {
		const env = map.get("env");
		if (env) {
			environment = refineEnvironmentWithRollout(env, rollout);
		} else if (rollout && STRICT_ENV_RE.test(rollout)) {
			environment = rollout;
		} else {
			environment = firstLabel(map, [
				"deployment_environment",
				"deploy_env",
				"dd_env",
				"kube_env",
			]);
			if (!environment) {
				const stage = map.get("stage");
				if (stage && STRICT_ENV_RE.test(stage)) environment = stage;
			}
		}
	}

	let service =
		firstLabel(map, [
			"service",
			"service_name",
			"dd_service",
			"kube_service",
		]) ??
		firstLabel(map, [
			"app",
			"app_name",
			"app_kubernetes_io_name",
			"kube_app_name",
			"kube_app",
		]) ??
		firstLabel(map, ["component", "application", "workload"]) ??
		firstLabel(map, [
			"deployment",
			"kube_deployment",
			"statefulset",
			"kube_stateful_set",
			"daemonset",
			"kube_daemon_set",
			"kube_ownerref_name",
		]);

	if (!service) {
		const container = firstLabel(map, [
			"container",
			"container_name",
			"kube_container_name",
		]);
		const hasWorkloadOwner = WORKLOAD_OWNER_KEYS.some((key) => map.has(key));
		if (
			container &&
			(!hasWorkloadOwner || !SIDECAR_CONTAINERS.has(container.toLowerCase()))
		) {
			service = container;
		}
	}
	if (!service) {
		const pod = firstLabel(map, ["pod", "pod_name", "kube_pod_name"]);
		if (pod) service = stripK8sPodSuffix(pod);
	}
	if (!service) {
		service =
			firstLabel(map, [
				"kube_cronjob",
				"cronjob",
				"job_name",
				"job",
				"kube_job",
			]) ?? firstLabel(map, ["feature", "domain"]);
	}

	const cluster = firstLabel(map, [
		"cluster",
		"kube_cluster_name",
		"kubernetes_cluster",
		"eks_cluster",
		"eks_eksctl_cluster_name",
		"k8s_cluster",
		"cluster_name",
	]);
	const region = firstLabel(map, [
		"region",
		"aws_region",
		"cloud_region",
		"availability_zone",
		"az",
		"zone",
	]);
	const namespace = firstLabel(map, [
		"namespace",
		"kube_namespace",
		"kubernetes_namespace",
		"k8s_namespace",
		"k8s_namespace_name",
		"exported_namespace",
	]);

	let resource: string | undefined;
	let resourceKind: string | undefined;
	const serviceLower = service?.toLowerCase();
	for (const group of RESOURCE_GROUPS) {
		const candidate = firstLabel(map, group.keys);
		if (!candidate) continue;
		if (serviceLower && candidate.toLowerCase() === serviceLower) continue;
		resource = candidate;
		resourceKind = group.kind;
		break;
	}

	const rule = firstLabel(map, [
		"alertname",
		"rule",
		"rule_name",
		"monitor_name",
		"alert_rule",
		"signal",
	]);
	const team = firstLabel(map, [
		"team",
		"owner",
		"squad",
		"owning_team",
		"service_team",
	]);
	const feature = firstLabel(map, [
		"feature",
		"domain",
		"product",
		"grafana_folder",
	]);

	return compactContext({
		service,
		environment,
		cluster,
		region,
		namespace,
		resource,
		resourceKind,
		rule,
		team,
		feature,
	});
}

export function isProdEnvironment(
	environment: string | null | undefined,
): boolean {
	if (!environment) return false;
	return PROD_ENV_RE.test(environment.trim());
}

/** `7a3c9f…e1d2`: enough to match a vendor's id by eye, short enough for the disclosure bar. */
export function shortFingerprint(value: string): string {
	return value.length <= 12 ? value : `${value.slice(0, 6)}…${value.slice(-4)}`;
}

export function cleanAlertTitle(
	rawTitle: string,
	context: AlertContextData = {},
	labels?: readonly (AlertLabel | null | undefined)[],
	source?: string,
): { title: string; context: AlertContextData } {
	let cleaned = sanitizeSingleLine(rawTitle) ?? "";
	const nextContext: AlertContextData = { ...context };
	const map = labelMap(labels);
	const scopeValues = new Set<string>(GENERIC_SCOPE_BRACKETS);
	for (const value of [
		nextContext.service,
		nextContext.environment,
		nextContext.cluster,
		nextContext.namespace,
		nextContext.team,
		nextContext.feature,
		nextContext.region,
		map.get("env"),
		map.get("environment"),
		map.get("rollout"),
		map.get("service"),
		map.get("cluster"),
		map.get("namespace"),
		map.get("team"),
		map.get("feature"),
		map.get("infra"),
	]) {
		if (value) scopeValues.add(value.toLowerCase());
	}

	for (;;) {
		const match = LEADING_BRACKET_RE.exec(cleaned);
		if (!match) break;
		const remainder = cleaned.slice(match[0].length).trim();
		if (remainder.replace(WHITESPACE, "").length < 3) break;
		const token = (match[1] ?? "").trim();
		if (!token) break;

		if (
			PRIORITY_BRACKET_RE.test(token) ||
			TRANSITION_BRACKET_RE.test(token) ||
			TRANSITION_ON_BRACKET_RE.test(token)
		) {
			cleaned = remainder;
			continue;
		}
		if (HAS_WHITESPACE.test(token)) break;

		const lower = token.toLowerCase();
		if (scopeValues.has(lower)) {
			cleaned = remainder;
			continue;
		}
		if (!nextContext.environment && STRICT_ENV_RE.test(token)) {
			nextContext.environment = token;
			scopeValues.add(lower);
			cleaned = remainder;
			continue;
		}
		if (
			!nextContext.service &&
			((source === "datadog" && LOWER_SLUG_RE.test(token)) ||
				COMPOUND_SLUG_RE.test(token))
		) {
			nextContext.service = token;
			scopeValues.add(lower);
			cleaned = remainder;
			continue;
		}
		break;
	}

	return { title: cleaned, context: compactContext(nextContext) };
}

export function cleanAlertSummary(
	rawSummary: string,
	options: { source?: string } = {},
): { concise: string; full: string; hasHiddenBody: boolean } {
	const sanitized = sanitizeMultiLine(rawSummary);
	if (!sanitized) return { concise: "", full: "", hasHiddenBody: false };

	const isDatadog = options.source === "datadog";
	const full = (
		isDatadog
			? sanitized
					.replace(DATADOG_HOST_NOTE, "$1 ($2)")
					.replace(DATADOG_DIVIDER_GLOBAL, "")
			: sanitized
	)
		.replace(COLLAPSE_BLANK_LINES, "\n\n")
		.trim();

	let conciseBase = full;
	if (isDatadog) {
		const lines = sanitized.split("\n");
		const filtered: string[] = [];
		for (const line of lines) {
			if (
				DD_HANDLE_LINE.test(line) ||
				DD_IMAGE_STUB_LINE.test(line) ||
				DATADOG_DIVIDER_RE.test(line) ||
				DD_FOOTER_LINK_LINE.test(line) ||
				DD_TRIGGERED_AT_LINE.test(line)
			) {
				// Preserve paragraph breaks when boilerplate sits between blocks.
				if (filtered.length > 0 && filtered.at(-1) !== "") filtered.push("");
				continue;
			}
			filtered.push(line);
		}
		const evalIndex = filtered.findIndex((line) =>
			DD_EVAL_LINE.test(line.trim()),
		);
		const keptLines =
			evalIndex > 0 &&
			filtered.slice(0, evalIndex).some((l) => l.trim().length > 0)
				? filtered.slice(0, evalIndex)
				: filtered;
		conciseBase = keptLines
			.join("\n")
			.replace(DATADOG_HOST_NOTE, "$1 ($2)")
			.replace(COLLAPSE_BLANK_LINES, "\n\n")
			.trim();
	}

	const paragraphs = conciseBase
		.split(BLANK_LINE_SPLIT)
		.map((paragraph) => paragraph.trim())
		.filter(Boolean);
	const concise = (paragraphs[0] ?? "").replace(LEADING_ALERT_EMOJI, "").trim();
	const fullComparable = full.replace(LEADING_ALERT_EMOJI, "").trim();
	const hasHiddenBody =
		full.length > 0 &&
		(fullComparable !== concise || concise.length > LONG_CONCISE_THRESHOLD);

	return { concise, full, hasHiddenBody };
}

/** Two non-interactive text styles are enough for vendor metric/log prose.
 * Unknown formatting (links, mentions, images, HTML, etc.) stays plain text. */
export function parseAlertTextRuns(text: string): AlertTextRun[] {
	if (!text) return [];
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

function labelTier(keyLower: string): { tier: number; rank: number } {
	const priorityRank = PRIORITY_LABEL_RANK.get(keyLower);
	if (priorityRank !== undefined) return { tier: 0, rank: priorityRank };
	if (DEMOTED_LABEL_KEYS.has(keyLower)) return { tier: 2, rank: 0 };
	return { tier: 1, rank: 0 };
}

export function sortAlertLabels(
	labels: readonly (AlertLabel | null | undefined)[] | undefined,
): AlertLabel[] {
	const seen = new Set<string>();
	const cleaned: AlertLabel[] = [];
	for (const label of labels ?? []) {
		if (!label) continue;
		const key = sanitizeSingleLine(label.key);
		if (!key) continue;
		const value = sanitizeSingleLine(label.value) ?? "";
		const dedupe = `${key}\0${value}`;
		if (seen.has(dedupe)) continue;
		seen.add(dedupe);
		cleaned.push({ key, value });
	}
	return cleaned.sort((left, right) => {
		const leftLower = left.key.toLowerCase();
		const rightLower = right.key.toLowerCase();
		const leftTier = labelTier(leftLower);
		const rightTier = labelTier(rightLower);
		if (leftTier.tier !== rightTier.tier) return leftTier.tier - rightTier.tier;
		if (leftTier.rank !== rightTier.rank) return leftTier.rank - rightTier.rank;
		const byKey = compareCodeUnits(leftLower, rightLower);
		if (byKey !== 0) return byKey;
		return compareCodeUnits(left.value, right.value);
	});
}

function linkTier(label: string | null | undefined): number {
	const normalized = label?.trim().toLowerCase() ?? "";
	if (!normalized) return 6;
	if (normalized === "runbook" || normalized.startsWith("runbook ")) return 0;
	if (normalized === "dashboard" || normalized.startsWith("dashboard ")) {
		return 1;
	}
	if (normalized === "panel" || normalized.startsWith("panel ")) return 2;
	if (VENDOR_LINK_LABELS.has(normalized)) return 3;
	if (normalized === "silence" || normalized.startsWith("silence ")) return 4;
	if (normalized === "call" || normalized.startsWith("call ")) return 5;
	return 6;
}

export function sortAlertLinks<T extends { label?: string | null }>(
	links: readonly T[],
): T[] {
	return [...links].sort(
		(left, right) => linkTier(left.label) - linkTier(right.label),
	);
}

function mergeContext(
	structured: AlertContextWire | undefined,
	fallback: AlertContextData,
): AlertContextData {
	const wire: AlertContextData = {
		service: sanitizeSingleLine(structured?.service),
		environment: sanitizeSingleLine(structured?.environment),
		cluster: sanitizeSingleLine(structured?.cluster),
		region: sanitizeSingleLine(structured?.region),
		namespace: sanitizeSingleLine(structured?.namespace),
		resource: sanitizeSingleLine(structured?.resource),
		resourceKind: sanitizeSingleLine(structured?.resource_kind),
		rule: sanitizeSingleLine(structured?.rule),
		team: sanitizeSingleLine(structured?.team),
		feature: sanitizeSingleLine(structured?.feature),
	};
	const service = wire.service ?? fallback.service;
	let resource = wire.resource;
	let resourceKind = wire.resource ? wire.resourceKind : undefined;
	if (
		!resource &&
		fallback.resource &&
		(!service || fallback.resource.toLowerCase() !== service.toLowerCase())
	) {
		resource = fallback.resource;
		resourceKind = fallback.resourceKind;
	}
	return compactContext({
		service,
		environment: wire.environment ?? fallback.environment,
		cluster: wire.cluster ?? fallback.cluster,
		region: wire.region ?? fallback.region,
		namespace: wire.namespace ?? fallback.namespace,
		resource,
		resourceKind,
		rule: wire.rule ?? fallback.rule,
		team: wire.team ?? fallback.team,
		feature: wire.feature ?? fallback.feature,
	});
}

function splitStormBody(body: string): {
	title: string | undefined;
	summary: string;
} {
	const stripped = sanitizeMultiLine(
		canonicalText(body.slice(STORM_PREFIX.length)),
	);
	if (!stripped) return { title: undefined, summary: "" };
	const newlineIdx = stripped.indexOf("\n");
	if (newlineIdx > 0) {
		return {
			title: sanitizeSingleLine(stripped.slice(0, newlineIdx)),
			summary: stripped.slice(newlineIdx + 1).trim(),
		};
	}
	const sentenceIdx = stripped.indexOf(". ");
	if (sentenceIdx > 0 && sentenceIdx <= 120) {
		return {
			title: sanitizeSingleLine(stripped.slice(0, sentenceIdx)),
			summary: stripped.slice(sentenceIdx + 2).trim(),
		};
	}
	return { title: undefined, summary: stripped };
}

function stripRenderRootEnvelope(
	body: string,
	meta: AlertParserMetaInput,
): {
	recognized: boolean;
	title: string | undefined;
	summary: string;
} {
	const normalized = body.replace(NEWLINES, "\n");
	if (meta.storm === true && normalized.startsWith(STORM_PREFIX)) {
		return { recognized: true, ...splitStormBody(normalized) };
	}

	const [header = "", rawTitleLine, ...rest] = normalized.split("\n");
	const sourceName =
		meta.source && Object.hasOwn(VENDOR_NAMES, meta.source)
			? VENDOR_NAMES[meta.source]
			: undefined;
	const canonicalHeader = ROOT_HEADER.exec(header);
	if (
		!rawTitleLine?.trim() ||
		!sourceName ||
		canonicalHeader?.[1] !== sourceName
	) {
		return {
			recognized: false,
			title: undefined,
			summary: sanitizeMultiLine(normalized),
		};
	}

	const verifiedHosts = meta.links?.map((link) =>
		link && verifyAlertLink(link) ? link.host : null,
	);
	if (
		verifiedHosts?.length &&
		verifiedHosts.every(Boolean) &&
		canonicalText(rest.at(-1) ?? "").replaceAll("\u2060", "") ===
			`Links: ${verifiedHosts.join(", ")}`
	) {
		rest.pop();
	}

	const rawLabels = meta.labels?.map(
		(label) => label && `${label.key}=${label.value}`,
	);
	if (
		rawLabels?.length &&
		rawLabels.every(Boolean) &&
		canonicalText(rest.at(-1) ?? "").replaceAll("\u2060", "") ===
			rawLabels.join(" · ").normalize("NFC")
	) {
		rest.pop();
	}

	const visualTitles = (meta.visuals ?? [])
		.map((visual) => sanitizeSingleLine(visual?.title))
		.filter((title): title is string => Boolean(title));
	if (visualTitles.length > 0) {
		// RenderRoot emits one neutralized `Visual: <title>...` line per
		// non-body-derived visual strictly between Summary and Labels. Pop at most
		// `meta.visuals.length` matching trailing mirror lines so unrelated summary
		// prose that starts with `Visual: ` stays intact.
		const remaining = [...visualTitles];
		let popped = 0;
		while (popped < visualTitles.length && rest.length > 0) {
			const candidate = canonicalText(rest.at(-1) ?? "")
				.replaceAll("\u2060", "")
				.trim();
			if (!candidate.startsWith("Visual: ")) break;
			const payload = candidate.slice("Visual: ".length);
			const matchIndex = remaining.findIndex(
				(title) =>
					payload === title ||
					payload.startsWith(`${title} `) ||
					payload.startsWith(`${title}:`) ||
					payload.startsWith(`${title} ·`) ||
					payload.startsWith(`${title} (`),
			);
			if (matchIndex === -1) break;
			remaining.splice(matchIndex, 1);
			rest.pop();
			popped += 1;
		}
	}

	return {
		recognized: true,
		title: sanitizeSingleLine(canonicalText(rawTitleLine)),
		summary: sanitizeMultiLine(canonicalText(rest.join("\n").trim())),
	};
}

/** When an upgraded backend promotes line 1 of an Alertmanager summary into
 * `alert_meta.title` while leaving `RenderRoot` unchanged for S-25, strip that
 * promoted line from `envelope.summary` before fallback or extra-detail checks
 * so 1-line alerts never duplicate the headline and 2-line alerts never set a
 * bogus `hasHiddenBody`. */
function stripPromotedLeadingLine(text: string, title: string): string {
	if (!text || !title) return text;
	const normalizedTitle = title.replace(LEADING_ALERT_EMOJI, "").trim();
	if (!normalizedTitle) return text;
	const lines = text.split("\n");
	const firstLine = (lines[0] ?? "").replace(LEADING_ALERT_EMOJI, "").trim();
	if (firstLine === normalizedTitle) {
		return lines.slice(1).join("\n").trim();
	}
	return text;
}

export function parseAlertRoot(
	body: string,
	meta: AlertParserMetaInput = {},
): ParsedAlertRoot {
	const fallbackContext = extractAlertContext(meta.labels);
	let context = mergeContext(meta.context, fallbackContext);

	const envelope = stripRenderRootEnvelope(body, meta);
	const structuredTitle = sanitizeSingleLine(meta.title);
	const structuredSummary = sanitizeMultiLine(meta.summary);

	let headline: string | undefined;
	let ruleSubtitle: string | undefined;
	let promoteFromGrafanaStub = false;

	if (structuredTitle) {
		headline = structuredTitle;
		if (
			context.rule &&
			MACHINE_ID_RE.test(context.rule) &&
			envelope.title === context.rule &&
			headline !== context.rule
		) {
			ruleSubtitle = context.rule;
		}
	} else if (envelope.title) {
		const cleaned = cleanAlertTitle(
			envelope.title,
			context,
			meta.labels,
			meta.source,
		);
		headline = cleaned.title || undefined;
		context = cleaned.context;
		if (
			meta.source === "grafana" &&
			headline &&
			GRAFANA_PAREN_TITLE_RE.test(headline) &&
			context.rule
		) {
			headline = context.rule;
			promoteFromGrafanaStub = true;
		}
	}

	const rawEnvelopeSummary =
		structuredTitle && envelope.recognized
			? stripPromotedLeadingLine(envelope.summary, structuredTitle)
			: envelope.summary;
	const bodySummary = cleanAlertSummary(rawEnvelopeSummary, {
		source: envelope.recognized ? meta.source : undefined,
	});
	let conciseSummary: string;
	let fullSummary: string;
	let hasHiddenBody: boolean;

	if (structuredSummary) {
		const metaSummary = cleanAlertSummary(structuredSummary, {
			source: meta.source,
		});
		conciseSummary = metaSummary.concise;
		const anchor = metaSummary.concise.slice(0, 24);
		const bodyHasExtraDetail =
			envelope.recognized &&
			bodySummary.full.length > metaSummary.full.length &&
			((anchor.length > 0 && bodySummary.full.includes(anchor)) ||
				meta.source === "datadog");
		if (bodyHasExtraDetail) {
			fullSummary = bodySummary.full;
			hasHiddenBody = true;
		} else {
			fullSummary = metaSummary.full;
			hasHiddenBody = metaSummary.hasHiddenBody;
		}
	} else {
		conciseSummary = bodySummary.concise;
		fullSummary = bodySummary.full;
		hasHiddenBody = bodySummary.hasHiddenBody;
	}

	// Alertmanager / Prometheus machine-identifier (or Grafana parenthesized
	// stub) promotion: lift a concise first human summary line into the headline
	// and keep the rule grep-able as `ruleSubtitle`.
	if (
		headline &&
		(MACHINE_ID_RE.test(headline) || promoteFromGrafanaStub) &&
		conciseSummary
	) {
		const conciseLines = conciseSummary.split("\n");
		const firstLine = conciseLines[0]?.trim() ?? "";
		if (firstLine.length >= 1 && firstLine.length <= PROMOTED_SUMMARY_MAX) {
			ruleSubtitle = headline;
			if (!context.rule)
				context = compactContext({ ...context, rule: headline });
			headline = firstLine;
			conciseSummary = conciseLines.slice(1).join("\n").trim();

			const fullLines = fullSummary.split("\n");
			const fullFirst = (fullLines[0] ?? "")
				.replace(LEADING_ALERT_EMOJI, "")
				.trim();
			if (fullFirst === firstLine) {
				fullSummary = fullLines.slice(1).join("\n").trim();
			}
			const fullComparable = fullSummary
				.replace(LEADING_ALERT_EMOJI, "")
				.trim();
			hasHiddenBody =
				fullSummary.length > 0 &&
				(fullComparable !== conciseSummary ||
					conciseSummary.length > LONG_CONCISE_THRESHOLD);
		}
	}

	const fullComparable = fullSummary.replace(LEADING_ALERT_EMOJI, "").trim();
	const hasDistinctFullSummary =
		fullSummary.length > 0 && fullComparable !== conciseSummary;

	return {
		context,
		rawTitle: structuredTitle ?? envelope.title,
		rawSummary: structuredSummary || envelope.summary,
		headline,
		ruleSubtitle,
		conciseSummary,
		fullSummary,
		conciseSummaryRuns: parseAlertTextRuns(conciseSummary),
		fullSummaryRuns: parseAlertTextRuns(fullSummary),
		hasHiddenBody,
		hasDistinctFullSummary,
		isProd: isProdEnvironment(context.environment),
	};
}
