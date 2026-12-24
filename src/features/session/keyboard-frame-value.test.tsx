import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type DomShim, installDomShim } from "@/testing/dom-shim";

/**
 * The selector form of the keyboard store: a sheet that reads ONE value from
 * the frame (the asks sheet's visibility fold and footer word bucket) must not
 * re-render for every overlap an interactive dismissal reports.
 *
 * Regression for the state before `useKeyboardFrameValue`: every frame event
 * notified useSyncExternalStore, and the whole 3k-line asks sheet re-rendered.
 */
const native = vi.hoisted(() => ({
	os: "ios",
	window: 844,
	listeners: new Map<string, (event: unknown) => void>(),
}));
vi.mock("react-native", () => ({
	Platform: {
		get OS() {
			return native.os;
		},
	},
	Dimensions: { get: () => ({ width: 390, height: native.window }) },
	Keyboard: {
		addListener: (name: string, listener: (event: unknown) => void) => {
			native.listeners.set(name, listener);
			return { remove: () => native.listeners.delete(name) };
		},
		isVisible: () => false,
		metrics: () => undefined,
	},
}));

const { useKeyboardFrameValue } = await import("./keyboard-frame");

const event = (screenY: number, height: number) => ({
	duration: 250,
	endCoordinates: { screenX: 0, screenY, width: 390, height },
});
const show = (overlap: number) =>
	native.listeners.get("keyboardWillChangeFrame")?.(
		event(844 - overlap, overlap),
	);
const hide = () => native.listeners.get("keyboardDidHide")?.({});

let dom: DomShim;
let root: ReturnType<typeof createRoot>;
let renders = 0;

beforeEach(() => {
	renders = 0;
	native.listeners.clear();
	dom = installDomShim();
	root = createRoot(dom.container as Element);
});
afterEach(async () => {
	await act(async () => root.unmount());
	dom.dispose();
});

describe("useKeyboardFrameValue", () => {
	it("re-renders only when the selected value changes, not on every overlap frame", async () => {
		function Visible() {
			renders += 1;
			useKeyboardFrameValue((frame) => frame.visible, []);
			return null;
		}
		await act(async () => root.render(createElement(Visible)));
		const mounted = renders;
		await act(async () => show(336));
		expect(renders).toBe(mounted + 1); // hidden -> visible
		/* An interactive dismissal: visible stays true while the overlap travels. */
		for (const overlap of [300, 240, 180, 120, 60, 0]) {
			await act(async () => show(overlap));
		}
		expect(renders).toBe(mounted + 1);
		await act(async () => hide());
		expect(renders).toBe(mounted + 2);
	});

	it("compares the SELECTED value: a threshold bucket survives the frames inside it", async () => {
		function Bucket() {
			renders += 1;
			useKeyboardFrameValue((frame) => frame.overlap >= 200, []);
			return null;
		}
		await act(async () => root.render(createElement(Bucket)));
		await act(async () => show(336));
		const atStart = renders;
		await act(async () => show(300));
		await act(async () => show(220));
		expect(renders).toBe(atStart);
		await act(async () => show(180)); // crosses the threshold
		expect(renders).toBe(atStart + 1);
		await act(async () => show(120));
		expect(renders).toBe(atStart + 1);
	});

	it("recomputes when the selector's own inputs (deps) change", async () => {
		function Threshold({ threshold }: { threshold: number }) {
			renders += 1;
			useKeyboardFrameValue((frame) => frame.overlap >= threshold, [threshold]);
			return null;
		}
		await act(async () =>
			root.render(createElement(Threshold, { threshold: 300 })),
		);
		await act(async () => show(250));
		const before = renders;
		await act(async () =>
			root.render(createElement(Threshold, { threshold: 200 })),
		);
		expect(renders).toBeGreaterThan(before);
	});
});
