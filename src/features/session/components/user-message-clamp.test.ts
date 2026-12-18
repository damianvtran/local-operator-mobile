import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type DomShim, installDomShim } from "@/testing/dom-shim";

/**
 * The reader's own long message: clipped to the desktop's eight lines under a
 * fade, with `Show more` / `Show less` (operator report, iOS build 836: his
 * messages were cut to one line with no way to open them).
 *
 * Three layers, the repo's convention for a component whose contract is
 * behaviour rather than pixels (`collapsed-row.test.ts`):
 *  - the clamp DECISION, a pure function of the content's height in lines;
 *  - the WRAPPER, rendered through `react-dom` with a stubbed `react-native`
 *    host so a layout and a press can be driven by hand;
 *  - the ROW, as a source check (`transcript-row.test.ts` gives why: it reaches
 *    `uniwind`, which Node cannot render) — the condensed path must keep the
 *    message behind the same clamp, never the old one-line `numberOfLines`.
 */

type TouchEvent = {
	nativeEvent: { pageX: number; pageY: number; touches: unknown[] };
};
type PointerEvent = {
	nativeEvent: {
		pageX: number;
		pageY: number;
		pointerType: string;
		button: number;
		isPrimary: boolean;
	};
	target?: unknown;
	currentTarget?: unknown;
};
type HostProps = {
	children?: unknown;
	className?: string;
	style?: {
		maxHeight?: number;
		overflow?: string;
		minHeight?: number;
		flexGrow?: number;
		position?: string;
		height?: number;
		width?: number;
		alignItems?: string;
		justifyContent?: string;
		color?: string;
		size?: number;
		strokeWidth?: number;
	};
	onLayout?: (event: { nativeEvent: { layout: { height: number } } }) => void;
	onPress?: () => void;
	onTouchStartCapture?: (event: TouchEvent) => void;
	onTouchStart?: (event: TouchEvent) => void;
	onTouchMove?: (event: TouchEvent) => void;
	onTouchEnd?: () => void;
	onTouchCancel?: () => void;
	onPointerDownCapture?: (event: PointerEvent) => void;
	onPointerDown?: (event: PointerEvent) => void;
	onPointerMove?: (event: PointerEvent) => void;
	onPointerUp?: () => void;
	onPointerCancel?: () => void;
	onResponderGrantCapture?: () => void;
	accessible?: boolean;
	pointerEvents?: string;
	"aria-hidden"?: boolean;
	accessibilityRole?: string;
	accessibilityLabel?: string;
	accessibilityState?: { expanded?: boolean };
	testID?: string;
	stopColor?: string;
	stopOpacity?: number;
};
const rig = vi.hoisted(() => ({
	/** Every host element drawn in the latest render pass, in order. */
	hosts: [] as { host: string; props: HostProps }[],
	scale: 1,
	/** Index into `THEMES` the mocked `useTheme` reports as active. */
	theme: 0,
	os: "ios" as "ios" | "web",
}));

vi.mock("@/ui/text-scale-provider", () => ({
	useTextScale: () => ({ effectiveScale: rig.scale, scale: rig.scale }),
}));

vi.mock("@/ui/appearance", async () => {
	const { THEMES } = await import("@/ui/tokens.gen");
	return { useTheme: () => ({ active: THEMES[rig.theme] }) };
});

const host =
	(name: string) => (props: HostProps & { children?: React.ReactNode }) => {
		rig.hosts.push({ host: name, props });
		return props.children ?? null;
	};

vi.mock("react-native", () => ({
	Platform: {
		get OS() {
			return rig.os;
		},
	},
	View: host("View"),
	Text: host("Text"),
	Pressable: host("Pressable"),
	ScrollView: host("ScrollView"),
	StyleSheet: { create: (v: unknown) => v, flatten: (v: unknown) => v },
}));

vi.mock("lucide-react-native", () => ({
	ChevronDown: host("ChevronDown"),
	ChevronUp: host("ChevronUp"),
}));

vi.mock("react-native-svg", () => ({
	default: host("Svg"),
	Defs: host("Defs"),
	LinearGradient: host("LinearGradient"),
	Rect: host("Rect"),
	Stop: host("Stop"),
}));

