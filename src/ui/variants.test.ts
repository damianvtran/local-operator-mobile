import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { compile } from "tailwindcss";
import { describe, expect, it } from "vitest";
import { PALETTE, TYPE_STEPS } from "@/ui/tokens.gen";
import {
	alertActionClasses,
	alertActionLayout,
	alertStacked,
	avatarClasses,
	BUTTON_VISUAL_HEIGHT,
	badgeClasses,
	buttonClasses,
	COMPOSER_FIELD_MAX_LINES,
	chipClasses,
	choiceRowClasses,
	emptyStateClasses,
	emptyStateScrollingClasses,
	FIELD_BORDER_Y,
	fieldBoxHeight,
	fieldClasses,
	fieldScrollsWithContent,
	iconButtonClasses,
	inputFieldClasses,
	listRowIndicator,
	SEGMENTED_FIT,
	segmentedItemClasses,
	segmentedLabelClasses,
	segmentedLabelWeight,
	segmentedOptionClasses,
	segmentedTrackClasses,
	singleLineFieldStyle,
	skeletonBarClasses,
	skeletonClasses,
	TEXTAREA_MAX_PX,
	textareaContentCap,
	touchFloorFor,
	webFieldOverflow,
} from "@/ui/variants";

/**
 * The design system's decision table, tested in Node.
 *
 * These are the rules from docs/design/components.md that a screenshot does not
 * catch, either because the wrong value still looks plausible (disabled as
 * opacity looks *fine* on one ground and wrong on another) or because the failure
 * is a behaviour under a state nobody photographed (a row that is pending AND
 * streaming).
 */

describe("a component names a role, never a hue", () => {
	it("never emits a hex literal from the decision table", () => {
		// The systemic version of anti-pattern 1. Any variant that resolves to a
		// colour VALUE rather than a role is a defect, however good it looks.
		const table = [
			...(["primary", "outline", "quiet", "danger"] as const).flatMap(
				(variant) =>
					(["sm", "md", "lg", "icon", "fab"] as const).flatMap((size) =>
						(
							[
								{},
								{ pressed: true },
								{ disabled: true },
								{ pressed: true, disabled: true },
							] as const
						).map((state) => buttonClasses(variant, size, state)),
					),
			),
			fieldClasses("rest"),
			fieldClasses("invalid"),
			fieldClasses("disabled"),
			badgeClasses("danger"),
			chipClasses({ selected: true }),
			segmentedItemClasses({ selected: true }),
			avatarClasses("md"),
			skeletonClasses({ lines: 3 }),
			emptyStateClasses,
		];
		for (const classes of table) {
			expect(classes).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
		}
	});
});

