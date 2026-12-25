import { describe, expect, it, vi } from "vitest";
import {
	sheetKeyboardLift,
	sheetKeyboardMotionHandlers,
	sheetKeyboardRoom,
	sheetResizableBodyHeight,
} from "./sheet-keyboard";

/** TestFlight 1295: the arithmetic `Sheet` uses to sit on the keyboard. */
describe("sheetKeyboardLift", () => {
	it("is the overlap when the host was not resized (iOS Modal, Android edge-to-edge)", () => {
		expect(
			sheetKeyboardLift({ overlap: 336, columnHeight: 844, windowHeight: 844 }),
		).toBe(336);
	});

	it("is the overlap before the column is measured", () => {
		expect(
			sheetKeyboardLift({ overlap: 336, columnHeight: 0, windowHeight: 844 }),
		).toBe(336);
	});

	it("is 0 when the host already resized by the keyboard (no double lift)", () => {
		expect(
			sheetKeyboardLift({ overlap: 336, columnHeight: 508, windowHeight: 844 }),
		).toBe(0);
	});

	it("ignores a bar-sized difference between column and window", () => {
		expect(
			sheetKeyboardLift({ overlap: 336, columnHeight: 820, windowHeight: 844 }),
		).toBe(336);
	});

	it("is 0 with no keyboard", () => {
		expect(
			sheetKeyboardLift({ overlap: 0, columnHeight: 844, windowHeight: 844 }),
		).toBe(0);
	});
});

describe("sheetKeyboardRoom", () => {
	it("is the space between the safe top and the keyboard top", () => {
		expect(sheetKeyboardRoom({ capHeight: 844, lift: 336, safeTop: 47 })).toBe(
			461,
		);
	});

	it("never goes negative", () => {
		expect(sheetKeyboardRoom({ capHeight: 300, lift: 336, safeTop: 47 })).toBe(
			0,
		);
	});
});

describe("sheetResizableBodyHeight", () => {
	const base = {
		capHeight: 844,
		columnHeight: 844,
		windowHeight: 844,
		safeTop: 47,
		chrome: 64,
		restingBodyHeight: 442,
	};
	it("rests at Medium/Large with the keyboard down and caps to keyboard room when up", () => {
		expect(sheetResizableBodyHeight({ ...base, overlap: 0 })).toBe(442);
		// lift 336 → room = 844 − 336 − 47 = 461 → minus chrome 64 = 397 (< 442).
		expect(sheetResizableBodyHeight({ ...base, overlap: 336 })).toBe(397);
	});

	it("never exceeds restingBodyHeight on a small keyboard and never goes negative", () => {
		expect(sheetResizableBodyHeight({ ...base, overlap: 100 })).toBe(442);
		// A window of 300 pt (not resized) with a 400 pt keyboard leaves no room.
		expect(
			sheetResizableBodyHeight({
				...base,
				capHeight: 300,
				columnHeight: 300,
				windowHeight: 300,
				overlap: 400,
			}),
		).toBe(0);
	});
});