const { UserMessageClamp } = await import(
	"@/features/session/components/user-message-clamp"
);
const {
	USER_MESSAGE_CLAMP_LINES,
	needsUserMessageClamp,
	nextUserMessageExpanded,
	userMessageClipHeight,
	userMessageLineHeight,
	userMessageControlMarginTop,
	userMessageFadeLines,
	USER_MESSAGE_FADE_LINES,
	collapseScrollOffset,
	USER_MESSAGE_MORE_GROWTH,
	USER_MESSAGE_COLLAPSE_INSET,
	UserMessageCollapseContext,
} = await import("@/features/session/user-message-clamp");
const { userBubbleFill } = await import("@/features/session/user-bubble");
const { THEMES } = await import("@/ui/tokens.gen");
const { TOUCH_FLOOR } = await import("@/ui/layout");

/** An opaque fill: a full-opacity stop on it composites exactly to the bubble. */
const OPAQUE_HEX = /^#[0-9a-f]{6}$/i;

let dom: DomShim | null = null;
let root: ReturnType<typeof createRoot> | null = null;

type Controlled = { expanded: boolean; onToggle: (next: boolean) => void };

type RenderOptions = {
	/** The scroller's keep-in-view hook (D2); omitted, no provider at all. */
	keepInView?: (anchor: unknown) => void;
	anchorRef?: { current: unknown };
	/** A render-function body, handed the clamp's `expand` (R1-m1). */
	body?: (expand: () => void) => React.ReactNode;
	/** The clamp's optional bounds (PR #390 D1): fewer lines, and a cap on
	 *  the open message. */
	lines?: number;
	expandedMaxHeight?: number;
};

const render = async (controlled?: Controlled, options: RenderOptions = {}) => {
	rig.hosts.length = 0;
	const clamp = createElement(UserMessageClamp, {
		testID: "row-more",
		...controlled,
		anchorRef: options.anchorRef,
		lines: options.lines,
		expandedMaxHeight: options.expandedMaxHeight,
		children: options.body ?? createElement("span", null, "the message"),
	} as unknown as Parameters<typeof UserMessageClamp>[0]);
	await act(async () =>
		root?.render(
			options.keepInView
				? createElement(
						UserMessageCollapseContext.Provider,
						{ value: options.keepInView as never },
						clamp,
					)
				: clamp,
		),
	);
};

/** Every recorded element of one host kind — the latest pass's only because
 *  each driver (`render`, `press`, `layOut`) clears `rig.hosts` first. */
const last = (name: string) => {
	const all = rig.hosts.filter((h) => h.host === name);
	return all;
};
/** Presses the latest control, then keeps only the pass the press caused. */
const press = async () => {
	const onPress = control()?.onPress;
	rig.hosts.length = 0;
	await act(async () => onPress?.());
};
const control = () =>
	rig.hosts.filter((h) => h.host === "Pressable").at(-1)?.props;
/** The clipped body's raw gesture props, only present for a measured overflow. */
const body = () =>
	rig.hosts.find(
		(h) =>
			h.host === "View" &&
			(h.props.onTouchStart !== undefined ||
				h.props.onPointerDown !== undefined),
	)?.props;
const touch = (x = 10, y = 10): TouchEvent => ({
	nativeEvent: { pageX: x, pageY: y, touches: [{}] },
});
const pointer = (
	x = 10,
	y = 10,
	overrides: Partial<PointerEvent["nativeEvent"]> = {},
): PointerEvent => ({
	nativeEvent: {
		pageX: x,
		pageY: y,
		pointerType: "mouse",
		button: 0,
		isPrimary: true,
		...overrides,
	},
});
/** Lays the content out `lines` lines tall and lets React settle. */
const layOut = async (lines: number) => {
	const content = rig.hosts.find((h) => h.props.onLayout)?.props;
	rig.hosts.length = 0;
	await act(async () =>
		content?.onLayout?.({
			nativeEvent: {
				layout: { height: lines * userMessageLineHeight(rig.scale) },
			},
		}),
	);
};

beforeEach(() => {
	rig.scale = 1;
	rig.theme = 0;
	rig.os = "ios";
	dom = installDomShim();
	root = createRoot(dom.container as Element);
});
afterEach(async () => {
	await act(async () => root?.unmount());
	root = null;
	dom?.dispose();
	dom = null;
});

