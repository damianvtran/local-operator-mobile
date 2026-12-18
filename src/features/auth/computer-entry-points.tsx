import { ChevronDown, ChevronsUpDown } from "lucide-react-native";
import { useEffect, useState } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import { Path, Svg } from "react-native-svg";
import { type RouteProfile, routeLabel } from "@/connection";
import type { SavedComputer } from "@/connection/saved-computers";
import {
	type ComputerEntry,
	computerEntry,
	ENTRY_DOT_TOKEN,
	entryHealthWord,
	headerChipShowsChevron,
	SWITCH_COMPUTER_ACTION,
} from "@/features/auth/computer-entry";
import { useComputerSwitcher } from "@/features/auth/computer-switcher-sheet";
import {
	useConnection,
	useConnectionState,
} from "@/features/auth/connection-provider";
import {
	ENTRY_HEALTH_MARK,
	type EntryHealthMark,
	MARK_BOX,
	MARK_STROKE,
	MARK_VIEW_BOX,
	scaledMarkBox,
	scaledMarkSize,
} from "@/features/auth/entry-health-marks";
import {
	readSavedComputers,
	readStoredRadientAccount,
} from "@/features/auth/tunnel-storage";
import { webRelayNameOverride } from "@/features/auth/web-relay-name";
import { CONTROL, ROLE, SURFACE } from "@/ui/a11y";
import { useTokenColor } from "@/ui/appearance";
import {
	middleFit,
	sansTextWidthDp,
	textWidthDp,
} from "@/ui/components/list-row-meta";
import { NavigationMark } from "@/ui/components/navigation-mark";
import { TOUCH_FLOOR, useLayout } from "@/ui/layout";
import { useTextScale } from "@/ui/text-scale-provider";
import { CONTROL_HEIGHTS, TYPE_STEPS } from "@/ui/tokens.gen";

/**
 * The switcher's two navigation entry points — the Home header chip and the
 * drawer footer's workspace row. Why both exist, and what they say, is decided in
 * `computer-entry.ts`; this file only paints it and calls the ONE sheet's
 * `open()`. Neither renders a list of its own.
 */

/** The entry state from the store, read the way every other surface reads it. */
export function useComputerEntry(): ComputerEntry {
	const computers = useConnectionState((state) => state.discoveredComputers);
	const tunnelId = useConnectionState((state) => state.tunnelId);
	const route = useConnectionState((state) => state.route);
	const phase = useConnectionState((state) => state.phase);
	const surface = useConnectionState((state) => state.surface);
	const computerId = useConnectionState((state) => state.computerId);
	const hidden = useConnectionState((state) => state.hiddenTunnelIds);
	const { transient } = useConnection();
	const [registry, setRegistry] = useState<{
		saved: SavedComputer[];
		account: string | null;
		route: RouteProfile | null;
	}>({ saved: [], account: null, route: null });
	// Scope snapshots to the route before rendering, and fence late reads. A health
	// transition on the SAME route retains its label while refreshing metadata;
	// clearing it on every re-mint would flash the raw address over the saved name.
	// The sheet uses the same account-scoped switcherSections selector.
	//
	// WHY `phase` IS IN THE DEPENDENCY LIST, since it re-reads secure storage each
	// time (review round 2, nit). It is not a refresh for its own sake: the guard
	// below renders the saved list only while `registry.route === route` is the SAME
	// object, and a re-mint REBUILDS that object, so without a read on the phase
	// that follows it the snapshot would stop matching and the chip would fall back
	// to the raw address mid-connect — the exact flash this comment warns about, and
	// the one QA would see as a label change during connect. Two reads per connect
	// on a body press is the price; `readSavedComputers` is one keychain read plus a
	// JSON parse, and the alternative (caching a signature) re-reads anyway to learn
	// the signature has not changed.
	// biome-ignore lint/correctness/useExhaustiveDependencies: route, phase, id and hidden are registry invalidation triggers.
	useEffect(() => {
		let live = true;
		void Promise.all([readSavedComputers(), readStoredRadientAccount()]).then(
			([saved, account]) => {
				if (live) setRegistry({ saved, account, route });
			},
		);
		return () => {
			live = false;
		};
	}, [route, phase, computerId, hidden]);
	const entry = computerEntry({
		computers,
		tunnelId,
		route,
		phase,
		surface,
		transientCause: transient?.cause ?? null,
		saved: registry.route === route ? registry.saved : [],
		computerId,
		radientAccount: registry.route === route ? registry.account : null,
	});
	if (entry.kind === "computer" && route?.mode === "custom") {
		const webName = webRelayNameOverride();
		if (webName && entry.name === routeLabel(route)) {
			return {
				...entry,
				name: webName,
				accessibilityLabel: `Computer: ${webName}, ${entryHealthWord(entry.health)}. ${SWITCH_COMPUTER_ACTION}`,
			};
		}
	}
	return entry;
}

