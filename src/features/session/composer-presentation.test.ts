import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PALETTE } from "@/ui/tokens.gen";
import {
	COMPOSER_CARD_MARGIN,
	COMPOSER_CONTROLS_GAP,
	COMPOSER_FIELD_BOX,
	COMPOSER_GLASS_LAYER_RADIUS,
	COMPOSER_MORPH_EASING,
	COMPOSER_MORPH_MS,
	COMPOSER_PILL_MARGIN,
	COMPOSER_REST_PAD,
	COMPOSER_REST_ROW,
	collapsedContentCeiling,
	composerFieldPlaceholder,
	composerFieldRowAlign,
	composerPaintedHeight,
	composerPillRow,
	composerPinsCard,
	composerPresentation,
	composerRestInsets,
	composerShellEnds,
	composerShellPadding,
	composerShellRadius,
	composerSlots,
	controlsTrailing,
	dictationPinsCard,
	dictationSlots,
	dockLift,
	dockMotionStyle,
	expandedContentFloor,
	fieldSelectionOverride,
	heldDockSize,
	keyboardOverlap,
	LANDED_WASH_MS,
	landedWashPlays,
	morphPillRadius,
	openOnlyForDictation,
	PILL_ELLIPSIS_CUE_PT,
	pillShowsEllipsis,
	pillShowsPlaceholder,
	SEED_FORM_SLACK_PT,
	seedFitsForm,
	seedFor,
	shrunkWhileHeld,
	slotFromEnd,
} from "./composer-presentation";

const read = (path: string) =>
	readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");

const empty = {
	focused: false,
	draft: "",
	attachments: 0,
	dictation: false,
	stop: false,
	error: false,
	keyboard: false,
	inset: 34,
	scale: 1,
};
describe("build389 uniform dock", () => {
	it("keeps home-indicator clearance outside the idle capsule", () => {
		expect(composerPresentation(empty)).toEqual({
			expanded: false,
			height: 56,
			radius: 28,
			gap: 42,
			side: 12,
		});
	});
	it("expands for each retained editing state, including whitespace", () => {
		for (const delta of [
			{ focused: true },
			{ draft: " " },
			{ attachments: 1 },
			{ dictation: true },
			{ stop: true },
			{ error: true },
		]) {
			expect(composerPresentation({ ...empty, ...delta })).toMatchObject({
				expanded: true,
				height: 112,
				radius: 24,
			});
		}
	});
	it("pays no second safe inset above the keyboard", () => {
		expect(composerPresentation({ ...empty, keyboard: true })).toMatchObject({
			gap: 8,
		});
		expect(keyboardOverlap(500, 500)).toBe(0);
		expect(keyboardOverlap(844, 500)).toBe(344);
	});
	it("grows idle capsule with text rather than clipping scaled targets", () => {
		const p = composerPresentation({ ...empty, scale: 2 });
		expect(p.height).toBeGreaterThan(56);
		expect(p.radius).toBe(p.height / 2);
	});

	/* PAINTED heights, not class names: the dock's own padding plus the field's
	 * painted box plus the expanded controls row and its gap must add up to the
	 * record's 56 / 112. A web `<textarea>` is content-box, which is how the
	 * first build measured 60 / 116 — the +4 came from the field's padding, so
	 * the arithmetic below is what the regression watches. */
	it("sums to the record's 56 and 112 from the parts the shell actually paints", () => {
		expect(COMPOSER_FIELD_BOX).toBe(44);
		const rest = composerShellPadding(false);
		const expanded = composerShellPadding(true);
		/* H5: one `space.1` step at rest, balanced against the 48 pt row. */
		expect(rest).toEqual({ top: COMPOSER_REST_PAD, bottom: COMPOSER_REST_PAD });
		expect(COMPOSER_REST_PAD % 4).toBe(0);
		expect(rest.top + COMPOSER_REST_ROW + rest.bottom).toBe(56);
		expect(expanded).toEqual({ top: 12, bottom: 8 });
		expect(composerPaintedHeight(false)).toBe(56);
		expect(composerPaintedHeight(true)).toBe(112);
		/* The web/Android floor is 48. The OPEN card follows it (120 there); the
		 *  resting pill no longer does — the 48 pt row is the resting ruler on every
		 *  platform, so the pill is 56 everywhere (H5). */
		expect(composerPaintedHeight(false, 48)).toBe(56);
		expect(composerPaintedHeight(true, 48)).toBe(120);
		expect(
			expanded.top +
				COMPOSER_FIELD_BOX +
				COMPOSER_CONTROLS_GAP +
				COMPOSER_FIELD_BOX +
				expanded.bottom,
		).toBe(112);
		// The shape follows the PAINTED pill on the floor it is given: 44 gives the
		// record's 56/28, and the 48 floor the composer actually paints on gives
		// 60/30 — reporting 28 over a 30 pt paint was a second source of truth
		// (round 7, R7-4). Both floors are asserted, so neither can drift alone.
		expect(composerPresentation({ ...empty, floor: 44 }).height).toBe(56);
		expect(composerPresentation({ ...empty, floor: 44 }).radius).toBe(28);
		expect(
			composerPresentation({ ...empty, focused: true, floor: 44 }).height,
		).toBe(112);
		expect(
			composerPresentation({ ...empty, focused: true, floor: 44 }).radius,
		).toBe(24);
		expect(composerPresentation({ ...empty, floor: 48 }).height).toBe(56);
		expect(composerPresentation({ ...empty, floor: 48 }).radius).toBe(28);
	});
});

describe("round 7 — the seed is a decision, not an expression", () => {
	it("seeds the collapsed end whenever the card is not expanded", () => {
		expect(seedFor(false, 60)).toEqual({ kind: "collapsed", total: 60 });
		expect(seedFor(true, 120)).toEqual({ kind: "expanded", total: 120 });
	});

	it("has no second condition that could skip a layout", () => {
		// The regression this replaces: a `!compactSingle` guard left short
		// landscape unmeasured while the seeded floor stayed in place.
		const source = read("src/features/session/components/composer.tsx");
		const call = source.slice(
			source.indexOf("const seed = seedFor("),
			source.indexOf("const seed = seedFor(") + 200,
		);
		expect(call).toContain("presentation.expanded");
		expect(call).not.toContain("compactSingle");
	});
});

