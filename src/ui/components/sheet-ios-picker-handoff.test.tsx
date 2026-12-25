/**
 * The REAL `Sheet` + the REAL attach hand-off against an emulation of iOS's
 * native modal host: when does a picker launch, relative to the sheet's
 * native presentation?
 *
 * WHY THIS EXISTS ("Photo Library / Files does nothing", TestFlight 1333). The
 * hand-off launches a picker from the Sheet's `onDismiss`, and its own tests
 * call `dismissed()` by hand, so they could not see WHEN iOS fires that
 * callback. `useModalExit` sets `exiting` in a passive effect, so a closing
 * Sheet hands its `Modal` `visible=false` for one commit and `visible=true`
 * again on the next (the same blip `sheet-dismiss-timing.test.tsx` pins on the
 * web). iOS's `RCTModalHostViewComponentView` (react-native 0.86,
 * `React/Fabric/Mounting/ComponentViews/Modal/RCTModalHostViewComponentView.mm`,
 * `updateProps` → `ensurePresentedOnlyIfNeeded`) acts on every `visible`
 * change: it dismisses the controller on the `false` commit, presents it again
 * on the `true` one, and fires `onDismiss` from the FIRST dismissal's
 * completion. The picker therefore launched while the sheet's controller was
 * presented again for the exit animation — expo-modules-core's
 * `currentViewController()` walks to it, the picker is presented ON the sheet,
 * and the exit's final dismissal takes it down with the sheet. No delegate
 * callback, no settled promise, no error line.
 *
 * WHAT IS EMULATED. The native host only: each committed `visible` is one
 * `updateProps`, and the dismiss completion is asynchronous (a macrotask), as
 * UIKit's is. React Native's `Modal.js` routes `onDismiss` to the LATEST props'
 * callback, which the emulation does too. Commands also runs against the web
 * dismissal path below: the retained route must not keep a closing portal.
 */
