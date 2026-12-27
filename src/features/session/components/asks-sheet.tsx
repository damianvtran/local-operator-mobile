// biome-ignore-all lint/suspicious/noArrayIndexKey: the settled record's question list is regenerated whole on every render — a parsed detail, not an editable collection — so position IS the identity, the case React's own key docs exempt. A content-derived key would be recomputed every frame to produce the same value.
import { ArrowUpRight, Check } from "lucide-react-native";
import {
	memo,
	type ReactNode,
	useCallback,
	useEffect,
	useId,
	useMemo,
	useReducer,
	useRef,
	useState,
} from "react";
import {
	AccessibilityInfo,
	findNodeHandle,
	Keyboard,
	PanResponder,
	Platform,
	Pressable,
	Text,
	TextInput,
	useWindowDimensions,
	View,
} from "react-native";
import { useStore } from "zustand";

import type {
	AskOption,
	AskQuestion,
	Capabilities,
	PendingAsk,
	SessionSummary,
} from "@/contracts";
import {
	useListState,
	useLocaleFrame,
} from "@/features/auth/connection-provider";
import {
	type AskPairingState,
	askProofForecast,
	askProofOutcomeKind,
	deliverAskAnswer,
	readAskPairingState,
	relaySupportsAskProof,
	signAskAnswerProof,
} from "@/features/operator-pairing/ask-answer-proof";
import {
	approvalNoticeShown,
	type CardMode,
	cardMode,
	chipAnswer,
	copyableAnswer,
	draftHasContent,
	foldedQuestions,
	footerFit,
	isLateAnswerable,
	proofOutcomeNoticeKeys,
	questionDone,
	refusalFor,
	sendLabel,
	skippableQuestion,
	titleScrolledOff,
} from "@/features/session/ask-answer";
import {
	askDraftKeyFor,
	dropAskDraft,
	readAskDraft,
	retainAskDrafts,
	secretQuestionIds,
	writeAskDraft,
} from "@/features/session/ask-drafts";
import {
	type AfterState,
	afterAdvance,
	afterSent,
	autoCloseAllowed,
	CAUGHT_UP_CLOSE_MS,
	currentAskId,
	NEXT_LINE_MS,
	newArrivals,
	type QueueView,
	SENT_HOLD_MS,
	SENT_HOLD_SCREEN_READER_MS,
	stepperState,
	swipeStep,
} from "@/features/session/ask-queue";
import {
	acknowledgeAskArrivals,
	askSheetPresence,
	registerOpenAskSheet,
} from "@/features/session/ask-sheet-presence";
import { askStateReading } from "@/features/session/ask-state";
import {
	type AskOther,
	answeredPairs,
	askActions,
	askBands,
	askProgress,
	askResponseBody,
	askSheetTitle,
	asksPopulationSignature,
	asksReadFailureLine,
	DISMISS_REASONS,
	type DismissReason,
	dismissNeedsReason,
	durationLabel,
	EMPTY_OTHER,
	hasOtherDoor,
	isAnswerable,
	isLapsed,
	isOutstanding,
	orderedForDisplay,
	outstandingAsks,
	questionIsAnswered,
	questionsWaitingLabel,
	READ_FAILED,
	readFailureNotice,
	unansweredQuestions,
	waitingAsks,
} from "@/features/session/asks";
import {
	drawnRows,
	type ExpansionChoice,
	reduceExpansion,
	shownExpansion,
} from "@/features/session/asks-open-policy";
import {
	type KeyboardFrame,
	useKeyboardFrameValue,
} from "@/features/session/keyboard-frame";
import { sessions as projectionStore } from "@/features/session/runtime";
import { type NoParamKey, t } from "@/i18n";
import type { CommandBody, RelayEndpoints } from "@/relay";
import {
	askAnswerFieldId,
	askDismissReasonId,
	askFieldId,
	askOtherFieldId,
	askOtherId,
	askQuestionId,
	askRowId,
	CONTROL,
	ROLE,
	SURFACE,
	state,
	timedOutAskRowId,
} from "@/ui/a11y";
import { useReducedMotion, useTokenColor } from "@/ui/appearance";
import { Button } from "@/ui/components/button";
import { IconButton } from "@/ui/components/icon-button";
import { Segmented } from "@/ui/components/segmented";
import { Sheet } from "@/ui/components/sheet";
import { useSheetBodyScroll } from "@/ui/components/sheet-body-scroll";
import { useIsRTL } from "@/ui/direction";
import { TOUCH_FLOOR } from "@/ui/layout";
import { LARGE_TEXT_SCALE } from "@/ui/text-scale";
import { useTextScale } from "@/ui/text-scale-provider";
import { useScreenReaderEnabled } from "@/ui/use-screen-reader";
import { choiceRowClasses, cx } from "@/ui/variants";
import { AnsweredValues } from "./answered-values";
import {
	AnswerChip,
	AskStateText,
	askStateWords,
	askStripClass,
	SecretField,
	SendBar,
	useCopyText,
} from "./ask-answer-parts";
import { AskIdFoot, useCopyAskId } from "./ask-id";
import { KeyboardDoneBar } from "./keyboard-done-bar";
import { DONE_BAR_ID } from "./keyboard-done-bar-id";

/**
 * The asks sheet — every queued ask, across conversations (design §5.3's
 * EXPANDED state, the walked queue).
 *
 * WHY A SHEET AND NOT A LIST ON THE SESSION SCREEN. An ask is durable: it
 * outlives the runtime that queued it and belongs to a CONVERSATION rather than
 * to the screen the reader happens to be on. The phone's session screen can only
 * show the asks of the session it addresses, which is exactly the case that
 * matters least — the ask the reader has not seen is the one in the
 * conversation they are not looking at. So the sheet reads the AGGREGATE route
 * (`GET /api/asks`), which is index-backed, needs no live runtime, and answers
 * the same way whether the owning runtime is alive or long gone. The frame's
 * `asks[]` is deliberately NOT the source here: its rows carry no `cwd` and no
 * reliable `session_id`, so a queue stitched from frames would silently render
 * session-less rows (E2 spec §6.4).
 *
 * THE ANSWER SURFACE IS HERE. The OPEN ask is one card at the top of the sheet
 * (the other waiting asks are one-line rows under it, settled ones under
 * "Earlier") holding the ask's own form —
 * every question of the ask together, ONE submit — because `ask_respond` is
 * atomic per ask: the wire refuses a partial map, so a wizard would have to
 * hold the answers anyway, and a form is what makes "you have answered 2 of 3"
 * visible. Answering advances the expansion to the next outstanding ask, which
 * is the walk §5.3 promises: one sitting clears asks from several conversations
 * without navigating. And the form's free-text door is explicit: every
 * non-secret question that offers options ends in the trailing `Other` row with
 * its own input (design §5.0), so a reader can answer in their own words, not
 * only with the offered options.
 *
 * NOTHING IS PERSISTED. The draft map lives in this component and dies with it —
 * that is the app's rule, not an omission (ADR 0005 §2: the queue's authority is
 * the relay and the app caches nothing for asks). Secret answers are masked
 * fields whose value never leaves the submit that carries it: no draft survives
 * a close, no retry envelope is built, and nothing is written to device storage.
 * It also means the two drafts §5.0 keeps apart cannot mix by construction: the
 * composer is never mounted into an ask's field, and this form never feeds the
 * composer.
 *
 * REFUSALS KEEP THE RELAY'S OWN SENTENCE. `expired`, `declined`-elsewhere and
 * `answered`-elsewhere all render the sentence the relay returns rather than a
 * fourth wording authored here; only a transport failure with no sentence falls
 * back to "could not reach the computer".
 */

/** How often the open sheet re-reads the aggregate as a deadline backstop — the
 *  one event the list cannot announce is a deadline passing in a conversation
 *  whose runtime is gone, where nothing publishes a frame at all. */
const BACKSTOP_MS = 20000;
/** How long a single aggregate read may hang before the sheet says so. The
 *  wait is the failure for a merely flaky connection, so the wait is what is
 *  bounded; on engines without `AbortSignal.timeout` the read is simply
 *  unbounded rather than unavailable. */
const READ_TIMEOUT_MS = 8000;
/** The countdown tick. Deadlines are stated in minutes, so a coarse one keeps
 *  the crossing within half a minute of the truth without a per-second redraw. */
const TICK_MS = 20000;

/** A capitalised sentence, like the sheet's empty state (design D4). */
const READ_TIMED_OUT = "The read timed out — the computer is not answering.";

/** The two dismissal reasons' copy, keyed by the reason the wire carries. The
 *  label is the reason; the note is what the agent will do, in the relay card's
 *  own shape (a row that names the act and states its consequence). */
const REASON_COPY = {
	moot: {
		label: "mobile.asks.dismiss_reason.moot",
		note: "mobile.asks.dismiss_reason.moot_note",
	},
	answered_in_chat: {
		label: "mobile.asks.dismiss_reason.chat",
		note: "mobile.asks.dismiss_reason.chat_note",
	},
} as const satisfies Record<
	DismissReason,
	{ label: NoParamKey; note: NoParamKey }
>;

/** The start of an ask's first question, on one line, for a collapsed row: the
 *  state sentence alone says nothing about WHICH question waits. */
const questionStart = (row: PendingAsk): string => {
	const first = Array.isArray(row.questions) ? row.questions[0] : undefined;
	return String(first?.question ?? "")
		.replace(/\s+/g, " ")
		.trim();
};

type SettleKind = "respond" | "decline" | "dismiss";
type PendingAction = { askId: string; kind: SettleKind } | null;

export type AsksSheetProps = {
	/** A hosted scope must neither read nor prune ordinary account drafts. */
	ephemeral?: boolean;
	visible: boolean;
	onClose: () => void;
	/** The relay client, or `null` while nothing is connected: the sheet then
	 *  states the read failed rather than pretending an empty queue. */
	client: RelayEndpoints | null;
	/** A session launch can seed the sheet with its projection. A captured
	 *  footer press must not use those rows after the visit has been retired. */
	canSettle?: () => boolean;
	/** The conversation this sheet was opened from, if any — its rows are not
	 *  labelled with a conversation name (the reader is already there). */
	currentSessionId?: string;
	/** Navigate to a row's conversation (and close). Absent on screens that
	 *  cannot navigate — the row then carries no such control. `askIds` are the
	 *  destination's outstanding asks this sheet is listing, i.e. the ones the
	 *  reader was just shown: the destination's dismissal is recorded against
	 *  exactly them (see `AsksOpenLedger.dismiss`). */
	onOpenConversation?: (sessionId: string, askIds: string[]) => void;
	/** The list frame's rows, for conversation names `GET /api/asks` does not
	 *  carry. Optional: without it a foreign row names its session id. */
	sessions?: readonly SessionSummary[];
	/** The ask to show EXPANDED when the sheet opens, in place of the collapsed
	 *  list. Read once, on the opening transition: it is how an auto-open puts the
	 *  head question in front of a reader who did not ask to see anything (design
	 *  D1 / UX U1), while a sheet the reader opened from the bar passes nothing and
	 *  keeps the collapsed walk. An id the read does not return expands nothing. */
	initialOpenAsk?: string | null;
	/** The conversation's own frame rows, as the projection frame that raised the
	 *  sheet already holds them. Drawn MERGED into the aggregate on every open and
	 *  live while it is up (see `drawnRows`): the aggregate carries the
	 *  `session_id`/`cwd` a frame row lacks and can answer for another
	 *  conversation, while a frame row is the question the conversation itself
	 *  still holds - and the aggregate is not always complete when the sheet is
	 *  opened by hand (issue #247). A frame row absent from the aggregate is kept
	 *  only while it is outstanding, and settlement from this sheet outranks it. */
	frameRows?: readonly PendingAsk[] | null;
	/** The sheet's FIRST read after opening failed. The screen decides what to do
	 *  (an auto-opened sheet with NOTHING drawn closes back to the bar; one that
	 *  is drawing rows stays, with the error line under the rows - round 2,
	 *  U9). `drawn` is how many rows the sheet is drawing, which is what that
	 *  decision turns on. Only the opening read reports, so a backstop or
	 *  population re-read failing later - while the reader may be mid-answer - can
	 *  never reach it. */
	onReadFailed?: (info: { drawn: number }) => void;
	/** The rows the sheet's own aggregate read returned, whenever they change. The
	 *  session screen feeds them to the ask-id chips in the prose, which is the one
	 *  place a WITHDRAWN ask can be named at all — it leaves the frame when it
	 *  settles and the transcript draws no row for it, so this read is its only
	 *  trace. Optional: a surface with no chips passes nothing and the sheet's
	 *  behaviour is unchanged. */
	onRows?: (rows: readonly PendingAsk[]) => void;
	/** Relay capabilities. Defaults to the live list store's `capabilities`
	 *  (`useListState`), which every mount shares — pass explicitly only in
	 *  hosts/tests that already hold a newer capability frame. */
	capabilities?: Capabilities;
	/** `SessionProjection.ask_proof` for `currentSessionId`. Used ONLY for rows
	 *  without their own `row.ask_proof` that belong to `currentSessionId` (or
	 *  came from its `frameRows`); a cross-session row never borrows it. When
	 *  absent, a cached snapshot for the row's own session in `sessions` is used
	 *  next (no new SSE stream); `runtime_unsupported` only once no snapshot is
	 *  arriving and none carries `ask_proof`. */
	projectionAskProof?: { counts?: unknown; reason?: unknown } | null;
	/** Navigate to pairing (`/pair`) after closing the sheet. Optional: a host
	 *  without pairing navigation (e.g. the hosted preview) omits it and the
	 *  outcome note renders without a Pair button. */
	onPairPhone?: () => void;
};

/** The recommendation as a small tag beside the option's label (spec §4). Its
 *  own word, not the old "· Recommended" suffix, whose leading dot only reads
 *  after a label on the same line. */
const RecommendedTag = () => (
	<View className="rounded-sm border border-accent-border bg-accent-muted px-1.5 py-0.5">
		<Text className="text-meta font-medium text-ink">
			{t("mobile.asks.recommended_tag")}
		</Text>
	</View>
);

/** An option row's floor: 56 pt (spec §4), above the 44 pt touch floor, because a
 *  row carries a label, a description and a tag and is the main thing a thumb
 *  chooses between. */
const CHOICE_ROW_MIN = 56;

/** The multi-line `Other` field: five lines, then it scrolls (spec §4). */
const OTHER_LINE_HEIGHT = 22;
const OTHER_MAX_LINES = 5;
const OTHER_MAX_HEIGHT = OTHER_LINE_HEIGHT * OTHER_MAX_LINES + 16;

/** The shared shell of an option row and the `Other` row: the tinted fill, the
 *  accent edge and a trailing indicator that is an empty ring (single choice) or
 *  empty square (multi-select) at rest and fills to a check when selected
 *  (`choiceRowClasses` holds the rules and the contrast numbers). Press state is
 *  read from the Pressable, so the fill steps while a finger is down. `children`
 *  is given the ink classes the state implies, so the label and its note never
 *  disagree with the fill under them. A multi-select row is a checkbox, a
 *  single-select row a radio. */
const ChoiceRow = ({
	selected,
	multi,
	disabled,
	onPress,
	accessibilityLabel,
	accessibilityHint,
	testID,
	children,
}: {
	selected: boolean;
	multi: boolean;
	disabled: boolean;
	onPress: () => void;
	accessibilityLabel: string;
	accessibilityHint?: string;
	testID?: string;
	children: (ink: { label: string; note: string }) => ReactNode;
}) => {
	const checkInk = useTokenColor("on-accent");
	return (
		<Pressable
			accessibilityRole={multi ? ROLE.checkbox : ROLE.radio}
			accessibilityLabel={accessibilityLabel}
			accessibilityHint={accessibilityHint}
			/* A checkbox reports `checked`, a radio `selected`: reading `selected`
			 *  off a checkbox told a screen reader nothing about its tick. */
			accessibilityState={
				multi
					? state({ checked: selected, disabled })
					: state({ selected, disabled })
			}
			disabled={disabled}
			onPress={onPress}
			testID={testID}
		>
			{({ pressed }) => {
				const classes = choiceRowClasses({
					selected,
					pressed,
					disabled,
					multi,
				});
				return (
					<View className={classes.row} style={{ minHeight: CHOICE_ROW_MIN }}>
						<View className={classes.edgeSlot}>
							<View className={classes.edge} />
						</View>
						<View className="min-w-0 flex-1 justify-center px-2 py-1.5">
							{children({ label: classes.label, note: classes.note })}
						</View>
						{/* The mark that makes selection more than colour; decorative
						 *  to a screen reader, which reads `selected` from the state. */}
						<View className="justify-center pe-2" aria-hidden>
							<View className={classes.indicator}>
								{selected ? (
									<Check color={checkInk} size={14} strokeWidth={3} />
								) : null}
							</View>
						</View>
					</View>
				);
			}}
		</Pressable>
	);
};