describe("round 8 — one radius for the two edges the shell paints", () => {
	/* The shell's fill and the 1 px ring over it are concentric, so they read ONE
	 *  helper. Asserted as values at both floors rather than only as a grep,
	 *  because the defect a copy would cause is visible: a ring on its own curve
	 *  shows as a second corner outside the first. */
	it("travels from the padded pill to the expanded card, on both floors", () => {
		expect(composerShellRadius(0, 56)).toBe(28);
		expect(composerShellRadius(1, 56)).toBe(24);
		expect(composerShellRadius(0, 60)).toBe(30);
		expect(composerShellRadius(1, 60)).toBe(24);
	});

	it("is the same motion the radius already had, mid-flight included", () => {
		expect(composerShellRadius(0.5, 60)).toBe(27);
		/* Clamped past the ends, like the morph itself: progress is a shared value,
		 *  and a frame at 1.0001 must not paint a corner outside the box. */
		expect(composerShellRadius(2, 60)).toBe(24);
		expect(composerShellRadius(-1, 60)).toBe(30);
	});

	it("leaves the painted heights and the pill radius untouched", () => {
		expect(composerPaintedHeight(false)).toBe(56);
		expect(composerPaintedHeight(true)).toBe(112);
		expect(composerPaintedHeight(false, 48)).toBe(56);
		expect(composerPaintedHeight(true, 48)).toBe(120);
		expect(morphPillRadius(56)).toBe(28);
	});
});

/* Review R1: the resting row is 48 on every floor, so its alignment decides
 * where a 44 pt iOS control lands. Bottom alignment painted it 8 pt from the
 * shell's top and 4 pt from its bottom; centred, the slack splits evenly. */
describe("H5 resting row alignment, per platform floor", () => {
	const COMPOSER = read("src/features/session/components/composer.tsx");
	it("centres the resting row and keeps the open field row bottom-aligned", () => {
		expect(composerFieldRowAlign(false)).toBe("items-center");
		expect(composerFieldRowAlign(true)).toBe("items-end");
		/* The component reads THIS decision, not a literal class beside it. */
		expect(COMPOSER).toContain("composerFieldRowAlign(presentation.expanded)");
		expect(COMPOSER).not.toContain('className="flex-row items-end"');
	});
	it("paints a resting control equidistant from both shell edges", () => {
		/* iOS: 44 pt discs in the 48 pt row, 4 + 2 = 6 on both edges. */
		expect(composerRestInsets(44)).toEqual({ top: 6, bottom: 6 });
		/* Web/Android: the 48 pt floor fills the row, 4 on both edges. */
		expect(composerRestInsets(48)).toEqual({ top: 4, bottom: 4 });
		for (const floor of [44, 48]) {
			const inset = composerRestInsets(floor);
			expect(inset.top + floor + inset.bottom).toBe(
				composerPaintedHeight(false, floor),
			);
		}
	});
});

/* Review R2 / design D5a: the glass layer sits inside the shell's animated
 * clip, so its radius must never exceed the clip's at any point of the morph,
 * on any measured base the pill can take. */
describe("shell glass layer radius", () => {
	it("never exceeds the shell's live radius", () => {
		for (const base of [56, 60, 72, 96, 120]) {
			for (let step = 0; step <= 20; step += 1) {
				expect(COMPOSER_GLASS_LAYER_RADIUS).toBeLessThanOrEqual(
					composerShellRadius(step / 20, base),
				);
			}
		}
		const COMPOSER = read("src/features/session/components/composer.tsx");
		expect(COMPOSER).toContain("top: COMPOSER_GLASS_LAYER_RADIUS");
		expect(COMPOSER).toContain("bottom: COMPOSER_GLASS_LAYER_RADIUS");
		expect(COMPOSER).not.toContain("top: presentation.radius");
	});
});

describe("the dock rests as the card (visual audit D1/D5)", () => {
	it("is the two-row card with nothing typed, at the card's own height and radius", () => {
		const card = composerPresentation({ ...empty, card: true });
		expect(card.expanded).toBe(true);
		expect(card.height).toBe(composerPaintedHeight(true));
		expect(card.radius).toBe(24);
		/* The clearance below is a device fact, not a presentation one. */
		expect(card.gap).toBe(composerPresentation(empty).gap);
	});

	it("changes nothing for a caller that does not ask for it", () => {
		expect(composerPresentation({ ...empty, card: false })).toEqual(
			composerPresentation(empty),
		);
		expect(composerPresentation(empty).expanded).toBe(false);
	});
});

describe("the controls row's trailing slot (UX U2 / U7, design D2)", () => {
	const at = (
		openForDictationOnly: boolean,
		recording: boolean,
		micShown = true,
	) => controlsTrailing({ openForDictationOnly, recording, micShown });

	it("keeps Stop/Send whenever the card is open for its own reasons", () => {
		expect(at(false, false)).toBe("actions");
		expect(at(false, true)).toBe("actions");
	});

	it("keeps the mic under the finger that opened the card (U2, and D6's failed start)", () => {
		expect(at(true, false)).toBe("mic");
	});

	it("leaves recording controls on the waveform, even while empty", () => {
		expect(at(true, true)).toBe("actions");
	});

	it("falls back to Stop/Send when no mic renders at all", () => {
		expect(at(true, false, false)).toBe("actions");
		expect(at(true, true, false)).toBe("actions");
	});

	it("isolates the native thumbnail from draft, clock and level updates", () => {
		const component = read("src/features/session/components/composer.tsx");
		expect(component).toContain("const AttachmentThumbnail = memo(");
		expect(component).toContain(
			"<AttachmentThumbnail image={image} index={index} />",
		);
		const uri = component.indexOf(";base64,");
		expect(uri).toBeGreaterThan(
			component.indexOf("const AttachmentThumbnail ="),
		);
		expect(uri).toBeLessThan(component.indexOf("const attachmentSummary"));
	});

	it("keeps a single cancel/finish pair in the waveform row at both text sizes", () => {
		const component = read("src/features/session/components/composer.tsx");
		const pair = component.slice(
			component.indexOf("const dictationDiscard ="),
			component.indexOf("const [receiptHeight"),
		);
		expect(pair).toContain("composerDictationMeter");
		expect(pair).toContain("composerDictationTimer");
		for (const id of ["composerDictationCancel", "composerDictationFinish"]) {
			expect(pair).toContain(id);
			expect(component.split(id)).toHaveLength(2);
		}
		// The spinner occupies ✓'s slot. A second tap there must never hit ✕.
		const waiting = pair.slice(pair.indexOf("composerDictationFinish"));
		expect(waiting).toContain('voice.phase === "transcribing"');
		expect(waiting).toContain("<ActivityIndicator");
		expect(waiting).toContain("width: TOUCH_FLOOR");
		expect(waiting).toContain('pointerEvents="none"');
		expect(waiting).toContain("aria-hidden");
		const row = component.slice(
			component.indexOf("const dictationRow ="),
			component.indexOf("const main ="),
		);
		expect(row.match(/\{dictationControls\}/g)).toHaveLength(2);
		expect(row).not.toContain("bg-danger-wash");
		expect(row).not.toContain("border-danger-border");
	});
});

