import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SessionSummary } from "@/contracts";
import { SessionChipDrawnContext } from "@/features/session/session-chip-host";
import { createListStore, type ListStoreApi } from "@/state/list-store";
import { installDomShim } from "@/testing/dom-shim";
import { CONTROL, SURFACE } from "@/ui/a11y";

const host = vi.hoisted(() => ({
	os: "web" as "ios" | "android" | "web",
	openTopLevel: vi.fn(),
	store: null as unknown as ListStoreApi,
	nodes: new Map<string, Record<string, unknown>>(),
	ticks: [] as string[],
}));

vi.mock("@/features/sessions/top-level-navigation", () => ({
	useOpenTopLevel: () => host.openTopLevel,
}));

vi.mock("@/features/auth/connection-provider", () => ({
	get listStore() {
		return host.store;
	},
}));

vi.mock("react-native-gesture-handler", async () => {
	const { gestureHandlerModuleMock } = await import(
		"@/testing/native-gesture-mocks"
	);
	return gestureHandlerModuleMock();
});

vi.mock("react-native", () => {
	const record = (props: Record<string, unknown>) => {
		if (typeof props.testID === "string") host.nodes.set(props.testID, props);
		return {
			"data-testid": props.testID,
			"data-class": props.className,
		};
	};
	return {
		Platform: {
			get OS() {
				return host.os;
			},
			select: (options: Record<string, unknown>) =>
				host.os in options ? options[host.os] : options.default,
		},
		Text: (props: Record<string, unknown>) =>
			createElement("span", record(props), props.children as ReactNode),
		View: (props: Record<string, unknown>) =>
			createElement("div", record(props), props.children as ReactNode),
		ScrollView: (props: Record<string, unknown>) =>
			createElement("div", record(props), props.children as ReactNode),
		Pressable: (props: Record<string, unknown>) =>
			createElement(
				"button",
				{ type: "button", ...record(props) },
				(props.children ?? null) as ReactNode,
			),
		Linking: { openURL: vi.fn(async () => undefined) },
		useWindowDimensions: () => ({ width: 800, height: 600 }),
		Animated: {
			View: (props: Record<string, unknown>) =>
				createElement("div", record(props), props.children as ReactNode),
			Value: class {
				setValue() {}
				stopAnimation() {}
			},
			timing: () => ({ start() {} }),
		},
		AccessibilityInfo: { isReduceMotionEnabled: async () => true },
		PanResponder: { create: () => ({ panHandlers: {} }) },
	};
});

vi.mock("react-native-svg", () => {
	const node = ({ children }: { children?: ReactNode }) =>
		createElement("svg", null, children);
	return {
		default: node,
		Circle: node,
		Defs: node,
		Line: node,
		LinearGradient: node,
		Path: node,
		Polyline: node,
		Rect: node,
		Stop: node,
	};
});

vi.mock("expo-clipboard", () => ({
	setStringAsync: vi.fn(async () => true),
}));

vi.mock("@/lib/haptics", () => ({
	haptic: (kind: string) => host.ticks.push(kind),
}));

vi.mock("@/ui/appearance", () => ({
	useReducedMotion: () => false,
	useTokenColor: () => "#ffffff",
	useTheme: () => ({ active: { colors: {} }, chart: [], theme: "light" }),
}));

vi.mock("@/ui/direction", () => ({
	useIsRTL: () => false,
	useComposedDir: () => ({}),
	LTR_TEXT: { writingDirection: "ltr" },
	TEXT_END_CLASS: "web:text-end native:text-right",
}));

vi.mock("@/ui/elevation", () => ({
	useShadow: () => ({}),
}));

vi.mock("@/ui/text-scale-provider", () => ({
	useTextScale: () => ({ scale: 1, effectiveScale: 1, variables: {} }),
}));

vi.mock("@/ui/components/sheet", () => ({
	Sheet: ({
		visible,
		title,
		children,
		footer,
		testID,
	}: {
		visible: boolean;
		title: string;
		children?: ReactNode;
		footer?: ReactNode;
		testID?: string;
	}) => {
		if (!visible) return null;
		if (testID) host.nodes.set(testID, { visible, title });
		return createElement(
			"section",
			{ "data-testid": testID },
			createElement("h2", null, title),
			children,
			footer,
		);
	},
}));

vi.mock("@/ui/components/button", () => ({
	Button: (props: {
		label: string;
		onPress: () => void;
		disabled?: boolean;
		testID?: string;
	}) => {
		if (props.testID) host.nodes.set(props.testID, props);
		return createElement(
			"button",
			{ type: "button", disabled: props.disabled },
			props.label,
		);
	},
}));

const { SessionMentionHost } = await import(
	"@/features/session/components/session-mention-host"
);
const { Markdown } = await import("@/features/session/components/markdown");

function makeSession(
	id: string,
	overrides: Partial<SessionSummary> = {},
): SessionSummary {
	return {
		session_id: id,
		section: "active",
		pinned: false,
		conversation_name: `Session ${id}`,
		cwd: "/Users/dev/project",
		model_label: "claude-opus-4",
		streaming: false,
		needs_attention: false,
		unseen: false,
		pending_kind: "",
		leaving: "",
		updating: "",
		subagents_running: 0,
		subagents_queued: 0,
		todos_open: 0,
		mtime: Math.floor(Date.now() / 1000) - 120,
		completion_kind: "",
		...overrides,
	};
}