/**
 * The mark's TYPE SIZE and SLOT at a text scale — one function, because the chip
 * and the drawer row must not disagree about a status mark's geometry.
 *
 * The mark follows the text it sits beside: it was pinned at a fixed 12 pt in a
 * 12 × 16 box while the name doubled, so at 200 % the status mark was half the
 * name's step and the drawer row's health WORD — `text-meta`, a chrome step
 * capped at 1.5x — barely moved (design round 2, D9). `meta` is the step both
 * take at 100 %; the cap is deliberately not applied here, because this is
 * status content rather than chrome.
 */
const markGeometry = (scale: number) => {
	const fontSize = scaledMarkSize(
		TYPE_STEPS.meta.size,
		scale,
		Platform.OS === "web",
	);
	return {
		fontSize,
		box: {
			width: scaledMarkBox(MARK_BOX.width, scale),
			height: scaledMarkBox(MARK_BOX.height, scale),
		},
	};
};

/**
 * The visible status mark: a glyph the shipped face covers, or paths drawn here.
 *
 * Decoration for assistive technology: the health WORD is in the control's
 * accessible name, and sighted readers get a distinct shape (U-03). Which kinds
 * are drawn and why is in `entry-health-marks.ts` — the short version is that
 * Figtree ships the Latin subset, and ✓ ↪ Ⅱ are not in it.
 */
const HealthMark = ({
	entry,
	fontSize,
	box,
}: {
	entry: ComputerEntry;
	fontSize: number;
	box: { width: number; height: number };
}) => {
	const colour = useTokenColor(
		entry.kind === "computer" ? ENTRY_DOT_TOKEN[entry.health.kind] : "ink-dim",
	);
	const mark: EntryHealthMark | null =
		entry.kind === "computer" ? ENTRY_HEALTH_MARK[entry.health.kind] : null;
	if (mark === null) return null;
	// U-03 deliberately rejects an accessible name as a visible carrier: the mark
	// itself has to differ in shape, not only in hue.
	if (mark.form === "text")
		return (
			<Text
				aria-hidden
				style={{
					color: colour,
					width: box.width,
					height: box.height,
					fontSize,
					lineHeight: box.height,
					textAlign: "center",
					flexShrink: 0,
				}}
			>
				{mark.glyph}
			</Text>
		);
	/* A drawn mark's carrier is the SHAPE: the audit's probe counts an `svg` child
	 * as an image carrier, so the hue here is never the only signal. */
	return (
		<View
			aria-hidden
			style={{
				width: box.width,
				height: box.height,
				alignItems: "center",
				justifyContent: "center",
				flexShrink: 0,
			}}
		>
			<Svg
				width={box.width}
				height={box.height}
				viewBox={`0 0 ${MARK_VIEW_BOX} ${MARK_VIEW_BOX}`}
			>
				{mark.paths.map((d) => (
					<Path
						key={d}
						d={d}
						stroke={colour}
						strokeWidth={MARK_STROKE}
						strokeLinecap="round"
						strokeLinejoin="round"
						fill="none"
					/>
				))}
			</Svg>
		</View>
	);
};

/**
 * The Home header's chip: `● Mac mini ▾`, or "Choose a computer".
 *
 * It replaced the "… — choose a computer" text label in the same slot and keeps
 * that label's two constraints (`header-fit.ts`, design round 9, D24):
 *  - The floor on BOTH axes. Beside the bell at 320 pt / 200 % text the flex row
 *    shrinks this control first, and without a width floor it measured 36.4 pt.
 *  - ONE pre-fitted line (`middleFit`), never a wrap: the header's height is fixed
 *    and a wrapped name broke a host inside its port (design D3).
 * At the same type step the bell drops its count pill, the chip drops its chevron
 * (`headerChipShowsChevron`), so the width goes to the name.
 */
