import { ArrowUp, Paperclip } from "lucide-react-native";
import { useState } from "react";
import {
	Platform,
	Pressable,
	Text,
	useWindowDimensions,
	View,
} from "react-native";
import {
	ATTACH_GLYPH_PT,
	COMPOSER_DISC,
} from "@/features/session/composer-layout";
import {
	COMPOSER_BASE_HEIGHT,
	COMPOSER_GLASS_LAYER_RADIUS,
	COMPOSER_SIDE_PAD,
	composerRestRow,
	composerShellPadding,
	morphPillRadius,
} from "@/features/session/composer-presentation";
import { sessionHeaderTitle } from "@/features/session/header";
import { CONTROL, ROLE, SURFACE, state } from "@/ui/a11y";
import { useTokenColor } from "@/ui/appearance";
import { ChromeSurface } from "@/ui/components/chrome-surface";
import { Heading } from "@/ui/components/heading";
import { Textarea, type TextareaProps } from "@/ui/components/textarea";
import { TOUCH_FLOOR, useCompactChrome } from "@/ui/layout";
import { headerStacks } from "@/ui/size-class";
import { useTextScale } from "@/ui/text-scale-provider";
import { CONTROL_DISABLED_INK, cx } from "@/ui/variants";

/**
 * The Team Bridge thread's header title and composer field, drawn with the
 * agent chat session's own primitives.
 *
 * WHY THIS FILE EXISTS. The operator, on TestFlight 753: "the team bridge titles
 * are still way too large" and "should probably be closer in size to the chat
 * conversation titles which seem to be better sized". The thread drew its own
 * header title (28 pt `display`, then 20 pt `text-title` over two lines after
 * PR #208) and its own composer (a visible "Message" label above a bordered
 * field, then two full-width "Add image" / "Send" buttons), so the two
 * conversation screens of one app looked like two apps. Both now read the
 * session's source of truth instead of restating it:
 *
 *  - the title's class and line clamp are `sessionHeaderTitle`, the function
 *    `SessionHealthControl` itself draws with, so a future ramp move lands on
 *    both headers at once;
 *  - the composer's disc, glyph size, pill radius and resting row are the
 *    agent composer's exported layout tokens (`composer-layout.ts`,
 *    `composer-presentation.ts`).
 *
 * WHAT IS DELIBERATELY NOT SHARED. The agent composer's component
 * (`features/session/components/composer.tsx`) is not reused: it is a morphing,
 * keyboard-docked shell bound to the session runtime (steer/stop, dictation,
 * model strip), and none of that applies to a bridge message. Only its tokens
 * and its send-disc treatment are reproduced here, and this component owns no
 * bridge behaviour — the screen still owns the draft, the attachment
 * controller, the send fence and the retry wording, and passes them in.
 */

/**
 * The thread's level-1 heading, in the session header's title style.
 *
 * The facts are the ones the session screen derives: `compact` is the
 * short-landscape chrome (`useCompactChrome`), and `stacked` is `Screen`'s own
 * stacking rule (`headerStacks` with no screen-specific bound — the bridge
 * passes none), so the clamp is TWO lines exactly when `Screen` has given the
 * title its own row (large text / narrow phone) and ONE line beside the back
 * control otherwise. The tail is cut by layout, never by a character count.
 */
export function BridgeThreadTitle({
	title,
	accessibilityLabel,
	subtitle,
}: {
	title: string;
	/** The name a screen reader hears when it differs from the drawn title:
	 *  a channel draws `# humans` but is announced "humans" (review R1-10). */
	accessibilityLabel?: string;
	/** One muted line under the title naming where this screen sits — a reply
	 *  thread's conversation (design D3 / UX U2), since a push can land on it
	 *  with no conversation screen behind it. */
	subtitle?: string;
}) {
	const compact = useCompactChrome();
	const { effectiveScale } = useTextScale();
	const { width } = useWindowDimensions();
	const stacked = !compact && headerStacks(effectiveScale, width);
	return (
		<BridgeThreadTitleView
			title={title}
			accessibilityLabel={accessibilityLabel}
			subtitle={subtitle}
			compact={compact}
			stacked={stacked}
		/>
	);
}

/** The drawing half of `BridgeThreadTitle`, hook-free so the Node suite can
 *  assert each layout branch without a native layout host. */