const handler = (props: Record<string, unknown> | undefined, name: string) => {
	const fn = props?.[name];
	if (typeof fn !== "function") throw new Error(`missing handler ${name}`);
	return fn as (event: unknown) => void;
};

describe("SessionMentionHost end-to-end flow", () => {
	beforeEach(() => {
		host.os = "web";
		host.openTopLevel.mockClear();
		host.store = createListStore();
		host.nodes.clear();
		host.ticks.length = 0;
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("opens mentioned sessions via useOpenTopLevel preserving remote owner metadata, ignores self-links, lazily mounts web hover popover, and hoists details Sheet", () => {
		vi.useFakeTimers();
		host.store.getState().applyFrame({
			sessions: [
				makeSession("sess-self", { conversation_name: "Current Session" }),
				makeSession("sess-remote", {
					conversation_name: "Remote Worker",
					locality: "remote",
					owner_device: "mac-studio",
					owner_device_name: "Mac Studio",
					reachable: true,
					live_state: "busy",
				}),
			],
			degraded: [],
		});

		const dom = installDomShim();
		const root = createRoot(dom.container as unknown as Element);
		try {
			act(() => {
				root.render(
					createElement(
						SessionMentionHost,
						{ currentSessionId: "sess-self" },
						createElement(
							SessionChipDrawnContext.Provider,
							{ value: true },
							createElement(Markdown, {
								text: "Compare [Self](session://sess-self), [Remote](session://sess-remote), and [Archived](session://sess-old-99).",
							}),
						),
					),
				);
			});

			// At rest: zero hover popovers and zero open sheets mounted.
			expect(host.nodes.has(SURFACE.sessionMentionPopover)).toBe(false);
			expect(host.nodes.has(SURFACE.sessionMentionSheet)).toBe(false);

			// Self-link tap is a no-op.
			act(() => {
				handler(
					host.nodes.get("session-mention-chip-sess-self"),
					"onPress",
				)({
					stopPropagation: vi.fn(),
					preventDefault: vi.fn(),
				});
			});
			expect(host.openTopLevel).not.toHaveBeenCalled();

			// Remote chip tap replaces the top-level screen via sessionTargetOf(row)
			// preserving remote + owner params.
			act(() => {
				handler(
					host.nodes.get("session-mention-chip-sess-remote"),
					"onPress",
				)({
					stopPropagation: vi.fn(),
					preventDefault: vi.fn(),
				});
			});
			expect(host.openTopLevel).toHaveBeenCalledWith({
				name: "session/[id]",
				params: { id: "sess-remote", remote: "1", owner: "mac-studio" },
			});

			// Unresolved chip tap falls back to top-level sessionTarget(sessionId).
			act(() => {
				handler(
					host.nodes.get("session-mention-chip-sess-old-99"),
					"onPress",
				)({
					stopPropagation: vi.fn(),
					preventDefault: vi.fn(),
				});
			});
			expect(host.openTopLevel).toHaveBeenLastCalledWith({
				name: "session/[id]",
				params: { id: "sess-old-99" },
			});

			// Web mouse hover lazily mounts popover and dismisses after leave delay.
			const rect = {
				top: 240,
				bottom: 260,
				left: 60,
				right: 180,
				width: 120,
				height: 20,
			};
			act(() => {
				handler(
					host.nodes.get("session-mention-chip-sess-remote"),
					"onPointerEnter",
				)({
					pointerType: "mouse",
					currentTarget: { getBoundingClientRect: () => rect },
				});
			});
			expect(host.nodes.has(SURFACE.sessionMentionPopover)).toBe(true);

			// Moving pointer onto the popover keeps it open; leaving closes after delay.
			act(() => {
				handler(
					host.nodes.get("session-mention-chip-sess-remote"),
					"onPointerLeave",
				)({ pointerType: "mouse" });
			});
			act(() => {
				handler(
					host.nodes.get(SURFACE.sessionMentionPopover),
					"onPointerEnter",
				)(undefined);
			});
			act(() => {
				vi.advanceTimersByTime(200);
			});
			expect(host.nodes.has(SURFACE.sessionMentionPopover)).toBe(true);

			host.nodes.delete(SURFACE.sessionMentionPopover);
			act(() => {
				handler(
					host.nodes.get("session-mention-chip-sess-remote"),
					"onPointerLeave",
				)({ pointerType: "mouse" });
				vi.advanceTimersByTime(150);
			});
			expect(host.nodes.has(SURFACE.sessionMentionPopover)).toBe(false);

			// Long-press opens the single hoisted Sheet (and triggers selection haptic).
			act(() => {
				handler(
					host.nodes.get("session-mention-chip-sess-remote"),
					"onLongPress",
				)({
					stopPropagation: vi.fn(),
					preventDefault: vi.fn(),
				});
			});
			expect(host.ticks).toEqual(["selection"]);
			expect(host.nodes.has(SURFACE.sessionMentionSheet)).toBe(true);
			expect(host.nodes.has(CONTROL.sessionMentionOpen)).toBe(true);
		} finally {
			act(() => {
				root.unmount();
			});
			dom.dispose();
		}
	});
});
