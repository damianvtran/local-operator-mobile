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
import type { SlashCommand } from "@/contracts";
import { CONTROL, slashCommandId } from "@/ui/a11y";
import { dismissalsOwed } from "@/ui/modal-dismissal-ledger";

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
		// The Node DOM shim has no native editable host. SlashSheet's filtering
		// state and row presses are real; no input DOM behavior is asserted here.
		TextInput: () => null,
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
const { SlashSheet } = await import(
	"@/features/session/components/slash-sheet"
);
const { useSlashPicker } = await import("@/features/session/use-slash-picker");
const { slashPickerDiagnostics } = await import(
	"@/features/session/slash-diagnostics"
);
const { sendSlashCommand } = await import("@/features/session/send-slash");
const { slashTap, slashTapRequest } = await import("@/features/session/slash");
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
/* The owner's wiring knobs. `instant: false` is the RED control (review R3):
 *  the same owner without #354's instant close, so the suite itself shows the
 *  emulation tells the two apart. `traces` is #328's diagnostics trail, which
 *  Copy diagnostics reads to say which path launched the picker. */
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

	it("RED control: without the instant close the picker launches onto the re-presented sheet", async () => {
		wiring.instant = false;
		await pressLibrary();
		expect(native.events).toContain("native:present(during-dismiss)");
		expect(native.events).toContain("launch(onto-sheet)");
		/* The device signature QA and review named: onDismiss before any hide,
		 *  so the trail reads `onDismiss ?ms`. */
		expect(wiring.traces[0]).toEqual({ via: "onDismiss", afterHiddenMs: null });
	});
});

/* The newest picker entry (`slash-diagnostics.ts`): ISO time, kind, decision. */
const REFUSED_INACTIVE = /\d{4}-\d\d-\d\dT[\d:.]+Z ended app-state-inactive$/;
const REFUSED_BACKGROUND = / ended app-not-foreground$/;
const OPENED = /\d{4}-\d\d-\d\dT[\d:.]+Z ended opened$/;
const OPENED_THEN_SHOWN =
	/ ended opened, \d{4}-\d\d-\d\dT[\d:.]+Z ended shown$/;
const SHOWN_LAST = / shown$/;

/* The real visit hook + SlashSheet + Sheet; only the route, editor and native
 * window are driven here. slash-wiring.test.ts pins the real screen hand-offs. */
const mountCommands = async (initialDraft = "") => {
	const command = vi.fn(async () => ({
		ok: true as const,
		detail: "accepted",
	}));
	const commands: SlashCommand[] = [
		{ name: "help", aliases: [], description: "Show help", arguments: "none" },
		{
			name: "rename",
			aliases: [],
			description: "Set a title",
			arguments: "optional",
		},
	];
	let editor!: {
		draft: string;
		write: (text: string) => void;
		picker: ReturnType<typeof useSlashPicker>;
	};
	function CommandsOwner({
		sessionId,
		focused,
	}: {
		sessionId: string;
		focused: boolean;
	}) {
		const [draft, write] = useState(initialDraft);
		const picker = useSlashPicker({
			sessionId,
			focused,
			allowed: true,
			draftReady: true,
			kind: "ended",
			draft,
			onEdit: write,
		});
		editor = { draft, write, picker };
		return createElement(SlashSheet, {
			visible: picker.query !== null,
			query: picker.query ?? "",
			returnFocus: picker.returnFocus,
			onClose: picker.close,
			onShown: picker.shown,
			commands,
			onPick: (picked: SlashCommand) => {
				write(slashTap(picked).fill);
				const request = slashTapRequest(picked);
				if (request === null) picker.close();
				else
					void sendSlashCommand({
						client: { command },
						sessionId,
						request,
						effects: {
							setDraft: write,
							setSending: () => {},
							setError: () => {},
						},
					});
			},
		});
	}
	const render = (sessionId = "session-a", focused = route.focused) =>
		act(async () =>
			root.render(createElement(CommandsOwner, { sessionId, focused })),
		);
	await render();
	return {
		render,
		command,
		editor: () => editor,
		type: (text: string) => act(async () => editor.picker.edit(text)),
		write: (text: string) => act(async () => editor.write(text)),
	};
};

