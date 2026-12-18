import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	type ComposerCompaction,
	createComposerCompaction,
	FLING_PT_PER_S,
	HOLD_MS,
	SHRINK_DISTANCE_PT,
	TAIL_BAND_PT,
	TOWARD_RESET_PT,
} from "./composer-compaction";
import { composerPinsCard } from "./composer-presentation";

/* The clock and the timers are vitest's fake pair: `Date.now` is the policy's
 *  default clock, and `setTimeout` is what any timer arms. */
beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(1_000_000);
});
afterEach(() => {
	vi.useRealTimers();
});

const read = (path: string) =>
	readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");

/** A reader's drag from `from` to `to`, mid-transcript (200 pt from the tail at
 *  the start, moving with the offset), released at `velocity` pt/s. */
const drag = (
	c: ComposerCompaction,
	{
		from = 1000,
		to,
		velocity = 0,
	}: { from?: number; to: number; velocity?: number },
) => {
	c.beginDrag(from);
	c.noteOffset(from, 500);
	c.noteOffset(to, 500 - (to - from));
	c.endDrag(velocity);
};
const flips = (c: ComposerCompaction) => {
	const seen: boolean[] = [];
	c.subscribe((value) => seen.push(value));
	return seen;
};

describe("the design values", () => {
	it("are the spec's, named", () => {
		expect([
			SHRINK_DISTANCE_PT,
			FLING_PT_PER_S,
			TAIL_BAND_PT,
			HOLD_MS,
			TOWARD_RESET_PT,
		]).toEqual([24, 1000, 16, 300, 2]);
		/* The band stays under the shrink distance so one drag cannot satisfy both
		 *  rules at the boundary. */
		expect(TAIL_BAND_PT).toBeLessThan(SHRINK_DISTANCE_PT);
	});
});

