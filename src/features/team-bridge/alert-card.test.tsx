import {
	act,
	type ElementType,
	createElement as h,
	type ReactNode,
} from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetLocaleSource, setLocaleSource } from "@/i18n/locale";
import type { AlertMeta } from "@/team-bridge/contract";
import { type DomShim, installDomShim } from "@/testing/dom-shim";
import { DirectionProvider } from "@/ui/direction";
import { AlertCard } from "./alert-card";
import { bridgeAlertCard } from "./alert-model";
import vectors from "./alert-parser-vectors.json";

const state = vi.hoisted(() => ({
	scale: 1,
	togglePress: null as (() => void) | null,
	toggleExpanded: undefined as boolean | undefined,
	toggleMinHeight: undefined as number | undefined,
}));

vi.mock("react-native", async (importOriginal) => {
	const rn = await importOriginal<typeof import("react-native")>();
	// Node has RN Web but not Uniwind's transform. Carry the exact classes the
	// card supplies through to HTML without replacing RN Web's Text or anchor.
	const withClasses =
		(Component: ElementType) =>
		({ className, ...props }: { className?: string }) =>
			h(Component, { ...props, dataSet: { classes: className } });
	const PressableWithCapture = ({
		className,
		onPress,
		accessibilityState,
		style,
		...props
	}: {
		className?: string;
		onPress?: () => void;
		accessibilityState?: { expanded?: boolean };
		style?: { minHeight?: number };
	}) => {
		if (accessibilityState && "expanded" in accessibilityState) {
			state.togglePress = onPress ?? null;
			state.toggleExpanded = accessibilityState.expanded;
			state.toggleMinHeight = style?.minHeight;
		}
		return h(rn.Pressable as ElementType, {
			...props,
			onPress,
			accessibilityState,
			style,
			dataSet: { classes: className },
		});
	};
	return {
		...rn,
		Text: withClasses(rn.Text),
		View: withClasses(rn.View),
		Pressable: PressableWithCapture,
	};
});
vi.mock("lucide-react-native", () => ({
	ChevronDown: () => h("span", { "data-icon": "chevron-down" }),
	ChevronLeft: () => h("span", { "data-icon": "chevron-left" }),
	ChevronRight: () => h("span", { "data-icon": "chevron-right" }),
	ExternalLink: () => h("span", { "data-icon": "external-link" }),
}));
vi.mock("@/ui/appearance", () => ({
	useTokenColor: (token: string) => token,
}));
vi.mock("@/features/session/components/selectable-message", () => ({
	SelectableMessage: ({ children }: { children: ReactNode }) => children,
	useTextSelection: () => ({ accessibility: {} }),
}));
vi.mock("@/ui/text-scale-provider", () => ({
	useTextScale: () => ({ scale: state.scale }),
}));