describe("button", () => {
	it("steps the colour on press and never scales (anti-pattern 3)", () => {
		const rest = buttonClasses("primary", "md", {});
		const pressed = buttonClasses("primary", "md", { pressed: true });
		expect(rest).toContain("bg-accent");
		expect(pressed).toContain("bg-accent-active");
		expect(pressed).not.toBe(rest);
	});

	it("changes colour rather than opacity when disabled (anti-pattern 4)", () => {
		const disabled = buttonClasses("primary", "md", { disabled: true });
		/* The ink is `ink-dim`, not `ink-disabled`: the audit measures a disabled
		 * label at 2.16-2.96:1 against every surface it can sit on, and a label that
		 * NAMES the action has to stay readable — the state is carried by the fill and
		 * the border. (This assertion used to pin `text-ink-disabled`, which is how a
		 * sub-3:1 disabled label survived a passing test.) */
		expect(disabled).toContain("text-ink-dim");
		expect(disabled).not.toContain("text-ink-disabled");
		expect(disabled).not.toMatch(/opacity-/);
		// The failure the rule exists for: an opacity fade also fades the GROUND, so
		// the same button renders two unspecified colours on two surfaces.
		expect(disabled).not.toContain("bg-accent");
	});

	it("always carries a border, so a variant switch cannot resize the box", () => {
		// `border-transparent` where there is no visible border is what keeps the
		// geometry identical between variants.
		for (const variant of ["primary", "outline", "quiet", "danger"] as const) {
			expect(buttonClasses(variant, "md", {})).toMatch(/border-/);
		}
	});

	it("holds a MINIMUM height, so a wrapped label grows the box (D69-5)", () => {
		/* At 200 % a two-line label is ~72 pt against the designed pill; with a
		 *  FIXED height it overhung the fill by ~14 pt top and bottom, unclipped
		 *  (design round 2, D69-5). The label-bearing sizes are minimums — the box
		 *  grows with its content — while the label-less sizes keep fixed boxes. */
		const expectations = [
			["sm", "min-h-8", "h-8"],
			["md", "min-h-11", "h-11"],
			["lg", "min-h-[50px]", "h-[50px]"],
		] as const;
		for (const [size, floor, banned] of expectations) {
			const tokens = buttonClasses("primary", size, {}).split(" ");
			expect(tokens).toContain(floor);
			expect(tokens).not.toContain(banned);
		}
		const fixed = [
			["icon", "h-11"],
			["fab", "h-14"],
		] as const;
		for (const [size, expected] of fixed) {
			const tokens = buttonClasses("primary", size, {}).split(" ");
			expect(tokens).toContain(expected);
			expect(tokens.some((token) => token.startsWith("min-h-"))).toBe(false);
		}
	});

	it("states the floor per platform, which is the only floor rule in the kit", () => {
		/* One rule, two numbers, and the number a control needs depends on the
		 *  platform it renders on — the web build the audit measures takes 48, iOS 44.
		 *  This replaced a duplicate `TOUCH_FLOOR = 44` whose only effect could be a
		 *  control importing the wrong one. */
		expect(touchFloorFor("ios")).toBe(44);
		expect(touchFloorFor("other")).toBe(48);
	});

	it("keeps the visual sizes as designed, with the BOX raised to the floor", () => {
		/* The visual height is the pill; the pressable box is what a thumb and the
		 *  audit's target check see, and `button.tsx` raises it to `TOUCH_FLOOR`. `sm`
		 *  is the one size below the floor, and it is below on purpose. */
		// The visual is the pill as designed: `md` and `icon` sit at the iOS floor, and
		// the BOX (not this) is what the platform floor raises — 48 wherever Platform.OS
		// is not iOS, which includes the web build the audit measures.
		expect(BUTTON_VISUAL_HEIGHT.md).toBeGreaterThanOrEqual(
			touchFloorFor("ios"),
		);
		expect(BUTTON_VISUAL_HEIGHT.icon).toBeGreaterThanOrEqual(
			touchFloorFor("ios"),
		);
		expect(BUTTON_VISUAL_HEIGHT.sm).toBeLessThan(touchFloorFor("ios"));
	});

	it("never emits a no-op when both pressed and disabled are true", () => {
		// A control that is both must read as disabled: the disabled binding wins,
		// or a press on a dead control looks like it did something.
		expect(
			buttonClasses("primary", "md", { pressed: true, disabled: true }),
		).toBe(buttonClasses("primary", "md", { disabled: true }));
	});
});