describe("the clamp decision, by line count", () => {
	it("is the desktop's eight lines of the bubble's body-read step", () => {
		expect(USER_MESSAGE_CLAMP_LINES).toBe(8);
		// 14 pt x 1.55 = 21.7 pt a line; 8 lines = 173.6 (the desktop's 174 px).
		expect(userMessageClipHeight(1)).toBeCloseTo(173.6, 5);
	});

	it.each([1, 2])("clamps only past eight lines at %sx text", (scale) => {
		const line = userMessageLineHeight(scale);
		expect(needsUserMessageClamp(1 * line, scale)).toBe(false);
		expect(needsUserMessageClamp(8 * line, scale)).toBe(false);
		// Layout rounding can add a hair to an exact fit: no control for it.
		expect(needsUserMessageClamp(8 * line + 0.9, scale)).toBe(false);
		expect(needsUserMessageClamp(9 * line, scale)).toBe(true);
	});

	it("a press flips the state", () => {
		expect(nextUserMessageExpanded(false)).toBe(true);
		expect(nextUserMessageExpanded(true)).toBe(false);
	});
});

describe("the wrapper", () => {
	it("clips from the first frame, before any measurement, with no control yet", async () => {
		await render();
		const outer = rig.hosts.find((h) => h.props.style?.maxHeight);
		expect(outer?.props.style).toEqual({
			maxHeight: userMessageClipHeight(1),
			overflow: "hidden",
		});
		expect(control()).toBeUndefined();
		expect(last("Svg")).toHaveLength(0);
	});

	it("shows a short message in full, with no control and no fade", async () => {
		await render();
		await layOut(3);
		expect(control()).toBeUndefined();
		expect(last("Svg")).toHaveLength(0);
	});

	it("clamps a long message under a fade in the bubble's own fill, with Show more", async () => {
		await render();
		await layOut(20);
		const press = control();
		expect(press?.accessibilityRole).toBe("button");
		expect(press?.accessibilityLabel).toBe("Show more");
		expect(press?.accessibilityState).toEqual({ expanded: false });
		expect(press?.testID).toBe("row-more");
		// A 44 pt (iOS) / 48 dp floor of real geometry.
		expect(press?.style?.minHeight).toBe(TOUCH_FLOOR);
		expect(TOUCH_FLOOR).toBeGreaterThanOrEqual(44);
		const fill = userBubbleFill(THEMES[0]).backgroundColor;
		const stops = last("Stop").map((s) => s.props);
		expect(stops.map((s) => [s.stopColor, s.stopOpacity])).toEqual([
			[fill, 0],
			[fill, 1],
		]);
	});

	// Every palette, light and dark (review PR #235 R1 m2): the fade must end
	// at full opacity on that palette's own bubble fill, or it shows as a band.
	it.each(
		THEMES.map(
			(theme, index) => [`${theme.id} (${theme.mode})`, index, theme] as const,
		),
	)("fades into the bubble's fill in theme %s", async (_name, index, theme) => {
		rig.theme = index;
		await render();
		await layOut(20);
		const fill = userBubbleFill(theme).backgroundColor;
		expect(fill).toMatch(OPAQUE_HEX);
		expect(
			last("Stop").map((s) => [s.props.stopColor, s.props.stopOpacity]),
		).toEqual([
			[fill, 0],
			[fill, 1],
		]);
	});

	it("Show more releases the clip and the fade; Show less restores both", async () => {
		await render();
		await layOut(20);
		await press();
		expect(control()?.accessibilityLabel).toBe("Show less");
		expect(control()?.accessibilityState).toEqual({ expanded: true });
		expect(rig.hosts.some((h) => h.props.style?.maxHeight)).toBe(false);
		expect(last("Svg")).toHaveLength(0);

		await press();
		expect(control()?.accessibilityLabel).toBe("Show more");
		expect(rig.hosts.some((h) => h.props.style?.maxHeight)).toBe(true);
		expect(last("Svg")).toHaveLength(1);
	});

	it("defers to the list's row-open state when the caller owns it", async () => {
		const onToggle = vi.fn();
		await render({ expanded: false, onToggle });
		await layOut(20);
		await act(async () => control()?.onPress?.());
		expect(onToggle).toHaveBeenCalledWith(true);
		// Not flipped locally: the list re-renders the row with its new state.
		expect(control()?.accessibilityLabel).toBe("Show more");

		await render({ expanded: true, onToggle });
		expect(control()?.accessibilityLabel).toBe("Show less");
		expect(rig.hosts.some((h) => h.props.style?.maxHeight)).toBe(false);
	});

	it("re-measures at large text against the scaled clip", async () => {
		rig.scale = 2;
		await render();
		await layOut(8);
		expect(control()).toBeUndefined();
		await layOut(9);
		expect(control()?.accessibilityLabel).toBe("Show more");
	});

	it("toggles a measured overflow from a body tap, but never a short message", async () => {
		await render();
		await layOut(3);
		expect(body()).toBeUndefined();
		await layOut(20);
		const props = body();
		expect(props?.accessible).toBe(false);
		expect(props?.onTouchStart).toBeTypeOf("function");
		await act(async () => {
			props?.onTouchStartCapture?.(touch());
			props?.onTouchStart?.(touch());
			props?.onTouchEnd?.();
		});
		expect(control()?.accessibilityLabel).toBe("Show less");
		const open = body();
		await act(async () => {
			open?.onTouchStartCapture?.(touch());
			open?.onTouchStart?.(touch());
			open?.onTouchEnd?.();
		});
		expect(control()?.accessibilityLabel).toBe("Show more");
	});

	it("does not toggle after a long press, drag, cancel, or nested responder", async () => {
		vi.useFakeTimers();
		try {
			await render();
			await layOut(20);
			const held = body();
			await act(async () => {
				held?.onTouchStartCapture?.(touch());
				held?.onTouchStart?.(touch());
				vi.advanceTimersByTime(500);
				held?.onTouchEnd?.();
			});
			expect(control()?.accessibilityLabel).toBe("Show more");

			const dragged = body();
			await act(async () => {
				dragged?.onTouchStartCapture?.(touch());
				dragged?.onTouchStart?.(touch());
				dragged?.onTouchMove?.(touch(30, 10));
				dragged?.onTouchEnd?.();
			});
			expect(control()?.accessibilityLabel).toBe("Show more");

			const cancelled = body();
			await act(async () => {
				cancelled?.onTouchStartCapture?.(touch());
				cancelled?.onTouchStart?.(touch());
				cancelled?.onTouchCancel?.();
				cancelled?.onTouchEnd?.();
			});
			expect(control()?.accessibilityLabel).toBe("Show more");

			const nested = body();
			await act(async () => {
				nested?.onTouchStartCapture?.(touch());
				nested?.onTouchStart?.(touch());
				nested?.onResponderGrantCapture?.();
				nested?.onTouchEnd?.();
			});
			expect(control()?.accessibilityLabel).toBe("Show more");

			// The next ordinary body tap is still accepted after a nested gesture.
			const ordinary = body();
			await act(async () => {
				ordinary?.onTouchStartCapture?.(touch());
				ordinary?.onTouchStart?.(touch());
				ordinary?.onTouchEnd?.();
			});
			expect(control()?.accessibilityLabel).toBe("Show less");
		} finally {
			vi.useRealTimers();
		}
	});

	it("uses pointer gestures on web without turning a drag into a toggle", async () => {
		rig.os = "web";
		await render();
		await layOut(20);
		const props = body();
		expect(props?.onPointerDown).toBeTypeOf("function");
		expect(props?.onTouchStart).toBeUndefined();
		await act(async () => {
			props?.onPointerDownCapture?.(pointer());
			props?.onPointerDown?.(pointer());
			props?.onPointerMove?.(pointer(30, 10));
			props?.onPointerUp?.();
		});
		expect(control()?.accessibilityLabel).toBe("Show more");
		/* RNW does not forward responder-grant capture. A nested button's DOM
		 * target must suppress the body toggle without that native signal. */
		const nestedControl = {};
		const nestedEvent = {
			...pointer(),
			target: { closest: () => nestedControl },
			currentTarget: {
				contains: (node: unknown) => node === nestedControl,
			},
		};
		const nested = body();
		await act(async () => {
			nested?.onPointerDown?.(nestedEvent);
			nested?.onPointerUp?.();
		});
		expect(control()?.accessibilityLabel).toBe("Show more");
		/* A typed non-primary touch is a pinch, not a body tap. */
		const secondary = body();
		const secondTouch = pointer(10, 10, {
			pointerType: "touch",
			isPrimary: false,
		});
		await act(async () => {
			secondary?.onPointerDownCapture?.(secondTouch);
			secondary?.onPointerDown?.(secondTouch);
			secondary?.onPointerUp?.();
		});
		expect(control()?.accessibilityLabel).toBe("Show more");
		/* RNW's synthesized desktop mouse has an empty type and false primary;
		 * it is still one ordinary button-0 pointer and must toggle. */
		const tap = body();
		const normalizedMouse = pointer(10, 10, {
			pointerType: "",
			isPrimary: false,
		});
		await act(async () => {
			tap?.onPointerDownCapture?.(normalizedMouse);
			tap?.onPointerDown?.(normalizedMouse);
			tap?.onPointerUp?.();
		});
		expect(control()?.accessibilityLabel).toBe("Show less");
	});

	it("draws quiet vertical artwork only while the message overflows", async () => {
		await render();
		await layOut(3);
		expect(last("ChevronDown")).toHaveLength(0);
		expect(last("ChevronUp")).toHaveLength(0);

		await layOut(20);
		expect(last("ChevronDown")).toHaveLength(1);
		expect(last("ChevronUp")).toHaveLength(0);
		expect(last("ChevronDown")[0]?.props).toMatchObject({
			size: 12,
			strokeWidth: 1.5,
			color: THEMES[0].colors["ink-muted"],
			pointerEvents: "none",
			"aria-hidden": true,
		});

		await press();
		expect(last("ChevronDown")).toHaveLength(0);
		expect(last("ChevronUp")).toHaveLength(1);
		expect(last("ChevronUp")[0]?.props).toMatchObject({
			size: 12,
			strokeWidth: 1.5,
			color: THEMES[0].colors["ink-muted"],
			pointerEvents: "none",
			"aria-hidden": true,
		});
	});
});

