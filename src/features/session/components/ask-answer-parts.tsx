import { Ellipsis, Eye, EyeOff, Lock } from "lucide-react-native";
import { useCallback, useId, useState } from "react";
import { Platform, Pressable, Text, TextInput, View } from "react-native";

import type { AskQuestion } from "@/contracts";
import type { SendLabel } from "@/features/session/ask-answer";
import type {
	AskStateKey,
	AskStateReading,
	AskStateTone,
} from "@/features/session/ask-state";
import { durationLabel } from "@/features/session/asks";
import { type NoParamKey, t } from "@/i18n";
import { haptic } from "@/lib/haptics";
import { useUiStore } from "@/state/ui-store";
import {
	askAnswerFieldId,
	askSummaryChipId,
	CONTROL,
	ROLE,
	SURFACE,
	state,
} from "@/ui/a11y";
import { useTokenColor } from "@/ui/appearance";
import { Button } from "@/ui/components/button";
import { IconButton } from "@/ui/components/icon-button";
import { TOUCH_FLOOR } from "@/ui/layout";
import { cx } from "@/ui/variants";

/**
 * The answer card's pieces (PR 2c): the one state line, the secret field's eye,
 * a folded question's chip, the sticky Send bar with its `⋯` menu, and the
 * keyboard's Done bar. Kept out of `asks-sheet.tsx` so that file's diff is the
 * wiring and these are readable on their own.
 */

/* ------------------------------------------------------------- state words */

/** The catalogue key of each state's words. A `Record` over the whole union, so
 *  a state added to `AskStateKey` without words does not compile. */
const STATE_WORDS = {
	open: "mobile.asks.state.open",
	open_overdue: "mobile.asks.state.open_overdue",
	delivering: "mobile.asks.state.delivering",
	answered: "mobile.asks.state.answered",
	answered_desktop: "mobile.asks.state.answered_desktop",
	answered_terminal: "mobile.asks.state.answered_terminal",
	answered_remote: "mobile.asks.state.answered_remote",
	late: "mobile.asks.state.late",
	timed_out: "mobile.asks.state.timed_out",
	declined: "mobile.asks.state.declined",
	dismissed: "mobile.asks.state.dismissed",
	withdrawn: "mobile.asks.state.withdrawn",
	expired: "mobile.asks.state.expired",
	not_sent: "mobile.asks.state.not_sent",
} as const satisfies Record<Exclude<AskStateKey, "unknown">, NoParamKey>;

/** What a reading SAYS, in the catalogue's words. `status` is the wire word, used
 *  only for a state this build does not know. */
export const askStateWords = (
	reading: AskStateReading,
	status: string,
): string => {
	if (reading.state === "unknown") {
		return t("mobile.asks.state.unknown", {
			status: status.replace(/_/g, " "),
		});
	}
	if (reading.state === "open" && reading.remainingMs !== null) {
		return t("mobile.asks.state.open_in", {
			duration: durationLabel(reading.remainingMs),
		});
	}
	return t(STATE_WORDS[reading.state]);
};

const ICON_GLYPH = {
	dot: "●",
	spinner: "⟳",
	check: "✓",
	check_device: "✓",
	timer: "⏱",
	blocked: "⊘",
	undo: "↩",
	alert: "!",
} as const;

/** The tone's ink. Green and amber are the tones that carry meaning, so they use
 *  the app's own success/warning text roles (the contrast numbers live with them,
 *  `ui/variants.ts`); grey is the quiet register and red the failure one. */
export const askToneClass = (tone: AskStateTone): string => {
	switch (tone) {
		case "green":
			return "text-success";
		case "amber":
			return "text-warning";
		case "red":
			return "text-danger";
		default:
			return "text-ink-dim";
	}
};