describe("sheetKeyboardMotionHandlers", () => {
	const setup = (over: { resizable?: boolean; closing?: boolean } = {}) => {
		const overlapSV = { value: 0 };
		const motionActiveSV = { value: false };
		const interactiveSV = { value: false };
		const keyboardUp = { value: false };
		const resizeBody = { value: 442 };
		const resizeDragging = { value: false };
		const resizableSV = { value: over.resizable ?? false };
		const closingSV = { value: over.closing ?? false };
		const cancelAnimation = vi.fn();
		const setKeyboardShown = vi.fn();
		// Synchronous runOnJS stand-in, as the Node reanimated mock does.
		const runOnJS = <A extends unknown[]>(fn: (...args: A) => void) => fn;
		const handlers = sheetKeyboardMotionHandlers({
			overlapSV,
			motionActiveSV,
			interactiveSV,
			keyboardUp,
			resizeBody,
			resizeDragging,
			resizableSV,
			closingSV,
			columnHeightSV: { value: 844 },
			windowHeightSV: { value: 844 },
			capHeightSV: { value: 844 },
			safeTopSV: { value: 47 },
			chromeSV: { value: 64 },
			restingBodyHeightSV: { value: 442 },
			cancelAnimation,
			runOnJS,
			setKeyboardShown,
		});
		return {
			handlers,
			overlapSV,
			motionActiveSV,
			interactiveSV,
			keyboardUp,
			resizeBody,
			resizeDragging,
			closingSV,
			cancelAnimation,
			setKeyboardShown,
		};
	};

	it("onStart cancels tweens and marks motion without assigning destination height", () => {
		const s = setup();
		s.handlers.onStart({ height: 336 });
		expect(s.overlapSV.value).toBe(0);
		expect(s.motionActiveSV.value).toBe(true);
		expect(s.interactiveSV.value).toBe(false);
		expect(s.cancelAnimation).toHaveBeenCalledWith(s.overlapSV);
		expect(s.setKeyboardShown).not.toHaveBeenCalled();
	});

	it("onMove rides the overlap, clamps bad heights and notifies shown only on flips", () => {
		const s = setup();
		s.handlers.onMove({ height: 120 });
		expect(s.overlapSV.value).toBe(120);
		s.handlers.onMove({ height: 240 });
		expect(s.overlapSV.value).toBe(240);
		expect(s.setKeyboardShown).toHaveBeenCalledTimes(1);
		expect(s.setKeyboardShown).toHaveBeenLastCalledWith(true);
		// Negative or non-finite never pulls the sheet down.
		s.handlers.onMove({ height: -4 });
		expect(s.overlapSV.value).toBe(0);
		expect(s.keyboardUp.value).toBe(false);
		expect(s.setKeyboardShown).toHaveBeenCalledTimes(2);
		expect(s.setKeyboardShown).toHaveBeenLastCalledWith(false);
		s.handlers.onMove({ height: Number.NaN });
		expect(s.overlapSV.value).toBe(0);
	});

	it("onInteractive cancels only on its first frame and onEnd settles flags and height", () => {
		const s = setup();
		s.handlers.onInteractive({ height: 300 });
		s.handlers.onInteractive({ height: 260 });
		expect(s.cancelAnimation).toHaveBeenCalledTimes(1);
		expect(s.interactiveSV.value).toBe(true);
		expect(s.motionActiveSV.value).toBe(true);
		expect(s.overlapSV.value).toBe(260);
		s.handlers.onEnd({ height: 0 });
		expect(s.interactiveSV.value).toBe(false);
		expect(s.motionActiveSV.value).toBe(false);
		expect(s.overlapSV.value).toBe(0);
		expect(s.setKeyboardShown).toHaveBeenLastCalledWith(false);
	});

	it("drives resizable body in lockstep on keyboard frames without animations and respects drag/closing", () => {
		const s = setup({ resizable: true });
		s.handlers.onMove({ height: 336 });
		expect(s.resizeBody.value).toBe(397);
		s.handlers.onMove({ height: 0 });
		expect(s.resizeBody.value).toBe(442);
		// Mid-resize-drag the finger owns body height (lift still tracks overlap).
		s.resizeDragging.value = true;
		s.handlers.onMove({ height: 336 });
		expect(s.resizeBody.value).toBe(442);
		s.resizeDragging.value = false;
		// Closing freezes both lift and body height at their pre-close values.
		s.handlers.onMove({ height: 400 });
		const frozenOverlap = s.overlapSV.value;
		const frozenBody = s.resizeBody.value;
		expect(frozenOverlap).toBe(400);
		expect(frozenBody).toBe(333);
		s.closingSV.value = true;
		s.handlers.onMove({ height: 336 });
		s.handlers.onEnd({ height: 0 });
		expect(s.overlapSV.value).toBe(frozenOverlap);
		expect(s.resizeBody.value).toBe(frozenBody);
	});
});
