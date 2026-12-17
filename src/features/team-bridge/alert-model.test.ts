import { describe, expect, it } from "vitest";
import { ADA, message } from "@/team-bridge/__tests__/fixtures";
import { messagePageSchema, messageSchema } from "@/team-bridge/contract";
import { bridgeAlertCard } from "./alert-model";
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
});
