import {
	act,
	type ElementType,
	createElement as h,
	useEffect,
	useId,
	useImperativeHandle,
} from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	type HostSelection,
	requestTextSelection,
} from "@/features/session/components/selectable-message";
import { exitTextSelection } from "@/features/session/text-selection";
import { resetLocaleSource, setLocaleSource } from "@/i18n/locale";
import type { AlertMeta } from "@/team-bridge/contract";
import { type DomShim, installDomShim } from "@/testing/dom-shim";
import { DirectionProvider } from "@/ui/direction";
import { AlertCard } from "./alert-card";
import { bridgeAlertCard } from "./alert-model";
import vectors from "./alert-parser-vectors.json";

const state = vi.hoisted(() => ({
	os: "web" as "web" | "ios" | "android",
	scale: 1,
	effectiveScale: 1,
	togglePress: null as (() => void) | null,
	toggleExpanded: undefined as boolean | undefined,
	toggleMinHeight: undefined as number | undefined,
	mountedInputs: new Map<
		string,
		{ value: string; editable?: boolean; multiline?: boolean }
	>(),
}));

vi.mock("react-native", async (importOriginal) => {
	const rn = await importOriginal<typeof import("react-native")>();
	// Node has RN Web but not Uniwind's transform. Carry the exact classes and
	// clamp props the card supplies through to HTML without replacing RN Web's
	// Text or anchor.
	const TextWithClasses = ({
		className,
		numberOfLines,
		...props
	}: {
		className?: string;
		numberOfLines?: number;
	}) =>
		h(rn.Text as ElementType, {
			...props,
			numberOfLines,
			dataSet: {
				classes: className,
				// Keep the attribute present across updates because dom-shim stubs
				// setAttribute without removeAttribute.
				numberOfLines:
					numberOfLines === undefined ? "none" : String(numberOfLines),
			},
		});
	const ViewWithClasses = ({ className, ...props }: { className?: string }) =>
		h(rn.View as ElementType, { ...props, dataSet: { classes: className } });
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
	const TextInputRecorder = ({
		value = "",
		editable,
		multiline,
		ref,
	}: {
		value?: string;
		editable?: boolean;
		multiline?: boolean;
		ref?: unknown;
	}) => {
		const key = useId();
		useImperativeHandle(ref as never, () => ({
			setSelection: () => {},
		}));
		useEffect(() => {
			state.mountedInputs.set(key, { value, editable, multiline });
			return () => {
				state.mountedInputs.delete(key);
			};
		}, [key, value, editable, multiline]);
		return h("div", { "data-selectable-input": "true" }, value);
	};
	return {
		...rn,
		Platform: {
			...rn.Platform,
			get OS() {
				return state.os;
			},
		},
		Text: TextWithClasses,
		View: ViewWithClasses,
		Pressable: PressableWithCapture,
		TextInput: TextInputRecorder,
	};
});
vi.mock("lucide-react-native", () => ({
	ChevronDown: () => h("span", { "data-icon": "chevron-down" }),
	ChevronLeft: () => h("span", { "data-icon": "chevron-left" }),
	ChevronRight: () => h("span", { "data-icon": "chevron-right" }),
	ExternalLink: () => h("span", { "data-icon": "external-link" }),
}));
vi.mock("@/ui/appearance", async () => {
	const { themeEntry } = await import("@/ui/tokens.gen");
	const colors = themeEntry(null, "light").colors as Record<string, string>;
	return {
		useTokenColor: (token: string) => colors[token] ?? token,
	};
});
vi.mock("@/ui/text-scale-provider", () => ({
	useTextScale: () => ({
		scale: state.scale,
		effectiveScale: state.effectiveScale,
	}),
}));

const BADGE =
	/<div[^>]+data-classes="([^"]+)"[^>]*><(?:div|span)[^>]+data-classes="([^"]+)"[^>]*>([^<]+)<\/(?:div|span)><\/div>/g;
const ANCHOR = /<a\b[^>]*>[\s\S]*?<\/a>/g;
const NUMERIC_CLAMP_ATTR = /data-number-of-lines="[0-9]+"/;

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
	exitTextSelection();
	resetLocaleSource();
	state.os = "web";
	state.scale = 1;
	state.effectiveScale = 1;
	state.togglePress = null;
	state.toggleExpanded = undefined;
	state.toggleMinHeight = undefined;
	state.mountedInputs.clear();
	activeShim?.dispose();
	activeShim = null;
});