describe("fields", () => {
	it("sets every state at the 16pt floor that stops iOS zooming on focus", () => {
		// Derived from the generated ramp, so a token change that shrinks `body`
		// below the floor fails here instead of shipping a zooming keyboard.
		expect(TYPE_STEPS.body.size).toBeGreaterThanOrEqual(16);
		for (const state of ["rest", "invalid", "disabled"] as const) {
			expect(fieldClasses(state)).toContain("text-body");
		}
	});

	it("is bounded by border-control where it is the field's only boundary", () => {
		expect(fieldClasses("rest")).toContain("border-border-control");
		expect(fieldClasses("invalid")).toContain("border-danger");
	});

	/* Issue #428: on iOS a single-line `TextInput` adds a line height larger
	 *  than the font's own line ABOVE the glyphs, so `text-body`'s 24 pt line
	 *  put the text and placeholder ~2 pt below the field's centre. */
	const STATES = ["rest", "invalid", "disabled"] as const;
	const classList = (classes: string) => classes.split(" ");

	it("keeps Android and web single-line fields on the shared field classes", () => {
		for (const state of STATES) {
			expect(inputFieldClasses(state, "android")).toBe(fieldClasses(state));
			expect(inputFieldClasses(state, "web")).toBe(fieldClasses(state));
		}
	});

	it("gives the iOS single-line field the body type without its line height", async () => {
		for (const state of STATES) {
			const ios = classList(inputFieldClasses(state, "ios"));
			// Built without `text-body`, not by overriding it with a leading class.
			expect(ios).not.toContain("text-body");
			expect(ios.filter((name) => name.startsWith("leading-"))).toEqual([]);
			// Everything else is the shared field: only the type classes differ.
			const shared = classList(fieldClasses(state)).filter(
				(name) => name !== "text-body",
			);
			expect(ios.filter((name) => !IOS_TYPE.includes(name))).toEqual(shared);
		}
		/* The compiled declarations are `text-body`'s, minus the line height: the
		 *  same 16 pt size variable (the no-zoom floor, scaled at runtime by the
		 *  text-scale provider), face, weight and tracking. */
		const body = await compiledDeclarations(["text-body"]);
		const iosType = await compiledDeclarations(IOS_TYPE);
		expect(body.get("line-height")).toBeDefined();
		expect(iosType.has("line-height")).toBe(false);
		expect(iosType.get("font-size")).toBe("var(--text-body)");
		expect(iosType.get("font-family")).toBe(body.get("font-family"));
		expect(resolvesTo(iosType.get("font-weight"))).toBe(
			resolvesTo(body.get("font-weight")),
		);
		expect(resolvesTo(iosType.get("letter-spacing"))).toBe(
			resolvesTo(body.get("letter-spacing")),
		);
	});
});

const TW_FALLBACK = /^var\(--tw-[a-z-]+, (var\(--[a-z-]+\))\)$/;
/** A flat CSS rule and one declaration in the compiled theme. */
const CSS_RULE = /([^{}]+)\{([^{}]*)\}/g;
const DECLARATION = /([a-z-]+):\s*([^;]+);/g;
const CSS_SPECIAL = /[():[\].]/g;

/** The iOS single-line field's type classes: everything `inputFieldClasses`
 *  adds that `fieldClasses` does not carry. */
const IOS_TYPE = classListOf(inputFieldClasses("rest", "ios")).filter(
	(name) => !classListOf(fieldClasses("rest")).includes(name),
);

function classListOf(classes: string): string[] {
	return classes.split(" ");
}

/** `var(--tw-x, var(--token))` and `var(--token)` read the same token when no
 *  `tracking-*`/`font-*` override is present, which the field never has. */
function resolvesTo(value: string | undefined): string | undefined {
	const fallback = value?.match(TW_FALLBACK);
	return fallback?.[1] ?? value;
}

/**
 * Compiles the real theme with the repo's own tailwindcss (the compiler
 * uniwind drives) and collects the declarations of exactly `classes`; the
 * pattern `tool-row.test.ts` uses for the type ramp's font families.
 */
async function compiledDeclarations(
	classes: string[],
): Promise<Map<string, string>> {
	const root = join(fileURLToPath(new URL(".", import.meta.url)), "../..");
	const require = createRequire(join(root, "package.json"));
	const theme = readFileSync(join(root, "src/ui/theme.css"), "utf8");
	const compiler = await compile(theme, {
		base: join(root, "src/ui"),
		loadStylesheet: async (id: string, base: string) => {
			const path =
				id === "tailwindcss"
					? require.resolve("tailwindcss/index.css")
					: id === "uniwind"
						? join(
								dirname(require.resolve("uniwind/package.json")),
								"uniwind.css",
							)
						: join(base, id);
			return { path, base: dirname(path), content: readFileSync(path, "utf8") };
		},
	});
	const css = compiler.build(classes);
	const wanted = new Set(classes.map((name) => `.${cssEscape(name)}`));
	const declarations = new Map<string, string>();
	for (const rule of css.matchAll(CSS_RULE)) {
		if (!wanted.has((rule[1] ?? "").trim())) continue;
		for (const declaration of (rule[2] ?? "").matchAll(DECLARATION))
			declarations.set(declaration[1] ?? "", (declaration[2] ?? "").trim());
	}
	return declarations;
}