import { act, createElement, type ReactNode, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import type { AppStateStatus } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/* `Sheet` imports reanimated and gesture-handler; Node has neither (see the
 * shared reduction's own note). */
vi.mock("react-native-reanimated", async () => {
	const { reanimatedModuleMock } = await import(
		"@/testing/native-gesture-mocks"
	);
	return reanimatedModuleMock();
});
vi.mock("react-native-gesture-handler", async () => {
	const { gestureHandlerModuleMock } = await import(
		"@/testing/native-gesture-mocks"
	);
	return gestureHandlerModuleMock();
});
vi.mock("react-native-keyboard-controller", async () => {
	const { keyboardControllerModuleMock } = await import(
		"@/testing/native-gesture-mocks"
	);
	return keyboardControllerModuleMock();
});

const route = vi.hoisted(() => {
	const blur = new Set<() => void>();
	const changes = new Set<(state: AppStateStatus) => void>();
	return {
		blur,
		changes,
		focused: true,
		appState: "active" as AppStateStatus,
		hasAppStateSubscription: true,
	};
});
const navigation = {
	isFocused: () => route.focused,
	addListener: (_event: "blur", listener: () => void) => {
		route.blur.add(listener);
		return () => route.blur.delete(listener);
	},
};
vi.mock("expo-router", () => ({ useNavigation: () => navigation }));

const native = vi.hoisted(() => ({
	platform: "ios" as "ios" | "android" | "web",
	requestClose: undefined as (() => void) | undefined,
	events: [] as string[],
	isPresented: false,
	dismissInFlight: 0,
	finishExit: null as null | (() => void),
	presses: new Map<string, { onPress?: () => void }>(),
	/** Withhold every `onDismiss` (the case #328's fallback exists for). */
	dropDismiss: false,
	/** Withhold every `onShow`: iOS's modal host can fail a presentation with
	 *  no callback (`sheet.tsx` `exitInstantly`; #433). */
	dropShow: false,
	/** Every committed `<Modal>` `visible` value change (`true` at open, …). */
	modalVisible: [] as boolean[],
}));

const web = vi.hoisted(() => ({
	portal: undefined as HTMLElement | undefined,
}));

vi.mock("react-native", async (importOriginal) => {
	const rnw = (await importOriginal()) as Record<string, unknown>;
	const { useLayoutEffect, useRef: useMockRef } = await import("react");
	const Animated = rnw.Animated as Record<string, unknown>;
	const ModalAnimation = (
		(await import(
			// @ts-expect-error untyped deep import: RNW ships no declaration for it.
			"react-native-web/dist/exports/Modal/ModalAnimation"
		)) as { default: (props: unknown) => ReactNode }
	).default;
	/* One `updateProps` per commit, as Fabric's mounting layer applies it. */
	const Modal = (props: {
		visible: boolean;
		onDismiss?: () => void;
		onRequestClose?: () => void;
		onShow?: () => void;
		children?: ReactNode;
	}) => {
		const latest = useMockRef(props);
		latest.current = props;
		useLayoutEffect(() => {
			native.requestClose = props.onRequestClose;
		}, [props.onRequestClose]);
		const lastVisible = useMockRef<boolean | null>(null);
		useLayoutEffect(() => {
			if (lastVisible.current === props.visible) return;
			lastVisible.current = props.visible;
			native.modalVisible.push(props.visible);
		}, [props.visible]);
		useLayoutEffect(() => {
			const shouldPresent = props.visible;
			if (!native.isPresented && shouldPresent) {
				native.isPresented = true;
				native.events.push(
					native.dismissInFlight > 0
						? "native:present(during-dismiss)"
						: "native:present",
				);
				if (!native.dropShow) latest.current.onShow?.();
			}
			if (native.isPresented && !shouldPresent) {
				native.isPresented = false;
				native.dismissInFlight += 1;
				native.events.push("native:dismiss");
				setTimeout(() => {
					native.dismissInFlight -= 1;
					native.events.push("native:dismissed");
					if (!native.dropDismiss) latest.current.onDismiss?.();
				}, 0);
			}
		}, [props.visible]);
		// Modal.js keeps rendering on iOS until the dismissal lands; the rows
		// must exist for the press.
		return props.children ?? null;
	};
	return {
		...rnw,
		AppState: {
			get currentState() {
				return route.appState;
			},
			addEventListener: (
				_event: "change",
				listener: (state: AppStateStatus) => void,
			) => {
				if (!route.hasAppStateSubscription) return undefined;
				route.changes.add(listener);
				return { remove: () => route.changes.delete(listener) };
			},
		},
		Platform: {
			...(rnw.Platform as object),
			get OS() {
				return native.platform;
			},
		},
		// As in sheet-dismiss-timing.test.tsx, use RNW's actual dismissal
		// timing. A detached DOM-shim portal lets us count what is still mounted
		// without claiming to emulate the browser's focus trap or layout.
		Modal: (props: Parameters<typeof Modal>[0]) =>
			web.portal
				? createPortal(
						createElement(
							ModalAnimation as never,
							{
								visible: props.visible,
								animationType: "none",
								onDismiss: props.onDismiss,
								// RNW's Modal forwards it (`Modal/index.js` `onShowCallback`);
								// with no animation it fires on every `visible` → true.
								onShow: props.onShow,
							},
							props.children,
						),
						web.portal,
					)
				: createElement(Modal, props),
		Pressable: (props: { testID?: string; onPress?: () => void }) => {
			if (props.testID) native.presses.set(props.testID, props);
			return null;
		},
		Animated: {
			...Animated,
			parallel: () => ({
				start: (done?: (r: { finished: boolean }) => void) => {
					native.finishExit = () => done?.({ finished: true });
				},
				stop: () => {},
			}),
			timing: () => ({ start: () => {}, stop: () => {} }),
		},
	};
});
vi.mock("lucide-react-native", () => ({ X: () => null }));
vi.mock("@/lib/haptics", () => ({ haptic: () => {} }));
vi.mock("@/ui/appearance", async (importOriginal) => ({
	...((await importOriginal()) as object),
	useTheme: () => ({ theme: "light" }),
	useTokenColor: () => "#137742",
	useReducedMotion: () => false,
}));
vi.mock("react-native-safe-area-context", () => ({
	useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock("react-native-svg", () => {
	const none = () => null;
	return {
		__esModule: true,
		default: none,
		Defs: none,
		LinearGradient: none,
		Rect: none,
		Stop: none,
	};
});
vi.mock("uniwind", () => ({
	ScopedVariables: ({ children }: { children?: ReactNode }) => children ?? null,
	Uniwind: { setTheme: () => {}, updateCSSVariables: () => {} },
	useCSSVariable: () => undefined,
}));

const { installDomShim } = await import("@/testing/dom-shim");
const { Sheet } = await import("@/ui/components/sheet");
vi.mock("@/ui/components", async () => ({
	Sheet: (await import("./sheet")).Sheet,
}));
const { createAttachmentSheetHandoff, DISMISS_FALLBACK_MS } = await import(
	"@/features/session/attach-handoff"
);
const { Pressable } = await import("react-native");

/**
 * The composer's attach wiring (`composer.tsx`, `attachSheet`), reduced to the
 * parts the timing depends on: the row closes the sheet, marks the close as a
 * hand-off, and queues the launch on the hand-off; the Sheet's `onDismiss` is
 * the hand-off's. The composer itself needs the native renderer; its source is
 * pinned to this same wiring in `attachment-handoff.test.ts`.
 */
let openSheet: () => void = () => {};
/* The owner's wiring knobs. `instant: false` exercises an ANIMATED close (no
 *  `exitInstantly`): since `useModalExit` holds `<Modal>` continuously `visible`
 *  through exit, an animated close also gets ONE native dismissal — `exitInstantly`
 *  is no longer a workaround for `useModalExit`'s blip (it is still honored when
 *  passed, and covered above). `traces` is #328's diagnostics trail. */
const wiring = {
	instant: true,
	traces: [] as Array<{ via: string; afterHiddenMs: number | null }>,
};
const Owner = () => {
	const [open, setOpen] = useState(false);
	const [handingOff, setHandingOff] = useState(false);
	const handoff = useRef(
		createAttachmentSheetHandoff((event) => wiring.traces.push(event)),
	).current;
	openSheet = () => {
		handoff.cancel();
		setHandingOff(false);
		setOpen(true);
	};
	const row = createElement(Pressable, {
		testID: "row-library",
		onPress: () => {
			setHandingOff(true);
			setOpen(false);
			handoff.choose(() => {
				native.events.push(
					native.isPresented || native.dismissInFlight > 0
						? "launch(onto-sheet)"
						: "launch",
				);
			}, "ios");
		},
	});
	const props = {
		visible: open,
		onClose: () => setOpen(false),
		onDismiss: handoff.dismissed,
		// #328: arms the 1 s fallback from the commit that let the Modal go.
		onHidden: handoff.hidden,
		exitInstantly: wiring.instant && handingOff,
		title: "attach",
		children: row,
	};
	return createElement(Sheet, props);
};

let dom: ReturnType<typeof installDomShim>;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
	vi.useFakeTimers();
	native.platform = "ios";
	native.requestClose = undefined;
	native.events = [];
	native.isPresented = false;
	native.dismissInFlight = 0;
	native.finishExit = null;
	native.presses.clear();
	native.dropDismiss = false;
	native.dropShow = false;
	native.modalVisible = [];
	wiring.instant = true;
	wiring.traces = [];
	route.focused = true;
	route.appState = "active";
	route.hasAppStateSubscription = true;
	dom = installDomShim();
	root = createRoot(dom.container as Element);
});
afterEach(async () => {
	await act(async () => root.unmount());
	await act(async () => {
		vi.runOnlyPendingTimers();
	});
	web.portal = undefined;
	dom.dispose();
	vi.useRealTimers();
});

describe("iOS attach sheet → system picker, against the native modal host", () => {
	const pressLibrary = async () => {
		await act(async () => root.render(createElement(Owner)));
		await act(async () => openSheet());
		expect(native.events).toEqual(["native:present"]);
		await act(async () => native.presses.get("row-library")?.onPress?.());
		// Every native completion and the exit's own end, in order.
		for (let i = 0; i < 4; i += 1) {
			await act(async () => {
				vi.runOnlyPendingTimers();
			});
			await act(async () => native.finishExit?.());
		}
	};

	it("launches the picker exactly once, after the sheet's ONLY native dismissal", async () => {
		await pressLibrary();
		expect(native.events).toEqual([
			"native:present",
			"native:dismiss",
			"native:dismissed",
			"launch",
		]);
	});

	it("is ready for a second attach: reopening presents the sheet again", async () => {
		await pressLibrary();
		native.events = [];
		await act(async () => openSheet());
		expect(native.events).toEqual(["native:present"]);
		expect(native.isPresented).toBe(true);
	});

	/* PR #354 round 2: #328 (onHidden → 1 s fallback, consume-once, trace)
	 *  composed with #354's instant close. The instant close reports hidden on
	 *  the close commit itself, so the fallback is armed BEFORE onDismiss; the
	 *  one native dismissal's onDismiss must launch, disarm it, and leave no
	 *  second launch however long the timers run. */
	it("with #328's fallback armed, onDismiss launches once and the fallback never fires", async () => {
		await pressLibrary();
		await act(async () => {
			vi.advanceTimersByTime(DISMISS_FALLBACK_MS * 3);
		});
		expect(native.events).toEqual([
			"native:present",
			"native:dismiss",
			"native:dismissed",
			"launch",
		]);
		// Copy diagnostics: launched by onDismiss, measured from the hide.
		expect(wiring.traces).toEqual([{ via: "onDismiss", afterHiddenMs: 0 }]);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("still falls back once, after the sheet is gone, when onDismiss never comes", async () => {
		native.dropDismiss = true;
		// `pressLibrary` drains pending timers, which includes the fallback's.
		await pressLibrary();
		await act(async () => {
			vi.advanceTimersByTime(DISMISS_FALLBACK_MS * 3);
		});
		expect(native.events).toEqual([
			"native:present",
			"native:dismiss",
			"native:dismissed",
			"launch",
		]);
		expect(wiring.traces).toEqual([
			{ via: "fallback", afterHiddenMs: DISMISS_FALLBACK_MS },
		]);
	});

	it("animated close without exitInstantly: ONE native dismissal, never re-presents, launches after dismissal", async () => {
		wiring.instant = false;
		await act(async () => root.render(createElement(Owner)));
		await act(async () => openSheet());
		expect(native.events).toEqual(["native:present"]);
		/* `Owner` mounts closed (`false`), then opens (`true`). */
		expect(native.modalVisible).toEqual([false, true]);

		await act(async () => native.presses.get("row-library")?.onPress?.());
		/* Root cause fixed in `useModalExit`: `<Modal>` stays `visible=true`
		 *  through the exit, so NO dismiss fires on the close commit and nothing
		 *  re-presents the controller mid-exit (no new `false` on modalVisible). */
		expect(native.events).toEqual(["native:present"]);
		expect(native.modalVisible).toEqual([false, true]);
		expect(native.finishExit).not.toBeNull();

		for (let i = 0; i < 4; i += 1) {
			await act(async () => native.finishExit?.());
			await act(async () => {
				vi.runOnlyPendingTimers();
			});
		}
		await act(async () => {
			vi.advanceTimersByTime(DISMISS_FALLBACK_MS * 3);
		});

		expect(native.events).not.toContain("native:present(during-dismiss)");
		expect(native.events).not.toContain("launch(onto-sheet)");
		expect(native.modalVisible).toEqual([false, true, false]);
		expect(native.modalVisible.slice(1)).toEqual([true, false]);
		expect(native.events).toEqual([
			"native:present",
			"native:dismiss",
			"native:dismissed",
			"launch",
		]);
		expect(wiring.traces).toHaveLength(1);
		expect(wiring.traces[0]?.via).toBe("onDismiss");
		/* `afterHiddenMs` is a number (not null) because onDismiss arrived from
		 *  the REAL hide AFTER `onHidden`, never from an early blip dismissal. */
		expect(typeof wiring.traces[0]?.afterHiddenMs).toBe("number");
	});

	it("plain non-handoff animated close: one true→false Modal edge and one onDismiss after exit", async () => {
		const onDismiss = vi.fn();
		const onHidden = vi.fn();
		const plainProps = {
			onClose: () => {},
			onDismiss,
			onHidden,
			title: "plain",
			children: null,
		} satisfies Omit<Parameters<typeof Sheet>[0], "visible">;
		const Host = ({ visible }: { visible: boolean }) =>
			createElement(Sheet, { ...plainProps, visible });
		await act(async () => root.render(createElement(Host, { visible: true })));
		expect(native.modalVisible).toEqual([true]);
		expect(native.events).toEqual(["native:present"]);

		await act(async () => root.render(createElement(Host, { visible: false })));
		/* Mid-exit: still one open presentation, nothing dismissed yet. */
		expect(native.modalVisible).toEqual([true]);
		expect(native.events).toEqual(["native:present"]);
		expect(onDismiss).not.toHaveBeenCalled();
		expect(onHidden).not.toHaveBeenCalled();
		expect(native.finishExit).not.toBeNull();

		await act(async () => native.finishExit?.());
		expect(native.modalVisible).toEqual([true, false]);
		expect(native.events).toEqual(["native:present", "native:dismiss"]);
		expect(onDismiss).not.toHaveBeenCalled();
		for (let i = 0; i < 3; i += 1) {
			await act(async () => {
				vi.runOnlyPendingTimers();
			});
		}
		expect(native.modalVisible).toEqual([true, false]);
		expect(native.events).toEqual([
			"native:present",
			"native:dismiss",
			"native:dismissed",
		]);
		expect(onDismiss).toHaveBeenCalledTimes(1);
		expect(onHidden).toHaveBeenCalledTimes(1);
	});
});