const renderHtml = (
	alert_meta: AlertMeta,
	options: {
		body?: string;
		locale?: "en" | "ur";
		scale?: number;
		effectiveScale?: number;
	} = {},
) => {
	const locale = options.locale ?? "en";
	state.scale = options.scale ?? 1;
	state.effectiveScale = options.effectiveScale ?? options.scale ?? 1;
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

	it("shows non-storm batch_count, combined fire_count, and clock in Zone 1", () => {
		const html = renderHtml({
			severity: "sev2",
			status: "firing",
			grouped_count: 3,
			last_fired_at: "2026-12-08T14:00:00Z",
		});
		expect(html).toContain("3 alerts");
		expect(html).toContain("last ");

		const combined = renderHtml({
			severity: "sev2",
			status: "firing",
			grouped_count: 3,
			fire_count: 2,
		});
		expect(combined).toContain("3 alerts · Fired 2 times");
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

function countOccurrences(haystack: string, needle: string): number {
	return haystack.split(needle).length - 1;
}

describe("Zone 4 progressive disclosure toggle, single SelectableMessage, and expanded well", () => {
	it("toggles accessibilityState.expanded, avoids duplicating paragraph 1, and reveals full sanitized prose, stacked labels, and full incident_key", () => {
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

		// Static SSR check: verify aria-expanded="false", focus bleed, Yoga shrink,
		// 48px touch floor, and gap-y-0 footer in real RN Web HTML.
		const ssrCollapsed = renderToStaticMarkup(
			<DirectionProvider direction="ltr" locale="en">
				<AlertCard card={card} locale="en" />
			</DirectionProvider>,
		);
		expect(ssrCollapsed).toContain('aria-expanded="false"');
		expect(ssrCollapsed).toContain("min-height:48px");
		expect(ssrCollapsed).toContain("-mx-1.5 max-w-full min-w-0 shrink");
		expect(ssrCollapsed).toContain("gap-y-0 border-t border-hairline");
		expect([...ssrCollapsed.matchAll(ANCHOR)]).toHaveLength(1);

		const root = createRoot(
			activeShim.container as Parameters<typeof createRoot>[0],
		);
		act(() => {
			root.render(<AlertCard card={card} locale="en" />);
		});

		const leadSentence =
			"Governance ingest has not succeeded in over four hours.";
		expect(state.toggleExpanded).toBe(false);
		expect(state.toggleMinHeight).toBe(48);
		const collapsedText = stubTreeText(activeShim.container);
		expect(collapsedText).toContain("Show full alert & 14 labels");
		expect(collapsedText).toContain("d49bf3…d478");
		expect(countOccurrences(collapsedText, leadSentence)).toBe(1);
		expect(collapsedText).not.toContain("Incident ID");
		expect(collapsedText).not.toContain("kubernetes_state.cronjob");

		// Expand: paragraph 1 must appear ONCE (inside the well, not repeated in Zone 3).
		act(() => {
			state.togglePress?.();
		});

		expect(state.toggleExpanded).toBe(true);
		const expandedText = stubTreeText(activeShim.container);
		expect(expandedText).toContain("Hide details");
		expect(expandedText).toContain(
			"Governance ingest has not succeeded for four hours",
		);
		expect(countOccurrences(expandedText, leadSentence)).toBe(1);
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

	it("keeps a single SelectableMessage host registration on iOS across collapsed -> expand -> select -> collapse -> select", () => {
		state.os = "ios";
		activeShim = installDomShim();
		setLocaleSource(() => "en");

		const sample4 = vectors.find(
			(v) => v.name === "sample4_datadog_cronjob_stage_ingest_trap",
		);
		if (!sample4) throw new Error("missing sample4 vector");
		const card = bridgeAlertCard({
			origin: "integration",
			thread_root_id: undefined,
			body: sample4.input.body,
			alert_meta: sample4.input.meta as AlertMeta,
		});
		if (!card) throw new Error("sample4 must project as an alert card");

		const host: HostSelection = {
			id: "team-bridge:timeline:bcm_sample4_ios",
			onLongPress: vi.fn(),
			accessibility: {},
		};
		const root = createRoot(
			activeShim.container as Parameters<typeof createRoot>[0],
		);
		act(() => {
			root.render(<AlertCard card={card} host={host} locale="en" />);
		});

		// 1. Select while collapsed
		let entered = false;
		act(() => {
			entered = requestTextSelection(host.id);
		});
		expect(entered).toBe(true);
		expect([...state.mountedInputs.values()]).toHaveLength(1);
		const collapsedValue = [...state.mountedInputs.values()][0]?.value ?? "";
		expect(collapsedValue).toContain(
			"Governance ingest has not succeeded for four hours",
		);
		expect(collapsedValue).toContain("kubernetes_state.cronjob");

		act(() => {
			exitTextSelection(host.id);
		});
		expect([...state.mountedInputs.values()]).toHaveLength(0);

		// 2. Expand, then select: must mount ONE non-empty TextInput (never 2 or blank)
		act(() => {
			state.togglePress?.();
		});
		expect(state.toggleExpanded).toBe(true);

		act(() => {
			entered = requestTextSelection(host.id);
		});
		expect(entered).toBe(true);
		expect([...state.mountedInputs.values()]).toHaveLength(1);
		const expandedValue = [...state.mountedInputs.values()][0]?.value ?? "";
		expect(expandedValue).toContain(
			"Governance ingest has not succeeded for four hours",
		);
		expect(expandedValue).toContain("kubernetes_state.cronjob");

		act(() => {
			exitTextSelection(host.id);
		});
		expect([...state.mountedInputs.values()]).toHaveLength(0);

		// 3. Collapse, then select again: host.id must still be registered
		act(() => {
			state.togglePress?.();
		});
		expect(state.toggleExpanded).toBe(false);

		act(() => {
			entered = requestTextSelection(host.id);
		});
		expect(entered).toBe(true);
		expect([...state.mountedInputs.values()]).toHaveLength(1);
		expect([...state.mountedInputs.values()][0]?.value.length).toBeGreaterThan(
			50,
		);

		act(() => {
			exitTextSelection(host.id);
			root.unmount();
		});
	});

	it("never silently clamps short or storm summaries without a disclosure button, and expands long single-paragraph summaries in place once", () => {
		// 1. Storm root (142 chars, firing, no labels/id): unclamped, no toggle
		const storm = vectors.find(
			(v) => v.name === "storm_root_strips_prefix_cleanly",
		);
		if (!storm) throw new Error("missing storm vector");
		const stormHtml = renderHtml(storm.input.meta as AlertMeta, {
			body: storm.input.body,
		});
		expect(stormHtml).not.toMatch(NUMERIC_CLAMP_ATTR);
		expect(stormHtml).not.toContain('aria-expanded="');

		// 2. Short 53-char resolved alert (no labels/id): unclamped even at 200%
		const shortResolvedHtml = renderHtml(
			{
				source: "generic",
				severity: "sev2",
				status: "resolved",
				title: "Worker heartbeat is missing",
				summary: "No heartbeat has arrived from the worker in 5 minutes",
			},
			{ scale: 1, effectiveScale: 2.0 },
		);
		expect(shortResolvedHtml).not.toMatch(NUMERIC_CLAMP_ATTR);
		expect(shortResolvedHtml).not.toContain('aria-expanded="');

		// 3. Long single-paragraph resolved alert (130 chars, no labels/id):
		// clamped to 2 lines with "Show full alert"
		const longResolvedPara =
			"Worker heartbeat resumed after pod restart in ca-central-1 and completed three consecutive health probes without elevated retry latency.";
		const longResolvedHtml = renderHtml({
			source: "generic",
			severity: "sev2",
			status: "resolved",
			title: "Worker heartbeat recovered",
			summary: longResolvedPara,
		});
		expect(longResolvedHtml).toContain('data-number-of-lines="2"');
		expect(longResolvedHtml).toContain("Show full alert");

		// 4. Long single-paragraph firing alert (>300 chars, no labels/id):
		// clamped to 3 lines with "Show full alert", expands in place ONCE without duplicating.
		const longPara =
			"Queue consumer lag exceeded 10,000 messages across partitions 0 through 7 in ca-central-1 after the rolling deployment stalled on readiness checks and retry backpressure kept downstream batches queued past SLA while autoscaling waited for warm capacity across availability zones and dead-letter alarms remained quiet.";
		const longCard = bridgeAlertCard({
			origin: "integration",
			thread_root_id: undefined,
			body: `[SEV2] FIRING · Generic\nConsumer lag growing\n${longPara}`,
			alert_meta: { source: "generic", severity: "sev2", status: "firing" },
		});
		if (!longCard) throw new Error("long alert must project");

		const longSsr = renderToStaticMarkup(
			<DirectionProvider direction="ltr" locale="en">
				<AlertCard card={longCard} locale="en" />
			</DirectionProvider>,
		);
		expect(longSsr).toContain('data-number-of-lines="3"');
		expect(longSsr).toContain("Show full alert");

		activeShim = installDomShim();
		setLocaleSource(() => "en");
		const root = createRoot(
			activeShim.container as Parameters<typeof createRoot>[0],
		);
		act(() => {
			root.render(<AlertCard card={longCard} locale="en" />);
		});
		act(() => {
			state.togglePress?.();
		});
		expect(state.toggleExpanded).toBe(true);
		const expandedLong = stubTreeText(activeShim.container);
		expect(expandedLong).toContain("Hide details");
		expect(countOccurrences(expandedLong, longPara)).toBe(1);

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
	it("uses effectiveScale for AX3 badges (>= 2.3) and drops fixed leading-4 on the env pill at 200%", () => {
		const normal = renderHtml(
			{
				severity: "sev1",
				status: "firing",
				context: { service: "api", environment: "prod-2" },
			},
			{ scale: 1, effectiveScale: 1 },
		);
		const scale200 = renderHtml(
			{
				severity: "sev1",
				status: "firing",
				context: { service: "api", environment: "prod-2" },
			},
			// Real system mode: preference scale is 1 while platform effectiveScale is 2.0.
			{ scale: 1, effectiveScale: 2.0 },
		);
		const ax3 = renderHtml(
			{
				severity: "sev1",
				status: "firing",
				context: { service: "api", environment: "prod-2" },
			},
			// Real iOS AX3 system mode: preference scale stays 1 while effectiveScale is 2.35.
			{ scale: 1, effectiveScale: 2.35 },
		);
		expect(badgeClassesFor(normal, "SEV1").ink).toContain("leading-4");
		expect(badgeClassesFor(normal, "prod-2").ink).toContain("leading-4");
		expect(badgeClassesFor(scale200, "prod-2").ink).not.toContain("leading-4");
		expect(badgeClassesFor(ax3, "SEV1").ink).toContain("leading-none");
		expect(badgeClassesFor(ax3, "Firing").ink).toContain("leading-none");
		expect(badgeClassesFor(ax3, "prod-2").ink).not.toContain("leading-4");
	});

	it("isolates LTR technical tokens, secondary scope segments, and links in Urdu RTL without mutating URL or aria-label", () => {
		const url = "https://alerts.example.com:8443/monitors/queue";
		const host = "alerts.example.com:8443";
		const html = renderHtml(
			{
				status: "firing",
				incident_key: "d49bf3001122334455d478",
				context: {
					service: "clm-svc",
					environment: "prod-2",
					cluster: "eks-prod-2",
					namespace: "payments",
					resource: "checkout-worker-7c8d9f0a1b-kx9m2",
					resource_kind: "pod",
				},
				links: [{ url, host: "alerts.example.com", label: "Vendor (EU)" }],
			},
			{ locale: "ur" },
		);
		expect(html).toContain("\u2066clm-svc\u2069");
		expect(html).toContain("\u2066prod-2\u2069");
		expect(html).toContain("\u2066eks-prod-2 / payments\u2069");
		expect(html).toContain("\u2066pod: checkout-worker-7c8d9f0a1b-kx9m2\u2069");
		expect(html).not.toContain(
			"\u2066eks-prod-2 / payments\u2069 · \u2066pod:",
		);
		expect(html).toContain("\u2066d49bf3…d478\u2069");

		const links = [...html.matchAll(ANCHOR)].map((m) => m[0]);
		expect(links).toHaveLength(1);
		const link = links[0] ?? "";
		expect(link).toContain(`href="${url}"`);
		expect(link).toContain('target="_blank"');
		expect(link).toContain('rel="noopener noreferrer"');
		expect(link).toContain("min-height:48px");
		expect(link).toContain("-mx-1.5 max-w-full");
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