/** Tailwind's selector escaping for the characters these class names use. */
function cssEscape(name: string): string {
	return name.replace(CSS_SPECIAL, (character) => `\\${character}`);
}

const GAP_UTILITY = /\bgap-/;

describe("list row indicator ladder", () => {
	it("puts a pending decision above streaming", () => {
		// An approval gate runs inside a turn, so the row that most needs the reader
		// carries both. Testing streaming first swaps the danger pulse for a neutral
		// spinner on exactly that row.
		expect(
			listRowIndicator({ ready: true, pending: true, streaming: true }),
		).toBe("pending");
	});

	it("puts streaming above error, ask, urgent, and unread", () => {
		expect(
			listRowIndicator({
				ready: true,
				streaming: true,
				error: true,
				ask: true,
				urgent: true,
				unread: true,
			}),
		).toBe("streaming");
	});

	it("ranks error > ask > urgent > unread > none when resting", () => {
		expect(
			listRowIndicator({
				ready: true,
				error: true,
				ask: true,
				urgent: true,
				unread: true,
			}),
		).toBe("error");
		expect(
			listRowIndicator({
				ready: true,
				ask: true,
				urgent: true,
				unread: true,
			}),
		).toBe("ask");
		expect(
			listRowIndicator({
				ready: true,
				urgent: true,
				unread: true,
			}),
		).toBe("urgent");
		expect(listRowIndicator({ ready: true, unread: true })).toBe("unread");
		expect(listRowIndicator({ ready: true })).toBe("none");
	});
});

describe("badge against chip", () => {
	it("gives the interactive one the 44pt target and the static one no target", () => {
		expect(chipClasses({})).toContain("min-h-11");
		expect(badgeClasses("neutral")).not.toContain("min-h-11");
	});

	it("keeps a badge off the interactive surfaces", () => {
		// A badge is resolved against the PAGE, not against its own fill, which is
		// the only reason its border/fill pair is legal.
		expect(badgeClasses("info")).toContain("bg-info-wash");
		expect(badgeClasses("info")).not.toContain("bg-surface");
	});
});

describe("skeleton", () => {
	it("rests on `elevated`, never on `sunken`", () => {
		// Measured: a `sunken` bar sits at ~1.3:1 and vanishes in a still frame, so
		// the loading state reads as an empty one — and the resting tone has to carry
		// it, because reduced motion removes the pulse first.
		expect(skeletonClasses({ lines: 3 })).toContain("bg-elevated");
		expect(skeletonClasses({ lines: 3 })).not.toContain("bg-sunken");
	});
});