export function BridgeThreadTitleView({
	title,
	accessibilityLabel,
	subtitle,
	compact,
	stacked,
}: {
	title: string;
	accessibilityLabel?: string;
	subtitle?: string;
	compact: boolean;
	stacked: boolean;
}) {
	const style = sessionHeaderTitle({ compact, stacked });
	const heading = (
		<Heading
			level={1}
			className={style.className}
			/* React Native's default `ellipsizeMode` is "tail", which is the
			 *  session title's cut; `Heading` does not forward the prop. */
			numberOfLines={style.numberOfLines}
			accessibilityLabel={accessibilityLabel}
		>
			{title}
		</Heading>
	);
	return (
		/* The SAME slot the session title takes (`min-w-0 flex-1` around the
		 *  heading, `SessionHealthControl`'s no-reading branch), so the trailing
		 *  notifications control is pushed to the edge and the name, not the
		 *  control, is what gives way. Without a subtitle the slot holds the
		 *  heading alone, exactly as before. */
		<View className="min-w-0 flex-1">
			{subtitle ? (
				<>
					{heading}
					{/* One line at most, cut at the tail like the title: the
					 *  conversation's name is context and never wraps. */}
					<Text className="text-meta text-ink-muted" numberOfLines={1}>
						{subtitle}
					</Text>
				</>
			) : (
				heading
			)}
		</View>
	);
}

/** Where the field's text starts, measured from the shell's outer edge (the
 *  shell has no border; its edge is a layout-free ring, see the shell below):
 *  side padding plus the attach column. The agent composer's
 *  resting row is the same sum with the same values, so the two placeholders
 *  line up; the suite asserts it against the rendered shell. */
export const BRIDGE_TEXT_INSET = COMPOSER_SIDE_PAD + TOUCH_FLOOR;

export type BridgeComposerFieldProps = {
	/** The field's accessible name ("Message"): kept as the name, not painted —
	 *  the placeholder already says what the field is for. */
	label: string;
	placeholder: string;
	draft: string;
	onDraftChange: (value: string) => void;
	/** Caret reports and a one-shot caret placement for @-mentions
	 *  (`mentions/use-mentions.ts`); both optional and passed straight through. */
	onSelectionChange?: TextareaProps["onSelectionChange"];
	selection?: TextareaProps["selection"];
	/** A send is in flight: the field and both controls hold still. */
	sending: boolean;
	/** The accessible name of the add-image control ("Add image"). Absent when
	 *  this thread has no attachment controller, so no attach control renders. */
	attachLabel?: string;
	attachDisabled?: boolean;
	onAttach?: () => void;
	/** "Send", or "Retry send" when pressing it can succeed after a failure. */
	sendLabel: string;
	sendDisabled: boolean;
	onSend: () => void;
	/** Focus the field when it mounts: the reply thread opened from the
	 *  actions sheet's "Reply in thread" lands ready to type. */
	autoFocus?: boolean;
	/** The shell's fill: the host's `useChromeGlass()` (iOS 26, Reduce
	 *  Transparency off), as the agent composer takes it. Absent is solid —
	 *  exactly the shell as it was before glass. */
	glass?: boolean;
};

/**
 * ONE rounded field with an inline attach disc before it and the send disc
 * after it — the agent composer's resting look.
 *
 * Every visible word the old controls carried survives as the control's
 * accessible name (`Add image`, `Send` / `Retry send`), the names the attach
 * sheet, the e2e flows and VoiceOver users already rely on; the glyphs are
 * `aria-hidden`. The testIDs are unchanged (`CONTROL.teamBridgeAttach`,
 * `CONTROL.teamBridgeSend`, `CONTROL.teamBridgeMessageInput`).
 *
 * KEYBOARD. The field keeps the bridge's existing behaviour: Return is a
 * newline and sending is the disc. The agent composer's web Enter-to-send is a
 * session behaviour and is NOT adopted here (non-goal of this change).
 */
export function BridgeComposerField(props: BridgeComposerFieldProps) {
	/* Focus drives ONLY the shell's edge ring (design D1): the agent composer
	 *  paints its edge transparent at rest and `border-control` while the field is
	 *  focused, and the Bridge now does the same. Held here rather than in the
	 *  view so the view stays a hook-free function the Node suite can call. */
	const [focused, setFocused] = useState(false);
	return (
		<BridgeComposerFieldView
			{...props}
			focused={focused}
			onFocus={() => setFocused(true)}
			onBlur={() => setFocused(false)}
		/>
	);
}

/** The drawing half of `BridgeComposerField`: focus comes in as a prop, the
 *  same split as `BridgeThreadTitle` / `BridgeThreadTitleView`. */
