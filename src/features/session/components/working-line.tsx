import { memo, useEffect, useState, useSyncExternalStore } from "react";
import { Text, View } from "react-native";
import { elapsedLabel } from "@/lib/format";
import { useReducedMotion } from "@/ui/components";
import { TEXT_END_CLASS } from "@/ui/direction";

/**
 * The standalone progress indicator for the session's non-portrait status
 * surfaces. Portrait surfaces — sessions AND the startup transcript — show their
 * live intent on the turn bar in the transcript (`LiveTurnBar` before a real row
 * carries the turn) and put Stop in the composer: a second row beside the bar is
 * the duplicate the operator reported.
 *
 * **`startedS === null` renders no digits, and `0` renders `0s`.** The wire says
 * whether an instant EXISTS: `null` is a phase the server has no honest instant
 * for, while `0.0` is the phase edge the server watched begin. Gating on
 * `startedS > 0` instead conflated the two and blanked the clock for the whole
 * life of any phase the app watched start — including a single running tool call,
 * which is the "is this stuck?" reading the clock exists for. The clock's slot
 * stays reserved either way, so withholding cannot reflow the label.
 */
export type WorkingLineProps = {
	/** The verb the runtime supplied, or the optimistic startup label. */
	activity: string;
	/** Seconds the current phase has been running, or `null` when the server said
	 *  it has no instant for it. */
	startedS: number | null;
	/** Short landscape: the same three parts on a tighter vertical pad, so the line
	 *  stays whole (it is the one in-progress indicator) while giving a line of the
	 *  screen back to the transcript. */
	compact?: boolean;
	testID?: string;
};

/** The braille spinner the TUI uses everywhere it says "running". A text glyph,
 *  not an icon font: it survives every system font. */
const SPINNER = ["⣾", "⣽", "⣻", "⢿", "⡿", "⣟", "⣯", "⣷"];

const SPINNER_MS = 80;

/** The reduced-motion rest frame. NOT a full braille cell: in a still, `⣿` at
 *  13 px in the gutter reads as a drag grip (design D5); an ellipsis reads as
 *  "in progress" with nothing moving. */
const SPINNER_REST = "…";

/* ------------------------------------------------------------ the phase clock */

/**
 * ONE clock for every place on the screen that says how long the current phase
 * has run: the header's "Working · 12s" and this line's `12s` (design D2, UX U1).
 * They used to disagree because the header re-rendered only when a projection
 * frame arrived while the line ticked on its own interval; a long silent tool
 * call left the header at its last value while the line counted on.
 *
 * Each `(activity, startedS)` seed gets ONE anchor instant, shared by every
 * reader of that seed, and every reader re-renders off ONE ticker, so two
 * readers of the same phase compute the same number from the same two inputs.
 * The anchor is reference-counted by mounted readers and dropped with the last
 * one: a later turn that happens to carry the same seed (`thinking`, `0`) must
 * start from its own instant, not inherit a stale one. The ticker runs only
 * while someone reads it, and its tick re-renders only the readers — never the
 * screen around them.
 */
type Anchor = { at: number; readers: number };
const anchors = new Map<string, Anchor>();
const clockListeners = new Set<() => void>();
let clockNow = Date.now();
let ticker: ReturnType<typeof setInterval> | null = null;

const subscribeClock = (listener: () => void): (() => void) => {
	clockListeners.add(listener);
	if (ticker === null) {
		clockNow = Date.now();
		ticker = setInterval(() => {
			clockNow = Date.now();
			for (const each of clockListeners) each();
		}, 1000);
	}
	return () => {
		clockListeners.delete(listener);
		if (clockListeners.size === 0 && ticker !== null) {
			clearInterval(ticker);
			ticker = null;
		}
	};
};
const subscribeNothing = () => () => {};
const readClock = () => clockNow;

const anchorFor = (key: string): Anchor => {
	let anchor = anchors.get(key);
	if (anchor === undefined) {
		anchor = { at: Date.now(), readers: 0 };
		anchors.set(key, anchor);
	}
	return anchor;
};

