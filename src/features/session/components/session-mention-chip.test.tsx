import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SessionSummary } from "@/contracts";
import {
	SessionChipDrawnContext,
	type SessionChipHost,
	SessionChipHostContext,
} from "@/features/session/session-chip-host";
import {
	SESSION_MENTION_SPINNER_FRAMES,
	SESSION_MENTION_SPINNER_MS,
	SESSION_MENTION_SPINNER_REDUCED,
} from "@/features/session/session-mention";
import { t } from "@/i18n";
import { createListStore } from "@/state/list-store";
import { useUiStore } from "@/state/ui-store";
import { installDomShim } from "@/testing/dom-shim";
import { CONTROL, SURFACE } from "@/ui/a11y";

const host = vi.hoisted(() => ({
	os: "ios" as "ios" | "android" | "web",
	reduceMotion: false,
	nodes: new Map<string, Record<string, unknown>>(),
	renderCounts: new Map<string, number>(),
	classes: [] as string[],
	copied: [] as string[],
	ticks: [] as string[],
	openUrl: vi.fn(async (_url: string) => undefined),
}));

vi.mock("react-native-gesture-handler", async () => {
	const { gestureHandlerModuleMock } = await import(
		"@/testing/native-gesture-mocks"
	);
	return gestureHandlerModuleMock();
});