/* Design follow-up to PR #235, D1: the collapsed control added a full 48 pt
 *  band under every long prompt. It keeps the touch floor but overlaps the
 *  fade, so only 32 pt is new height; expanded it sits below the text. */
describe("the control's footprint (D1)", () => {
	it("pulls the collapsed floor up over the fade so only 32 pt is added", () => {
		expect(USER_MESSAGE_MORE_GROWTH).toBe(32);
		expect(userMessageControlMarginTop(false, 48)).toBe(-16);
		expect(userMessageControlMarginTop(false, 44)).toBe(-12);
		for (const floor of [44, 48]) {
			expect(floor + userMessageControlMarginTop(false, floor)).toBe(32);
		}
		// Expanded: no fade to overlap, and Show less must not sit on the text.
		expect(userMessageControlMarginTop(true, 48)).toBe(0);
		// A floor at or under the growth has nothing to pull up.
		expect(userMessageControlMarginTop(false, 30)).toBe(-0);
	});

	it("keeps the whole touch floor and overlaps only while collapsed", async () => {
		await render();
		await layOut(20);
		expect(control()?.style).toEqual({
			minHeight: TOUCH_FLOOR,
			marginTop: -(TOUCH_FLOOR - 32),
		});
		await press();
		expect(control()?.style).toEqual({ minHeight: TOUCH_FLOOR, marginTop: 0 });
	});
});

