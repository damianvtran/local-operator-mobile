import { describe, expect, it } from "vitest";
import { ADA, message } from "@/team-bridge/__tests__/fixtures";
import { messagePageSchema, messageSchema } from "@/team-bridge/contract";
import { bridgeAlertCard } from "./alert-model";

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

describe("Team Bridge alert projection", () => {
	it("fails soft at additive field, row and claim leaf boundaries, without relaxing the core message", () => {
		const page = {
			messages: [
				{
					...base,
					alert_meta: {
						...metadata,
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
			labels: ["service=scraper"],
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

	it("requires integration-origin root metadata and leaves legacy, withheld and blank rows alone", () => {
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
			title: "Queue is empty",
			clock: "2026-12-08T14:30:00.456789Z",
			fireCount: 3,
			summary: [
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
			title: undefined,
			summary: [{ text: freeform }],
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
			summary: [{ text: "[Do not open](https://outside.example.com/)" }],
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

	it("shows group counts only for an explicit storm and never invents a claim", () => {
		const meta = {
			...metadata,
			grouped_count: 4,
			group_resolved_count: 7,
			fire_count: 3,
			is_test: true,
		};
		expect(projection(meta)).toMatchObject({
			group: null,
			fireCount: 3,
			claim: null,
		});
		expect(
			projection({ ...meta, storm: true, claim_summary: { state: "expired" } }),
		).toMatchObject({
			group: { total: 4, resolved: 4 },
			fireCount: undefined,
			isTest: true,
			claim: { kind: "unclaimed" },
		});
	});
});