/** The tinted container of a card's state strip: the tone's wash and border. */
export const askStripClass = (tone: AskStateTone): string => {
	switch (tone) {
		case "green":
			return "border-success-border bg-success-wash";
		case "amber":
			return "border-warning-border bg-warning-wash";
		case "red":
			return "border-danger-border bg-danger-wash";
		default:
			return "border-hairline bg-elevated";
	}
};

/** One state, said ONE way everywhere in the sheet: icon, ink and words from the
 *  same reading. Inline (a `Text`), so a row can put it beside an id and the card
 *  can wrap it in a status region. The icon is decorative: the words carry it. */
export const AskStateText = ({
	reading,
	status,
	className,
}: {
	reading: AskStateReading;
	status: string;
	className?: string;
}) => (
	<Text
		className={cx(
			"text-start text-meta",
			askToneClass(reading.tone),
			className,
		)}
	>
		<Text aria-hidden>{ICON_GLYPH[reading.icon]} </Text>
		{askStateWords(reading, status)}
	</Text>
);

/* ------------------------------------------------------------------ copy */

/** Copy text to the clipboard with the app's one confirmation (a light tick and a
 *  toast), loaded on use for the reason `useCopyAskId` gives. */
export const useCopyText = () => {
	const showToast = useUiStore((store) => store.showToast);
	return useCallback(
		(text: string) => {
			/* Never an empty write: it would wipe what the reader had on the
			 *  clipboard and still say "Answer copied". */
			if (text === "") return;
			haptic("light");
			void import("expo-clipboard").then((Clipboard) =>
				Clipboard.setStringAsync(text),
			);
			showToast(t("mobile.asks.answer_copied"));
		},
		[showToast],
	);
};

/* ----------------------------------------------------------- secret field */

/** A secret answer: a masked field, an eye that reveals it (the label names the
 *  action, "Show answer" / "Hide answer"), and the lock note that says where it
 *  goes. No `Other` row beside it - a secret is one value. */
export const SecretField = ({
	question,
	value,
	onChange,
	onFocus,
	disabled,
}: {
	question: AskQuestion;
	value: string;
	onChange: (next: string) => void;
	onFocus: () => void;
	disabled: boolean;
}) => {
	const [shown, setShown] = useState(false);
	const placeholder = useTokenColor("ink-muted");
	const lockInk = useTokenColor("ink-dim");
	const eyeInk = useTokenColor("ink-muted");
	return (
		<View className="gap-1">
			<View className="flex-row items-center gap-x-1">
				<TextInput
					onFocus={onFocus}
					testID={askAnswerFieldId(String(question.id))}
					className="min-h-11 min-w-0 flex-1 rounded-sm border border-border-control bg-elevated px-3 text-body text-ink"
					value={value}
					onChangeText={onChange}
					editable={!disabled}
					placeholder={t("mobile.asks.secret_placeholder")}
					placeholderTextColor={placeholder}
					secureTextEntry={!shown}
					autoCapitalize="none"
					autoCorrect={false}
					/* Done puts the keyboard away and NEVER submits (design D6). */
					returnKeyType="done"
					submitBehavior="blurAndSubmit"
					// 16 pt or the OS zooms the whole page on focus.
					style={{ fontSize: 16 }}
					accessibilityLabel={
						question.question || t("mobile.asks.secret_placeholder")
					}
				/>
				<Pressable
					accessibilityRole={ROLE.button}
					accessibilityLabel={
						shown ? t("mobile.asks.secret_hide") : t("mobile.asks.secret_show")
					}
					accessibilityState={state({ expanded: shown })}
					onPress={() => setShown((current) => !current)}
					testID={CONTROL.askSecretToggle}
					style={{ minHeight: TOUCH_FLOOR, minWidth: TOUCH_FLOOR }}
					className="items-center justify-center"
				>
					{shown ? (
						<EyeOff color={eyeInk} size={20} />
					) : (
						<Eye color={eyeInk} size={20} />
					)}
				</Pressable>
			</View>
			<View className="flex-row items-start gap-x-1.5">
				<View className="pt-0.5" aria-hidden>
					<Lock color={lockInk} size={13} />
				</View>
				<Text className="min-w-0 flex-1 text-start text-meta text-ink-dim">
					{question.persist
						? t("mobile.asks.secret_note_saved")
						: t("mobile.asks.secret_note")}
				</Text>
			</View>
		</View>
	);
};