/* SCROLL COMPACTION (design spec 2026-11-23). Every assertion above is untouched:
 *  `shrunk` is an extra fact that is absent for Home and every earlier caller. */
describe("scroll-compacted pill", () => {
	const shrunk = { ...empty, shrunk: true };

	it("is the 56 pt pill with the card's content facts that do NOT pin", () => {
		/* A blank draft, a running turn and the portrait `card: true` force the
		 *  card today; shrunk, they do not. A draft with words DOES pin
		 *  (operator, 2026-12-18), so it is not here. */
		for (const delta of [
			{},
			{ card: true },
			{ draft: " " },
			{ draft: "\n \t" },
			{ stop: true },
			{ draft: " ", stop: true, card: true },
		]) {
			expect(composerPresentation({ ...shrunk, ...delta })).toMatchObject({
				expanded: false,
				height: 56,
				radius: 28,
			});
		}
	});

	it("keeps the card under every pin, scrolled or not", () => {
		for (const delta of [
			{ focused: true },
			{ keyboard: true },
			{ attachments: 1 },
			{ dictation: true },
			{ error: true },
			{ skillTray: true },
			{ draft: "hi" },
		]) {
			expect(composerPinsCard({ ...empty, ...delta })).toBe(true);
			/* A pin only withdraws the shrink; the rest is today's rule. Portrait
			 *  rests as the card (`card: true`), so a pinned portrait dock is it. */
			expect(
				composerPresentation({ ...shrunk, ...delta, card: true }),
			).toMatchObject({ expanded: true, height: 112, radius: 24 });
			expect(composerPresentation({ ...shrunk, ...delta }).expanded).toBe(
				composerPresentation({ ...empty, ...delta }).expanded,
			);
		}
	});

	it("a draft with words pins; blank, empty and Stop do not (operator, 2026-12-18)", () => {
		expect(composerPinsCard(empty)).toBe(false);
		expect(composerPinsCard({ ...empty, draft: "hello" })).toBe(true);
		for (const draft of ["", " ", "\n\t "])
			expect(composerPinsCard({ ...empty, draft }), JSON.stringify(draft)).toBe(
				false,
			);
		const running = { ...empty, stop: true };
		expect(composerPinsCard(running)).toBe(false);
		/* The dock a scroll shrank grows the moment words are typed into it. */
		expect(
			composerPresentation({ ...empty, shrunk: true, draft: "hi" }).expanded,
		).toBe(true);
	});

	it("is a no-op when not shrunk: the card forcing facts still expand it", () => {
		for (const shrunkFact of [undefined, false]) {
			for (const delta of [{ card: true }, { draft: "a" }, { stop: true }]) {
				expect(
					composerPresentation({ ...empty, shrunk: shrunkFact, ...delta })
						.expanded,
				).toBe(true);
			}
			expect(
				composerPresentation({ ...empty, shrunk: shrunkFact }).expanded,
			).toBe(false);
		}
	});

	it("does not let the tray change a dock that is not shrunk", () => {
		/* It pins only; Home and the unscrolled composer expand on the same facts
		 *  as before. */
		expect(composerPresentation({ ...empty, skillTray: true }).expanded).toBe(
			false,
		);
	});

	it("grows with text like any pill rather than clipping scaled targets", () => {
		const p = composerPresentation({ ...shrunk, scale: 2 });
		expect(p.height).toBeGreaterThan(56);
		expect(p.radius).toBe(p.height / 2);
	});

	it("insets the pill further than the card, and morphs in 220 ms", () => {
		expect(COMPOSER_CARD_MARGIN).toBe(12);
		expect(COMPOSER_PILL_MARGIN).toBe(16);
		expect(COMPOSER_PILL_MARGIN).toBeGreaterThan(COMPOSER_CARD_MARGIN);
		expect(COMPOSER_MORPH_MS).toBe(220);
		expect(COMPOSER_MORPH_EASING).toBe("cubic-bezier(0.2, 0, 0, 1)");
	});

	it("keeps the helpers a worklet may call free of the new non-worklet one", () => {
		/* `composerPinsCard` is render-time only. If it were reachable from a
		 *  `useAnimatedStyle` body it would need "worklet" (composer-worklets.test). */
		const component = read("src/features/session/components/composer.tsx");
		const worklets = component.slice(component.indexOf("const shellMotion"));
		const dock = worklets.slice(0, worklets.indexOf("const dangerInk"));
		expect(dock).not.toContain("composerPinsCard");
		expect(dock).not.toContain("composerPresentation(");
	});
});

