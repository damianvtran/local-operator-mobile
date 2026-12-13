import { memo, useCallback, useSyncExternalStore } from "react";
import {
	type GestureResponderEvent,
	Platform,
	Text,
	type TextStyle,
} from "react-native";
import { useStore } from "zustand";

import {
	type SessionChipHost,
	useSessionChipHost,
} from "@/features/session/session-chip-host";
import {
	SESSION_MENTION_SHORT_ID_LEN,
	SESSION_MENTION_SPINNER_FRAMES,
	SESSION_MENTION_SPINNER_MS,
	SESSION_MENTION_SPINNER_REDUCED,
	type SessionMentionHoverRect,
	type SessionMentionStatusKind,
	sessionMentionA11yLabel,
	sessionMentionDetails,
	sessionMentionStatusStyle,
	truncateSessionMentionTitle,
} from "@/features/session/session-mention";
import { haptic } from "@/lib/haptics";
import { ROLE, sessionMentionChipId } from "@/ui/a11y";
import { useReducedMotion } from "@/ui/appearance";
import { createSharedLoop } from "@/ui/shared-loop";
import { cx } from "@/ui/variants";

/**
 * Inline session-mention chip (`[Session Name](session://<session_id>)`).
 *
 * NESTED `<Text>`, NEVER `<Pressable>` (matching `AskIdChip`): `react-native-web`
 * renders a nested `<Text>` as an inline `<span>` and a `<Pressable>` as a block
 * `<div>`, which would break prose sentences onto separate lines.
 *
 * O(1) STORE SUBSCRIPTION: subscribes directly to `host.store`'s `sessionsById`
 * map for its own `sessionId`. Because `list-store` preserves object identity
 * for unchanged rows (`reuseSessions`), updates to unrelated sessions cause
 * zero re-renders of this chip.
 *
 * SINGLE SHARED SPINNER LOOP: running chips share one `createSharedLoop` timer
 * inside the memoised `SessionMentionStatusGlyph` leaf so spinner ticks never
 * re-render the outer chip or enclosing paragraph, and stop completely when no
 * running chip is mounted or Reduce Motion is enabled.
 */

let spinnerFrame = 0;
let spinnerTimer: ReturnType<typeof setInterval> | null = null;
const spinnerListeners = new Set<() => void>();

/** Exported for unit tests asserting reference-counted loop lifecycle. */
export const sessionMentionSpinnerUsers = createSharedLoop({
	start: () => {
		spinnerTimer = setInterval(() => {
			spinnerFrame = (spinnerFrame + 1) % SESSION_MENTION_SPINNER_FRAMES.length;
			for (const listener of spinnerListeners) listener();
		}, SESSION_MENTION_SPINNER_MS);
	},
	stop: () => {
		if (spinnerTimer !== null) {
			clearInterval(spinnerTimer);
			spinnerTimer = null;
		}
		spinnerFrame = 0;
	},
});

const subscribeSpinner = (listener: () => void): (() => void) => {
	spinnerListeners.add(listener);
	const release = sessionMentionSpinnerUsers.retain();
	return () => {
		spinnerListeners.delete(listener);
		release();
	};
};

const NO_SUBSCRIBE = () => () => {};
const readSpinnerFrame = () => spinnerFrame;
const readServerSpinnerFrame = () => 0;

/** Inline status mark. Isolated as a memoised leaf so running spinner ticks
 *  repaint only this single glyph, never the enclosing chip or paragraph. */
export const SessionMentionStatusGlyph = memo(
	function SessionMentionStatusGlyph({
		status,
		lineHeight,
	}: {
		status: SessionMentionStatusKind;
		lineHeight?: number;
	}) {
		const reduceMotion = useReducedMotion();
		const style = sessionMentionStatusStyle(status);
		const animate = style.animated && !reduceMotion;
		const frame = useSyncExternalStore(
			animate ? subscribeSpinner : NO_SUBSCRIBE,
			readSpinnerFrame,
			readServerSpinnerFrame,
		);
		const glyph = animate
			? (SESSION_MENTION_SPINNER_FRAMES[
					frame % SESSION_MENTION_SPINNER_FRAMES.length
				] ?? SESSION_MENTION_SPINNER_REDUCED)
			: style.glyph;
		return (
			<Text
				className={cx("web:shrink-0", style.inkClass)}
				style={lineHeight === undefined ? undefined : { lineHeight }}
				aria-hidden
				accessibilityElementsHidden
				importantForAccessibility="no-hide-descendants"
			>
				{glyph}
			</Text>
		);
	},
);

const takeGesture = (event: {
	stopPropagation?: () => void;
	preventDefault?: () => void;
}) => {
	event.stopPropagation?.();
	event.preventDefault?.();
};

const CHIP_CLASS =
	"text-body-sm font-medium bg-elevated text-ink " +
	"web:inline-flex web:items-baseline web:gap-1 web:rounded-full web:border web:border-hairline " +
	"web:px-2 web:leading-tight web:max-w-[min(12rem,100%)] web:align-baseline web:cursor-pointer " +
	"web:hover:bg-row-hover web:focus-visible:outline web:focus-visible:outline-2 " +
	"web:focus-visible:-outline-offset-2 web:focus-visible:outline-accent";

