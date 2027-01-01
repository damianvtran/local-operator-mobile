// biome-ignore-all lint/suspicious/noArrayIndexKey: every list in this file is regenerated from the same source on each render (a parsed string, a diff, a todo phase), so position IS the identity — the case React's own key docs exempt. A content-derived key would be recomputed every frame to produce the same value.

import {
	ArrowUp,
	Check,
	ChevronDown,
	ChevronUp,
	ClipboardPaste,
	FileText,
	Folder,
	Info,
	Keyboard as KeyboardIcon,
	Mic,
	MoreHorizontal,
	Paperclip,
	Pause,
	Play,
	SlidersHorizontal,
	Square,
	TriangleAlert,
	X,
} from "lucide-react-native";
import {
	memo,
	type ReactElement,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	AccessibilityInfo,
	ActivityIndicator,
	Image,
	Keyboard,
	type LayoutChangeEvent,
	Platform,
	Pressable,
	ScrollView,
	Text,
	type TextInput,
	type TextInputProps,
	useWindowDimensions,
	View,
} from "react-native";

import { useKeyboardHandler } from "react-native-keyboard-controller";
import Animated, {
	cancelAnimation,
	Easing,
	interpolate,
	runOnJS,
	runOnUI,
	useAnimatedReaction,
	useAnimatedStyle,
	useReducedMotion,
	useSharedValue,
	withTiming,
} from "react-native-reanimated";
import type { PromptImage, SkillEntry } from "@/contracts";
import { useLocaleFrame } from "@/features/auth/connection-provider";
import { useClipboardImageOffer } from "@/features/session/attach-clipboard";
import { createAttachmentSheetHandoff } from "@/features/session/attach-handoff";
import { attachLocksWhilePicking } from "@/features/session/attach-latch";
import {
	type AttachSource,
	type PasteVia,
	pasteOfferComposing,
} from "@/features/session/attach-rule";
import type { ComposerChip } from "@/features/session/chip-labels";
import { AttachSheet } from "@/features/session/components/attach-sheet";
import {
	SkillTray,
	type SkillTrayProps,
	type TrayRow,
} from "@/features/session/components/skill-tray";
import { ComposerStateMarkers } from "@/features/session/components/state-markers";
import {
	attachmentLabel,
	type ComposerControls,
	composerCopy,
	composerFeedback,
	noticeActionName,
} from "@/features/session/composer";
import type { ComposerCompaction } from "@/features/session/composer-compaction";
import {
	composerControlsPlan,
	customMarkInset,
	type FolderSource,
	folderControlLabel,
	moreHasRows,
	runSettingsControl,
	runSettingsSummary,
} from "@/features/session/composer-controls";
import {
	ATTACH_GLYPH_PT,
	COMPOSER_ACTION_CLUSTER,
	COMPOSER_CHIP_TRAILING,
	COMPOSER_CHIP_ZONE,
	COMPOSER_CONTROLS_ROW,
	COMPOSER_DISC,
	COMPOSER_META_GAP_PT,
	COMPOSER_META_ROW,
	NOTICE_GLYPH_COLUMN_PT,
	noticeActionPlan,
	queuedChipWidthEstimate,
} from "@/features/session/composer-layout";
import {
	COMPOSER_CARD_MARGIN,
	COMPOSER_CONTROLS_GAP,
	COMPOSER_FIELD_BOX,
	COMPOSER_GLASS_LAYER_RADIUS,
	COMPOSER_MORPH_EASING,
	COMPOSER_MORPH_MS,
	COMPOSER_PILL_MARGIN,
	composerFieldPlaceholder,
	composerFieldRowAlign,
	composerPillRow,
	composerPinsCard,
	composerPresentation,
	composerRestRow,
	composerShellEnds,
	composerShellPadding,
	composerShellRadius,
	composerSlots,
	type DockSize,
	dictationPinsCard,
	dictationSlots,
	dockMotionStyle,
	fieldSelectionOverride,
	heldDockSize,
	LANDED_WASH_MS,
	landedWashPlays,
	morphHeight,
	PILL_ELLIPSIS_CUE_PT,
	pillShowsEllipsis,
	pillShowsPlaceholder,
	seedFitsForm,
	seedFor,
	shrunkWhileHeld,
} from "@/features/session/composer-presentation";
import { isSendKey } from "@/features/session/keyboard";
import {
	keyboardFrameNow,
	subscribeKeyboardFrame,
	useKeyboardFrame,
} from "@/features/session/keyboard-frame";
import {
	KEYBOARD_MOTION_IDLE,
	keyboardMotionHandlers,
} from "@/features/session/keyboard-motion";
import { longTranscriptSummary } from "@/features/session/long-transcript";
import {
	type SkillTrayFrame,
	shouldRevealSkillTray,
	trayHeightCanChange,
} from "@/features/session/skills/skill-state";
import { useComposerShrunk } from "@/features/session/use-composer-shrunk";
import type { DictationState } from "@/features/session/use-dictation";
import { t } from "@/i18n";
import { formatDuration } from "@/stt/dictation";
import {
	dictationSilenceSavedLine,
	MIC_HINT,
	micLabel,
} from "@/stt/dictation-machine";
import {
	CONTROL,
	composerAttachmentId,
	LIVE_REGION,
	ROLE,
	SURFACE,
	state,
} from "@/ui/a11y";
import { useTokenColor } from "@/ui/appearance";
import {
	Button,
	DictationMeter,
	IconButton,
	Sheet,
	Skeleton,
	Textarea,
} from "@/ui/components";
import { ChromeSurface } from "@/ui/components/chrome-surface";
import type { TextareaProps } from "@/ui/components/textarea";
import { TEXT_END_CLASS, useComposedDir, useIsRTL } from "@/ui/direction";
import { TOUCH_FLOOR, useLayout } from "@/ui/layout";
import { parseCubicBezier } from "@/ui/motion";
import {
	composerAtHostCap,
	composerBudget,
	composerHostBound,
} from "@/ui/size-class";
import { LARGE_TEXT_SCALE } from "@/ui/text-scale";
import { useTextScale } from "@/ui/text-scale-provider";
import { useScreenReaderEnabled } from "@/ui/use-screen-reader";
import {
	COMPOSER_FIELD_MAX_LINES,
	CONTROL_DISABLED_INK,
	cx,
} from "@/ui/variants";

/** A photo can be megabytes. The editor replaces images rather than mutating
 * them, so typing and recording ticks can leave both URI and native Image alone. */
const AttachmentThumbnail = memo(function AttachmentThumbnail({
	image,
	index,
}: {
	image: PromptImage;
	index: number;
}) {
	return (
		<Image
			source={{ uri: `data:${image.mime_type};base64,${image.data_b64}` }}
			style={{ width: 64, height: 64, resizeMode: "cover" }}
			accessibilityLabel={`Attachment ${index + 1}`}
		/>
	);
});

/** How long the Undo that follows Clear stays in the empty field. */
const CLEAR_UNDO_MS = 5000;

/** The outcome lines the status row can rest on, and whether the row is showing a
 *  LIVE dictation (a phase) rather than a settled outcome. Both are read from the
 *  machine's own snapshot; the row is one height either way (design §2.5 D3). */
const rowIsLive = (phase: DictationState["phase"]): boolean => phase !== "idle";

/** Out of the layout and out of sight, still in the accessibility tree: the
 *  web's `sr-only` box. Used for the recording row's status word (design D3). */
const VISUALLY_HIDDEN = {
	position: "absolute",
	width: 1,
	height: 1,
	overflow: "hidden",
} as const;

/** The scroll-driven morph's curve, built once from the spec's CSS string by the
 *  same adapter the sheets use. */
const MORPH_EASING = Easing.bezier(...parseCubicBezier(COMPOSER_MORPH_EASING));

/** One line of the row's status text (body-sm, 14 px at 1.45), in px at scale 1.
 *
 *  The row has to RESERVE a box, not measure one: at large text the status is
 *  allowed two lines, and the controls get a line of their own, but a short status
 *  (a one-line outcome) must not shrink the row below the two-line states — that is
 *  exactly the "the composer jumps when a take starts" the design round measured
 *  (D1). A line count times a line height is the box, computed the same way
 *  `Textarea` computes its own field height from `BODY_LINE_PX`. */
const STATUS_LINE_PX = 21;

/** The gap between the status line and the controls line at large text. */
const DICTATION_ROW_GAP_PX = 8;

/** The dictation row's height at the reader's scale (design §2.5 D3's "one height").
 *
 *  No inset panel: the row itself is one touch target tall. At larger
 *  scales the status has its own line above the waveform and controls. */
const dictationRowBox = (scale: number): number =>
	scale > LARGE_TEXT_SCALE
		? Math.round(STATUS_LINE_PX * scale) + DICTATION_ROW_GAP_PX + TOUCH_FLOOR
		: TOUCH_FLOOR;

/**
 * A DOM keyboard event, narrowed to what this file reads.
 *
 * `Textarea` deliberately owns no keys — its docstring says the key handling
 * "belongs where the send action lives" — and it forwards no key prop, so on the web
 * build the only place to install the handler is this subtree: a keydown bubbles
 * from the field to the composer's own root, and the target comparison keeps the
 * sheet's filter field out of it.
 */
type WebKeyEvent = {
	key: string;
	shiftKey: boolean;
	/** True while an IME is composing: Enter there commits a candidate, not a message. */
	isComposing?: boolean;
	target: unknown;
	preventDefault: () => void;
};

/** The event as `isSendKey` reads it: the target identity is resolved here, where
 *  the DOM node is in hand, so the decision itself stays pure and testable. */
const asKeyEvent = (event: WebKeyEvent, field: unknown) => ({
	key: event.key,
	shiftKey: event.shiftKey,
	isComposing: event.isComposing,
	fromField: field !== null && field === event.target,
});
type WebFieldNode = {
	addEventListener: (type: string, listener: WebListener) => void;
	removeEventListener: (type: string, listener: WebListener) => void;
	querySelector: (selector: string) => unknown;
};

/** The paste event the composer listens for: a real Cmd+V's clipboard payload.
 *  `clipboardData` is `null` when the browser withholds it, and its `files` is
 *  what a screenshot paste actually carries. */
type WebPasteEvent = {
	clipboardData: { files: ArrayLike<File> } | null;
	preventDefault: () => void;
};

/** Either listener this file installs: the keydown the send key reads, the paste
 *  the image attach reads. A union — not `any` — so each effect keeps its own
 *  event's type, and the one platform bridge here stays the cast it always was. */
type WebListener =
	| ((event: WebKeyEvent) => void)
	| ((event: WebPasteEvent) => void);

/**
 * The composer (`docs/design/components.md` § 12).
 *
 * **One primary control, and it never moves.** Send, steer and stop are the same
 * control in the same place with the same geometry: the label changes and the
 * command changes, but the control is a fixed 44 pt circle so a morph cannot slide
 * the target out from under the thumb that is about to press it. That is why the
 * width is a token role and not the label's natural size.
 *
 * **The retained-instruction alert is not an error container for a success.** A
 * delivered acknowledgement renders in the success roles (`D11`): presenting "an
 * earlier instruction was delivered" as a failure trains the reader to fear the one
 * message that means their text is safe.
 *
 * **Nothing here loses the reader's text.** The draft is the parent's state and is
 * persisted per session; this component neither clears it on a failure nor on a
 * navigation, and the only path that clears it is a definitive acknowledgement of
 * the bytes it actually shows.
 */
/** What the session screen hands the composer for the `$skill` tray. `rows` is
 *  the tray's content (empty = closed); the rest is the field's caret reporting,
 *  which the hook needs to know WHICH token the caret is in. */
export type ComposerSkills = Pick<
	SkillTrayProps,
	"onPick" | "onHold" | "onRelease"
> & {
	rows: readonly TrayRow[];
	onSelectionChange: TextareaProps["onSelectionChange"];
	/** A ONE-SHOT caret placement after a pick, else undefined. */
	selection: TextareaProps["selection"];
	onFocus: () => void;
	onBlur: () => void;
};

type ComposerMedia = {
	images: PromptImage[];
	onRemoveImage: (index: number) => void;
	/** The attach sheet's chosen source. The sheet itself is this component's;
	 *  reading the image is the host's — the composer home and the session view
	 *  both hand in their own `attach`, and both land on the same strip. */
	onAttach: (source: AttachSource, via?: PasteVia) => void;
	/** A web paste event's image file. Only the web build can raise the event;
	 *  the listener that reads it lives here, the read lives with the host. */
	onPasteFile: (file: File) => void;
	/** Images pasted INTO the message field on iOS/Android: `file://` copies the
	 *  field's native wrapper wrote (`paste-image-field.tsx`). The read lives with
	 *  the host, like `onAttach`'s. */
	onPasteImages: (uris: string[]) => void;
	attaching?: boolean;
	/** Called on every Attach press, before the sheet opens. The owner abandons
	 *  a pick still in flight: on native Attach stays pressable while picking,
	 *  because a press that lands means the picker is not on screen
	 *  (`attachLocksWhilePicking`, PR #354 R1). */
	onAttachOpen?: () => void;
	/** The voice mic's state. `null`/absent means this surface shows no mic. Both
	 *  hosts pass one now — the session view and the home (TestFlight 578: the
	 *  new-conversation page had no mic). A relay without `capabilities.stt`
	 *  gets `micVisible: false`, and a computer that answered "no STT here"
	 *  gets the set-up mic (`micSetup`) rather than no mic at all. */
	voice?: DictationState | null;
};

/** A text-only host has no media capabilities. Don't merely hide the
 * paperclip: probing the clipboard or mounting a paste target is a read. */
type ComposerMode =
	| ({ textOnly?: false } & ComposerMedia)
	| ({ textOnly: true } & { [K in keyof ComposerMedia]?: never });

export type ComposerProps = ComposerMode & {
	controls: ComposerControls;
	draft: string;
	onDraftChange: (text: string) => void;
	onSend: () => void;
	/** Field mode reviews only. Both reply modes keep the same native editor
	 * and voice controls without attaching images to the parked draft. */
	replyMode?: "field" | "review";
	/** Clears only the unsent editor, never retained/queued instructions. */
	onClearDraft?: () => void;
	/** Puts back what Clear took (text and attachments) for the 5 s Undo. Absent,
	 *  Clear offers no Undo. */
	onRestoreDraft?: (text: string, images: PromptImage[]) => void;
	/** Presentation only; the host must not discard any delivery record. */
	onDismissError?: () => void;
	/** A photo-limit line (a trimmed or refused library pick). Not a failure: it
	 *  has its own quiet, polite row, and an error or retained instruction
	 *  outranks it (the line waits, and shows again once they are gone). */
	attachNotice?: string | null;
	/** Presentation only: hides `attachNotice`. */
	onDismissAttachNotice?: () => void;
	onStop: () => void;
	/** Preserve the toolbar's hitboxes while waiting for turn authority. */
	stopInert?: boolean;
	/** A stop is pending for this turn (`turn-stop.ts`), shared with the pinned
	 *  working line's `stop`: the ■ dims and reads busy with it, so the two
	 *  controls never disagree about whether the turn was asked to stop. */
	stopping?: boolean;
	/** The retained envelope's message, or `null` when nothing is pending. */
	retainedMessage: string | null;
	/** A definitive acknowledgement of an EDITED draft: a success, not a failure. */
	notice: string | null;
	onRetry: () => void;
	/** Separate from delivery-uncertain retry: dismiss hides only this turn prompt. */
	interruptedRetry?: { onRetry: () => void; onDismiss: () => void } | null;
	/** The session's health verdict is ENDED (from the header's dot). Suppresses
	 *  the aborted-turn Resume and shapes `composerFeedback` — an ended session
	 *  yields to the header's Resume, which is the same act. In-flight reopen
	 *  feedback is the transcript's Thinking bar, not a line here. */
	ended?: boolean;
	/** A refused start or a failed steer, stated beside the control that caused it. */
	error: string | null;
	queuedCount: number;
	/** The queued count stays VISIBLE on the card's controls row. The session
	 *  passes this wherever it has no activity line above the composer to carry
	 *  the count (a tablet, short landscape) — on those layouts nothing else on
	 *  screen says a message is waiting (review round 1, M1). Off by default:
	 *  the home paints queued rows in the transcript, and a portrait phone on the
	 *  activity line, and a second copy on the card would only take the model's
	 *  width. Short landscape wide enough for the compact strip shows the count
	 *  there unless the host owns a queue sheet. */
	queueOnCard?: boolean;
	onOpenQueue?: () => void;
	/** The More sheet's Questions row, or `null` while the session has no ask
	 *  at all. `value` is the waiting sentence, or a non-count word when only timed-out
	 *  asks remain (`askMoreRowLabel`).
	 *  It exists because a queue of only TIMED-OUT asks paints no ask bar
	 *  (operator feedback, TestFlight build 753), yet its Dismiss lives in the
	 *  asks sheet; the status sheet cannot be that door, since with no counts
	 *  the activity line draws nothing that opens it. */
	questions?: { value: string; onOpen: () => void } | null;
	onEditingChange?: (editing: boolean) => void;
	suppressDisabledHint?: boolean;
	/** The folder control: an icon on the controls row that opens the host's
	 *  folder sheet (the full path, and the choices while it can still change).
	 *  Data rather than an element, because the row's fit decides where it goes:
	 *  on the row, or a row in More when the zone is short (issue #325). The
	 *  home passes the folder the next start names; the session view passes
	 *  its own, read-only. `null`/absent: no folder control. */
	folder?: {
		/** The folder's own name (`folderName(...).name`), spoken and shown in
		 *  More; the full path is the sheet's. */
		name: string;
		/** Where it comes from; `chosen` also marks the icon (non-default). */
		source: FolderSource;
		/** The folder can still change (home, before the start). */
		editable: boolean;
		onPress: () => void;
		testID: string;
	} | null;
	/** The context-window reading ("21% context") and the spend ("$0.42"), on
	 *  the meta line — they were a status strip under the header, which crowded
	 *  it (D-S3). Each yields from the line before the model does. */
	contextLabel?: string | null;
	costLabel?: string | null;
	/** The bottom safe-area inset this composer must pay, pt. The composer owns
	 *  the screen's bottom edge (record §2.2): the screen passes `insets.bottom`
	 *  and the shell pays it as inner padding, so its surface fills the band
	 *  under the home indicator while no control's box sits in it. Omit for a
	 *  composer that does not sit on the screen's bottom edge (a split pane's
	 *  detail column still does; a sheet would not). */
	bottomInset?: number;
	/** Draw the shell and the strip's chips as iOS Liquid Glass (design spec
	 *  §12). The HOST decides, from `useChromeGlass()`, so the composer and any
	 *  chrome beside it share one fill decision. Fill only: the box, radii and
	 *  every target are identical in both branches, and attach/send stay opaque
	 *  so their ink ratios never depend on what scrolls behind the glass. */
	glass?: boolean;
	/** Decoration is outside the clipped shell and never takes layout space. */
	crest?: ReactElement;
	/** The two chips, each in one of its three states — value, unavailable, or
	 *  loading while a projection is still expected. The decision lives in
	 *  `chip-labels.ts` rather than here, because "loading" and "unavailable" look
	 *  alike on screen and mean opposite things (design round 1 D6, round 2 D14;
	 *  review round 4 R7/R8).
	 *
	 *  Optional since the composer home: home has no turn to apply an effort to,
	 *  so it passes `null` and the lever is not rendered at all — a disabled chip
	 *  whose label disagrees with what it can do is the U-24 dead end. */
	modelChip: ComposerChip;
	effortChip?: ComposerChip | null;
	/** Opens the host's ONE run-settings sheet — the model list and the effort
	 *  rungs (issue #325). The chips' states above name the control and decide
	 *  whether it can open (`runSettingsControl`). */
	onOpenRunSettings: () => void;
	/** The reader chose a model or an effort that differs from the computer's
	 *  default: the control wears the non-default mark. The home knows this; a
	 *  running session has no default to compare with and passes nothing. */
	runSettingsCustom?: boolean;
	/** A live model/effort switch is staged and the runtime has not confirmed or
	 *  refused it yet: the run-settings control swaps its glyph for a spinner,
	 *  reports `busy`, and its spoken name carries the pending word. */
	runSettingsPending?: boolean;
	/** First in More: either the draft's start target or the live owner's team.
	 * The host supplies only one, so picking a live team cannot edit a draft. */
	identityRow?: {
		label?: string;
		value: string;
		accessibilityLabel?: string;
		disabled: boolean;
		onPress: () => void;
	} | null;
	/** The scroll-compaction signal the session screen owns and its transcript
	 *  reports into (`composer-compaction.ts`). Absent — Home, any host with no
	 *  transcript — keeps the dock exactly as it was: never shrunk. */
	compaction?: ComposerCompaction;
	/** The autocomplete tray (`$skill` or leading `/command`) and the field
	 *  plumbing it needs (`use-skills.ts`).
	 *  Absent keeps the field exactly as before: the HOME composer passes nothing,
	 *  because a new chat has no session id to ask `GET /api/skills` about yet;
	 *  Team Bridge has its own composer and its own `@` strip. */
	skills?: ComposerSkills;
	/** A handle to the field, for the one caller that focuses it by name (the
	 *  home's New chat). The third mechanical prop beyond the spec's two chips:
	 *  § 4.3 requires New chat to focus the composer, and focus needs a ref. */
	fieldRef?: React.RefObject<TextInput | null>;
	/** Short landscape (`compactChromeFor`): the label stops painting (the placeholder
	 *  and the accessible name still say what the field is), the paddings tighten, and
	 *  the composer is BOUNDED to `maxHeight` and scrolls internally — so a 200 % text
	 *  size cannot push the composer, or the model and effort chips in it, off a 390 pt
	 *  screen. Nothing is removed: every control stays in the one scrollable body. */
	compact?: { maxHeight: number } | null;
	/** The whole composer's ceiling in px, from the window geometry. `compact.maxHeight`
	 *  is the short-landscape share; this is the COLUMN's remaining height, which
	 *  applies on portrait too — a six-line draft at 200 % otherwise pushed the field,
	 *  the chips and the action row past the window bottom (design recheck D-c). */
	limit?: number | null;
	/** Reports the composer's painted box in WINDOW coordinates. The SCREEN owns the
	 *  window height; the composer owns the geometry, so the measurement lives here
	 *  and no wrapper reparents the field (footer contract). Height is part of it:
	 *  the ceiling only binds once the painted bottom reaches the window. `capped`
	 *  says the box is held at `limit` (see `composerLimit`'s invariant): a capped
	 *  box ends where a fitting one does, so the screen cannot read it from geometry. */
	onMeasure?: (box: {
		top: number;
		height: number;
		capped: boolean;
		/** The lift's keyboard offset when this box was measured (whole pt). */
		keyboardOverlap: number;
	}) => void;
	/** `true` when a keyboard lift starts, `false` once the composer publishes
	 *  the settled box that ends it (PR #230 R2 M2). Between the two the held
	 *  box's `top` is frozen (no mid-lift publish), so a host that pairs it
	 *  with another live measurement (the transcript's slack) must hold that
	 *  one too, or the pair stops describing one layout. */
	onLift?: (lifting: boolean) => void;
	/** Any value whose change moves the composer without resizing it (the find bar,
	 *  a panel, the pending card). The measurement effect watches it. */
	measureKey?: string;
	/** Measure the existing root without inserting an input-reparenting wrapper. */
	onLayout?: (event: LayoutChangeEvent) => void;
	testID: string;
	/** The send/stop controls' own ids, when this composer is not the session's
	 *  (a SUBAGENT's page mounts the same component under its own names,
	 *  `docs/SUBAGENT_COMPOSER.md` §6, so a flow can address the child's Send
	 *  while the parent's is on the same screen in the tablet split). Default:
	 *  the session composer's `CONTROL.composerSend`/`composerStop`. */
	controlTestIDs?: { send?: string; stop?: string };
	/** What Stop DOES here, for the screen reader: the session's stops its turn;
	 *  a subagent's PAUSES the child (resumable), which is a different promise. */
	stopAccessibilityLabel?: string;
	/** The field's resting line when it is not the session's one placeholder: a
	 *  subagent's composer says what a send will DO in the child's state
	 *  ("Sending will resume this subagent", `docs/SUBAGENT_COMPOSER.md` §3.1). */
	placeholder?: string;
	/** Optional explicit override indicating the current draft contains dictated
	 *  text (defaults to tracking `voice.landedCount` while the draft stays non-empty). */
	hasDictatedText?: boolean;
};