/**
 * NO ANSWER YET is ONE shared empty array. `draft.answers[id] ?? []` allocated a
 * fresh array on every sheet render, and that new identity alone re-rendered
 * every question on every keystroke.
 */
const NO_ANSWER: readonly string[] = [];

type ChoiceOptionProps = {
	question: AskQuestion;
	option: AskOption;
	on: boolean;
	disabled: boolean;
	recommended: boolean;
	/** The resolved language. `RecommendedTag` reads `t()` at call time and has
	 * no subscription of its own: the value must be a compared prop or a
	 * language switch leaves the old-language tag on this memoised row. */
	locale: string | null;
	onPick: (label: string) => void;
};

/**
 * One option row, MEMOISED on the state it draws. Typing in the question's
 * `Other` field re-renders its QuestionField but, when no tick moved, leaves
 * every option's `on`, label and disabled exactly as they were — so the option
 * Pressable is not reconciled. The same trick, one level down, as
 * QuestionField's own memo.
 */
const ChoiceOption = memo(function ChoiceOption({
	question,
	option,
	on,
	disabled,
	recommended,
	onPick,
}: ChoiceOptionProps) {
	return (
		<ChoiceRow
			selected={on}
			multi={question.multi}
			disabled={disabled}
			accessibilityLabel={option.label}
			onPress={() => onPick(option.label)}
		>
			{(ink) => (
				<>
					<View className="flex-row flex-wrap items-center gap-x-2 gap-y-0.5">
						<Text className={cx("min-w-0 shrink text-body-sm", ink.label)}>
							{option.label}
						</Text>
						{recommended ? <RecommendedTag /> : null}
					</View>
					{(option.description ?? "").length > 0 ? (
						<Text className={cx("text-meta", ink.note)}>
							{option.description}
						</Text>
					) : null}
				</>
			)}
		</ChoiceRow>
	);
});

/** One question's control: a picker of consequence-carrying options — ended by
 *  the explicit `Other` row, the free-text door of design §5.0 (a requirement,
 *  2026-10-05: every question accepts free text, not only the offered options)
 *  — or a free-text/secret field. Mirrors `PendingCard`'s option row (§13: every
 *  option carries its consequence line) without reusing the component — that
 *  one is bound to the single-slot `PendingView`, and this form is per-ask.
 *
 * MEMOISED on the values it draws: typing in question 1's `Other` field
 * changes only that question's `other`; every other question's props keep
 * their identity (NO_ANSWER while unanswered, callbacks are stable
 * dispatchers), so its option Pressables are not reconciled at all. */
const QuestionField = memo(function QuestionField({
	id,
	question,
	value,
	other,
	onAnswer,
	onOtherChange,
	onFieldFocus,
	onEditing,
	disabled,
}: {
	id: string;
	question: AskQuestion;
	/** Chosen labels, or the typed string. Empty means "not answered yet"; a
	 *  deliberate skip is a separate state, because an empty value IS an answer
	 *  to the queue (the contract's spelling for "no answer"). */
	value: readonly string[];
	/** The `Other` door's own record (`AskOther` in `asks.ts`): never folded into
	 *  `value`, so a typed string cannot read back as an option tick. */
	other: AskOther;
	onAnswer: (id: string, next: string[]) => void;
	onOtherChange: (id: string, next: AskOther) => void;
	/** The field that took focus, so the sheet can scroll it above the footer. */
	onFieldFocus: (id: string, node: View | null) => void;
	/** This question's field took the caret: the sheet folds the others while the
	 *  keyboard is up. */
	onEditing: (id: string) => void;
	disabled: boolean;
}) {
	/* `t()` reads the locale at call time, so this memoised field needs its own
	 * subscription: a language switch must repaint its copy even though its
	 * props (question, value, other) are unchanged. The value is also passed to
	 * the memoised ChoiceOption rows (their RecommendedTag is translated too). */
	const locale = useLocaleFrame();
	const options = Array.isArray(question.options) ? question.options : [];
	const chosen = new Set(value);
	/* The placeholder ink, read exactly as `Input` reads it: a raw `TextInput`
	 *  has no class to hang a placeholder colour on — `placeholderTextColor` is
	 *  a colour VALUE — so the raw field rendered its placeholder at full ink,
	 *  reading as a prefilled answer (design D4). */
	const placeholderColour = useTokenColor("ink-muted");
	/* One ref for whichever field this question shows: only one is ever mounted,
	 *  and focus is what makes it the reader's position. */
	const fieldRef = useRef<TextInput | null>(null);
	/* A MULTILINE FIELD GROWS UNDER THE CARET, and the reveal ran before the
	 *  growth: the first evidence frames showed line two of the answer cut by the
	 *  pinned footer (2-line and 4-line states alike). So growth while the field
	 *  is focused asks the sheet for the reveal again — the same anchor, measured
	 *  against the taller field. Only growth triggers it; deleting text does not
	 *  scroll the page under the reader. */
	const fieldFocused = useRef(false);
	const lastFieldHeight = useRef(0);
	const takeGrowth = (height: number) => {
		/* The CURRENT height, recorded on shrink too: a maximum-ever figure stopped
		 *  re-revealing after four lines were deleted and three typed again
		 *  (review r2-m4), which is the same cut line this reveal exists to stop. */
		const grew = height > lastFieldHeight.current + 1;
		lastFieldHeight.current = height;
		if (!grew || !fieldFocused.current) return;
		if (fieldRef.current !== null)
			onFieldFocus(id, fieldRef.current as unknown as View);
	};
	/* Set by the DOOR's own press, so the field it just revealed takes the caret —
	 *  one tap, keyboard up, exactly as the approved prototype behaves (UX r1 U2).
	 *  A draft restored on reopen arrives with this false, so it comes back
	 *  quietly (no keyboard over the sheet the reader just opened).
	 *
	 *  THREE paths reach the field because a single one was measured not to:
	 *  the tick's effect (the field is already mounted — a re-tap of an open
	 *  door), `autoFocus` at mount (the press IS what mounted it), and the
	 *  field's own `onLayout` as the fallback when focus() ran before iOS had a
	 *  frame to give it (the evidence run's first attempt: the door opened and
	 *  the keyboard never came up). */
	const doorFocusWanted = useRef(false);
	const [doorFocusTick, setDoorFocusTick] = useState(0);
	const takeDoorFocus = () => {
		if (!doorFocusWanted.current) return;
		doorFocusWanted.current = false;
		fieldRef.current?.focus();
	};
	useEffect(() => {
		if (doorFocusTick === 0 || !doorFocusWanted.current) return;
		/* A null ref means the field mounts in this same commit: the flag STAYS set
		 *  so `autoFocus` / `onLayout` takes it. Clearing it first made that
		 *  fallback dead code (review r2 N1 / UX U10). */
		const field = fieldRef.current;
		if (field === null) return;
		doorFocusWanted.current = false;
		field.focus();
	}, [doorFocusTick]);
	/* The option press reads the CURRENT chosen/other through a ref: an option row
	 * that did not re-render still acts on the latest door state (and the latest
	 * `onAnswer`/`onOtherChange`). */
	const latestOption = useRef({ chosen, other });
	latestOption.current = { chosen, other };
	const pickOption = useCallback(
		(label: string) => {
			const now = latestOption.current;
			Keyboard.dismiss();
			if (!question.multi) {
				onAnswer(id, [label]);
				/* Choosing an option closes the door — the exclusion's card half —
				 * but its text stays for a mis-click. */
				if (now.other.open) onOtherChange(id, { ...now.other, open: false });
				return;
			}
			const next = new Set(now.chosen);
			if (next.has(label)) next.delete(label);
			else next.add(label);
			onAnswer(id, Array.from(next));
		},
		[question.multi, id, onAnswer, onOtherChange],
	);
	if (options.length === 0) {
		if (question.secret) {
			return (
				<SecretField
					question={question}
					value={value[0] ?? ""}
					onChange={(text) => onAnswer(id, [text])}
					onFocus={() => {
						onEditing(id);
						onFieldFocus(id, null);
					}}
					disabled={disabled}
				/>
			);
		}
		return (
			<View>
				<TextInput
					ref={fieldRef}
					onFocus={() => {
						onEditing(id);
						onFieldFocus(id, fieldRef.current as unknown as View);
					}}
					testID={askAnswerFieldId(String(question.id))}
					className="min-h-11 rounded-sm border border-border-control bg-elevated px-3 text-body text-ink"
					value={value[0] ?? ""}
					onChangeText={(text) => onAnswer(id, [text])}
					editable={!disabled}
					placeholder={t("mobile.asks.answer_placeholder")}
					placeholderTextColor={placeholderColour}
					/* Done puts the keyboard away and NEVER submits - the same rule the
					 *  `Other` field follows (design D6 / review r1 N4): a phone Return
					 *  must not send an irreversible answer. */
					returnKeyType="done"
					submitBehavior="blurAndSubmit"
					// 16 pt or the OS zooms the whole page on focus, which moves
					// every control the reader was about to press.
					style={{ fontSize: 16 }}
					accessibilityLabel={
						question.question || t("mobile.asks.answer_placeholder")
					}
				/>
			</View>
		);
	}
	const door = hasOtherDoor(question);
	return (
		<View className="gap-1">
			{/* The caption belongs to the WHOLE group, so it leads it: it used to
			 *  render between the last option and the door, splitting the family the
			 *  door exists to join (design D3). */}
			{question.multi ? (
				<Text className="text-meta text-ink-dim">
					{t("mobile.asks.choose_any")}
				</Text>
			) : null}
			{options.map((option, index) => {
				/* Single-select: the `Other` row and the option rows exclude each other
				   (design §5.0's door), so while it is selected no option reads as
				   chosen beside it. Multi-select: `Other` is additive, and the ticks
				   stand on their own. */
				const on = chosen.has(option.label) && (question.multi || !other.open);
				/* The recommendation is an INDEX into `options` AS CARRIED (the
				   runtime hoists the recommended option to 0 and states the
				   position); a client that re-sorted and kept the index would mark
				   the wrong one. */
				const recommended = question.recommended === index;
				return (
					<ChoiceOption
						key={option.label}
						question={question}
						option={option}
						on={on}
						disabled={disabled}
						recommended={recommended}
						locale={locale}
						onPick={pickOption}
					/>
				);
			})}
			{door ? (
				/* THE EXPLICIT FREE-TEXT DOOR (design §5.0, core note
				 *  `docs/design/ask-nonblocking.md`): every non-secret question that
				 *  offers options ends in this trailing `Other` row, with its own
				 *  input, so an answer the list did not offer is on the card rather
				 *  than something the reader has to know. It is the same kind of choice
				 *  as the rows above — same mark and ground on press — not a bare
				 *  afterthought; what it composes is `asks.ts`'s `composedAnswer`. */
				<ChoiceRow
					selected={other.open}
					multi={question.multi}
					disabled={disabled}
					accessibilityLabel={t("mobile.asks.other_label")}
					/* The hint follows the row's own line: with text kept, "Type your
					 *  answer" told a screen reader the opposite of what the row shows
					 *  (UX r2 U8). */
					accessibilityHint={
						other.open || other.text.trim() === ""
							? t("mobile.asks.other_hint")
							: t("mobile.asks.other_kept")
					}
					onPress={() => {
						/* A ticked multi-select `Other` unticks, as any checkbox does;
						 *  the single-select radio re-selects rather than toggling off. */
						if (question.multi && other.open) {
							Keyboard.dismiss();
							onOtherChange(id, { ...other, open: false });
							return;
						}
						/* ONE TAP puts the caret in the field this press reveals (UX r1 U2),
						 *  and deliberately does NOT dismiss the keyboard first: the field
						 *  asks for it in the next frame, and a dismiss in between made the
						 *  keyboard drop and rise again. */
						doorFocusWanted.current = true;
						setDoorFocusTick((tick) => tick + 1);
						onOtherChange(id, { ...other, open: true });
					}}
					testID={askOtherId(String(question.id))}
				>
					{(ink) => (
						/* The label and its hint share ONE line ("Other   Your answer"),
						 *  as the relay page draws them. The hint stays in EVERY state —
						 *  it is what holds the row's height: it used to unmount while the
						 *  door was open, shrinking the row 51.1 → 34.3 pt, below the
						 *  sheet's own touch floor, exactly as the field appeared (design
						 *  D1). A kept-text row gets its own sentence, because a closed row
						 *  otherwise looks empty (UX N1 / design D6). */
						<View className="flex-row flex-wrap items-baseline gap-x-2">
							<Text className={cx("text-body-sm", ink.label)}>
								{t("mobile.asks.other_label")}
							</Text>
							<Text className={cx("text-meta", ink.note)}>
								{other.open || other.text.trim() === ""
									? t("mobile.asks.other_hint")
									: t("mobile.asks.other_kept")}
							</Text>
						</View>
					)}
				</ChoiceRow>
			) : null}
			{door ? (
				/* THE TYPED ANSWER (spec §4). Drawn whether or not the row is selected:
				 *  typing in it SELECTS `Other` (a reader types where the words go, not
				 *  first at a radio), and the text a mis-click left behind stays in view.
				 *  Multiline, five lines then it scrolls; 16 pt text or the OS zooms the
				 *  page on focus. Return adds a line and the keyboard's toolbar has
				 *  Done, because a phone Return must never send an irreversible answer
				 *  (Ben, a-5712). */
				<TextInput
					ref={fieldRef}
					onFocus={() => {
						fieldFocused.current = true;
						onEditing(id);
						onFieldFocus(id, fieldRef.current as unknown as View);
					}}
					onBlur={() => {
						fieldFocused.current = false;
					}}
					onContentSizeChange={(event) =>
						takeGrowth(event.nativeEvent.contentSize.height)
					}
					onLayout={takeDoorFocus}
					autoFocus={doorFocusWanted.current}
					multiline
					submitBehavior="newline"
					inputAccessoryViewID={DONE_BAR_ID}
					className="rounded-sm border border-border-control bg-elevated px-3 py-2 text-body text-ink"
					value={other.text}
					onChangeText={(text) => onOtherChange(id, { open: true, text })}
					editable={!disabled}
					placeholder={t("mobile.asks.answer_placeholder")}
					placeholderTextColor={placeholderColour}
					style={{
						fontSize: 16,
						lineHeight: OTHER_LINE_HEIGHT,
						minHeight: 44,
						maxHeight: OTHER_MAX_HEIGHT,
						textAlignVertical: "top",
					}}
					accessibilityLabel={t("mobile.asks.answer_label", {
						question: question.question,
					})}
					testID={askOtherFieldId(String(question.id))}
				/>
			) : null}
		</View>
	);
});

/** The expanded form's whole draft, keyed to the ask it belongs to. One object so
 *  the reset below is one write, and `ask` so the reset can TELL when the
 *  expansion moved. */
type AnswerDraft = {
	ask: string | null;
	answers: Record<string, string[]>;
	skipped: readonly string[];
	others: Record<string, AskOther>;
};

const emptyDraft = (ask: string | null): AnswerDraft => ({
	ask,
	answers: {},
	skipped: [],
	others: {},
});

/** Whether the card's own draft says anything (the same rule the store keeps by). */
const draftNotEmpty = (
	draft: AnswerDraft,
	secretIds: ReadonlySet<string>,
): boolean =>
	draftHasContent(
		{
			answers: draft.answers,
			others: draft.others,
			skipped: [...draft.skipped],
		},
		secretIds,
	);

const TEXT_FIELD_TAG = /^(INPUT|TEXTAREA)$/;

/** RN's `Text` types omit `tabIndex`; RN-web honours it. `-1` makes the line
 *  addressable (so `focus()` lands) without making it a Tab stop, and a phone
 *  ignores it — spread, the way the home splash does it. */
const WEB_FOCUSABLE = { tabIndex: -1 } as const;

/** Move the reader's place to a node: keyboard focus on the web (a
 *  `tabIndex={-1}` line takes it without becoming a Tab stop), the screen
 *  reader's cursor on a phone. NEVER while a text field has the caret — a
 *  reader typing the next answer keeps their place, the same rule the home
 *  screen follows after its own retry. */
const moveReadingPlace = (node: Text) => {
	if (Platform.OS === "web") {
		const held = document.activeElement;
		if (held instanceof HTMLElement && TEXT_FIELD_TAG.test(held.tagName))
			return;
		(node as unknown as HTMLElement).focus({ preventScroll: true });
		return;
	}
	if (TextInput.State.currentlyFocusedInput() != null) return;
	const handle = findNodeHandle(node);
	if (handle !== null) AccessibilityInfo.setAccessibilityFocus(handle);
};