export type SessionMentionChipProps = {
	sessionId: string;
	fallbackLabel: string;
	/** The enclosing paragraph's line box in pt (native), matching `AskIdChip`. */
	lineHeight?: number;
};

export const SessionMentionChip = memo(function SessionMentionChip({
	sessionId,
	fallbackLabel,
	lineHeight,
}: SessionMentionChipProps) {
	const host = useSessionChipHost();
	if (host === null) {
		const plain =
			fallbackLabel.trim() || sessionId.slice(0, SESSION_MENTION_SHORT_ID_LEN);
		return (
			<Text style={lineHeight === undefined ? undefined : { lineHeight }}>
				{plain}
			</Text>
		);
	}
	return (
		<HostedSessionMentionChip
			host={host}
			sessionId={sessionId}
			fallbackLabel={fallbackLabel}
			lineHeight={lineHeight}
		/>
	);
});

const HostedSessionMentionChip = memo(function HostedSessionMentionChip({
	host,
	sessionId,
	fallbackLabel,
	lineHeight,
}: SessionMentionChipProps & { host: SessionChipHost }) {
	// O(1) Map lookup: unchanged SessionSummary rows keep the same object
	// identity via `reuseSessions`, so unrelated list updates bail out here.
	const row = useStore(host.store, (state) =>
		state.sessionsById.get(sessionId),
	);

	const details = sessionMentionDetails(sessionId, fallbackLabel, row, {
		currentSessionId: host.currentSessionId,
		homeDirectory: host.homeDirectory,
	});
	const visibleTitle =
		Platform.OS === "web"
			? details.title
			: truncateSessionMentionTitle(details.title);
	const a11yLabel = sessionMentionA11yLabel(details);
	const lineStyle: TextStyle | undefined =
		lineHeight === undefined ? undefined : { lineHeight };

	const activate = useCallback(
		(
			event:
				| GestureResponderEvent
				| { stopPropagation?: () => void; preventDefault?: () => void },
		) => {
			takeGesture(event);
			host.hoverLeave?.(sessionId);
			// Self-mention is a deliberate no-op on tap (details stay reachable via
			// long-press or web pointer hover).
			if (details.isCurrent) return;
			host.open(sessionId, row);
		},
		[details.isCurrent, host, row, sessionId],
	);

	const openDetails = useCallback(
		(
			event:
				| GestureResponderEvent
				| { stopPropagation?: () => void; preventDefault?: () => void },
		) => {
			takeGesture(event);
			host.hoverLeave?.(sessionId);
			haptic("selection");
			host.inspect({ sessionId, fallbackLabel });
		},
		[fallbackLabel, host, sessionId],
	);

	// React Native Web forwards `onPointerEnter`, `onPointerLeave`,
	// `onContextMenu`, `onKeyDown`, and `tabIndex` straight onto the nested
	// `<span>` (`react-native-web/dist/modules/forwardedProps`). Gated on
	// `Platform.OS === "web"` so native `<Text>` never sees web-only props.
	const webProps =
		Platform.OS === "web"
			? ({
					tabIndex: 0,
					onKeyDown: (event: {
						key?: string;
						preventDefault?: () => void;
						stopPropagation?: () => void;
					}) => {
						if (event.key === "Enter" || event.key === " ") {
							activate(event);
						}
					},
					onPointerEnter: (event: {
						pointerType?: string;
						currentTarget?: unknown;
					}) => {
						if (event.pointerType === "touch" || !host.hoverEnter) return;
						const node = event.currentTarget as
							| { getBoundingClientRect?: () => SessionMentionHoverRect }
							| undefined;
						const rect = node?.getBoundingClientRect?.();
						if (!rect) return;
						host.hoverEnter({
							sessionId,
							fallbackLabel,
							rect: {
								top: rect.top,
								bottom: rect.bottom,
								left: rect.left,
								right: rect.right,
								width: rect.width,
								height: rect.height,
							},
						});
					},
					onPointerLeave: (event: { pointerType?: string }) => {
						if (event.pointerType === "touch") return;
						host.hoverLeave?.(sessionId);
					},
					onContextMenu: (event: {
						preventDefault?: () => void;
						stopPropagation?: () => void;
					}) => {
						openDetails(event);
					},
				} as Record<string, unknown>)
			: {};

	return (
		<Text
			className={CHIP_CLASS}
			style={lineStyle}
			onPress={activate}
			onLongPress={openDetails}
			accessibilityRole={ROLE.button}
			accessibilityLabel={a11yLabel}
			testID={sessionMentionChipId(sessionId)}
			{...webProps}
		>
			<SessionMentionStatusGlyph
				status={details.status}
				lineHeight={lineHeight}
			/>
			{Platform.OS === "web" ? null : " "}
			<Text className="web:min-w-0 web:truncate" style={lineStyle}>
				{visibleTitle}
			</Text>
		</Text>
	);
});