/* -------------------------------------------------------------- the chip */

/** A finished question folded to one line while the keyboard is up on a
 *  multi-question ask: "Q1 · Option B ✓". Pressing it opens the question again. */
export const AnswerChip = ({
	question,
	number,
	answer,
	onPress,
}: {
	question: AskQuestion;
	number: number;
	/** The words that stand for the answer; `null` is a skipped question. */
	answer: string | null;
	onPress: () => void;
}) => {
	const words = answer ?? t("mobile.asks.summary.skipped");
	return (
		<Pressable
			accessibilityRole={ROLE.button}
			accessibilityLabel={t("mobile.asks.summary.chip_label", {
				number,
				answer: words,
			})}
			onPress={onPress}
			testID={askSummaryChipId(String(question.id))}
			style={{ minHeight: TOUCH_FLOOR }}
			className="flex-row items-center gap-x-2 rounded-md border border-hairline bg-elevated px-3"
		>
			<Text
				numberOfLines={1}
				className="min-w-0 flex-1 text-start text-body-sm text-ink"
			>
				{t("mobile.asks.summary.chip", { number, answer: words })}
			</Text>
			<Text aria-hidden className="text-body-sm font-medium text-success">
				✓
			</Text>
		</Pressable>
	);
};

/* ----------------------------------------------------------- the Send bar */

const SEND_LABELS = {
	send_answer: "mobile.asks.send_answer",
	send_answers: "mobile.asks.send_answers",
	send_late: "mobile.asks.send_late",
} as const satisfies Record<Exclude<SendLabel["key"], "send_more">, NoParamKey>;

export const sendLabelText = (label: SendLabel): string =>
	label.key === "send_more"
		? t("mobile.asks.send_more", { count: label.count })
		: t(SEND_LABELS[label.key]);

/** One row of the `⋯` menu. */
const MenuItem = ({
	label,
	note,
	danger,
	disabled,
	onPress,
	testID,
	hint,
}: {
	label: string;
	note?: string;
	danger?: boolean;
	disabled: boolean;
	onPress: () => void;
	testID: string;
	hint?: string;
}) => (
	<Pressable
		accessibilityRole="menuitem"
		accessibilityLabel={note === undefined ? label : `${label}. ${note}`}
		accessibilityHint={hint}
		accessibilityState={state({ disabled })}
		disabled={disabled}
		onPress={onPress}
		testID={testID}
		style={{ minHeight: TOUCH_FLOOR }}
		className="justify-center rounded-sm px-2 py-1.5"
	>
		<Text
			className={cx(
				"text-start text-body-sm",
				disabled ? "text-ink-disabled" : danger ? "text-danger" : "text-ink",
			)}
		>
			{label}
		</Text>
		{note === undefined ? null : (
			<Text className="text-start text-meta text-ink-dim">{note}</Text>
		)}
	</Pressable>
);

/**
 * THE STICKY SEND BAR (spec §4): the primary Send and a `⋯` beside it, ONE row,
 * in the sheet's pinned footer - which the sheet lifts above the keyboard - so
 * Decline and Dismiss… no longer disappear when the keyboard comes up (ask-panel
 * parity frames 27a/27b). The menu opens upward over the bar's own row.
 */