/** The open ask's card: the surface the relay page draws the same ask on, and
 *  the unit the sheet scrolls to. Opening the sheet or walking on to the next ask
 *  mounts a new card, which asks the sheet to put ITS top under the header —
 *  once per ask, so a field growing under the reader's caret never drags the
 *  page back to the top. */
const AskCard = ({
	askId,
	children,
}: {
	askId: string;
	children: ReactNode;
}) => {
	const scroll = useSheetBodyScroll();
	const cardRef = useRef<View | null>(null);
	const scrolledFor = useRef<string | null>(null);
	return (
		<View
			ref={cardRef}
			onLayout={() => {
				if (scrolledFor.current === askId) return;
				scrolledFor.current = askId;
				scroll?.scrollToBlock(cardRef.current);
			}}
			className="gap-1.5 rounded-md border border-hairline bg-surface p-2.5"
		>
			{children}
		</View>
	);
};

/** The expanded detail of ONE ask: its questions and controls, drawn INSIDE
 *  the sheet's scroll region. THE VERBS ARE NOT HERE — `Send answer`/`Decline`/
 *  `Dismiss…`, the progress line and the refusal line, live in the sheet's pinned footer (`Sheet.footer`),
 *  because a control that answers the sheet must not scroll: measured on
 *  iphone-se the actions sat wholly below the fold, and the door adds ~55 pt
 *  more (design D2; the kit's three-region rule, `Sheet`'s own doc). The draft
 *  is the SHEET's state for the same reason the footer needs it — one draft,
 *  two regions — and it still dies with its expansion (see `draft` below). */
const AskDetail = ({
	row,
	questions,
	fields,
	draft,
	disabled,
	onAnswer,
	onOtherChange,
	onToggleSkip,
	focusQuestion,
	onFocused,
	mode,
	folded,
	onEditing,
	watchTitle,
	onTitleOffscreen,
}: {
	row: PendingAsk;
	/** The question whose pinned title is showing (or could): the card tells the
	 *  sheet whether that question's OWN title has scrolled out of view, so the
	 *  pinned copy appears only when it adds something. */
	watchTitle: string | null;
	onTitleOffscreen: (offscreen: boolean) => void;
	/** What the card is (`cardMode`): which of the fields, notes and receipts it draws. */
	mode: CardMode;
	/** Question ids drawn as one-line chips (the keyboard is up on a multi-question
	 *  ask and the question is done and not being edited). */
	folded: ReadonlySet<string>;
	/** The question whose field took the caret, or `null` to name none. */
	onEditing: (id: string | null) => void;
	questions: readonly AskQuestion[];
	fields: readonly AskQuestion[];
	draft: AnswerDraft;
	disabled: boolean;
	onAnswer: (id: string, next: string[]) => void;
	onOtherChange: (id: string, next: AskOther) => void;
	onToggleSkip: (id: string) => void;
	/** Move the reader's place to this ask's first question once, when it has
	 *  just become the open one after a send — set by the sheet, cleared by
	 *  `onFocused`. */
	focusQuestion?: boolean;
	onFocused?: () => void;
}) => {
	/* The sheet's scroll bridge: null when this list renders outside a sheet (a
	 *  test, the settled card), in which case focus simply does not scroll. */
	const scroll = useSheetBodyScroll();
	/* One node per question block, keyed by question id, so the field that takes
	 *  focus can name the question it belongs to: the block is the anchor when the
	 *  whole question fits, the field itself when it does not. */
	const blockRefs = useRef(new Map<string, View | null>());
	/* The first question's own text: where a screen reader's place (web: keyboard
	 *  focus) lands when the sheet walks on to this ask after a send, so the next
	 *  question is the next thing read instead of focus falling to the dead
	 *  buttons the last card left behind. */
	const firstQuestionRef = useRef<Text | null>(null);
	useEffect(() => {
		if (!focusQuestion) return;
		/* A frame later: the card has only just mounted in this commit, and a
		 *  screen reader asked to focus a node the platform has not laid out yet
		 *  ignores the request. */
		const frame = requestAnimationFrame(() => {
			const node = firstQuestionRef.current;
			if (node !== null) moveReadingPlace(node);
			onFocused?.();
		});
		return () => cancelAnimationFrame(frame);
	}, [focusQuestion, onFocused]);
	/* Which fields the card draws follows its MODE: the open set while a send is
	 *  possible (waiting, or late), every question once the ask is over for
	 *  answering - read-only, so a draft the reader typed stays visible. */
	const editable = mode === "answer" || mode === "late";
	const secretIds = useMemo(() => secretQuestionIds(questions), [questions]);
	/* Identity-stable dispatchers for the memoised QuestionField. The props
	 * `AskDetail` receives are new closures on every sheet render (they close
	 * over the sheet's draft state); a field that kept those would re-render on
	 * every keystroke of another field. The latest closures live in a ref. */
	const latest = useRef({ onAnswer, onOtherChange, onEditing });
	latest.current = { onAnswer, onOtherChange, onEditing };
	const scrollLatest = useRef(scroll);
	scrollLatest.current = scroll;
	const answerStable = useCallback(
		(id: string, next: string[]) => latest.current.onAnswer(id, next),
		[],
	);
	const otherStable = useCallback(
		(id: string, next: AskOther) => latest.current.onOtherChange(id, next),
		[],
	);
	const editingStable = useCallback(
		(id: string) => latest.current.onEditing(id),
		[],
	);
	const fieldFocusStable = useCallback((id: string, node: View | null) => {
		scrollLatest.current?.revealField({
			block: blockRefs.current.get(id) ?? null,
			field: node,
		});
	}, []);
	const hasDraftText =
		mode === "kept" || (editable && draftNotEmpty(draft, secretIds));
	useEffect(() => {
		if (scroll === null || watchTitle === null) return;
		return scroll.subscribeScroll((y) => {
			scroll.blockTop(blockRefs.current.get(watchTitle) ?? null, (top) =>
				onTitleOffscreen(titleScrolledOff({ scrollY: y, blockTop: top })),
			);
		});
	}, [scroll, watchTitle, onTitleOffscreen]);

	if (editable || mode === "kept" || mode === "expired") {
		return (
			<View className="gap-2 pb-2 pt-1">
				{/* The ask is over but the reader's own words are not lost: say so, once
				 *  (spec §5). A late card that already holds a draft says it too; one
				 *  without says what the late send will do. */}
				{hasDraftText && mode !== "answer" ? (
					<View
						role={ROLE.alert}
						testID={SURFACE.asksSheetKept}
						className="gap-1 rounded-md border border-hairline bg-elevated px-3 py-2"
					>
						<Text className="text-start text-body-sm text-ink">
							{t("mobile.asks.kept_note")}
						</Text>
						{/* Still sendable: say so on the same card, so "kept" is not read
						 *  as "gone" (the late note is never suppressed by a draft). */}
						{mode === "late" ? (
							<Text
								testID={SURFACE.asksSheetLate}
								className="text-start text-body-sm text-ink-muted"
							>
								{t("mobile.asks.late_note")}
							</Text>
						) : null}
					</View>
				) : mode === "late" ? (
					<Text
						testID={SURFACE.asksSheetLate}
						className="text-start text-body-sm text-ink-muted"
					>
						{t("mobile.asks.late_note")}
					</Text>
				) : null}
				{/* A question taken elsewhere (the legacy incremental path's drafts)
				 *  is not this card's to submit - say so instead of inviting a tap
				 *  that cannot land (the relay card's R6 fix, same sentence). */}
				{editable && fields.length === 0 ? (
					<Text className="text-body-sm text-ink-muted">
						{t("mobile.asks.nothing_left")}
					</Text>
				) : null}
				{fields.map((question, index) => {
					const id = String(question.id);
					const isSkipped = draft.skipped.includes(id);
					/* The number is the question's ABSOLUTE position in the full list,
					 *  never the field's ordinal in the unanswered subset: with a legacy
					 *  draft already taken, subset numbering restarted and the second
					 *  question rendered "1/3" (agent review round 1, m3). The testID
					 *  keeps the FIELD's ordinal - it addresses rendered fields for the
					 *  audit, not questions. */
					const position = questions.indexOf(question) + 1;
					if (folded.has(id)) {
						return (
							<AnswerChip
								key={id}
								question={question}
								number={position}
								answer={chipAnswer({
									question,
									cell: draft.answers[id] ?? [],
									other: draft.others[id] ?? EMPTY_OTHER,
									skipped: isSkipped,
								})}
								onPress={() => onEditing(id)}
							/>
						);
					}
					return (
						<View
							key={id}
							ref={(node) => {
								blockRefs.current.set(id, node);
							}}
							className="gap-1"
							testID={askFieldId(id)}
						>
							{questions.length > 1 ? (
								<Text
									className="font-mono text-mono-sm text-ink-dim"
									testID={askQuestionId(index + 1, questions.length)}
								>
									{position}/{questions.length}
								</Text>
							) : null}
							<Text
								ref={index === 0 ? firstQuestionRef : undefined}
								{...WEB_FOCUSABLE}
								className="text-start text-body font-medium text-ink"
							>
								{question.question}
							</Text>
							<QuestionField
								id={id}
								question={question}
								value={
									question.secret === true && !editable
										? NO_ANSWER
										: (draft.answers[id] ?? NO_ANSWER)
								}
								other={draft.others[id] ?? EMPTY_OTHER}
								onAnswer={answerStable}
								onOtherChange={otherStable}
								onEditing={editingStable}
								onFieldFocus={fieldFocusStable}
								disabled={disabled || isSkipped}
							/>
							{/* A 44 pt target, not a link: it is the only way to say
							 *  "no answer to this question", and the queue needs every
							 *  id present. Offered where a question cannot be submitted
							 *  empty - free-text ones and every question of a
							 *  multi-question ask. */}
							{editable &&
							(questions.length > 1 ||
								(question.options ?? []).length === 0) ? (
								<Pressable
									accessibilityRole={ROLE.button}
									accessibilityState={state({ disabled })}
									disabled={disabled}
									onPress={() => onToggleSkip(id)}
									style={{ minHeight: TOUCH_FLOOR }}
									className="justify-center self-start"
								>
									<Text
										className={cx(
											"text-body-sm",
											isSkipped ? "text-ink" : "text-ink-muted",
										)}
									>
										{isSkipped
											? t("mobile.asks.unskip")
											: t("mobile.asks.skip")}
									</Text>
								</Pressable>
							) : null}
						</View>
					);
				})}
			</View>
		);
	}

	/* A settled ask: the questions and the answers chosen, so the reader and the
	 * agent read the same record. Secret answers show the KEY the runtime stored,
	 * never a value — the wire carries no value to show. */
	const pairs = answeredPairs(row.questions, row.answers);
	return (
		<View className="gap-1 pb-2 pt-1">
			{pairs.length > 0 ? (
				pairs.map((pair, index) => (
					<View key={index}>
						<Text className="text-body-sm text-ink-muted">{pair.question}</Text>
						{/* One value per line, the `Other` boundary included — the settled
						 *  frame's own component, shared with the transcript card so the two
						 *  cannot disagree about where an answer ends (UX U1). */}
						<AnsweredValues values={pair.values} />
					</View>
				))
			) : (
				<Text className="text-body-sm text-ink-muted">
					{t("mobile.asks.none_recorded")}
				</Text>
			)}
		</View>
	);
};

/** The approval notice's words at each size `footerFit` answers. */
const NOTICE_WORDS = {
	full: "mobile.asks.approval_notice",
	short: "mobile.asks.approval_notice_short",
	brief: "mobile.asks.approval_notice_brief",
} as const satisfies Record<string, NoParamKey>;

/**
 * What the sheet reads off the keyboard: whether it is up (folds, the sticky
 * title, the arrival strip) and the footer's word bucket (`footerFit`). NOT the
 * frame itself — an interactive dismissal changes `overlap` on every native
 * frame while `visible` stays true, and reading the frame here re-rendered the
 * whole sheet (and its rows) for a value that only moves at a few thresholds.
 * The selector hook compares the bucket, so those frames schedule no render.
 */
const keyboardShown = (frame: KeyboardFrame): boolean => frame.visible;
const sameFooterFit = (
	a: ReturnType<typeof footerFit>,
	b: ReturnType<typeof footerFit>,
): boolean => a.notice === b.notice && a.hint === b.hint;