const BADGE =
	/<div[^>]+data-classes="([^"]+)"[^>]*><(?:div|span)[^>]+data-classes="([^"]+)"[^>]*>([^<]+)<\/(?:div|span)><\/div>/g;
const ANCHOR = /<a\b[^>]*>[\s\S]*?<\/a>/g;

const hasSemanticFill = (classes: string) =>
	classes
		.split(" ")
		.some((c) =>
			[
				"bg-accent-muted",
				"bg-accent-wash",
				"bg-success-wash",
				"bg-warning-wash",
				"bg-danger-wash",
				"bg-info-wash",
			].includes(c),
		);

let activeShim: DomShim | null = null;

afterEach(() => {
	resetLocaleSource();
	state.scale = 1;
	state.togglePress = null;
	state.toggleExpanded = undefined;
	state.toggleMinHeight = undefined;
	activeShim?.dispose();
	activeShim = null;
});

const renderHtml = (
	alert_meta: AlertMeta,
	options: { body?: string; locale?: "en" | "ur"; scale?: number } = {},
) => {
	const locale = options.locale ?? "en";
	state.scale = options.scale ?? 1;
	setLocaleSource(() => locale);
	const card = bridgeAlertCard({
		origin: "integration",
		thread_root_id: undefined,
		body: options.body ?? "Queue alert",
		alert_meta,
	});
	if (!card) throw new Error("fixture must project as an alert card");
	return renderToStaticMarkup(
		<DirectionProvider
			direction={locale === "ur" ? "rtl" : "ltr"}
			locale={locale}
		>
			<AlertCard card={card} locale={locale} />
		</DirectionProvider>,
	);
};

const badgeClassesFor = (html: string, label: string) => {
	const badges = html.matchAll(BADGE);
	const [, shell, ink] = [...badges].find((match) => match[3] === label) ?? [];
	if (!shell || !ink) throw new Error(`No badge rendered for ${label}`);
	return { shell, ink };
};

describe("alert card shell, severity rail, status and badges", () => {
	it.each([
		{ severity: "sev4", severityLabel: "SEV4" },
		{ severity: undefined, severityLabel: "Severity unknown" },
	])(
		"does not paint firing $severityLabel like recovery or brand accent",
		({ severity, severityLabel }) => {
			const firing = renderHtml({ severity, status: "firing" });
			const resolved = renderHtml({
				severity: "sev1",
				status: "resolved",
				is_test: true,
			});

			// Card shell uses opaque bg-surface + leading 3px rail.
			expect(firing).toContain("bg-surface");
			expect(firing).toContain("w-[3px] shrink-0 bg-ink-dim");
			expect(resolved).toContain("w-[3px] shrink-0 bg-success");

			const status = badgeClassesFor(firing, "Firing");
			expect(status.shell).toContain("border-border-control");
			expect(status.shell).toContain("bg-transparent");
			expect(hasSemanticFill(status.shell)).toBe(false);
			expect(status.ink.split(" ")).toContain("text-ink");

			const recovered = badgeClassesFor(resolved, "Resolved");
			expect(recovered.shell).toContain("bg-success-wash");
			expect(recovered.ink).toContain("text-success");

			for (const metadata of [
				badgeClassesFor(firing, severityLabel),
				badgeClassesFor(resolved, "SEV1"),
				badgeClassesFor(resolved, "Test"),
			]) {
				expect(metadata.shell).toContain("border-hairline");
				expect(metadata.shell).toContain("bg-sunken");
				expect(hasSemanticFill(metadata.shell)).toBe(false);
				expect(metadata.ink).toContain("text-ink-muted");
			}
		},
	);

	it("pairs SEV1/2/3 rails and badges with semantic tones, not brand accent", () => {
		const sev1 = renderHtml({ severity: "sev1", status: "firing" });
		const sev2 = renderHtml({ severity: "sev2", status: "firing" });
		const sev3 = renderHtml({ severity: "sev3", status: "firing" });
		expect(sev1).toContain("w-[3px] shrink-0 bg-danger");
		expect(sev2).toContain("w-[3px] shrink-0 bg-warning");
		expect(sev3).toContain("w-[3px] shrink-0 bg-info");

		const sev3Badge = badgeClassesFor(sev3, "SEV3");
		expect(sev3Badge.shell).toContain("bg-info-wash");
		expect(sev3Badge.ink).toContain("text-info");
		expect(sev3Badge.ink).not.toContain("text-accent");
	});

	it("shows non-storm batch_count and clock in Zone 1", () => {
		const html = renderHtml({
			severity: "sev2",
			status: "firing",
			grouped_count: 3,
			last_fired_at: "2026-12-08T14:00:00Z",
		});
		expect(html).toContain("3 alerts");
		expect(html).toContain("last ");
	});
});

describe("Zone 2 impact identity strip and monochrome environment tags", () => {
	it("renders monochrome prod and non-prod tags without danger or warning hues", () => {
		const prod = renderHtml({
			severity: "sev1",
			status: "firing",
			context: {
				service: "checkout-api",
				environment: "prod-2",
				cluster: "eks-prod-2",
				namespace: "payments",
			},
		});
		expect(prod).toContain("checkout-api");
		expect(prod).toContain("eks-prod-2 / payments");
		const prodEnv = badgeClassesFor(prod, "prod-2");
		expect(prodEnv.shell).toContain("border-border-control");
		expect(prodEnv.shell).toContain("bg-sunken");
		expect(prodEnv.shell).not.toContain("danger");
		expect(prodEnv.shell).not.toContain("warning");
		expect(prodEnv.ink).toContain("text-ink");

		const qa = renderHtml({
			severity: "sev3",
			status: "firing",
			context: {
				service: "checkout-worker",
				environment: "qa",
			},
		});
		const qaEnv = badgeClassesFor(qa, "qa");
		expect(qaEnv.shell).toContain("border-hairline");
		expect(qaEnv.shell).toContain("bg-transparent");
		expect(qaEnv.shell).not.toContain("danger");
		expect(qaEnv.shell).not.toContain("warning");
		expect(qaEnv.ink).toContain("text-ink-muted");
	});

	it("omits Zone 2 border when no scope fields exist", () => {
		const sparse = renderHtml({
			severity: "sev2",
			status: "firing",
		});
		expect(sparse).not.toContain("border-b border-hairline pb-2");
	});
});

function stubTreeText(node: unknown): string {
	if (!node || typeof node !== "object") return "";
	const n = node as {
		nodeType?: number;
		nodeValue?: string | null;
		textContent?: string | null;
		childNodes?: unknown[];
	};
	if (n.nodeType === 3) return n.nodeValue ?? "";
	if (n.childNodes && n.childNodes.length > 0) {
		return n.childNodes.map(stubTreeText).join("");
	}
	return n.textContent ?? "";
}

describe("Zone 4 progressive disclosure toggle and expanded well", () => {
	it("toggles accessibilityState.expanded, reveals full sanitized prose, prioritized labels, and full incident_key", () => {
		activeShim = installDomShim();
		setLocaleSource(() => "en");

		const sample4 = vectors.find(
			(v) => v.name === "sample4_datadog_cronjob_stage_ingest_trap",
		);
		if (!sample4) throw new Error("missing sample4 vector");

		const fullId = "d49bf3001122334455667788d478";
		const card = bridgeAlertCard({
			origin: "integration",
			thread_root_id: undefined,
			body: sample4.input.body,
			alert_meta: {
				...(sample4.input.meta as AlertMeta),
				incident_key: fullId,
			},
		});
		if (!card) throw new Error("sample4 must project as an alert card");

		// Static SSR check: verify aria-expanded="false" and 48px touch floor in real RN Web HTML.
		const ssrCollapsed = renderToStaticMarkup(
			<DirectionProvider direction="ltr" locale="en">
				<AlertCard card={card} locale="en" />
			</DirectionProvider>,
		);
		expect(ssrCollapsed).toContain('aria-expanded="false"');
		expect(ssrCollapsed).toContain("min-height:48px");
		expect([...ssrCollapsed.matchAll(ANCHOR)]).toHaveLength(1);

		const root = createRoot(
			activeShim.container as Parameters<typeof createRoot>[0],
		);
		act(() => {
			root.render(<AlertCard card={card} locale="en" />);
		});

		expect(state.toggleExpanded).toBe(false);
		expect(state.toggleMinHeight).toBe(48);
		const collapsedText = stubTreeText(activeShim.container);
		expect(collapsedText).toContain("Show full alert & 14 labels");
		expect(collapsedText).toContain("d49bf3…d478");
		expect(collapsedText).not.toContain("Incident ID");
		expect(collapsedText).not.toContain("kubernetes_state.cronjob");

		// Expand
		act(() => {
			state.togglePress?.();
		});

		expect(state.toggleExpanded).toBe(true);
		const expandedText = stubTreeText(activeShim.container);
		expect(expandedText).toContain("Hide details");
		expect(expandedText).toContain("kubernetes_state.cronjob");
		expect(expandedText).toContain("Incident ID");
		expect(expandedText).toContain(fullId);
		expect(expandedText).toContain("internal-jobs");

		// Collapse again
		act(() => {
			state.togglePress?.();
		});
		expect(state.toggleExpanded).toBe(false);
		expect(stubTreeText(activeShim.container)).not.toContain("Incident ID");

		act(() => {
			root.unmount();
		});
	});
});

describe("Zone 5 claim strip grounds and status dots", () => {
	it.each([
		{
			name: "unclaimed",
			claim_summary: { state: "expired" },
			ground: "bg-sunken",
			dot: "bg-ink-dim",
		},
		{
			name: "claimed",
			claim_summary: { state: "held", holder_name: "On-Call Bot" },
			ground: "bg-sunken",
			dot: "bg-success",
		},
		{
			name: "waiting",
			claim_summary: {
				state: "held",
				holder_name: "On-Call Bot",
				waiting_approval: true,
			},
			ground: "bg-warning-wash",
			dot: "bg-warning",
		},
		{
			name: "escalated",
			claim_summary: { state: "escalated", holder_name: "On-Call Bot" },
			ground: "bg-danger-wash",
			dot: "bg-danger",
		},
	])(
		"renders $name claim strip with $ground ground and $dot dot",
		({ claim_summary, ground, dot }) => {
			const html = renderHtml({
				severity: "sev1",
				status: "firing",
				claim_summary,
			});
			expect(html).toContain(
				`min-h-9 min-w-0 flex-row items-center gap-2 rounded-sm px-2.5 py-2 ${ground}`,
			);
			expect(html).toContain(`h-2 w-2 shrink-0 rounded-full ${dot}`);
		},
	);
});

describe("AX3 Dynamic Type scale, RTL isolates, and S-28 zero-link safety", () => {
	it("switches badge and env pill line boxes to leading-none at AX3 scale (>= 2.3)", () => {
		const normal = renderHtml(
			{
				severity: "sev1",
				status: "firing",
				context: { service: "api", environment: "prod-2" },
			},
			{ scale: 1 },
		);
		const ax3 = renderHtml(
			{
				severity: "sev1",
				status: "firing",
				context: { service: "api", environment: "prod-2" },
			},
			{ scale: 2.35 },
		);
		expect(badgeClassesFor(normal, "SEV1").ink).toContain("leading-4");
		expect(badgeClassesFor(ax3, "SEV1").ink).toContain("leading-none");
		expect(badgeClassesFor(ax3, "Firing").ink).toContain("leading-none");
		expect(badgeClassesFor(ax3, "prod-2").ink).toContain("leading-none");
	});

	it("isolates LTR technical tokens and links in Urdu RTL without mutating URL or aria-label", () => {
		const url = "https://alerts.example.com:8443/monitors/queue";
		const host = "alerts.example.com:8443";
		const html = renderHtml(
			{
				status: "firing",
				incident_key: "d49bf3001122334455d478",
				context: { service: "clm-svc", environment: "prod-2" },
				links: [{ url, host: "alerts.example.com", label: "Vendor (EU)" }],
			},
			{ locale: "ur" },
		);
		expect(html).toContain("\u2066clm-svc\u2069");
		expect(html).toContain("\u2066prod-2\u2069");
		expect(html).toContain("\u2066d49bf3…d478\u2069");

		const links = [...html.matchAll(ANCHOR)].map((m) => m[0]);
		expect(links).toHaveLength(1);
		const link = links[0] ?? "";
		expect(link).toContain(`href="${url}"`);
		expect(link).toContain('target="_blank"');
		expect(link).toContain('rel="noopener noreferrer"');
		expect(link).toContain("min-height:48px");
		expect(link).toContain(`aria-label="${host} پر Vendor (EU)"`);
		expect(link).toContain('dir="rtl"');
		expect(link).toContain(`>\u2066${host}\u2069 پر \u2068Vendor (EU)\u2069<`);
		expect(link).toContain("overflow-wrap:anywhere");
	});

	it("renders zero anchors for S-28 adversarial Markdown/HTML/bidi payload", () => {
		const adversarial = vectors.find(
			(v) => v.name === "adversarial_bidi_and_markdown_injection",
		);
		if (!adversarial) throw new Error("missing adversarial vector");
		const html = renderHtml(adversarial.input.meta as AlertMeta, {
			body: adversarial.input.body,
		});
		expect([...html.matchAll(ANCHOR)]).toHaveLength(0);
		expect(html).not.toContain("\u202e");
		expect(html).not.toContain("\u0007");
		expect(html).not.toContain("<script>");
		expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
		expect(html).toContain("payments");
		expect(html).toContain("prod-1");
		expect(html).toContain("@\u2060channel");
	});

	it("orders verified footer links with Runbook first and Dashboard before vendor", () => {
		const html = renderHtml({
			severity: "sev1",
			status: "firing",
			links: [
				{
					label: "Datadog",
					host: "us3.datadoghq.com",
					url: "https://us3.datadoghq.com/monitors/1",
				},
				{
					label: "Dashboard",
					host: "grafana.example.com",
					url: "https://grafana.example.com/d/1",
				},
				{
					label: "Runbook",
					host: "runbooks.example.com",
					url: "https://runbooks.example.com/dlq",
				},
			],
		});
		const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
		expect(hrefs).toEqual([
			"https://runbooks.example.com/dlq",
			"https://grafana.example.com/d/1",
			"https://us3.datadoghq.com/monitors/1",
		]);
	});
});