/**
 * The home chip's label, fitted to its slot: whole when it fits; a host:port
 * keeps both ends (`middleFit`, its port is the identifying half); any other
 * name keeps its HEAD and loses its tail, the direction a reader scans.
 */
const HOST_PORT = /:\d+$/;

export const headerChipFit = (
	label: string,
	budgetDp: number,
	scale: number,
): string => {
	if (textWidthDp(label, scale) <= budgetDp) return label;
	if (HOST_PORT.test(label)) return middleFit(label, budgetDp, scale);
	const glyphs = [...label];
	const room = budgetDp - textWidthDp("…", scale);
	let head = "";
	for (const glyph of glyphs) {
		if (textWidthDp(head + glyph, scale) > room) break;
		head += glyph;
	}
	return `${head.trimEnd()}…`;
};

export function HeaderSessionTitle({
	title,
	onPress,
	testID,
	brandMark = false,
	accessibilityHint,
}: {
	title: string;
	onPress: () => void;
	testID: string;
	brandMark?: boolean;
	accessibilityHint?: string;
}) {
	const { effectiveScale } = useTextScale();
	const [nameWidth, setNameWidth] = useState(0);
	return (
		<Pressable
			accessibilityRole={ROLE.button}
			accessibilityLabel={title}
			accessibilityHint={accessibilityHint}
			onPress={onPress}
			testID={testID}
			className="min-w-0 flex-1 flex-row items-center gap-2 rounded-md border border-border-control px-3"
			style={{ minHeight: TOUCH_FLOOR, minWidth: TOUCH_FLOOR }}
		>
			{brandMark ? (
				<View testID={SURFACE.homeBrandMark}>
					<NavigationMark size={CONTROL_HEIGHTS.icon.icon} />
				</View>
			) : null}
			<View
				className="min-w-0 flex-1"
				onLayout={(event) => setNameWidth(event.nativeEvent.layout.width)}
			>
				<Text className="text-mono-sm text-ink" numberOfLines={1}>
					{nameWidth > 0
						? headerChipFit(title, nameWidth, effectiveScale)
						: title}
				</Text>
			</View>
		</Pressable>
	);
}

export function HeaderComputerChip({
	testID,
	brandMark = false,
}: {
	testID: string;
	/** Lead with the app's brand mark (home header only). INSIDE the pressable,
	 *  so a tap on the mark opens the switcher like a tap on the name (UX U2),
	 *  and decorative: the chip's label already names the destination. The
	 *  caller owns the yield rule (narrow phones, large text). */
	brandMark?: boolean;
}) {
	const entry = useComputerEntry();
	const { open } = useComputerSwitcher();
	const { effectiveScale } = useTextScale();
	const [nameWidth, setNameWidth] = useState(0);
	const ink = useTokenColor("ink-dim");
	const label = entry.kind === "computer" ? entry.name : entry.label;
	const geometry = markGeometry(effectiveScale);
	return (
		<Pressable
			accessibilityRole={ROLE.button}
			accessibilityLabel={entry.accessibilityLabel}
			onPress={() => open()}
			testID={testID}
			/* `border-control`, not `panel-edge`: in the LIGHT palette `panel-edge` IS
			 *  `hairline` (#dad5cb), measured 1.25:1 on the canvas — no capsule at all.
			 *  At 200 % the chevron is dropped, so this edge is the only affordance the
			 *  chip has (D8). `border-control` is the kit's own control-edge pair (the
			 *  role `input` and `Button` outline already use): 3.42:1 light on canvas,
			 *  3.65:1 on `surface`; 3.93:1 and 3.58:1 dark.
			 *
			 *  A ROUNDED RECTANGLE with a real inset (operator feedback, build 453;
			 *  design spec §1). As a capsule at 44 pt the radius was 22 and, with no
			 *  horizontal padding, the health mark's ink sat 2.5 pt from the edge.
			 *  `rounded-md` (10 pt) is the kit's control/field radius — a different
			 *  family from the composer's pill below it, so the screen is no longer
			 *  bookended by two capsules — and `px-3` is `CONTROL_HEIGHTS.sm.paddingX`
			 *  (12 pt), the kit's small-control inset. The 44 pt floor is unchanged. */
			className="min-w-0 flex-1 flex-row items-center gap-2 rounded-md border border-border-control px-3"
			style={{ minHeight: TOUCH_FLOOR, minWidth: TOUCH_FLOOR }}
		>
			{brandMark ? (
				/* The existing asset at the kit's icon glyph step (20 pt), never a
				 *  redraw (`native-interaction-guidelines.md`); the repo carries no
				 *  heavier small-size cut of it (design D3). `NavigationMark` hides
				 *  itself from assistive tech. */
				<View testID={SURFACE.homeBrandMark}>
					<NavigationMark size={CONTROL_HEIGHTS.icon.icon} />
				</View>
			) : null}
			<HealthMark entry={entry} {...geometry} />
			{/* The slot must stretch independently of its painted string: measuring
			 * the Text feeds its ellipsis back into the next layout and shrinks it. */}
			<View
				className="min-w-0 flex-1"
				onLayout={(event) => setNameWidth(event.nativeEvent.layout.width)}
			>
				{/* The header chip now gets the width the mark, badge and gear used to
				 *  take (record §2.4), so the full "Mac – Local Operator" fits at 393 pt.
				 *  When it still does not (320 pt, 200 %), the head is what a reader
				 *  scans for — the machine's own name — so the fit keeps the HEAD and
				 *  elides the TAIL (D-H1: the middle fit painted "M… Operator", which
				 *  names nothing). A host:port label keeps its port via `middleFit`. */}
				<Text className="text-mono-sm text-ink-muted" numberOfLines={1}>
					{nameWidth > 0
						? headerChipFit(label, nameWidth, effectiveScale)
						: label}
				</Text>
			</View>
			{headerChipShowsChevron(effectiveScale) ? (
				<ChevronDown size={14} strokeWidth={2.5} color={ink} aria-hidden />
			) : null}
		</Pressable>
	);
}