vi.mock("react-native", () => {
	const record = (props: Record<string, unknown>) => {
		if (typeof props.className === "string") host.classes.push(props.className);
		if (typeof props.testID === "string") {
			host.nodes.set(props.testID, props);
			host.renderCounts.set(
				props.testID,
				(host.renderCounts.get(props.testID) ?? 0) + 1,
			);
		}
		return {
			"data-testid": props.testID,
			"data-class": props.className,
			"data-style": props.style ? JSON.stringify(props.style) : undefined,
			"aria-label": props.accessibilityLabel ?? props["aria-label"],
			role: props.accessibilityRole ?? props.role,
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
		Linking: { openURL: host.openUrl },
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

// The real Markdown tree imports reply icons even when rendering only mentions.
vi.mock("lucide-react-native", () => ({
	Check: () => null,
	Pencil: () => null,
	ChevronUp: () => null,
	ChevronDown: () => null,
	X: () => null,
}));
vi.mock("expo-clipboard", () => ({
	setStringAsync: async (value: string) => {
		host.copied.push(value);
		return true;
	},
}));

vi.mock("@/lib/haptics", () => ({
	haptic: (kind: string) => host.ticks.push(kind),
}));

vi.mock("@/ui/appearance", () => ({
	useReducedMotion: () => host.reduceMotion,
	useTokenColor: () => "#ffffff",
	useTheme: () => ({ active: { colors: {} }, chart: [], theme: "light" }),
}));

vi.mock("uniwind", () => ({
	ScopedVariables: ({ children }: { children?: ReactNode }) => children ?? null,
}));

vi.mock("@/ui/direction", () => ({
	useIsRTL: () => false,
	useComposedDir: () => ({}),
	LTR_TEXT: { writingDirection: "ltr" },
	TEXT_END_CLASS: "web:text-end native:text-right",
	DirectionView: (props: Record<string, unknown>) => {
		if (typeof props.testID === "string") host.nodes.set(props.testID, props);
		return createElement(
			"div",
			{ "data-testid": props.testID },
			props.children as ReactNode,
		);
	},
}));

vi.mock("@/ui/elevation", () => ({
	useShadow: () => ({}),
}));

vi.mock("@/ui/text-scale-provider", () => ({
	useTextScale: () => ({
		scale: 1,
		effectiveScale: 1,
		variables: {},
	}),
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
		if (testID) host.nodes.set(testID, { visible, title, testID });
		return createElement(
			"section",
			{ "data-testid": testID, "data-title": title },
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
			{
				type: "button",
				disabled: props.disabled,
				"data-testid": props.testID,
			},
			props.label,
		);
	},
}));

const { SessionMentionChip, sessionMentionSpinnerUsers } = await import(
	"@/features/session/components/session-mention-chip"
);
const { SessionMentionHoverCard, SessionMentionSheet } = await import(
	"@/features/session/components/session-mention-sheet"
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
		conversation_name: `Title ${id}`,
		cwd: "/Users/dev/repos/app",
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
		mtime: Math.floor(Date.now() / 1000) - 300,
		completion_kind: "",
		...overrides,
	};
}

/** Recursively collects visible text from the lightweight DOM shim tree. */
function textOf(node: unknown): string {
	if (!node || typeof node !== "object") return "";
	const n = node as {
		nodeType?: number;
		nodeValue?: string | null;
		textContent?: string | null;
		childNodes?: unknown[];
	};
	if (n.nodeType === 3) return n.nodeValue ?? "";
	const children = n.childNodes ?? [];
	if (children.length === 0 && typeof n.textContent === "string") {
		return n.textContent;
	}
	return children.map(textOf).join("");
}

function mount(element: ReactNode) {
	const dom = installDomShim();
	const root = createRoot(dom.container as unknown as Element);
	act(() => {
		root.render(element);
	});
	return {
		text: () => textOf(dom.container),
		unmount: () => {
			act(() => {
				root.unmount();
			});
			dom.dispose();
		},
	};
}

const gesture = () => ({ stopPropagation: vi.fn(), preventDefault: vi.fn() });
const handler = (props: Record<string, unknown> | undefined, name: string) => {
	const fn = props?.[name];
	if (typeof fn !== "function") throw new Error(`missing handler ${name}`);
	return fn as (event: unknown) => void;
};

describe("SessionMentionChip", () => {
	beforeEach(() => {
		host.os = "ios";
		host.reduceMotion = false;
		host.nodes.clear();
		host.renderCounts.clear();
		host.classes.length = 0;
		host.copied.length = 0;
		host.ticks.length = 0;
		host.openUrl.mockClear();
		useUiStore.setState({ toast: null });
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("renders live conversation_name, truncates long names on native, and preserves lineHeight", () => {
		const store = createListStore();
		const longName = "Investigate intermittent webhook delivery timeout issue";
		store.getState().applyFrame({
			sessions: [makeSession("sess-long", { conversation_name: longName })],
			degraded: [],
		});
		const chipHost: SessionChipHost = {
			store,
			open: vi.fn(),
			inspect: vi.fn(),
		};

		const view = mount(
			createElement(
				SessionChipHostContext.Provider,
				{ value: chipHost },
				createElement(SessionMentionChip, {
					sessionId: "sess-long",
					fallbackLabel: "Markdown fallback",
					lineHeight: 21.7,
				}),
			),
		);
		try {
			expect(view.text()).toContain("Investigate intermittent…");
			expect(view.text()).not.toContain(longName);
			const chip = host.nodes.get("session-mention-chip-sess-long");
			expect(chip?.style).toEqual({ lineHeight: 21.7 });
			expect(chip?.accessibilityLabel).toContain(longName);
			// Responsive max-width (`min(12rem, 100%)`), pill padding (`px-2`), and
			// tight web line-height prevent 200%-scale overflow and vertical border kiss.
			expect(String(chip?.className ?? "")).toContain(
				"web:max-w-[min(12rem,100%)]",
			);
			expect(String(chip?.className ?? "")).toContain("web:px-2");
			expect(String(chip?.className ?? "")).toContain("web:leading-tight");
		} finally {
			view.unmount();
		}
	});

	it("renders distinct status glyphs and semantic color classes for running, decision, error, unread, and idle", () => {
		const store = createListStore();
		store.getState().applyFrame({
			sessions: [
				makeSession("s-run", { streaming: true }),
				makeSession("s-dec", {
					streaming: true,
					needs_attention: true,
					pending_kind: "approval",
				}),
				makeSession("s-err", {
					unseen: true,
					human_unread: {
						completion_token: "e1",
						kind: "error",
						sequence: 1,
						anchor_id: "a1",
						at_ms: Date.now(),
					},
				}),
				makeSession("s-unr", {
					unseen: true,
					human_unread: {
						completion_token: "u1",
						kind: "complete",
						sequence: 2,
						anchor_id: "a2",
						at_ms: Date.now(),
					},
				}),
				makeSession("s-idle"),
			],
			degraded: [],
		});
		const chipHost: SessionChipHost = {
			store,
			open: vi.fn(),
			inspect: vi.fn(),
		};

		const inspectChip = (id: string) => {
			host.classes.length = 0;
			const view = mount(
				createElement(
					SessionChipHostContext.Provider,
					{ value: chipHost },
					createElement(SessionMentionChip, {
						sessionId: id,
						fallbackLabel: id,
					}),
				),
			);
			const text = view.text();
			const classes = host.classes.join(" ");
			view.unmount();
			return { text, classes };
		};

		expect(inspectChip("s-run").text).toContain(
			SESSION_MENTION_SPINNER_FRAMES[0],
		);
		expect(inspectChip("s-dec").classes).toContain("text-warning");
		expect(inspectChip("s-err").classes).toContain("text-danger");
		expect(inspectChip("s-unr").text).toContain("●");
		expect(inspectChip("s-idle").classes).toContain("text-ink-dim");
	});

	it("drives running chips from one shared spinner loop without re-rendering outer chips, and stops under Reduce Motion", () => {
		vi.useFakeTimers();
		const store = createListStore();
		store.getState().applyFrame({
			sessions: [
				makeSession("run-1", { streaming: true }),
				makeSession("run-2", { streaming: true }),
			],
			degraded: [],
		});
		const chipHost: SessionChipHost = {
			store,
			open: vi.fn(),
			inspect: vi.fn(),
		};

		const view = mount(
			createElement(
				SessionChipHostContext.Provider,
				{ value: chipHost },
				createElement(SessionMentionChip, {
					sessionId: "run-1",
					fallbackLabel: "One",
				}),
				createElement(SessionMentionChip, {
					sessionId: "run-2",
					fallbackLabel: "Two",
				}),
			),
		);
		try {
			expect(sessionMentionSpinnerUsers.users()).toBe(2);
			expect(view.text()).toContain(SESSION_MENTION_SPINNER_FRAMES[0]);
			expect(host.renderCounts.get("session-mention-chip-run-1")).toBe(1);

			act(() => {
				vi.advanceTimersByTime(SESSION_MENTION_SPINNER_MS);
			});
			expect(view.text()).toContain(SESSION_MENTION_SPINNER_FRAMES[1]);
			// Spinner ticks repaint only the leaf glyph, never the outer chip.
			expect(host.renderCounts.get("session-mention-chip-run-1")).toBe(1);
		} finally {
			view.unmount();
		}
		expect(sessionMentionSpinnerUsers.users()).toBe(0);

		// Reduce Motion: static running glyph and zero active loop users.
		host.reduceMotion = true;
		const reducedView = mount(
			createElement(
				SessionChipHostContext.Provider,
				{ value: chipHost },
				createElement(SessionMentionChip, {
					sessionId: "run-1",
					fallbackLabel: "One",
				}),
			),
		);
		try {
			expect(sessionMentionSpinnerUsers.users()).toBe(0);
			expect(reducedView.text()).toContain(SESSION_MENTION_SPINNER_REDUCED);
		} finally {
			reducedView.unmount();
		}
	});

	it("opens target session on tap, ignores self-link tap, and triggers selection haptic + inspect on long-press", () => {
		const store = createListStore();
		const targetRow = makeSession("sess-b");
		store.getState().applyFrame({
			sessions: [makeSession("sess-a"), targetRow],
			degraded: [],
		});
		const open = vi.fn();
		const inspect = vi.fn();
		const chipHost: SessionChipHost = {
			store,
			currentSessionId: "sess-a",
			open,
			inspect,
		};

		const view = mount(
			createElement(
				SessionChipHostContext.Provider,
				{ value: chipHost },
				createElement(SessionMentionChip, {
					sessionId: "sess-a",
					fallbackLabel: "Self",
				}),
				createElement(SessionMentionChip, {
					sessionId: "sess-b",
					fallbackLabel: "Target",
				}),
			),
		);
		try {
			// Self-link tap is a no-op.
			const selfTap = gesture();
			handler(
				host.nodes.get("session-mention-chip-sess-a"),
				"onPress",
			)(selfTap);
			expect(selfTap.stopPropagation).toHaveBeenCalledTimes(1);
			expect(open).not.toHaveBeenCalled();

			// Other session tap navigates with live row.
			const targetTap = gesture();
			handler(
				host.nodes.get("session-mention-chip-sess-b"),
				"onPress",
			)(targetTap);
			expect(targetTap.stopPropagation).toHaveBeenCalledTimes(1);
			expect(open).toHaveBeenCalledWith("sess-b", targetRow);

			// Long-press fires selection haptic and opens hoisted details sheet.
			const hold = gesture();
			handler(
				host.nodes.get("session-mention-chip-sess-b"),
				"onLongPress",
			)(hold);
			expect(hold.stopPropagation).toHaveBeenCalledTimes(1);
			expect(host.ticks).toEqual(["selection"]);
			expect(inspect).toHaveBeenCalledWith({
				sessionId: "sess-b",
				fallbackLabel: "Target",
			});
		} finally {
			view.unmount();
		}
	});

	it("opens web hover popover for mouse pointers and ignores touch pointers", () => {
		host.os = "web";
		const store = createListStore();
		store.getState().applyFrame({
			sessions: [makeSession("sess-web")],
			degraded: [],
		});
		const hoverEnter = vi.fn();
		const hoverLeave = vi.fn();
		const chipHost: SessionChipHost = {
			store,
			open: vi.fn(),
			inspect: vi.fn(),
			hoverEnter,
			hoverLeave,
		};

		const view = mount(
			createElement(
				SessionChipHostContext.Provider,
				{ value: chipHost },
				createElement(SessionMentionChip, {
					sessionId: "sess-web",
					fallbackLabel: "Web Session",
				}),
			),
		);
		try {
			const chip = host.nodes.get("session-mention-chip-sess-web");
			const rect = {
				top: 200,
				bottom: 220,
				left: 40,
				right: 160,
				width: 120,
				height: 20,
			};

			// Touch pointer must not trigger hover popover.
			handler(
				chip,
				"onPointerEnter",
			)({
				pointerType: "touch",
				currentTarget: { getBoundingClientRect: () => rect },
			});
			expect(hoverEnter).not.toHaveBeenCalled();

			// Mouse pointer opens and closes hover popover.
			handler(
				chip,
				"onPointerEnter",
			)({
				pointerType: "mouse",
				currentTarget: { getBoundingClientRect: () => rect },
			});
			expect(hoverEnter).toHaveBeenCalledWith({
				sessionId: "sess-web",
				fallbackLabel: "Web Session",
				rect,
			});

			handler(chip, "onPointerLeave")({ pointerType: "mouse" });
			expect(hoverLeave).toHaveBeenCalledWith("sess-web");
		} finally {
			view.unmount();
		}
	});

	it("causes ZERO re-renders of unrelated chips when another session updates or reorders in listStore", () => {
		const store = createListStore();
		store.getState().applyFrame({
			sessions: [
				makeSession("sess-1", { conversation_name: "First" }),
				makeSession("sess-2", { conversation_name: "Second" }),
			],
			degraded: [],
		});
		const chipHost: SessionChipHost = {
			store,
			open: vi.fn(),
			inspect: vi.fn(),
		};

		const view = mount(
			createElement(
				SessionChipHostContext.Provider,
				{ value: chipHost },
				createElement(SessionMentionChip, {
					sessionId: "sess-1",
					fallbackLabel: "One",
				}),
				createElement(SessionMentionChip, {
					sessionId: "sess-2",
					fallbackLabel: "Two",
				}),
			),
		);
		try {
			expect(host.renderCounts.get("session-mention-chip-sess-1")).toBe(1);
			expect(host.renderCounts.get("session-mention-chip-sess-2")).toBe(1);

			// Update sess-2 only, and reorder it ahead of sess-1.
			act(() => {
				store.getState().applyFrame({
					sessions: [
						makeSession("sess-2", {
							conversation_name: "Second Updated",
							streaming: true,
						}),
						makeSession("sess-1", { conversation_name: "First" }),
					],
					degraded: [],
				});
			});

			// Unrelated chip sess-1 must NOT re-render; only sess-2 re-renders.
			expect(host.renderCounts.get("session-mention-chip-sess-1")).toBe(1);
			expect(host.renderCounts.get("session-mention-chip-sess-2")).toBe(2);
			expect(view.text()).toContain("First");
			expect(view.text()).toContain("Second Updated");
		} finally {
			view.unmount();
		}
	});
});

describe("SessionMentionSheet & SessionMentionHoverCard", () => {
	beforeEach(() => {
		host.os = "ios";
		host.reduceMotion = false;
		host.nodes.clear();
		host.renderCounts.clear();
		host.classes.length = 0;
		host.copied.length = 0;
		host.ticks.length = 0;
		useUiStore.setState({ toast: null });
	});

	it("renders untruncated details, copies session_id, and opens target session", async () => {
		const store = createListStore();
		const fullTitle =
			"Investigate intermittent webhook delivery timeout in worker";
		const row = makeSession("sess-detail-99", {
			conversation_name: fullTitle,
			model_label: "anthropic/claude-opus-4",
			cwd: "/Users/dev/repos/api",
			streaming: false,
		});
		store.getState().applyFrame({ sessions: [row], degraded: [] });
		const onClose = vi.fn();
		const onOpen = vi.fn();

		const view = mount(
			createElement(SessionMentionSheet, {
				request: { sessionId: "sess-detail-99", fallbackLabel: "Fallback" },
				store,
				homeDirectory: "/Users/dev",
				onClose,
				onOpen,
			}),
		);
		try {
			const rendered = view.text();
			expect(rendered).toContain(fullTitle);
			expect(rendered).toContain("anthropic/claude-opus-4");
			expect(rendered).toContain("~/repos/api");
			expect(rendered).toContain("sess-detail-99");
			expect(rendered).toContain(t("mobile.asks.open_conversation"));

			// Tap session ID row copies to clipboard, shows inline "Copied" confirmation, and fires toast.
			act(() => {
				handler(
					host.nodes.get(CONTROL.sessionMentionCopyId),
					"onPress",
				)(undefined);
			});
			expect(view.text()).toContain(t("mobile.common.copied"));
			await vi.waitFor(() => expect(host.copied).toEqual(["sess-detail-99"]));
			expect(useUiStore.getState().toast?.message).toBe(
				t("mobile.asks.chip.copied", { id: "sess-detail-99" }),
			);

			// Primary CTA closes sheet and navigates.
			handler(host.nodes.get(CONTROL.sessionMentionOpen), "onPress")(undefined);
			expect(onClose).toHaveBeenCalledTimes(1);
			expect(onOpen).toHaveBeenCalledWith("sess-detail-99", row);
		} finally {
			view.unmount();
		}
	});

	it("shows remote owner device and disables Open CTA when inspecting the current session", () => {
		const store = createListStore();
		const remoteRow = makeSession("sess-remote-1", {
			locality: "remote",
			owner_device: "dev-999",
			owner_device_name: "Studio Mac",
			reachable: true,
			live_state: "idle",
		});
		store.getState().applyFrame({ sessions: [remoteRow], degraded: [] });

		const view = mount(
			createElement(SessionMentionSheet, {
				request: { sessionId: "sess-remote-1", fallbackLabel: "Remote" },
				store,
				currentSessionId: "sess-remote-1",
				onClose: vi.fn(),
				onOpen: vi.fn(),
			}),
		);
		try {
			const rendered = view.text();
			expect(rendered).toContain(
				t("mobile.sidebar.row.on_device", { device: "Studio Mac" }),
			);
			expect(rendered).toContain(t("mobile.home.picker.badge_this_chat"));
			expect(host.nodes.get(CONTROL.sessionMentionOpen)?.disabled).toBe(true);
		} finally {
			view.unmount();
		}
	});

	it("renders web hover popover with live session facts", () => {
		host.os = "web";
		const store = createListStore();
		store.getState().applyFrame({
			sessions: [
				makeSession("sess-hover", {
					conversation_name: "Hover Target Session",
					model_label: "claude-sonnet-4",
				}),
			],
			degraded: [],
		});

		const view = mount(
			createElement(SessionMentionHoverCard, {
				request: {
					sessionId: "sess-hover",
					fallbackLabel: "Fallback",
					rect: {
						top: 200,
						bottom: 220,
						left: 100,
						right: 220,
						width: 120,
						height: 20,
					},
				},
				store,
				onPointerEnter: vi.fn(),
				onPointerLeave: vi.fn(),
				onDismiss: vi.fn(),
				onOpen: vi.fn(),
			}),
		);
		try {
			expect(host.nodes.has(SURFACE.sessionMentionPopover)).toBe(true);
			const rendered = view.text();
			expect(rendered).toContain("Hover Target Session");
			expect(rendered).toContain("claude-sonnet-4");
			expect(rendered).toContain("sess-hover");
		} finally {
			view.unmount();
		}
	});
});

describe("Markdown session mention integration and untrusted surface suppression", () => {
	beforeEach(() => {
		host.os = "ios";
		host.reduceMotion = false;
		host.nodes.clear();
		host.renderCounts.clear();
		host.classes.length = 0;
		host.openUrl.mockClear();
	});

	it("renders inline chips when trusted context is enabled, coalesces formatted labels, and supports empty fallback", () => {
		const store = createListStore();
		store.getState().applyFrame({
			sessions: [
				makeSession("abc123456789", { conversation_name: "Deploy Worker" }),
			],
			degraded: [],
		});
		const chipHost: SessionChipHost = {
			store,
			open: vi.fn(),
			inspect: vi.fn(),
		};

		const view = mount(
			createElement(
				SessionChipHostContext.Provider,
				{ value: chipHost },
				createElement(
					SessionChipDrawnContext.Provider,
					{ value: true },
					createElement(Markdown, {
						text: "See [old **formatted** label](session://abc123456789) and [](session://deadbeef9999) and [bad](../nope) and [evil](session://../etc/passwd).",
					}),
				),
			),
		);
		try {
			// Formatted label coalesced into ONE chip showing live name.
			expect(host.renderCounts.get("session-mention-chip-abc123456789")).toBe(
				1,
			);
			expect(view.text()).toContain("Deploy Worker");
			// Empty label falls back to 8-char short ID.
			expect(host.nodes.has("session-mention-chip-deadbeef9999")).toBe(true);
			expect(view.text()).toContain("deadbeef");
			// Invalid session:// href rendered as plain text, never a chip or link.
			expect(view.text()).toContain("evil");
			expect(host.nodes.has("session-mention-chip-..")).toBe(false);
			expect(host.openUrl).not.toHaveBeenCalled();
		} finally {
			view.unmount();
		}
	});

	it("suppresses session chips on untrusted surfaces (SessionChipDrawnContext = false)", () => {
		const store = createListStore();
		store.getState().applyFrame({
			sessions: [
				makeSession("secret123", { conversation_name: "Private Session Name" }),
			],
			degraded: [],
		});
		const chipHost: SessionChipHost = {
			store,
			open: vi.fn(),
			inspect: vi.fn(),
		};

		const view = mount(
			createElement(
				SessionChipHostContext.Provider,
				{ value: chipHost },
				createElement(Markdown, {
					text: "Click [Innocent Label](session://secret123) now.",
				}),
			),
		);
		try {
			expect(view.text()).toContain("Innocent Label");
			expect(view.text()).not.toContain("Private Session Name");
			expect(host.nodes.size).toBe(0);
			expect(host.openUrl).not.toHaveBeenCalled();
		} finally {
			view.unmount();
		}
	});
});
