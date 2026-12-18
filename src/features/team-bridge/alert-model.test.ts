import { describe, expect, it } from "vitest";
import { ADA, message } from "@/team-bridge/__tests__/fixtures";
import { messagePageSchema, messageSchema } from "@/team-bridge/contract";
import { bridgeAlertCard, formatAlertVisualPlainSummary } from "./alert-model";
import {
	cleanAlertSummary,
	cleanAlertTitle,
	extractAlertContext,
	isProdEnvironment,
	parseAlertRoot,
	parseAlertTextRuns,
	shortFingerprint,
	sortAlertLabels,
	sortAlertLinks,
	verifyAlertLink,
} from "./alert-parser";
import vectors from "./alert-parser-vectors.json";

const base = message(3, ADA, "2026-12-08T14:00:00Z", {
	origin: "integration",
	sender: {
		account_id: "iap_fixture",
		display_label: "Datadog",
		kind: "integration",
	},
	body: "[SEV2] FIRING · Datadog\nQueue is empty",
});
const metadata = { source: "datadog", severity: "sev2", status: "firing" };
const projection = (meta: unknown, body = base.body) =>
	bridgeAlertCard(messageSchema.parse({ ...base, body, alert_meta: meta }));
const verified = {
	label: "Monitor",
	host: "alerts.example.com",
	url: "https://alerts.example.com/event",
};

type GoldenVector = {
	name: string;
	description: string;
	input: {
		body: string;
		meta: Record<string, unknown>;
	};
	expected: {
		context: Record<string, string>;
		headline?: string;
		ruleSubtitle?: string;
		conciseSummary?: string;
		conciseSummaryContains?: string;
		conciseSummaryExcludes?: string[];
		hasHiddenBody?: boolean;
		isProd: boolean;
	};
};

describe("Golden alert parser vectors (alert-parser-vectors.json)", () => {
	it.each(vectors as unknown as GoldenVector[])(
		"$name: $description",
		({ input, expected }) => {
			const direct = parseAlertRoot(input.body, input.meta);
			const card = projection(input.meta, input.body);
			expect(card).not.toBeNull();

			for (const actual of [
				{
					context: direct.context,
					headline: direct.headline,
					ruleSubtitle: direct.ruleSubtitle,
					conciseSummary: direct.conciseSummary,
					hasHiddenBody: direct.hasHiddenBody,
					isProd: direct.isProd,
				},
				{
					context: card?.context,
					headline: card?.headline,
					ruleSubtitle: card?.ruleSubtitle,
					conciseSummary: card?.conciseSummaryText,
					hasHiddenBody: card?.hasHiddenBody,
					isProd: card?.isProd,
				},
			]) {
				expect(actual.context).toEqual(expected.context);
				if (expected.headline !== undefined) {
					expect(actual.headline).toBe(expected.headline);
				}
				if (expected.ruleSubtitle !== undefined) {
					expect(actual.ruleSubtitle).toBe(expected.ruleSubtitle);
				}
				if (expected.conciseSummary !== undefined) {
					expect(actual.conciseSummary).toBe(expected.conciseSummary);
				}
				if (expected.conciseSummaryContains !== undefined) {
					expect(actual.conciseSummary).toContain(
						expected.conciseSummaryContains,
					);
				}
				for (const excluded of expected.conciseSummaryExcludes ?? []) {
					expect(actual.conciseSummary).not.toContain(excluded);
				}
				if (expected.hasHiddenBody !== undefined) {
					expect(actual.hasHiddenBody).toBe(expected.hasHiddenBody);
				}
				expect(actual.isProd).toBe(expected.isProd);
			}
		},
	);
});

