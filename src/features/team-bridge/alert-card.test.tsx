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
import { inlineChartsContainerTouch } from "@/features/session/inline-chart-touch";
import { exitTextSelection } from "@/features/session/text-selection";
import { resetLocaleSource, setLocaleSource } from "@/i18n/locale";
import type { AlertMeta } from "@/team-bridge/contract";
import { type DomShim, installDomShim } from "@/testing/dom-shim";
import { DirectionProvider } from "@/ui/direction";
import { AlertCard } from "./alert-card";
import { bridgeAlertCard } from "./alert-model";
import vectors from "./alert-parser-vectors.json";
import { BridgeVisualList } from "./bridge-visual";

const state = vi.hoisted(() => ({
	os: "web" as "web" | "ios" | "android",
	scale: 1,
	effectiveScale: 1,
	togglePress: null as (() => void) | null,
	toggleExpanded: undefined as boolean | undefined,
	toggleMinHeight: undefined as number | undefined,
	pressables: [] as Array<{
		label?: string;
		onPress?: () => void;
		onLongPress?: () => void;
		onTouchStart?: () => void;
		minHeight?: number;
	}>,
	adjustables: [] as Array<{
		label?: string;
		onAccessibilityAction?: (event: {
			nativeEvent: { actionName: string };
		}) => void;
		onTouchStart?: () => void;
		ariaValueText?: string;
	}>,
	mountedInputs: new Map<
		string,
		{ value: string; editable?: boolean; multiline?: boolean }
	>(),
}));

