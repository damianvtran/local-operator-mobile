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
		// Synchronous runOnJS stand-in, as the Node reanimated mock does, with a
		// separate spy so the generic call signature is preserved unwrapped.
		const runOnJSSpy = vi.fn();
		const runOnJS = <A extends unknown[]>(fn: (...args: A) => void) => {
			runOnJSSpy(fn);
			return fn;
		};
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
			runOnJS: runOnJSSpy,
		};
	};

	const trackedValues = (s: ReturnType<typeof setup>) => ({
		overlap: s.overlapSV.value,
		motionActive: s.motionActiveSV.value,
		interactive: s.interactiveSV.value,
		keyboardUp: s.keyboardUp.value,
		resizeBody: s.resizeBody.value,
	});

	const fireAllKeyboardEvents = (s: ReturnType<typeof setup>) => [
		() => s.handlers.onStart({ height: 320 }),
		() => s.handlers.onMove({ height: 200 }),
		() => s.handlers.onInteractive({ height: 180 }),
		() => s.handlers.onEnd({ height: 0 }),
	];

	it("onStart cancels tweens and marks motion without assigning destination height", () => {
		const s = setup();
		s.handlers.onStart({ height: 336 });
		expect(s.overlapSV.value).toBe(0);
		expect(s.motionActiveSV.value).toBe(true);
		expect(s.interactiveSV.value).toBe(false);
		expect(s.cancelAnimation).toHaveBeenCalledTimes(1);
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

	/* `Sheet` mounts `<Sheet visible={false}>` (and `ComputerSwitcherProvider`
	 * mounts a closed `Sheet`) on every route. UI-thread keyboard frames still
	 * fire for those closed sheets when ANY input focuses, so a closed or exiting
	 * sheet must ignore all four events without touching shared values or calling
	 * UI-thread functions (`cancelAnimation`) or `runOnJS`. */
	it("ignores every keyboard event while closed (closingSV starts true)", () => {
		for (const initialFlags of [
			{ interactive: true, motionActive: false, keyboardUp: true },
			{ interactive: false, motionActive: true, keyboardUp: false },
		]) {
			const s = setup({ resizable: true, closing: true });
			// Seed non-default values so a write to the usual "idle" value is caught too.
			s.overlapSV.value = 96;
			s.interactiveSV.value = initialFlags.interactive;
			s.motionActiveSV.value = initialFlags.motionActive;
			s.keyboardUp.value = initialFlags.keyboardUp;
			s.resizeBody.value = 333;
			const before = trackedValues(s);

			for (const fire of fireAllKeyboardEvents(s)) {
				fire();
				expect(trackedValues(s)).toEqual(before);
			}
			expect(s.cancelAnimation).not.toHaveBeenCalled();
			expect(s.setKeyboardShown).not.toHaveBeenCalled();
			expect(s.runOnJS).not.toHaveBeenCalled();
		}
	});

	it("ignores every keyboard event once closing starts (closingSV flips to true mid-motion)", () => {
		const s = setup({ resizable: true, closing: false });
		// Open motion first: events are live until the close edge.
		s.handlers.onStart({ height: 320 });
		s.handlers.onMove({ height: 200 });
		s.handlers.onInteractive({ height: 210 });
		expect(s.overlapSV.value).toBe(210);

		for (const flags of [
			{ interactive: true, motionActive: true },
			{ interactive: false, motionActive: false },
		]) {
			// Close edge (`useLayoutEffect` sets closingSV on visible → false).
			s.closingSV.value = true;
			s.interactiveSV.value = flags.interactive;
			s.motionActiveSV.value = flags.motionActive;
			const frozen = trackedValues(s);
			s.cancelAnimation.mockClear();
			s.setKeyboardShown.mockClear();
			s.runOnJS.mockClear();

			for (const fire of fireAllKeyboardEvents(s)) {
				fire();
				expect(trackedValues(s)).toEqual(frozen);
			}
			expect(s.cancelAnimation).not.toHaveBeenCalled();
			expect(s.setKeyboardShown).not.toHaveBeenCalled();
			expect(s.runOnJS).not.toHaveBeenCalled();
		}
	});
});