/**
 * Where focus goes when the switcher sheet closes, for an opener that lives in
 * the conversations pane: candidates in priority order, the first that can
 * actually TAKE focus wins (`Sheet`'s `returnFocusTestID`).
 *
 * WHY (review round 1, R3). On a phone the pane is a drawer that closes in the
 * same press, so its opener is unmounted by the time the sheet dismisses and
 * the Home header chip is the nearest surviving switcher: focus returns there.
 * In the split layout the pane never leaves and the chip is NOT rendered (one
 * switcher per screen, visual audit D12) — naming the chip there sent the
 * sheet's `querySelector` after nothing and left focus on `body`. So split
 * returns focus to the control that opened the sheet.
 *
 * WHY A CHAIN ON A PHONE (UX round 1, U2). "The chip is not rendered" is not
 * only the split layout: a session screen has no chip either, so drawer →
 * switcher → Escape left `:focus` matching nothing. Whether the chip exists is
 * a fact about the screen underneath at DISMISSAL time, which this opener
 * cannot know when it opens, so it names a fallback order instead of guessing:
 * the chip, then the opener itself (still there when the pane did not close),
 * then the control that opened the drawer — the one control every drawer
 * screen renders (`WorkspaceDrawerButton`, under its session and Home ids).
 */
export const switcherFocusReturn = (
	split: boolean,
	openerTestID: string,
): string | readonly string[] =>
	split
		? openerTestID
		: [
				CONTROL.computersButton,
				openerTestID,
				CONTROL.sessionBack,
				CONTROL.homeSidebar,
			];

/** The drawer row's name step, expressed as the scale `sansTextWidthDp` takes
 *  (it measures at `meta`): the shipped face scaled from meta to body-sm. */
const drawerNameWidthDp = (text: string, scale: number) =>
	sansTextWidthDp(
		text,
		(scale * TYPE_STEPS["body-sm"].size) / TYPE_STEPS.meta.size,
	);

/** The gap between the name and its health word: the row's `gap-2`. */
const DRAWER_ROW_GAP = 8;