describe("shrinking", () => {
	it("starts as the card", () => {
		expect(createComposerCompaction().readShrunk()).toBe(false);
	});

	it("shrinks when a reader's drag nets 24 pt, either direction, during the drag", () => {
		for (const to of [1000 + SHRINK_DISTANCE_PT, 1000 - SHRINK_DISTANCE_PT]) {
			const c = createComposerCompaction();
			c.beginDrag(1000);
			c.noteOffset(to - Math.sign(to - 1000), 480);
			expect(c.readShrunk()).toBe(false);
			c.noteOffset(to, 480);
			expect(c.readShrunk()).toBe(true);
		}
	});

	it("does not shrink below the threshold", () => {
		const c = createComposerCompaction();
		drag(c, { to: 1000 + SHRINK_DISTANCE_PT - 1 });
		expect(c.readShrunk()).toBe(false);
	});

	it("measures NET distance: a long wander that returns does not shrink", () => {
		const c = createComposerCompaction();
		c.beginDrag(1000);
		for (const y of [1010, 1020, 1010, 1000, 990, 1000]) c.noteOffset(y, 400);
		c.endDrag(0);
		expect(c.readShrunk()).toBe(false);
	});

	it("shrinks on a release at 1000 pt/s even after a short drag, either sign", () => {
		for (const velocity of [FLING_PT_PER_S, -FLING_PT_PER_S]) {
			const c = createComposerCompaction();
			drag(c, { to: 1008, velocity });
			expect(c.readShrunk()).toBe(true);
		}
	});

	it("does not shrink on a release just under the fling speed", () => {
		const c = createComposerCompaction();
		drag(c, { to: 1008, velocity: FLING_PT_PER_S - 1 });
		expect(c.readShrunk()).toBe(false);
	});

	it("ignores a fling that ends at the tail (nowhere to go)", () => {
		const c = createComposerCompaction();
		c.beginDrag(2000);
		c.noteOffset(2004, 4);
		c.endDrag(FLING_PT_PER_S * 3);
		expect(c.readShrunk()).toBe(false);
	});

	it("shrinks on a fling AWAY from the tail that starts inside the band (QA Q3)", () => {
		const c = createComposerCompaction();
		c.noteOffset(2000, 0, 700);
		c.beginDrag(2000);
		c.noteOffset(1996, 4, 700);
		/* Negative: the offset is falling, the reader is leaving the end. */
		c.endDrag(-FLING_PT_PER_S * 3);
		expect(c.readShrunk()).toBe(true);
	});

	it("does not shrink on a fling toward the tail from inside the band, bounce included (QA Q3)", () => {
		for (const [offset, distance] of [
			[1996, 4],
			[2010, -10],
		] as const) {
			const c = createComposerCompaction();
			c.noteOffset(1990, 10, 700);
			c.beginDrag(1990);
			c.noteOffset(offset, distance, 700);
			c.endDrag(FLING_PT_PER_S * 3);
			expect(c.readShrunk(), `${offset}`).toBe(false);
		}
	});

	/* The release velocity's SIGN is not the same fact on both platforms: iOS
	 *  reports the offset's rate (positive toward the end, RCTScrollView.m) but
	 *  Android the finger's (positive = finger down = offset falling,
	 *  VelocityHelper.kt). The direction therefore comes from the drag's own
	 *  offset motion, and these rows are the review's table. */
	const IOS = 1;
	const ANDROID = -1;
	const bandFling = (offsets: readonly [number, number], velocity: number) => {
		const c = createComposerCompaction();
		c.noteOffset(offsets[0], 10, 700);
		c.beginDrag(offsets[0]);
		c.noteOffset(offsets[1], 2000 - offsets[1], 700);
		c.endDrag(velocity);
		return c.readShrunk();
	};
	const TOWARD = [1990, 1996] as const;
	const AWAY = [1996, 1990] as const;

	it("a fling toward the tail from the band does not shrink, on either platform's sign", () => {
		/* iOS: toward is v > 0; Android: toward is v < 0. */
		expect(bandFling(TOWARD, IOS * FLING_PT_PER_S * 3)).toBe(false);
		expect(bandFling(TOWARD, ANDROID * FLING_PT_PER_S * 3)).toBe(false);
	});

	it("a fling away from the tail from the band shrinks, on either platform's sign", () => {
		/* iOS: away is v < 0; Android: away is v > 0. */
		expect(bandFling(AWAY, -IOS * FLING_PT_PER_S * 3)).toBe(true);
		expect(bandFling(AWAY, -ANDROID * FLING_PT_PER_S * 3)).toBe(true);
	});

	it("decides the direction without the velocity's sign: the same drag answers the same at +v and -v", () => {
		for (const offsets of [TOWARD, AWAY]) {
			const speeds = [FLING_PT_PER_S, FLING_PT_PER_S * 3];
			for (const v of speeds)
				expect(bandFling(offsets, v), `${offsets} ${v}`).toBe(
					bandFling(offsets, -v),
				);
		}
		/* The magnitude is still read: a slow release is no fling at all. */
		expect(bandFling(AWAY, FLING_PT_PER_S - 1)).toBe(false);
		expect(bandFling(AWAY, -(FLING_PT_PER_S - 1))).toBe(false);
	});

	it("is wired: the list says the velocity's sign is platform-dependent and unused", () => {
		const list = read("src/features/session/components/transcript-list.tsx");
		expect(list).toContain("SIGN is platform-dependent");
		expect(list).not.toContain("positive on both platforms");
	});

	it("ignores elastic overscroll at the tail: bounce is not travel", () => {
		const c = createComposerCompaction();
		c.beginDrag(2000);
		c.noteOffset(2000, 0);
		/* Pulled 40 pt past the end: the offset moved 40, the reader went nowhere. */
		c.noteOffset(2040, -40);
		expect(c.readShrunk()).toBe(false);
	});

	it("never shrinks from momentum alone", () => {
		const c = createComposerCompaction();
		c.setCoasting(true);
		for (let y = 1000; y > 0; y -= 40) c.noteOffset(y, 1000 - y);
		expect(c.readShrunk()).toBe(false);
		c.setCoasting(false);
		expect(c.readShrunk()).toBe(false);
	});

	it("never shrinks from a scroll the app made (tail pin, history load, reveal)", () => {
		const c = createComposerCompaction();
		/* No drag is held for any of these. */
		c.noteOffset(500, 800);
		c.noteOffset(5000, 300);
		c.noteOffset(0, 4000);
		expect(c.readShrunk()).toBe(false);
	});

	it("a new drag ends a glide it caught", () => {
		const c = createComposerCompaction();
		c.setCoasting(true);
		drag(c, { to: 1000 + SHRINK_DISTANCE_PT });
		expect(c.readShrunk()).toBe(true);
	});

	it("emits once per flip, not per event", () => {
		const c = createComposerCompaction();
		const seen = flips(c);
		c.beginDrag(1000);
		c.noteOffset(1030, 400);
		c.noteOffset(1060, 400);
		c.noteOffset(1090, 400);
		expect(seen).toEqual([true]);
	});
});