vi.mock("react-native-gesture-handler", async () => {
	const { gestureHandlerModuleMock } = await import(
		"@/testing/native-gesture-mocks"
	);
	return gestureHandlerModuleMock();
});
vi.mock("react-native-svg", () => {
	const svgEl =
		(tag: string) =>
		({ children, ...props }: Record<string, unknown>) =>
			h(tag, props, children as never);
	return {
		__esModule: true,
		default: svgEl("svg"),
		Circle: svgEl("circle"),
		ClipPath: svgEl("clipPath"),
		Defs: svgEl("defs"),
		Line: svgEl("line"),
		LinearGradient: svgEl("linearGradient"),
		Path: svgEl("path"),
		Rect: svgEl("rect"),
		Stop: svgEl("stop"),
	};
});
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
	const ViewWithClasses = ({
		className,
		accessibilityRole,
		accessibilityLabel,
		onAccessibilityAction,
		onTouchStart,
		...props
	}: {
		className?: string;
		accessibilityRole?: string;
		accessibilityLabel?: string;
		onAccessibilityAction?: (event: {
			nativeEvent: { actionName: string };
		}) => void;
		onTouchStart?: () => void;
		"aria-valuetext"?: string;
	}) => {
		if (accessibilityRole === "adjustable") {
			state.adjustables.push({
				label: accessibilityLabel,
				onAccessibilityAction,
				onTouchStart,
				ariaValueText: props["aria-valuetext"],
			});
		}
		return h(rn.View as ElementType, {
			...props,
			accessibilityRole,
			accessibilityLabel,
			onAccessibilityAction,
			onTouchStart,
			dataSet: { classes: className },
		});
	};
	const PressableWithCapture = ({
		className,
		onPress,
		onLongPress,
		onTouchStart,
		accessibilityLabel,
		accessibilityState,
		style,
		...props
	}: {
		className?: string;
		onPress?: () => void;
		onLongPress?: () => void;
		onTouchStart?: () => void;
		accessibilityLabel?: string;
		accessibilityState?: { expanded?: boolean };
		style?: { minHeight?: number };
	}) => {
		state.pressables.push({
			label: accessibilityLabel,
			onPress,
			onLongPress,
			onTouchStart,
			minHeight: style?.minHeight,
		});
		if (accessibilityState && "expanded" in accessibilityState) {
			state.togglePress = onPress ?? null;
			state.toggleExpanded = accessibilityState.expanded;
			state.toggleMinHeight = style?.minHeight;
		}
		return h(rn.Pressable as ElementType, {
			...props,
			onPress,
			onLongPress,
			onTouchStart,
			accessibilityLabel,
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
	const { chartColorsFor } = await import("@/ui/chart-palette");
	const entry = themeEntry(null, "light");
	const colors = entry.colors as Record<string, string>;
	const chart = chartColorsFor(entry);
	return {
		useTokenColor: (token: string) => colors[token] ?? token,
		useTheme: () => ({
			active: entry,
			chart,
			theme: "light" as const,
			isDark: false,
		}),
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
const PIECEWISE_GAP_PATH = /<path[^>]+d="M[^"]+ M[^"]+"/;
const CURVE_PATH_COMMANDS = /<path[^>]+d="[^"]*[CcQqSs]/;
const Y_TICK_TOP_PX = /top:(-?\d+(?:\.\d+)?)px/g;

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
	state.pressables.length = 0;
	state.adjustables.length = 0;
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
		bodyWithheld?: boolean;
	} = {},
) => {
	const locale = options.locale ?? "en";
	state.scale = options.scale ?? 1;
	state.effectiveScale = options.effectiveScale ?? options.scale ?? 1;
	setLocaleSource(() => locale);
	const card = bridgeAlertCard(
		{
			origin: "integration",
			thread_root_id: undefined,
			body: options.body ?? "Queue alert",
			alert_meta,
		},
		{ bodyWithheld: options.bodyWithheld },
	);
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
		// Raw Datadog boilerplate prose stays collapsed in Zone 4 while Zone 3.5
		// promotes the structured metric threshold visual inline.
		expect(collapsedText).not.toContain("at all times during");
		expect(collapsedText).not.toContain("The monitor was last triggered at");
		expect(collapsedText).toContain(
			"kubernetes_state.cronjob.duration_since_last_successful",
		);
		expect(collapsedText).toContain(">14.4K");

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
		// React 19 calls createElementNS when mounting <svg> inside createRoot.
		const shimDoc = globalThis.document as unknown as {
			createElement: (tag: string) => unknown;
			createElementNS?: (ns: string, tag: string) => unknown;
		};
		shimDoc.createElementNS = (_ns, tag) => shimDoc.createElement(tag);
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

describe("Zone 3.5 alert visuals (all 4 kinds, AX3, RTL, resolved de-escalation, H3, single SelectableMessage)", () => {
	it("renders timeseries with piecewise-linear null breaks, dual-encoded threshold dashes, critical wash, off-scale note, and sparse markers", () => {
		const html = renderHtml({
			source: "generic",
			severity: "sev1",
			status: "firing",
			title: "ALB latency",
			visuals: [
				{
					kind: "timeseries",
					title: "p99 latency",
					unit: "s",
					window: "15m",
					timestamps: [
						"2026-12-13T15:25:00Z",
						"2026-12-13T15:27:00Z",
						"2026-12-13T15:29:00Z",
						"2026-12-13T15:31:00Z",
					],
					series: [{ label: "p99", values: [6.2, null, 9.1, 12.4] }],
					thresholds: [
						{ level: "warning", value: 8, operator: ">" },
						{ level: "critical", value: 10, operator: ">" },
						{ level: "info", value: 5, operator: ">" },
					],
					current_value: 12.4,
					breached_level: "critical",
				},
			],
		});
		expect(html).toContain("p99 latency");
		expect(html).toContain("12.4s");
		expect(html).toContain("Critical");
		expect(html).toContain("Window 15m");
		expect(html).toContain('role="slider"');
		expect(html).toContain('stroke-dasharray="4 3"');
		expect(html).toContain('stroke-dasharray="7 3"');
		expect(html).toContain('stroke-dasharray="2 3"');
		expect(html).toContain('fill-opacity="0.65"');
		// Null gap creates two M commands (piecewise-linear, no cubic spline).
		expect(html).toMatch(PIECEWISE_GAP_PATH);
		expect(html).not.toMatch(CURVE_PATH_COMMANDS);

		// Sparse M-of-N series shows point markers without dense area fill, and
		// off-scale threshold (> 3x span) renders an explicit off-scale note.
		const sparseOffScale = renderHtml({
			source: "generic",
			severity: "sev2",
			status: "firing",
			title: "Removals",
			visuals: [
				{
					kind: "timeseries",
					title: "Row removals",
					unit: "count",
					sparse: true,
					timestamps: ["2026-12-13T15:31:00Z", "2026-12-13T15:35:00Z"],
					series: [{ label: "Row removals", values: [22, 31] }],
					thresholds: [
						{ level: "warning", value: 25, operator: ">" },
						{ level: "critical", value: 250_000, operator: ">" },
					],
					current_value: 31,
					breached_level: "warning",
				},
			],
		});
		expect(sparseOffScale).toContain("↑ Crit 250K (off scale)");
		expect(sparseOffScale).not.toContain("<linearGradient");
	});

	it("renders threshold B1 bullet gauge with mandatory border-control stroke and B2 two-stage strip with anti-duplication", () => {
		const b1Html = renderHtml({
			source: "alertmanager",
			severity: "sev1",
			status: "firing",
			title: "High latency",
			visuals: [
				{
					kind: "threshold",
					title: "HTTP p99 latency",
					unit: "s",
					window: "15m",
					current_value: 12.4,
					breached_level: "critical",
					thresholds: [
						{ level: "warning", value: 6, operator: ">" },
						{ level: "critical", value: 8, operator: ">" },
					],
				},
			],
		});
		expect(b1Html).toContain("12.4s");
		// Mandatory border-control light token (#857f70) outlines the 12px sunken track.
		expect(b1Html).toContain('stroke="#857f70"');
		expect(b1Html).toContain("Crit &gt;8s");

		// B2 rule-only two-stage + anti-duplication on single-line threshold summary
		const b2Html = renderHtml(
			{
				source: "alertmanager",
				severity: "sev2",
				status: "firing",
				title: "Core service latency",
			},
			{
				body: "[SEV2] FIRING · Alertmanager\nCore service latency\nHTTP p99 latency >8s for 15m",
			},
		);
		expect(b2Html).toContain("HTTP p99 latency");
		expect(b2Html).toContain("&gt;8s");
		expect(b2Html).toContain("Window 15m");
		// Zone 3's duplicate single-line summary is suppressed (appears once via Zone 3.5).
		expect(countOccurrences(b2Html, "HTTP p99 latency")).toBe(2); // title + a11y label, not Zone 3 prose
		expect(b2Html).not.toContain("HTTP p99 latency &gt;8s for 15m");
	});

	it("renders bar Mode C-Stacked capped at 6 inline rows and metrics 2-col collapsing to 1-col at AX3", () => {
		const items = Array.from({ length: 8 }, (_, i) => ({
			label: `zone-${i + 1}`,
			value: 100 - i * 10,
		}));
		const barHtml = renderHtml({
			source: "grafana",
			severity: "sev2",
			status: "firing",
			title: "Zone error rates",
			visuals: [
				{
					kind: "bar",
					title: "5xx rate by zone",
					unit: "%",
					items,
					thresholds: [{ level: "critical", value: 80, operator: ">" }],
				},
			],
		});
		expect(barHtml).toContain("zone-1");
		expect(barHtml).toContain("zone-6");
		expect(barHtml).not.toContain("zone-7");
		expect(barHtml).toContain("Showing top 6 of 8");
		expect(barHtml).toContain("Critical");

		const metricsMeta: AlertMeta = {
			source: "generic",
			severity: "sev2",
			status: "firing",
			title: "Deploy metrics",
			visuals: [
				{
					kind: "metrics",
					title: "Canary KPIs",
					stats: [
						{
							label: "Error rate",
							value: 4.2,
							unit: "%",
							delta: 3.1,
							tone: "danger",
						},
						{ label: "Throughput", value: 1240, unit: "req/s" },
					],
				},
			],
		};
		const standardMetrics = renderHtml(metricsMeta, {
			scale: 1,
			effectiveScale: 1,
		});
		// 2-col hairline divider at 100%
		expect(standardMetrics).toContain("border-s border-hairline ps-3");
		expect(standardMetrics).toContain("+3.1%");

		// AX3 (`effectiveScale >= LARGE_TEXT_SCALE`) collapses metrics to 1-col list
		// without border-s column dividers, and drops fixed leading-4 on B2 chips.
		const ax3Metrics = renderHtml(metricsMeta, {
			scale: 1,
			effectiveScale: 2.0,
		});
		expect(ax3Metrics).not.toContain("border-s border-hairline ps-3");
		expect(ax3Metrics).toContain("border-t border-hairline");
	});

	it("de-escalates visuals on resolved alerts, omits visuals when bodyWithheld is true, and pins SVG LTR in Urdu RTL", () => {
		const resolvedHtml = renderHtml({
			source: "alertmanager",
			severity: "sev1",
			status: "resolved",
			title: "High latency",
			visuals: [
				{
					kind: "threshold",
					title: "HTTP p99 latency",
					unit: "s",
					breached_level: "critical",
					thresholds: [{ level: "critical", value: 8, operator: ">" }],
				},
			],
		});
		expect(resolvedHtml).toContain("border-hairline bg-sunken");
		expect(resolvedHtml).not.toContain("bg-danger-wash");

		const withheldHtml = renderHtml(
			{
				source: "generic",
				severity: "sev1",
				status: "firing",
				title: "Withheld",
				visuals: [
					{
						kind: "metrics",
						title: "Secret KPI",
						stats: [{ label: "Value", value: 99 }],
					},
				],
			},
			{ bodyWithheld: true },
		);
		expect(withheldHtml).not.toContain("Secret KPI");

		const urduHtml = renderHtml(
			{
				source: "generic",
				severity: "sev1",
				status: "firing",
				title: "Latency spike",
				visuals: [
					{
						kind: "timeseries",
						title: "HTTP p99",
						unit: "s",
						timestamps: ["2026-12-13T15:29:00Z", "2026-12-13T15:30:00Z"],
						series: [{ label: "p99", values: [7.5, 12.4] }],
						thresholds: [{ level: "critical", value: 8, operator: ">" }],
						current_value: 12.4,
						breached_level: "critical",
					},
				],
			},
			{ locale: "ur" },
		);
		// Plot root stays pinned LTR while hero numbers carry LTR isolates.
		expect(urduHtml).toContain("direction:ltr");
		expect(urduHtml).toContain("\u206612.4s\u2069");
	});

	it("renders visuals 0..1 inline, folds visuals 2..3 into Zone 4 well on surface, and keeps ONE SelectableMessage with copy-all visual summaries", () => {
		state.os = "ios";
		activeShim = installDomShim();
		// React 19 calls createElementNS when mounting <svg> inside createRoot.
		const shimDoc = globalThis.document as unknown as {
			createElement: (tag: string) => unknown;
			createElementNS?: (ns: string, tag: string) => unknown;
		};
		shimDoc.createElementNS = (_ns, tag) => shimDoc.createElement(tag);
		setLocaleSource(() => "en");

		const card = bridgeAlertCard({
			origin: "integration",
			thread_root_id: undefined,
			body: "[SEV1] FIRING · Generic\nMulti-signal alert",
			alert_meta: {
				source: "generic",
				severity: "sev1",
				status: "firing",
				title: "Multi-signal alert",
				labels: [{ key: "service", value: "checkout" }],
				visuals: [
					{
						kind: "metrics",
						title: "Visual One",
						stats: [{ label: "Error rate", value: 5.5, unit: "%" }],
					},
					{
						kind: "metrics",
						title: "Visual Two",
						stats: [{ label: "Queue depth", value: 420 }],
					},
					{
						kind: "metrics",
						title: "Visual Three Folded",
						stats: [{ label: "CPU", value: 88, unit: "%" }],
					},
					{
						kind: "metrics",
						title: "Visual Four Folded",
						stats: [{ label: "Memory", value: 91, unit: "%" }],
					},
				],
			},
		});
		if (!card) throw new Error("multi-visual alert must project");

		const host: HostSelection = {
			id: "team-bridge:timeline:bcm_multi_visual",
			onLongPress: vi.fn(),
			accessibility: {},
		};
		const root = createRoot(
			activeShim.container as Parameters<typeof createRoot>[0],
		);
		act(() => {
			root.render(<AlertCard card={card} host={host} locale="en" />);
		});

		const collapsedText = stubTreeText(activeShim.container);
		expect(collapsedText).toContain("Visual One");
		expect(collapsedText).toContain("Visual Two");
		expect(collapsedText).not.toContain("Visual Three Folded");
		expect(collapsedText).not.toContain("Visual Four Folded");
		// 1 label + 2 folded visuals = 3 details
		expect(collapsedText).toContain("Show 3 details");

		// Expand Zone 4 to reveal folded visuals 2..3
		act(() => {
			state.togglePress?.();
		});
		const expandedText = stubTreeText(activeShim.container);
		expect(expandedText).toContain("Visual Three Folded");
		expect(expandedText).toContain("Visual Four Folded");

		// Single SelectableMessage registers ONE TextInput with concise 1-line visual summaries.
		let entered = false;
		act(() => {
			entered = requestTextSelection(host.id);
		});
		expect(entered).toBe(true);
		expect([...state.mountedInputs.values()]).toHaveLength(1);
		const copyText = [...state.mountedInputs.values()][0]?.value ?? "";
		expect(copyText).toContain("Visual One: Error rate 5.5%");
		expect(copyText).toContain("Visual Four Folded: Memory 91%");

		act(() => {
			exitTextSelection(host.id);
			root.unmount();
		});
	});

	it("isolates ONLY numeric/operator values in Urdu RTL (D1), stacks B2 cleanly at AX3 (D2), keeps AX3 Y-tick clearance (D6), omits sunken bar tracks (D8), and drops inner border in Zone 4 well (D9)", () => {
		// D1: Urdu RTL isolates ONLY the value inside localized threshold tags (never wraps Arabic words in \u2066...\u2069).
		const urduThresholdHtml = renderHtml(
			{
				source: "alertmanager",
				severity: "sev1",
				status: "firing",
				title: "Latency",
				visuals: [
					{
						kind: "threshold",
						title: "HTTP p99 latency",
						unit: "s",
						window: "15m",
						current_value: 12.4,
						breached_level: "critical",
						thresholds: [
							{ level: "warning", value: 6, operator: ">" },
							{ level: "critical", value: 8, operator: ">" },
						],
					},
					{
						kind: "threshold",
						title: "Two-stage rule",
						unit: "s",
						breached_level: "critical",
						thresholds: [
							{ level: "warning", value: 6, operator: ">" },
							{ level: "critical", value: 8, operator: ">" },
						],
					},
					{
						kind: "threshold",
						title: "Single-stage rule",
						unit: "s",
						breached_level: "critical",
						thresholds: [{ level: "critical", value: 8, operator: ">" }],
					},
				],
			},
			{ locale: "ur" },
		);
		// Operator expression is isolated inside Urdu threshold label, while outer Urdu label is NOT wrapped in \u2066...\u2069.
		expect(urduThresholdHtml).toContain("شدید \u2066&gt;8s\u2069");
		expect(urduThresholdHtml).not.toContain("\u2066شدید");
		expect(urduThresholdHtml).toContain("\u2066&gt;8s\u2069");

		// D2: B2 Rule-Only stacks vertically at AX3 with max-w-full shrink on chips so nothing overflows.
		const b2Ax3Html = renderHtml(
			{
				source: "alertmanager",
				severity: "sev1",
				status: "firing",
				title: "Core latency",
				visuals: [
					{
						kind: "threshold",
						title: "HTTP p99 latency",
						metric: "http_request_duration_seconds_p99",
						unit: "s",
						window: "15m",
						breached_level: "critical",
						thresholds: [{ level: "critical", value: 8, operator: ">" }],
					},
				],
			},
			{ effectiveScale: 2.0 },
		);
		expect(b2Ax3Html).toContain("flex-col items-stretch");
		expect(b2Ax3Html).toContain("max-w-full shrink flex-row flex-wrap");

		// D6: At AX3 (2.0x), Timeseries top Y-axis tick never gets a negative top offset.
		const tsAx3Html = renderHtml(
			{
				source: "generic",
				severity: "sev1",
				status: "firing",
				title: "Latency",
				visuals: [
					{
						kind: "timeseries",
						title: "p99 latency",
						metric: "http_request_duration_seconds_p99",
						unit: "s",
						window: "15m",
						timestamps: ["2026-12-13T15:25:00Z", "2026-12-13T15:30:00Z"],
						series: [{ label: "p99", values: [4.2, 11.8] }],
						thresholds: [{ level: "critical", value: 8, operator: ">" }],
						current_value: 11.8,
					},
				],
			},
			{ effectiveScale: 2.0 },
		);
		const yTickMatches = [...tsAx3Html.matchAll(Y_TICK_TOP_PX)].map((m) =>
			Number(m[1]),
		);
		expect(yTickMatches.length).toBeGreaterThan(0);
		for (const top of yTickMatches) {
			expect(top).toBeGreaterThanOrEqual(0);
		}

		// D8: BarVisual draws directly on surface with hairline baseline (never a solid sunken track rect).
		const barHtml = renderHtml({
			source: "grafana",
			severity: "sev2",
			status: "firing",
			title: "Zone errors",
			visuals: [
				{
					kind: "bar",
					title: "5xx by zone",
					unit: "%",
					palette: "categorical",
					items: [
						{ label: "zone-a", value: 12 },
						{ label: "zone-b", value: 45 },
					],
				},
			],
		});
		expect(barHtml).not.toContain('fill="#ebe5d8"');
		expect(barHtml).toContain("<line");

		// D9: Folded Zone 4 visuals keep bg-surface without a redundant inner border.
		setLocaleSource(() => "en");
		const wellHtml = renderToStaticMarkup(
			<DirectionProvider direction="ltr" locale="en">
				<BridgeVisualList
					visuals={[
						{
							kind: "metrics",
							title: "Folded KPI",
							stats: [{ label: "CPU", value: 88, unit: "%" }],
						},
					]}
					locale="en"
					inSunkenWell
				/>
			</DirectionProvider>,
		);
		expect(wellHtml).toContain(
			'data-classes="min-w-0 rounded-xs bg-surface p-2.5"',
		);
		expect(wellHtml).not.toContain("border border-hairline bg-surface");
	});

	it("enforces 44pt touch targets (D4), non-duplicated B1/bar in-flow readouts (D3), null-point No data readout (D7), outside-tap dismissal (M1), and long-press forwarding (m3)", () => {
		const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
		state.os = "ios";
		activeShim = installDomShim();
		// React 19 calls createElementNS when mounting <svg> inside createRoot.
		const shimDoc = globalThis.document as unknown as {
			createElement: (tag: string) => unknown;
			createElementNS?: (ns: string, tag: string) => unknown;
		};
		shimDoc.createElementNS = (_ns, tag) => shimDoc.createElement(tag);
		setLocaleSource(() => "en");

		const card = bridgeAlertCard({
			origin: "integration",
			thread_root_id: undefined,
			body: "[SEV1] FIRING · Generic\nInteractive visuals",
			alert_meta: {
				source: "generic",
				severity: "sev1",
				status: "firing",
				title: "Interactive visuals",
				visuals: [
					{
						kind: "timeseries",
						title: "Latency with gap",
						unit: "s",
						labels: ["10:00", "10:05", "10:10"],
						series: [{ label: "p99", values: [4.2, null, 9.8] }],
						thresholds: [{ level: "critical", value: 8, operator: ">" }],
					},
					{
						kind: "threshold",
						title: "API p99",
						unit: "s",
						current_value: 9.2,
						breached_level: "critical",
						thresholds: [
							{ level: "warning", value: 6, operator: ">" },
							{ level: "critical", value: 8, operator: ">" },
						],
					},
					{
						kind: "bar",
						title: "Zone load",
						unit: "%",
						items: [
							{ label: "zone-a", value: 40 },
							{ label: "zone-b", value: 88 },
						],
						thresholds: [{ level: "critical", value: 80, operator: ">" }],
					},
				],
			},
		});
		if (!card) throw new Error("interactive alert must project");

		const onLongPress = vi.fn();
		const host: HostSelection = {
			id: "team-bridge:timeline:bcm_interactive",
			onLongPress,
			accessibility: {},
		};
		const root = createRoot(
			activeShim.container as Parameters<typeof createRoot>[0],
		);
		act(() => {
			root.render(<AlertCard card={card} host={host} locale="en" />);
		});

		// Expand Zone 4 so the 3rd visual (BarVisual) mounts as well.
		act(() => {
			state.togglePress?.();
		});

		// D10: zero pointerEvents deprecation warnings.
		const pointerEventsWarnings = warnSpy.mock.calls.filter((call) =>
			String(call[0]).includes("pointerEvents"),
		);
		expect(pointerEventsWarnings).toHaveLength(0);
		warnSpy.mockRestore();

		// D7: Stepping onto index 1 (null gap) announces and renders "No data" (never reverts to resting summary).
		const tsAdjustable = state.adjustables.at(-1);
		expect(tsAdjustable).toBeDefined();
		act(() => {
			tsAdjustable?.onAccessibilityAction?.({
				nativeEvent: { actionName: "increment" },
			});
		});
		act(() => {
			state.adjustables.at(-1)?.onAccessibilityAction?.({
				nativeEvent: { actionName: "increment" },
			});
		});
		const afterNullStep = stubTreeText(activeShim.container);
		expect(afterNullStep).toContain("No data");
		expect(state.adjustables.at(-1)?.ariaValueText).toContain("10:05, No data");

		// Outside tap via inlineChartsContainerTouch() clears pinned timeseries readout.
		act(() => {
			inlineChartsContainerTouch();
		});
		expect(state.adjustables.at(-1)?.ariaValueText).toBe(
			"Latency with gap: 3 points",
		);

		// D3 + D4 + M1 + m3: B1 bullet gauge meets 44pt floor, forwards onLongPress,
		// opens non-duplicated in-flow readout, and dismisses on outside container touch.
		const gaugePressable = state.pressables.find((p) =>
			p.label?.startsWith("API p99:"),
		);
		expect(gaugePressable?.minHeight).toBeGreaterThanOrEqual(44);
		gaugePressable?.onLongPress?.();
		expect(onLongPress).toHaveBeenCalledTimes(1);
		act(() => {
			gaugePressable?.onTouchStart?.();
			gaugePressable?.onPress?.();
		});
		const gaugeOpenText = stubTreeText(activeShim.container);
		expect(gaugeOpenText).toContain("Current");
		expect(gaugeOpenText).toContain("Warning");
		expect(gaugeOpenText).toContain(">6s");
		expect(gaugeOpenText).toContain("Critical");
		expect(gaugeOpenText).toContain(">8s");
		expect(gaugeOpenText).not.toContain("Warn >6s6s");
		// First container touch consumes the same-touch flag set by onTouchStart;
		// the next outside touch dismisses the pinned readout.
		act(() => {
			inlineChartsContainerTouch();
		});
		expect(stubTreeText(activeShim.container)).toContain("Current");
		act(() => {
			inlineChartsContainerTouch();
		});
		expect(stubTreeText(activeShim.container)).not.toContain("Current");

		// D4 + M1 + m3: BarVisual rows meet 44pt floor, forward onLongPress,
		// open in-flow readout on the last row, and dismiss on outside touch.
		const lastBarRow = state.pressables.find((p) => p.label === "zone-b, 88%");
		expect(lastBarRow?.minHeight).toBeGreaterThanOrEqual(44);
		lastBarRow?.onLongPress?.();
		expect(onLongPress).toHaveBeenCalledTimes(2);
		act(() => {
			lastBarRow?.onTouchStart?.();
			lastBarRow?.onPress?.();
		});
		const barOpenText = stubTreeText(activeShim.container);
		expect(barOpenText).toContain("Current");
		expect(barOpenText).toContain("88%");
		expect(barOpenText).toContain(">80%");
		act(() => {
			inlineChartsContainerTouch();
		});
		act(() => {
			inlineChartsContainerTouch();
		});
		expect(stubTreeText(activeShim.container)).not.toContain("Current");

		act(() => {
			root.unmount();
		});
	});
});