describe("segmented control", () => {
	it("never signals selection with colour alone", () => {
		// The tint alone is a ~1.0x luminance difference for a low-vision reader, so
		// the selected item must differ in a second channel: label weight.
		expect(segmentedLabelWeight(true)).not.toBe(segmentedLabelWeight(false));
		expect(segmentedItemClasses({ selected: true })).not.toBe(
			segmentedItemClasses({ selected: false }),
		);
	});

	it("gives a disabled option's label the kit's disabled ink, not the exempt role", () => {
		/* `text-ink-disabled` on this label would be SC 1.4.3-exempt — the option is
		 * genuinely inactive — and that exemption is why it survived a passing suite:
		 * conforming text is easy to mistake for the RIGHT role. The label names the
		 * value it selects, so it takes `CONTROL_DISABLED_INK`, the rule the button
		 * pin below asserts for every other control. Measured on the track's `sunken`
		 * fill: `ink-disabled` 2.42:1 light / 2.50:1 dark, `ink-dim` 5.02 / 6.59. */
		const disabled = segmentedLabelClasses({ disabled: true });
		expect(disabled).toContain("text-ink-dim");
		expect(disabled).not.toContain("text-ink-disabled");
		/* One ladder, two consumers: the wrapper cannot disagree with the label it
		 * wraps — the drift that produced this test. */
		expect(segmentedItemClasses({ disabled: true })).toContain(disabled);
		/* `selected` + `disabled` is reachable (a value stays chosen while its
		 * provider is signed out), and disabled has to win: a disabled item that
		 * still reads as the selected one is the wrong message. */
		expect(segmentedLabelClasses({ disabled: true, selected: true })).toBe(
			disabled,
		);
	});

	/* Issue #427: equal shares only when every label fits one; otherwise each
	 *  option keeps its label width and the track wraps (the large-text rule). */
	it("maps the measured fit to equal or label-sized options", () => {
		expect(segmentedOptionClasses("equal")).toBe("min-w-0 flex-1");
		expect(segmentedOptionClasses("proportional")).toBe("grow shrink-0");
	});

	it("measures the geometry the track and options actually draw", () => {
		// The track's 1 pt border and `p-0.5` on each side; no gap between options.
		expect(segmentedTrackClasses.split(" ")).toEqual(
			expect.arrayContaining(["border", "p-0.5"]),
		);
		expect(segmentedTrackClasses).not.toMatch(GAP_UTILITY);
		expect(SEGMENTED_FIT.inset).toBe(1 + 2);
		expect(SEGMENTED_FIT.gap).toBe(0);
		// The option's `px-3` on each side, and no border of its own.
		expect(segmentedItemClasses().split(" ")).toContain("px-3");
		expect(segmentedItemClasses().split(" ")).not.toContain("border");
		expect(SEGMENTED_FIT.chrome).toBe(2 * 12);
	});
});

/** Formatting-tolerant: the component's choice, not its line breaks. */
const PICKS_SCROLLING = /scrolling\s*\?\s*emptyStateScrollingClasses/;

describe("empty state", () => {
	it("is not an error: no semantic danger binding anywhere in it", () => {
		expect(emptyStateClasses).not.toMatch(/danger|warning/);
	});

	it("inside a scrolling body, grows without a zero basis (#321)", () => {
		/* `flex-1` is a ZERO basis: a content-sized parent (a scroll body is one)
		 *  offers it nothing, and its centred block spills over its neighbours.
		 *  `grow` keeps the content height as the floor. */
		expect(emptyStateScrollingClasses.split(" ")).toContain("grow");
		expect(emptyStateScrollingClasses.split(" ")).not.toContain("flex-1");
		/* A tighter vertical pad than the default: the pad is part of the floor,
		 *  and at 320 x 568 / 100 % `py-10` made the block 276.6 pt in a 233.1 pt
		 *  region, so it stopped centring and "Show all" slid 3.5 pt under the
		 *  footer rule (design review D2). `py-4` makes it 228.6 pt. */
		expect(emptyStateScrollingClasses).toBe(
			emptyStateClasses.replace("flex-1", "grow").replace("py-10", "py-4"),
		);
		const component = readFileSync(
			new URL("./components/empty-state.tsx", import.meta.url),
			"utf8",
		);
		expect(PICKS_SCROLLING.test(component)).toBe(true);
	});
});

describe("skeleton bar classes", () => {
	it("carries exactly one width, whoever asks for what", () => {
		// The defect this holds shut: `w-full` appended after a caller's `w-16` won
		// on the rendered page (Tailwind resolves `w-*` by stylesheet order), so the
		// bar measured 0 px inside a content-sized pill and the loading chip painted
		// nothing (design round 2 D13 / QA round 4 Q1).
		for (const input of [
			undefined,
			{ barClassName: "h-3" },
			{ widthClassName: "w-24" },
			{ barClassName: "h-3", widthClassName: "w-7" },
		]) {
			const classes = skeletonBarClasses(input);
			expect(
				classes.match(/\bw-[a-z0-9[\]/.-]+/g) ?? [],
				JSON.stringify(input),
			).toHaveLength(1);
		}
	});

	it("uses the caller's width instead of the full-width default", () => {
		const classes = skeletonBarClasses({
			barClassName: "h-3",
			widthClassName: "w-24",
		});
		expect(classes).toContain("w-24");
		expect(classes).not.toContain("w-full");
		expect(classes).toContain("h-3");
	});

	it("defaults a list placeholder to the full width, once", () => {
		expect(skeletonBarClasses()).toBe("h-4 w-full rounded-sm");
	});
});