export const SendBar = ({
	label,
	canSend,
	busy,
	disabled,
	onSend,
	notice,
	menu,
}: {
	label: SendLabel;
	canSend: boolean;
	busy: "respond" | "decline" | "dismiss" | null;
	/** The whole card is locked (a settle in flight, the "Sent" hold). */
	disabled: boolean;
	onSend: () => void;
	/** The line directly above Send, under the open menu: it is about the answer,
	 *  not about Decline or Dismiss…. `shown` is what fits (`null`: nothing does
	 *  while the menu is open); `text` is the whole sentence, which a screen reader
	 *  hears with Send at every size. */
	notice?: { text: string; shown: string | null };
	/** The `⋯` and what it holds; absent where the card has nothing to put in it. */
	menu?: {
		open: boolean;
		onToggle: () => void;
		decline: { onPress: () => void } | null;
		dismiss: { onPress: () => void } | null;
		/** `note` names the question it skips (`Question 2 of 3`) so a skip is
		 *  never silent about which one goes. */
		skip: { onPress: () => void; note?: string } | null;
	};
}) => {
	const items =
		menu === undefined
			? 0
			: [menu.decline, menu.dismiss, menu.skip].filter(Boolean).length;
	const noticeId = useId();
	const drawn = notice?.shown ?? null;
	return (
		<View className={drawn === null ? "gap-1" : "gap-2"}>
			{menu?.open && items > 0 ? (
				<View
					accessibilityRole="menu"
					className="rounded-md border border-hairline bg-elevated py-1"
				>
					{menu.decline === null ? null : (
						<MenuItem
							label={t("mobile.asks.decline")}
							note={t("mobile.asks.decline_hint")}
							danger
							disabled={disabled || busy !== null}
							onPress={menu.decline.onPress}
							testID={CONTROL.askDecline}
						/>
					)}
					{menu.dismiss === null ? null : (
						<MenuItem
							label={t("mobile.asks.dismiss_open")}
							disabled={disabled || busy !== null}
							onPress={menu.dismiss.onPress}
							testID={CONTROL.askDismiss}
						/>
					)}
					{menu.skip === null ? null : (
						<MenuItem
							label={t("mobile.asks.skip")}
							note={menu.skip.note}
							disabled={disabled || busy !== null}
							onPress={menu.skip.onPress}
							testID={CONTROL.askMenuSkip}
						/>
					)}
				</View>
			) : null}
			{notice === undefined || drawn === null ? null : (
				<Text
					testID={SURFACE.asksSheetApprovalNotice}
					className="text-start text-meta text-ink-dim"
					/* Read whole however few words are drawn. On the web the hidden
					 *  sentence below is what is read, so this one is not read twice. */
					{...(Platform.OS === "web"
						? { "aria-hidden": true }
						: { accessibilityLabel: notice.text })}
				>
					{drawn}
				</Text>
			)}
			{notice !== undefined && Platform.OS === "web" ? (
				/* Send's description on the web, where `accessibilityHint` reaches
				 *  nothing: always the whole sentence, so it cannot point at the drawn
				 *  line (`agent-avatar-view.tsx` hides its hint the same way). */
				<Text
					nativeID={noticeId}
					style={{
						position: "absolute",
						width: 1,
						height: 1,
						overflow: "hidden",
						opacity: 0,
					}}
				>
					{notice.text}
				</Text>
			) : null}
			<View className="flex-row items-center gap-x-2">
				<View className="min-w-0 flex-1">
					<Button
						label={sendLabelText(label)}
						fill
						onPress={onSend}
						disabled={disabled || !canSend}
						loading={busy === "respond"}
						accessibilityHint={notice?.text}
						describedBy={notice === undefined ? undefined : noticeId}
						testID={CONTROL.askRespond}
					/>
				</View>
				{menu === undefined || items === 0 ? null : (
					<IconButton
						accessibilityLabel={t("mobile.asks.more_actions")}
						expanded={menu.open}
						outlined
						disabled={busy !== null}
						onPress={menu.onToggle}
						icon={({ color, size }) => <Ellipsis color={color} size={size} />}
						testID={CONTROL.askMore}
					/>
				)}
			</View>
		</View>
	);
};