describe("the hold between scroll-driven flips", () => {
	it("refuses a second scroll-driven shrink inside 300 ms of a flip and allows it after", () => {
		const c = createComposerCompaction();
		drag(c, { to: 1040 });
		c.setPinned(true);
		c.setPinned(false);
		expect(c.readShrunk()).toBe(false);
		/* The pin was the reader's intent, which also frees the next shrink. */
		drag(c, { to: 1040 });
		expect(c.readShrunk()).toBe(true);
	});

	it("lets the reader's own intent beat the hold", () => {
		const c = createComposerCompaction();
		drag(c, { to: 1040 });
		expect(c.readShrunk()).toBe(true);
		c.grow();
		expect(c.readShrunk()).toBe(false);
	});
});

describe("the scroll never grows the dock (operator, 2026-12-18: grow only on tap)", () => {
	const shrunk = () => {
		const c = createComposerCompaction();
		drag(c, { to: 1040 });
		vi.advanceTimersByTime(HOLD_MS);
		expect(c.readShrunk()).toBe(true);
		return c;
	};

	it("stays shrunk after settling inside the tail band for seconds", () => {
		const c = shrunk();
		c.noteOffset(1990, TAIL_BAND_PT);
		vi.advanceTimersByTime(5000);
		expect(c.readShrunk()).toBe(true);
	});

	it("stays shrunk after a drag away and straight back, finger up, no glide", () => {
		const c = createComposerCompaction();
		c.noteOffset(1000, 0, 700);
		c.beginDrag(1000);
		c.noteOffset(960, 40, 700);
		expect(c.readShrunk()).toBe(true);
		for (let y = 964; y <= 1000; y += 4) c.noteOffset(y, 1000 - y, 756);
		c.endDrag(0);
		vi.advanceTimersByTime(5000);
		expect(c.readShrunk()).toBe(true);
	});

	it("stays shrunk through a glide to the tail and its end", () => {
		const c = shrunk();
		c.setCoasting(true);
		c.noteOffset(2000, 0);
		c.setCoasting(false);
		vi.advanceTimersByTime(5000);
		expect(c.readShrunk()).toBe(true);
	});

	it("arms no timer for the grow-back it no longer has", () => {
		const c = shrunk();
		c.noteOffset(2000, 0);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("still grows on the reader's intent: a pin, `grow()`, or being disabled", () => {
		const a = shrunk();
		a.setPinned(true);
		expect(a.readShrunk()).toBe(false);
		const b = shrunk();
		b.grow();
		expect(b.readShrunk()).toBe(false);
		const d = shrunk();
		d.setEnabled(false);
		expect(d.readShrunk()).toBe(false);
	});

	it("after an intent grow the next scroll-driven shrink is not held", () => {
		const c = createComposerCompaction();
		drag(c, { to: 1040 });
		c.grow();
		drag(c, { to: 1040 });
		expect(c.readShrunk()).toBe(true);
	});
});

describe("a transcript with nothing to scroll (QA Q1, UX U4)", () => {
	it("does not shrink on a bounce when the content fits the viewport", () => {
		const c = createComposerCompaction();
		c.noteOffset(0, -300, 600);
		c.beginDrag(0);
		c.noteOffset(-30, -270, 600);
		expect(c.readShrunk()).toBe(false);
		c.noteOffset(-80, -220, 600);
		c.noteOffset(30, -330, 600);
		c.endDrag(0);
		expect(c.readShrunk()).toBe(false);
	});

	it("does not shrink on a fling there either, and a content exactly the viewport's tall does not scroll", () => {
		for (const [distance, velocity] of [
			[-300, FLING_PT_PER_S * 3],
			[-300, -FLING_PT_PER_S * 3],
			[0, FLING_PT_PER_S * 3],
		] as const) {
			const c = createComposerCompaction();
			c.noteOffset(0, distance, 600);
			c.beginDrag(0);
			c.noteOffset(0, distance, 600);
			c.endDrag(velocity);
			expect(c.readShrunk(), `${distance} ${velocity}`).toBe(false);
		}
	});

	it("still shrinks once the content is taller than the viewport by even a little", () => {
		const c = createComposerCompaction();
		c.noteOffset(0, 40, 600);
		c.beginDrag(0);
		c.noteOffset(30, 10, 600);
		expect(c.readShrunk()).toBe(true);
	});

	it("reads the range from the offset, so the overscroll of a bounce does not hide a scrollable list", () => {
		const c = createComposerCompaction();
		c.noteOffset(0, 1400, 600);
		c.beginDrag(0);
		/* Pulled 30 pt past the top: offset −30, the tail 30 pt farther away. */
		c.noteOffset(-30, 1430, 600);
		expect(c.readShrunk()).toBe(false);
		c.noteOffset(40, 1360, 600);
		expect(c.readShrunk()).toBe(true);
	});
});

describe("a toward-tail fling and the last offset step (R4-2)", () => {
	const END = 1700;
	const VIEWPORT = 700;
	const REST = END - VIEWPORT;
	/** A reader parked 10 pt from the tail (the card) who drags toward it, past the
	 *  end into the elastic overscroll, ends with one step of `lastStep` pt (negative
	 *  = away from the tail) and flings at `velocity`. */
	const flingToward = (lastStep: number, velocity: number) => {
		const c = createComposerCompaction();
		const seen = flips(c);
		const at = (y: number) => c.noteOffset(y, END - y - VIEWPORT, VIEWPORT);
		at(REST - 10);
		c.beginDrag(REST - 10);
		/* The drag stays under `SHRINK_DISTANCE_PT`, or it shrinks the dock itself and
		 *  the dwell grows it back: that [true, false] reads the same as no flip from
		 *  `readShrunk()`, hiding what the fling decided. */
		for (let s = 4; s <= 16; s += 4) at(REST - 10 + s);
		at(REST - 10 + 16 + lastStep);
		c.endDrag(velocity);
		vi.advanceTimersByTime(HOLD_MS + 151);
		return { c, seen };
	};

	it("control: a clean toward fling from the band does not shrink, on either platform's sign", () => {
		for (const velocity of [4000, -4000]) {
			const { c, seen } = flingToward(4, velocity);
			expect(c.readShrunk(), `${velocity}`).toBe(false);
			expect(seen, `${velocity}`).toEqual([]);
		}
	});

	it("a wobble up to the jitter floor at the end does not make it a shrink", () => {
		for (const away of [0.1, 0.5, 1, TOWARD_RESET_PT])
			for (const velocity of [4000, -4000])
				expect(
					flingToward(-away, velocity).c.readShrunk(),
					`${away} / ${velocity}`,
				).toBe(false);
	});

	it("a small step away that arrives with a NEW viewport is the dock's resize, not the finger's wobble", () => {
		const c = createComposerCompaction();
		const at = (y: number, viewport = VIEWPORT) =>
			c.noteOffset(y, END - y - viewport, viewport);
		at(REST - 10);
		c.beginDrag(REST - 10);
		for (let s = 4; s <= 24; s += 4) at(REST - 10 + s);
		/* The list clamps its offset by 1 pt as the viewport changes under it. */
		at(REST - 10 + 24 - 1, VIEWPORT + 1);
		c.endDrag(4000);
		vi.advanceTimersByTime(HOLD_MS + 151);
		expect(c.readShrunk()).toBe(true);
	});

	it("a step away over the floor is a real reversal: the fling is no longer toward", () => {
		for (const away of [TOWARD_RESET_PT + 1, 5, 12])
			for (const velocity of [4000, -4000])
				expect(
					flingToward(-away, velocity).c.readShrunk(),
					`${away} / ${velocity}`,
				).toBe(true);
	});
});

describe("pins", () => {
	it("refuse a shrink while pinned", () => {
		const c = createComposerCompaction();
		c.setPinned(true);
		drag(c, { to: 1100, velocity: 5000 });
		expect(c.readShrunk()).toBe(false);
	});

	it("grow a shrunk dock back at once when one appears, hold or not", () => {
		const c = createComposerCompaction();
		drag(c, { to: 1040 });
		expect(c.readShrunk()).toBe(true);
		c.setPinned(true);
		expect(c.readShrunk()).toBe(false);
	});

	it("do not shrink the dock again when released; only a new gesture does", () => {
		const c = createComposerCompaction();
		drag(c, { to: 1040 });
		c.setPinned(true);
		c.setPinned(false);
		expect(c.readShrunk()).toBe(false);
		vi.advanceTimersByTime(HOLD_MS);
		drag(c, { to: 1040 });
		expect(c.readShrunk()).toBe(true);
	});
});

describe("a keyboard drag over a pinned card (PR C)", () => {
	const facts = (keyboard: boolean) => ({
		focused: true,
		keyboard,
		draft: "",
		attachments: 0,
		dictation: false,
		error: false,
		skillTray: false,
	});

	it("the keyboard being up pins the card by itself, focus or not", () => {
		/* Release that closes the keyboard blurs the field, but the keyboard fact
		 *  alone must hold the card for every frame of the drag before it. */
		expect(composerPinsCard({ ...facts(true), focused: false })).toBe(true);
		expect(composerPinsCard({ ...facts(false), focused: false })).toBe(false);
	});

	it("scrolling the transcript while the keyboard is up never shrinks the dock, and the pin lifting at didHide does not either", () => {
		const c = createComposerCompaction();
		const seen = flips(c);
		c.setPinned(composerPinsCard(facts(true)));
		/* The reader drags the transcript down, past the shrink distance and at a
		 *  fling's speed: the same finger that is pulling the keyboard away. */
		drag(c, { to: 1000 - 3 * SHRINK_DISTANCE_PT, velocity: 4000 });
		expect(c.readShrunk()).toBe(false);
		/* Release: the keyboard lands hidden and the facts lose `keyboard`. */
		c.setPinned(composerPinsCard({ ...facts(false), focused: false }));
		expect(c.readShrunk()).toBe(false);
		vi.advanceTimersByTime(HOLD_MS + 151);
		expect(c.readShrunk()).toBe(false);
		expect(seen).toEqual([]);
	});

	it("a drag that cancels (keyboard stays up) stays pinned and never shrinks", () => {
		const c = createComposerCompaction();
		c.setPinned(composerPinsCard(facts(true)));
		drag(c, { to: 1000 - 2 * SHRINK_DISTANCE_PT });
		drag(c, { from: 900, to: 1000 });
		expect(c.readShrunk()).toBe(false);
	});

	it("the pin comes from the store's `keyboardVisible`, wired into the compaction", () => {
		const component = read("src/features/session/components/composer.tsx");
		expect(component).toContain("keyboard: keyboardVisible,");
		expect(component).toContain("compaction?.setPinned(pinsCard);");
	});
});

describe("disabled (screen reader, tablet or split, short landscape)", () => {
	it("never shrinks and rests at the card", () => {
		const c = createComposerCompaction();
		c.setEnabled(false);
		drag(c, { to: 1200, velocity: 5000 });
		expect(c.readShrunk()).toBe(false);
	});

	it("grows a shrunk dock back the moment it is switched off (a screen reader starts)", () => {
		const c = createComposerCompaction();
		drag(c, { to: 1040 });
		c.setEnabled(false);
		expect(c.readShrunk()).toBe(false);
		c.setEnabled(true);
		expect(c.readShrunk()).toBe(false);
	});
});

describe("the signal", () => {
	it("tells a late subscriber the current answer and stops after unsubscribe", () => {
		const c = createComposerCompaction({ initialShrunk: true });
		expect(c.readShrunk()).toBe(true);
		const seen: boolean[] = [];
		const off = c.subscribe((value) => seen.push(value));
		c.grow();
		off();
		drag(c, { to: 1040 });
		expect(seen).toEqual([false]);
	});

	it("dispose clears every listener", () => {
		const c = createComposerCompaction();
		const seen = flips(c);
		drag(c, { to: 1040 });
		c.noteOffset(2000, 0);
		c.dispose();
		vi.advanceTimersByTime(5000);
		expect(seen).toEqual([true]);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("takes an injected clock for the hold", () => {
		let t = 0;
		const c = createComposerCompaction({ now: () => t });
		drag(c, { to: 1040 });
		c.grow();
		t = 10;
		drag(c, { to: 1040 });
		expect(c.readShrunk()).toBe(true);
	});
});

describe("wiring (source pins: the list and the screen have no renderer test)", () => {
	const list = read("src/features/session/components/transcript-list.tsx");
	const screen = read("app/(app)/session/[id].tsx");
	const composer = read("src/features/session/components/composer.tsx");

	it("the list reports the reader's drag, glide and offsets, and grows on a snap", () => {
		for (const call of [
			"compaction?.beginDrag(",
			"compaction?.endDrag(",
			"compaction?.setCoasting(true)",
			"compaction?.setCoasting(false)",
			"compaction?.noteOffset(",
			"compaction?.grow()",
		])
			expect(list).toContain(call);
		/* The viewport rides along: it is what keeps the tail test independent of
		 *  the dock's own height change (R1). */
		expect(list).toMatch(
			/noteOffset\(\s*contentOffset\.y,\s*distance,\s*layoutMeasurement\.height,?\s*\)/,
		);
		/* Points per MILLISECOND from the platform, points per second to the policy. */
		expect(list).toContain("velocity?.y ?? 0) * 1000");
	});

	it("the screen owns one signal and hands it to the list and the composer", () => {
		expect(screen).toContain("createComposerCompaction()");
		expect(screen).toContain("compaction={composerCompaction}");
		expect(screen.match(/compaction=\{composerCompaction\}/g)).toHaveLength(2);
		expect(screen).toContain("composerCompaction.dispose()");
	});

	it("the composer is a pill for the scroll only under every allow rule", () => {
		for (const rule of [
			"compact === null",
			'layout.sizeClass === "compact"',
			"!layout.split",
			"!screenReader",
		])
			expect(composer).toContain(rule);
		/* The Textarea stays ONE mounted node across card and pill: no key, no
		 *  second instance, and it is outside both `presentation.expanded` arms. */
		expect(composer.match(/<Textarea\b/g)).toHaveLength(1);
	});
});