/** The non-default mark's diameter, pt: the list row's 6 pt dot (components.md
 *  § 7), the kit's existing small mark. */
const CUSTOM_MARK_PT = 6;
/** `IconButton`'s visual box (`iconButtonClasses`' `h-11 w-11`), drawn at the
 *  top-start of its touch-floor pressable. */
const ICON_BUTTON_BOX_PT = 44;
const MARK_INSET = customMarkInset({
	floor: TOUCH_FLOOR,
	box: ICON_BUTTON_BOX_PT,
	glyph: ATTACH_GLYPH_PT,
	mark: CUSTOM_MARK_PT,
});

/**
 * One of the composer's icon controls — the folder, the run settings (issue
 * #325): the kit's `IconButton` (44 pt box, 48 dp on Android, `ink-muted`
 * glyph, the spoken name carrying the value the chip used to paint).
 *
 * THE NON-DEFAULT MARK. A value the reader chose that differs from the
 * computer's default wears a 6 pt `accent` dot at the glyph's top-end corner —
 * a SHAPE that is present or absent, so the cue never rests on colour alone,
 * and its meaning is also in the spoken name ("…, chosen for this
 * conversation"). Not `IconButton`'s `active` fill: `row-selected` on the
 * composer's `elevated` shell is #372f24 on #322d22 in dark, about 1.05:1 —
 * no visible edge at all. `accent` clears 3:1 against every ground the
 * contract checks (it is the focus ring's colour). The dot never takes a press:
 * it is `pointerEvents="none"` and sits inside the button's own box.
 *
 * PENDING. While a live model/effort switch awaits the runtime's verdict the
 * glyph becomes a small accent spinner in the same 44 pt box (no geometry
 * move, no touch-target change) and the control reports `busy`; the spinner
 * replaces the non-default dot, since the control is mid-change rather than at
 * a settled value. The thread it answers: after a pick the sheet closes at once
 * and the screen used to look exactly as it did before the tap (design D1).
 */
const ComposerIconControl = ({
	accessibilityLabel,
	accessibilityHint,
	disabled = false,
	marked = false,
	pending = false,
	icon,
	onPress,
	testID,
}: {
	accessibilityLabel: string;
	accessibilityHint?: string;
	disabled?: boolean;
	marked?: boolean;
	/** A live switch awaits its verdict: spinner in the glyph's box, `busy`. */
	pending?: boolean;
	icon: (props: { color: string; size: number }) => ReactElement;
	onPress: () => void;
	testID: string;
}) => {
	const accentInk = useTokenColor("accent");
	return (
		<View>
			<IconButton
				accessibilityLabel={accessibilityLabel}
				accessibilityHint={accessibilityHint}
				disabled={disabled}
				busy={pending}
				onPress={onPress}
				icon={
					pending
						? () => (
								<ActivityIndicator
									size="small"
									color={accentInk}
									accessibilityElementsHidden
									importantForAccessibility="no"
								/>
							)
						: icon
				}
				size={ATTACH_GLYPH_PT}
				testID={testID}
			/>
			{marked && !pending ? (
				<View
					pointerEvents="none"
					aria-hidden
					className="absolute rounded-full bg-accent"
					style={{
						width: CUSTOM_MARK_PT,
						height: CUSTOM_MARK_PT,
						/* Centred on the glyph's top-end corner: top 9 on every
						 *  floor, end 9 on 44 pt and 13 on 48 dp (design rounds 1
						 *  and 2, D4/D3). */
						top: MARK_INSET.top,
						end: MARK_INSET.end,
					}}
				/>
			) : null}
		</View>
	);
};

/** The failure notice's row floor: one touch target, because each row holds a
 * sentence AND its action, and the action's box is the taller of the two. */
const NOTICE_ROW_FLOOR = TOUCH_FLOOR;
/** Centres the sentence's first 20 pt line (`text-body-sm`) in that floor, so the
 * word of the trailing action and the first line of the sentence share a
 * baseline row; a wrapped sentence grows downward from there. */
const NOTICE_LINE_INSET = Math.max(0, (NOTICE_ROW_FLOOR - 20) / 2);
/** The least width a notice sentence keeps beside its trailing action, at 100 %
 *  text (it scales with the reader's text): below it the sentence is a column
 *  of single words and the action wraps under it instead.
 *
 *  64, and not more, ON PURPOSE. At 320x568 / 200 % the extras scroller is
 *  143 px tall, and an action is only certain to be seen while it shares its
 *  sentence's FIRST row (UX #211 U4), so the floor must not wrap the actions
 *  that fit. The notice column there is 250 px and the floor 128. Measured
 *  widths (QA round 3): "Retry" 69 and the lone "Dismiss" 96 leave their
 *  sentences 169 and 142 px, so both stay on the first row. "Dismiss error"
 *  is 82 px at 100 %, about 164 at 200 %, and left the error line 74 px, some
 *  seven characters a line (design round 2 D7): that one wraps, as do the
 *  long-label locales (the hi/ur Retry, the fr/ru dismissal). */
const NOTICE_SENTENCE_MIN = 64;

/**
 * A text action inside the composer's failure notice (visual audit D6): the
 * word alone, no outline and no fill, because the notice it belongs to is one
 * borderless block and a boxed button inside it was the "ugly" part. The
 * touch-floor box is real geometry on both axes (react-native-web implements no
 * `hitSlop`, and the audit reads the box), with the word centred on the
 * block's leading edge so it lines up under the sentence.
 */
const NoticeAction = ({
	label,
	accessibilityLabel,
	accessibilityHint,
	onPress,
	onWidth,
	testID,
}: {
	label: string;
	accessibilityLabel: string;
	accessibilityHint?: string;
	onPress: () => void;
	/** The action's own painted width, for `noticeActionPlan`. Intrinsic: the
	 *  box hugs its one-line label in either placement, so reporting it cannot
	 *  feed the decision it informs. */
	onWidth: (width: number) => void;
	testID: string;
}) => (
	<Pressable
		accessibilityRole={ROLE.button}
		accessibilityLabel={noticeActionName(label, accessibilityLabel)}
		accessibilityHint={accessibilityHint}
		onPress={onPress}
		onLayout={(event) => onWidth(Math.ceil(event.nativeEvent.layout.width))}
		style={{ minHeight: TOUCH_FLOOR, minWidth: TOUCH_FLOOR }}
		className="justify-center"
		testID={testID}
	>
		<Text className="text-body-sm font-medium text-ink underline">{label}</Text>
	</Pressable>
);

/**
 * One row of the More sheet: a label and its value on ONE leading edge (visual
 * audit D5). The sheet used to list the two chips and two bare sentences, which
 * put unlabelled text on two different left edges (a chip pads its label, a
 * `Text` does not) and left "High" to be recognised as an effort by position.
 * A row with `onPress` is the way into that value's own picker.
 */
const ContextRow = ({
	label,
	value,
	onPress,
	accessibilityLabel,
	accessibilityHint,
	disabled = false,
	testID,
}: {
	label: string;
	/** `null` while the value is still expected: the row keeps its place and
	 *  shows the kit's skeleton instead of a word that would be a guess. */
	value: string | null;
	onPress?: () => void;
	accessibilityLabel?: string;
	accessibilityHint?: string;
	disabled?: boolean;
	testID?: string;
}) => {
	const body = (
		<View
			className="flex-row items-center justify-between gap-3"
			style={{ minHeight: TOUCH_FLOOR }}
		>
			<Text className="shrink-0 text-body-sm text-ink-muted">{label}</Text>
			{value === null ? (
				<Skeleton lines={1} widthClassName="w-24" />
			) : (
				<Text
					className={cx(
						"min-w-0 flex-1 text-body-sm",
						TEXT_END_CLASS,
						disabled ? CONTROL_DISABLED_INK : "text-ink",
					)}
					numberOfLines={1}
				>
					{value}
				</Text>
			)}
		</View>
	);
	if (!onPress) return <View testID={testID}>{body}</View>;
	return (
		<Pressable
			accessibilityRole={ROLE.button}
			accessibilityLabel={accessibilityLabel ?? `${label}, ${value ?? ""}`}
			accessibilityHint={accessibilityHint}
			accessibilityState={state({ disabled })}
			disabled={disabled}
			onPress={onPress}
			testID={testID}
		>
			{body}
		</Pressable>
	);
};