/* PR #384 review round 1 + web frames. */
describe("the dock's animated margins (W2)", () => {
	it("animate marginLeft/marginRight, never the marginHorizontal shorthand", () => {
		/* Reanimated's web driver writes the style onto the element; the shorthand
		 *  is no CSS property, so only the first render's 12 ever painted. */
		const style = dockMotionStyle(0, 0, COMPOSER_PILL_MARGIN);
		expect(Object.keys(style).sort()).toEqual([
			"marginBottom",
			"marginLeft",
			"marginRight",
		]);
		expect(style).not.toHaveProperty("marginHorizontal");
	});

	it("runs 16 -> 12 off progress, both sides equal, and carries the keyboard lift", () => {
		expect(dockMotionStyle(0, 0, 16)).toEqual({
			marginBottom: 8,
			marginLeft: 16,
			marginRight: 16,
		});
		expect(dockMotionStyle(1, 0, 16)).toMatchObject({
			marginLeft: 12,
			marginRight: 12,
		});
		expect(dockMotionStyle(0.5, 0, 16)).toMatchObject({ marginLeft: 14 });
		expect(dockMotionStyle(0, 300, 16).marginBottom).toBe(308);
		/* Short landscape's pill is its resting form: it keeps the card's 12. */
		expect(dockMotionStyle(0, 0, COMPOSER_CARD_MARGIN)).toMatchObject({
			marginLeft: 12,
		});
	});

	it("rides the keyboard rigidly: painted bottom = 8 + max(offset, resting inset)", () => {
		/* The carrier pays the inset as padding; the margin pays the excess. Both
		 *  rests are the old numbers: inset + 8 down, overlap + 8 up (PR C). */
		const painted = (offset: number, inset: number) =>
			inset + dockMotionStyle(0, offset, 16, inset).marginBottom;
		expect(painted(0, 34)).toBe(42);
		expect(painted(336, 34)).toBe(344);
		/* The margin is exactly 8 at rest: U-42 never sees an `inset + 8` margin. */
		expect(dockMotionStyle(0, 0, 16, 34).marginBottom).toBe(8);
		/* A finger drags the keyboard from 336 to 0: one slope above the inset, a
		 *  floor at the rest below it, never the 8 pt over the home indicator the
		 *  old `offset + 8` painted at offset 0. */
		for (const offset of [336, 200, 100, 35, 34]) {
			expect(painted(offset, 34)).toBe(offset + 8);
		}
		for (const offset of [33, 20, 5, 0]) expect(painted(offset, 34)).toBe(42);
		/* No inset (a device without one): the old `offset + 8`, unchanged. */
		expect(painted(0, 0)).toBe(8);
		expect(painted(300, 0)).toBe(308);
	});

	it("dockLift ignores a negative inset and a negative offset", () => {
		expect(dockLift(100, -20)).toBe(108);
		expect(dockLift(-5, 34)).toBe(8);
	});

	it("is what the dock paints, and the shorthand is gone from it", () => {
		const component = read("src/features/session/components/composer.tsx");
		expect(component).toContain("dockMotionStyle(");
		/* The inset is the carrier's padding ALWAYS (the margin pays only the
		 *  excess), and the same number is the margin's `restInset`: the two halves
		 *  that sum to `8 + max(offset, inset)` read one value. */
		const flat = component.replace(/\s+/g, " ");
		expect(flat).toContain("const dockInset = Math.max(0, bottomInset ?? 0);");
		expect(flat).toContain(
			"dockMotionStyle( progress.value, keyboardOffset.value, pillMargin, dockInset, )",
		);
		expect(flat).toContain(
			"<View style={{ paddingBottom: dockInset }}>{dock}</View>",
		);
		expect(flat).not.toContain("keyboardVisible ? 0 : Math.max(0, bottomInset");
		expect(component).not.toContain("marginHorizontal: morphHeight");
	});
});

describe("the pill's row holds the line at large text (W3)", () => {
	it("is the 48 resting row at 100 % on both floors", () => {
		expect(composerPillRow(44, 1)).toBe(48);
		expect(composerPillRow(48, 1)).toBe(48);
	});

	it("paints exactly what composerPresentation announces, at every scale", () => {
		for (const floor of [44, 48]) {
			for (const scale of [1, 1.15, 1.3, 1.5, 2, 3]) {
				const row = composerPillRow(floor, scale);
				const painted =
					composerShellPadding(false).top +
					row +
					composerShellPadding(false).bottom;
				expect(painted, `floor ${floor} scale ${scale}`).toBe(
					composerPresentation({ ...empty, shrunk: true, floor, scale }).height,
				);
				/* The line (24 x scale) plus the field's 8 pt of padding above and
				 *  below always fits: the glyphs are never cut at the bottom edge. */
				expect(row).toBeGreaterThanOrEqual(24 * scale + 16);
			}
		}
	});

	it("is 64 at 200 %, so the pill is 72 (was 56 with the glyphs cut)", () => {
		expect(composerPillRow(48, 2)).toBe(64);
		expect(
			composerPresentation({ ...empty, shrunk: true, scale: 2 }).height,
		).toBe(72);
	});
});