describe("Alert parser helpers", () => {
	it("prioritizes triage labels first, unknown labels alphabetically, and demoted plumbing last", () => {
		const sorted = sortAlertLabels([
			{ key: "managed_by", value: "gitlab" },
			{ key: "z_custom", value: "1" },
			{ key: "infra", value: "aws" },
			{ key: "rollout", value: "prod-2" },
			{ key: "a_custom", value: "2" },
			{ key: "service", value: "clm-svc" },
			{ key: "severity", value: "p2" },
			{ key: "env", value: "prod" },
			{ key: "team", value: "backend" },
			{ key: "change", value: "eng-3064" },
		]);
		expect(sorted.map((label) => label.key)).toEqual([
			"service",
			"env",
			"rollout",
			"team",
			"a_custom",
			"z_custom",
			"change",
			"infra",
			"managed_by",
			"severity",
		]);
	});

	it("orders verified links for triage: Runbook -> Dashboard -> Panel -> Vendor -> Silence -> Call -> other", () => {
		const ordered = sortAlertLinks([
			{
				label: undefined,
				host: "other.example.com",
				url: "https://other.example.com",
			},
			{
				label: "Call",
				host: "meet.example.com",
				url: "https://meet.example.com",
			},
			{
				label: "Silence",
				host: "am.example.com",
				url: "https://am.example.com/s",
			},
			{
				label: "Datadog",
				host: "us3.datadoghq.com",
				url: "https://us3.datadoghq.com",
			},
			{
				label: "Panel",
				host: "grafana.example.com",
				url: "https://grafana.example.com/p",
			},
			{
				label: "Dashboard",
				host: "grafana.example.com",
				url: "https://grafana.example.com/d",
			},
			{
				label: "Runbook",
				host: "runbooks.example.com",
				url: "https://runbooks.example.com/r",
			},
		]);
		expect(ordered.map((l) => l.label)).toEqual([
			"Runbook",
			"Dashboard",
			"Panel",
			"Datadog",
			"Silence",
			"Call",
			undefined,
		]);
	});

	it("detects production environments without misclassifying preprod or qa", () => {
		for (const env of [
			"prod",
			"prod-2",
			"prod-eu",
			"production",
			"prd",
			"PRD_US",
		]) {
			expect(isProdEnvironment(env)).toBe(true);
		}
		for (const env of [
			"qa",
			"staging",
			"preprod",
			"dev",
			"sandbox",
			"",
			undefined,
		]) {
			expect(isProdEnvironment(env)).toBe(false);
		}
	});

	it("formats short fingerprints and leaves short IDs intact", () => {
		expect(shortFingerprint("abc123456789")).toBe("abc123456789");
		expect(shortFingerprint("d49bf3001122334455d478")).toBe("d49bf3…d478");
	});

	it("keeps Datadog evaluation lines when no human prose precedes them", () => {
		const result = cleanAlertSummary(
			"**cpu.usage** over **service:api** was **> 95%** during **last 5m**.",
			{ source: "datadog" },
		);
		expect(result.concise).toBe(
			"**cpu.usage** over **service:api** was **> 95%** during **last 5m**.",
		);
	});

	it("captures fallback service/env from Datadog leading brackets when labels are absent", () => {
		const cleaned = cleanAlertTitle(
			"[Triggered] [clm-svc][prod-2][P2] Queue backlog growing",
			{},
			[],
			"datadog",
		);
		expect(cleaned.title).toBe("Queue backlog growing");
		expect(cleaned.context).toEqual({
			service: "clm-svc",
			environment: "prod-2",
		});
	});

	it("keeps orthogonal rollout qualifiers out of environment and guards stage", () => {
		expect(
			extractAlertContext([
				{ key: "env", value: "prod" },
				{ key: "rollout", value: "canary" },
			]),
		).toEqual({ environment: "prod" });
		expect(extractAlertContext([{ key: "stage", value: "ingest" }])).toEqual(
			{},
		);
		expect(extractAlertContext([{ key: "stage", value: "staging" }])).toEqual({
			environment: "staging",
		});
	});

	it("keeps Markdown links and HTML as inert plain text runs", () => {
		expect(
			parseAlertTextRuns(
				"See **alert** for `svc` [click](https://evil.example) <b>x</b>",
			),
		).toEqual([
			{ text: "See " },
			{ text: "alert", style: "strong" },
			{ text: " for " },
			{ text: "svc", style: "code" },
			{ text: " [click](https://evil.example) <b>x</b>" },
		]);
	});

	it("strips multiple whitespace-separated Datadog notification handles on one line while preserving prose", () => {
		const multi = cleanAlertSummary(
			"Queue backlog growing.\n\n@webhook-alerts @slack-oncall @\u2060pagerduty-sev1\n\nNext check in 5m.",
			{ source: "datadog" },
		);
		expect(multi.concise).toBe("Queue backlog growing.");
		expect(multi.hasHiddenBody).toBe(true);

		const mixed = cleanAlertSummary(
			"@webhook-alerts please investigate backlog.",
			{ source: "datadog" },
		);
		expect(mixed.concise).toBe("@webhook-alerts please investigate backlog.");
	});

	it("strips zero-width format characters in labels/context while preserving hub defang joiners in summaries", () => {
		const ctx = extractAlertContext([
			{ key: "env", value: "prod\u200B" },
			{ key: "container", value: "permit-\u200Brenewer" },
			{ key: "pod", value: "checkout-worker-7c8d9f0a1b-kx9m2\uFEFF" },
		]);
		expect(ctx).toEqual({
			service: "checkout-worker",
			environment: "prod",
			resource: "checkout-worker-7c8d9f0a1b-kx9m2",
			resourceKind: "pod",
		});
		expect(isProdEnvironment(ctx.environment)).toBe(true);

		const summary = cleanAlertSummary(
			"Notify @\u2060channel about\u200B latency\uFEFF.",
		);
		expect(summary.concise).toBe("Notify @\u2060channel about latency.");
	});

	it("promotes Grafana parenthesized stub summaries even when the rule name contains spaces", () => {
		const parsed = parseAlertRoot(
			"[SEV2] FIRING · Grafana\n\\(blue\\)\nDisk usage crossed 90% on db-01\nalertname=High Disk Usage · env=prod · service=db-proxy",
			{
				source: "grafana",
				severity: "sev2",
				status: "firing",
				labels: [
					{ key: "alertname", value: "High Disk Usage" },
					{ key: "env", value: "prod" },
					{ key: "service", value: "db-proxy" },
				],
			},
		);
		expect(parsed.headline).toBe("Disk usage crossed 90% on db-01");
		expect(parsed.ruleSubtitle).toBe("High Disk Usage");
		expect(parsed.conciseSummary).toBe("");
		expect(parsed.hasHiddenBody).toBe(false);
	});

	it("deduplicates promoted structured Alertmanager headlines for 1-line, 2-line, emoji-prefixed, and multi-paragraph bodies", () => {
		const oneLineBody = [
			"[SEV1] FIRING · Alertmanager",
			"Prod2SqsDlqCritical",
			"Critical SQS DLQ depth or expiry risk on vector-x1a-dlq",
			"alertname=Prod2SqsDlqCritical · environment=prod-2 · service=vector-x1a-dlq",
		].join("\n");
		const oneLine = parseAlertRoot(oneLineBody, {
			source: "alertmanager",
			severity: "sev1",
			status: "firing",
			title: "Critical SQS DLQ depth or expiry risk on vector-x1a-dlq",
			context: {
				rule: "Prod2SqsDlqCritical",
				environment: "prod-2",
				service: "vector-x1a-dlq",
			},
			labels: [
				{ key: "alertname", value: "Prod2SqsDlqCritical" },
				{ key: "environment", value: "prod-2" },
				{ key: "service", value: "vector-x1a-dlq" },
			],
		});
		expect(oneLine.headline).toBe(
			"Critical SQS DLQ depth or expiry risk on vector-x1a-dlq",
		);
		expect(oneLine.ruleSubtitle).toBe("Prod2SqsDlqCritical");
		expect(oneLine.conciseSummary).toBe("");
		expect(oneLine.fullSummary).toBe("");
		expect(oneLine.hasHiddenBody).toBe(false);
		expect(oneLine.hasDistinctFullSummary).toBe(false);

		const twoLineBody = [
			"[SEV1] FIRING · Alertmanager",
			"Prod2SqsDlqCritical",
			"🔴 Critical SQS DLQ depth or expiry risk on vector-x1a-dlq",
			"Oldest message age exceeded 10 days on queue vector-x1a-dlq.",
			"alertname=Prod2SqsDlqCritical · environment=prod-2 · service=vector-x1a-dlq",
		].join("\n");
		const twoLine = parseAlertRoot(twoLineBody, {
			source: "alertmanager",
			severity: "sev1",
			status: "firing",
			title: "Critical SQS DLQ depth or expiry risk on vector-x1a-dlq",
			summary: "Oldest message age exceeded 10 days on queue vector-x1a-dlq.",
			context: {
				rule: "Prod2SqsDlqCritical",
				environment: "prod-2",
				service: "vector-x1a-dlq",
			},
			labels: [
				{ key: "alertname", value: "Prod2SqsDlqCritical" },
				{ key: "environment", value: "prod-2" },
				{ key: "service", value: "vector-x1a-dlq" },
			],
		});
		expect(twoLine.headline).toBe(
			"Critical SQS DLQ depth or expiry risk on vector-x1a-dlq",
		);
		expect(twoLine.ruleSubtitle).toBe("Prod2SqsDlqCritical");
		expect(twoLine.conciseSummary).toBe(
			"Oldest message age exceeded 10 days on queue vector-x1a-dlq.",
		);
		expect(twoLine.fullSummary).toBe(
			"Oldest message age exceeded 10 days on queue vector-x1a-dlq.",
		);
		expect(twoLine.hasHiddenBody).toBe(false);
		expect(twoLine.hasDistinctFullSummary).toBe(false);

		const multiParaBody = [
			"[SEV1] FIRING · Alertmanager",
			"Prod2SqsDlqCritical",
			"Critical SQS DLQ depth or expiry risk on vector-x1a-dlq",
			"Oldest message age exceeded 10 days on queue vector-x1a-dlq.",
			"",
			"Drain messages after confirming downstream consumer health.",
			"alertname=Prod2SqsDlqCritical · environment=prod-2 · service=vector-x1a-dlq",
		].join("\n");
		const multiPara = parseAlertRoot(multiParaBody, {
			source: "alertmanager",
			severity: "sev1",
			status: "firing",
			title: "Critical SQS DLQ depth or expiry risk on vector-x1a-dlq",
			summary: "Oldest message age exceeded 10 days on queue vector-x1a-dlq.",
			context: {
				rule: "Prod2SqsDlqCritical",
				environment: "prod-2",
				service: "vector-x1a-dlq",
			},
			labels: [
				{ key: "alertname", value: "Prod2SqsDlqCritical" },
				{ key: "environment", value: "prod-2" },
				{ key: "service", value: "vector-x1a-dlq" },
			],
		});
		expect(multiPara.hasHiddenBody).toBe(true);
		expect(multiPara.hasDistinctFullSummary).toBe(true);
		expect(multiPara.fullSummary).toBe(
			"Oldest message age exceeded 10 days on queue vector-x1a-dlq.\n\nDrain messages after confirming downstream consumer health.",
		);
	});

	it("shares one verifyAlertLink authority verifier across envelope stripping and projection", () => {
		expect(
			verifyAlertLink({
				label: "Runbook\u202e",
				host: "alerts.example.com",
				url: "https://alerts.example.com:8443/runbook",
			}),
		).toEqual({
			label: "Runbook",
			host: "alerts.example.com:8443",
			url: "https://alerts.example.com:8443/runbook",
		});
		expect(
			verifyAlertLink({
				host: "alerts.example.com",
				url: "https://alerts.example.com@evil.example/runbook",
			}),
		).toBeNull();
	});
});