/* D2: Show less on a message whose top scrolled above the list brings that
 *  top back to just under the edge; one already on screen does not move. */
describe("keeping the bubble in view on Show less (D2)", () => {
	it("leaves a bubble whose top is on screen where it is", () => {
		expect(
			collapseScrollOffset({ bubbleTop: 300, viewportTop: 100, offsetY: 900 }),
		).toBeNull();
		// Flush with the edge is on screen too: no motion for nothing.
		expect(
			collapseScrollOffset({ bubbleTop: 100, viewportTop: 100, offsetY: 900 }),
		).toBeNull();
	});

	it("brings a top above the viewport to 8-12 pt under the list's edge", () => {
		expect(USER_MESSAGE_COLLAPSE_INSET).toBeGreaterThanOrEqual(8);
		expect(USER_MESSAGE_COLLAPSE_INSET).toBeLessThanOrEqual(12);
		const viewportTop = 100;
		const offsetY = 2000;
		const bubbleTop = -600;
		const offset = collapseScrollOffset({ bubbleTop, viewportTop, offsetY });
		expect(offset).toBe(2000 - 700 - USER_MESSAGE_COLLAPSE_INSET);
		// Where the bubble's top lands once the list is at that offset.
		const landed = bubbleTop + (offsetY - (offset ?? 0));
		expect(landed - viewportTop).toBe(USER_MESSAGE_COLLAPSE_INSET);
	});

	it("never scrolls past the head of the content", () => {
		expect(
			collapseScrollOffset({ bubbleTop: 95, viewportTop: 100, offsetY: 3 }),
		).toBe(0);
	});

	it("asks the scroller to keep the bubble in view on Show less, never on Show more", async () => {
		const keepInView = vi.fn();
		const bubble = { current: { bubble: true } };
		await render(undefined, { keepInView, anchorRef: bubble });
		await layOut(20);
		await press();
		expect(control()?.accessibilityLabel).toBe("Show less");
		expect(keepInView).not.toHaveBeenCalled();
		await press();
		expect(control()?.accessibilityLabel).toBe("Show more");
		expect(keepInView).toHaveBeenCalledTimes(1);
		expect(keepInView).toHaveBeenCalledWith(bubble.current);
	});

	it("asks on the controlled path too (the list's row-open map)", async () => {
		const keepInView = vi.fn();
		const onToggle = vi.fn();
		const bubble = { current: { bubble: true } };
		await render(
			{ expanded: true, onToggle },
			{ keepInView, anchorRef: bubble },
		);
		await layOut(20);
		await act(async () => control()?.onPress?.());
		expect(onToggle).toHaveBeenCalledWith(false);
		expect(keepInView).toHaveBeenCalledWith(bubble.current);
	});

	it("collapses in place outside a scroller", async () => {
		await render(undefined, { anchorRef: { current: {} } });
		await layOut(20);
		await press();
		await press();
		expect(control()?.accessibilityLabel).toBe("Show more");
	});
});