export function BridgeComposerFieldView({
	focused,
	onFocus,
	onBlur,
	label,
	placeholder,
	draft,
	onDraftChange,
	onSelectionChange,
	selection,
	sending,
	attachLabel,
	attachDisabled = false,
	onAttach,
	sendLabel,
	sendDisabled,
	onSend,
	glass = false,
	autoFocus = false,
}: BridgeComposerFieldProps & {
	focused: boolean;
	onFocus?: () => void;
	onBlur?: () => void;
}) {
	const elevated = useTokenColor("elevated");
	const borderControl = useTokenColor("border-control");
	const attachInk = useTokenColor("ink-muted");
	const disabledInk = useTokenColor("ink-disabled");
	const sendOff = sendDisabled || sending;
	const sendInk = useTokenColor(sendOff ? "ink-dim" : "on-accent");
	const attachOff = attachDisabled || sending;
	const pad = composerShellPadding(false);
	const row = composerRestRow(TOUCH_FLOOR);
	return (
		<View
			/* The shell: the agent composer's `elevated` pill at rest — the 56 pt
			 *  pill's radius (`morphPillRadius(COMPOSER_BASE_HEIGHT)`), its 4 pt
			 *  vertical padding and 12 pt sides. It has NO border of its own (design
			 *  D1, round 1): a 1 pt `border-control` outline at rest was the one thing
			 *  that read as a different component beside the agent pill, whose edge is
			 *  a separate ring, transparent at rest (`composer.tsx`, THE SHELL'S FOCUS
			 *  EDGE). A border here also sits inside the box, so the rest height
			 *  was 58 and the text +61 against the agent's 56 / +60. The ring is this
			 *  shell's last child (below). It is NOT animated: a bridge field
			 *  grows with its draft (the Textarea's own line growth, capped at six),
			 *  and the controls stay on the BOTTOM row so a long draft never moves
			 *  Send away from the thumb.
			 *
			 *  NO `gap` between the three columns (operator, TestFlight 773: "the
			 *  placeholder is off alignment"). The agent composer's resting row is
			 *  attach · field · send with nothing between them, so its text starts
			 *  12 + 44 = 56 pt in from the shell edge; the 4 pt gap this shell used
			 *  to add put the bridge's text at 60. `BRIDGE_TEXT_INSET` is that sum,
			 *  pinned by the suite against the agent composer's own values. */
			className="flex-row items-end"
			style={{
				/* Glass (operator, TestFlight 800: "doesn't have the same liquid glass
				 *  style ... as the agent chat composer"): the shell paints NO colour,
				 *  which would cover the material, and clips the glass layer below to
				 *  the pill — the agent shell's own construction (`composer.tsx`, THE
				 *  GLASS FILL). Solid keeps `elevated` and no clip, byte-for-byte the
				 *  shell it was. */
				backgroundColor: glass ? "transparent" : elevated,
				...(glass ? { overflow: "hidden" as const } : null),
				borderRadius: morphPillRadius(COMPOSER_BASE_HEIGHT),
				paddingTop: pad.top,
				paddingBottom: pad.bottom,
				paddingHorizontal: COMPOSER_SIDE_PAD,
				minHeight: COMPOSER_BASE_HEIGHT,
			}}
			testID={SURFACE.teamBridgeComposerShell}
		>
			{/* THE GLASS FILL, the agent composer's layer: an absolutely positioned
			 *  `ChromeSurface` painted first, so it adds nothing to layout (glass and
			 *  solid have the same box) and never wraps the field. That is also how
			 *  the field keeps its width: the shell stays the `flex-row` whose width
			 *  the dock constrains, and the field's column below stays
			 *  `min-w-0 flex-1` as a direct child of it — no glass view sits between
			 *  the TextInput and the row that sizes it. The layer's radius is the
			 *  agent's `COMPOSER_GLASS_LAYER_RADIUS` (at or under the pill's, so the
			 *  shell's clip is the only shape); its tint is `ChromeSurface`'s, the
			 *  same `elevated` at `GLASS_TINT_ALPHA` the agent paints.
			 *  `pointerEvents="none"`: a layer across the field must never take its
			 *  taps. Solid draws no layer. */}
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
			{onAttach && attachLabel ? (
				<Pressable
					/* Each control box is the RESTING ROW's height (48, H5), not the
					 *  44 pt floor, with its disc centred: the agent composer centres a
					 *  44 pt disc in its 48 pt row (`composerFieldRowAlign(false)`), and
					 *  this row stays `items-end` so a growing draft keeps the discs on
					 *  its last line — boxes of the row's own height give both at once
					 *  (TestFlight 773: the paperclip and Send sat in the bottom
					 *  corners of a tall card, level with nothing). */
					style={{ minWidth: TOUCH_FLOOR, minHeight: row }}
					className="items-center justify-center"
					accessibilityRole={ROLE.button}
					accessibilityLabel={attachLabel}
					accessibilityState={state({ disabled: attachOff })}
					disabled={attachOff}
					onPress={onAttach}
					testID={CONTROL.teamBridgeAttach}
				>
					<View className={COMPOSER_DISC}>
						<Paperclip
							size={ATTACH_GLYPH_PT}
							color={attachOff ? disabledInk : attachInk}
							aria-hidden
						/>
					</View>
				</Pressable>
			) : null}
			<View
				className="min-w-0 flex-1 justify-center"
				style={{
					minHeight: row,
					/* When no attach control renders (e.g. a draft DM before first send,
					 * or a hub without attachment support), add 4 pt start inset on top
					 * of the shell's 12 pt side pad so text sits cleanly at 16 pt (`px-4`)
					 * rather than hugging the curved 28 pt pill corner. */
					paddingStart: onAttach && attachLabel ? 0 : 4,
				}}
			>
				<Textarea
					label={label}
					hideLabel
					integrated
					/* ONE line of placeholder, the agent composer's own rule (§2.5 D1):
					 *  the resting height must never grow with the placeholder. #213 left
					 *  it uncapped (the placeholder was "Message {channel}", and a capped
					 *  web <textarea> cuts a long name rather than ellipsizing it). The
					 *  tall iOS card (TestFlight 773, ~85 pt, channel "humans", which does
					 *  not wrap at 390) is NOT a wrap: with no cap the Textarea lets the
					 *  placeholder's measured box claim the empty field's floor. With a
					 *  cap, `contentFloor` is `oneLineBox` while the value is empty
					 *  (`textarea.tsx`), which is what holds the rest to one row (review
					 *  R1-3). The screen passes the channel-free "Message" too, since the
					 *  title right above already names the channel. */
					placeholderMaxLines={1}
					placeholder={placeholder}
					value={draft}
					onChangeText={onDraftChange}
					onSelectionChange={onSelectionChange}
					selection={selection}
					disabled={sending}
					onFocus={onFocus}
					autoFocus={autoFocus}
					onBlur={onBlur}
					testID={CONTROL.teamBridgeMessageInput}
				/>
			</View>
			<Pressable
				accessibilityRole={ROLE.button}
				accessibilityLabel={sendLabel}
				accessibilityState={state({ disabled: sendOff, busy: sending })}
				style={{ minWidth: TOUCH_FLOOR, minHeight: row }}
				className="items-center justify-center"
				disabled={sendOff}
				onPress={onSend}
				testID={CONTROL.teamBridgeSend}
			>
				{/* The agent composer's send disc: `accent` when it can send, `sunken`
				 *  with the kit's disabled-label ink otherwise, an "↑" glyph and "…"
				 *  while a send is in flight. */}
				<View
					className={cx(COMPOSER_DISC, sendOff ? "bg-sunken" : "bg-accent")}
				>
					{Platform.OS === "android" && !sending ? (
						<ArrowUp
							size={ATTACH_GLYPH_PT}
							color={sendInk}
							pointerEvents="none"
							aria-hidden
						/>
					) : (
						<Text
							aria-hidden
							className={cx(
								"text-body-sm font-medium",
								sendOff ? CONTROL_DISABLED_INK : "text-on-accent",
							)}
						>
							{sending ? "…" : "↑"}
						</Text>
					)}
				</View>
			</Pressable>
			{/* THE SHELL'S EDGE, the agent composer's construction (`composer.tsx`,
			 *  THE SHELL'S FOCUS EDGE): an absolute child adds nothing to layout, so
			 *  the 56 pt rest and the +60 text inset are the agent's; a `borderWidth`
			 *  on the shell would shrink its interior instead (design D1).
			 *  It is clear at rest and `border-control` only while the field
			 *  has focus, like the agent's. `pointerEvents="none"` is required, not
			 *  styling: an absolute layer over the field must never take its taps.
			 *  Painted last so the edge sits over the content it bounds. Not
			 *  animated: the agent fades its ring with the shell's morph, which the
			 *  bridge shell does not have. */}
			<View
				pointerEvents="none"
				testID={SURFACE.teamBridgeComposerRing}
				style={{
					position: "absolute",
					top: 0,
					bottom: 0,
					start: 0,
					end: 0,
					borderWidth: 1,
					borderRadius: morphPillRadius(COMPOSER_BASE_HEIGHT),
					borderColor: focused ? borderControl : CLEAR,
				}}
			/>
		</View>
	);
}

/** The ring's resting colour, spelled once (the agent ring's literal). */
const CLEAR = "transparent";