describe("quiet chip", () => {
	/* The composer sits on a tonal ground, so its disclosures are text plus states
	 * rather than a second fill and border. The change is paint only: a quiet chip
	 * that lost its 44 pt floor would trade a visual tidy-up for a tooltip-sized
	 * target — the failure this file exists to prevent. */
	it("paints nothing at rest but keeps the full touch target", () => {
		const quiet = chipClasses({}, { quiet: true });
		expect(quiet).toContain("min-h-11");
		expect(quiet).toContain("border-transparent");
		expect(quiet).not.toContain("border-border-control");
		expect(quiet).not.toContain("bg-surface");
	});

	it("leaves the default chip unchanged", () => {
		expect(chipClasses({})).toContain("border-border-control");
		expect(chipClasses({})).toContain("bg-surface");
		expect(chipClasses({}, { quiet: true })).not.toBe(chipClasses({}));
	});
});

describe("web field overflow", () => {
	/* The rendered defect the helper exists to prevent: `scrollEnabled={false}` is a
	 * native-only prop, and react-native-web kept painting an empty field's scrollbar
	 * and resize handle at 200 % (final audit D1). */
	it("hides overflow on web only when the field has nothing to scroll", () => {
		expect(webFieldOverflow("web", false)).toBe("hidden");
		expect(webFieldOverflow("web", true)).toBeUndefined();
		expect(webFieldOverflow("ios", false)).toBeUndefined();
	});

	it("is what the field actually reads", () => {
		const source = readFileSync(
			new URL("./components/textarea.tsx", import.meta.url),
			"utf8",
		);
		expect(source).toContain("webFieldStyle(Platform.OS, scrollable)");
		expect(source).toContain("webFieldResize(platform)");
		// Web still reads `scrollable`; native reads `!empty` (see
		// `fieldScrollEnabled` and textarea-native-growth.test.ts).
		expect(source).toContain(
			"const nativeScroll = fieldScrollEnabled(Platform.OS, scrollable, empty)",
		);
		expect(source).toContain("scrollEnabled={nativeScroll}");
	});
});

/* U-07, S16/create-filled at 100%: "content 88px in a 86px box (overflow-y:
 * hidden)". The field's style height is a BORDER box, so a height computed from
 * the content's own measurement clips the last line by the border unless the
 * border is added back. */
describe("the field's painted height includes its border", () => {
	it("turns the capped content measurement into the border box", () => {
		expect(fieldBoxHeight(88, 40, 0, 88)).toBe(88 + FIELD_BORDER_Y);
		expect(fieldBoxHeight(60, 40, 0, 88)).toBe(60 + FIELD_BORDER_Y);
		expect(fieldBoxHeight(20, 40, 50, 88)).toBe(50 + FIELD_BORDER_Y);
		// The cap itself is a CONTENT budget: the painted box is two pixels taller.
		expect(fieldBoxHeight(88, 40, 0, 88)).toBeGreaterThan(88);
	});

	it("keeps the scroll decision on the CONTENT budget, not the painted box", () => {
		expect(fieldScrollsWithContent(88, 88)).toBe(false);
		expect(fieldScrollsWithContent(89, 88)).toBe(true);
	});
});