const blurred = () => {
	route.focused = false;
	for (const listener of route.blur) listener();
};
const appState = (state: AppStateStatus) => {
	route.appState = state;
	for (const listener of route.changes) listener(state);
};

describe("Commands visit and web dismissal", () => {
	const openWebCommands = async () => {
		native.platform = "web";
		const portal = document.createElement("div");
		web.portal = portal;
		const composer = document.createElement("textarea");
		composer.focus = vi.fn(() => {
			Object.assign(document, { activeElement: composer });
		});
		Object.assign(document, {
			querySelectorAll: (selector: string) =>
				selector === `[data-testid="${CONTROL.composerInput}"]`
					? [composer]
					: [],
		});
		const screen = await mountCommands();
		await screen.type("/help");
		expect(portal.childNodes.length).toBeGreaterThan(0);
		return { portal, composer, screen };
	};

	const openAndClose = async () => {
		const opened = await openWebCommands();
		native.finishExit = null;
		await act(async () => native.presses.get(CONTROL.sheetClose)?.onPress?.());
		// The animation mock can set this during act, after our own null write.
		const finish = native.finishExit as (() => void) | null;
		expect(finish).toBeTypeOf("function");
		expect(opened.screen.editor().picker.query).toBeNull();
		expect(opened.portal.childNodes.length).toBeGreaterThan(0);
		expect(dismissalsOwed()).toBe(1);
		expect(opened.composer.focus).not.toHaveBeenCalled();
		return { ...opened, finish };
	};

	it("keeps the portal through an ordinary exit and returns focus once it leaves", async () => {
		const { portal, composer, screen, finish } = await openAndClose();
		await act(async () => finish?.());
		expect(portal.childNodes).toHaveLength(0);
		expect(composer.focus).toHaveBeenCalledTimes(1);
		expect(document.activeElement).toBe(composer);
		expect(dismissalsOwed()).toBe(0);
		expect(screen.editor().draft).toBe("/help");
		expect(screen.command).not.toHaveBeenCalled();
	});

	/* QA round 1 (web), Q1: the exit's `visible` false → true flip re-fired the
	 *  Modal's `onShow`, so every animated close logged a second `shown` and
	 *  `shown` stopped proving a presentation. */
	it("records one shown per open: an animated close adds no entry", async () => {
		const opened = await openWebCommands();
		const atOpen = slashPickerDiagnostics();
		expect(atOpen).toMatch(OPENED_THEN_SHOWN);
		native.finishExit = null;
		await act(async () => native.presses.get(CONTROL.sheetClose)?.onPress?.());
		const finish = native.finishExit as (() => void) | null;
		expect(finish).toBeTypeOf("function");
		await act(async () => finish?.());
		expect(opened.portal.childNodes).toHaveLength(0);
		expect(slashPickerDiagnostics()).toBe(atOpen);
	});

	it("removes an open portal without starting an exit when backgrounded", async () => {
		const { portal, composer, screen } = await openWebCommands();
		native.finishExit = null;
		await act(async () => appState("background"));
		expect(portal.childNodes).toHaveLength(0);
		expect(native.finishExit).toBeNull();
		await act(async () => appState("active"));
		expect(portal.childNodes).toHaveLength(0);
		expect(composer.focus).not.toHaveBeenCalled();
		expect(screen.editor().draft).toBe("/help");
	});

	it.each(["background", "route blur", "scope switch"])(
		"removes an already-closing portal on %s, before its exit completes",
		async (departure) => {
			const { portal, composer, screen, finish } = await openAndClose();
			if (departure === "background")
				await act(async () => appState("background"));
			else if (departure === "route blur") await act(async () => blurred());
			else await screen.render("session-b");
			expect(portal.childNodes).toHaveLength(0);
			expect(screen.editor().picker.returnFocus).toBe(false);
			expect(vi.getTimerCount()).toBe(0);
			expect(dismissalsOwed()).toBe(0);

			if (departure === "background") await act(async () => appState("active"));
			else {
				route.focused = true;
				await screen.render("session-a");
			}
			expect(portal.childNodes).toHaveLength(0);
			// Even a stale completion may not restore focus.
			await act(async () => finish?.());
			expect(portal.childNodes).toHaveLength(0);
			expect(composer.focus).not.toHaveBeenCalled();
			expect(document.activeElement).toBeNull();
			expect(screen.editor().draft).toBe("/help");
			expect(screen.command).not.toHaveBeenCalled();
		},
	);
});