describe("the mic stays in one slot across pill, card and a take (composer mic fix)", () => {
	const phases = [
		"idle",
		"starting",
		"recording",
		"paused",
		"transcribing",
	] as const;
	const intents = ["edit", "send"] as const;
	const sizes = ["pill", "card"] as const;
	const bools = [false, true] as const;
	type Case = {
		size: (typeof sizes)[number];
		phase: (typeof phases)[number];
		intent: (typeof intents)[number];
		running: boolean;
		hasContent: boolean;
	};
	const cases: Case[] = sizes.flatMap((size) =>
		phases.flatMap((phase) =>
			intents.flatMap((intent) =>
				bools.flatMap((running) =>
					bools.map((hasContent) => ({
						size,
						phase,
						intent,
						running,
						hasContent,
					})),
				),
			),
		),
	);
	const slotsOf = (c: Case, micShown = true) =>
		composerSlots({ ...c, micShown });
	const label = (c: Case) => JSON.stringify(c);

	it("puts the mic (or ✓, or the wait) one slot in from the far edge in EVERY state and both sizes", () => {
		for (const c of cases) {
			const slots = slotsOf(c);
			expect(slots.mic, label(c)).not.toBeNull();
			/* "none" is ↑ pressed: the slot is empty but still the mic's. */
			expect(
				slotFromEnd(slots, slots.mic as NonNullable<typeof slots.mic>),
				label(c),
			).toBe(1);
		}
	});

	it("never depends on the dock's size for any end slot", () => {
		for (const c of cases.filter((x) => x.size === "pill")) {
			const pill = slotsOf(c);
			const card = slotsOf({ ...c, size: "card" });
			expect({ ...pill, middle: null }, label(c)).toEqual({
				...card,
				middle: null,
			});
		}
	});

	it("shows Send at the far edge when idle, in the pill too, dim or live", () => {
		for (const size of sizes)
			for (const hasContent of bools) {
				const slots = slotsOf({
					size,
					phase: "idle",
					intent: "edit",
					running: false,
					hasContent,
				});
				expect(slots.far, `${size} ${hasContent}`).toBe("send");
				expect(slots.stop).toBeNull();
			}
	});

	it("follows the relay: empty + running puts Stop far right; a draft + running Steers far right with Stop left of the mic", () => {
		const idle = { size: "pill", phase: "idle", intent: "edit" } as const;
		const empty = slotsOf({ ...idle, running: true, hasContent: false });
		expect([empty.far, empty.mic, empty.stop]).toEqual(["stop", "mic", null]);
		expect(slotFromEnd(empty, "stop")).toBe(0);
		const steer = slotsOf({ ...idle, running: true, hasContent: true });
		expect([steer.far, steer.mic, steer.stop]).toEqual(["send", "mic", "stop"]);
		expect(slotFromEnd(steer, "stop")).toBe(2);
		expect(slotFromEnd(steer, "mic")).toBe(1);
	});

	it("parks the agent's Stop for the whole take", () => {
		for (const c of cases.filter((x) => x.phase !== "idle")) {
			const slots = slotsOf(c);
			expect(slots.stop, label(c)).toBeNull();
			expect(slots.far, label(c)).not.toBe("stop");
		}
	});

	it("puts ✓ in the mic's slot, ✕ in the paperclip's and ↑ in Send's, in the pill and the card", () => {
		for (const size of sizes)
			for (const running of bools)
				for (const hasContent of bools) {
					const base = { size, intent: "edit", running, hasContent } as const;
					const idle = slotsOf({ ...base, phase: "idle" });
					const rec = slotsOf({ ...base, phase: "recording" });
					expect(rec.mic).toBe("finish");
					expect(slotFromEnd(rec, "finish")).toBe(slotFromEnd(idle, "mic"));
					expect(rec.start).toBe("discard");
					expect(idle.start).toBe("attach");
					expect(rec.far).toBe("sendNow");
					expect(rec.middle).toBe("take");
				}
	});

	it("keeps the slots through the whole take: start, record, wait; ↑ turns Send's slot into a wait and empties the mic's", () => {
		const base = {
			size: "pill",
			running: false,
			hasContent: false,
		} as const;
		expect(slotsOf({ ...base, phase: "starting", intent: "edit" }).mic).toBe(
			"wait",
		);
		expect(
			slotsOf({ ...base, phase: "transcribing", intent: "edit" }),
		).toMatchObject({ mic: "wait", far: "sendNow" });
		expect(
			slotsOf({ ...base, phase: "transcribing", intent: "send" }),
		).toMatchObject({ mic: "none", far: "busy" });
	});

	it("only the middle reads the size, and only at rest", () => {
		for (const c of cases) {
			const { middle } = slotsOf(c);
			if (c.phase !== "idle") expect(middle, label(c)).toBe("take");
			else expect(middle, label(c)).toBe(c.size === "pill" ? "field" : "chips");
		}
	});

	it("without a mic: Send at the far edge, no mic slot, no take", () => {
		const slots = composerSlots({
			size: "pill",
			phase: "idle",
			intent: "edit",
			micShown: false,
			running: false,
			hasContent: true,
		});
		expect(slots).toMatchObject({ far: "send", mic: null, stop: null });
	});

	describe("the dock keeps its size while a take runs, whatever the scroll says", () => {
		const live = ["starting", "recording", "paused", "transcribing"] as const;
		const sizeOf = (
			startedAs: "pill" | "card",
			phase: (typeof phases)[number],
			scrollShrunk: boolean,
		) => {
			const held = heldDockSize({ startedAs, phase });
			/* The component's facts: a take in portrait pins nothing. */
			const facts = {
				...empty,
				dictation: dictationPinsCard({
					live: phase !== "idle",
					hasLine: phase !== "idle",
					outcomeVisible: false,
					shortLandscape: false,
				}),
				card: true,
				shrunk: shrunkWhileHeld(held, scrollShrunk),
			};
			return composerPresentation(facts).expanded ? "card" : "pill";
		};

		it("a take that began on the pill stays the pill, scrolled or not", () => {
			for (const phase of live)
				for (const scrollShrunk of bools)
					expect(
						sizeOf("pill", phase, scrollShrunk),
						`${phase} ${scrollShrunk}`,
					).toBe("pill");
		});

		it("a take that began on the card stays the card, scrolled or not", () => {
			for (const phase of live)
				for (const scrollShrunk of bools)
					expect(
						sizeOf("card", phase, scrollShrunk),
						`${phase} ${scrollShrunk}`,
					).toBe("card");
		});

		it("is only held for the take: when it ends the scroll decides again", () => {
			expect(heldDockSize({ startedAs: "pill", phase: "idle" })).toBeNull();
			expect(sizeOf("pill", "idle", true)).toBe("pill");
			expect(sizeOf("pill", "idle", false)).toBe("card");
		});

		it("keeps composerPinsCard stable across progressive chunk appends while a take is held on the pill (D6)", () => {
			const pillTake = {
				...empty,
				card: true,
				shrunk: true,
				dictationHeld: "pill" as const,
				draft: "Chunk 0 landed progressively while still recording.",
			};
			expect(composerPinsCard(pillTake)).toBe(false);
			expect(composerPresentation(pillTake).expanded).toBe(false);

			// Once the take ends (`dictationHeld: null`), the non-empty draft pins the card.
			expect(composerPinsCard({ ...pillTake, dictationHeld: null })).toBe(true);
			expect(
				composerPresentation({ ...pillTake, dictationHeld: null }).expanded,
			).toBe(true);
		});
	});

	describe("what pins the card for dictation (`dictationPinsCard`)", () => {
		const idle = { live: false, hasLine: false, outcomeVisible: false };
		it("a running take pins nothing in portrait, so the pill never grows under the thumb", () => {
			expect(
				dictationPinsCard({
					...idle,
					live: true,
					hasLine: true,
					shortLandscape: false,
				}),
			).toBe(false);
		});
		it("a landing line (added) is announced, not drawn, and pins nothing", () => {
			expect(
				dictationPinsCard({ ...idle, hasLine: true, shortLandscape: false }),
			).toBe(false);
		});
		it("a visible problem line pins the card", () => {
			expect(
				dictationPinsCard({
					...idle,
					hasLine: true,
					outcomeVisible: true,
					shortLandscape: false,
				}),
			).toBe(true);
		});
		it("short landscape keeps its old pin for any take or line", () => {
			for (const delta of [{ live: true }, { hasLine: true }])
				expect(
					dictationPinsCard({ ...idle, ...delta, shortLandscape: true }),
				).toBe(true);
			expect(dictationPinsCard({ ...idle, shortLandscape: true })).toBe(false);
		});
	});

	it("is wired: both sizes render the one cluster from composerSlots, and no dictation row grows the take", () => {
		const component = read("src/features/session/components/composer.tsx");
		expect(component).toContain("composerSlots({");
		expect(component).toContain("{endCluster}");
		expect(component).toContain("{attachSlot}");
		expect(component).toContain(
			"dictationInPlace ? dictationMiddle : controlZone",
		);
		/* The pill always carries Send (dim when empty), never a draft-gated one. */
		expect(component).not.toContain("pillAction");
		expect(component).not.toContain("pillShowsSend");
		expect(component).toContain("!dictationInPlace &&");
		expect(component).toContain("setDictationStartedAs(");
		/* The pill's 8 pt side padding makes up its larger dock margin. */
		expect(component).toContain("paddingHorizontal: shrunkPill ? 8 : 12");
		expect(component).not.toContain("dropSendForDictation");
	});
});