/**
 * What the drawer row paints in the slot the name and the health word share.
 *
 * THE NAME HAS PRIORITY; THE WORD DROPS FIRST (design round 1 D1, QA round 2
 * Q2). The word used to be `shrink-0` beside a `flex-1` name, so the name paid
 * for every missing point: at 320 pt it read `1…210` beside a whole
 * "· Online", at 320 pt / 200 % it was 0 pt wide, and in the loading state the
 * unshrinkable "· Checking…" ran out of the row and over the Team Bridge
 * button (the web audit's U-08 on S15/loading at 200 %). The name is what
 * tells two computers apart; the state is already carried by the leading
 * health mark's shape and, in full, by the control's accessible name. So the
 * word is painted only when the WHOLE name fits beside it, and dropped whole
 * otherwise — never clipped, because half a status word reads as a different
 * word. Pure, so the rule is pinned without a renderer.
 *
 * `slotDp === 0` is "not measured yet": the first frame paints both, which is
 * the settled result in the common case, so nothing moves when the width lands.
 */
export const drawerRowFit = (
	label: string,
	word: string | null,
	slotDp: number,
	scale: number,
	wordFontSize: number,
): { name: string; word: string | null } => {
	if (slotDp <= 0) return { name: label, word };
	if (word !== null) {
		const wordDp = sansTextWidthDp(word, wordFontSize / TYPE_STEPS.meta.size);
		if (drawerNameWidthDp(label, scale) + DRAWER_ROW_GAP + wordDp <= slotDp)
			return { name: label, word };
	}
	/* A whole name that fits is painted whole; the margin is for a CUT only. */
	if (drawerNameWidthDp(label, scale) <= slotDp)
		return { name: label, word: null };
	return {
		name: middleFit(
			label,
			slotDp * (1 - DRAWER_CUT_MARGIN),
			scale,
			drawerNameWidthDp,
		),
		word: null,
	};
};

/**
 * Headroom a CUT name keeps inside its slot (it matters on the web, which paints
 * the cut string; native truncates the raw name itself, `drawerRowName`).
 *
 * Measured on TestFlight 883 (Ola, 430 pt, design D9): in the 281 pt slot the
 * fit produced `ip-192-16…ca-central-1.compute.internal`, which the shared sans
 * advance table puts at 254.2 pt. It painted as
 * `ip-192-16…ca-central-1.compute.inte…`, i.e. the full string needed the slot
 * plus the dropped "rnal" net of the second ellipsis (14.2 pt by the same
 * table): about 295 pt, so the table under-counts this hyphen- and digit-heavy
 * string by ~14 % (254.2 / 295.2 = 0.86). The design asked for 6 %, which this
 * measurement shows would still paint two ellipses. Only a CUT name gets the
 * margin; a whole name that fits is painted whole.
 */
const DRAWER_CUT_MARGIN = 0.14;

/**
 * What the drawer row's name `Text` paints, by platform (design D9).
 *
 * Native truncates in the middle itself, once and from the real glyph widths,
 * so it is handed the RAW name with `ellipsizeMode="middle"`; `drawerRowFit`
 * still decides there whether the health word fits. The web ignores
 * `ellipsizeMode`, which is the only reason the string fit exists, so the web
 * paints the pre-fitted name.
 */
export const drawerRowName = (
	label: string,
	fit: { name: string },
	os: string,
): { text: string; ellipsizeMode: "middle" | "tail" } =>
	os === "web"
		? { text: fit.name, ellipsizeMode: "tail" }
		: { text: label, ellipsizeMode: "middle" };

/**
 * The drawer footer's workspace row: `● Mac mini · Online ⇅`.
 *
 * This is the "bottom of the navigation" the operator asked for: the app has no
 * tab bar, so the drawer's footer is where navigation ends, and the workspace
 * row is where a Slack-shaped app puts "which one am I in". It replaced the plain
 * "Computers" route button in the same slot; managing computers stays reachable
 * from the sheet ("Add a computer") and from Settings.
 *
 * The health WORD is painted here, not only spoken: the drawer has the width the
 * header does not — when it has it. The name pre-fits to one line like the
 * header's and keeps priority; the word is dropped whole when the name would
 * otherwise be cut (`drawerRowFit`). The name uses Figtree Medium:
 * that is the shipped face the shared sans advance table was measured from,
 * scaled from its meta size to body-sm rather than charged the mono advance.
 */
/** The drawer row's name box (design round 1, D12): sized to its text and
 *  shrinkable, never growing, so the health word sits right after it. */
export const DRAWER_ROW_NAME_CLASS =
	"min-w-0 shrink text-body-sm font-medium text-ink";

/** The drawer row's measured slot (name + word). Exported so the D12 test can
 *  find the box and prove it holds ONLY the name and the word: its `gap-2` is
 *  the `DRAWER_ROW_GAP` that `drawerRowFit` budgets, once (PR #252 R1-1). */