/* Design D2 / UX U4: an inset alert's one remedy. */
describe("alert action placement", () => {
	it("leaves an alert with no action exactly as it was", () => {
		expect(alertActionLayout(false, 1)).toBe("none");
		expect(alertActionLayout(false, 2)).toBe("none");
		expect(alertActionClasses("none").text).toBe("flex-row items-start gap-2");
	});
	it("trails the remedy at normal text, overlapping the alert's padding", () => {
		expect(alertActionLayout(true, 1)).toBe("trailing");
		expect(alertActionLayout(true, 1.4)).toBe("trailing");
		const trailing = alertActionClasses("trailing");
		/* -my-3 cancels the 12 pt padding: one line is 12 + 20 + 12 + 2 = 46. */
		expect(trailing.action).toContain("-my-3");
		expect(trailing.action).toContain("self-center");
		/* The message centres on the remedy, so one line shares its line. */
		expect(trailing.text).toContain("self-center");
		expect(trailing.text).toContain("flex-1");
	});
	it("stacks the remedy under the message at large text", () => {
		expect(alertActionLayout(true, 1.5)).toBe("stacked");
		expect(alertActionLayout(true, 2)).toBe("stacked");
		const stacked = alertActionClasses("stacked");
		/* A column child with flex-1 has no height to share: never here. */
		expect(stacked.text).not.toContain("flex-1");
		expect(stacked.action).toContain("self-end");
		expect(alertStacked.flexDirection).toBe("column");
	});
});

describe("badge alignment (design D1)", () => {
	it("keeps `self-start` for every existing caller", () => {
		expect(badgeClasses("neutral")).toContain("self-start");
		expect(badgeClasses("neutral")).not.toContain("self-center");
	});

	it("centres a badge trailing a centred row instead of pinning it to the top", () => {
		const centred = badgeClasses("neutral", "center");
		expect(centred).toContain("self-center");
		expect(centred).not.toContain("self-start");
		expect(centred).toContain("bg-accent-muted");
	});
});

/* TestFlight 836: "when I type the composer is not expanding in height properly
 *  so I can only see a couple lines at a time". */
describe("textareaContentCap", () => {
	const body = { bodyLine: 24, pad: 16 };
	it("keeps the shipped six-line rule for every field at or under six", () => {
		expect(textareaContentCap({ maxLines: 6, scale: 1, ...body })).toBe(
			TEXTAREA_MAX_PX,
		);
		expect(textareaContentCap({ maxLines: 3, scale: 1, ...body })).toBe(66);
		expect(textareaContentCap({ maxLines: 6, scale: 2, ...body })).toBe(264);
	});

	it("shows the composer's eight BODY lines before it scrolls", () => {
		const cap = textareaContentCap({
			maxLines: COMPOSER_FIELD_MAX_LINES,
			scale: 1,
			...body,
		});
		expect(COMPOSER_FIELD_MAX_LINES).toBe(8);
		expect(cap).toBe(8 * 24 + 16);
		/* The old rule clamped any maxLines back to 132 = (132 - 16) / 24 = 4.8
		 *  visible lines: the defect. */
		expect((cap - body.pad) / body.bodyLine).toBe(8);
	});

	it("still yields to the screen's budget (header-to-keyboard room)", () => {
		expect(
			textareaContentCap({
				maxLines: COMPOSER_FIELD_MAX_LINES,
				scale: 1,
				...body,
				maxHeightPx: 90,
			}),
		).toBe(90);
	});
});

describe("icon button", () => {
	it("an `active` button is filled with the selected-row tint, and a press still reads", () => {
		/* PR #255 design D2: the drawer's View options trigger shows a customised
		 *  view the way the desktop's does (`bg-row-selected` when `viewIsCustom`). */
		expect(iconButtonClasses({}, { active: true })).toContain(
			"bg-row-selected",
		);
		expect(iconButtonClasses({})).not.toContain("bg-row-selected");
		expect(iconButtonClasses({ pressed: true }, { active: true })).toContain(
			"bg-elevated",
		);
		expect(
			iconButtonClasses({ disabled: true }, { active: true }),
		).not.toContain("bg-row-selected");
	});
});