/* PR #237 review, R1-m1: the iOS selection view inside a closed clamp was
 *  clipped at eight lines, its end handle out of reach. The body is handed
 *  `expand`, which opens a clamped, closed message and does nothing else. */
describe("opening before selection (R1-m1)", () => {
	const withExpand = () => {
		const holder: { expand?: () => void } = {};
		const body = (expand: () => void) => {
			holder.expand = expand;
			return createElement("span", null, "the message");
		};
		return { holder, body };
	};

	it("opens a clamped, closed message", async () => {
		const { holder, body } = withExpand();
		await render(undefined, { body });
		await layOut(20);
		expect(control()?.accessibilityLabel).toBe("Show more");
		rig.hosts.length = 0;
		await act(async () => holder.expand?.());
		expect(control()?.accessibilityLabel).toBe("Show less");
		expect(rig.hosts.some((h) => h.props.style?.maxHeight)).toBe(false);
	});

	it("asks the list to open it when the list owns the state", async () => {
		const { holder, body } = withExpand();
		const onToggle = vi.fn();
		await render({ expanded: false, onToggle }, { body });
		await layOut(20);
		await act(async () => holder.expand?.());
		expect(onToggle).toHaveBeenCalledWith(true);
	});

	it("writes nothing for a message with nothing hidden, or already open", async () => {
		const { holder, body } = withExpand();
		const onToggle = vi.fn();
		await render({ expanded: false, onToggle }, { body });
		await layOut(3);
		await act(async () => holder.expand?.());
		await render({ expanded: true, onToggle }, { body });
		await layOut(20);
		await act(async () => holder.expand?.());
		expect(onToggle).not.toHaveBeenCalled();
	});
});

/** A value (non-`import type`) import of react-native or any react-native-* package. */
const RUNTIME_RN_IMPORT = /^import (?!type )[^;]*from "react-native/m;
const read = (file: string): string =>
	readFileSync(fileURLToPath(new URL(file, import.meta.url)), "utf8");
const code = (source: string): string =>
	source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
/** Every non-empty message is clamped, steer or prompt (operator report, iOS
 *  2026-11-11: a steer now takes the bubble, so it takes the clamp too). */