export const DRAWER_ROW_SLOT_CLASS =
	"min-w-0 flex-1 flex-row items-center gap-2";

export function DrawerComputerRow({
	testID,
	onNavigate,
}: {
	testID: string;
	/** Closes the drawer first, as every footer route does, so the sheet rises
	 *  over Home rather than over a closing overlay. */
	onNavigate?: () => void;
}) {
	const entry = useComputerEntry();
	const { open } = useComputerSwitcher();
	const { split } = useLayout();
	const { effectiveScale } = useTextScale();
	const [nameWidth, setNameWidth] = useState(0);
	const ink = useTokenColor("ink-dim");
	const label = entry.kind === "computer" ? entry.name : entry.label;
	const geometry = markGeometry(effectiveScale);
	const fit = drawerRowFit(
		label,
		entry.kind === "computer" ? `· ${entryHealthWord(entry.health)}` : null,
		nameWidth,
		effectiveScale,
		geometry.fontSize,
	);
	const painted = drawerRowName(label, fit, Platform.OS);
	return (
		<Pressable
			accessibilityRole={ROLE.button}
			accessibilityLabel={entry.accessibilityLabel}
			onPress={() => {
				onNavigate?.();
				open({ returnFocusTestID: switcherFocusReturn(split, testID) });
			}}
			testID={testID}
			/* BORDERLESS (visual audit D11, and the standing direction that the
			 *  sidebar is dense and borderless). The row used to be a bordered,
			 *  filled chip — a second boxed control stacked on the destinations bar,
			 *  which is what made the footer read as three bands. The affordance is
			 *  carried by what a switcher row is everywhere else: the health mark,
			 *  the name, and the up/down chevrons at the trailing edge. `px-2`
			 *  aligns the mark with the destination icons below it. */
			className="w-full flex-row items-center gap-2 rounded-md px-2"
			style={{ minHeight: TOUCH_FLOOR }}
		>
			<HealthMark entry={entry} {...geometry} />
			{/* ONE measured slot for the name AND the word (`drawerRowFit`). It must
			 * stretch independently of what it paints: measuring the Text feeds its
			 * ellipsis back into the next layout and shrinks it, and measuring only
			 * the name's share would let the word's presence decide its own fit. */}
			<View
				className={DRAWER_ROW_SLOT_CLASS}
				onLayout={(event) => setNameWidth(event.nativeEvent.layout.width)}
			>
				{/* `min-w-0 shrink`, NOT `flex-1` (design round 1, D12). A growing name
				 *  box pushed the health word to the slot's far end: on Ola's 430 pt
				 *  frame, once D4/D9 let the word show, the name's ink ended at x 139
				 *  and "· Online" began at x 249, a ~110 pt gap with a leading `·`
				 *  that belonged to nothing. The name now takes only its own width,
				 *  so the word follows it as one phrase, and still shrinks (and
				 *  ellipsizes, middle on native) when the slot is short.
				 *  NOTHING may follow the word in this box (PR #252 agent review
				 *  R1-1): the box is already `flex-1`, so ⇅ stays at the trailing
				 *  edge and the free space falls after the word on its own. A third
				 *  child, even an empty spacer, is charged this box's `gap-2` by Yoga
				 *  (and CSS `gap`), so the name and word would get 8 dp less than the
				 *  slot `drawerRowFit` measured, and a name it judged whole would be
				 *  cut. */}
				<Text
					className={DRAWER_ROW_NAME_CLASS}
					numberOfLines={1}
					ellipsizeMode={painted.ellipsizeMode}
				>
					{painted.text}
				</Text>
				{fit.word !== null ? (
					<Text
						/* `text-meta` for the step's line box and weight, with the size taken
						 *  from `markGeometry`: `meta` is a CHROME step, capped at 1.5x, so the
						 *  word a low-vision reader needs stopped scaling while the name doubled
						 *  (D9). The cap is about chrome labels, not status content. */
						className="shrink-0 text-meta text-ink-muted"
						style={{ fontSize: geometry.fontSize }}
					>
						{fit.word}
					</Text>
				) : null}
			</View>
			<ChevronsUpDown size={16} strokeWidth={2} color={ink} aria-hidden />
		</Pressable>
	);
}