/**
 * Seconds the current phase has run: the wire's age at the seed plus whole
 * seconds since this client first saw that seed. `null` in, `null` out — the
 * server said it has no instant, and the reader must not invent one.
 *
 * `activity` is part of the seed because a NEW PHASE AT THE SAME AGE must
 * re-anchor: "thinking for 40s" and "responding for 40s" are different phases.
 */
export const usePhaseElapsed = (
	activity: string,
	startedS: number | null,
): number | null => {
	const key = startedS === null ? null : `${activity}\u0000${startedS}`;
	const now = useSyncExternalStore(
		key === null ? subscribeNothing : subscribeClock,
		readClock,
		readClock,
	);
	useEffect(() => {
		if (key === null) return;
		const anchor = anchorFor(key);
		anchor.readers += 1;
		return () => {
			anchor.readers -= 1;
			if (anchor.readers === 0 && anchors.get(key) === anchor)
				anchors.delete(key);
		};
	}, [key]);
	if (key === null || startedS === null) return null;
	const anchor = anchorFor(key);
	return startedS + Math.max(0, Math.floor((now - anchor.at) / 1000));
};

const WorkingLineImpl = ({
	activity,
	startedS,
	compact = false,
	testID,
}: WorkingLineProps) => {
	const [frame, setFrame] = useState(0);
	const elapsed = usePhaseElapsed(activity, startedS);
	// Honoured rather than ignored: the spinner is the one thing on the screen that
	// moves without the reader asking it to, and reduced motion caps motion while
	// keeping the state legible (the label and the clock carry the meaning).
	const reduceMotion = useReducedMotion();

	useEffect(() => {
		const spin = setInterval(
			() => setFrame((current) => current + 1),
			SPINNER_MS,
		);
		return () => clearInterval(spin);
	}, []);

	if (activity.length === 0) return null;
	const clock = elapsed === null ? "" : elapsedLabel(elapsed);
	const glyph = reduceMotion ? SPINNER_REST : SPINNER[frame % SPINNER.length];

	return (
		<View
			className={
				compact
					? "flex-row items-center gap-2 px-4 py-1"
					: "flex-row items-center gap-2 px-4 py-2"
			}
			accessibilityRole="progressbar"
			accessibilityLabel={clock === "" ? activity : `${activity}, ${clock}`}
			accessibilityLiveRegion="polite"
			testID={testID}
		>
			<Text className="shrink-0 font-mono text-mono text-accent" aria-hidden>
				{glyph}
			</Text>
			<Text
				className="min-w-0 flex-1 text-body-sm text-ink-muted"
				numberOfLines={1}
			>
				{activity}
			</Text>
			{/* The clock's intrinsic reference reserves space on native as well as web.
			    A changing number must not re-clip the label (`59m 59s` →
			    `1h`), which reads as the screen twitching. */}
			<PhaseClock clock={clock} />
		</View>
	);
};

/**
 * Memoised so the screen's per-frame re-renders (the relay re-sends the whole
 * projection ~10x a second while a turn streams) reach this row only when its own
 * inputs change. The spinner ticks in this component's OWN state and the clock
 * re-renders only its readers (`usePhaseElapsed`), so neither re-renders the
 * screen, the dock or the transcript list.
 */
export const WorkingLine = memo(WorkingLineImpl);

/** Reserve the formatter's full minute form using real font geometry, not `ch`:
 * UniWind cannot turn browser character units into a native Yoga width. A hidden
 * reference keeps null/zero and minute→hour transitions stable without guessing
 * pixels or disabling font scaling. Longer hour readings reserve their own text;
 * this is space reservation, never a cap on the elapsed time we show. */
const PhaseClock = ({ clock }: { clock: string }) => {
	const reference = elapsedLabel(59 * 60 + 59);
	const type = `${TEXT_END_CLASS} font-mono text-mono-sm text-ink-dim tabular-nums`;
	return (
		<View className="shrink-0">
			<Text
				className={type}
				style={{ opacity: 0 }}
				aria-hidden
				accessibilityElementsHidden
				importantForAccessibility="no-hide-descendants"
			>
				{clock.length > reference.length ? clock : reference}
			</Text>
			<Text className={type} style={{ position: "absolute", top: 0, end: 0 }}>
				{clock}
			</Text>
		</View>
	);
};