const CLAMP_EVERY_MESSAGE =
	/body\.length === 0 \? null : \(\s*<UserMessageClamp/;
const ECHO_CLAMP_EVERY_MESSAGE =
	/echo\.text\.length === 0 \? null : \(\s*<UserMessageClamp[^>]*>\s*<Text[^>]*>\{echo\.text\}<\/Text>\s*<\/UserMessageClamp>/;
const CLAMP_GATED_ON_CONDENSED = /condensed[^;]*UserMessageClamp/;
const ROW = code(read("./transcript-row.tsx"));
const userArm = ROW.slice(
	ROW.indexOf('if (kind === "user" || kind === "steer")'),
	ROW.indexOf('if (kind === "reasoning")'),
);

const ECHO = code(read("./pending-echo-row.tsx"));

describe("the pending echo (the same message in flight)", () => {
	// The echo IS the settled message before the daemon echoes it
	// (`user-bubble.ts`): a long prompt must be clipped in flight exactly as
	// the settled row clips it, or it shrinks at handover (review R1-M1).
	it("puts every message, steer or prompt, behind the same clamp", () => {
		expect(ECHO).toContain(
			'import { UserMessageClamp } from "@/features/session/components/user-message-clamp";',
		);
		expect(ECHO).toMatch(ECHO_CLAMP_EVERY_MESSAGE);
		// The settled arm chooses the same way.
		expect(userArm).toMatch(CLAMP_EVERY_MESSAGE);
	});

	it("is uncontrolled: an echo has no row-open state to defer to", () => {
		const clamp = ECHO.slice(ECHO.indexOf("<UserMessageClamp"));
		const open = clamp.slice(0, clamp.indexOf(">"));
		expect(open).not.toContain("expanded=");
		expect(open).not.toContain("onToggle=");
	});
});

describe("the user row (condensed or live)", () => {
	it("never clamps the prompt to an unexpandable line", () => {
		expect(userArm.length).toBeGreaterThan(0);
		expect(userArm).not.toContain("numberOfLines");
	});

	it("puts every prompt behind the clamp, whatever `condensed` says", () => {
		// Every message is clamped; `condensed` reaches the image strip and
		// nothing else.
		expect(userArm).toMatch(CLAMP_EVERY_MESSAGE);
		expect(userArm).toContain("expanded={fold.open}");
		expect(userArm).toContain("onToggle={fold.onToggle}");
		expect(userArm).toContain("const holdImages = condensed && !isSteer;");
		expect(userArm).not.toMatch(CLAMP_GATED_ON_CONDENSED);
	});
});

describe("the scroller and the bubbles it keeps in view (D2)", () => {
	const LIST = code(read("./transcript-list.tsx"));

	it("the list takes the context from the RN-free module, not the component", () => {
		// The component imports react-native-svg, which drags the real
		// react-native Flow source into node-env tests that load the list
		// (transcript-footer.test.ts failed to parse: `import typeof`).
		expect(LIST).not.toContain(
			'from "@/features/session/components/user-message-clamp"',
		);
		const PURE = code(read("../user-message-clamp.ts"));
		expect(PURE).toContain("export const UserMessageCollapseContext");
		expect(PURE).not.toMatch(RUNTIME_RN_IMPORT);
	});

	it("the list provides the keep-in-view hook around its scroller", () => {
		expect(LIST).toContain(
			"<UserMessageCollapseContext.Provider value={keepCollapsedTopInView}>",
		);
		const hook = LIST.slice(LIST.indexOf("const keepCollapsedTopInView"));
		const body = hook.slice(0, hook.indexOf("[sessionId]"));
		expect(body).toContain("collapseScrollOffset(");
		// The move is the reader's: it must take them off the tail first, or
		// the collapse's content-size change re-pins them to the end.
		expect(body.indexOf("atTail.current = false")).toBeLessThan(
			body.indexOf("scrollToOffset"),
		);
	});

	it("settled rows and pending echoes anchor on their bubble", () => {
		expect(userArm).toContain("anchorRef={bubble}");
		expect(ECHO).toContain("anchorRef={bubble}");
		expect(ECHO).toContain("ref={bubble}");
	});
});

/** The subagent screen pins its prompt above the list, on a screen that does
 *  not scroll (PR #390 design round 1, D1 / QA Q1): fewer lines, and an open
 *  message that scrolls inside a bounded scroller with Show less outside it. */
describe("the wrapper's bounds for a pinned prompt", () => {
	it("clips to the caller's line count, and decides the control by it", async () => {
		await render(undefined, { lines: 3 });
		const outer = rig.hosts.find((h) => h.props.style?.maxHeight);
		expect(outer?.props.style?.maxHeight).toBe(userMessageClipHeight(1, 3));
		expect(userMessageClipHeight(1, 3)).toBe(3 * userMessageLineHeight(1));
		// Five lines fit the default eight, but not three: the control appears.
		await layOut(5);
		expect(control()?.accessibilityLabel).toBe("Show more");
		expect(needsUserMessageClamp(5 * userMessageLineHeight(1), 1, 3)).toBe(
			true,
		);
		expect(needsUserMessageClamp(5 * userMessageLineHeight(1), 1)).toBe(false);
	});

	it("open, scrolls the message inside a bounded scroller and keeps Show less outside it", async () => {
		await render(undefined, { lines: 3, expandedMaxHeight: 300 });
		await layOut(60);
		expect(last("ScrollView")).toHaveLength(0);
		await press();
		const scrollers = last("ScrollView");
		expect(scrollers).toHaveLength(1);
		expect(scrollers[0]?.props.style).toEqual({ maxHeight: 300, flexGrow: 0 });
		// The control is the scroller's SIBLING: nothing under the scroller's
		// element tree carries the control's role or testID, so scrolling the
		// message can never carry Show less out of view.
		const holdsControl = (node: unknown): boolean => {
			if (Array.isArray(node)) return node.some(holdsControl);
			if (node === null || typeof node !== "object") return false;
			const props = (node as { props?: HostProps }).props;
			if (props === undefined) return false;
			if (props.testID === "row-more" || props.accessibilityRole === "button")
				return true;
			return holdsControl(props.children);
		};
		expect(holdsControl(scrollers[0]?.props.children)).toBe(false);
		expect(control()?.testID).toBe("row-more");
		expect(control()?.accessibilityLabel).toBe("Show less");
		// Closed again: no scroller, the three-line clip is back.
		await press();
		expect(last("ScrollView")).toHaveLength(0);
		expect(
			rig.hosts.find((h) => h.props.style?.maxHeight)?.props.style?.maxHeight,
		).toBe(userMessageClipHeight(1, 3));
	});

	it("without a bound, an open message draws in full as before (the transcript's rows)", async () => {
		await render();
		await layOut(60);
		await press();
		expect(last("ScrollView")).toHaveLength(0);
	});
});

/** PR #391 design round 1, D1 (QA Q1): at 320x692 and 200 % text the
 *  subagent prompt's clamp shrinks to ONE line, and the 1.5-line fade covered
 *  that only line (3.23 -> 1.29:1). The fade never reaches the first line, and
 *  with no fade the control does not pull up over the text. */
describe("the fade never covers the first line (PR #391 D1)", () => {
	/** The fade's absolutely-positioned frame in the latest pass, if drawn. */
	const fadeFrame = () =>
		rig.hosts.find(
			(h) => h.host === "View" && h.props.style?.position === "absolute",
		)?.props.style;

	it("fades nothing at one line, one line at two, and the standard 1.5 from three", () => {
		expect(USER_MESSAGE_FADE_LINES).toBe(1.5);
		expect(userMessageFadeLines(1)).toBe(0);
		expect(userMessageFadeLines(2)).toBe(1);
		expect(userMessageFadeLines(3)).toBe(1.5);
		expect(userMessageFadeLines(8)).toBe(1.5);
		// Omitted: the transcript's eight-line clamp, unchanged.
		expect(userMessageFadeLines()).toBe(USER_MESSAGE_FADE_LINES);
		// No fade: no pull-up. The standard fade keeps the 32 pt footprint.
		expect(userMessageControlMarginTop(false, 48, 0)).toBe(0);
		expect(userMessageControlMarginTop(false, 48, 1)).toBe(-16);
		expect(userMessageControlMarginTop(false, 48)).toBe(-16);
	});

	it("a one-line clamp draws its line unfaded, with Show more below it", async () => {
		rig.scale = 2;
		await render(undefined, { lines: 1 });
		await layOut(5);
		expect(control()?.accessibilityLabel).toBe("Show more");
		expect(last("Svg")).toHaveLength(0);
		expect(fadeFrame()).toBeUndefined();
		expect(control()?.style).toEqual({ minHeight: TOUCH_FLOOR, marginTop: 0 });
	});

	it("a two-line clamp fades one line and keeps the 32 pt pull-up", async () => {
		rig.scale = 2;
		await render(undefined, { lines: 2 });
		await layOut(5);
		expect(fadeFrame()?.height).toBe(userMessageLineHeight(2));
		expect(control()?.style).toEqual({
			minHeight: TOUCH_FLOOR,
			marginTop: -(TOUCH_FLOOR - USER_MESSAGE_MORE_GROWTH),
		});
	});

	it("the transcript's default eight-line clamp is unchanged", async () => {
		await render();
		await layOut(20);
		expect(fadeFrame()?.height).toBe(
			USER_MESSAGE_FADE_LINES * userMessageLineHeight(1),
		);
		expect(control()?.style).toEqual({
			minHeight: TOUCH_FLOOR,
			marginTop: -(TOUCH_FLOOR - USER_MESSAGE_MORE_GROWTH),
		});
	});
});