describe("short landscape keeps its trailing slot rule for a take", () => {
	const taking = { ...empty, dictation: true, shrunk: true };

	it("an empty draft is open only for the take", () => {
		expect(openOnlyForDictation(taking)).toBe(true);
	});

	it("a real or blank draft, Stop, an attachment, focus and an error keep the card their own", () => {
		for (const delta of [
			{ draft: "hi" },
			{ draft: " " },
			{ stop: true },
			{ attachments: 1 },
			{ focused: true },
			{ error: true },
		])
			expect(
				openOnlyForDictation({ ...taking, ...delta }),
				JSON.stringify(delta),
			).toBe(false);
	});

	it("ends with the take: a card left open by a blank draft alone is not dictation's", () => {
		expect(
			openOnlyForDictation({ ...empty, draft: " ", dictation: false }),
		).toBe(false);
	});

	it("never moves recording controls to the toolbar, and only keeps the mic for a visible one", () => {
		const slots = (recording: boolean, micShown: boolean) =>
			dictationSlots({ facts: taking, recording, micShown }).trailing;
		expect(slots(true, true)).toBe("actions");
		expect(slots(false, true)).toBe("mic");
		expect(slots(false, false)).toBe("actions");
	});

	it("is wired: the toolbar reads dictationSlots, not controlsTrailing directly", () => {
		const component = read("src/features/session/components/composer.tsx");
		expect(component).toMatch(/const \{ trailing \} = dictationSlots\(\{/);
		expect(component).not.toContain("controlsTrailing(");
	});
});

describe("the pill's first-line cue (D1/U1)", () => {
	it("shows a trailing ellipsis when text follows a line break", () => {
		for (const draft of [
			"first\nsecond",
			"first\r\nsecond",
			"first\n\nsecond",
			"\nonly the second",
			"first\n  second  ",
		])
			expect(pillShowsEllipsis(draft), JSON.stringify(draft)).toBe(true);
	});

	it("does not, for one line, however long, or a draft that only ends in whitespace", () => {
		for (const draft of [
			"",
			"one line",
			"one line ",
			"one line\n",
			"one line\n\n  \t",
			"x".repeat(500),
		])
			expect(pillShowsEllipsis(draft), JSON.stringify(draft)).toBe(false);
	});

	it("does not, for a blank draft: it has no first line to be cut after", () => {
		for (const draft of [" ", "\n", "\n \n\t"])
			expect(pillShowsEllipsis(draft), JSON.stringify(draft)).toBe(false);
	});

	it("keeps clear room for the glyph, and reads ink-dim at 3:1 on the pill fill in every theme", () => {
		expect(PILL_ELLIPSIS_CUE_PT).toBe(16);
		const channel = (hex: string, at: number) => {
			const c = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
			return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
		};
		const luminance = (hex: string) =>
			0.2126 * channel(hex.replace("#", ""), 0) +
			0.7152 * channel(hex.replace("#", ""), 2) +
			0.0722 * channel(hex.replace("#", ""), 4);
		for (const theme of ["light", "dark"] as const) {
			const [hi, lo] = [
				luminance(PALETTE[theme]["ink-dim"]),
				luminance(PALETTE[theme].elevated),
			].sort((a, b) => b - a) as [number, number];
			expect((hi + 0.05) / (lo + 0.05), theme).toBeGreaterThanOrEqual(3);
		}
	});

	it("is wired: painted over the one field, out of the tap and accessibility paths", () => {
		const component = read("src/features/session/components/composer.tsx");
		const cue = component.slice(
			component.indexOf("{pillCue ? ("),
			component.indexOf("{pillBlank && !undoShowing ? ("),
		);
		expect(cue).toContain("aria-hidden");
		expect(cue).toContain('pointerEvents: "none"');
		expect(cue).not.toContain('pointerEvents="none"');
		expect(cue).toContain("\\u2026");
		/* One mounted field: the cue is a sibling, never a second Textarea. */
		expect(component.split("<Textarea").length - 1).toBe(1);
	});
});

describe("the cue sits beside the line it cuts, not beside Send (D2-1)", () => {
	const component = read("src/features/session/components/composer.tsx");
	const cue = component.slice(
		component.indexOf("{pillCue ? ("),
		component.indexOf("{pillBlank && !undoShowing ? ("),
	);

	it("anchors the glyph at the leading edge of a box as wide as the reserve", () => {
		expect(cue).toContain('alignItems: "flex-start"');
		expect(cue).toContain(
			"width: Math.ceil(PILL_ELLIPSIS_CUE_PT * effectiveScale)",
		);
		expect(cue).not.toContain('alignItems: "flex-end"');
	});

	it("keeps the field's paddingEnd equal to that box, so no text runs under the glyph", () => {
		expect(component).toMatch(
			/paddingEnd: Math\.ceil\(\s*PILL_ELLIPSIS_CUE_PT \* effectiveScale,\s*\)/,
		);
	});
});

describe("a blank draft in the pill shows the placeholder (D5)", () => {
	it("is a whitespace-only, non-empty draft", () => {
		for (const draft of [" ", "   ", "\n", "\t \n "])
			expect(pillShowsPlaceholder(draft), JSON.stringify(draft)).toBe(true);
		for (const draft of ["", "a", " a ", "\n a"])
			expect(pillShowsPlaceholder(draft), JSON.stringify(draft)).toBe(false);
	});

	it("never overlaps the ellipsis cue", () => {
		for (const draft of ["", " ", "\n", "a", "a\nb", " \n "])
			expect(
				pillShowsPlaceholder(draft) && pillShowsEllipsis(draft),
				JSON.stringify(draft),
			).toBe(false);
	});

	it("is wired over the field with the field's own value untouched", () => {
		const component = read("src/features/session/components/composer.tsx");
		const blank = component.slice(
			component.indexOf("{pillBlank && !undoShowing ? ("),
			component.indexOf("THE PILL'S TAP TARGET"),
		);
		expect(blank).toContain("aria-hidden");
		expect(blank).toContain('pointerEvents: "none"');
		expect(blank).not.toContain('pointerEvents="none"');
		// The same resting placeholder the field gets (`restingPlaceholder`,
		// `composerCopy().placeholder` unless the host names its own).
		expect(blank).toContain("{restingPlaceholder}");
		expect(component).toContain(
			"const restingPlaceholder = placeholder ?? composerCopy().placeholder;",
		);
		expect(component).toContain("value={draft}");
	});
});

describe("the field's selection while the pill stands (R3)", () => {
	it("holds the caret at the start so the first line is the one in view", () => {
		expect(
			fieldSelectionOverride({
				shrunkPill: true,
				restoreCaretAt: null,
				draftLength: 0,
			}),
		).toEqual({ start: 0, end: 0 });
		/* The pill wins over a pending restore: the restore is for the render that
		 *  focuses the field, by which time the pill is gone. */
		expect(
			fieldSelectionOverride({
				shrunkPill: true,
				restoreCaretAt: 9,
				draftLength: 9,
			}),
		).toEqual({ start: 0, end: 0 });
	});

	it("puts the caret at the end of the draft for the tap that opens the card", () => {
		expect(
			fieldSelectionOverride({
				shrunkPill: false,
				restoreCaretAt: 42,
				draftLength: 42,
			}),
		).toEqual({ start: 42, end: 42 });
		/* A pill usually holds a blank draft (whitespace); it can hold words too when
		 *  a held take keeps the dock a pill (`dictationHeld`). */
		expect(
			fieldSelectionOverride({
				shrunkPill: false,
				restoreCaretAt: 2,
				draftLength: 2,
			}),
		).toEqual({ start: 2, end: 2 });
	});

	it("forces nothing for an empty draft: the caret is already at its end (issue #544)", () => {
		expect(
			fieldSelectionOverride({
				shrunkPill: false,
				restoreCaretAt: 0,
				draftLength: 0,
			}),
		).toBeNull();
	});

	it("stops forcing in the SAME render the draft changes, not one effect later (issue #544)", () => {
		/* `onChange("O")` and the selection report can land in one render, before the
		 *  effect that clears `restoreCaretAt` has run. That render has a one-letter
		 *  draft and a restore still armed for 0: forcing {0, 0} then moves the caret
		 *  to the start, and "Open" is typed as "penO". */
		expect(
			fieldSelectionOverride({
				shrunkPill: false,
				restoreCaretAt: 0,
				draftLength: 1,
			}),
		).toBeNull();
		expect(
			fieldSelectionOverride({
				shrunkPill: false,
				restoreCaretAt: 2,
				draftLength: 3,
			}),
		).toBeNull();
	});

	it("forces nothing otherwise: the skills tray's one-shot is untouched", () => {
		expect(
			fieldSelectionOverride({
				shrunkPill: false,
				restoreCaretAt: null,
				draftLength: 5,
			}),
		).toBeNull();
	});

	it("keeps ONE mounted field with a tap catcher beside it, and never alters value", () => {
		const component = read("src/features/session/components/composer.tsx");
		expect(component.split("<Textarea").length - 1).toBe(1);
		expect(component).toContain("singleLine={shrunkPill}");
		/* The skills pass-through stays the default; the override spreads after it. */
		expect(component).toMatch(
			/onSelectionChange=\{skills\?\.onSelectionChange\}\s*selection=\{skills\?\.selection\}/,
		);
		expect(component).toContain("selection: selectionOverride");
		expect(component).toContain("CONTROL.composerPillField");
		expect(component).toContain("value={draft}");
	});
});

describe("the landing wash and the Undo's blank field", () => {
	it("washes for 1.4 s, only when the landing count rises, and never under reduced motion", () => {
		expect(LANDED_WASH_MS).toBe(1400);
		expect(landedWashPlays(0, 1, false)).toBe(true);
		expect(landedWashPlays(3, 4, false)).toBe(true);
		/* A re-render or a send-now (neither raises the count) never washes. */
		expect(landedWashPlays(1, 1, false)).toBe(false);
		expect(landedWashPlays(2, 1, false)).toBe(false);
		expect(landedWashPlays(0, 1, true)).toBe(false);
	});

	it("passes no placeholder while the Undo stands in the empty field", () => {
		expect(composerFieldPlaceholder("Message", false)).toBe("Message");
		expect(composerFieldPlaceholder("Message", true)).toBe("");
	});
});

describe("the composer shell's measured ends (operator report, 2026-12-28)", () => {
	it("floors the expanded end at the card's two painted rows, never under the pill's seed", () => {
		/* The inflated panel (a tall card's layout stamped into the collapsed
		 *  end) and the clipped card (a pill-shaped layout stamped into the
		 *  expanded end) both end here: the ends are FLOORS, measurements can
		 *  only grow them. */
		expect(composerShellEnds({ collapsed: null, expanded: null })).toEqual({
			base: 56,
			target: 112,
		});
		/* A pill measurement (56) that landed in the expanded bucket cannot
		 *  shrink the card under its controls row. */
		expect(composerShellEnds({ collapsed: null, expanded: 56 })).toEqual({
			base: 56,
			target: 112,
		});
		/* A taller resting pill (large text) grows the base and carries the
		 *  expanded end with it. */
		expect(composerShellEnds({ collapsed: 80, expanded: null }, 44)).toEqual({
			base: 80,
			target: 112,
		});
		/* A grown field (a long draft at the field's cap) is honoured. */
		expect(composerShellEnds({ collapsed: 56, expanded: 298 })).toEqual({
			base: 56,
			target: 298,
		});
		/* The floor follows the platform's touch floor: 12 + 48 + 4 + 48 + 8. */
		expect(composerShellEnds({ collapsed: null, expanded: null }, 48)).toEqual({
			base: 56,
			target: 120,
		});
	});
});

describe("a measured content block can only seed the form that is mounted (PR #597 M2)", () => {
	it("the two forms have disjoint bounds", () => {
		/* Expanded: field row (or none when the Long Transcript Card collapsed
		 *  it) + the 4 pt gap + the controls row. 44 + 4 + 44 = 92 on iOS. */
		expect(expandedContentFloor(44)).toBe(92);
		expect(expandedContentFloor(44, true)).toBe(48);
		expect(expandedContentFloor(48)).toBe(100);
		/* Resting: one row (the pill row, never under the resting row) + the
		 *  extras' natural height + one dictation block + 2 pt rounding. */
		expect(
			collapsedContentCeiling({ floor: 44, scale: 1, extrasHeight: 0 }),
		).toBe(50);
		expect(
			collapsedContentCeiling({
				floor: 44,
				scale: 1,
				extrasHeight: 100,
				dictationHeight: 24,
			}),
		).toBe(174);
		/* At 200 % text the pill row grows (24 * 2 + 16 = 64) — still far under
		 *  the expanded floor, so the bounds stay disjoint at large text. */
		expect(
			collapsedContentCeiling({ floor: 44, scale: 2, extrasHeight: 0 }),
		).toBe(66);
		expect(collapsedContentCeiling({ floor: 44, scale: 2 })).toBeLessThan(
			expandedContentFloor(44),
		);
	});

	it("rejects a stale measurement of the OTHER form and accepts the mounted form's own", () => {
		/* The operator's inflated panel: a tall card's content (~298 pt) landing
		 *  after the flip to the resting pill. */
		expect(
			seedFitsForm({
				expanded: false,
				height: 298,
				floor: 44,
				scale: 1,
				extrasHeight: 0,
			}),
		).toBe(false);
		/* The pill's own measurements pass, with and without extras/dictation. */
		expect(
			seedFitsForm({
				expanded: false,
				height: 48,
				floor: 44,
				scale: 1,
				extrasHeight: 0,
			}),
		).toBe(true);
		expect(
			seedFitsForm({
				expanded: false,
				height: 64,
				floor: 44,
				scale: 2,
				extrasHeight: 0,
			}),
		).toBe(true);
		expect(
			seedFitsForm({
				expanded: false,
				height: 150,
				floor: 44,
				scale: 1,
				extrasHeight: 100,
				dictationHeight: 24,
			}),
		).toBe(true);
		/* The mirror case: a pill-shaped measurement (56) landing after the flip
		 *  to the card; a grown card's own height (298) passes. */
		expect(
			seedFitsForm({
				expanded: true,
				height: 56,
				floor: 44,
				scale: 1,
			}),
		).toBe(false);
		expect(
			seedFitsForm({ expanded: true, height: 92, floor: 44, scale: 1 }),
		).toBe(true);
		expect(
			seedFitsForm({ expanded: true, height: 298, floor: 44, scale: 1 }),
		).toBe(true);
		/* The Long Transcript Card removes the field row: the card's floor is
		 *  then just the gap and the controls row. */
		expect(
			seedFitsForm({
				expanded: true,
				height: 44,
				floor: 44,
				scale: 1,
			}),
		).toBe(false);
		expect(
			seedFitsForm({
				expanded: true,
				height: 48,
				floor: 44,
				scale: 1,
				transcriptCollapsed: true,
			}),
		).toBe(true);
	});

	it("stops discriminating where the two bounds meet at the largest text scales (PR #597 m1)", () => {
		/* 24 * 3.12 + 16 = 90.88 -> 91 pt pill row + 2 pt slack = 93, at or over
		 *  the card's two-row floor (92 - 2 = 90): a height can no longer tell
		 *  the forms apart, so the gate accepts rather than rejecting a
		 *  legitimate measurement of the mounted form. */
		expect(
			collapsedContentCeiling({ floor: 44, scale: 3.12, extrasHeight: 0 }),
		).toBe(93);
		expect(expandedContentFloor(44) - SEED_FORM_SLACK_PT).toBe(90);
		expect(
			seedFitsForm({ expanded: true, height: 56, floor: 44, scale: 3.12 }),
		).toBe(true);
		expect(
			seedFitsForm({
				expanded: false,
				height: 91,
				floor: 44,
				scale: 3.12,
				extrasHeight: 0,
			}),
		).toBe(true);
		/* Below the overlap the bounds still discriminate. */
		expect(
			collapsedContentCeiling({ floor: 44, scale: 2, extrasHeight: 0 }),
		).toBe(66);
		expect(
			seedFitsForm({ expanded: true, height: 56, floor: 44, scale: 2 }),
		).toBe(false);
	});

	it("rejects the exact stale-delivery ordering head 88a6af70 accepted", () => {
		/* Flip to the pill (mounted form: collapsed, one row). The tall card's
		 *  onLayout (298) is delivered now. Without the form gate it is stamped
		 *  into the collapsed seed and `composerShellEnds` yields 298/298. The
		 *  gate drops it, so the seeds stay unpoisoned. */
		const stale = 298;
		const accepted = seedFitsForm({
			expanded: false,
			height: stale,
			floor: 44,
			scale: 1,
			extrasHeight: 0,
		});
		expect(accepted).toBe(false);
		const seeds = accepted
			? { collapsed: stale + 8, expanded: null }
			: { collapsed: null, expanded: null };
		expect(composerShellEnds(seeds, 44)).toEqual({ base: 56, target: 112 });
		/* And the mirror: a pill measurement (48) delivered just after the flip
		 *  to the card cannot shrink the card's grown (298) end. */
		const pill = 48;
		const acceptedInCard = seedFitsForm({
			expanded: true,
			height: pill,
			floor: 44,
			scale: 1,
		});
		expect(acceptedInCard).toBe(false);
		expect(
			composerShellEnds(
				acceptedInCard
					? { collapsed: null, expanded: pill + 20 }
					: { collapsed: 56, expanded: 298 },
				44,
			),
		).toEqual({ base: 56, target: 298 });
	});
});