describe("Commands visit and native dismissal", () => {
	it.each(["X", "scrim", "Android back"])(
		"releases once on %s, even when close is delivered twice",
		async (via) => {
			if (via === "Android back") native.platform = "android";
			const screen = await mountCommands();
			await screen.type("/");
			expect(screen.editor().picker.query).toBe("");
			expect(native.events).toEqual(["native:present"]);
			const close =
				via === "Android back"
					? native.requestClose
					: native.presses.get(
							via === "X" ? CONTROL.sheetClose : CONTROL.sheetScrim,
						)?.onPress;
			expect(close).toBeTypeOf("function");
			await act(async () => {
				close?.();
				close?.();
			});
			expect(native.events).toEqual(["native:present", "native:dismiss"]);
			expect(screen.editor().draft).toBe("/");
			expect(screen.editor().picker.query).toBeNull();
		},
	);

	it("can unmount without the optional RN Web AppState subscription", async () => {
		route.hasAppStateSubscription = false;
		await mountCommands("/help");
		expect(route.changes.size).toBe(0);
		expect(native.events).toEqual([]);
	});

	it("keeps a restored slash draft editable without opening and can still open on a new slash", async () => {
		const screen = await mountCommands("/help");
		await screen.type("/help topic");
		await screen.write("/help restored again");
		expect(screen.editor().draft).toBe("/help restored again");
		expect(native.events).toEqual([]);
		await screen.type("");
		await screen.type("/");
		expect(native.events).toEqual(["native:present"]);
	});

	it("dismisses on route departure and does not follow the draft across A → B → A", async () => {
		const screen = await mountCommands();
		await screen.type("/help");
		await act(async () => blurred());
		await screen.render();
		expect(native.events).toEqual(["native:present", "native:dismiss"]);
		expect(screen.editor().picker.returnFocus).toBe(false);
		await screen.type("/rename"); // A late input event on the now-inactive editor.
		route.focused = true;
		await screen.render();
		expect(screen.editor().draft).toBe("/rename");
		expect(screen.editor().picker.query).toBeNull();
		await act(async () => vi.runOnlyPendingTimers());
		await screen.type("/");
		await screen.render("session-b"); // Deep links can reuse the focused screen.
		expect(screen.editor().picker.returnFocus).toBe(false);
		await screen.render("session-a");
		expect(screen.editor().draft).toBe("/");
		expect(native.events).toEqual([
			"native:present",
			"native:dismiss",
			"native:dismissed",
			"native:present",
			"native:dismiss",
		]);
	});

	it("disarms even when blur/focus or inactive/active batches without an intermediate render", async () => {
		const screen = await mountCommands();
		await screen.type("/help");
		await act(async () => {
			blurred();
			route.focused = true;
		});
		expect(native.events).toEqual(["native:present", "native:dismiss"]);
		expect(screen.editor().picker.returnFocus).toBe(false);
		await act(async () => vi.runOnlyPendingTimers());
		await screen.type("/");
		await act(async () => {
			appState("inactive");
			appState("background");
			appState("active");
		});
		expect(native.events).toEqual([
			"native:present",
			"native:dismiss",
			"native:dismissed",
			"native:present",
			"native:dismiss",
		]);
		expect(screen.editor().draft).toBe("/");
		expect(screen.editor().picker.returnFocus).toBe(false);
	});

	/* #433 (iPhone 17 Pro, TestFlight 1765): `/` into an empty field did not
	 *  open, cause unproven. A refused open must name its check in a trail a
	 *  release build can copy (Settings → Copy diagnostics). */
	it("records a refused open's check and session kind, never the draft", async () => {
		const screen = await mountCommands();
		// The native constant moved with no change event yet (react-native
		// `AppState.js` replaces `currentState` before it emits).
		route.appState = "inactive";
		await screen.type("/help");
		expect(native.events).toEqual([]);
		expect(slashPickerDiagnostics()).toMatch(REFUSED_INACTIVE);
		expect(slashPickerDiagnostics()).not.toContain("help");
		await act(async () => appState("background"));
		await screen.type("/");
		expect(slashPickerDiagnostics()).toMatch(REFUSED_BACKGROUND);
		await act(async () => appState("active"));
		await screen.type("");
		await screen.type("/");
		expect(native.events).toEqual(["native:present"]);
		expect(slashPickerDiagnostics()).toMatch(OPENED_THEN_SHOWN);
		expect(slashPickerDiagnostics()).not.toContain("help");
	});

	/* Review round 2, M3: an accepted open whose sheet never presents must be
	 *  told apart from an `edit` that never armed — `opened` with no `shown`. */
	it("records an accepted open with no presentation as opened, never shown", async () => {
		const screen = await mountCommands();
		native.dropShow = true;
		await screen.type("/");
		expect(native.events).toEqual(["native:present"]);
		expect(screen.editor().picker.query).toBe("");
		expect(slashPickerDiagnostics()).toMatch(OPENED);
		expect(slashPickerDiagnostics()).not.toMatch(SHOWN_LAST);
	});

	/* Review round 1, M1 (P1/P2): a leave and return batched with no render in
	 *  between must not cost the next `/` its open. */
	it("opens on / after an inactive/active blip batched with no sheet open", async () => {
		const screen = await mountCommands();
		await act(async () => {
			appState("inactive");
			appState("active");
		});
		await screen.type("/");
		expect(native.events).toEqual(["native:present"]);
	});

	it("opens on / after a blur/focus pair batched with no sheet open", async () => {
		const screen = await mountCommands();
		await act(async () => {
			blurred();
			route.focused = true;
		});
		await screen.type("/");
		expect(native.events).toEqual(["native:present"]);
	});

	it("opens on / again after a dismissal and a cleared field", async () => {
		const screen = await mountCommands();
		await screen.type("/");
		await act(async () => native.presses.get(CONTROL.sheetClose)?.onPress?.());
		await act(async () => vi.runOnlyPendingTimers());
		expect(screen.editor().picker.query).toBeNull();
		await screen.type("");
		await screen.type("/");
		expect(screen.editor().picker.query).toBe("");
		expect(native.events).toEqual([
			"native:present",
			"native:dismiss",
			"native:dismissed",
			"native:present",
		]);
	});

	it("does not arm from a keystroke between a leave event and the return render", async () => {
		const screen = await mountCommands();
		await act(async () => {
			blurred();
			screen.editor().picker.edit("/help");
			route.focused = true;
		});
		await act(async () => {
			appState("background");
			screen.editor().picker.edit("/rename");
			appState("active");
		});
		expect(screen.editor().draft).toBe("/rename");
		expect(native.events).toEqual([]);
		// The visit is live again: the next new token opens.
		await screen.type("/");
		expect(native.events).toEqual(["native:present"]);
	});

	it("keeps fill-only arguments editable, and an immediate refusal leaves the exact command retryable", async () => {
		const screen = await mountCommands();
		await screen.type("/re");
		await act(async () =>
			native.presses.get(slashCommandId("rename"))?.onPress?.(),
		);
		expect(screen.command).not.toHaveBeenCalled();
		expect(screen.editor().draft).toBe("/rename ");
		expect(native.isPresented).toBe(false);
		await screen.type("/rename new title");
		expect(native.isPresented).toBe(false);
		await act(async () => vi.runOnlyPendingTimers());
		await screen.type("/ren new title");
		expect(native.isPresented).toBe(true); // A new token, unlike changing args.
		await screen.type("/he");
		screen.command.mockRejectedValueOnce(new Error("refused"));
		const pressHelp = () =>
			native.presses.get(slashCommandId("help"))?.onPress?.();
		await act(async () => pressHelp());
		expect(screen.editor().draft).toBe("/help");
		expect(native.isPresented).toBe(true);
		await act(async () => pressHelp());
		expect(screen.command.mock.calls).toEqual([
			["session-a", { op: "slash", command: "help", args: "" }],
			["session-a", { op: "slash", command: "help", args: "" }],
		]);
		expect(screen.editor().draft).toBe("");
		expect(native.isPresented).toBe(false);
		await screen.write("/help");
		expect(native.isPresented).toBe(false);
	});
});