describe("a field clipped to one line (composer pill, R3/W3)", () => {
	it("is one line tall at the reader's scale, flush, and nothing else moves it", () => {
		for (const scale of [1, 1.5, 2]) {
			const line = 24 * scale;
			expect(singleLineFieldStyle(line)).toEqual({
				height: line,
				minHeight: line,
				maxHeight: line,
				paddingVertical: 0,
				overflow: "hidden",
			});
		}
	});

	it("exists because the one-line cap is under the line it must hold", () => {
		/* maxLines 1 caps the box at 22 x scale; the line is 24 x scale plus 16 of
		 *  padding. At 200 % that is 44 against 64: the cut the web frame showed. */
		const cap = textareaContentCap({
			maxLines: 1,
			scale: 2,
			bodyLine: 24,
			pad: 16,
		});
		expect(cap).toBe(44);
		expect(cap).toBeLessThan(24 * 2 + 16);
	});
});

describe("ask option row (ask-panel parity N2)", () => {
	it("steps the fill and thickens the edge on selection, and never fades by opacity", () => {
		const rest = choiceRowClasses();
		const pressed = choiceRowClasses({ pressed: true });
		const selected = choiceRowClasses({ selected: true });
		const disabled = choiceRowClasses({ disabled: true });
		expect(rest.row).toContain("bg-accent-wash");
		expect(rest.edge).toContain("w-0.5");
		expect(pressed.row).toContain("bg-accent-muted");
		expect(selected.row).toContain("bg-accent-muted");
		expect(selected.edge).toContain("w-1");
		/* An empty ring at rest (a square for multi-select) that fills when
		 * selected, and a semibold label: selection is shape and weight too. */
		expect(rest.indicator).toContain("rounded-full");
		expect(rest.indicator).not.toContain("bg-accent");
		expect(choiceRowClasses({ multi: true }).indicator).toContain("rounded-sm");
		expect(selected.indicator).toContain("bg-accent");
		expect(selected.label).toContain("font-semibold");
		expect(rest.label).not.toContain("font-semibold");
		/* Disabled is a colour change (components.md § 0), never opacity. */
		expect(disabled.row).toContain("bg-sunken");
		expect(disabled.label).toBe("text-ink-disabled");
		for (const state of [rest, pressed, selected, disabled]) {
			expect(`${state.row} ${state.edge} ${state.label}`).not.toContain(
				"opacity",
			);
		}
		/* A selected row that goes disabled mid-send still shows the choice. */
		const selectedBusy = choiceRowClasses({ selected: true, disabled: true });
		expect(selectedBusy.row).toContain("bg-accent-muted");
		expect(selectedBusy.edge).toContain("bg-accent");
	});

	it("keeps every text pair on the row at 4.5:1 or better, in both themes", () => {
		/* The numbers the PR states: ink on the two tints, the description's
		 * `ink-dim`, the ring, and the filled disc with its check. */
		const channel = (hex: string, at: number) => {
			const c = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
			return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
		};
		const luminance = (hex: string) =>
			0.2126 * channel(hex, 1) +
			0.7152 * channel(hex, 3) +
			0.0722 * channel(hex, 5);
		const ratio = (a: string, b: string) => {
			const hi = Math.max(luminance(a), luminance(b));
			const lo = Math.min(luminance(a), luminance(b));
			return (hi + 0.05) / (lo + 0.05);
		};
		for (const theme of ["light", "dark"] as const) {
			const palette = PALETTE[theme];
			for (const ground of ["accent-wash", "accent-muted"] as const) {
				expect(ratio(palette.ink, palette[ground])).toBeGreaterThanOrEqual(4.5);
				expect(
					ratio(palette["ink-dim"], palette[ground]),
				).toBeGreaterThanOrEqual(4.5);
			}
			/* The empty ring against both fills (3:1 non-text floor; muted is the
			 * pressed state), the selected disc against the selected fill, and the
			 * check on the disc. */
			expect(
				ratio(palette["border-control"], palette["accent-wash"]),
			).toBeGreaterThanOrEqual(3);
			expect(
				ratio(palette["border-control"], palette["accent-muted"]),
			).toBeGreaterThanOrEqual(3);
			expect(
				ratio(palette.accent, palette["accent-muted"]),
			).toBeGreaterThanOrEqual(3);
			expect(
				ratio(palette["on-accent"], palette.accent),
			).toBeGreaterThanOrEqual(4.5);
		}
	});
});