export const Composer = ({
	textOnly: mediaUnavailable = false,
	replyMode,
	controls,
	draft,
	onDraftChange,
	images = [],
	onRemoveImage,
	onAttach,
	onPasteFile,
	onPasteImages,
	attaching = false,
	onAttachOpen,
	voice = null,
	onSend,
	onClearDraft,
	onRestoreDraft,
	onDismissError,
	attachNotice = null,
	onDismissAttachNotice,
	onStop,
	stopInert = false,
	stopping = false,
	retainedMessage,
	notice,
	onRetry,
	interruptedRetry,
	ended = false,
	error,
	queuedCount,
	queueOnCard = false,
	onOpenQueue,
	questions = null,
	onEditingChange,
	suppressDisabledHint = false,
	folder = null,
	contextLabel = null,
	costLabel = null,
	bottomInset,
	glass = false,
	crest,
	modelChip,
	effortChip,
	onOpenRunSettings,
	runSettingsCustom = false,
	runSettingsPending = false,
	identityRow = null,
	compaction,
	skills,
	fieldRef,
	compact = null,
	limit = null,
	onMeasure,
	onLift,
	measureKey = "",
	testID,
	onLayout,
	controlTestIDs,
	stopAccessibilityLabel,
	placeholder,
	hasDictatedText,
}: ComposerProps) => {
	/* t() reads the live catalogue but does not subscribe: the locale frame
	 * re-renders the composer's labels and placeholders on a language frame. */
	useLocaleFrame();
	const textOnly = mediaUnavailable || replyMode !== undefined;
	const restingPlaceholder = placeholder ?? composerCopy().placeholder;
	const feedback = composerFeedback({ ended, error, retainedMessage });
	/* The info line shows only when nothing failed: the real error outranks it,
	 * and one dismiss action per notice keeps `noticeActionPlan` honest. */
	const infoText =
		feedback.retainedText === null && feedback.errorText === null
			? attachNotice
			: null;
	const attachmentSummary = useMemo(
		() => images.map(attachmentLabel).join(" · "),
		[images],
	);

	/* The ✕ badge's glyph ink. `ink` on the badge's `elevated` fill is the kit's
	 * strongest plain pair (11.81:1 dark / 16.34:1 light), so the removal cue
	 * reads over any photo the badge floats above. */
	const removeInk = useTokenColor("ink");

	/* The dictation row's layout is scale-dependent (D1/D2/D3): beside the controls a
	 * squeezed status clipped and the meter's flex bars collapsed to zero width, so
	 * past `LARGE_TEXT_SCALE` the row stacks and its box is fixed. See the row's own
	 * comment. `effectiveScale` — not `scale` — because on the web the platform's
	 * factor reaches the glyphs through the root font size. */
	const { effectiveScale } = useTextScale();
	/* The dictation clock below is aligned to the row's TRAILING edge. React Native's
	 *  `textAlign` has no `start`/`end` (the type only accepts auto/left/right/
	 *  center/justify, and Android logs "Invalid textAlign" for `end`), so it is
	 *  resolved per platform instead. Web `right` is PHYSICAL, so an RTL document
	 *  needs `left`. Native `right` already means the trailing edge: React Native
	 *  swaps left/right itself under an RTL layout direction (iOS
	 *  `RCTAttributedTextUtils.mm`; Android `TextAttributeProps.getTextAlignment`),
	 *  so flipping it here too would put the clock back on the leading edge. */
	const rtl = useIsRTL();
	/* The degraded-passthrough notice can begin with the Latin product name
	 * ("Voice Lock …") in the Urdu catalogue; without stating the page base,
	 * react-native-web's dir="auto" resolves the banner LTR.
	 */
	const composedDir = useComposedDir();
	const dictationLargeText = effectiveScale > LARGE_TEXT_SCALE;
	/* Whether the mic renders at all: a working mic, or the set-up mic for a
	 *  computer with no speech-to-text. The width budget, the row reserve and the
	 *  row itself all read this one value, so they cannot disagree. */
	const micShown = voice != null && (voice.micVisible || voice.micSetup);
	/* The ✓ and the transcribing spinner: full ink, so the confirming control is
	 *  the strongest thing on the recording row. */
	const dictationInk = useTokenColor("ink");
	const warningInk = useTokenColor("warning");
	const accentInk = useTokenColor("accent");
	const dictationWarning = voice !== null && micShown ? voice.warning : null;

	/* The handler the listener calls, kept in a ref: re-attaching the listener on
	 * every render (to capture the current closure) is the other way to do this, and
	 * it drops keydowns in the gap between removing and adding. */
	const sendRef = useRef(onSend);
	const canSendRef = useRef(false);
	/* The paste listener is installed once and reads this ref, for the same reason
	 *  the keydown handler reads `sendRef`: re-binding the listener on every render
	 *  drops events in the gap between removing and adding it. */
	const pasteFileRef = useRef(onPasteFile);
	useEffect(() => {
		sendRef.current = onSend;
		pasteFileRef.current = onPasteFile;
		canSendRef.current = !controls.primary.disabled && !attaching;
	}, [onSend, onPasteFile, controls.primary.disabled, attaching]);

	const rootRef = useRef<View | null>(null);
	/* The attach sheet's open state. Local, not the host's: the sheet is this
	 *  component's own surface, so both hosts inherit it without a second copy. */
	const [attachSheetOpen, setAttachSheetOpen] = useState(false);
	/* One handoff per composer mount. Unmount cancels a latched choice so a
	 * dismissal arriving after the component is gone launches nothing. */
	const attachmentHandoff = useRef(createAttachmentSheetHandoff()).current;
	useEffect(() => () => attachmentHandoff.cancel(), [attachmentHandoff]);
	useEffect(() => {
		/* Enter sends, Shift+Enter inserts a newline, on a hardware keyboard. On web
		 * that is a `keydown` the field would otherwise spend on a newline: a multiline
		 * `TextInput` is a `<textarea>`, and `onSubmitEditing` never fires for one
		 * (measured: the draft became "…\n" and nothing reached the wire).
		 *
		 * Native keeps an honestly labelled Return key for software-keyboard
		 * paragraph entry. Its pinned footer owns Send/Steer instead. This DOM
		 * listener stays web-only; it must never intercept mobile paragraph entry. */
		if (Platform.OS !== "web") return;
		// `View`'s ref is the DOM element on react-native-web; the cast is the whole
		// of the platform bridge, and `WebFieldNode` names only what is read from it.
		const node = rootRef.current as unknown as WebFieldNode | null;
		if (node === null || typeof node.addEventListener !== "function") return;
		const onKeyDown = (event: WebKeyEvent) => {
			const field = node.querySelector("textarea, input");
			// The decision is `isSendKey`'s — Enter, not a newline gesture, not a
			// composition, and from THIS field rather than the sheet's filter.
			if (!isSendKey(asKeyEvent(event, field))) return;
			// The newline the browser would insert has to be stopped BEFORE it lands;
			// letting the handler run and hoping is how Enter ends up doing both.
			event.preventDefault();
			if (canSendRef.current) sendRef.current();
		};
		node.addEventListener("keydown", onKeyDown);
		return () => node.removeEventListener("keydown", onKeyDown);
	}, []);

	/* A pasted image is an ATTACHMENT, not a dropped no-op — the web build's half
	 * of the paste affordance (native reads the clipboard from the sheet's Paste
	 * row, because a RN text field never hands an image over). Same shape as the
	 * keydown listener above: installed once, reads a ref, and only CONSUMES the
	 * event when the payload is one this component owns. A paste with no image in
	 * it — plain text — stays the field's own business. */
	useEffect(() => {
		if (textOnly || Platform.OS !== "web") return;
		const node = rootRef.current as unknown as WebFieldNode | null;
		if (node === null || typeof node.addEventListener !== "function") return;
		const onPaste = (event: WebPasteEvent) => {
			const files = Array.from(event.clipboardData?.files ?? []);
			const image = files.find((file) => file.type.startsWith("image/"));
			if (image === undefined) return;
			/* The image must not ALSO land as the browser's default (a filename, at
			 * best): what it becomes is an attachment, and only that. */
			event.preventDefault();
			pasteFileRef.current?.(image);
		};
		node.addEventListener("paste", onPaste);
		return () => node.removeEventListener("paste", onPaste);
	}, [textOnly]);

	/* The dictation row's pieces, built once and laid out by the row below. Extracting
	 * them keeps the two layouts — one line at 100 %, and the stacked pair past
	 * `LARGE_TEXT_SCALE` — from drifting apart: both render the same nodes. */
	const dictationLive = voice !== null && rowIsLive(voice.phase);
	const dictationDot = dictationLive ? (
		<View
			className={cx(
				"h-2 w-2 rounded-full",
				voice.phase === "paused" ? "bg-ink-dim" : "bg-danger",
			)}
			aria-hidden
		/>
	) : null;
	const dictationStatus =
		voice === null ? null : (
			/* The POLITE live region, now visible rather than zero-height: the design's
			 * `role="status"` is the row a blind reader hears, and the outcome lines
			 * (U2/U3/D2) belong in the same one the live states use. The field's own
			 * `label` is its accessible name, so nothing is announced twice.
			 *
			 * Two lines past `LARGE_TEXT_SCALE`: on its own full-width line the longest
			 * outcome copy ("Didn't catch that — try again.", 369 pt at 200 %) fits two,
			 * where beside the controls it clipped to `Didn't catch that — tr…` (D3).
			 *
			 * A RESTING outcome may also take two lines at 100 %: it has no meter or
			 * timer beside it, and two `text-body-sm` lines (2 × 20.3) sit inside the
			 * row's fixed `dictationRowBox`, so the set-up sentence wraps instead of
			 * ending "…to use vo…" without moving the composer (design D1 / UX U1).
			 * A resting outcome is not CAPPED at all: at 320 pt / 200 % the set-up
			 * sentence needs three lines and a two-line cap cut it to "…on your …"
			 * (design round 2, D5). No take is live then, so the row growing past its
			 * box moves nothing under a finger mid-recording; the 1/2-line clamp stays
			 * on the live phases, whose row height is pinned.
			 *
			 * While RECORDING the word is visually hidden but stays the live region:
			 * the red dot and the running timer already say "recording", and the
			 * waveform the operator asked for gets the word's width back (design D3).
			 * Clipped to 1 × 1 rather than removed or `opacity: 0`, so it is still in
			 * the accessibility tree and still announced. Past `LARGE_TEXT_SCALE` the
			 * word keeps its own line (it never shared the meter's), so it stays. */
			<Text
				role={ROLE.status}
				accessibilityLiveRegion={LIVE_REGION.polite}
				numberOfLines={
					!rowIsLive(voice.phase) ? undefined : dictationLargeText ? 2 : 1
				}
				className={cx(
					"text-body-sm",
					(voice.phase === "transcribing" ||
						voice.phase === "paused" ||
						voice.phase === "starting") &&
						!dictationLargeText &&
						"min-w-0 flex-1",
					rowIsLive(voice.phase) && voice.phase !== "paused"
						? "text-danger"
						: "text-ink-muted",
				)}
				style={
					voice.phase === "recording" && !dictationLargeText
						? VISUALLY_HIDDEN
						: undefined
				}
				testID={SURFACE.composerDictationStatus}
			>
				{voice.status}
			</Text>
		);
	/* The same polite live region with no drawn word: a take that records in place
	 *  (the waveform and clock say it) and a landing line ("Transcript added") are
	 *  announced to a screen reader and never painted. Clipped to 1 x 1 rather than
	 *  removed, so it stays in the accessibility tree. */
	const dictationStatusHidden =
		voice === null || voice.status === "" ? null : (
			<Text
				role={ROLE.status}
				accessibilityLiveRegion={LIVE_REGION.polite}
				style={VISUALLY_HIDDEN}
				testID={SURFACE.composerDictationStatus}
			>
				{voice.status}
			</Text>
		);
	/* ✕ and ✓ are pieces of their own because a take happens IN PLACE: they are
	 * rendered in the paperclip's and the mic's slots (`composerSlots`) rather
	 * than only in the row above the controls, which is what moved the finish
	 * control away from the thumb that pressed the mic. */
	const dictationDiscard =
		voice === null ? null : rowIsLive(voice.phase) ? (
			<IconButton
				accessibilityLabel={t("mobile.composer_input.voice.discard")}
				onPress={voice.cancel}
				icon={({ color, size }) => <X color={color} size={size} />}
				testID={CONTROL.composerDictationCancel}
			/>
		) : null;
	const dictationPauseResume =
		voice === null ? null : voice.phase === "recording" && voice.chunkedMode ? (
			<IconButton
				accessibilityLabel={t("mobile.composer_input.voice.pause")}
				onPress={voice.pause}
				icon={({ color, size }) => <Pause color={color} size={size} />}
				testID={CONTROL.composerDictationPause}
			/>
		) : voice.phase === "paused" ? (
			<IconButton
				accessibilityLabel={t("mobile.composer_input.voice.resume")}
				onPress={voice.resume}
				icon={({ size }) => <Play color={dictationInk} size={size} />}
				testID={CONTROL.composerDictationResume}
			/>
		) : null;
	const dictationFinish =
		voice === null ? null : voice.phase === "recording" ||
			voice.phase === "paused" ? (
			<IconButton
				accessibilityLabel={t("mobile.composer_input.voice.finish")}
				onPress={voice.press}
				icon={({ size }) => <Check color={dictationInk} size={size} />}
				testID={CONTROL.composerDictationFinish}
			/>
		) : voice.phase === "transcribing" || voice.phase === "starting" ? (
			/* Keep ✕ out from under a second ✓ tap. The live status already
			 * announces the wait, so the replacement is purely visual. */
			<View
				className="shrink-0 items-center justify-center"
				style={{ width: TOUCH_FLOOR, height: TOUCH_FLOOR }}
				pointerEvents="none"
				aria-hidden
				accessibilityElementsHidden
				importantForAccessibility="no-hide-descendants"
				testID={SURFACE.composerDictationMeter}
			>
				<ActivityIndicator size="small" color={dictationInk} />
			</View>
		) : null;
	const dictationClock =
		voice === null ? null : voice.phase === "recording" ||
			voice.phase === "paused" ? (
			<Text
				className="text-mono-sm text-ink-muted"
				// A stable 3-bucket width (`m:ss` < 10m -> 34, `mm:ss` 10..59m -> 40,
				// `h:mm:ss` >= 1h -> 54) with tabular figures so the row does not
				// reflow or wrap as the clock advances at any text scale (D1).
				numberOfLines={1}
				style={{
					minWidth: Math.round(
						(voice.seconds >= 3600 ? 54 : voice.seconds >= 600 ? 40 : 34) *
							effectiveScale,
					),
					fontVariant: ["tabular-nums"],
					textAlign: Platform.OS === "web" && rtl ? "left" : "right",
				}}
				testID={SURFACE.composerDictationTimer}
			>
				{formatDuration(voice.seconds)}
			</Text>
		) : null;
	/* Keep the waveform, clock and decisions together. ✕ leads on the far start
	 * edge and ⏸/▶ + ✓ trail on the far end edge — matching portrait's separation
	 * so discard is never adjacent to pause/resume in any orientation (D3).
	 * `dictationStatus` already renders `"Paused"`, so no duplicate paused text
	 * is painted here. */
	const dictationControls =
		voice === null ? null : (
			<>
				{dictationDiscard}
				{dictationDot}
				{!dictationLargeText && rowIsLive(voice.phase) ? dictationStatus : null}
				{voice.phase === "recording" ? (
					<DictationMeter
						meter={voice.meter}
						testID={SURFACE.composerDictationMeter}
					/>
				) : (voice.phase === "paused" ||
						voice.phase === "transcribing" ||
						voice.phase === "starting") &&
					dictationLargeText ? (
					/* At large text the flexible status is on its own line above. */
					<View className="flex-1" aria-hidden />
				) : null}
				{dictationClock}
				{dictationPauseResume}
				{dictationFinish}
			</>
		);

	/* The compact budget, spent in order of what must never leave the screen: the receipt
	 *  line (chips), then the field's one-line floor, then whatever is left is the field's
	 *  growth, and the extras scroller gets the rest. `compact.maxHeight` is the whole
	 *  composer's share of the window (`COMPACT_COMPOSER_SHARE`). */
	const [receiptHeight, setReceiptHeight] = useState(48);
	/* Measure this dock's width (not the whole window) for compact split fit. */
	const [metaWidth, setMetaWidth] = useState(0);
	/* The card's control zone, measured: what `composerControlsPlan` fits the
	 *  folder and run-settings icons into (issue #325). */
	const [zoneWidth, setZoneWidth] = useState(0);
	const windowDims = useWindowDimensions();
	const [focused, setFocused] = useState(false);
	/* Where the caret goes when a tap on the scroll-made pill opens the card
	 *  (`fieldSelection`, review R3): the end of the draft, for the one render
	 *  that focuses it. Released by the report that confirms it, by an edit, or
	 *  by a blur, because a permanently controlled `selection` fights the IME. */
	const [restoreCaretAt, setRestoreCaretAt] = useState<number | null>(null);
	useEffect(() => {
		/* An edit moved the end: the remembered caret is stale. */
		setRestoreCaretAt((at) => (at !== null && at !== draft.length ? null : at));
	}, [draft]);
	/* Offered while COMPOSING, not only while focused (`pasteOfferComposing`,
	 *  TestFlight 753: a blur after the first paste hid the chip). */
	const pasteOffer = useClipboardImageOffer(
		!textOnly &&
			pasteOfferComposing({ focused, draft, attachments: images.length }),
	);
	/* The ONE keyboard frame the screen also caps against (`keyboard-frame.ts`). */
	const keyboard = useKeyboardFrame();
	const keyboardVisible = keyboard.visible;
	const [contextOpen, setContextOpen] = useState(false);
	/* What Clear just took, for its Undo. */
	const [undoClear, setUndoClear] = useState<{
		text: string;
		images: PromptImage[];
	} | null>(null);
	const undoClearedDictatedRef = useRef(false);
	const ownField = useRef<TextInput>(null);
	const inputRef = fieldRef ?? ownField;
	const reducedMotion = useReducedMotion();
	/* SCROLL COMPACTION (`composer-compaction.ts`): the dock yields its second row
	 *  while the reader scrolls the transcript. It is a PHONE-PORTRAIT behaviour:
	 *  short landscape is already a pill, a tablet or split layout has room, and a
	 *  screen reader's focus must not chase a dock that changes shape. `compact`
	 *  here is the host's short-landscape fact, the same one `restsAsCard` reads. */
	const layout = useLayout();
	const screenReader = useScreenReaderEnabled();
	const compactionOk =
		compact === null &&
		layout.sizeClass === "compact" &&
		!layout.split &&
		!screenReader;
	const shrunkSignal = useComposerShrunk(compaction);
	const elevated = useTokenColor("elevated");
	/* The shell's FOCUS edge, and only that (visual audit D8). At rest the card
	 *  is separated by its `elevated` fill alone, as the relay's is: the operator
	 *  asked for no border line, and a permanent 1 pt `border-control` ring read
	 *  as a definite outline (3.4–4.2:1 against the canvas). The field is
	 *  `integrated` and draws no outline of its own, so focus still needs a
	 *  visible mark — the same ring, painted only while the field holds focus,
	 *  in the token whose contrast against `canvas` is already known
	 *  (3.132–5.924:1 in every theme, `docs/design/components.md` § 5). */
	const borderControl = useTokenColor("border-control");
	/* Seeded at the resting form's own end: a dock that rests as the card must
	 *  not morph in from a pill on every mount. */
	const progress = useSharedValue(compact === null ? 1 : 0);
	/* THE LANDING WASH. Words landing in the draft (`landedCount` rises; send-now
	 *  never raises it) wash the field box in `accent-wash` for 1.4 s. A TextInput
	 *  cannot style one span, so the box takes it; the counter is compared with what
	 *  this mount last saw, so a remount or a re-render never replays an old landing.
	 *  Reduced motion gets none (`landedWashPlays`): the haptic and the polite
	 *  announcement carry it. */
	const landedCount = voice?.landedCount ?? 0;
	const seenLanded = useRef(landedCount);
	const [dictatedInDraft, setDictatedInDraft] = useState(false);
	const seenDictationLanded = useRef(landedCount);
	useEffect(() => {
		if (draft.trim() === "") {
			setDictatedInDraft(false);
			seenDictationLanded.current = landedCount;
			return;
		}
		if (landedCount > seenDictationLanded.current) {
			setDictatedInDraft(true);
		}
		seenDictationLanded.current = landedCount;
	}, [draft, landedCount]);
	const effectiveHasDictatedText = hasDictatedText ?? dictatedInDraft;
	const longTranscript = useMemo(
		() =>
			longTranscriptSummary({
				draft,
				hasDictatedText: effectiveHasDictatedText,
			}),
		[draft, effectiveHasDictatedText],
	);
	const [transcriptExpanded, setTranscriptExpanded] = useState(false);
	useEffect(() => {
		if (!longTranscript.visible) {
			setTranscriptExpanded(false);
		} else if (focused) {
			/* Never yank the editor away while the reader is actively focused in
			 * the textarea and crosses the 2,000-character threshold (D4). */
			setTranscriptExpanded(true);
		}
	}, [longTranscript.visible, focused]);
	const silenceSavedLine =
		voice !== null && rowIsLive(voice.phase)
			? dictationSilenceSavedLine(voice.silenceSkippedSecs)
			: null;
	const washOpacity = useSharedValue(0);
	const washFill = useTokenColor("accent-wash");
	const landedWash = useAnimatedStyle(() => ({ opacity: washOpacity.value }));
	useEffect(() => {
		const plays = landedWashPlays(
			seenLanded.current,
			landedCount,
			reducedMotion,
		);
		seenLanded.current = landedCount;
		if (!plays) return;
		washOpacity.value = 1;
		washOpacity.value = withTiming(0, {
			duration: LANDED_WASH_MS,
			easing: Easing.out(Easing.quad),
		});
		return () => cancelAnimation(washOpacity);
	}, [landedCount, reducedMotion, washOpacity]);
	const keyboardOffset = useSharedValue(0);
	/* The lift's whole state, written ONLY on the UI runtime (`keyboard-motion.ts`):
	 *  the native keyboard-controller motion and the keyboard store's frames both
	 *  meet there, and no JS assignment can land out of order behind a newer
	 *  transition. See the why at the top of `keyboard-motion.ts`. */
	const motionState = useSharedValue(KEYBOARD_MOTION_IDLE);
	const keyboardDuration = useRef(200);
	/* The latest `publishBox`, for the lift's completion callback below, which is
	 *  subscribed once and must not capture a stale one. */
	const publishBoxRef = useRef<() => void>(() => {});
	/* Whether a lift is under way, reported to the host through `onLift`. A ref
	 *  for the latest callback for the same reason as `publishBoxRef`: the
	 *  keyboard subscription is made once. An interrupted lift (the paste
	 *  prompt's hide and re-show) stays ONE lift: it only ends at a publish. */
	const lifting = useRef(false);
	const onLiftRef = useRef(onLift);
	onLiftRef.current = onLift;
	/* The size a take holds the dock at: the one it had at the mic press, until
	 *  the take is over (`heldDockSize`). A take from the pill keeps the pill (it
	 *  neither grows under the thumb nor flips with the scroll); one from the card
	 *  keeps the card, as dictation always pinned it. */
	const [dictationStartedAs, setDictationStartedAs] = useState<DockSize | null>(
		null,
	);
	const dictationHeld = heldDockSize({
		startedAs: dictationStartedAs,
		phase: voice?.phase ?? "idle",
	});
	const presentationFacts = {
		focused,
		draft,
		attachments: images.length,
		/* A take in portrait pins nothing (it records in place, at the size it began
		 *  at); a line the reader must read does (`dictationPinsCard`). */
		dictation:
			!!voice &&
			(rowIsLive(voice.phase) || dictationWarning === null) &&
			dictationPinsCard({
				live: rowIsLive(voice.phase),
				hasLine: voice.status !== "",
				outcomeVisible: voice.outcomeVisible,
				shortLandscape: compact !== null,
			}),
		dictationHeld,
		stop: controls.stopVisible,
		error:
			!!error || !!retainedMessage || !!notice || dictationWarning !== null,
		keyboard: keyboardVisible,
		/* Pins only: `composerPinsCard` keeps a card under the tray it owns. */
		skillTray: !!skills && skills.rows.length > 0,
		shrunk: shrunkWhileHeld(dictationHeld, compactionOk && shrunkSignal),
		inset: bottomInset ?? 0,
		scale: effectiveScale,
		/* The composer paints on the platform's touch floor, so its presentation
		 *  must be computed on the same floor or the radius disagrees with the box
		 *  (28 announced over a 30 pt paint). */
		floor: TOUCH_FLOOR,
	};
	const pinsCard = composerPinsCard(presentationFacts);
	/* The pill the SCROLL made, as opposed to short landscape's own: the dock is
	 *  shrunk, nothing pins it, and `composerPresentation` agrees. */
	const shrunkPill = presentationFacts.shrunk && !pinsCard;
	/* The pill's two cues over its one-line field (`pillShowsEllipsis`,
	 *  `pillShowsPlaceholder`): there is more after the first line, or the draft is
	 *  only whitespace and the resting placeholder stands in for it. */
	const pillCue = shrunkPill && pillShowsEllipsis(draft);
	const pillBlank = shrunkPill && pillShowsPlaceholder(draft);
	const selectionOverride = fieldSelectionOverride({
		shrunkPill,
		restoreCaretAt,
		draftLength: draft.length,
	});
	const releaseRestoredCaret = (
		event: Parameters<NonNullable<TextInputProps["onSelectionChange"]>>[0],
	) => {
		const { start, end } = event.nativeEvent.selection;
		if (restoreCaretAt !== null && start === end && end === restoreCaretAt)
			setRestoreCaretAt(null);
		skills?.onSelectionChange?.(event);
	};
	useEffect(() => {
		compaction?.setEnabled(compactionOk);
	}, [compaction, compactionOk]);
	useEffect(() => {
		compaction?.setPinned(pinsCard);
	}, [compaction, pinsCard]);
	/* What the dock would be on ITS OWN facts — focus, a draft, an attachment, a
	 *  take, a live turn or a notice. `onEditingChange` and the dictation slot
	 *  rule below read this one: the host's "is the reader editing" must not turn
	 *  true just because the dock now rests as a card. */
	const activePresentation = composerPresentation(presentationFacts);
	const pressMic = () => {
		/* Read at the press, the one moment the dock is still what the finger is
		 *  on. A press while a take runs is the finish, not a new start. */
		if (voice?.phase === "idle")
			setDictationStartedAs(shrunkPill ? "pill" : "card");
		voice?.press();
	};
	/* Physical orientation is supplied by the caller, not the keyboard-shortened
	 * window. Narrow splits retain two rows rather than clipping a control. */
	const compactSingle =
		compact !== null &&
		metaWidth >=
			80 +
				5 * TOUCH_FLOOR +
				(micShown ? TOUCH_FLOOR : 0) +
				(controls.stopVisible ? TOUCH_FLOOR : 0) +
				24;
	/* THE RESTING FORM (visual audit D1/D5). Everywhere but short landscape the
	 *  dock rests as the two-row card: field above, `attach · model · effort · … ·
	 *  mic · send` below, the relay's own shape. The chips used to ride a separate
	 *  48 pt strip above a 56 pt pill; the card is the same height as that pair
	 *  and one surface instead of two. Short landscape keeps its one-row pill and
	 *  its compact strip, because a 390 pt-tall window cannot spare the row. */
	/* `metaWidth > 0`: until the dock has been measured a short-landscape host
	 *  cannot know whether it is the pill, and painting the card for that one
	 *  frame is a visible flip. */
	const restsAsCard = compact === null || (metaWidth > 0 && !compactSingle);
	const presentation = restsAsCard
		? composerPresentation({ ...presentationFacts, card: true })
		: activePresentation;
	/* Where a take is drawn: IN PLACE (✕ in the paperclip's slot, ✓ in the mic's,
	 *  waveform and clock between), on the pill and on the card, so the bar does not
	 *  grow and the finish control stays under the thumb that pressed the mic. Short
	 *  landscape's strip and a take's resting outcome line keep the row. */
	const dictationInPlace =
		voice !== null &&
		micShown &&
		rowIsLive(voice.phase) &&
		(shrunkPill || restsAsCard);
	/* Short landscape's trailing slot for a take; the portrait pill and card keep
	 *  the mic in the fixed slot `composerSlots` gives it. */
	const { trailing } = dictationSlots({
		facts: presentationFacts,
		recording: voice?.phase === "recording" || voice?.phase === "paused",
		micShown,
	});
	const dictationHasPauseResume =
		voice !== null &&
		((voice.phase === "recording" && voice.chunkedMode) ||
			voice.phase === "paused");
	const dockNarrow = (metaWidth > 0 ? metaWidth : windowDims.width) < 360;
	/* Stack a compact full-width live status strip above the controls row when
	 * chunked Pause/Resume is active, text is scaled up, silence-saved feedback
	 * is visible, or the dock is narrow (<360 pt), so zero controls collide or
	 * collapse even at 320 px × 200% with an h:mm:ss timer (D1/D2/D6). */
	const dictationStacked =
		dictationInPlace &&
		(dictationHasPauseResume ||
			dictationLargeText ||
			silenceSavedLine !== null ||
			dockNarrow);
	const dictationLiveStrip =
		voice === null || !dictationStacked ? null : (
			<View
				className={cx("gap-1 pb-1", shrunkPill && "px-4")}
				/* Non-interactive status/meter/timer group ONLY — interactive buttons
				 * live outside in the controls row below (D2/M3). */
				accessible
				accessibilityLabel={
					voice.phase === "recording"
						? t("mobile.composer_input.voice.recording")
						: voice.phase === "paused"
							? t("mobile.composer_input.voice.paused")
							: t("mobile.composer_input.voice.transcribing")
				}
				testID={SURFACE.composerDictationBar}
			>
				{dictationStatusHidden}
				<View className="flex-row items-center gap-2" style={{ minHeight: 24 }}>
					{dictationDot}
					{voice.phase === "recording" ? (
						dictationLargeText ? (
							<Text
								className="min-w-0 flex-1 text-body-sm text-danger"
								numberOfLines={1}
							>
								{t("mobile.composer_input.voice.recording")}
							</Text>
						) : (
							<DictationMeter
								meter={voice.meter}
								testID={SURFACE.composerDictationMeter}
							/>
						)
					) : voice.phase === "paused" ? (
						<Text
							className="min-w-0 flex-1 text-body-sm text-ink-muted"
							numberOfLines={1}
						>
							{t("mobile.composer_input.voice.paused")}
						</Text>
					) : (
						<Text
							className="min-w-0 flex-1 text-body-sm text-ink-muted"
							numberOfLines={1}
						>
							{voice.phase === "starting"
								? voice.status
								: t("mobile.composer_input.voice.transcribing")}
						</Text>
					)}
					{dictationClock}
				</View>
				{silenceSavedLine !== null ? (
					<Text
						className="text-meta text-ink-dim"
						testID={SURFACE.composerDictationSilenceSaved}
					>
						{silenceSavedLine}
					</Text>
				) : null}
			</View>
		);
	/* What fills the room between ✕ and ✓/↑ while a take runs in place.
	 * When stacked, `dictationPauseResume` sits OUTSIDE any `accessible` wrapper
	 * so iOS VoiceOver, Android TalkBack, and Maestro focus it directly (D2/M3),
	 * trailing beside ✓/↑ so ✕ stays isolated on the leading edge (D3). */
	const dictationMiddle =
		voice === null ? null : dictationStacked ? (
			<View
				className="min-w-0 flex-1 flex-row items-center justify-end gap-1"
				style={{ minHeight: TOUCH_FLOOR }}
			>
				{dictationPauseResume}
			</View>
		) : (
			<View
				className="min-w-0 flex-1 flex-row items-center gap-2"
				style={{ minHeight: TOUCH_FLOOR }}
				/* Non-interactive status/meter/timer group ONLY — never wraps buttons. */
				accessible
				accessibilityLabel={
					voice.phase === "recording"
						? t("mobile.composer_input.voice.recording")
						: voice.phase === "paused"
							? t("mobile.composer_input.voice.paused")
							: t("mobile.composer_input.voice.transcribing")
				}
				testID={SURFACE.composerDictationBar}
			>
				{dictationDot}
				{dictationStatusHidden}
				{voice.phase === "recording" ? (
					<DictationMeter
						meter={voice.meter}
						testID={SURFACE.composerDictationMeter}
					/>
				) : (
					<View className="flex-1" aria-hidden />
				)}
				{dictationClock}
			</View>
		);
	const transcriptCollapsed =
		longTranscript.visible &&
		!transcriptExpanded &&
		!focused &&
		presentation.expanded &&
		!shrunkPill;
	const toggleLongTranscript = () => {
		if (transcriptCollapsed) {
			setTranscriptExpanded(true);
			return;
		}
		setTranscriptExpanded(false);
		/* Blur the hidden TextInput on collapse (`m3`) so keyboard focus never
		 * stays trapped in an invisible field. */
		if (focused) {
			inputRef.current?.blur();
			Keyboard.dismiss();
			setFocused(false);
		}
	};
	/* The lift. One keyboard source (`keyboard-frame.ts`); this subscription runs
	 * in the native event itself, and hands the frame to the UI runtime
	 * (`applyFrame`), where the native keyboard-controller motion also lives. The
	 * lift is written ONLY there (`keyboard-motion.ts`): JS never assigns the
	 * offset, so a frame delayed behind a busy JS thread is judged on the UI
	 * runtime against the motion it actually meets, not against a JS snapshot.
	 *
	 * RE-MEASURE WHEN THE LIFT LANDS (TestFlight 753). The screen's ceiling is
	 * `visible - top`, and `top` moves by the whole lift. The measure key flips
	 * with the keyboard, but that measurement lands while the lift is still
	 * running and nothing measured again at its end, so the screen held a `top`
	 * from before the lift. The box carries the offset the lift had reached
	 * (`publishBox`), the screen discards a box whose offset is not the settled
	 * keyboard's (`heldComposerLimit`), and the measurement that counts is this
	 * one: on the next frame after the transition finishes, once the final margin
	 * has been laid out. A height change while the keyboard is up (predictive
	 * bar, emoji keyboard, an Android IME resize) is a new frame and lands the
	 * same way. */
	const publishSoon = useCallback(
		(revision: number) => {
			requestAnimationFrame(() => {
				if (motionState.value.revision === revision) publishBoxRef.current();
			});
		},
		[motionState],
	);
	/* A motion that will move the offset is a lift: the screen freezes its slack
	 *  until `publishBox` ends it. Raised from the UI worklets (`onStart`,
	 *  `onInteractive`, `applyFrame`) through `runOnJS`, because on Android the
	 *  store's frame comes after `onEnd`, when the offset already equals it
	 *  (`shouldHoldLift`). `publishBox` clears it, as for a store-driven lift. */
	const holdLift = useCallback(() => {
		if (lifting.current) return;
		lifting.current = true;
		onLiftRef.current?.(true);
	}, []);
	/* THE AMBIGUOUS HIDDEN FRAME'S TIMEOUT (`keyboard-motion.ts`, `applyFrame` ->
	 *  `reconcileHidden`). A `didHide` met at a visible controller destination
	 *  with no native motion running cannot be classified on the UI runtime: it
	 *  is either a real hide whose controller `onStart(0)` was lost (the dock
	 *  must rest) or — not any more — an older hide a newer show overtook. The
	 *  store drops a stale `didHide` itself by the iOS event sequence
	 *  (`iosDidHideIsStale`), so what reaches here is a real unpaired hide. The
	 *  worklet retires the store's overlap and asks JS to come back after the
	 *  keyboard's own duration; a newer transition bumps the revision and the
	 *  reconciliation is a no-op. The timeout runs on JS because a worklet has
	 *  no timer, and it only has to outlive the keyboard's animation. */
	const reconcileHiddenRef = useRef<((revision: number) => void) | null>(null);
	const reconcileTimers = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
	const deferHidden = useCallback((revision: number) => {
		const delay = Math.max(0, keyboardDuration.current);
		const timer = setTimeout(() => {
			reconcileTimers.current.delete(timer);
			reconcileHiddenRef.current?.(revision);
		}, delay);
		reconcileTimers.current.add(timer);
	}, []);
	/* The lift's worklets: the keyboard-controller's per-frame handlers and the
	 *  `applyFrame` the store's subscription forwards to. Both run on the UI
	 *  runtime; each carries its own `"worklet"` directive (`composer-worklets.test.ts`
	 *  pins them, because the library does not workletize the handlers it is
	 *  given). Rebuilt when Reduce Motion changes so the settle's snap or tween
	 *  follows it. */
	const keyboardMotion = useMemo(
		() =>
			keyboardMotionHandlers({
				keyboardOffset,
				motionState,
				ios: Platform.OS === "ios",
				reducedMotion,
				cancelAnimation,
				withTiming,
				runOnJS,
				holdLift,
				publishSoon,
				deferHidden,
			}),
		[
			keyboardOffset,
			motionState,
			reducedMotion,
			holdLift,
			publishSoon,
			deferHidden,
		],
	);
	useEffect(() => {
		const applyFrame = runOnUI(keyboardMotion.applyFrame);
		reconcileHiddenRef.current = runOnUI(keyboardMotion.reconcileHidden);
		const unsubscribe = subscribeKeyboardFrame((frame) => {
			keyboardDuration.current = frame.duration;
			applyFrame(frame, false);
		});
		/* SEED FROM THE PRESENT KEYBOARD (PR #216 review m2). Frames are changes;
		 *  a composer mounting over a keyboard that is already up (the session
		 *  composer opened from Home with the field focused) got no frame, stayed
		 *  at offset 0 under the keyboard, and tagged its boxes 0 against the
		 *  screen's overlap, which discarded them until the keyboard next moved.
		 *  Read after subscribing, so the store has seeded itself from the native
		 *  keyboard if this is its first reader. No animation: nothing moved. */
		const present = keyboardFrameNow();
		keyboardDuration.current = present.duration;
		if (present.visible) applyFrame(present, true);
		return () => {
			unsubscribe();
			/* A deferred hidden frame belongs to THIS lift's revision; a new
			 *  subscription starts a new state, so its timer is dropped. */
			reconcileHiddenRef.current = null;
			for (const timer of reconcileTimers.current) clearTimeout(timer);
			reconcileTimers.current.clear();
		};
	}, [keyboardMotion]);
	/* The lift rides the keyboard frame by frame (`react-native-keyboard-controller`)
	 *  instead of a fixed-duration tween started when the event lands. On iOS that
	 *  is the same motion, now exact to the keyboard's frame; on Android the lift
	 *  used to start after `keyboardDidShow` and now moves in step with the IME. */
	useKeyboardHandler(keyboardMotion.controller, [keyboardMotion]);
	useEffect(() => {
		progress.value = withTiming(presentation.expanded ? 1 : 0, {
			duration: reducedMotion
				? 0
				: keyboardVisible
					? keyboardDuration.current
					: COMPOSER_MORPH_MS,
			/* The keyboard's own timing keeps the library curve it always had; the
			 *  scroll-driven morph takes the spec's. Reduced motion is instant. */
			...(keyboardVisible ? {} : { easing: MORPH_EASING }),
		});
	}, [presentation.expanded, reducedMotion, keyboardVisible, progress]);
	useEffect(() => {
		onEditingChange?.(activePresentation.expanded);
	}, [activePresentation.expanded, onEditingChange]);
	/* THE PAINTED BASE, measured. The pill's radius is half the pill the platform
	 * actually paints (56/R28 on every floor since H5: 4 + 48 + 4), not
	 * half a constant: the 24/28 pair is a JOINT rule, so a radius derived from a
	 * number the box does not paint is a shape nobody sees. The CONTENT block is
	 * the ruler; the shell cannot measure itself (see `measureContent`). */
	/* The extras' natural height, for the ceiling budget only: the morph's ends
	 *  come from one measured content block that already contains them, so adding
	 *  this to a total again would count them twice. */
	const [extrasHeight, setExtrasHeight] = useState(0);
	/* The record's paddings, settled per state: they are part of its sums
	 *  (4 + row + 4 standing, 12 + h + 4 + h + 8 open) and never a second clock.
	 *  `composerShellPadding` owns the numbers (and H5's reason for 4); short
	 *  landscape keeps the resting pair in every state, as it always has. */
	const shellPad = composerShellPadding(
		compactSingle ? false : presentation.expanded,
	);
	const shellBox = {
		paddingTop: shellPad.top,
		paddingBottom: shellPad.bottom,
	};
	const COMPOSER_PAD = 8;
	/* The same condition the row itself renders under, so the reserve and the row cannot
	 *  disagree. `mb-2` is its bottom margin. */
	const dictationShowing =
		voice !== null &&
		micShown &&
		!dictationInPlace &&
		(rowIsLive(voice.phase) ||
			(voice.outcomeVisible && dictationWarning === null));
	const DICTATION_ROW_MARGIN_PX = 4;
	const dictationLiveStripReserve = dictationStacked
		? Math.round(
				(silenceSavedLine !== null ? 48 : 28) * Math.max(1, effectiveScale),
			)
		: 0;
	/* Measurement, in one place, and ONE seed per state. A single seed cannot
	 *  describe a morph: while expanded the content column is the EXPANDED height,
	 *  so reusing it as the collapsed end gave `interpolate([120, 120])` — corners
	 *  travelled and the box did not, which is exactly the asymmetry the design
	 *  round measured. Each end is captured while ITS state is mounted. */
	const [collapsedSeed, setCollapsedSeed] = useState<number | null>(null);
	const [expandedSeed, setExpandedSeed] = useState<number | null>(null);
	/* The width the extras' content is LAID OUT at: the content block's own
	 *  width, which the shell's padding decides and nothing inside the extras
	 *  scroller can change (QA #211 round 4 Q6, below at the scroller). */
	const [contentWidth, setContentWidth] = useState(0);
	/* N2 (PR #597 review round 2): `extrasHeight` is the scroller's ASYNC natural
	 *  height. If unpinned extras mount in the same commit as the resting form,
	 *  the first taller measurement can be rejected against the OLD extras height
	 *  and no later `onLayout` re-fires (the content did not change size). The
	 *  dropped measurement is kept and re-offered when the gate's inputs move. */
	const droppedMeasure = useRef<{ height: number; expanded: boolean } | null>(
		null,
	);
	const gateOpen = useCallback(
		(height: number, expanded: boolean) =>
			seedFitsForm({
				expanded,
				height,
				floor: TOUCH_FLOOR,
				scale: effectiveScale,
				extrasHeight,
				dictationHeight: dictationShowing
					? dictationRowBox(effectiveScale) + DICTATION_ROW_MARGIN_PX
					: dictationLiveStripReserve,
				transcriptCollapsed,
			}),
		[
			effectiveScale,
			extrasHeight,
			dictationShowing,
			dictationLiveStripReserve,
			transcriptCollapsed,
		],
	);
	const stampSeed = useCallback(
		(height: number) => {
			const seed = seedFor(
				presentation.expanded,
				height + shellBox.paddingTop + shellBox.paddingBottom,
			);
			if (seed.kind === "expanded") {
				if (seed.total !== expandedSeed) setExpandedSeed(seed.total);
			} else if (seed.total !== collapsedSeed) {
				/* No `compactSingle` guard: short landscape is a pill like any other, and
				 *  skipping its measurement left the seeded 56 in place while the
				 *  content grew past it — clipped by the overflow rule below (R7-1). */
				setCollapsedSeed(seed.total);
			}
		},
		[
			presentation.expanded,
			shellBox.paddingTop,
			shellBox.paddingBottom,
			expandedSeed,
			collapsedSeed,
		],
	);
	const measureContent = (event: LayoutChangeEvent) => {
		const width = Math.floor(event.nativeEvent.layout.width);
		if (width > 0 && width !== contentWidth) setContentWidth(width);
		/* `Math.ceil`, not `Math.round`: half a point of rounding at rest is a clip
		 *  the moment the shell is allowed to hide overflow, and the content below
		 *  the true height is exactly what would disappear. */
		const height = Math.ceil(event.nativeEvent.layout.height);
		if (height <= 0) return;
		/* A STALE DELIVERY CANNOT BE STAMPED INTO THE MOUNTED FORM'S END (PR #597
		 *  review M2, operator report 2026-12-28). `onLayout` is produced natively by
		 *  one commit's layout and delivered on the JS thread to the CURRENT
		 *  render's handler. A tall card's measurement (a long draft at the field's
		 *  cap, ~298 pt) arriving just after the composer flipped to its pill used
		 *  to be stamped as the PILL's height and inflated every later state; the
		 *  mirror case shrank the card under its own controls row. The two forms
		 *  are disjoint by construction, so the form is checkable from the height
		 *  (`seedFitsForm`): a measurement that cannot belong to the form mounted
		 *  now is a stale delivery of the other form's layout and is dropped. An
		 *  uninformative gate (the bounds meet at the largest text scales, m1)
		 *  accepts it. */
		if (!gateOpen(height, presentation.expanded)) {
			droppedMeasure.current = { height, expanded: presentation.expanded };
			return;
		}
		droppedMeasure.current = null;
		stampSeed(height);
	};
	/* The dropped measurement is offered again once the gate's inputs have their
	 *  current values (N2): the extras' natural height and the dictation reserve
	 *  can arrive after the layout that needed them. `gateOpen` and `stampSeed`
	 *  are the inputs, memoized on exactly those values. */
	useEffect(() => {
		const dropped = droppedMeasure.current;
		if (dropped === null) return;
		if (dropped.expanded !== presentation.expanded) {
			droppedMeasure.current = null;
			return;
		}
		if (!gateOpen(dropped.height, dropped.expanded)) return;
		droppedMeasure.current = null;
		stampSeed(dropped.height);
	}, [gateOpen, stampSeed, presentation.expanded]);
	/* The shell's two ends: the record's own 56/112 sums at the platform floor,
	 *  which ALSO floor the measured seeds (`composerShellEnds`). The expanded
	 *  end can never compute under the card's two rows, so a pill-shaped
	 *  measurement that landed in its bucket cannot clip the controls row; the
	 *  resting end still keeps the floor its own comment describes. */
	const { base: baseHeight, target: targetExpanded } = composerShellEnds(
		{ collapsed: collapsedSeed, expanded: expandedSeed },
		TOUCH_FLOOR,
	);
	const shellMotion = useAnimatedStyle(() => ({
		/* One rule in every state, landscape included: the radius is half the pill
		 *  the shell paints, and 24 when expanded. A landscape pill that kept the
		 *  portrait 24 was measuring the wrong thing. */
		borderRadius: composerShellRadius(progress.value, baseHeight),
		height: morphHeight(progress.value, baseHeight, targetExpanded),
	}));
	/* The ring's radius is the shell's own, from the same helper: it is drawn on the
	 *  shell's edge, not inset inside it, so any other value is a second outline. */
	const ringMotion = useAnimatedStyle(() => ({
		borderRadius: composerShellRadius(progress.value, baseHeight),
	}));
	/* Overflow is hidden only while the box is between its two ends; at rest the
	 *  content and the box agree, so hiding would be a clip waiting for half a
	 *  point of rounding. Read off the shared value itself rather than a timer
	 *  racing the animation: 0 and 1 are the ends, anything between is travel. */
	const [morphing, setMorphing] = useState(false);
	useAnimatedReaction(
		() => progress.value > 0 && progress.value < 1,
		(travelling, previous) => {
			if (travelling !== previous) runOnJS(setMorphing)(travelling);
		},
	);

	/* The dock's own 8 pt above the keyboard or the bottom inset. The INSET is not
	 *  in this margin: it is padding on the carrier below, because the inset is a
	 *  device fact rather than a spacing decision, and U-42 reads a padding equal
	 *  to the declared inset as the inset but a margin of inset + 8 (28 pt on a
	 *  20 pt-inset tablet) as an off-scale step — the same split `dialog.tsx`
	 *  makes. The painted position is unchanged at rest: carrier padding + this
	 *  margin is the old `inset + 8`. With the keyboard up the carrier STILL pays
	 *  the inset and the margin pays only the excess (`dockLift`), so the total is
	 *  `8 + max(keyboard overlap, inset)` on every frame. */
	/* The side margin rides the shell's `progress`: the scroll-made pill is inset
	 *  `COMPOSER_PILL_MARGIN`, the card `COMPOSER_CARD_MARGIN`. Short landscape's
	 *  pill is its resting form and keeps the card's margin (`pillMargin`). */
	const pillMargin =
		compact === null ? COMPOSER_PILL_MARGIN : COMPOSER_CARD_MARGIN;
	/* ALWAYS the resting inset, keyboard up or not (PR C, `dockLift`): the dock's
	 *  margin pays only the keyboard's excess over it, so a keyboard dragged to 0
	 *  leaves the dock at its rest instead of 34 pt below it. */
	const dockInset = Math.max(0, bottomInset ?? 0);
	/* Longhand margins from one worklet (`dockMotionStyle`, review W2): the
	 *  `marginHorizontal` shorthand this was never reached the DOM on web. */
	const dockMotion = useAnimatedStyle(() =>
		dockMotionStyle(
			progress.value,
			keyboardOffset.value,
			pillMargin,
			dockInset,
		),
	);

	const dangerInk = useTokenColor("danger");
	const attachInk = useTokenColor("ink-muted");
	const sendInkOn = useTokenColor("on-accent");
	const sendInkDim = useTokenColor("ink-dim");
	/* An armed draft (a second message waiting behind the first) wears the quiet
	 *  accent wash with accent ink, so it reads as "held", not as sent. */
	const sendInk = useTokenColor(
		controls.armed
			? "accent"
			: controls.primary.disabled
				? "ink-dim"
				: "on-accent",
	);
	/* The extras' natural height, from the scroller's own content size, so the budget can
	 *  give them what they need and no more. */

	/* The vertical padding the root actually paints: `pt-1 pb-1` in the short-landscape
	 *  form, and `pt-2` plus the inset-paying bottom padding everywhere else. The
	 *  budget spends what the box paints. */
	const composerPad = compact === null ? 20 : COMPOSER_PAD;
	/* What sits under the field and never scrolls: the controls row, plus the meta
	 *  line when it has its own row. With the keyboard up it only rides inline
	 *  when model + effort targets fit; otherwise reserve the separate row too. */
	/* Only short landscape still has a strip outside the shell; the card's chips
	 *  ride its controls row, which `TOUCH_FLOOR` already pays for. The strip's
	 *  last measured height is ignored rather than reset, so a rotation back
	 *  cannot charge a row that is no longer mounted. The 4 pt is the gap
	 *  between the field and the controls row (`COMPOSER_CONTROLS_GAP`). */
	const stripHeight = compactSingle ? receiptHeight : 0;
	const fixedRows = compactSingle ? 0 : TOUCH_FLOOR + stripHeight + 4;
	/* The host `limit` is the ONE measured ceiling, and it is keyboard-aware: the
	 *  screen computes it as `composerLimit(window - keyboardOverlap, top, …)`
	 *  (`heldComposerLimit`), so with the keyboard up it ends at the keyboard's
	 *  top. The bound this replaced, `window - overlap - 8`, was the room from
	 *  the window's TOP: with the composer's top at 241 pt it allowed 512 pt
	 *  against the 279 visible, and the controls row (Send) went under the
	 *  keyboard (TestFlight 753). Short landscape keeps its geometry share and,
	 *  while the keyboard is up, also honours the host limit, because the share
	 *  is a fraction of the WINDOW and knows nothing of the keyboard. */
	const keyboardLimit = compact !== null && keyboardVisible ? limit : null;
	const rawBound =
		compact === null
			? limit
			: keyboardLimit === null
				? compact.maxHeight
				: Math.min(compact.maxHeight, keyboardLimit);
	const bound =
		rawBound === null
			? null
			: composerHostBound(rawBound, presentation.gap, TOUCH_FLOOR);
	/* Where the failure notice's actions sit (QA #211 round 4 Q7): trailing
	 *  their sentences while every sentence keeps `noticeSentenceMin` beside
	 *  its action, else together on the notice's first row. Decided here, above
	 *  the budget, because the budget snaps the extras' cap to the whole action
	 *  rows this plan reports. The widths are each action's own (its label at
	 *  the reader's scale) and the column is the shell's, so the plan is not an
	 *  output of the cap it informs. */
	const noticeSentenceMin = Math.round(NOTICE_SENTENCE_MIN * effectiveScale);
	const [retryWidth, setRetryWidth] = useState(0);
	const [dismissWidth, setDismissWidth] = useState(0);
	const noticePlan = noticeActionPlan({
		column: contentWidth > 0 ? contentWidth - NOTICE_GLYPH_COLUMN_PT : 0,
		sentenceMin: noticeSentenceMin,
		actions: [
			...(feedback.retainedText !== null ? [retryWidth] : []),
			...(feedback.errorText !== null && onDismissError ? [dismissWidth] : []),
			...(infoText !== null && onDismissAttachNotice ? [dismissWidth] : []),
		],
	});
	const budget =
		bound === null
			? null
			: composerBudget(
					bound,
					fixedRows,
					extrasHeight,
					TOUCH_FLOOR,
					composerPad,
					dictationShowing
						? dictationRowBox(effectiveScale) + DICTATION_ROW_MARGIN_PX
						: dictationLiveStripReserve,
					noticePlan.rows * NOTICE_ROW_FLOOR,
				);
	const fieldMaxHeight = budget?.field;
	const extrasMaxHeight = budget?.extras;

	/* The window-coordinate top of the composer, for the portrait ceiling. `react-
	 *  native-web` implements `measureInWindow` on the host node; native (Fabric,
	 *  RN 0.86) answers it SYNCHRONOUSLY from the current shadow-tree revision
	 *  (`ReactCommon/react/nativemodule/dom/NativeDOM.cpp:434-447`), so a settled
	 *  publish is never older than the layout that fired it. This still only
	 *  publishes a number and never gates the first paint (a `null` top means "no
	 *  limit" — the old behaviour — for a frame). The one window where the held top
	 *  IS stale is the lift, by design: the mid-lift return below suppresses the
	 *  publish until it lands, which is what `onLift` tells the host. */
	/* Only the host `limit` is fed back through the measurement (portrait always,
	 *  short landscape while it binds above the keyboard); the compact share comes
	 *  from window geometry and never loops. */
	const hostLimit = compact === null ? limit : keyboardLimit;
	const outerGap = presentation.gap;
	const publishBox = useCallback(() => {
		if (!onMeasure) return;
		/* The lift's offset when the measurement was TAKEN: a box measured mid-lift
		 *  carries an offset that is not the settled keyboard's, and the screen
		 *  discards it (`heldComposerLimit`) until the end-of-lift re-measure. */
		const keyboardOverlap = Math.round(keyboardOffset.value);
		/* MID-LIFT: not published (PR #216 review m1). The screen bounds the
		 *  composer through the lift from its last settled box and the new overlap
		 *  (`heldComposerLimit`); a mid-lift box would replace that box with a top
		 *  from a layout that is still moving, and a provisional bound computed from
		 *  THAT top shrinks a little on every layout pass of the animation. The
		 *  end-of-lift re-measure (above) publishes the settled box. The settled
		 *  overlap is the lift's own (`motionState`), not a JS copy of the store
		 *  frames: a stale hidden frame can no longer strand the lift refusing to
		 *  publish a box that is already settled. */
		if (keyboardOverlap !== Math.round(motionState.value.overlap)) return;
		const report = (top: number, height: number) => {
			onMeasure({
				top,
				height,
				capped: composerAtHostCap(height, hostLimit, outerGap, TOUCH_FLOOR),
				keyboardOverlap,
			});
			/* After the box, so the host takes the settled top and lets the live
			 *  slack back in from the same layout (PR #230 R2 M2). */
			if (lifting.current) {
				lifting.current = false;
				onLiftRef.current?.(false);
			}
		};
		/* On the web the host node answers directly: `measureInWindow` there returns
		 *  a CACHED layout, so after the draft grew the screen kept reading the empty
		 *  composer's box (top 335, height 225 — "fits") and the ceiling never bound
		 *  ([redacted]: bound "none" at a bottom of 739 in a 568 pt window). Native
		 *  keeps the platform call, which reads the current shadow tree and calls
		 *  back synchronously on Fabric (`NativeDOM.cpp:434-447`). */
		const node = rootRef.current as unknown as {
			getBoundingClientRect?: () => DOMRect;
		} | null;
		const rect = node?.getBoundingClientRect?.();
		if (rect) {
			report(Math.round(rect.top), Math.round(rect.height));
			return;
		}
		rootRef.current?.measureInWindow((_x, y, _w, h) =>
			report(Math.round(y), Math.round(h)),
		);
		/* `hostLimit` and `outerGap` are deps on purpose: binding the limit resizes the
		 *  box, and that re-measure is what reports `capped` for the new cap. */
	}, [onMeasure, hostLimit, outerGap, keyboardOffset, motionState]);
	publishBoxRef.current = publishBox;
	/* One string, because the effect must run when ANY of these moves the composer —
	 *  the receipt wrapping, the extras, the scale, the mode, the dictation row — or
	 *  when the screen says the chrome above it changed. Listing them as separate
	 *  dependencies is what the lint rule objects to, and a stale top is how the
	 *  ceiling stops matching the column. */
	/* The keyboard is in the key (deferred #177 finding): toggling it moves the
	 *  dock by the keyboard's height without changing any other input here, and a
	 *  key that missed it left the host reading a stale `composerBox.top`. Its
	 *  HEIGHT is in the key too: a predictive bar or emoji keyboard changes the
	 *  overlap while it stays visible (TestFlight 753). */
	const measurementKey = `${measureKey}|${stripHeight}|${extrasHeight}|${effectiveScale}|${compact === null ? "tall" : "compact"}|${dictationShowing ? "dictation" : dictationStacked ? `stacked:${silenceSavedLine !== null ? "silence" : "live"}` : ""}|${transcriptCollapsed ? "collapsed" : "expanded"}|${keyboardVisible ? `keyboard:${keyboard.overlap}` : ""}`;
	useEffect(() => {
		/* `measurementKey` is READ here only to make it the dependency it is: the
		 *  effect's whole purpose is to re-measure when the key changes (find bar,
		 *  panels, pending card, receipt wrap, extras, scale, mode, keyboard), and none of
		 *  those values is an input to the measurement itself. Removing it — what
		 *  the unsafe quick-fix offers — is the stale-top defect this exists to
		 *  avoid, so it is referenced rather than suppressed. */
		if (measurementKey === "") return;
		publishBox();
	}, [publishBox, measurementKey]);

	/* ONE NOTICE for an uncertain delivery and for an error (visual audit D6; the
	 *  operator: warnings inside the composer "look ugly"). It was two bordered red
	 *  boxes, a full-width outlined button and a helper sentence restating the
	 *  first box, stacked inside the card. Now a danger glyph and, per line, the
	 *  sentence with its one text action trailing it: no border, no wash, no
	 *  full-width button.
	 *
	 *  Each action sits on the line it acts on (UX #211 U2/U4). They used to share
	 *  a row UNDER both sentences, which failed twice: at 320 pt / 200 % that row
	 *  was below the fold of the extras scroller, so a failed send offered no
	 *  reachable Retry; and with a retained instruction showing, "Dismiss" read as
	 *  dismissing the red sentence, removed only the grey error line and itself,
	 *  and so looked broken. Now the retained sentence carries Retry and nothing
	 *  else, and the error line carries its own dismissal, which is NAMED for the
	 *  error ("Dismiss error") whenever there is another sentence it could be
	 *  mistaken for. Alone, the error is the only thing there and the one word
	 *  is enough.
	 *
	 *  Behaviour is #206's and unchanged: Retry is the host's `onRetry`, and
	 *  Dismiss is its `onDismissError`, which hides the ERROR line only — a
	 *  retained instruction has no dismiss here at all, so neither action can
	 *  drop a retained UUID, an uncertainty row or the queue, and a failure
	 *  that recurs is a new `error` value the host hands back in.
	 *
	 *  When both are present the retained sentence leads (it is the one that
	 *  blocks Send) and the error is its cause, said once beneath it in the
	 *  quieter ink rather than as a second alert. Each keeps its own id and
	 *  live region, so assistive tech hears both as before.
	 *
	 *  The first row is `NOTICE_ROW_FLOOR` tall, and the block is the FIRST
	 *  thing in the extras, so whatever the budget leaves the extras shows the
	 *  notice before anything else.
	 *
	 *  A row WRAPS (design D7, code R3 M2): the sentence keeps at least
	 *  `noticeSentenceMin`, and an action that would leave it less drops under
	 *  it on the trailing edge. Without that the action took its full one-line
	 *  width and the sentence the remainder, which at 320 pt / 200 % (and in
	 *  the long-label locales) was a sliver many lines tall.
	 *
	 *  ACTIONS FIRST when any would wrap (QA #211 round 4 Q7, `noticeActionPlan`):
	 *  wrapping UNDER the sentence put the French Retry 210 px below the fold
	 *  of a 143 px scroller and cut the English "Dismiss error" by 14 px. When
	 *  one action would leave its sentence under the minimum, all of them move
	 *  to one trailing-aligned row above the sentences (wrapping among
	 *  themselves), so the first action is on the first visible row in every
	 *  locale; `composerBudget` keeps that block to whole rows. The row-level
	 *  `flex-wrap` stays as the fallback for the frame before the widths are
	 *  measured. */
	const noticeRetry =
		feedback.retainedText !== null ? (
			<NoticeAction
				label={t("mobile.composer_input.notice_retry")}
				/* The full sentence stays the accessible name: "Retry"
				 *  alone does not say WHAT is retried, and it contains
				 *  the visible word (label-in-name, U-10). */
				accessibilityLabel={feedback.retryLabel}
				onPress={onRetry}
				onWidth={setRetryWidth}
				testID={CONTROL.composerRetry}
			/>
		) : null;
	const noticeDismiss =
		infoText !== null && onDismissAttachNotice ? (
			<NoticeAction
				label={t("mobile.composer_input.notice_dismiss")}
				accessibilityLabel={t("mobile.composer_input.notice_dismiss")}
				onPress={onDismissAttachNotice}
				onWidth={setDismissWidth}
				testID={CONTROL.composerDismissAttachNotice}
			/>
		) : feedback.errorText !== null && onDismissError ? (
			<NoticeAction
				label={
					feedback.retainedText !== null
						? t("mobile.composer_input.dismiss_error")
						: t("mobile.composer_input.notice_dismiss")
				}
				accessibilityLabel={t("mobile.composer_input.dismiss_error")}
				accessibilityHint={t("mobile.composer_input.dismiss_error_hint")}
				onPress={onDismissError}
				onWidth={setDismissWidth}
				testID={CONTROL.composerDismissError}
			/>
		) : null;
	/* The extras return to their top whenever the notice's contents change (QA
	 *  #211 round 3 Q4): after scrolling down to "Dismiss error" and using it,
	 *  the scroller kept its offset and Retry, on the first row, sat above the
	 *  fold of what was left. New or removed sentences are new content; where
	 *  the reader had scrolled the old one says nothing about it. */
	const extrasScrollRef = useRef<ScrollView | null>(null);
	const noticeKey = `${feedback.retainedText ?? ""}|${feedback.errorText ?? ""}|${infoText ?? ""}`;
	useEffect(() => {
		/* Read, as `measurementKey` is below: the key IS the dependency. */
		if (noticeKey === "||") return;
		extrasScrollRef.current?.scrollTo({ y: 0, animated: false });
	}, [noticeKey]);
	/* The `$skill` tray is the extras' LAST child, so in the capped (compact)
	 *  scroller it can open below the fold. Declared AFTER the notice reset so a
	 *  commit that does both ends on the tray: the reader is typing into it. The
	 *  decision is `shouldRevealSkillTray`; a rows-grew commit also arms
	 *  `revealOnGrowth`, because the scroller has not laid the new rows out yet
	 *  when this effect runs and would scroll to the OLD end. */
	const trayRows = skills?.rows.length ?? 0;
	const trayCapped = extrasMaxHeight !== undefined;
	const trayFrame = useRef<SkillTrayFrame>({ rows: 0, capped: false });
	const revealOnGrowth = useRef(false);
	useEffect(() => {
		const next = { rows: trayRows, capped: trayCapped };
		const reveal = shouldRevealSkillTray(trayFrame.current, next);
		revealOnGrowth.current =
			reveal && trayHeightCanChange(trayFrame.current.rows, trayRows);
		trayFrame.current = next;
		if (reveal) extrasScrollRef.current?.scrollToEnd({ animated: false });
	}, [trayRows, trayCapped]);
	const failureNotice =
		feedback.retainedText !== null ||
		feedback.errorText !== null ||
		infoText !== null ? (
			<View
				className="mb-1 flex-row items-start gap-2"
				testID={SURFACE.composerFailureNotice}
			>
				{/* The glyph is centred on the FIRST line (a 20 pt line box, itself
				    centred in the row's touch floor by `NOTICE_LINE_INSET`), not on
				    the block: under a two-line sentence at 200 % it would otherwise
				    drift to the middle and stop reading as the sentence's mark. */}
				<View
					className="h-5 items-center justify-center"
					style={{ marginTop: NOTICE_LINE_INSET }}
					aria-hidden
				>
					{infoText !== null ? (
						<Info size={14} color={attachInk} />
					) : (
						<TriangleAlert size={14} color={dangerInk} />
					)}
				</View>
				<View className="min-w-0 flex-1">
					{noticePlan.lead ? (
						<View className="flex-row flex-wrap justify-end gap-x-3">
							{noticeRetry}
							{noticeDismiss}
						</View>
					) : null}
					{feedback.retainedText !== null ? (
						<View
							className="flex-row flex-wrap items-start justify-end gap-x-3"
							style={{ minHeight: NOTICE_ROW_FLOOR }}
						>
							<Text
								className="flex-1 text-body-sm text-danger"
								style={{
									paddingVertical: NOTICE_LINE_INSET,
									minWidth: noticeSentenceMin,
								}}
								accessibilityRole={ROLE.alert}
								accessibilityLiveRegion="assertive"
								testID={SURFACE.composerRetained}
							>
								{feedback.retainedText}
							</Text>
							{noticePlan.lead ? null : noticeRetry}
						</View>
					) : null}
					{feedback.errorText !== null ? (
						<View
							className="flex-row flex-wrap items-start justify-end gap-x-3"
							style={{ minHeight: NOTICE_ROW_FLOOR }}
						>
							<Text
								className={
									feedback.retainedText !== null
										? "flex-1 text-meta text-ink-muted"
										: "flex-1 text-body-sm text-danger"
								}
								style={{
									paddingVertical: NOTICE_LINE_INSET,
									minWidth: noticeSentenceMin,
								}}
								accessibilityLiveRegion="assertive"
								testID={SURFACE.composerError}
							>
								{feedback.errorText}
							</Text>
							{noticePlan.lead ? null : noticeDismiss}
						</View>
					) : null}
					{infoText !== null ? (
						<View
							className="flex-row flex-wrap items-start justify-end gap-x-3"
							style={{ minHeight: NOTICE_ROW_FLOOR }}
						>
							<Text
								className="flex-1 text-body-sm text-ink"
								style={{
									paddingVertical: NOTICE_LINE_INSET,
									minWidth: noticeSentenceMin,
								}}
								accessibilityLiveRegion="polite"
								testID={SURFACE.composerAttachNotice}
							>
								{infoText}
							</Text>
							{noticePlan.lead ? null : noticeDismiss}
						</View>
					) : null}
				</View>
			</View>
		) : null;

	/* TWO fragments, one scroll owner. `extras` is everything ABOVE the field —
	 *  attachments, the retained-instruction alert, the error, the disabled reason — and
	 *  is the ONLY part that may scroll in the compact form. `main` is the field row, the
	 *  dictation row, the receipt line (queued count + model/effort chips) and the
	 *  sheets: it is never inside a scroller, so Attach, Send, Stop and both chips stay on
	 *  screen however long the draft is (UX U1: with everything in one scroller a 3-line
	 *  draft at 200 % pushed Send off a 390 pt screen). The FIELD scrolls itself, capped
	 *  by `fieldMaxHeight` below. */
	const extras = (
		<>
			<ComposerStateMarkers controls={controls} />
			{/* First, above even the attachments: when the extras are short of room
			    it is the top of the scroller that shows, and the notice is what
			    must be seen first. */}
			{failureNotice}
			{/* Attachments, above the field: an attachment changes what send means, so it
			    is read before the control that is pressed. */}
			{images.length > 0 ? (
				<View className="pb-2">
					{/* "handled": with the keyboard up (a field paste leaves it up) the
					    first tap on a chip's remove badge dismissed the keyboard and only
					    the second removed the chip (QA round 2, Q1). */}
					<ScrollView
						horizontal
						showsHorizontalScrollIndicator={false}
						keyboardShouldPersistTaps="handled"
					>
						<View className="flex-row gap-1.5">
							{images.map((image, index) => (
								<View key={`${index}-${image.mime_type}`} className="relative">
									{/* The thumbnail is NOT the control. A tap on the image used to remove it
									    with nothing visible saying so — a thumb reaching to preview silently
									    deleted the attachment, and no glyph, badge or word marked the image as
									    a button (design round 1, D58-1). Removal now lives on the badge
									    below, the only control on this chip. */}
									<View className="overflow-hidden rounded-sm border border-border-control">
										<AttachmentThumbnail image={image} index={index} />
									</View>
									{/* The one removal affordance: a visible ✕ badge with a real accessible
									    name (glyph, never colour alone) and a 44 pt hit area on the
									    pressable — the shape the audit measures, the same one `IconButton`
									    uses. The badge is opaque (`elevated` fill, `border-control` edge,
									    `ink` glyph) so its contrast holds over ANY photo underneath. */}
									<Pressable
										accessibilityRole={ROLE.button}
										accessibilityLabel={`Remove attachment ${index + 1}`}
										onPress={() => onRemoveImage?.(index)}
										testID={composerAttachmentId(index)}
										style={{
											position: "absolute",
											top: 0,
											/* The removal badge sits on the attachment's trailing corner: `end`
											 *  keeps it over the same corner when the layout direction flips. */
											end: 0,
											width: TOUCH_FLOOR,
											height: TOUCH_FLOOR,
											alignItems: "flex-end",
										}}
									>
										<View className="m-0.5 h-5 w-5 items-center justify-center rounded-full border border-border-control bg-elevated">
											<X color={removeInk} size={12} />
										</View>
									</Pressable>
								</View>
							))}
						</View>
					</ScrollView>
					{/* The metadata is visible BEFORE send: the reader is told what is going,
					    and how big, rather than finding out from a refusal. */}
					<Text className="pt-1 text-meta text-ink-dim" numberOfLines={1}>
						{attachmentSummary}
					</Text>
				</View>
			) : null}

			{/* The resume affordance. Keep its dismissal separate from retry and
			    inside the measured extras, so there is no new row to fit. */}
			{interruptedRetry && !ended ? (
				<View className="flex-row items-center gap-1 pb-2">
					<View className="min-w-0 flex-1">
						<Button
							label={composerCopy().resumeLabel}
							variant="outline"
							size="sm"
							onPress={interruptedRetry.onRetry}
							testID={CONTROL.composerResume}
						/>
					</View>
					<IconButton
						accessibilityLabel={t("mobile.composer_input.dismiss_retry_prompt")}
						onPress={interruptedRetry.onDismiss}
						icon={({ color, size }) => (
							<X color={color} size={size} aria-hidden />
						)}
						testID={CONTROL.composerResumeDismiss}
					/>
				</View>
			) : null}

			{dictationWarning !== null ? (
				<View
					className="mb-1 flex-row items-start gap-2 rounded-sm border border-warning-border bg-warning-wash px-3 py-2"
					testID={SURFACE.composerDictationWarning}
				>
					<View className="mt-0.5 shrink-0" aria-hidden>
						<TriangleAlert size={14} color={warningInk} />
					</View>
					<Text
						{...composedDir}
						className="flex-1 text-body-sm text-warning"
						accessibilityRole={ROLE.alert}
						accessibilityLiveRegion="assertive"
					>
						{dictationWarning}
					</Text>
				</View>
			) : null}

			{longTranscript.visible && presentation.expanded ? (
				<View
					className="mb-1 rounded-sm border border-hairline bg-surface"
					testID={SURFACE.composerLongTranscriptCard}
				>
					<Pressable
						accessibilityRole={ROLE.button}
						accessibilityState={state({ expanded: !transcriptCollapsed })}
						accessibilityLabel={`${t(
							"mobile.composer_input.voice.long_transcript_summary",
							{ count: longTranscript.wordCount },
						)}, ${
							transcriptCollapsed
								? t("mobile.composer_input.voice.long_transcript_expand")
								: t("mobile.composer_input.voice.long_transcript_collapse")
						}`}
						onPress={toggleLongTranscript}
						className="px-3 py-2"
						style={{ minHeight: TOUCH_FLOOR, minWidth: TOUCH_FLOOR }}
						testID={CONTROL.composerLongTranscriptToggle}
					>
						<View className="flex-row flex-wrap items-center justify-between gap-2">
							<View
								className="min-w-0 flex-row items-center gap-2"
								style={{ flexGrow: 1, flexShrink: 1, flexBasis: 140 }}
							>
								<FileText size={14} color={attachInk} aria-hidden />
								<Text className="min-w-0 flex-1 text-meta font-medium text-ink">
									{t("mobile.composer_input.voice.long_transcript_summary", {
										count: longTranscript.wordCount,
									})}
								</Text>
							</View>
							<View
								className="shrink-0 flex-row items-center justify-end gap-1 px-2"
								style={{ minWidth: TOUCH_FLOOR }}
							>
								<Text className="text-meta font-medium text-accent">
									{transcriptCollapsed
										? t("mobile.composer_input.voice.long_transcript_expand")
										: t("mobile.composer_input.voice.long_transcript_collapse")}
								</Text>
								{transcriptCollapsed ? (
									<ChevronDown size={14} color={accentInk} aria-hidden />
								) : (
									<ChevronUp size={14} color={accentInk} aria-hidden />
								)}
							</View>
						</View>
						{transcriptCollapsed ? (
							<Text
								className="mt-1 text-body-sm text-ink-muted"
								numberOfLines={1}
							>
								{longTranscript.preview}
							</Text>
						) : null}
					</Pressable>
				</View>
			) : null}

			{notice !== null ? (
				<View className="pb-2 rounded-sm border border-success-border bg-success-wash px-3 py-2">
					<Text
						className="text-body-sm text-success"
						accessibilityLiveRegion="polite"
						testID={SURFACE.composerNotice}
					>
						{notice}
					</Text>
				</View>
			) : null}

			{/* U4: name why the primary is dead, whatever the reason — an unresolved
			    instruction or a session that has ended — so a disabled ↑ reads as
			    intentional rather than as a broken button. The sentence is the
			    projection's, and this is the only place it is rendered. */}
			{/* Not while the retained notice is up (D6): the reason then IS that
			    notice, and repeating it one line lower was the third copy of one
			    fact. It stays on the disabled Send as its hint (see the disc). */}
			{controls.disabledReason !== null &&
			presentation.expanded &&
			feedback.retainedText === null &&
			!suppressDisabledHint ? (
				<Text
					className="pb-1 text-meta text-ink-muted"
					testID={SURFACE.composerDisabledReason}
				>
					{controls.disabledReason}
				</Text>
			) : null}
			{/* The autocomplete tray (`$skill` or leading `/command`) sits LAST in
			    the extras, directly above the field it edits, and inside the card so
			    the composer's geometry budget already accounts for its height. */}
			{skills && skills.rows.length > 0 ? (
				<SkillTray
					rows={skills.rows}
					onPick={skills.onPick}
					onHold={skills.onHold}
					onRelease={skills.onRelease}
				/>
			) : null}
		</>
	);

	/* VISIBLE, not just announced (round 4 reviewer MAJOR): a queue the reader
	 *  cannot see is a queue they cannot trust. On the card the count rides the
	 *  host's activity line above the dock (visual audit D1/D5: it was a fourth,
	 *  sans-serif thing on a row of mono chips); this chip is what is left for
	 *  short landscape, whose compact strip has no activity line above it. It
	 *  opens More, which lists the count and — where the surface can open the
	 *  queue — the way in; it is never a disabled control. */
	const queuedLabel = t("mobile.chrome.composer.queued", {
		count: queuedCount,
	});
	/* `planned` is the card's form of the chip: RIGID, at the width the chip
	 *  plan charged for it. The compact strip's chip shrinks instead — it is the
	 *  only shrinker on that row. On the card the model already shrinks to a
	 *  floor, and a second floored shrinker after it is the yoga#2006 shape
	 *  that once threw the trailing controls off the row (`composer-layout.ts`). */
	const queuedChipFor = (bare: boolean, planned: { width: number } | null) =>
		queuedCount > 0 ? (
			<Pressable
				accessibilityRole={ROLE.button}
				accessibilityLabel={queuedLabel}
				onPress={() => setContextOpen(true)}
				/* Bounded width is the point (UX round 5, U2): an unconstrained
				 *  label at 200 % text pushed the dismiss control past the 390 pt
				 *  edge. The sentence stays on the accessibility label; the visible
				 *  text falls back to the bare count when the type is large. */
				style={{
					minWidth: TOUCH_FLOOR,
					/* The floor on BOTH axes, owned by the chip and not by the
					 *  strip: with only a width floor it shrank to its 17 pt line of
					 *  text (U-01, every S5 cell with a queue), a target the row's
					 *  44 pt height hid — and a shorter strip (the spec's 36 pt) must
					 *  never take the target down with it. */
					minHeight: TOUCH_FLOOR,
					maxWidth: planned === null ? 160 : planned.width,
					flexShrink: planned === null ? 1 : 0,
				}}
				className="items-center justify-center px-1"
				testID={SURFACE.queuedMessageChip}
			>
				<Text className="text-meta text-ink-dim" numberOfLines={1}>
					{bare ? String(queuedCount) : queuedLabel}
				</Text>
			</Pressable>
		) : null;
	// Home already shows each pending row. Keep its queue inside More even
	// in compact landscape, rather than shifting the toolbar on each save.
	const queuedChip = onOpenQueue
		? null
		: queuedChipFor(dictationLargeText, null);

	/* WHAT FITS ON THE CARD'S CONTROLS ROW (issue #325). The zone between
	 *  attach and the mic/send cluster holds the folder and run-settings ICONS
	 *  and the trailing slot; every member is a rigid touch-floor square, so no
	 *  member shrinks and yoga#2006 (a floored shrinker freezing the next one's
	 *  share, which clipped the chips to `loc` / `Claude` and threw More off the
	 *  row) has no shape to take. `composerControlsPlan` decides who fits from
	 *  the zone's width, which is `flex-1` between fixed siblings and so cannot
	 *  feed itself; what does not fit becomes a row in More. */
	const canClear = !!onClearDraft && (draft.length > 0 || images.length > 0);
	// The queue sheet's host always has a count row, including at zero.
	// This keeps More (and its neighbouring controls) in place across ACKs.
	const moreRows =
		!!onOpenQueue ||
		moreHasRows({
			context: !!contextLabel,
			cost: !!costLabel,
			queued: queuedCount,
			questions: questions !== null,
			identity: identityRow !== null,
			clear: canClear,
		});
	const queuedOnCard = queueOnCard && queuedCount > 0;
	const controlsPlan = composerControlsPlan({
		width: zoneWidth,
		touchFloor: TOUCH_FLOOR,
		gap: COMPOSER_META_GAP_PT,
		folder: folder !== null,
		dismiss: keyboardVisible || focused,
		moreRows,
		/* Large text shows the bare number in either form (UX round 5, U2), so
		 *  the sentence is charged at the number's width there. */
		queued: queuedOnCard
			? {
					label: queuedChipWidthEstimate(
						dictationLargeText
							? String(queuedCount).length
							: queuedLabel.length,
						effectiveScale,
						TOUCH_FLOOR,
					),
					count: queuedChipWidthEstimate(
						String(queuedCount).length,
						effectiveScale,
						TOUCH_FLOOR,
					),
				}
			: null,
	});
	/* Where each control is: on the card's row, or in More. Short landscape's
	 *  compact strip carries no zone at all, so there both live in More, which
	 *  that strip always shows (U3). */
	const onRow = restsAsCard
		? { folder: controlsPlan.folder, settings: controlsPlan.settings }
		: { folder: false, settings: false };
	/* The count on the card (review round 1, M1). Before this the chip mounted
	 *  only on the compact strip and the count otherwise rode the host's
	 *  activity line — which a tablet and a narrow short-landscape split do not
	 *  have, so a queued message was announced (More's name) and never shown. */
	const cardQueuedChip = controlsPlan.queued
		? queuedChipFor(
				dictationLargeText || controlsPlan.queued.form === "count",
				controlsPlan.queued,
			)
		: null;
	const runSettings = runSettingsControl(modelChip, effortChip ?? null);
	/* The pending word rides the control's spoken name, its spinner and (in More)
	 *  the summary value, so the state a sighted reader sees and the one a screen
	 *  reader hears are the same fact (design D1/D4). */
	const runSettingsSwitching = t(
		"mobile.chrome.composer.run_settings_switching",
	);
	const runSettingsLabel = runSettingsPending
		? `${runSettings.accessibilityLabel}, ${runSettingsSwitching}`
		: runSettings.accessibilityLabel;
	const runSettingsValue = (() => {
		const summary = runSettingsSummary(modelChip, effortChip ?? null);
		if (!runSettingsPending) return summary;
		return summary === null
			? runSettingsSwitching
			: `${summary} · ${runSettingsSwitching}`;
	})();
	const folderLabel =
		folder === null ? "" : folderControlLabel(folder.name, folder.source);
	const folderHint =
		folder === null
			? ""
			: folder.editable
				? t("mobile.chrome.composer.folder_hint")
				: t("mobile.chrome.composer.folder_hint_fixed");
	const moreLabel =
		queuedCount > 0
			? `${t("mobile.chrome.composer.more")}, ${t("mobile.chrome.composer.queued", { count: queuedCount })}`
			: t("mobile.chrome.composer.more");
	const controlZone = (
		<View
			className={COMPOSER_CHIP_ZONE}
			/* Never narrower than what it must always show: one square (More,
			 *  dismiss, or an icon) and, where the card carries it, the queued
			 *  count beside it — the plan's own floor. */
			style={{
				minWidth:
					TOUCH_FLOOR +
					(controlsPlan.queued
						? controlsPlan.queued.width + COMPOSER_META_GAP_PT
						: 0),
			}}
			testID={SURFACE.composerMeta}
			onLayout={(event) =>
				setZoneWidth(Math.floor(event.nativeEvent.layout.width))
			}
		>
			{/* Where, then with what: the folder leads, as the chips did (the
			 *  operator: "a separate dialog to handle directory vs model vs effort
			 *  selection"), and it is the first to move into More. */}
			{folder !== null && onRow.folder ? (
				<ComposerIconControl
					accessibilityLabel={folderLabel}
					accessibilityHint={folderHint}
					marked={folder.source === "chosen"}
					onPress={folder.onPress}
					icon={({ color, size }) => <Folder color={color} size={size} />}
					testID={folder.testID}
				/>
			) : null}
			{onRow.settings ? (
				<ComposerIconControl
					accessibilityLabel={runSettingsLabel}
					accessibilityHint={runSettings.accessibilityHint}
					disabled={runSettings.disabled}
					marked={runSettingsCustom}
					pending={runSettingsPending}
					onPress={onOpenRunSettings}
					icon={({ color, size }) => (
						<SlidersHorizontal color={color} size={size} />
					)}
					testID={CONTROL.composerModelChip}
				/>
			) : null}
			{/* ONE trailing slot, two occupants, and `ms-auto` so it holds the
			 *  zone's trailing edge. While the field has the keyboard the slot is
			 *  the way to put it down; otherwise it is More, shown only when More
			 *  has something to hold — its own rows, or a control that did not
			 *  fit. A sheet opened over a raised keyboard is the wrong order
			 *  anyway: More is one blur away. The queued count rides the same
			 *  slot, ahead of it. */}
			<View
				className={COMPOSER_CHIP_TRAILING}
				testID={SURFACE.composerStripTrailing}
			>
				{cardQueuedChip}
				{controlsPlan.trailing === "dismiss" ? (
					<IconButton
						accessibilityLabel={t("mobile.chrome.composer.dismiss_keyboard")}
						onPress={() => {
							inputRef.current?.blur();
							Keyboard.dismiss();
						}}
						icon={({ color, size }) => (
							<KeyboardIcon color={color} size={size} />
						)}
						testID={CONTROL.composerDismissKeyboard}
					/>
				) : controlsPlan.trailing === "more" ? (
					<IconButton
						accessibilityLabel={moreLabel}
						onPress={() => setContextOpen(true)}
						icon={({ color, size }) => (
							<MoreHorizontal color={color} size={size} />
						)}
						testID={CONTROL.composerContext}
					/>
				) : null}
			</View>
		</View>
	);

	/* Clear lives in More (the operator, 2026-12-18): a ✕ beside the field sat a
	 *  mis-tap from Send and cost a draft. The host's `onClearDraft` clears the
	 *  unsent editor only — never a retained instruction, an uncertainty row or
	 *  the queue (#206). Clearing puts the keyboard down, so the card is back at
	 *  its resting height in one press, and leaves a 5 s Undo INSIDE the now-empty
	 *  field (a global toast cannot carry an action, and an overlay outside the
	 *  dock gets no touches on Android), so nothing about the layout changes. */
	const clearDraftNow = () => {
		if (!onClearDraft) return;
		undoClearedDictatedRef.current = effectiveHasDictatedText;
		setUndoClear(onRestoreDraft ? { text: draft, images } : null);
		onClearDraft();
		inputRef.current?.blur();
		Keyboard.dismiss();
		setFocused(false);
	};
	const undoClearNow = () => {
		if (!undoClear || !onRestoreDraft) return;
		if (undoClearedDictatedRef.current) setDictatedInDraft(true);
		undoClearedDictatedRef.current = false;
		onRestoreDraft(undoClear.text, undoClear.images);
		setUndoClear(null);
		AccessibilityInfo.announceForAccessibility(
			t("mobile.composer_input.draft_restored"),
		);
	};
	/* The Undo ends with anything that moves on: typing or an attachment (the
	 *  draft is no longer the empty field it sat in), focus, or its 5 s. */
	const undoShowing =
		undoClear !== null && draft.length === 0 && images.length === 0 && !focused;
	useEffect(() => {
		if (undoClear === null) return;
		if (!undoShowing) {
			setUndoClear(null);
			return;
		}
		const timer = setTimeout(() => setUndoClear(null), CLEAR_UNDO_MS);
		return () => clearTimeout(timer);
	}, [undoClear, undoShowing]);
	useEffect(() => {
		if (undoShowing)
			AccessibilityInfo.announceForAccessibility(
				t("mobile.composer_input.draft_cleared"),
			);
	}, [undoShowing]);
	const clearUndo = undoShowing ? (
		<View
			pointerEvents="box-none"
			style={{
				position: "absolute",
				top: 0,
				bottom: 0,
				start: 0,
				end: 0,
				flexDirection: "row",
				alignItems: "center",
				gap: 8,
			}}
		>
			<Text className="text-body text-ink-muted" numberOfLines={1}>
				{t("mobile.composer_input.draft_cleared")}
			</Text>
			<Pressable
				accessibilityRole={ROLE.button}
				accessibilityLabel={t("mobile.composer_input.undo_clear")}
				hitSlop={8}
				style={{ minHeight: TOUCH_FLOOR, justifyContent: "center" }}
				onPress={undoClearNow}
				testID={CONTROL.composerClearUndo}
			>
				<Text className="text-body font-medium text-accent">
					{t("mobile.composer_input.undo_clear")}
				</Text>
			</Pressable>
		</View>
	) : null;

	/* U3: short landscape used to collapse the strip to zero height, which took
	 *  the queued count and the only context route with it. The compact row keeps
	 *  exactly what the record requires in that state — the queue's presence and
	 *  the way into More — and drops the model/effort chips to More's own list,
	 *  because a 44 pt row cannot hold them at 200 % text. */
	const compactReceipt = (
		<View
			className={COMPOSER_META_ROW}
			testID={SURFACE.composerMeta}
			onLayout={(event) => {
				setReceiptHeight(Math.ceil(event.nativeEvent.layout.height));
				setMetaWidth(Math.ceil(event.nativeEvent.layout.width));
			}}
		>
			{queuedChip}
			<IconButton
				accessibilityLabel={moreLabel}
				onPress={() => setContextOpen(true)}
				icon={({ color, size }) => <MoreHorizontal color={color} size={size} />}
				testID={CONTROL.composerContext}
			/>
		</View>
	);

	/* ---- row 2: the controls ---------------------------------------------
	 *  `[attach] [mic] … [stop] [send]`, one 44 pt line. A control here no longer
	 *  costs the field its width — the field is its own row above — which was the
	 *  only reason the mic had been exiled to the meta line (design round 1,
	 *  D1/D2 of the earlier composer). */
	/* Hidden while RECORDING: the recording row's ✓ is the one finish control and
	 *  its ✕ the one discard, so a third control (■ "Stop and transcribe") doing
	 *  exactly what ✓ does read as a different action (design D2 / UX U4). It
	 *  returns, dimmed, while transcribing so the slot does not blink twice. */
	const mic =
		voice === null ||
		voice.phase === "recording" ||
		voice.phase === "paused" ? null : voice.micVisible ? (
			/* The voice mic: the relay says voice input can run here AND this build
			 * can record (`voice.micVisible`). */
			<IconButton
				accessibilityLabel={micLabel(voice.phase)}
				accessibilityHint={MIC_HINT[voice.phase]}
				disabled={voice.phase === "transcribing"}
				onPress={pressMic}
				icon={({ color, size }) => <Mic color={color} size={size} />}
				testID={CONTROL.composerMic}
			/>
		) : voice.micSetup ? (
			/* The SET-UP mic: the computer answered that it has no speech-to-text.
			 * Shown (not hidden) so the reader learns the fix lives on the computer —
			 * a press puts that sentence on the status row and records nothing. The
			 * glyph is the same Mic: a struck-through mic reads as "muted", which is
			 * a different (and wrong) state. */
			<IconButton
				accessibilityLabel={t("mobile.composer_input.voice.mic_setup")}
				accessibilityHint={t("mobile.composer_input.voice.mic_setup_hint")}
				onPress={pressMic}
				icon={({ color, size }) => <Mic color={color} size={size} />}
				testID={CONTROL.composerMic}
			/>
		) : null;
	/* The clipboard-image offer (TestFlight 578: "I can't paste images into the
	 *  composer"). A native field never hands a pasted image to JS, so while the
	 *  reader is composing and the clipboard holds one, this chip offers it. It
	 *  runs `onAttach("paste", "offer")` — the attach sheet's own Paste read — so
	 *  the iOS paste prompt, a denial (`pasteNothingLine`), a failed read and the strip are one
	 *  path. It lives on the controls row, which only paints while the field is
	 *  focused (the expanded card), so it appears without moving the composer. */
	/* ICON-ONLY, like the paperclip beside it (TestFlight 836: the worded
	 *  "Paste image" chip took ~100 pt of the controls row, and the model chip,
	 *  the row's one elastic chip, was squeezed to its 44 pt floor and read
	 *  "Cl…"). The clipboard glyph is the attach sheet's own Paste glyph, and
	 *  the words stay the control's accessible name and hint. */
	const pasteChip =
		!textOnly && pasteOffer.visible && onAttach ? (
			<IconButton
				accessibilityLabel={t("mobile.composer_input.paste.image")}
				accessibilityHint={t("mobile.composer_input.paste.image_hint")}
				icon={({ size }) => (
					<ClipboardPaste size={size} color={attachInk} aria-hidden />
				)}
				size={ATTACH_GLYPH_PT}
				disabled={attaching}
				onPress={() => {
					/* `"offer"`: an empty answer to THIS press is the iOS denial, not an
					 *  empty clipboard, and is said as such (`pasteNothingLine`, U3). */
					onAttach("paste", "offer");
				}}
				testID={CONTROL.composerPasteImage}
			/>
		) : null;
	/* Web only: a native press on Attach proves the pick in flight is not on
	 *  screen, and recovers it (`attachLocksWhilePicking`). */
	const attachLocked = attaching && attachLocksWhilePicking(Platform.OS);
	const attach = textOnly ? null : (
		<Pressable
			style={{ minWidth: TOUCH_FLOOR, minHeight: TOUCH_FLOOR }}
			className="items-center justify-center"
			accessibilityRole={ROLE.button}
			accessibilityLabel="Attach an image"
			accessibilityState={state({ busy: attaching, disabled: attachLocked })}
			disabled={attachLocked}
			/* Explicit reopen is the only re-admission point for a fresh choice;
			 *  a stale latch from the previous open must not survive it. */
			onPress={() => {
				onAttachOpen?.();
				attachmentHandoff.cancel();
				setAttachSheetOpen(true);
			}}
			testID={CONTROL.composerAttach}
		>
			<View className={COMPOSER_DISC}>
				{/* A 20 pt paperclip, the relay's glyph (D-H5): the "＋" text glyph it
				 *  replaces read weak beside a 44 pt send disc. The label a reader hears
				 *  is the button's own ("Attach an image"). */}
				<Paperclip size={ATTACH_GLYPH_PT} color={attachInk} aria-hidden />
			</View>
		</Pressable>
	);
	const stopButton = controls.stopVisible ? (
		<Pressable
			accessibilityRole={ROLE.button}
			accessibilityLabel={
				stopAccessibilityLabel ?? t("mobile.session.composer.stop_turn_label")
			}
			accessibilityState={state({ busy: stopping, disabled: stopInert })}
			disabled={stopInert}
			style={{ minWidth: TOUCH_FLOOR, minHeight: TOUCH_FLOOR }}
			onPress={() => {
				if (!stopInert) onStop();
			}}
			testID={controlTestIDs?.stop ?? CONTROL.composerStop}
		>
			{/* A 44 pt `danger-wash` DISC one `gap-1` step from send (D-S5, the
			 *  relay's stop): 4 pt disc to disc on iOS, 8 pt on the 48 pt floor
			 *  where each 44 pt disc is centred in its 48 pt target (U-42).
			 *  the bare "■" glyph floated ~30 pt from send and read as decoration.
			 *  The wash is quiet enough not to compete with the accent send disc. */}
			<View
				className={cx(COMPOSER_DISC, "bg-danger-wash")}
				style={{ opacity: stopping || stopInert ? 0.6 : 1 }}
			>
				<Square size={14} color={dangerInk} fill={dangerInk} aria-hidden />
			</View>
		</Pressable>
	) : null;
	/* The width is PINNED, whatever the label: a control that grows when it
			    morphs moves everything after it, which on a phone means it moves under
			    the thumb about to press it. */
	const sendButton = (
		<Pressable
			accessibilityRole={ROLE.button}
			accessibilityLabel={
				replyMode === "field"
					? t("mobile.inline_reply.review")
					: controls.primary.accessibilityLabel
			}
			/* Why the primary is dead, on the control itself: the visible
			 *  sentence yields to the retained notice (D6), and a screen reader
			 *  landing on a disabled Send should still hear the reason. */
			accessibilityHint={
				controls.primary.disabled
					? (controls.disabledReason ?? undefined)
					: undefined
			}
			style={{ minWidth: TOUCH_FLOOR, minHeight: TOUCH_FLOOR }}
			accessibilityState={state({
				disabled: controls.primary.disabled,
				busy: controls.sending && !controls.arm,
			})}
			disabled={controls.primary.disabled}
			onPress={onSend}
			testID={controlTestIDs?.send ?? CONTROL.composerSend}
		>
			<View
				className={cx(
					COMPOSER_DISC,
					/* The ring is a second, non-colour cue against the sunken disabled
					 * disc; a border is inside the 44 pt box, so the disc does not grow. */
					controls.armed
						? "border-[1.5px] border-accent bg-accent-wash"
						: controls.primary.disabled
							? "bg-sunken"
							: "bg-accent",
				)}
			>
				{/* The disabled ink is the kit's own constant, not a local choice: this
				    control is the only one in the app that hand-rolls the primary's
				    disabled treatment instead of going through `Button`, and it was the
				    one place still painting a disabled label in `ink-disabled` — 2.42:1 on
				    `sunken` in light, 2.50:1 in dark. WCAG exempts that (SC 1.4.3, an
				    inactive control), so this was not a conformance failure but the kit's
				    own stricter rule being missed: a label NAMES the action, so
				    `CONTROL_DISABLED_INK` is `ink-dim` and `variants.test.ts` pins it. That
				    is 5.02:1 light, 6.59:1 dark. */}
				{/* Android's fallback ↑ can be just a hairline. Use the toolbar's
				 * stroke and size, but keep the visible in-flight ellipsis. */}
				{replyMode === "field" ? (
					<Check size={ATTACH_GLYPH_PT} color={sendInk} aria-hidden />
				) : Platform.OS === "android" && !controls.sending ? (
					<ArrowUp
						size={ATTACH_GLYPH_PT}
						color={sendInk}
						pointerEvents="none"
						aria-hidden
					/>
				) : (
					<Text
						className={cx(
							"text-body-sm font-medium",
							controls.armed
								? "text-accent"
								: controls.primary.disabled
									? CONTROL_DISABLED_INK
									: "text-on-accent",
						)}
					>
						{controls.primary.label}
					</Text>
				)}
			</View>
		</Pressable>
	);
	const actionCluster = (
		<View className={COMPOSER_ACTION_CLUSTER}>
			{stopButton}
			{sendButton}
		</View>
	);
	/* ↑ (send now): the primary's own disc, in the primary's own slot, while a take
	 *  records. It is dim until the dock could send (`controls.sendReady`) and for
	 *  an owner that sends nothing on its own (`canFinishAndSend`). */
	const sendNowEnabled =
		voice !== null &&
		voice.canFinishAndSend &&
		controls.sendReady &&
		voice.phase !== "starting";
	const sendNowButton =
		voice === null ? null : (
			<Pressable
				accessibilityRole={ROLE.button}
				accessibilityLabel={t("mobile.composer_input.voice.send_now")}
				accessibilityState={state({ disabled: !sendNowEnabled })}
				disabled={!sendNowEnabled}
				style={{ minWidth: TOUCH_FLOOR, minHeight: TOUCH_FLOOR }}
				onPress={voice.finishAndSend}
				testID={CONTROL.composerDictationSendNow}
			>
				<View
					className={cx(
						COMPOSER_DISC,
						sendNowEnabled ? "bg-accent" : "bg-sunken",
					)}
				>
					<ArrowUp
						size={ATTACH_GLYPH_PT}
						color={sendNowEnabled ? sendInkOn : sendInkDim}
						aria-hidden
					/>
				</View>
			</Pressable>
		);
	/* After ↑: the same disc, accent and not pressable, while the words are turned
	 *  into text; the message leaves the moment they land. */
	const sendingNowButton = (
		<View
			className={cx(COMPOSER_DISC, "bg-accent")}
			style={{ minWidth: TOUCH_FLOOR, minHeight: TOUCH_FLOOR }}
			accessible
			accessibilityRole={ROLE.button}
			accessibilityLabel={t("mobile.composer_input.voice.sending")}
			accessibilityState={state({ disabled: true, busy: true })}
			testID={CONTROL.composerDictationSendNow}
		>
			<ActivityIndicator size="small" color={sendInkOn} />
		</View>
	);
	/* Where every control sits, from ONE rule for both sizes (`composerSlots`):
	 *  counted from the far edge, Send/Stop/↑ is slot 0, the mic (✓ while a take
	 *  records) slot 1, and the agent's Stop slot 2 beside a draft that steers. */
	const slots = composerSlots({
		size: shrunkPill ? "pill" : "card",
		phase: dictationInPlace && voice !== null ? voice.phase : "idle",
		intent: voice?.intent ?? "edit",
		micShown,
		running: controls.stopVisible,
		hasContent: draft.trim() !== "" || images.length > 0,
	});
	const attachSlot = slots.start === "discard" ? dictationDiscard : attach;
	const farNode =
		slots.far === "stop"
			? stopButton
			: slots.far === "sendNow"
				? sendNowButton
				: slots.far === "busy"
					? sendingNowButton
					: sendButton;
	const micNode =
		slots.mic === "finish" || slots.mic === "wait"
			? dictationFinish
			: slots.mic === "mic"
				? mic
				: null;
	/* ONE cluster in both sizes: the same children, the same gap, and (with the
	 *  pill's 8 pt side padding against the card's 12) the same distance from the
	 *  dock's edge, so the mic does not move when the dock changes size. */
	const endCluster = (
		<View className={COMPOSER_ACTION_CLUSTER}>
			{slots.stop === "stop" ? stopButton : null}
			{micNode}
			{farNode}
		</View>
	);
	const hiddenLine =
		voice !== null &&
		!dictationInPlace &&
		!(rowIsLive(voice.phase) || voice.outcomeVisible) &&
		dictationWarning === null
			? dictationStatusHidden
			: null;

	/* In flow between field and toolbar, never covering the draft. Only the
	 * live status moves above the controls at large text, leaving all the
	 * remaining width for the waveform and a stable, single-line clock. */
	const dictationRow =
		voice !== null &&
		micShown &&
		!dictationInPlace &&
		(rowIsLive(voice.phase) ||
			(voice.outcomeVisible && dictationWarning === null)) ? (
			<View
				className={
					dictationLargeText || silenceSavedLine !== null
						? "flex-col items-stretch justify-center gap-1"
						: "flex-row items-center gap-2"
				}
				style={{
					minHeight: dictationRowBox(effectiveScale),
					marginBottom: DICTATION_ROW_MARGIN_PX,
				}}
				testID={SURFACE.composerDictationBar}
			>
				{dictationLargeText ? (
					<>
						{dictationStatus}
						{dictationLive ? (
							<View className="flex-row items-center gap-2">
								{dictationControls}
							</View>
						) : null}
					</>
				) : dictationLive ? (
					<View className="min-w-0 flex-1 flex-row items-center gap-2">
						{dictationControls}
					</View>
				) : (
					dictationStatus
				)}
				{silenceSavedLine !== null ? (
					<Text
						className="text-meta text-ink-dim"
						testID={SURFACE.composerDictationSilenceSaved}
					>
						{silenceSavedLine}
					</Text>
				) : null}
			</View>
		) : null;

	/* One attach sheet instance, rendered once by the shell: the dock's two rows
	 *  are layout, so the sheet must not be mounted twice. */
	const attachSheet = !onAttach ? null : (
		<AttachSheet
			visible={attachSheetOpen}
			onClose={() => setAttachSheetOpen(false)}
			onDismiss={attachmentHandoff.dismissed}
			onHidden={attachmentHandoff.hidden}
			/* Title case, like the Model and Effort sheets (#248; visual audit D14). */
			title={t("mobile.session.sheet_title.attach")}
			onChoose={(source) => {
				/* Closed first: the picker opens over a dismissed sheet, never
				 *  under one — a system picker presented from behind a modal is
				 *  how a cancel lands back on a sheet nobody reopened. The sheet
				 *  marks this close as a hand-off (no iOS exit animation). */
				setAttachSheetOpen(false);
				// The handoff waits for native dismissal; state alone is not that acknowledgement.
				attachmentHandoff.choose(() => onAttach(source), Platform.OS);
			}}
		/>
	);

	const main = (
		<>
			{dictationStacked && shrunkPill ? dictationLiveStrip : null}
			{/* TWO ROWS IN FLOW, never pinned over each other (round 4, U1/U2/U3).
			 *  A collapsed dock is ONE row — attach · field · trailing — and an
			 *  expanded dock is the field's row plus the controls row, as normal
			 *  siblings. The overlay this replaces put an absolutely positioned
			 *  controls layer across the whole band: it painted a 44 pt dead strip
			 *  under the field, and it swallowed every tap on the field, so the
			 *  reader could not even reach the keyboard. In flow, the field is the
			 *  frontmost thing in its own row and a tap lands on it. */}
			<View
				className={`flex-row ${composerFieldRowAlign(presentation.expanded)}`}
				/* At rest the row is `composerRestRow` (48, H5): the on-scale 4 pt
				 *  padding is balanced against it, so the pill stays 56, and the
				 *  row is CENTRED so iOS's 44 pt children split the slack 2/2
				 *  (R1). Open, the field's row is the 44 pt ruler of the 112 sum,
				 *  except when the Long Transcript Card collapses the field row
				 *  to 0 so no 44 pt blank void sits under the card (D4). */
				style={{
					minHeight: transcriptCollapsed
						? 0
						: presentation.expanded
							? COMPOSER_FIELD_BOX
							: shrunkPill
								? composerPillRow(TOUCH_FLOOR, effectiveScale)
								: composerRestRow(TOUCH_FLOOR),
				}}
			>
				{presentation.expanded ? null : attachSlot}
				<View
					className="min-w-0 flex-1"
					/* While the pill stands the wrapper takes the row's full height (the
					 *  field is one line, centred in it) so the tap catcher below covers
					 *  the whole target, not just the 24 pt line. Same element in both
					 *  states: only its style changes, so the field never remounts. */
					style={
						shrunkPill
							? {
									/* A take in place draws its own middle; the field stays
									 *  mounted, only out of the layout. */
									...(dictationInPlace ? { display: "none" as const } : null),
									alignSelf: "stretch",
									justifyContent: "center",
									/* The room the "…" cue takes, so the first line wraps short of
									 *  it instead of running under it. Only while the cue stands:
									 *  a pill's draft cannot change without the card opening. */
									...(pillCue
										? {
												paddingEnd: Math.ceil(
													PILL_ELLIPSIS_CUE_PT * effectiveScale,
												),
											}
										: null),
								}
							: transcriptCollapsed
								? { display: "none" as const }
								: undefined
					}
				>
					{/* Behind the field, never in front of a tap. */}
					<Animated.View
						aria-hidden
						style={[
							{
								pointerEvents: "none",
								position: "absolute",
								top: 0,
								bottom: 0,
								start: 0,
								end: 0,
								borderRadius: 8,
								backgroundColor: washFill,
							},
							landedWash,
						]}
					/>
					<Textarea
						label="Message"
						hideLabel
						integrated
						value={draft}
						onChangeText={onDraftChange}
						/* One placeholder in every state. An ENDED session used to say
						 * "Send to reopen in your home folder…" here; the operator asked
						 * for the standard one (TestFlight feedback, 2026-11-11). The ended
						 * state is the header's status word and its sheet's job, and a
						 * send still reopens the session. */
						placeholder={composerFieldPlaceholder(
							restingPlaceholder,
							undoShowing,
						)}
						/* Eight body lines when the screen has them (TestFlight 836: the
						 * old six-on-a-22-pt-ruler showed ~4); `maxHeightPx` below holds
						 * it under the header/keyboard budget. */
						maxLines={
							compactSingle || shrunkPill ? 1 : COMPOSER_FIELD_MAX_LINES
						}
						/* The pill clips the field to exactly ONE line (review R3/W3): a
						 *  box taller than the line showed the top of line two in its own
						 *  padding, and a cap under the line cut the glyphs at 200 %. */
						singleLine={shrunkPill}
						/* The field's own box is the dock's ruler: the 48 pt resting row
						 * and 44 pt in both open rows, so 56 = 4 + 48 + 4 and
						 * 112 = 12 + 44 + 4 + 44 + 8 hold
						 * whatever the platform adds around the text box (a web
						 * `<textarea>` measured 48 before `border-box`). Past the
						 * budget the field scrolls itself and the dock stops growing. */
						maxHeightPx={fieldMaxHeight ?? undefined}
						/* One line of placeholder, always (§2.5 D1): the field's resting height
						 * must not grow with a wrapped placeholder, or the last transcript row is
						 * pushed past the scroller at 200 % text (design round 1, D1/D2). */
						placeholderMaxLines={1}
						// A web submit shares the footer's availability and in-flight latch.
						// Native's honestly labelled Return key stays newline-only.
						onSubmitEditing={() => {
							if (canSendRef.current) sendRef.current();
						}}
						fieldRef={inputRef}
						/* Keep the native paste wrapper mounted through a reply switch;
						 * removing it also replaces the IME's TextInput. */
						onPasteImages={replyMode ? () => {} : onPasteImages}
						onFocus={() => {
							setFocused(true);
							skills?.onFocus();
						}}
						onBlur={() => {
							setFocused(false);
							setRestoreCaretAt(null);
							skills?.onBlur();
						}}
						onSelectionChange={skills?.onSelectionChange}
						selection={skills?.selection}
						/* The pill holds the caret at the start, a tap that opens the card
						 *  puts it at the end (`fieldSelectionOverride`, review R3). Spread
						 *  AFTER the skills pass-through so that stays the field's default;
						 *  the override is released by the report that confirms it. */
						{...(selectionOverride === null
							? null
							: {
									selection: selectionOverride,
									onSelectionChange: releaseRestoredCaret,
								})}
						testID={CONTROL.composerInput}
					/>
					{/* THE PILL'S CUES (design D1/D5). Both are painted OVER the one field
					 *  and touch nothing of it: not its value (a native input shows its
					 *  placeholder only for an empty one, and the draft is never
					 *  normalised), not its mount. `pointerEvents: "none"` (a style:
					 *  react-native-web warns on the prop) so a tap goes to
					 *  the catcher below, `aria-hidden` because the field already carries
					 *  the draft and the "…" is a typographic glyph, not copy. */}
					{pillCue ? (
						<View
							aria-hidden
							style={{
								pointerEvents: "none",
								position: "absolute",
								top: 0,
								bottom: 0,
								end: 0,
								/* The glyph sits at the LEADING edge of its reserve, beside the
								 *  line it cuts off, not at the far end beside Send (D2-1). The
								 *  box is as wide as the room the field keeps clear, so the
								 *  glyph can never reach past it. */
								width: Math.ceil(PILL_ELLIPSIS_CUE_PT * effectiveScale),
								alignItems: "flex-start",
								justifyContent: "center",
							}}
						>
							<Text className="text-body text-ink-dim" numberOfLines={1}>
								{"\u2026"}
							</Text>
						</View>
					) : null}
					{pillBlank && !undoShowing ? (
						<View
							aria-hidden
							style={{
								pointerEvents: "none",
								position: "absolute",
								top: 0,
								bottom: 0,
								start: 0,
								end: 0,
								justifyContent: "center",
							}}
						>
							{/* The field's own placeholder colour and line, so a blank draft
							 *  reads as the resting field. */}
							<Text className="text-body text-ink-muted" numberOfLines={1}>
								{restingPlaceholder}
							</Text>
						</View>
					) : null}
					{/* THE PILL'S TAP TARGET. The field is clipped to one line (24 pt at
					 *  100 %), which is under the 44 pt floor, so a catcher covers the
					 *  whole field row while the pill stands: a tap focuses the field
					 *  (the card opens, the keyboard comes up) with the caret at the
					 *  END of the draft. It is a sibling AFTER the one Textarea, so the
					 *  field stays mounted across card and pill. Compaction is off for
					 *  a screen reader, so this never stands in front of one. Its edges are
					 *  logical (`start`/`end`): it is a full-bleed cover, not an anchor, so it
					 *  spans the field row in either direction. */}
					{shrunkPill ? (
						<Pressable
							accessible={false}
							focusable={false}
							style={{
								position: "absolute",
								top: 0,
								bottom: 0,
								start: 0,
								end: 0,
							}}
							onPress={() => {
								setRestoreCaretAt(draft.length);
								inputRef.current?.focus();
							}}
							testID={CONTROL.composerPillField}
						/>
					) : null}
					{/* AFTER the catcher, so in the pill the Undo is the frontmost thing
					 *  and a tap on it is Undo, not "focus the field" (which would end it). */}
					{clearUndo}
				</View>
				{shrunkPill && dictationInPlace ? dictationMiddle : null}
				{presentation.expanded ? null : shrunkPill ? (
					endCluster
				) : (
					<View className="flex-row items-center">{mic ?? actionCluster}</View>
				)}
			</View>
			{dictationRow}
			{hiddenLine}
			{dictationStacked && !shrunkPill && presentation.expanded
				? dictationLiveStrip
				: null}
			{presentation.expanded ? (
				<View
					className={COMPOSER_CONTROLS_ROW}
					style={{ marginTop: COMPOSER_CONTROLS_GAP }}
					testID={SURFACE.composerControls}
				>
					{attachSlot}
					{restsAsCard ? (
						<>
							{/* The paste offer leads the zone while it is up (it only exists
							 *  with the field focused). The zone keeps its floor beside
							 *  it, so the keyboard-dismiss in its trailing slot is never
							 *  the thing the offer pushes off the row; the chips yield by
							 *  plan, as they do for any narrow zone. */}
							{dictationInPlace ? null : pasteChip}
							{dictationInPlace ? dictationMiddle : controlZone}
							{endCluster}
						</>
					) : (
						<>
							{trailing === "actions" ? mic : null}
							{pasteChip}
							{/* Landscape has exactly ONE context affordance, and it is the
							 *  one in the compact strip: a second More on this row was the
							 *  same action twice in one 44 pt line (design round 6, D2). */}
							{trailing === "actions" ? (
								actionCluster
							) : (
								<View className={COMPOSER_ACTION_CLUSTER}>{mic}</View>
							)}
						</>
					)}
					{compactSingle && keyboardVisible ? (
						<IconButton
							accessibilityLabel={t("mobile.chrome.composer.dismiss_keyboard")}
							onPress={() => {
								inputRef.current?.blur();
								Keyboard.dismiss();
							}}
							icon={({ color, size }) => (
								<KeyboardIcon color={color} size={size} />
							)}
							testID={CONTROL.composerCompactDismiss}
						/>
					) : null}
				</View>
			) : null}
			{/* The receipt anchor `08-connection-loss-recovery` asserts after a send
			    across a reconnect: it is the composer's own "the instruction left" mark. */}
			<View testID={SURFACE.composerReceipt} aria-hidden />
		</>
	);

	/* The dock is measured as one unit — the context strip plus the shell — and
	 * NOT its clearance: the 8 pt gap is the dock's own margin (`dockMotion`) and
	 * the safe-area inset is the carrier's padding below, both outside the box
	 * `onMeasure` reads, so a host that reserves the footprint adds them itself.
	 * The fill is solid unless `glass` (design spec §12): see the shell's fill
	 * layer below. */
	const dock = (
		<Animated.View
			ref={rootRef}
			style={dockMotion}
			onLayout={(event) => {
				onLayout?.(event);
				/* The dock's own width, for the short-landscape fit: the strip that
				 *  used to report it is gone from the card, and the dock is the same
				 *  width the strip was (the window less the 12 pt side margins). */
				setMetaWidth(Math.ceil(event.nativeEvent.layout.width));
				publishBox();
			}}
			testID={testID}
		>
			{compactSingle ? compactReceipt : null}
			{crest}
			<Animated.View
				style={[
					{
						backgroundColor: glass ? "transparent" : elevated,
						/* The record's paddings, interpolated with the same progress
						 * value as the shape: 4/4 at rest (4 + 48 + 4 = 56, H5) and 12/8
						 * expanded (12 + 44 + 4 + 44 + 8 = 112). `composerPaintedHeight`
						 * is the one place those sums are written down. */
						...shellBox,
						/* The box travels between two measured ends, so for part of
						 *  the morph it is shorter than the content it holds. Clipping
						 *  there is the card's own edge; spilling painted controls
						 *  outside the card, which is what the design round saw. */
						overflow: "hidden",
						/* The pill sits 16 pt in from the screen and the card 12, so the pill
						 * takes 4 pt less padding: the mic, and ✕ and ✓ with it, are then the
						 * same 24 pt from the edge in both sizes and never shift when the
						 * dock changes size. */
						paddingHorizontal: shrunkPill ? 8 : 12,
						/* The 4 pt above the shell separated it from the chip strip;
						 *  with no strip above the card there is nothing to separate. */
						marginTop: 0,
					},
					shellMotion,
				]}
			>
				{/* THE GLASS FILL (design spec §12), routed through `ChromeSurface`
				 *  like every other glass in the app. With glass on, the shell above
				 *  paints NO colour (`transparent`) — a fill there would cover the
				 *  material; solid keeps its `elevated` exactly as before. An absolutely positioned layer,
				 *  painted first, rather than the shell itself: the shell's height and
				 *  radius are ANIMATED (reanimated styles), which `ChromeSurface`'s
				 *  static radii props cannot carry, so the shell keeps its geometry and
				 *  its `overflow: hidden` clips this layer to the live shape — which
				 *  holds only while the layer's radius never exceeds the clip's, hence
				 *  `COMPOSER_GLASS_LAYER_RADIUS` rather than the target radius (R2). An
				 *  absolute child adds nothing to layout, so a glass frame and the
				 *  solid frame have a zero box diff; `pointerEvents="none"` because a
				 *  layer across this band must never take the field's taps (round 4,
				 *  U1/U2/U3). Solid draws no layer: the fallback is unchanged. */}
				{glass ? (
					<View
						pointerEvents="none"
						style={{
							position: "absolute",
							top: 0,
							bottom: 0,
							start: 0,
							end: 0,
						}}
					>
						<ChromeSurface
							glass
							radii={{
								top: COMPOSER_GLASS_LAYER_RADIUS,
								bottom: COMPOSER_GLASS_LAYER_RADIUS,
							}}
							style={{ flex: 1 }}
						>
							{null}
						</ChromeSurface>
					</View>
				) : null}
				<View onLayout={measureContent}>
					{/* THE EXTRAS' CONTENT WIDTH MUST NOT DEPEND ON WHETHER THEY OVERFLOW
					    (QA #211 round 4 Q6). In a browser that paints classic scrollbars
					    the bar takes ~15 px of layout width, and it shows only while the
					    content is taller than the cap. The notice then wrapped to one
					    more line (+41 px at 200 %), `extrasHeight` grew, the cap grew to
					    hold it, the bar left, the line came back — and for that frame
					    the box was a line short of its cap, so it reported "not capped",
					    the host limit let go and the composer regrew past the window:
					    539 / 498 / 554 px in rotation at 390x844 with no input. That is
					    #206's rule broken by a new path: the measured input (content
					    height) depended on the output (capped -> scrollbar -> width).
					    Two halves, both needed. The web scroller paints no layout
					    scrollbar (`showsVerticalScrollIndicator={false}` is
					    react-native-web's `scrollbar-width: none`, as the attachment
					    strip already does); it still scrolls, and the cut row at its
					    edge is the cue, as on every touch browser. And the content is
					    laid out at the content block's width, measured OUTSIDE the
					    scroller, for an engine that ignores that property. Native keeps
					    its overlay indicator, which never took width. */}
					<ScrollView
						ref={extrasScrollRef}
						style={{ flexGrow: 0, flexShrink: 0, maxHeight: extrasMaxHeight }}
						showsVerticalScrollIndicator={Platform.OS !== "web"}
						scrollEnabled={extrasMaxHeight !== undefined}
						onContentSizeChange={(_width, height) => {
							setExtrasHeight(Math.round(height));
							if (revealOnGrowth.current) {
								revealOnGrowth.current = false;
								extrasScrollRef.current?.scrollToEnd({ animated: false });
							}
						}}
						nestedScrollEnabled
						keyboardShouldPersistTaps="handled"
					>
						<View
							style={contentWidth > 0 ? { width: contentWidth } : undefined}
						>
							{extras}
						</View>
					</ScrollView>
					{main}
				</View>
				{/* THE SHELL'S FOCUS EDGE (D8: transparent at rest, so the fill is the
				 *  card's only separation). Still drawn as an absolutely positioned child rather than a
				 *  `borderWidth` on the shell. The shell's height is a border box, so a border
				 *  there takes 1 pt off each edge of the interior: the 44 pt field paints 42,
				 *  under the touch floor, and every measured seed lands 2 pt short of its end
				 *  (54/110, 54/118 on the 48 floor). The RADII do not follow it down — that is
				 *  the part an earlier draft of this comment got wrong: `baseHeight` is
				 *  `max(seededBase, measured)` and `seededBase` comes from the same pure
				 *  `composerPaintedHeight`, so a short measured seed loses to the 56 floor
				 *  and the pill stays R28. Nothing in the suite renders a box either — the
				 *  pins are arithmetic on constants — so this is a construction, not a
				 *  measured guard: an absolute child contributes nothing to layout, so the
				 *  shape, the hit targets and the 12pt text inset are unchanged and only the
				 *  edge is new.
				 *
				 *  `pointerEvents="none"` is a correctness requirement, not styling: an
				 *  earlier absolutely positioned layer across this band swallowed every tap
				 *  on the field (round 4, U1/U2/U3), so the one thing this child must never
				 *  be is a hit target. It paints last, so the edge stays visible over the
				 *  content it bounds. */}
				<Animated.View
					pointerEvents="none"
					testID={CONTROL.composerShellRing}
					style={[
						{
							position: "absolute",
							top: 0,
							bottom: 0,
							/* Logical, like every other inset in this file: the ring covers
							 *  the shell's box, so `start`/`end` are `left`/`right` in LTR and
							 *  the mirrored pair under RTL, with no asymmetric rule to keep. */
							start: 0,
							end: 0,
							borderWidth: 1,
							borderColor: focused ? borderControl : "transparent",
						},
						ringMotion,
					]}
				/>
			</Animated.View>
			{attachSheet}
			<Sheet
				visible={contextOpen}
				onClose={() => setContextOpen(false)}
				title={t("mobile.chrome.composer.more")}
				testID={CONTROL.composerContextSheet}
			>
				{identityRow ? (
					<ContextRow
						label={
							identityRow.label ?? t("mobile.chrome.composer.row_identity")
						}
						value={identityRow.value}
						accessibilityLabel={identityRow.accessibilityLabel}
						disabled={identityRow.disabled}
						onPress={() => {
							setContextOpen(false);
							identityRow.onPress();
						}}
						testID={CONTROL.composerContextIdentity}
					/>
				) : null}
				{/* The folder and run-settings controls are icons on the card's row
				 *  (issue #325); each is a row HERE only while it is not on the row —
				 *  the zone was too short, or short landscape's strip has no zone — so
				 *  there is always exactly one way in, never two (UX U5). Each row
				 *  closes More and opens that control's own sheet. */}
				{folder !== null && !onRow.folder ? (
					<ContextRow
						label={t("mobile.chrome.composer.row_folder")}
						value={folder.name}
						accessibilityLabel={folderLabel}
						accessibilityHint={folderHint}
						onPress={() => {
							setContextOpen(false);
							folder.onPress();
						}}
						testID={CONTROL.composerContextFolder}
					/>
				) : null}
				{!onRow.settings ? (
					<ContextRow
						label={t("mobile.chrome.composer.row_model")}
						value={runSettingsValue}
						accessibilityLabel={runSettingsLabel}
						accessibilityHint={runSettings.accessibilityHint}
						disabled={runSettings.disabled}
						onPress={() => {
							setContextOpen(false);
							onOpenRunSettings();
						}}
						testID={CONTROL.composerContextModel}
					/>
				) : null}
				{contextLabel ? (
					<ContextRow
						label={t("mobile.chrome.composer.row_usage")}
						value={contextLabel}
					/>
				) : null}
				{costLabel ? (
					<ContextRow
						label={t("mobile.chrome.composer.row_cost")}
						value={costLabel}
					/>
				) : null}
				{queuedCount > 0 || onOpenQueue ? (
					<View>
						<ContextRow
							label={t("mobile.chrome.composer.row_queue")}
							value={t("mobile.chrome.composer.queued", {
								count: queuedCount,
							})}
						/>
						{onOpenQueue && queuedCount > 0 ? (
							<Button
								variant="quiet"
								label={t("mobile.chrome.composer.open_queue")}
								onPress={() => {
									setContextOpen(false);
									onOpenQueue();
								}}
								testID={CONTROL.composerOpenQueue}
							/>
						) : null}
					</View>
				) : null}
				{questions ? (
					<ContextRow
						label={t("mobile.chrome.composer.row_questions")}
						value={questions.value}
						onPress={() => {
							setContextOpen(false);
							questions.onOpen();
						}}
						testID={CONTROL.composerContextQuestions}
					/>
				) : null}
				{canClear ? (
					<ContextRow
						label={t("mobile.composer_input.clear_draft")}
						value=""
						accessibilityHint={t("mobile.composer_input.clear_draft_hint")}
						disabled={attaching || controls.clearBlocked}
						onPress={() => {
							setContextOpen(false);
							clearDraftNow();
						}}
						testID={CONTROL.composerContextClear}
					/>
				) : null}
			</Sheet>
		</Animated.View>
	);
	/* THE INSET CARRIER (see `dockMotion`). The dock keeps its ref, `onLayout`
	 *  and `testID`, so every measurement the hosts take — `onMeasure`'s rect,
	 *  the recovery height — reads the same box as before; only the carrier's
	 *  padding, which no host measures, holds the inset. */
	return <View style={{ paddingBottom: dockInset }}>{dock}</View>;
};