describe("Team Bridge alert projection", () => {
	it("fails soft at additive field, context leaf, row and claim boundaries without relaxing core message", () => {
		const page = {
			messages: [
				{
					...base,
					alert_meta: {
						...metadata,
						incident_key: "d49bf3001122334455d478",
						vendor_priority: "P2",
						title: "x".repeat(600),
						summary: "y".repeat(2000),
						context: {
							service: "scraper",
							environment: "z".repeat(200),
							cluster: 42,
							region: "ca-central-1",
							resource_kind: "k".repeat(80),
						},
						fire_count: -1,
						resolved_at: "5",
						labels: [null, "bad", { key: "service", value: "scraper" }],
						links: [
							{ ...verified, label: 8 },
							{ host: 8, url: "ignored" },
						],
						claim_summary: {
							state: "held",
							holder_name: 23,
							waiting_approval: true,
						},
					},
				},
				{ ...base, alert_meta: [] },
			],
		};
		const [first, second] = messagePageSchema.parse(page).messages;
		expect(first && bridgeAlertCard(first)).toMatchObject({
			level: "2",
			status: "firing",
			headline: "Queue is empty",
			context: { service: "scraper", region: "ca-central-1" },
			fingerprint: "d49bf3001122334455d478",
			labels: [{ key: "service", value: "scraper" }],
			links: [{ ...verified, label: undefined }],
			claim: { kind: "waiting", holder: undefined },
			fireCount: undefined,
			clock: undefined,
		});
		expect(second).not.toHaveProperty("alert_meta");
		expect(
			messagePageSchema.safeParse({
				messages: [{ ...base, body: false, alert_meta: metadata }],
			}).success,
		).toBe(false);
	});

	it("requires integration-origin root metadata and leaves legacy, withheld, empty-context and blank rows alone", () => {
		for (const fields of [
			{ origin: "human" },
			{ origin: "unknown_future" },
			{ thread_root_id: "bcm_2" },
			{ thread_root_id: null },
			{ thread_root_id: 4 },
		]) {
			const wire = { ...base, alert_meta: metadata, ...fields };
			const parsed = messageSchema.parse(wire);
			expect(parsed).not.toHaveProperty("alert_meta");
			expect(bridgeAlertCard(parsed)).toBeNull();
			expect(wire.alert_meta).toBe(metadata);
		}
		expect(bridgeAlertCard(messageSchema.parse(base))).toBeNull();
		expect(projection({ status: {} })).toBeNull();
		expect(projection({ context: { service: 123 } })).toBeNull();
		expect(projection(metadata, null)).toBeNull();
		expect(projection(metadata, "  ")).toBeNull();
	});

	it("formats only recognized root prose and takes recovery from metadata, never the stale FIRING header", () => {
		const body = [
			"[SEV2] FIRING · Datadog",
			"Queue is empty",
			"\\*\\*No data\\*\\* for \\`scraper.queue.depth\\`.",
			String.raw`\- - -`,
			String.raw`\[\[Monitor Status\]\(monitor.example.com\)\]`,
			"Links: leave this summary line alone",
			"env=production",
			"Links: alerts.example.com",
		].join("\n");
		const card = projection(
			{
				...metadata,
				severity: "sev1",
				status: "resolved",
				fire_count: 3,
				resolved_at: "2026-12-08T14:30:00.456789Z",
				labels: [{ key: "env", value: "production" }],
				links: [verified],
			},
			body,
		);
		expect(card).toMatchObject({
			status: "resolved",
			level: "1",
			tone: "success",
			railTone: "success",
			headline: "Queue is empty",
			title: "Queue is empty",
			clock: "2026-12-08T14:30:00.456789Z",
			fireCount: 3,
			hasHiddenBody: true,
			isProd: true,
			conciseSummary: [
				{ text: "No data", style: "strong" },
				{ text: " for " },
				{ text: "scraper.queue.depth", style: "code" },
				{ text: "." },
			],
			fullSummary: [
				{ text: "No data", style: "strong" },
				{ text: " for " },
				{ text: "scraper.queue.depth", style: "code" },
				{
					text: ".\n\nMonitor Status (monitor.example.com)\nLinks: leave this summary line alone",
				},
			],
			links: [verified],
		});
		const freeform =
			"[SEV2] FIRING · Other source\nA title\nLinks: alerts.example.com";
		expect(
			projection(
				{ ...metadata, status: "future", links: [verified] },
				freeform,
			),
		).toMatchObject({
			status: "unknown",
			headline: undefined,
			conciseSummary: [{ text: freeform }],
		});
	});

	it("accepts only verified, unambiguous HTTPS authorities; body-authored targets stay inert text", () => {
		const rejects = [
			{ ...verified, url: "http://alerts.example.com/event" },
			{ ...verified, url: "https://alerts.example.com@outside.example.com/" },
			{ ...verified, url: "https://@alerts.example.com/" },
			{ ...verified, url: "https://outside.example.com/#@alerts.example.com/" },
			{ ...verified, url: "https://alerts.example.com%2foutside.example.com/" },
			{ ...verified, url: "https://alerts.example.com\\@outside.example.com/" },
			{ ...verified, url: "https://alerts.example.com:99999/" },
			{ ...verified, url: "https://0x7f000001/", host: "0x7f000001" },
		];
		const body = `${base.body}\n[Do not open](https://outside.example.com/)`;
		expect(
			projection(
				{ ...metadata, links: [...rejects, verified, verified] },
				body,
			),
		).toMatchObject({
			conciseSummary: [{ text: "[Do not open](https://outside.example.com/)" }],
			links: [verified],
		});
		expect(
			projection({
				...metadata,
				links: [
					{
						label: "\u202eMonitor",
						host: "xn--caf-dma.example",
						url: "https://xn--caf-dma.example:8443/a#b",
					},
				],
			})?.links,
		).toEqual([
			{
				label: "Monitor",
				host: "xn--caf-dma.example:8443",
				url: "https://xn--caf-dma.example:8443/a#b",
			},
		]);
	});

	it("distinguishes storm group counts from non-storm batch counts and never invents a claim", () => {
		const meta = {
			...metadata,
			grouped_count: 4,
			group_resolved_count: 7,
			fire_count: 3,
			is_test: true,
		};
		expect(projection(meta)).toMatchObject({
			group: null,
			batchCount: 4,
			fireCount: 3,
			claim: null,
		});
		expect(projection({ ...meta, grouped_count: 1 })).toMatchObject({
			group: null,
			batchCount: undefined,
			fireCount: 3,
		});
		expect(
			projection({ ...meta, storm: true, claim_summary: { state: "expired" } }),
		).toMatchObject({
			group: { total: 4, resolved: 4 },
			batchCount: undefined,
			fireCount: undefined,
			isTest: true,
			claim: { kind: "unclaimed" },
		});
		expect(
			projection({
				...metadata,
				claim_summary: {
					state: "escalated",
					holder_name: "Ops Bot",
					owner_name: "Ada",
				},
			}),
		).toMatchObject({
			claim: { kind: "escalated", holder: "Ops Bot", owner: "Ada" },
		});
	});

	it("parses all 4 alert visual kinds fail-soft, drops unknown future kinds, and enforces bounds and cross-field invariants", () => {
		const validVisuals = [
			{
				kind: "timeseries",
				title: "p99 latency",
				unit: "s",
				timestamps: ["2026-12-13T15:29:00Z", "2026-12-13T15:30:00Z"],
				series: [{ label: "p99", values: [7.2, 12.4] }],
				thresholds: [{ level: "critical", value: 8, operator: ">" }],
				current_value: 12.4,
				breached_level: "critical",
				future_field: "tolerated",
			},
			{
				kind: "unknown_future_heatmap",
				title: "Future kind dropped per-element",
			},
			{
				kind: "threshold",
				title: "CPU throttling",
				unit: "%",
				min: 0,
				max: 100,
				thresholds: [{ level: "critical", value: 50, operator: ">" }],
			},
			{
				kind: "bar",
				title: "Error rate by zone",
				unit: "%",
				palette: "semantic",
				items: [
					{ label: "us-east-1a", value: 12.5 },
					{ label: "us-east-1b", value: 2.1 },
				],
			},
			{
				kind: "metrics",
				title: "Rollout stats",
				stats: [
					{
						label: "5xx rate",
						value: 4.2,
						unit: "%",
						delta: 3.1,
						tone: "danger",
					},
				],
			},
			{
				// 5th valid visual is trimmed by `.slice(0, 4)`
				kind: "metrics",
				title: "Trimmed fifth visual",
				stats: [{ label: "Extra", value: 1 }],
			},
		];
		const card = projection({ ...metadata, visuals: validVisuals });
		expect(card?.visuals.map((v) => v.kind)).toEqual([
			"timeseries",
			"threshold",
			"bar",
			"metrics",
		]);

		// Cross-field invariant failures fail-soft per visual (never fail the message).
		const badVisuals = [
			{
				// Both timestamps and labels (violates XOR)
				kind: "timeseries",
				title: "Bad XOR",
				timestamps: ["2026-12-13T15:29:00Z", "2026-12-13T15:30:00Z"],
				labels: ["a", "b"],
				series: [{ label: "s", values: [1, 2] }],
			},
			{
				// Non-monotonic timestamps
				kind: "timeseries",
				title: "Backwards time",
				timestamps: ["2026-12-13T15:31:00Z", "2026-12-13T15:30:00Z"],
				series: [{ label: "s", values: [1, 2] }],
			},
			{
				// min >= max
				kind: "threshold",
				title: "Bad bounds",
				min: 100,
				max: 50,
				thresholds: [{ level: "critical", value: 80, operator: ">" }],
			},
			{
				// Exceeds MAX_SAFE_INTEGER
				kind: "metrics",
				title: "Huge float",
				stats: [{ label: "x", value: 1e20 }],
			},
		];
		const badCard = projection({ ...metadata, visuals: badVisuals });
		expect(badCard).not.toBeNull();
		expect(badCard?.visuals).toEqual([]);
	});

	it("strips matching trailing Visual: mirror lines without touching unrelated prose or setting spurious hasHiddenBody", () => {
		const body = [
			"[SEV2] FIRING · Grafana",
			"Elevated error rate",
			"Visual: keep this user summary line untouched",
			"Visual: Error rate by zone · us-east-1a 12.5%",
			"env=prod-2",
			"Links: alerts.example.com",
		].join("\n");
		const card = projection(
			{
				source: "grafana",
				severity: "sev2",
				status: "firing",
				labels: [{ key: "env", value: "prod-2" }],
				links: [verified],
				visuals: [
					{
						kind: "bar",
						title: "Error rate by zone",
						unit: "%",
						items: [{ label: "us-east-1a", value: 12.5 }],
					},
				],
			},
			body,
		);
		expect(card?.conciseSummaryText).toBe(
			"Visual: keep this user summary line untouched",
		);
		expect(card?.hasHiddenBody).toBe(false);
		expect(card?.visuals).toHaveLength(1);
	});

	it("omits visuals when bodyWithheld is true, detects B2 anti-duplication, and formats 1-line plain visual summaries", () => {
		const body =
			"[SEV2] FIRING · Alertmanager\nHigh latency\nHTTP p99 latency >8s for 15m";
		const active = bridgeAlertCard(
			messageSchema.parse({
				...base,
				body,
				alert_meta: {
					source: "alertmanager",
					severity: "sev2",
					status: "firing",
				},
			}),
		);
		expect(active?.visuals).toHaveLength(1);
		expect(active?.suppressDuplicateConciseSummary).toBe(true);
		const firstVisual = active?.visuals[0];
		expect(firstVisual).toBeDefined();
		if (firstVisual) {
			expect(formatAlertVisualPlainSummary(firstVisual)).toBe(
				"HTTP p99 latency: Crit >8s (15m)",
			);
		}

		const withheld = bridgeAlertCard(
			messageSchema.parse({
				...base,
				body,
				alert_meta: {
					source: "alertmanager",
					severity: "sev2",
					status: "firing",
				},
			}),
			{ bodyWithheld: true },
		);
		expect(withheld?.visuals).toEqual([]);
	});

	it("rejects malformed numeric bounds/operators per-element via Zod fail-soft without corrupting valid siblings", () => {
		const parsed = messageSchema.parse({
			...base,
			body: "[SEV2] FIRING · Generic\nMalformed visual elements",
			alert_meta: {
				source: "generic",
				severity: "sev2",
				status: "firing",
				visuals: [
					// NaN current_value must reject this element (not silently downgrade to B2)
					{
						kind: "threshold",
						title: "Bad current",
						current_value: Number.NaN,
						thresholds: [{ level: "critical", value: 10, operator: ">" }],
					},
					// Out-of-safe-range min bound must reject this element
					{
						kind: "bar",
						title: "Huge min",
						min: 1e20,
						items: [{ label: "a", value: 5 }],
					},
					// Invalid operator must reject this element
					{
						kind: "threshold",
						title: "Bad op",
						thresholds: [{ level: "critical", value: 10, operator: "~=" }],
					},
					// Out-of-safe-range delta must reject this element
					{
						kind: "metrics",
						title: "Bad delta",
						stats: [{ label: "Err", value: 5, delta: 1e20 }],
					},
					// Valid sibling survives cleanly
					{
						kind: "metrics",
						title: "Valid KPI",
						stats: [{ label: "Error rate", value: 2.5, unit: "%", delta: 0 }],
					},
				],
			},
		});
		expect(parsed.alert_meta?.visuals).toHaveLength(1);
		expect(parsed.alert_meta?.visuals?.[0]?.title).toBe("Valid KPI");
		const card = bridgeAlertCard(parsed);
		expect(card?.visuals).toHaveLength(1);
		const kpi = card?.visuals[0];
		expect(kpi).toBeDefined();
		// Zero delta formats as "0%" without a leading "+".
		if (kpi) {
			expect(formatAlertVisualPlainSummary(kpi)).toBe(
				"Valid KPI: Error rate 2.5% (0%)",
			);
		}
	});

	it("drops contradictory threshold-only visuals and blank-axis timeseries in alert-model so Zone 3 is never suppressed", () => {
		const contradictory = projection(
			{
				source: "generic",
				severity: "sev2",
				status: "firing",
				visuals: [
					{
						kind: "threshold",
						title: "Broken rule",
						thresholds: [
							{ level: "warning", value: 90, operator: ">" },
							{ level: "critical", value: 50, operator: ">" },
						],
					},
					{
						kind: "threshold",
						title: "Opposite ops",
						thresholds: [
							{ level: "warning", value: 10, operator: "<" },
							{ level: "critical", value: 20, operator: ">" },
						],
					},
					{
						kind: "timeseries",
						title: "Blank axis",
						labels: ["\u0000\u0001", "   "],
						series: [{ label: "s", values: [1, 2] }],
					},
				],
			},
			"[SEV2] FIRING · Generic\nBroken rule\nKeep this summary visible",
		);
		expect(contradictory?.visuals).toEqual([]);
		expect(contradictory?.suppressDuplicateConciseSummary).toBe(false);
		expect(contradictory?.conciseSummaryText).toBe("Keep this summary visible");
	});
});
