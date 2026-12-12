/** Exercise the public Welcome entry and controlled production components.
 * Stub host views (Node has no keyboard, gestures or layout), not the sample
 * state, composer, cards, directory, action callbacks or rendered data. */
import { readFileSync } from "node:fs";
import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { installDomShim } from "@/testing/dom-shim";
import { parseFlow } from "../../../scripts/maestro-flow-contract";

const LIVE_FLOW_STEP = /RELAY_|SESSION_ID|runFlow|openLink/;
const MAESTRO_APP_ID = "$" + "{APP_ID}";

type Props = {
	testID?: string;
	children?: ReactNode | ((state: { pressed: boolean }) => ReactNode);
	onPress?: () => void;
	onFocus?: () => void;
	accessibilityState?: { selected?: boolean };
	onChangeText?: (text: string) => void;
	disabled?: boolean;
	value?: string;
};
const host = vi.hoisted(() => ({
	os: "android",
	motion: false,
	controls: new Map<string, Props>(),
	forbidden: vi.fn(() => {
		throw new Error("crossed sample boundary");
	}),
	back: null as null | (() => boolean),
}));
vi.mock("react-native", async (load) => {
	const native = await load<typeof import("react-native")>();
	const { useLayoutEffect, useImperativeHandle } = await import("react");
	const node = (props: Props & { ref?: import("react").Ref<unknown> }) => {
		useImperativeHandle(props.ref, () => ({
			scrollToEnd: () => {},
			focus: () => {},
			blur: () => {},
		}));
		useLayoutEffect(() => {
			const id = props.testID;
			if (!id) return;
			host.controls.set(id, props);
			return () => {
				host.controls.delete(id);
			};
		});
		return createElement(
			"div",
			null,
			typeof props.children === "function"
				? props.children({ pressed: false })
				: props.children,
		);
	};
	return {
		...native,
		Platform: {
			...native.Platform,
			get OS() {
				return host.os;
			},
		},
		View: node,
		Pressable: node,
		Text: node,
		TextInput: node,
		ScrollView: node,
		ActivityIndicator: node,
		BackHandler: {
			addEventListener: (_: string, fn: () => boolean) => {
				host.back = fn;
				return {
					remove: () => {
						host.back = null;
					},
				};
			},
		},
		useWindowDimensions: () => ({
			width: 320,
			height: 640,
			scale: 2,
			fontScale: 1,
		}),
	};
});
vi.mock("@/ui/components/navigation-mark", () => ({
	NavigationMark: () => null,
}));
vi.mock("@/ui/use-screen-reader", () => ({
	useScreenReaderEnabled: () => false,
}));
vi.mock("expo-router", async () => ({
	useFocusEffect: (await import("react")).useEffect,
	useRouter: () => ({ push: host.forbidden, replace: host.forbidden }),
}));
vi.mock("@/features/auth/connection-provider", () => ({
	useConnection: () => ({
		busy: false,
		restoredAccount: false,
		signInState: { kind: "idle" },
		signInDiagnostics: [],
		signInWithRadient: host.forbidden,
		relay: host.forbidden,
		radientAccessToken: host.forbidden,
	}),
	useConnectionState: () => false,
}));
vi.mock("@/team-bridge/navigation", () => ({ TeamBridgeEntry: () => null }));
vi.mock("@/team-bridge/provider", () => ({
	useTeamBridge: host.forbidden,
	useTeamBridgeState: host.forbidden,
}));
vi.mock("expo-secure-store", () => ({
	getItemAsync: host.forbidden,
	setItemAsync: host.forbidden,
	deleteItemAsync: host.forbidden,
}));
vi.mock("expo-clipboard", () => ({
	hasImageAsync: host.forbidden,
	addClipboardListener: host.forbidden,
	setStringAsync: host.forbidden,
}));
vi.mock("expo-paste-input", () => ({ TextInputWrapper: host.forbidden }));
vi.mock("expo-image-picker", () => ({
	requestCameraPermissionsAsync: host.forbidden,
	launchImageLibraryAsync: host.forbidden,
}));
vi.mock("expo-web-browser", () => ({ openBrowserAsync: host.forbidden }));
vi.mock("expo-image", () => ({ Image: host.forbidden }));
vi.mock("expo-constants", () => ({ default: {} }));
vi.mock("expo-glass-effect", () => ({
	isGlassEffectAPIAvailable: () => false,
	isLiquidGlassAvailable: () => false,
}));
vi.mock("expo-crypto", () => ({}));
vi.mock("react-native-gesture-handler", async () =>
	(await import("@/testing/native-gesture-mocks")).gestureHandlerModuleMock(),
);
vi.mock("react-native-reanimated", async () => ({
	...(await import("@/testing/native-gesture-mocks")).reanimatedModuleMock(),
	useAnimatedReaction: () => {},
	useReducedMotion: () => true,
	Easing: { bezier: () => () => 0 },
}));
vi.mock("react-native-safe-area-context", () => ({
	useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock("react-native-keyboard-controller", () => ({
	useKeyboardHandler: () => {},
}));
vi.mock("react-native-svg", () => ({ default: () => null }));
vi.mock(
	"lucide-react-native",
	() =>
		new Proxy(
			{},
			{
				get: (_, key) => (key === "then" ? undefined : () => null),
				has: () => true,
			},
		),
);
vi.mock("uniwind", () => ({
	ScopedVariables: ({ children }: { children: ReactNode }) => children,
	Uniwind: { setTheme: host.forbidden },
	useCSSVariable: () => undefined,
}));
vi.mock("@/ui/appearance", () => ({
	useKeyboardAppearance: () => "light",
	useTheme: () => ({
		isDark: false,
		active: { colors: { "user-bubble": "#ededed" } },
		theme: "light",
		chart: [],
	}),
	useTokenColor: () => "#111111",
	useReducedMotion: () => !host.motion,
}));
vi.mock("@/ui/components/sheet", () => ({
	Sheet: ({
		visible,
		children,
		footer,
	}: {
		visible: boolean;
		children: ReactNode;
		footer: ReactNode;
	}) =>
		visible ? (
			<>
				{children}
				{footer}
			</>
		) : null,
}));
vi.mock("@/ui/components/dialog", async () => {
	const { Pressable } = await import("react-native");
	return {
		Dialog: ({
			onConfirm,
			onCancel,
		}: {
			onConfirm: () => void;
			onCancel: () => void;
		}) => {
			return (
				<>
					<Pressable onPress={onConfirm} testID="dialog-confirm" />
					<Pressable onPress={onCancel} testID="dialog-cancel" />
				</>
			);
		},
	};
});

const { default: Welcome } = await import("@/features/auth/welcome");
let dom: ReturnType<typeof installDomShim>;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
	dom = installDomShim();
	root = createRoot(dom.container as Element);
	host.os = "android";
	host.motion = false;
	host.forbidden.mockClear();
	vi.stubGlobal("fetch", host.forbidden);
	vi.stubGlobal("requestAnimationFrame", (cb: () => void) => cb());
});
afterEach(() => {
	act(() => root.unmount());
	dom.dispose();
	vi.unstubAllGlobals();
	expect(host.forbidden).not.toHaveBeenCalled();
});
const control = (id: string) => {
	const props = host.controls.get(id);
	if (!props) throw new Error(`No ${id} among ${[...host.controls.keys()]}`);
	return props;
};
function press(id: string) {
	const props = control(id);
	expect(props.disabled).not.toBe(true);
	expect(props.onPress, id).toBeTypeOf("function");
	act(() => {
		props.onPress?.();
	});
}
function type(id: string, text: string) {
	act(() => control(id).onChangeText?.(text));
}
function enter() {
	act(() => root.render(<Welcome />));
	press("welcome-sample");
	control("sample-home");
}

it("opens from Welcome, exercises sessions, discards drafts on exit and resets in place", () => {
	enter();
	press("sample-new");
	expect(control("composer-send").disabled).toBe(true);
	expect(host.controls.has("composer-attach")).toBe(false);
	act(() => {
		control("composer-input").onFocus?.();
	});
	type("composer-input", "A synthetic message");
	press("composer-send");
	control("transcript-row-chat-4-1");
	type("composer-input", "Unsent");
	press("sample-back");
	press("sample-session-chat-4");
	expect(control("composer-input").value).toBe("Unsent");
	press("sample-exit");
	control("welcome-screen");
	press("welcome-sample");
	expect(host.controls.has("sample-session-chat-4")).toBe(false);
	press("sample-open-inbox");
	press("notification-row-sample-approval");
	press("pending-approve");
	control("transcript-row-print-2");
	press("sample-back");
	expect(host.controls.has("notification-row-sample-approval")).toBe(false);
	press("notification-row-sample-ask");
	press("ask-option-0");
	press("pending-ask-submit");
	press("sample-back");
	control("sample-caught-up");
	press("sample-back");
	press("sample-reset");
	press("dialog-confirm");
	press("sample-open-inbox");
	control("notification-row-sample-approval");
	control("notification-row-sample-ask");
});

it("uses the controlled Bridge UI without granting the live client, push, photo or network access", () => {
	enter();
	press("sample-open-bridge");
	press("sample-room-sample-sky");
	expect(control("team-bridge-send").disabled).toBe(true);
	press("sample-actions-sample-sky-1");
	press("team-bridge-quick-reaction-1f44d");
	expect(
		control("team-bridge-reaction-pill-1f44d").accessibilityState?.selected,
	).toBe(true);
	press("team-bridge-reaction-pill-1f44d");
	expect(
		control("team-bridge-reaction-pill-1f44d").accessibilityState?.selected,
	).toBe(false);
	press("sample-room-notifications");
	press("sample-notify-mute");
	press("sample-profile-sample-sky-1");
	press("sample-profile-message");
	control("team-bridge-message-sample-mina-1");
	act(() => {
		host.back?.();
	});
	type("team-bridge-message-input", "@Mina");
	control("team-bridge-mention-strip");
	type("team-bridge-message-input", "channel draft");
	press("team-bridge-reply-thread-open-sample-sky-1");
	expect(control("team-bridge-message-input").value).toBe("");
	type("team-bridge-message-input", "[plain](https://example.invalid/)");
	press("team-bridge-send");
	control("team-bridge-message-sample-sky-4");
	press("sample-back");
	expect(control("team-bridge-message-input").value).toBe("channel draft");
	press("team-bridge-send");
	control("team-bridge-message-sample-sky-6");
	press("sample-exit");
	press("welcome-sample");
	press("sample-open-bridge");
	press("sample-room-sample-sky");
	expect(host.controls.has("team-bridge-message-sample-sky-6")).toBe(false);
});

it("drills into an agent result, edits the sample guide, toggles a wake and filters ended sessions", () => {
	enter();
	press("sample-session-guide");
	press("subagent-chip-Vega");
	control("sample-agent-result");
	press("sample-back");
	press("sample-back");
	press("sample-open-library");
	press("library-tile-sample-guide");
	press("sample-asset-edit");
	type("sample-asset-name", "Revised title");
	press("sample-asset-save");
	press("sample-asset-edit");
	expect(control("sample-asset-name").value).toBe("Revised title");
	press("sample-asset-save");
	press("sample-back");
	press("sample-back");
	press("sample-open-schedules");
	press("sample-schedule-toggle");
	press("sample-back");
	press("sample-open-project");
	press("sample-add-milestone");
	type("sample-milestone-name", "First draft");
	press("sample-milestone-save");
	press("sample-back");
	press("sample-open-settings");
	press("sample-show-ended");
	press("sample-back");
	expect(host.controls.has("sample-session-kit")).toBe(false);
	press("sample-open-past");
	press("sample-session-kit");
	press("sample-resume");
	control("composer-input");
});

it("stops simulation clocks on Stop and exit, even with a draft", () => {
	vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
	try {
		host.motion = true;
		enter();
		press("sample-new");
		type("composer-input", "First");
		press("composer-send");
		control("sample-stream");
		press("composer-stop");
		expect(host.controls.has("sample-stream")).toBe(false);
		control("transcript-row-chat-4-1");
		type("composer-input", "Second");
		press("composer-send");
		expect(vi.getTimerCount()).toBeGreaterThan(0);
		press("sample-exit");
		expect(vi.getTimerCount()).toBe(0);
	} finally {
		vi.useRealTimers();
	}
});

it("offers the same visible entry on loopback web, not on arbitrary hosted pages", () => {
	host.os = "web";
	vi.stubGlobal("location", { hostname: "example.invalid" });
	act(() => root.render(<Welcome />));
	expect(host.controls.has("welcome-sample")).toBe(false);
	vi.stubGlobal("location", { hostname: "localhost" });
	act(() => root.render(<Welcome />));
	control("welcome-sample");
});

it("applies model and effort choices and can cancel a reset without losing them", () => {
	enter();
	press("sample-open-settings");
	press("sample-defaults");
	press("model-option-Lyra");
	press("effort-rung-high");
	expect(control("model-option-Lyra").accessibilityState?.selected).toBe(true);
	expect(control("effort-rung-high").accessibilityState?.selected).toBe(true);
	press("sample-back");
	press("sample-reset");
	press("dialog-cancel");
	press("sample-new");
	if (!host.controls.has("composer-model-chip")) press("composer-context");
	press(
		host.controls.has("composer-model-chip")
			? "composer-model-chip"
			: "composer-context-model",
	);
	expect(control("model-option-Lyra").accessibilityState?.selected).toBe(true);
	expect(control("effort-rung-high").accessibilityState?.selected).toBe(true);
});

it("keeps ordinary sign-in and custom connection controls intact and the sample off iOS", () => {
	host.os = "ios";
	act(() => root.render(<Welcome />));
	control("welcome-connect");
	control("welcome-custom-url");
	expect(host.controls.has("welcome-sample")).toBe(false);
});

/** Replay the actual flow's selectors and callbacks against the mounted tree.
 * Deliberately NO claim about layout, scrolling, keyboard behavior, timing or
 * visibility on a real device: that remains the job of the Android run. */
it("preflights the standalone Maestro journey against mounted controls and outcomes", () => {
	const flow = readFileSync(
		new URL(
			"../../../e2e/maestro/play-readiness/offline-sample.yaml",
			import.meta.url,
		),
		"utf8",
	);
	const [header, steps] = parseFlow(flow);
	expect(header).toMatchObject({ appId: MAESTRO_APP_ID });
	expect(flow).not.toMatch(LIVE_FLOW_STEP);
	type Target = string | { id?: string; text?: string; enabled?: boolean };
	function labels(node: Node): string[] {
		return [
			node.nodeValue ?? node.textContent ?? "",
			...Array.from(node.childNodes).flatMap(labels),
		];
	}
	function exists(target: Target) {
		if (typeof target !== "string" && target.id) {
			const props = host.controls.get(target.id);
			if (props && target.enabled !== undefined)
				expect(!props.disabled, target.id).toBe(target.enabled);
			return !!props;
		}
		const text = typeof target === "string" ? target : target.text;
		if (!text) throw new Error("selector missing");
		const pattern = new RegExp(`^${text}$`);
		return [
			...labels(dom.container as Node),
			...[...host.controls.values()].map((props) => props.value ?? ""),
		].some((line) => pattern.test(line));
	}
	let focused = "";
	const frames = new Set<string>();
	for (const step of steps as Array<string | Record<string, unknown>>) {
		if (step === "hideKeyboard") continue;
		if (typeof step === "string") throw new Error(`unhandled ${step}`);
		const [command, value] = Object.entries(step)[0] ?? [];
		switch (command) {
			case "launchApp":
				expect(value).toEqual({ clearState: true });
				act(() => root.render(<Welcome />));
				break;
			case "tapOn": {
				const target = value as { id: string };
				expect(exists(target), target.id).toBe(true);
				if (control(target.id).onChangeText) focused = target.id;
				else press(target.id);
				break;
			}
			case "inputText":
				type(focused, String(value));
				break;
			case "takeScreenshot":
				frames.add(String(value));
				break;
			case "extendedWaitUntil":
				expect(
					exists((value as { visible: Target }).visible),
					JSON.stringify(step),
				).toBe(true);
				break;
			case "scrollUntilVisible":
				expect(
					exists((value as { element: Target }).element),
					JSON.stringify(step),
				).toBe(true);
				break;
			case "assertVisible":
			case "assertNotVisible":
				expect(exists(value as Target), JSON.stringify(step)).toBe(
					command === "assertVisible",
				);
				break;
			default:
				throw new Error(`unhandled ${command}`);
		}
	}
	expect(frames.size).toBe(15);
});