export const AsksSheet = memo(function AsksSheet({
	ephemeral = false,
	visible,
	onClose,
	client,
	canSettle,
	currentSessionId,
	onOpenConversation,
	sessions,
	initialOpenAsk = null,
	frameRows = null,
	onReadFailed,
	onRows,
	capabilities: capabilitiesProp,
	projectionAskProof,
	onPairPhone,
}: AsksSheetProps) {
	/* `t()` reads the locale at CALL time. As a memoised boundary the sheet no
	 * longer re-renders just because its screen did; this subscription is what
	 * repaints every memoless label on a language switch. */
	useLocaleFrame();
	const storeCapabilities = useListState((state) => state.capabilities);
	const capabilities = capabilitiesProp ?? storeCapabilities;
	/* `null` while the local pairing read is in flight: never claim "won't count"
	 * on frame 1 to a paired phone, nor treat a paired phone as plain on an early
	 * Send. Reset on close so a reopen never inherits last sitting's state. */
	const [pairingState, setPairingState] = useState<AskPairingState | null>(
		null,
	);
	const inFlightPairingReadRef = useRef<Promise<AskPairingState> | null>(null);
	const visibleRef = useRef(visible);
	visibleRef.current = visible;
	/* ONE in-flight local pairing read shared by the open effect and `settle`:
	 * concurrent callers await the same native-bridge read instead of starting
	 * parallel SecureStore/keystore reads. A read failure degrades to `unpaired`
	 * (fail-safe: plain + notice), never leaves `pairingState` stuck at `null`. */
	const readPairingShared = useCallback((): Promise<AskPairingState> => {
		const held = inFlightPairingReadRef.current;
		if (held !== null) return held;
		const pending: Promise<AskPairingState> = readAskPairingState()
			.catch((): AskPairingState => "unpaired")
			.finally(() => {
				if (inFlightPairingReadRef.current === pending)
					inFlightPairingReadRef.current = null;
			});
		inFlightPairingReadRef.current = pending;
		return pending;
	}, []);
	/** The single latest non-counted `respond` outcome. Scoped to the ask it
	 *  belongs to, cleared on close, on any new settle (including a `counted: true`
	 *  one), and when the reader moves to another ask or to List view. */
	const [proofOutcome, setProofOutcome] = useState<{
		askId: string;
		kind: "pair_remedy" | "not_counted";
	} | null>(null);
	/* Subscribe to the existing in-memory projection store (one zustand
	 * selector, stable `entries` reference). NEVER opens an SSE stream: both
	 * notification mounts already run `useSessionRuntime` for the session they
	 * open, which populates this store. */
	const projectionEntries = useStore(projectionStore, (state) => state.entries);
	const [rows, setRows] = useState<PendingAsk[]>([]);
	/* The reads handed back to the screen (see `onRows`): the chips in the prose
	 *  resolve against the same queue this sheet draws, which is the only trace a
	 *  WITHDRAWN ask leaves anywhere in the app. Only the AGGREGATE is reported:
	 *  the frame rows are already on the screen's own projection, so sending them
	 *  back would churn the screen's state on every frame for nothing. */
	useEffect(() => {
		onRows?.(rows);
	}, [rows, onRows]);
	const [loaded, setLoaded] = useState(false);
	/** Whether THIS opening's own read has landed. `loaded` and the rows outlive a
	 *  close (the component stays mounted), so on a reopen the first passes draw the
	 *  last opening's rows: nothing that states a count or pins an ask may trust them. */
	const [readNow, setReadNow] = useState(false);
	/** Whether the AGGREGATE has been read successfully at least once. Not
	 *  `loaded` (which a failed read also sets): before this the aggregate is
	 *  empty and the frame rows are drawn whole; after it the two are merged, and
	 *  the failed-read branch above is what keeps the reader's rows standing. */
	const [aggregateRead, setAggregateRead] = useState(false);
	/** The read's own bound statement (`asks_truncated`): true only when the wire
	 *  dropped rows, so a prefix is never drawn beside a full count. */
	const [truncated, setTruncated] = useState(false);
	const [error, setError] = useState("");
	const copyAskId = useCopyAskId();
	const copyText = useCopyText();
	/** The newest aggregate read, so a refusal can say what the ask is NOW. */
	const readRows = useRef<PendingAsk[]>([]);
	/** The question whose field has the caret (the keyboard-up fold's "being
	 *  edited"), and the ask whose `⋯` menu is open. */
	const [editing, setEditing] = useState<string | null>(null);
	const [menuAsk, setMenuAsk] = useState<string | null>(null);
	/** Whether the question under the caret has scrolled its own title away (the
	 *  pinned copy shows only then). Starts true: before the first measurement the
	 *  pinned title is the safe default. */
	const [titleOff, setTitleOff] = useState(true);
	const [nowMs, setNowMs] = useState(() => Date.now());
	/* `undefined` = the reader has not chosen yet, so the OPENING's pre-expanded ask
	 *  (`initialOpenAsk`) applies from the very first render. Writing it in the
	 *  opening effect alone would paint one collapsed frame first, and that frame is
	 *  the whole defect (design D1). */
	const [openAskChoice, dispatchExpansion] = useReducer(
		reduceExpansion,
		undefined as ExpansionChoice,
	);
	/* The reader's own pick (or the opening's). Not yet the ask IN FRONT: that is
	 *  `expansion` below, which also knows the queue (the head when nothing is
	 *  picked) and the view. */
	const openAsk = shownExpansion(openAskChoice, initialOpenAsk);
	/** Step walks the waiting asks one at a time; List draws every ask as a row. */
	const [view, setView] = useState<QueueView>("step");
	/** The green line after a settle ("Sent - 1 of 2 done", then "Next: a-xxxx",
	 *  then "All caught up"). `null` when there is nothing to say. */
	const [after, setAfter] = useState<AfterState | null>(null);
	/** How many asks this opening has settled: the "done" in "1 of 2 done". */
	const doneCount = useRef(0);
	/** The row each settled ask had when it was settled, so the advance can place
	 *  it in the queue even when the frame side no longer lists it. */
	const settledRows = useRef(new Map<string, PendingAsk>());
	/** Asks a settle has been started for. A ref, not state: a footer press captured
	 *  before the last render still reads it, so one ask is sent at most once. */
	const sentAsks = useRef(new Set<string>());
	/** Whether this opening has declined or dismissed an ask: then "Sent" is not the
	 *  word for the count (it is neutral "Done"). */
	const declinedInSitting = useRef(false);
	/** The latest close handler, so the caught-up countdown is not restarted by a
	 *  parent that re-renders with a new function. */
	const onCloseRef = useRef(onClose);
	onCloseRef.current = onClose;
	/** Ask ids this sheet has settled (answered, declined or dismissed) since it
	 *  mounted, whatever source drew the row. The aggregate re-read after a settle
	 *  reports the truth, but the frame is one SSE beat behind, so `drawnRows`
	 *  suppresses these from the FRAME side rather than letting the question the
	 *  reader just answered reappear under the walk. Never cleared: an ask id is
	 *  settled once and for all. */
	const [settled, setSettled] = useState<ReadonlySet<string>>(() => new Set());
	/* The aggregate UNION the frame's own rows, keyed by ask id, on every open and
	 *  live while the sheet is up (`drawnRows` has the rules and the reason - issue
	 *  #247: the aggregate alone was empty on a hand-open and the conversation's
	 *  question vanished with it). `settled` is the sheet's own memory of what it
	 *  has already answered/declined/dismissed: the frame is one SSE beat behind,
	 *  and a stale frame row must not put a settled question back in the list. */
	const shownRows = useMemo(
		() => [
			...drawnRows({
				frame: frameRows,
				aggregate: rows,
				aggregateRead,
				currentSessionId,
				settled,
			}),
		],
		[frameRows, rows, aggregateRead, currentSessionId, settled],
	);
	/* The expanded form's draft — the SHEET's state because two regions render
	 *  from it (the scrolling questions and the pinned footer's verbs).
	 *
	 *  WHERE IT LIVES NOW (operator, a-5712: "Keep it"; ADR 0005 §2, amended
	 *  2026-11-22). The draft no longer dies with its expansion: a typed `Other`
	 *  answer (and the chosen options) is kept in memory, keyed by conversation +
	 *  ask, by `@/features/session/ask-drafts`. It survives a close and a reopen,
	 *  and it is dropped when the ask is settled or no longer outstanding — and on
	 *  restart. NOTHING REACHES THE DISK, so the ADR's "caches nothing durably"
	 *  rule is intact; a SECRET question's answer is never kept at all.
	 *
	 *  THE RESET RUNS IN RENDER, deliberately: an effect would paint the next
	 *  ask's questions (`q1`… — ids repeat across asks) against the last ask's
	 *  answers for one frame before clearing, and that first frame is the class
	 *  of defect this sheet refuses (`openAskChoice` above). Adjusting state
	 *  during render is React's own answer to "reset state when the identity
	 *  changes": the mismatched pass is discarded before it can commit, so no
	 *  frame exists with the two asks mixed. */
	const [draft, setDraft] = useState<AnswerDraft>(() => emptyDraft(null));
	/* THE ASK IN FRONT. During the "Sent" hold it is the ask just answered (its
	 *  receipt), whatever the re-read says; otherwise the reader's pick if it is
	 *  still drawn, else the head of the queue (`currentAskId`). */
	const expansion =
		after?.phase === "sent"
			? after.askId
			: currentAskId({
					view,
					picked: openAsk ?? null,
					rows: shownRows,
					loaded: readNow,
				});
	/* THE HEAD IS PINNED once the read has answered. Until then the ask in front
	 *  follows the queue (so the first frame is the head, not a blank), but a
	 *  question that arrives LATER and outranks it (an urgent one) must not swap the
	 *  card under a reader who is already answering: it is announced by the "new
	 *  question" strip instead, and Show takes the reader to it. */
	/* RE-PINNED WHEN THE PIN GOES: a pick whose ask has left the rows (answered on
	 *  the desktop, withdrawn) no longer holds the card, the queue head does, and
	 *  without a new pin the next urgent arrival would replace it unannounced. */
	useEffect(() => {
		if (!visible || view !== "step") return;
		if (!readNow || expansion === null) return;
		if (openAsk != null && shownRows.some((row) => row.ask_id === openAsk))
			return;
		dispatchExpansion({ type: "pick", ask: expansion });
	}, [visible, view, openAsk, readNow, expansion, shownRows]);
	/* The ROW of the ask in front, whatever list drew it: the draft's key is the
	 *  ask's OWN conversation (`askDraftKeyFor`), so a foreign row's answer is
	 *  written, read and pruned under one key. */
	const expansionRow = useMemo(() => {
		if (expansion === null) return null;
		return (
			[...rows, ...(frameRows ?? [])].find(
				(candidate) => candidate.ask_id === expansion,
			) ?? null
		);
	}, [expansion, rows, frameRows]);
	/* The expanded ask's questions, secret ones included: the store strips secret
	 *  answers on write, so the WRITE needs to know which they are. */
	const expansionQuestions = useMemo(
		() =>
			Array.isArray(expansionRow?.questions)
				? (expansionRow.questions as AskQuestion[])
				: ([] as AskQuestion[]),
		[expansionRow],
	);
	const draftKey =
		ephemeral || expansion === null
			? null
			: askDraftKeyFor(expansionRow ?? { ask_id: expansion }, currentSessionId);
	if (draft.ask !== expansion) {
		/* A DRAFT THE READER ALREADY TYPED COMES BACK (Ben, a-5712: "Keep it").
		 *  Keyed by conversation + ask, so it survives the expansion reset below
		 *  and a close-and-reopen; secret questions are never in the store at all
		 *  (`@/features/session/ask-drafts`). */
		const kept = draftKey === null ? null : readAskDraft(draftKey);
		setDraft(
			kept === null
				? emptyDraft(expansion)
				: {
						ask: expansion,
						answers: kept.answers,
						skipped: [...kept.skipped],
						others: kept.others,
					},
		);
	}
	/* Write through on every change, so a close between two keystrokes keeps the
	 *  text. The store's own gate removes secret answers. */
	useEffect(() => {
		if (draftKey === null || draft.ask === null) return;
		/* An ask this sheet has settled keeps no draft: during the "Sent" hold it is
		 *  still the ask in front, and a re-read changing its row would otherwise
		 *  write the answer that was just sent back into the store. */
		if (settled.has(draft.ask)) return;
		writeAskDraft(
			draftKey,
			{
				answers: draft.answers,
				others: draft.others,
				skipped: [...draft.skipped],
			},
			secretQuestionIds(expansionQuestions),
		);
	}, [draft, draftKey, expansionQuestions, settled]);
	const [pendingAction, setPendingAction] = useState<PendingAction>(null);
	/** The ask whose dismissal is asking WHY (the reasons replace the footer's
	 *  buttons). Keyed to the ask, so the panel can never carry over to the next
	 *  one when the walk moves on. */
	const [dismissingAsk, setDismissingAsk] = useState<string | null>(null);
	/** Which reason was pressed, so the row keeps its words and gains the
	 *  in-flight mark while its sibling dims. */
	const [sentReason, setSentReason] = useState<DismissReason | null>(null);
	/** The ask the screen reader's place should move to once it is the open
	 *  card — set by a successful settle, taken by `AskDetail`. */
	const [focusAsk, setFocusAsk] = useState<string | null>(null);
	/* Stable, so `AskDetail`'s focus effect does not re-arm on every render. */
	const clearFocusAsk = useCallback(() => setFocusAsk(null), []);
	const { effectiveScale } = useTextScale();
	const { height: windowHeight } = useWindowDimensions();
	const keyboardVisible = useKeyboardFrameValue(keyboardShown, []);
	const rtl = useIsRTL();
	const [rowError, setRowError] = useState<{
		askId: string;
		message: string;
	} | null>(null);

	/* Whether the sheet was open on the previous render, and the frames' own
	 *  outstanding-population signature: together they tell the one load effect
	 *  below WHY it is running — a fresh opening vs a changed population — so the
	 *  opening collapses the walk and a population-driven re-read does not
	 *  (spec §2.3; agent review round 1, m2). */
	const wasVisible = useRef(false);
	/* How many rows the sheet is drawing RIGHT NOW, read when the opening read
	 *  settles rather than captured when it started: the frame rows are LIVE, so they
	 *  can empty (answered elsewhere) while the read is in flight, and a count
	 *  closed over at the opening would still say "rows drawn" and leave an
	 *  empty sheet up with only an error line. Assigned after `shownRows` below. */
	const drawnCount = useRef(0);
	const population = useMemo(
		() => asksPopulationSignature(sessions),
		[sessions],
	);

	/** Resolves to whether the read succeeded: the opening effect needs to know. */
	const load = useCallback(async (): Promise<boolean> => {
		if (client === null) {
			setRows([]);
			setError(READ_FAILED);
			setLoaded(true);
			setReadNow(true);
			return false;
		}
		/* THE READ IS BOUNDED: `AbortSignal.timeout` is the platform's own
		 *  answer where the engine has it; where it does not, the read is
		 *  unbounded rather than unavailable. */
		const signal =
			typeof AbortSignal !== "undefined" && "timeout" in AbortSignal
				? AbortSignal.timeout(READ_TIMEOUT_MS)
				: undefined;
		try {
			const answer = await client.asks(signal);
			readRows.current = Array.isArray(answer.asks) ? answer.asks : [];
			setRows(readRows.current);
			setAggregateRead(true);
			setTruncated(answer.asks_truncated === true);
			setError("");
			return true;
		} catch (failure) {
			if (failure instanceof DOMException && failure.name === "TimeoutError") {
				setError(READ_TIMED_OUT);
				return false;
			}
			/* The read's failure line lives in `asks.ts` with its own both-directions
			 *  test: a 404 is the older-daemon answer only when the RELAY sent it, and a
			 *  dead tunnel's 404 must read as unreachable rather than as an old daemon. */
			setError(asksReadFailureLine(failure));
			return false;
		} finally {
			setLoaded(true);
			setReadNow(true);
		}
	}, [client]);

	/* A NEW OPENING re-reads AND collapses the walk (the walk starts where the
	 *  reader left it, not where the last visit did); a changed outstanding
	 *  population re-reads WITHOUT collapsing it — spec §2.3, the web sheet's
	 *  `asksRevision` trigger, so a new or elsewhere-settled ask cannot sit
	 *  unseen for a backstop interval. ONE effect for both triggers — two effects
	 *  keyed on `visible` would each fire on the opening transition and fetch
	 *  twice for one tap — and the ref tells them apart, so a population-keyed
	 *  load never resets the walk. */
	// biome-ignore lint/correctness/useExhaustiveDependencies: see the comment above — `population` is a TRIGGER, not a read.
	useEffect(() => {
		if (!visible) {
			wasVisible.current = false;
			/* Forget the expansion the last opening left behind. This component
			 *  stays mounted while hidden, so without it a policy open (which put the
			 *  head ask here) followed by a bar press painted one stale EXPANDED frame
			 *  before the opening effect collapsed it (Q5: 292 -> 86 px). The next
			 *  opening then starts from `initialOpenAsk` alone, on its first render. */
			dispatchExpansion({ type: "closed" });
			/* A closed sheet says nothing and holds no timers (the caught-up close, the
			 *  Sent hold): they would otherwise fire into a hidden sheet. */
			setAfter(null);
			setProofOutcome(null);
			/* The next opening's first pass must not draw this one's rows under a count. */
			setReadNow(false);
			return;
		}
		const opening = !wasVisible.current;
		wasVisible.current = true;
		if (opening) {
			dispatchExpansion({ type: "opening", initial: initialOpenAsk });
			setRowError(null);
			setDismissingAsk(null);
			/* A new sitting: Step, from the head, with nothing said yet. */
			setView("step");
			setAfter(null);
			setReadNow(false);
			doneCount.current = 0;
			declinedInSitting.current = false;
			settledRows.current.clear();
		}
		void load().then((ok) => {
			/* Only the read that OPENED the sheet reports its failure (see
			 *  `onReadFailed`), with how many rows it is drawing: a sheet drawing frame
			 *  rows is already interactive, so the screen must not close it under the reader. */
			if (opening && !ok) onReadFailed?.({ drawn: drawnCount.current });
		});
	}, [visible, population, load]);

	/* The deadline backstop, while the sheet is open only. */
	useEffect(() => {
		if (!visible) return;
		const timer = setInterval(() => void load(), BACKSTOP_MS);
		return () => clearInterval(timer);
	}, [visible, load]);

	/* The countdowns' own clock: the deadline lines are rendered from
	 *  `expires_at` on the CLIENT clock (§5), and this is what makes them
	 *  advance while the sheet sits open rather than only when a read lands. */
	useEffect(() => {
		if (!visible) return;
		setNowMs(Date.now());
		const timer = setInterval(() => setNowMs(Date.now()), TICK_MS);
		return () => clearInterval(timer);
	}, [visible]);

	const names = useMemo(() => {
		const map = new Map<string, string>();
		for (const session of sessions ?? []) {
			map.set(
				session.session_id,
				session.conversation_name.trim() || session.session_id,
			);
		}
		return map;
	}, [sessions]);

	drawnCount.current = shownRows.length;
	/* Forget every draft whose ask is no longer outstanding — settled here or on
	 *  another surface, withdrawn, or lapsed out of the queue. */
	useEffect(() => {
		/* Nothing is pruned before the first read has answered: an empty `shownRows`
		 *  while the sheet is still loading is not evidence that an ask is gone, and
		 *  pruning on it would throw away the very draft this store exists to keep
		 *  (#247 is the same shape of "short list while reading" the sheet already
		 *  defends against). */
		if (ephemeral || !loaded) return;
		/* WHILE THE ROW IS LISTED, NOT ONLY WHILE IT WAITS: an ask that timed out,
		 *  was withdrawn or was answered elsewhere keeps what the reader typed, so
		 *  the card can say "Your answer was not sent. It is kept below." and offer
		 *  Send late or Copy my answer (spec §5). An ask this sheet settled keeps
		 *  nothing - its answer was sent - and a row that leaves the list takes its
		 *  draft with it. */
		const live = new Set(
			shownRows
				.filter((row) => !settled.has(row.ask_id))
				.map((row) => askDraftKeyFor(row, currentSessionId)),
		);
		retainAskDrafts(live);
	}, [shownRows, currentSessionId, loaded, ephemeral, settled]);

	/* The head first, then the wire's own order — the order the bar names. */
	const listed = useMemo(() => orderedForDisplay(shownRows), [shownRows]);
	/* Everything that still shows a card, then the settled asks under "Earlier":
	 *  an answered ask must never sit between the open card's options and the
	 *  pinned buttons (ask-panel parity §2). */
	const bands = useMemo(() => askBands(shownRows), [shownRows]);

	/* The expanded ask and its form facts. Both regions read these — the body
	 *  (`AskDetail`) draws the questions, the footer draws the verbs — so the
	 *  `Send answer` gate and the submitted body cannot disagree about the same
	 *  draft. */
	const openRow = useMemo(
		() =>
			listed.find((row) => row.ask_id === expansion) ?? expansionRow ?? null,
		[listed, expansion, expansionRow],
	);
	/* A timed-out ask this sheet has just answered reads LATE at once: the re-read
	 *  that says so is a beat behind, and the card must not offer Send late twice. */
	const effectiveStatus = (row: PendingAsk): string => {
		const status = String(row.status || "open");
		return status === "timed_out" && settled.has(row.ask_id) ? "late" : status;
	};
	const openStatus = openRow ? effectiveStatus(openRow) : "";
	const openHasDraft =
		openRow !== null &&
		draft.ask === expansion &&
		!settled.has(openRow.ask_id) &&
		draftNotEmpty(draft, secretQuestionIds(expansionQuestions));
	const openMode: CardMode | null = openRow
		? cardMode({ status: openStatus, hasDraft: openHasDraft })
		: null;
	/* A send is possible: waiting (Send) or timed out (Send late). */
	const openEditable = openMode === "answer" || openMode === "late";
	const openQuestions = useMemo(
		() => (openRow && openEditable ? unansweredQuestions(openRow) : []),
		[openRow, openEditable],
	);
	const openAllQuestions = useMemo(
		() =>
			openRow && Array.isArray(openRow.questions) ? openRow.questions : [],
		[openRow],
	);
	/* A kept card draws what the reader TYPED; a secret is never kept, so its
	 *  field is not drawn at all (a masked box with nothing in it would read as
	 *  an answer that is there). */
	const openFields = openEditable
		? openQuestions
		: openMode === "kept"
			? openAllQuestions.filter((question) => question.secret !== true)
			: openMode === "expired"
				? openAllQuestions
				: [];
	const openBusy =
		openRow && pendingAction?.askId === openRow.ask_id
			? pendingAction.kind
			: null;
	/* While the green "Sent" line stands the ask in front is the one just
	 *  answered: nothing on it can be pressed again. */
	const openDisabled =
		!openEditable ||
		openBusy !== null ||
		after?.phase === "sent" ||
		(openRow !== null && settled.has(openRow.ask_id));
	const openActions = askActions(openStatus);
	const openError =
		openRow && rowError?.askId === openRow.ask_id ? rowError.message : null;
	/* Whether every still-open question carries a usable cell. A question counts
	 *  as answered when its composition (option ticks plus the `Other` door) has
	 *  a non-empty value — and NOT while the door stands open and empty, even
	 *  beside ticks (`questionIsAnswered` holds that rule once for the gate and
	 *  the body both) — or it was explicitly skipped (sent as the empty list the
	 *  queue's own contract defines). */
	const openFilled = (question: AskQuestion): boolean => {
		const id = String(question.id);
		if (draft.skipped.includes(id)) return true;
		return questionIsAnswered(
			question,
			draft.answers[id] ?? [],
			draft.others[id] ?? EMPTY_OTHER,
		);
	};
	const openComplete =
		openQuestions.length > 0 &&
		openQuestions.every((question) => openFilled(question));
	/* WHY Send IS GREY, said in words (2026-11-22 spec §3.4): a disabled button
	 *  alone gives the reader no reason. Only while the form is incomplete and
	 *  nothing is in flight — a busy button is dimmed for a different reason. */
	const progress =
		openEditable && openBusy === null
			? askProgress({
					total: openAllQuestions.length,
					unfilled: openQuestions.filter((question) => !openFilled(question))
						.length,
					hasOptions: (openQuestions[0]?.options ?? []).length > 0,
				})
			: null;
	const progressLine =
		progress === null
			? null
			: progress.kind === "tally"
				? t("mobile.asks.progress.tally", {
						answered: progress.answered,
						total: progress.total,
					})
				: progress.kind === "pick_or_type"
					? t("mobile.asks.progress.pick_or_type")
					: t("mobile.asks.progress.type");
	/* Read-only local pairing readiness while the sheet is open: SecureStore +
	 * hardware public point only (no network, never mints a key). Failures land
	 * on `unpaired` via `readPairingShared` so a notice-less answer never happens
	 * silently. */
	useEffect(() => {
		if (!visible) {
			setPairingState(null);
			return;
		}
		let live = true;
		void readPairingShared().then((next) => {
			if (live) setPairingState(next);
		});
		return () => {
			live = false;
		};
	}, [visible, readPairingShared]);

	/* The ONE proof source for a row: its own per-row `ask_proof` first, else
	 * `projectionAskProof` (when the row belongs to `currentSessionId`), else
	 * `SessionProjection.ask_proof` cached in `sessions` for THAT row's own
	 * `session_id`. Never lends another session's block. `loading` is true ONLY
	 * while a stream for that session is open and awaiting its seed snapshot
	 * (`projection` still null); a loaded snapshot with `ask_proof` absent is a
	 * deterministic `runtime_unsupported`, not `loading`. */
	const askProofSourceForRow = useCallback(
		(
			row: PendingAsk,
		): {
			block: { counts?: unknown; reason?: unknown } | null | undefined;
			loading: boolean;
		} => {
			if (row.ask_proof !== undefined && row.ask_proof !== null) {
				return { block: row.ask_proof, loading: false };
			}
			const rowSession =
				typeof row.session_id === "string" && row.session_id !== ""
					? row.session_id
					: undefined;
			const belongsToCurrent =
				currentSessionId !== undefined &&
				(rowSession !== undefined
					? rowSession === currentSessionId
					: frameRows?.some((entry) => entry.ask_id === row.ask_id) === true);
			if (
				belongsToCurrent &&
				projectionAskProof !== undefined &&
				projectionAskProof !== null
			) {
				return { block: projectionAskProof, loading: false };
			}
			const ownerSessionId =
				rowSession ?? (belongsToCurrent ? currentSessionId : undefined);
			const entry =
				ownerSessionId !== undefined
					? projectionEntries[ownerSessionId]
					: undefined;
			if (entry !== undefined && entry.projection != null) {
				const cached = entry.projection.ask_proof;
				return cached !== undefined && cached !== null
					? { block: cached, loading: false }
					: { block: undefined, loading: false };
			}
			if (entry !== undefined && entry.awaitingSnapshot) {
				return { block: undefined, loading: true };
			}
			return { block: undefined, loading: false };
		},
		[currentSessionId, frameRows, projectionAskProof, projectionEntries],
	);

	/* SAID BEFORE THE READER ANSWERS, only when this phone's proof is AFFIRMED not
	 * to count on the ask's computer. `canApprove` is `null` (unknown) while the
	 * local pairing read or a connecting session's snapshot is still pending on
	 * an otherwise countable host — never flash "won't count" on frame 1 to a
	 * paired phone, and never hide a `relay_unsupported` or host-policy refusal
	 * that is already independent of pairing. */
	const openProofSource = openRow ? askProofSourceForRow(openRow) : null;
	const canApprove = (() => {
		if (openRow === null || openProofSource === null) return null;
		if (!relaySupportsAskProof(capabilities)) return false;
		if (openProofSource.loading) return null;
		const hostCounts = askProofForecast({
			capabilities,
			askProof: openProofSource.block,
			pairing: "paired",
		}).counts;
		if (!hostCounts) return false;
		if (pairingState === null) return null;
		return askProofForecast({
			capabilities,
			askProof: openProofSource.block,
			pairing: pairingState,
		}).counts;
	})();
	const noticeShown = approvalNoticeShown({
		mode: openMode,
		questions: openAllQuestions,
		canApprove,
	});
	const reasonsOpen = openRow !== null && dismissingAsk === openRow.ask_id;
	/* THE KEYBOARD-UP FOLD (spec §4): with several questions, the ones that are
	 *  done and not being edited shrink to one-line chips so the question under
	 *  the caret keeps the room. */
	const folded = useMemo(
		() =>
			openEditable
				? foldedQuestions({
						keyboardUp: keyboardVisible,
						editing,
						questions: openFields.map((question) => ({
							id: String(question.id),
							filled: questionDone({
								question,
								cell: draft.answers[String(question.id)],
								other: draft.others[String(question.id)],
								skipped: draft.skipped.includes(String(question.id)),
							}),
						})),
					})
				: (new Set() as ReadonlySet<string>),
		[openEditable, keyboardVisible, editing, openFields, draft],
	);
	const unfilledCount = openQuestions.filter(
		(question) => !openFilled(question),
	).length;
	const sendWords = sendLabel({
		mode: openMode ?? "answer",
		total: openAllQuestions.length,
		unfilled: unfilledCount,
	});
	const menuOpen = openRow !== null && menuAsk === openRow.ask_id;
	/* Fewer words where the footer is short of room (`footerFit`). Selected
	 * through the keyboard store so a frame changes it only when the BUCKET moves
	 * (full → short → brief, or the hint), not on every overlap frame. */
	const fit = useKeyboardFrameValue(
		(frame) =>
			footerFit({
				windowHeight,
				keyboardOverlap: frame.visible ? frame.overlap : 0,
				textScale: effectiveScale,
				menuOpen,
				canSend: openComplete,
			}),
		[windowHeight, effectiveScale, menuOpen, openComplete],
		sameFooterFit,
	);
	const approvalNotice = noticeShown
		? {
				text: t("mobile.asks.approval_notice"),
				shown: fit.notice === null ? null : t(NOTICE_WORDS[fit.notice]),
			}
		: undefined;
	/* While `canApprove === null`, `approvalNotice` stays `undefined`: the sheet
	 * starts in the exact layout a `paired` resolve settles into (`notice`
	 * absent, `SendBar` `gap-1`, `progressLine` shown), so resolving `paired`
	 * removes NOTHING and cannot shrink `chrome` or spring `body` on open.
	 * A later `unpaired` resolve draws the notice once in its `footerFit` bucket. */
	const pairActionForOutcome =
		proofOutcome !== null &&
		proofOutcome.kind === "pair_remedy" &&
		onPairPhone !== undefined;
	/** At most ONE outcome note, shown only for the ask currently in front in
	 *  Step view — never in `pinned`, never over an unrelated ask or List view. */
	const visibleProofOutcome = useMemo(() => {
		if (
			proofOutcome === null ||
			view !== "step" ||
			openRow === null ||
			proofOutcome.askId !== openRow.ask_id
		) {
			return null;
		}
		const keys = proofOutcomeNoticeKeys({
			kind: proofOutcome.kind,
			bucket: fit.notice,
			withPairAction: pairActionForOutcome,
		});
		return {
			askId: proofOutcome.askId,
			kind: proofOutcome.kind,
			text: t(keys.text),
			shown: t(keys.shown),
			pairAction: pairActionForOutcome,
		};
	}, [proofOutcome, view, openRow, fit.notice, pairActionForOutcome]);
	const holdingOutcome = visibleProofOutcome !== null;
	const announcedOutcomeRef = useRef<string | null>(null);

	/* A menu left open must not survive the sheet closing, nor greet the reader
	 *  again on an ask they stepped away from and came back to. */
	// biome-ignore lint/correctness/useExhaustiveDependencies: `expansion` and `visible` are the triggers, not values read.
	useEffect(() => {
		setMenuAsk(null);
	}, [expansion, visible]);
	const skippable = skippableQuestion({
		questions: openQuestions,
		editing,
		filled: openFilled,
		skipped: (question) => draft.skipped.includes(String(question.id)),
	});
	/* What Copy my answer would put on the clipboard: empty when the card holds
	 *  only a secret (never kept) or only skips, and then there is no button. */
	const copyable = openHasDraft
		? copyableAnswer({
				questions: openAllQuestions,
				draft: {
					answers: draft.answers,
					others: draft.others,
					skipped: [...draft.skipped],
				},
			})
		: "";
	const copyMine = () => copyText(copyable);
	/* The atomic submit: one body for EVERY question of the ask (the queue
	 *  refuses a partial map), a skipped question riding as the empty list.
	 *  Built by `asks.ts`'s ONE composition, so the `Other` door's typed text
	 *  rides the way the contract expects: a plain string in the question's
	 *  list — alone on a single-select, last on a multi-select. */
	const respondBody = (): Record<string, string[]> =>
		openRow
			? askResponseBody(openAllQuestions, {
					answers: draft.answers,
					others: draft.others,
					skipped: draft.skipped,
				})
			: {};
	/* The title is derived from the WAITING asks only (`askSheetTitle`), in the
	 *  bar's words ("1 question waiting"): a queue of timed-out or answered rows
	 *  must not claim a count (mobile #326). "All caught up" is said only once the
	 *  read has answered: while it is in flight, or when it failed with nothing
	 *  drawn, the bare noun stays, because an empty queue is not yet known. */
	const heading = askSheetTitle(shownRows);
	/* A timed-out ask can still be answered here (Send late): "All caught up" over
	 *  an unsent answer and a green button would say two opposite things. */
	const hasLateCard = shownRows.some((row) =>
		isLateAnswerable(effectiveStatus(row)),
	);
	const queueKnown = readNow && (error === "" || shownRows.length > 0);
	/* No count of any kind until THIS opening's read has landed: the rows are the
	 *  last opening's (`readNow`), and "2 questions waiting" over answered asks is
	 *  the stale-title defect this title exists to avoid. */
	const title = !readNow
		? t("mobile.asks.title_fallback")
		: heading.key === "waiting"
			? questionsWaitingLabel(heading.count)
			: queueKnown && !hasLateCard
				? t("mobile.asks.queue.caught_up")
				: t("mobile.asks.title_fallback");

	/* ---- the queue's after-send walk (spec §3) ---- */

	/** The latest rows, for timers that fire after the render that armed them. */
	const shownRowsRef = useRef(shownRows);
	shownRowsRef.current = shownRows;
	const screenReader = useScreenReaderEnabled();
	const reduceMotion = useReducedMotion();
	const closeAllowed = autoCloseAllowed({ screenReader, reduceMotion });

	/** Where the sheet goes after a settle: the next waiting ask (with the green
	 *  "Next" line when `strip`), or "All caught up". */
	const moveOn = useCallback(
		(verdict: AfterState, strip: boolean, via?: "declined" | "dismissed") => {
			setProofOutcome(null);
			if (verdict.phase === "next") {
				dispatchExpansion({ type: "pick", ask: verdict.next });
				/* The reader's place goes with it, so the next question is the next thing
				 *  read instead of focus falling to the buttons the last card left. */
				setFocusAsk(verdict.next);
				/* A decline or a dismissal moves on with a short neutral line naming
				 *  where it went (it was silent before). */
				setAfter(
					strip ? verdict : via === undefined ? null : { ...verdict, via },
				);
				return;
			}
			dispatchExpansion({ type: "pick", ask: null });
			setAfter(verdict);
		},
		[],
	);

	/* The "Sent" hold: `SENT_HOLD_MS` after an answer landed the sheet moves to the
	 *  next waiting ask - read from the queue AS IT IS NOW, so a question that
	 *  arrived in the meantime is not walked past. Any press that takes the reader
	 *  elsewhere replaces `after`, which cancels this. */
	useEffect(() => {
		if (!visible || after?.phase !== "sent" || holdingOutcome) return;
		const { askId, done } = after;
		const timer = setTimeout(
			() => {
				const now = shownRowsRef.current;
				const held = settledRows.current.get(askId);
				/* The settled row stays in the ring by its own facts even when the frame
				 *  side no longer lists it. */
				const ring =
					held === undefined || now.some((row) => row.ask_id === askId)
						? now
						: [...now, held];
				moveOn(afterAdvance({ rows: ring, settledId: askId, done }), true);
			},
			/* A screen reader is still speaking the line: the reader's place must
			 *  not move to the next ask underneath it. */
			screenReader ? SENT_HOLD_SCREEN_READER_MS : SENT_HOLD_MS,
		);
		return () => clearTimeout(timer);
	}, [after, visible, screenReader, moveOn, holdingOutcome]);

	/* The "Next: a-xxxx" line is a pointer, not a status to keep: it goes after
	 *  `NEXT_LINE_MS` (it was already announced when it appeared), or at the
	 *  reader's first move, which replaces `after`. */
	useEffect(() => {
		if (!visible || after?.phase !== "next") return;
		const timer = setTimeout(() => setAfter(null), NEXT_LINE_MS);
		return () => clearTimeout(timer);
	}, [after, visible]);

	/* "All caught up": the sheet closes itself `CAUGHT_UP_CLOSE_MS` later - unless a
	 *  screen reader or Reduce Motion is on (then it stays, announced), and unless a
	 *  question arrived meanwhile (then the line goes and the queue is shown). The
	 *  close handler is read through a ref so a parent re-render does not restart
	 *  the countdown. */
	const waitingNow = waitingAsks(shownRows).length;
	useEffect(() => {
		if (after?.phase !== "done" || !visible || holdingOutcome) return;
		if (waitingNow > 0) {
			setAfter(null);
			return;
		}
		if (!closeAllowed) return;
		const timer = setTimeout(() => onCloseRef.current(), CAUGHT_UP_CLOSE_MS);
		return () => clearTimeout(timer);
	}, [after, visible, waitingNow, closeAllowed, holdingOutcome]);

	/* Each line the sheet shows after a settle is also SAID: a strip is a live
	 *  region where the platform has one (web, Android); iOS has no such thing for
	 *  a view that appears, so it is announced. The title already says "All caught
	 *  up", so the strip does not repeat it: it carries the count, and the
	 *  announcement carries the sentence. "Sent" is only the word for a count of
	 *  answers: once the sitting has declined or dismissed anything it is "Done". */
	const neutral = declinedInSitting.current;
	/* While an uncounted outcome holds the card, the competing green "Sent" strip
	 *  and its announcement step aside so the outcome is one status, not two
	 *  contradictory banners and one garbled double-announcement. */
	const afterLine =
		holdingOutcome || after === null
			? null
			: after.phase === "next" && after.via !== undefined
				? t(
						after.via === "declined"
							? "mobile.asks.queue.declined_next"
							: "mobile.asks.queue.dismissed_next",
						{ id: after.next },
					)
				: neutral
					? t("mobile.common.done")
					: after.phase === "done"
						? t("mobile.asks.queue.sent", {
								done: after.done,
								total: after.done,
							})
						: after.phase === "next"
							? t("mobile.asks.queue.sent_next", {
									done: after.done,
									total: after.total,
									id: after.next,
								})
							: t("mobile.asks.queue.sent", {
									done: after.done,
									total: after.total,
								});
	const announced =
		holdingOutcome || after === null
			? null
			: after.phase === "done"
				? t("mobile.asks.queue.caught_up")
				: afterLine;
	/* A decline's cue is neutral grey, not the green of a send. */
	const afterNeutral = after?.phase === "next" && after.via !== undefined;
	useEffect(() => {
		if (announced === null || Platform.OS !== "ios") return;
		AccessibilityInfo.announceForAccessibility?.(announced);
	}, [announced]);

	/* Android has `accessibilityLiveRegion="polite"` on the outcome view; iOS
	 * maps `role="status"` to `UIAccessibilityTraitNone` and never speaks a newly
	 * mounted note on its own. Announce the exact sentence rendered on the
	 * outcome's `accessibilityLabel` ONCE per newly displayed outcome: the ref
	 * dedupes re-renders and text-bucket changes, and resets on close/clear. */
	useEffect(() => {
		if (!visible || visibleProofOutcome === null) {
			announcedOutcomeRef.current = null;
			return;
		}
		if (Platform.OS !== "ios") return;
		const key = `${visibleProofOutcome.askId}:${visibleProofOutcome.kind}`;
		if (announcedOutcomeRef.current === key) return;
		announcedOutcomeRef.current = key;
		AccessibilityInfo.announceForAccessibility?.(visibleProofOutcome.text);
	}, [visible, visibleProofOutcome]);

	/* A card that was open changes state under the reader (timed out, withdrawn,
	 *  answered elsewhere): say so politely. Android and the web read the card's
	 *  live region; iOS has none for a line that changes, so it is announced. The
	 *  first reading of an ask is not a change. */
	const lastStatus = useRef(new Map<string, string>());
	const openWords = openRow
		? askStateWords(
				askStateReading(
					{ ...openRow, status: openStatus },
					{ now: nowMs, answeredHere: settled.has(openRow.ask_id) },
				),
				openStatus,
			)
		: null;
	useEffect(() => {
		if (!visible || openRow === null || openWords === null) return;
		const before = lastStatus.current.get(openRow.ask_id);
		lastStatus.current.set(openRow.ask_id, openStatus);
		if (before === undefined || before === openStatus) return;
		if (Platform.OS === "ios") {
			AccessibilityInfo.announceForAccessibility?.(openWords);
		}
	}, [visible, openRow, openStatus, openWords]);
	useEffect(() => {
		if (openError === null || Platform.OS !== "ios") return;
		AccessibilityInfo.announceForAccessibility?.(openError);
	}, [openError]);
	/* Nothing is being edited once the keyboard is away, or the card moved. */
	// biome-ignore lint/correctness/useExhaustiveDependencies: `expansion` is the trigger, not a read.
	useEffect(() => {
		if (!keyboardVisible) setEditing(null);
	}, [keyboardVisible, expansion]);

	/* ---- questions that arrive while the sheet is open (follow-up of PR 2) ---- */

	const token = useId();
	useEffect(
		() => (visible ? registerOpenAskSheet(token) : undefined),
		[visible, token],
	);
	const arrived = useStore(askSheetPresence, (state) => state.arrived);
	const acknowledged = useStore(
		askSheetPresence,
		(state) => state.acknowledged,
	);
	const newIds = useMemo(
		() =>
			visible
				? newArrivals({
						arrived,
						acknowledged: new Set(acknowledged),
						rows: shownRows,
					})
				: [],
		[visible, arrived, acknowledged, shownRows],
	);
	/* An ask in front is an ask shown: it no longer counts as new. */
	useEffect(() => {
		if (visible && expansion !== null && arrived.includes(expansion)) {
			acknowledgeAskArrivals([expansion]);
		}
	}, [visible, expansion, arrived]);
	/* The cue reaches the sheet before the sheet's own read does: read once for
	 *  any new ask the rows do not hold yet. */
	const unknownNew = newIds
		.filter((id) => !shownRows.some((row) => row.ask_id === id))
		.join(",");
	// biome-ignore lint/correctness/useExhaustiveDependencies: the joined ids ARE the trigger; `load` is stable per client.
	useEffect(() => {
		if (unknownNew !== "") void load();
	}, [unknownNew]);

	/** Settle one ask, then advance the walk and re-read. On success the
	 *  expansion moves to the next outstanding ask; on refusal the sentence
	 *  stays with the row it answers and the controls come back. */
	const settle = useCallback(
		async (
			kind: SettleKind,
			row: PendingAsk,
			body?: { answers: Record<string, string[]> },
			reason?: DismissReason,
		) => {
			if (client === null || pendingAction !== null || canSettle?.() === false)
				return;
			const sessionId = String(row.session_id || currentSessionId || "");
			if (sessionId === "") {
				setRowError({
					askId: row.ask_id,
					message: READ_FAILED,
				});
				return;
			}
			/* THE REQUEST GATE, not only the button's: a control that is merely
			 *  hidden still leaves a path (a stale footer, a re-render race) for an
			 *  answer the other surfaces never send (D10). */
			if (!askActions(String(row.status || "open"))[kind]) return;
			/* Once per ask: the "Sent" hold keeps the answered card in front for a
			 *  moment, and a second press there must not send it again. */
			if (sentAsks.current.has(row.ask_id)) return;
			/* A waiting ask is dismissed WITH a reason or not at all: the agent is
			 *  still owed an answer, and it is told why none is coming. A lapsed one
			 *  carries none (`dismissNeedsReason`). */
			if (
				kind === "dismiss" &&
				dismissNeedsReason(String(row.status || "open")) &&
				reason === undefined
			)
				return;
			/* Read BEFORE the request: the row may be replaced by the re-read while it
			 *  is in flight, and whether this ask was waiting is a fact about the
			 *  moment it was answered. */
			const wasWaiting = isOutstanding(String(row.status || "open"));
			sentAsks.current.add(row.ask_id);
			setPendingAction({ askId: row.ask_id, kind });
			setRowError(null);
			/* A new attempt clears any prior outcome; it is re-set below only if
			 * THIS `respond` resolves `counted: false`. */
			setProofOutcome(null);
			try {
				if (kind === "respond" || kind === "decline") {
					/* ONE exact command body per attempt: the plain fallback and the
					 * signed body are built from this same object so `answers` on the
					 * wire equals `answers` in the digest byte-for-byte. Missing or
					 * skipped question ids normalize to `[]` (the queue's whole-map
					 * rule), never omitted. */
					let command: Record<string, unknown>;
					let digestAnswers: Record<string, string[]> | null = null;
					if (kind === "respond") {
						const answers: Record<string, string[]> = {};
						for (const question of row.questions) {
							const id = String(question.id);
							answers[id] = body?.answers?.[id] ?? [];
						}
						command = { op: "ask_respond", ask_id: row.ask_id, answers };
						digestAnswers = answers;
					} else {
						command = { op: "ask_decline", ask_id: row.ask_id };
					}
					/* Never dispatch on a guessed pairing state. An unresolved initial
					 * read, or a phone not yet `paired` whose host block IS countable,
					 * awaits the shared local read so an already-paired phone signs on
					 * an early tap and a phone that just paired while `visible` stayed
					 * true refreshes — while an unpaired phone resolves `unpaired` and
					 * sends plain at once with zero challenges (no wake retry loop).
					 * Runs AFTER `sentAsks` claimed the id, so concurrent taps still
					 * dispatch at most once. */
					const currentPairing = pairingState;
					const source = askProofSourceForRow(row);
					const hostCounts = askProofForecast({
						capabilities,
						askProof: source.block,
						pairing: "paired",
					}).counts;
					let pairing: AskPairingState;
					if (
						currentPairing === null ||
						(currentPairing !== "paired" && hostCounts)
					) {
						const fresh = await readPairingShared();
						if (visibleRef.current) setPairingState(fresh);
						pairing = fresh;
					} else {
						pairing = currentPairing;
					}
					const mode = askProofForecast({
						capabilities,
						askProof: source.block,
						pairing,
					});
					const delivered = await deliverAskAnswer({
						sessionId,
						askId: row.ask_id,
						act: kind,
						command,
						questions: row.questions,
						answers: digestAnswers,
						images: null,
						mode,
						senders: {
							requestChallenge: (sid, challengeInput) =>
								client.operatorChallenge(sid, challengeInput),
							sign: (messageInput) => signAskAnswerProof(messageInput),
							sendPlain: (sid, plainBody) =>
								client.command(sid, plainBody as unknown as CommandBody),
							sendWithProof: (sid, signedBody) =>
								client.command(sid, signedBody as unknown as CommandBody),
						},
					});
					if (kind === "respond") {
						setProofOutcome(
							delivered.counted
								? null
								: {
										askId: row.ask_id,
										kind: askProofOutcomeKind(delivered.reason),
									},
						);
					}
				} else {
					/* The reason rides only when there is one, so a lapsed ask's body
					 *  stays the shape every older daemon accepts. */
					await client.command(sessionId, {
						op: "ask_dismiss",
						ask_id: row.ask_id,
						...(reason === undefined ? {} : { reason }),
					});
				}
				/* Recorded BEFORE the re-read: the frame that lands under it may still
				 *  list the ask as open, and the merge must not resurrect it. */
				setSettled((previous) => new Set(previous).add(row.ask_id));
				settledRows.current.set(row.ask_id, row);
				/* Settled is settled: the typed text has no ask left to belong to. */
				if (!ephemeral) dropAskDraft(askDraftKeyFor(row, currentSessionId));
				setDismissingAsk(null);
				if (wasWaiting) {
					if (kind !== "respond") declinedInSitting.current = true;
					/* A WAITING ask is done: count it, then say so (spec §3). An answer
					 *  holds the card under a green "Sent" line and the sheet moves on
					 *  `SENT_HOLD_MS` later (the effect below); a decline or a dismissal
					 *  is not a "send", so it moves at once with no such line. */
					doneCount.current += 1;
					if (kind === "respond") {
						/* Holds `expansion` on this ask (`after.askId`) and locks the
						 * receipt controls. A `counted: true` answer advances on
						 * `SENT_HOLD_MS` exactly as before; an uncounted one suppresses
						 * the `SENT_HOLD_MS` timer while `holdingOutcome` is true, so
						 * `after` stays `sent` and never reaches `done` (nor arms the
						 * caught-up auto-close) until the reader moves on or closes. */
						setAfter(
							afterSent({
								rows: shownRows,
								settledId: row.ask_id,
								done: doneCount.current,
							}),
						);
					} else {
						moveOn(
							afterAdvance({
								rows: shownRows,
								settledId: row.ask_id,
								done: doneCount.current,
							}),
							false,
							kind === "decline" ? "declined" : "dismissed",
						);
					}
				} else if (kind === "respond") {
					/* A LATE ANSWER (timed-out ask): it was never in the walk, so it does
					 *  not count or advance. The card stays, and the re-read below turns
					 *  its line into "Answered late - the agent was told" (the operator's
					 *  ruling, 2026-12-17). */
					setView("step");
					dispatchExpansion({ type: "pick", ask: row.ask_id });
				} else {
					/* A LAPSED ask's Dismiss (reached from the list): back to the list,
					 *  where the rest of the queue is; it never joined the walk. */
					setView("list");
					dispatchExpansion({ type: "pick", ask: null });
				}
				await load();
			} catch (failure) {
				/* Refused: the ask may be tried again unless the re-read says it is over.
				 *  The line says what is true NOW in the shared vocabulary (and so
				 *  names the surface), never the computer's own sentence. */
				sentAsks.current.delete(row.ask_id);
				/* Decline and Dismiss are refused the same way a send is, so they are
				 *  read the same way: by what is true now, not the server's sentence. */
				await load();
				const fresh =
					readRows.current.find((entry) => entry.ask_id === row.ask_id) ?? null;
				const refusal = refusalFor({ failure, row: fresh, now: Date.now() });
				/* `state`: the card's own state line (and, with a draft, its "not sent"
				 *  note) already says what happened and where - a third red line would
				 *  repeat it. Only a refusal the card cannot explain gets one. */
				setRowError(
					refusal.kind === "state"
						? null
						: {
								askId: row.ask_id,
								message:
									refusal.kind === "open"
										? t("mobile.asks.refused_open")
										: askStateWords(refusal.reading, ""),
							},
				);
			} finally {
				setPendingAction(null);
			}
		},
		[
			client,
			canSettle,
			currentSessionId,
			load,
			pendingAction,
			shownRows,
			ephemeral,
			moveOn,
			capabilities,
			askProofSourceForRow,
			pairingState,
			readPairingShared,
		],
	);

	/* The footer's settle — the only submit path, and the guard keeps a second
	 *  press out while one is in flight, exactly as the in-body version did. */
	const settleFromFooter = (
		kind: SettleKind,
		body?: { answers: Record<string, string[]> },
		reason?: DismissReason,
	) => {
		if (openRow === null || openBusy !== null) return;
		void settle(kind, openRow, body, reason);
	};

	/* ---- the pieces the body is drawn from ---- */

	/** What a row's lines are drawn from, in one place so the card and the
	 *  collapsed row cannot read the same ask two ways. */
	const factsOf = (row: PendingAsk) => {
		const status = effectiveStatus(row);
		const sessionId = String(row.session_id || currentSessionId || "");
		/* ONE reading per ask, drawn the same in a row and on the card: the same
		 *  icon, ink and words. This phone's own answer is "answered", not "on
		 *  another phone". */
		const reading = askStateReading(
			{ ...row, status },
			{ now: nowMs, answeredHere: settled.has(row.ask_id) },
		);
		return {
			status,
			sessionId,
			foreign: sessionId !== "" && sessionId !== currentSessionId,
			reading,
			words: askStateWords(reading, status),
			left: Number(row.expires_at) - nowMs,
			urgent: Boolean(row.urgent) && isAnswerable(status),
		};
	};

	/* The audit's `timed-out-mixed` cell proves the state from this zero-size
	 *  anchor — an EXTRA id on the row, the `transcript-streaming` shape, so the
	 *  row's own id stays stable as the ask changes hands with time. */
	const timedOutAnchor = (row: PendingAsk) =>
		String(row.status || "open") === "timed_out" ? (
			<View testID={timedOutAskRowId(row.ask_id)} aria-hidden />
		) : null;

	const toggle = (askId: string) => {
		setDismissingAsk(null);
		setMenuAsk(null);
		setProofOutcome(null);
		dispatchExpansion({ type: "toggle", ask: askId });
	};

	/** The ask's own form, questions and receipt, shared by the open card and an
	 *  expanded "Earlier" row. */
	const detailOf = (row: PendingAsk) => (
		<AskDetail
			row={row}
			questions={openAllQuestions}
			fields={openFields}
			draft={draft}
			disabled={openDisabled}
			focusQuestion={focusAsk === row.ask_id}
			onFocused={clearFocusAsk}
			mode={openMode ?? "receipt"}
			folded={folded}
			onEditing={setEditing}
			watchTitle={stickyCandidate === null ? null : String(stickyCandidate.id)}
			onTitleOffscreen={setTitleOff}
			onAnswer={(id, next) =>
				setDraft((current) => ({
					...current,
					answers: { ...current.answers, [id]: next },
				}))
			}
			onOtherChange={(id, next) =>
				setDraft((current) => ({
					...current,
					others: { ...current.others, [id]: next },
				}))
			}
			onToggleSkip={(id) =>
				setDraft((current) => ({
					...current,
					skipped: current.skipped.includes(id)
						? current.skipped.filter((value) => value !== id)
						: [...current.skipped, id],
				}))
			}
		/>
	);

	/** A collapsed ask. The QUESTION leads (medium weight, up to two lines) because
	 *  it is what tells one ask from another; the state sentence sits under it in
	 *  its tone's ink and is never truncated, so a deadline is never cut off at
	 *  large text. A foreign ask names its conversation on the row's own first
	 *  line. Tapping opens it and closes the current one. An "Earlier" row expands
	 *  in place into its receipt (nothing there is pinned, so it can never sit
	 *  between a card's options and the buttons). */
	const collapsedRow = (
		row: PendingAsk,
		expanded: boolean,
		onPress: () => void,
	) => {
		const facts = factsOf(row);
		const asked = questionStart(row);
		return (
			<View key={row.ask_id}>
				<Pressable
					accessibilityRole={ROLE.button}
					accessibilityLabel={[
						facts.foreign
							? (names.get(facts.sessionId) ?? facts.sessionId)
							: "",
						asked,
						facts.words,
						/* The id the reader came for: an element that owns its children has
						 *  no other way to read it aloud. */
						row.ask_id,
					]
						.filter((part) => part !== "")
						.join(", ")}
					accessibilityState={state({ expanded })}
					onPress={onPress}
					/* The id copies on a HOLD, not on a nested control: a `Pressable`
					 *  inside this one is unreachable by a screen reader on native (the row's
					 *  own element owns its children), and the row already answers a press.
					 *  This is the same gesture the chip in the prose uses. */
					onLongPress={() => copyAskId(row.ask_id)}
					testID={askRowId(row.ask_id)}
					style={{ minHeight: TOUCH_FLOOR }}
					className="justify-center py-1"
				>
					<View className="flex-row items-start gap-x-2">
						<View className="min-w-0 flex-1">
							{facts.foreign ? (
								<Text
									numberOfLines={1}
									className="text-start text-meta text-ink-muted"
								>
									{names.get(facts.sessionId) ?? facts.sessionId}
								</Text>
							) : null}
							{asked === "" ? null : (
								<Text
									numberOfLines={2}
									className="text-start text-body-sm font-medium text-ink"
								>
									{asked}
								</Text>
							)}
							<View className="flex-row items-center gap-x-2">
								<Text className="min-w-0 flex-1 text-start text-meta">
									<AskStateText reading={facts.reading} status={facts.status} />
									{facts.urgent ? (
										<Text className="font-medium text-warning">
											{" "}
											{t("mobile.asks.urgent")}
										</Text>
									) : null}
								</Text>
								{/* The id at the row's own foot — a WITHDRAWN ask has no other
								 *  trace — on the state's line so the row keeps its 44 pt band.
								 *  A hold on the row copies it. NO COPY MARK here (review round 1,
								 *  N2): the row's tap opens it, so a `⧉` beside the id promised a
								 *  button the tap does not honour; the open card's own foot is the
								 *  control that carries it. */}
								<Text className="font-mono text-mono-sm text-ink-muted">
									{row.ask_id}
								</Text>
							</View>
						</View>
						{/* The disclosure caret mirrors in a right-to-left layout: a `▸`
						 *  points at the row's far end there, away from where the row
						 *  opens (design D6). */}
						<Text className="shrink-0 text-meta text-ink-dim" aria-hidden>
							{expanded ? "▾" : rtl ? "◂" : "▸"}
						</Text>
					</View>
				</Pressable>
				{timedOutAnchor(row)}
				{expanded ? detailOf(row) : null}
			</View>
		);
	};

	/** The open ask: ONE card — the state line first (a status region, so a
	 *  change of state is announced), the conversation only when it is another
	 *  one, then the form, whose first line is the question itself. */
	const openCard = (row: PendingAsk) => {
		const facts = factsOf(row);
		return (
			<AskCard key={`card-${row.ask_id}`} askId={row.ask_id}>
				<View
					role={ROLE.status}
					testID={askRowId(row.ask_id)}
					/* Polite, so a change of state (timed out, withdrawn, answered
					 *  elsewhere) is announced where the platform has live regions; iOS
					 *  is told by the announcement effect. */
					accessibilityLiveRegion="polite"
					className={cx(
						"flex-row flex-wrap items-baseline gap-x-2",
						/* A state that is not "waiting" is the card's headline: a tinted
						 *  strip in the state's tone, so it is not one more grey line. */
						facts.reading.state === "open"
							? undefined
							: cx(
									"rounded-md border px-3 py-2",
									askStripClass(facts.reading.tone),
								),
					)}
				>
					<AskStateText reading={facts.reading} status={facts.status} />
					{facts.urgent ? (
						<Text className="text-meta font-medium text-warning">
							{t("mobile.asks.urgent")}
						</Text>
					) : null}
				</View>
				{timedOutAnchor(row)}
				{facts.foreign ? (
					<View className="flex-row items-center gap-2">
						<Text className="min-w-0 flex-1 truncate text-meta text-ink-muted">
							{names.get(facts.sessionId) ?? facts.sessionId}
						</Text>
						{/* The route from a foreign ask to its own conversation, as an
						 *  outlined icon button with the accessible name "Open
						 *  conversation" (design D3). A press resolves to the innermost
						 *  control on both platforms (react-native-web runs only the first
						 *  PressResponder ancestor's onPress). The parent owns the
						 *  transition (clear the sheet, then navigate) so the sheet cannot
						 *  outlive the row it opened. */}
						{onOpenConversation ? (
							<IconButton
								accessibilityLabel={t("mobile.asks.open_conversation")}
								outlined
								onPress={() =>
									onOpenConversation(
										facts.sessionId,
										/* The destination's asks the reader is looking at now:
										 *  what a dismissal there is recorded against. */
										outstandingAsks(shownRows)
											.filter(
												(candidate) =>
													String(candidate.session_id || "") ===
													facts.sessionId,
											)
											.map((candidate) => candidate.ask_id),
									)
								}
								icon={({ color, size }) => (
									<ArrowUpRight color={color} size={size} />
								)}
								testID={CONTROL.askOpenConversation}
							/>
						) : null}
					</View>
				) : null}
				{(facts.foreign && row.cwd) || facts.left <= 0 ? (
					<View className="flex-row flex-wrap items-center gap-x-2">
						{facts.foreign && row.cwd ? (
							<Text className="min-w-0 flex-1 truncate text-mono-sm text-ink-dim">
								{row.cwd}
							</Text>
						) : null}
						{facts.left <= 0 ? (
							<Text className="font-mono text-meta text-ink-dim">
								{t("mobile.asks.deadline_ago", {
									duration: durationLabel(-facts.left),
								})}
							</Text>
						) : null}
					</View>
				) : null}
				{detailOf(row)}
				{/* The id at the card's foot: the one place a reader can copy what the
				 *  agent quoted, with the control at the touch floor. */}
				<AskIdFoot askId={row.ask_id} />
			</AskCard>
		);
	};

	/* ---- the queue's header and its moves (spec §3) ---- */

	const waitingRows = useMemo(() => waitingAsks(shownRows), [shownRows]);
	/* The rows that are neither waiting nor settled: timed out (the agent went on)
	 *  or too old to answer. They are reachable here and nowhere in the walk. */
	const lapsedRows = bands.current.filter(
		(row) => !isOutstanding(String(row.status || "open")),
	);
	/* Step with nothing in front (every ask timed out or settled) has no card to
	 *  draw, so the list is the surface: it is where those asks are. */
	const shownView: QueueView =
		view === "step" && expansion === null && shownRows.length > 0 && loaded
			? "list"
			: view;
	const stepper = stepperState(shownRows, expansion);
	const largeText = effectiveScale > LARGE_TEXT_SCALE;

	/** Take the reader to an ask in Step: the one move every control makes. Leaves
	 *  nothing of the last ask's footer (the reasons, the keyboard) behind. Each
	 *  ask keeps its own draft (`ask-drafts`), so coming back finds it as typed. */
	const goTo = (askId: string | null) => {
		Keyboard.dismiss();
		setDismissingAsk(null);
		setMenuAsk(null);
		setAfter(null);
		setProofOutcome(null);
		setView("step");
		dispatchExpansion({ type: "pick", ask: askId });
	};
	const stepBy = (delta: -1 | 1) => {
		/* Like the arrows: a send in flight owns the card (a swipe comes this way). */
		if (pendingAction !== null) return;
		const target = delta < 0 ? stepper.prev : stepper.next;
		if (target !== null) goTo(target);
	};
	const chooseView = (next: QueueView) => {
		Keyboard.dismiss();
		setDismissingAsk(null);
		setMenuAsk(null);
		setAfter(null);
		setProofOutcome(null);
		setView(next);
		/* Step opens on the ask the reader was on if it waits, else the head; List
		 *  starts with nothing expanded. */
		dispatchExpansion({
			type: "pick",
			ask:
				next === "step" && stepper.position !== null && expansion !== null
					? expansion
					: null,
		});
	};
	/* "Show" on the new-arrivals strip: the first new ask in queue order, in Step.
	 *  A new ask the read never returned (answered in the meantime) is dropped
	 *  rather than left as a strip that points nowhere. */
	const showNew = () => {
		/* Moving the card mid-send would mark the ask seen without showing it. */
		if (pendingAction !== null) return;
		const target = waitingRows.find((row) => newIds.includes(row.ask_id));
		if (target === undefined) {
			/* Nothing new still waits: drop the strip and re-read. */
			acknowledgeAskArrivals(newIds);
			void load();
			return;
		}
		/* Only the ask the reader is taken to is marked seen: the others keep the
		 *  strip counting until they are shown too. */
		acknowledgeAskArrivals([target.ask_id]);
		goTo(target.ask_id);
	};
	/* A horizontal swipe on the card steps the same way the arrows do. The handlers
	 *  are read through a ref so the responder is built once. */
	const swipeFacts = useRef({ step: stepBy, rtl });
	swipeFacts.current = { step: stepBy, rtl };
	const swipe = useMemo(
		() =>
			PanResponder.create({
				/* Claimed only by a clearly horizontal move, so a vertical scroll of a
				 *  tall card (and the sheet's own resize drag) never reaches it. */
				onMoveShouldSetPanResponder: (_event, gesture) =>
					Math.abs(gesture.dx) > 12 &&
					Math.abs(gesture.dx) > 2 * Math.abs(gesture.dy),
				onPanResponderRelease: (_event, gesture) => {
					const direction = swipeStep({
						dx: gesture.dx,
						dy: gesture.dy,
						rtl: swipeFacts.current.rtl,
					});
					if (direction !== 0) swipeFacts.current.step(direction);
				},
			}),
		[],
	);
	const swipeable = shownView === "step" && stepper.position !== null;

	const arrow = (delta: -1 | 1) => {
		const target = delta < 0 ? stepper.prev : stepper.next;
		/* The glyph points at where the ask lies: mirrored in a right-to-left
		 *  layout, where "next" is to the left. */
		const glyph = delta < 0 !== rtl ? "‹" : "›";
		return (
			<Pressable
				accessibilityRole={ROLE.button}
				accessibilityLabel={
					delta < 0
						? t("mobile.asks.queue.previous")
						: t("mobile.asks.queue.next")
				}
				accessibilityState={state({
					disabled: target === null || pendingAction !== null,
				})}
				/* Not while a send is in flight: its own advance would override the step. */
				disabled={target === null || pendingAction !== null}
				onPress={() => stepBy(delta)}
				testID={delta < 0 ? CONTROL.askStepPrev : CONTROL.askStepNext}
				style={{ minHeight: TOUCH_FLOOR, minWidth: TOUCH_FLOOR }}
				className="items-center justify-center"
			>
				<Text
					aria-hidden
					className={cx(
						"text-title",
						target === null || pendingAction !== null
							? "text-ink-disabled"
							: "text-ink",
					)}
				>
					{glyph}
				</Text>
			</Pressable>
		);
	};
	const positionText =
		stepper.position === null
			? null
			: t(
					largeText
						? "mobile.asks.queue.position_short"
						: "mobile.asks.queue.position",
					{ current: stepper.position, total: stepper.total },
				);
	/* What stands where the arrows would: a timed-out or settled ask reached from
	 *  the list has no place in the walk, so it is named instead. */
	const sideLabel =
		shownView === "step" && stepper.position === null && openRow !== null
			? isOutstanding(openStatus)
				? null
				: isLapsed(openStatus) || openStatus === "expired"
					? t("mobile.asks.queue.timed_out")
					: t("mobile.asks.settled")
			: null;
	const navVisible = loaded && (shownRows.length >= 2 || after !== null);
	/* The toggle has nothing to toggle once no ask waits: the list is then the only
	 *  view. It stays where a card is open (a timed-out or settled ask reached from
	 *  the list), as the way back to it. */
	const showToggle =
		waitingRows.length > 0 || (shownView === "step" && after === null);
	/* Stepping needs somewhere to step to. */
	const showStepper =
		shownView === "step" && stepper.position !== null && stepper.total > 1;
	/* WHAT ARRIVED, said as specifically as the rows allow: one new ask from another
	 *  conversation names it (the banner's own wording); anything else is a count. */
	const onlyNew =
		newIds.length === 1
			? shownRows.find((row) => row.ask_id === newIds[0])
			: undefined;
	const onlyNewSession = onlyNew ? String(onlyNew.session_id || "") : "";
	const onlyNewName =
		onlyNewSession !== "" && onlyNewSession !== currentSessionId
			? (names.get(onlyNewSession) ?? onlyNewSession)
			: null;
	const arrivedText =
		onlyNewName !== null
			? t("mobile.asks.arrival.one", { name: onlyNewName })
			: t("mobile.asks.queue.arrived", { count: newIds.length });
	const showHint =
		newIds.length > 1
			? t("mobile.asks.arrival.many_mixed", { count: newIds.length })
			: onlyNewName !== null
				? t("mobile.asks.arrival.one", { name: onlyNewName })
				: t("mobile.asks.arrival.one_unnamed");
	/* Where the answer's controls are pinned the strip rides ABOVE them in the
	 *  footer: the footer is bottom-anchored, so the card the reader is answering
	 *  keeps its place (a strip above the body pushed it down by the strip's
	 *  height, mid-answer). With no footer (a list, caught up) it is pinned up top. */
	const footerShown =
		openRow !== null &&
		after?.phase !== "sent" &&
		!settled.has(openRow.ask_id) &&
		(openMode === "answer" || openMode === "late" || openMode === "kept");
	/* Non-counted outcome copy is derived in `visibleProofOutcome` above (one
	 * note, in the budgeted bottom footer). */
	/* D7 (PR 2b follow-up): with the keyboard up the strip must not eat the card.
	 *  It shrinks to ONE line - the same words, one tap - and keeps its 44 pt hit
	 *  area without its padding. */
	const arrivedStrip =
		newIds.length === 0 ? null : keyboardVisible ? (
			<Pressable
				accessibilityRole={ROLE.button}
				accessibilityLabel={`${arrivedText}. ${t("mobile.asks.queue.show")}`}
				onPress={showNew}
				hitSlop={{ top: 6, bottom: 6 }}
				testID={SURFACE.asksSheetArrived}
				style={{ minHeight: TOUCH_FLOOR }}
				className="flex-row items-center gap-x-2 self-start rounded-full border border-info-border bg-info-wash px-3"
			>
				<Text aria-hidden className="text-meta text-info">
					●
				</Text>
				<Text numberOfLines={1} className="shrink text-meta text-ink">
					{arrivedText}
				</Text>
				<Text className="text-meta font-medium text-ink">
					{t("mobile.asks.queue.show")}
				</Text>
			</Pressable>
		) : (
			<View
				role={ROLE.status}
				testID={SURFACE.asksSheetArrived}
				className="flex-row items-center gap-x-2 rounded-md border border-info-border bg-info-wash ps-3 pe-1"
			>
				<Text aria-hidden className="text-meta text-info">
					●
				</Text>
				<Text className="min-w-0 flex-1 py-2 text-start text-body-sm text-ink">
					{arrivedText}
				</Text>
				<Pressable
					accessibilityRole={ROLE.button}
					accessibilityLabel={t("mobile.asks.queue.show")}
					accessibilityHint={showHint}
					onPress={showNew}
					testID={CONTROL.askNewShow}
					style={{ minHeight: TOUCH_FLOOR, minWidth: TOUCH_FLOOR }}
					className="items-center justify-center rounded-sm border border-accent-border bg-accent-muted px-3"
				>
					<Text className="text-body-sm font-medium text-ink">
						{t("mobile.asks.queue.show")}
					</Text>
				</Pressable>
			</View>
		);
	/* THE STICKY QUESTION TITLE (spec §4): with the keyboard up on a
	 *  multi-question ask the question being edited stays in view however far the
	 *  card scrolled. It rides at the top of the pinned FOOTER, not in the sheet's
	 *  `pinned` slot: a slot that appears when the caret enters a field re-lays the
	 *  sheet out and took the caret away again within two seconds (measured on the
	 *  web render; the footer already changes height as the keyboard comes and goes). */
	const stickyCandidate =
		keyboardVisible && openEditable && openAllQuestions.length > 1
			? (openFields.find((question) => String(question.id) === editing) ?? null)
			: null;
	/* Only once the body's own copy of the title has scrolled off the top: pinned
	 *  while the same words are on screen right above it is a duplicate. */
	const stickyQuestion = titleOff ? stickyCandidate : null;
	const pinned =
		afterLine !== null || (newIds.length > 0 && !footerShown) || navVisible ? (
			<View className="gap-2 py-2">
				{afterLine === null ? null : (
					<View
						role={ROLE.status}
						testID={SURFACE.asksSheetAfter}
						className={cx(
							"flex-row items-center gap-x-2 rounded-md border px-3 py-2",
							afterNeutral
								? "border-hairline bg-elevated"
								: "border-success-border bg-success-wash",
						)}
					>
						<Text
							aria-hidden
							className={cx(
								"text-body-sm font-medium",
								afterNeutral ? "text-ink-dim" : "text-success",
							)}
						>
							{afterNeutral ? "⊘" : "✓"}
						</Text>
						<Text className="min-w-0 flex-1 text-start text-body-sm text-ink">
							{afterLine}
						</Text>
					</View>
				)}
				{footerShown ? null : arrivedStrip}
				{navVisible ? (
					<View className="flex-row items-center gap-x-1">
						{showStepper ? (
							<>
								{arrow(-1)}
								<Text
									role={ROLE.status}
									accessibilityLabel={t("mobile.asks.queue.position_label", {
										current: stepper.position ?? 0,
										total: stepper.total,
									})}
									testID={SURFACE.asksSheetPosition}
									className="min-w-0 shrink text-center text-body font-medium text-ink"
								>
									{positionText}
								</Text>
								{arrow(1)}
								<View className="flex-1" />
							</>
						) : (
							<Text className="min-w-0 flex-1 text-start text-meta font-medium text-ink-muted">
								{sideLabel ?? ""}
							</Text>
						)}
						{showToggle ? (
							<View className="shrink-0">
								<Segmented
									label={t("mobile.asks.queue.view_label")}
									options={[
										{
											value: "step",
											label: t("mobile.asks.queue.view_step"),
											testID: CONTROL.askViewStep,
										},
										{
											value: "list",
											label: t("mobile.asks.queue.view_list"),
											testID: CONTROL.askViewList,
										},
									]}
									value={shownView}
									onChange={chooseView}
									disabled={pendingAction !== null}
									testID={CONTROL.askViewToggle}
								/>
							</View>
						) : null}
					</View>
				) : null}
			</View>
		) : undefined;

	return (
		<Sheet
			visible={visible}
			/* Back / Escape / the scrim put the `⋯` menu away first, and the sheet
			 *  only on the next press (the menu sits over the card). */
			onClose={() => {
				if (menuOpen) setMenuAsk(null);
				else onClose();
			}}
			title={title}
			testID={SURFACE.asksSheet}
			/* The queue is a list, so it takes the half detent; one ask fits its
			 *  content (the model-list precedent, components.md §8). */
			detent={listed.length > 1 ? "half" : "content"}
			/* The stepper and the green lines stay put while the card scrolls. */
			pinned={pinned}
			/* THE TWO SIZES AND THE KEYBOARD (this sheet's own brief): Medium
			 *  hugs the content and Large gives a long question room for its option
			 *  cards; the platform's own swipe-down puts the keyboard away, and a
			 *  first tap outside it does the same instead of throwing a typed
			 *  answer away. The chosen size is remembered for the app run, in
			 *  memory only — the same rule the draft below follows. */
			resizable
			resizeKey="asks"
			keyboardDismissMode={
				Platform.OS === "web"
					? "none"
					: Platform.OS === "ios"
						? "interactive"
						: "on-drag"
			}
			dismissKeyboardOnScrimTap
			dismissKeyboardOnBodyTap
			/* THE ANSWERING CONTROLS ARE PINNED, and so is the refusal line — the
			 *  kit's three-region rule (`Sheet`'s `footer` doc; the #69 precedent
			 *  on three sibling sheets). Measured on iphone-se at 100 %: the
			 *  actions sat WHOLLY below the fold (design D2), and a scrolling
			 *  control is the one thing an answer sheet must not hide. The
			 *  scrolling body keeps the questions; the footer holds the verbs for
			 *  whichever ask is expanded. */
			footer={
				footerShown ? (
					<View className="gap-2">
						{stickyQuestion === null ? null : (
							<View
								testID={SURFACE.asksSheetSticky}
								className="rounded-md border border-hairline bg-surface px-3 py-2"
							>
								<Text className="text-start text-meta text-ink-dim">
									{t("mobile.asks.question_of", {
										number: openAllQuestions.indexOf(stickyQuestion) + 1,
										total: openAllQuestions.length,
									})}
								</Text>
								<Text
									numberOfLines={2}
									className="text-start text-body-sm font-medium text-ink"
								>
									{stickyQuestion.question}
								</Text>
							</View>
						)}
						{arrivedStrip}
						{openError !== null ? (
							<Text
								role={ROLE.alert}
								testID={SURFACE.asksSheetRefusal}
								className="text-body-sm text-danger"
							>
								{openError}
							</Text>
						) : null}
						{reasonsOpen ? (
							/* WHY, BEFORE A WAITING ASK GOES (the relay card's own door): the
							 *  agent is still owed an answer, so it is told why none is
							 *  coming, and nothing is sent until a reason is chosen. The
							 *  reasons REPLACE the answering pair while they are up, so a
							 *  reader with a drafted answer cannot read "Answered in chat"
							 *  as "send my answer" from eight points beside Send. */
							<View className="gap-1">
								<Text className="text-start text-meta text-ink-dim">
									{t("mobile.asks.dismiss_title", {
										count: Math.max(1, openAllQuestions.length),
									})}
								</Text>
								{DISMISS_REASONS.map((reason) => (
									<Pressable
										key={reason}
										accessibilityRole={ROLE.button}
										accessibilityState={state({
											disabled: openBusy !== null,
											busy: openBusy === "dismiss" && sentReason === reason,
										})}
										disabled={openBusy !== null}
										onPress={() => {
											setSentReason(reason);
											settleFromFooter("dismiss", undefined, reason);
										}}
										testID={askDismissReasonId(reason)}
										style={{ minHeight: TOUCH_FLOOR }}
										className="justify-center rounded-sm px-2 py-1.5"
									>
										<Text
											className={cx(
												"text-start text-body-sm",
												openBusy !== null && sentReason !== reason
													? "text-ink-disabled"
													: "text-ink",
											)}
										>
											{t(REASON_COPY[reason].label)}
										</Text>
										<Text className="text-start text-meta text-ink-dim">
											{t(REASON_COPY[reason].note)}
										</Text>
									</Pressable>
								))}
								<Button
									label={t("mobile.common.cancel")}
									variant="quiet"
									onPress={() => {
										setDismissingAsk(null);
										setRowError(null);
									}}
									disabled={openBusy !== null}
									testID={CONTROL.askDismissCancel}
								/>
							</View>
						) : (
							<>
								{/* THE SEND BAR (spec §4): Send and `⋯` in ONE row, always - the
								 *  same row with the keyboard up or down, so Decline and Dismiss…
								 *  never vanish behind it. Its words say why Send is grey. A timed-out
								 *  ask reads Send late and keeps only Dismiss (nobody waits to be
								 *  told a decline). */}
								{openMode === "answer" || openMode === "late" ? (
									<SendBar
										label={sendWords}
										canSend={openComplete}
										busy={openBusy}
										disabled={openDisabled}
										onSend={() =>
											settleFromFooter("respond", { answers: respondBody() })
										}
										notice={approvalNotice}
										menu={
											openMode === "answer"
												? {
														open: menuOpen,
														onToggle: () =>
															setMenuAsk(menuOpen ? null : openRow.ask_id),
														decline: openActions.decline
															? {
																	onPress: () => {
																		setMenuAsk(null);
																		settleFromFooter("decline");
																	},
																}
															: null,
														dismiss: dismissNeedsReason(openStatus)
															? {
																	onPress: () => {
																		setMenuAsk(null);
																		setDismissingAsk(openRow.ask_id);
																	},
																}
															: null,
														skip:
															skippable === null
																? null
																: {
																		note:
																			openAllQuestions.length > 1
																				? t("mobile.asks.question_of", {
																						number:
																							openAllQuestions.indexOf(
																								skippable,
																							) + 1,
																						total: openAllQuestions.length,
																					})
																				: undefined,
																		onPress: () => {
																			setMenuAsk(null);
																			Keyboard.dismiss();
																			const id = String(skippable.id);
																			setDraft((current) => ({
																				...current,
																				skipped: current.skipped.includes(id)
																					? current.skipped
																					: [...current.skipped, id],
																			}));
																		},
																	},
													}
												: undefined
										}
									/>
								) : null}
								{(openMode === "answer" || openMode === "late") &&
								progressLine !== null &&
								(approvalNotice === undefined || fit.hint) ? (
									<Text className="text-start text-meta text-ink-dim">
										{progressLine}
									</Text>
								) : null}
								{/* The ask is over but the reader's words are kept (or a late card
								 *  holds some): Copy my answer, so nothing typed is lost. */}
								{copyable !== "" &&
								(openMode === "kept" || openMode === "late") ? (
									<Button
										label={t("mobile.asks.copy_answer")}
										variant="outline"
										onPress={copyMine}
										testID={CONTROL.askCopyAnswer}
									/>
								) : null}
								{/* A LAPSED ask goes at once - the agent already walked past it - and
								 *  it is a quiet button, never beside Send's weight. Not
								 *  `openDisabled`: that is the ANSWER's gate; only the in-flight
								 *  guard applies. */}
								{openActions.dismiss && !dismissNeedsReason(openStatus) ? (
									<Button
										label={t("mobile.asks.dismiss")}
										variant="quiet"
										onPress={() => settleFromFooter("dismiss")}
										disabled={openBusy !== null}
										loading={openBusy === "dismiss"}
										testID={CONTROL.askDismiss}
									/>
								) : null}
							</>
						)}
					</View>
				) : visibleProofOutcome !== null ? (
					/* THE ONE UNCOUNTED OUTCOME NOTE, in the bottom `footer` slot
					 *  budgeted by `footerFit` (never `Sheet.pinned`): complete compact
					 *  sentences per `fit.notice` bucket so footer height never exceeds
					 *  the pre-send SendBar budget at that bucket, full sentence on
					 *  `accessibilityLabel` and iOS's single explicit announcement. */
					<View className="gap-2">
						<View
							role={ROLE.status}
							accessibilityLiveRegion="polite"
							testID={SURFACE.asksSheetProofOutcome}
						>
							{/* Native: `accessibilityLabel` replaces child text for TalkBack
							 *  and VoiceOver, so the full sentence is read ONCE and never
							 *  doubled with `shown`. Web ignores `accessibilityLabel` on a
							 *  status region: follow SendBar's pattern (aria-hidden visible
							 *  line + visually hidden full-sentence sibling) so web's
							 *  role="status" announces the full post-send `text` too (D2-1). */}
							<Text
								className="text-start text-meta text-ink-dim"
								{...(Platform.OS === "web"
									? { "aria-hidden": true }
									: { accessibilityLabel: visibleProofOutcome.text })}
							>
								{visibleProofOutcome.shown}
							</Text>
							{Platform.OS === "web" ? (
								<Text
									style={{
										position: "absolute",
										width: 1,
										height: 1,
										overflow: "hidden",
										opacity: 0,
									}}
								>
									{visibleProofOutcome.text}
								</Text>
							) : null}
						</View>
						{visibleProofOutcome.pairAction && onPairPhone !== undefined ? (
							<Button
								label={t("mobile.operator_pairing.pair_phone")}
								variant="outline"
								labelLines={1}
								onPress={() => {
									setProofOutcome(null);
									onPairPhone();
								}}
								testID={CONTROL.askProofPair}
							/>
						) : null}
					</View>
				) : undefined
			}
		>
			<View
				className="gap-2"
				testID={SURFACE.asksSheetBody}
				onTouchStart={menuOpen ? () => setMenuAsk(null) : undefined}
				{...(swipeable ? swipe.panHandlers : {})}
			>
				{/* The bounded read naming its own bound: a prefix must never sit
				 *  beside a full count and read as complete. No numeral: the aggregate
				 *  route is uncapped, so any figure here would borrow the projection
				 *  frame's cap rather than state this route's (agent review round 1,
				 *  n1). */}
				{truncated ? (
					<Text className="text-meta text-ink-dim">
						{t("mobile.asks.truncated")}
					</Text>
				) : null}
				{/* The read's failure line sits ABOVE the rows, and that is the placement
				 *  that does not move the form. The sheet is bottom-anchored and grows
				 *  UPWARD (`Sheet`: `justify-end`), so a line inserted above the rows
				 *  leaves everything beneath it where it was, while one below them lifts
				 *  the answer form by the line's height (measured on the round-2 build:
				 *  Answer 729 -> 705 px, round 3 U13). One regime still moves: a queue
				 *  tall enough to scroll sits at offset 0, where a line at the top pushes
				 *  the rows down by its height (and none would have moved below them) -
				 *  accepted, because the common failure is a short seeded queue that fits
				 *  its detent, and a line scrolled out of sight would hide the failure.
				 *  Its copy is scoped to the list while rows are drawn (`readFailureNotice`).
				 *  "Try again" re-runs the same read; the rows stay where they are. */}
				{error !== "" ? (
					<View className="gap-1">
						<Text
							className="text-body-sm text-danger"
							testID={SURFACE.asksSheetError}
						>
							{readFailureNotice(error, shownRows.length)}
						</Text>
						<View className="self-start">
							<Button
								label={t("mobile.common.try_again")}
								variant="outline"
								size="sm"
								onPress={() => void load()}
								testID={CONTROL.asksReadRetry}
							/>
						</View>
					</View>
				) : null}
				{/* The loading line is not decoration: without it the sheet paints
				 *  its empty state while the read is still in flight, so "nothing
				 *  waiting" is shown about an answer that has not arrived yet. */}
				{!loaded && error === "" && shownRows.length === 0 ? (
					<Text
						className="text-body-sm text-ink-muted"
						testID={SURFACE.asksSheetLoading}
					>
						{t("mobile.asks.loading")}
					</Text>
				) : null}
				{loaded && rows.length === 0 && error === "" ? (
					<Text
						className="text-body-sm text-ink-muted"
						testID={SURFACE.asksSheetEmpty}
					>
						{t("mobile.asks.empty")}
					</Text>
				) : null}
				{/* STEP: the ask in front, ONE card - the reader came to read it, and it
				 *  is the one the pinned buttons answer. LIST: one row per ask (waiting
				 *  first, in queue order), the timed-out ones under their own heading,
				 *  then the settled ones, which expand in place into their receipt. */}
				{shownView === "step" ? (
					openRow === null ? null : (
						openCard(openRow)
					)
				) : (
					<>
						{waitingRows.map((row) =>
							collapsedRow(row, false, () => goTo(row.ask_id)),
						)}
						{lapsedRows.length > 0 ? (
							<>
								<Text
									accessibilityRole={ROLE.header}
									className="pt-2 text-meta font-medium text-ink-muted"
								>
									{t("mobile.asks.queue.timed_out")}
								</Text>
								{lapsedRows.map((row) =>
									collapsedRow(row, false, () => goTo(row.ask_id)),
								)}
							</>
						) : null}
						{bands.earlier.length > 0 ? (
							<>
								<Text
									accessibilityRole={ROLE.header}
									className="pt-2 text-meta font-medium text-ink-muted"
								>
									{t("mobile.asks.settled")}
								</Text>
								{bands.earlier.map((row) =>
									collapsedRow(row, openAsk === row.ask_id, () =>
										toggle(row.ask_id),
									),
								)}
							</>
						) : null}
					</>
				)}
				{/* §1.4's honesty line, now LAST (ask-panel parity, Ben 2026-11-23; it
				 *  used to lead the sheet, per §5): the app cannot alert while closed, and a
				 *  queue surface that let a reader believe otherwise would be the one
				 *  lie this design exists to refuse. It stays on the sheet, but it is
				 *  context, not the first thing a reader meets — the question is. Dim
				 *  ink on purpose; it is not a warning. */}
				<Text className="text-meta text-ink-dim">
					{t("mobile.asks.honesty")}
				</Text>
				<KeyboardDoneBar />
			</View>
		</Sheet>
	);
});
