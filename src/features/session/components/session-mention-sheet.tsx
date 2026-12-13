import { useCallback, useEffect, useRef, useState } from "react";
import {
	type LayoutChangeEvent,
	Platform,
	Pressable,
	Text,
	useWindowDimensions,
	View,
	type ViewStyle,
} from "react-native";
import { ScopedVariables } from "uniwind";
import { useStore } from "zustand";

import type { SessionSummary } from "@/contracts";
import { SessionMentionStatusGlyph } from "@/features/session/components/session-mention-chip";
import type {
	SessionMentionHoverRequest,
	SessionMentionInspectRequest,
} from "@/features/session/session-chip-host";
import {
	type SessionMentionDetails,
	sessionMentionDetails,
	sessionMentionPopoverPosition,
	sessionMentionStatusStyle,
} from "@/features/session/session-mention";
import { t } from "@/i18n";
import { haptic } from "@/lib/haptics";
import type { ListStoreApi } from "@/state/list-store";
import { useUiStore } from "@/state/ui-store";
import { CONTROL, ROLE, SURFACE } from "@/ui/a11y";
import { Button } from "@/ui/components/button";
import { Sheet } from "@/ui/components/sheet";
import { DirectionView, LTR_TEXT, useComposedDir } from "@/ui/direction";
import { useShadow } from "@/ui/elevation";
import { TOUCH_FLOOR } from "@/ui/layout";
import { useTextScale } from "@/ui/text-scale-provider";
import { Z_LEVELS } from "@/ui/tokens.gen";
import { cx } from "@/ui/variants";
import { renderWebPortal } from "@/ui/web-portal";

/** Duration for inline Copy ID confirmation inside Sheet / Hover Card so
 *  feedback stays visible above `<Sheet>`'s `<Modal>` portal layer. */
const COPY_FEEDBACK_MS = 1500;

/** Copies a session id to the clipboard using lazy `expo-clipboard` loading
 *  (matching `ask-id.tsx` so Node test suites never load native modules on import). */
export const useCopySessionId = () => {
	const showToast = useUiStore((store) => store.showToast);
	return useCallback(
		(sessionId: string) => {
			haptic("light");
			void import("expo-clipboard")
				.then((Clipboard) => Clipboard.setStringAsync(sessionId))
				.catch(() => undefined);
			showToast(t("mobile.asks.chip.copied", { id: sessionId }));
		},
		[showToast],
	);
};

function DetailRow({
	label,
	children,
}: {
	label: string;
	children: React.ReactNode;
}) {
	return (
		<View className="flex-row items-baseline justify-between gap-3">
			<Text className="shrink-0 text-meta text-ink-dim">{label}</Text>
			<View className="min-w-0 flex-1 items-end">{children}</View>
		</View>
	);
}

function SessionMentionFacts({
	details,
	compact = false,
	onCopyId,
	copyTestID,
}: {
	details: SessionMentionDetails;
	compact?: boolean;
	onCopyId: (sessionId: string) => void;
	copyTestID?: string;
}) {
	const composedDir = useComposedDir();
	const statusStyle = sessionMentionStatusStyle(details.status);
	const [copied, setCopied] = useState(false);
	const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

	useEffect(
		() => () => {
			if (copyTimer.current !== null) {
				clearTimeout(copyTimer.current);
				copyTimer.current = null;
			}
		},
		[],
	);

	const handleCopy = useCallback(() => {
		onCopyId(details.sessionId);
		setCopied(true);
		if (copyTimer.current !== null) clearTimeout(copyTimer.current);
		copyTimer.current = setTimeout(() => {
			copyTimer.current = null;
			setCopied(false);
		}, COPY_FEEDBACK_MS);
	}, [details.sessionId, onCopyId]);

	const copyLabel = t("mobile.sidebar.row_label.join", {
		first: copied ? t("mobile.common.copied") : t("mobile.common.copy"),
		second: details.sessionId,
	});
	return (
		<View className={compact ? "gap-2" : "gap-3"}>
			{details.statusLabel !== null ? (
				<DetailRow label={t("mobile.settings.connection.status")}>
					<View className="flex-row items-center gap-1">
						<SessionMentionStatusGlyph status={details.status} />
						<Text
							className={cx("text-body-sm", statusStyle.inkClass)}
							numberOfLines={1}
						>
							{details.statusLabel}
						</Text>
					</View>
				</DetailRow>
			) : null}

			{details.device !== null ? (
				<Text
					{...composedDir}
					className="text-body-sm text-ink-muted"
					numberOfLines={1}
				>
					{t("mobile.sidebar.row.on_device", { device: details.device })}
				</Text>
			) : null}

			{details.model !== null ? (
				<DetailRow label={t("mobile.session.sheet_title.model")}>
					<Text
						className="font-mono text-mono-sm text-ink"
						style={LTR_TEXT}
						numberOfLines={1}
					>
						{details.model}
					</Text>
				</DetailRow>
			) : null}

			{details.folder !== null ? (
				<DetailRow label={t("mobile.home.picker.folder_title")}>
					<Text
						className="font-mono text-mono-sm text-ink"
						style={LTR_TEXT}
						numberOfLines={compact ? 1 : 2}
						ellipsizeMode="head"
					>
						{details.folder}
					</Text>
				</DetailRow>
			) : null}

			{details.updated !== null ? (
				<DetailRow label={t("mobile.sidebar.basis.last_active")}>
					<Text className="text-body-sm text-ink" numberOfLines={1}>
						{details.updated}
					</Text>
				</DetailRow>
			) : null}

			<Pressable
				accessibilityRole={ROLE.button}
				accessibilityLabel={copyLabel}
				onPress={handleCopy}
				style={compact ? undefined : { minHeight: TOUCH_FLOOR }}
				className="flex-row items-center justify-between gap-2 rounded-sm border border-hairline bg-surface px-3 py-2"
				testID={copyTestID}
			>
				<View className="min-w-0 flex-1 gap-1">
					<Text className="text-meta text-ink-dim">
						{t("mobile.session_health.menu_title")}
					</Text>
					<Text
						className="font-mono text-mono-sm text-ink-muted"
						style={LTR_TEXT}
						numberOfLines={1}
					>
						{details.sessionId}
					</Text>
				</View>
				<View className="shrink-0 flex-row items-center gap-1">
					{copied ? (
						<Text
							aria-hidden
							className="text-meta font-medium text-accent-active dark:text-accent-hover"
						>
							✓
						</Text>
					) : null}
					<Text
						accessibilityLiveRegion="polite"
						className={cx(
							"text-meta text-accent-active dark:text-accent-hover",
							copied && "font-medium",
						)}
					>
						{copied ? t("mobile.common.copied") : t("mobile.common.copy")}
					</Text>
				</View>
			</Pressable>
		</View>
	);
}

export type SessionMentionSheetProps = {
	request: SessionMentionInspectRequest | null;
	store: ListStoreApi;
	currentSessionId?: string;
	homeDirectory?: string | null;
	onClose: () => void;
	onOpen: (sessionId: string, row: SessionSummary | undefined) => void;
};

/**
 * Single hoisted compact details sheet opened on chip long-press (touch) or
 * context menu (web). Subscribes to `store.sessionsById` only while open, so
 * closed sheets pay zero re-renders across background list frames.
 */
export const SessionMentionSheet = ({
	request,
	store,
	currentSessionId,
	homeDirectory,
	onClose,
	onOpen,
}: SessionMentionSheetProps) => {
	const sessionId = request?.sessionId ?? null;
	const row = useStore(store, (state) =>
		sessionId !== null ? state.sessionsById.get(sessionId) : undefined,
	);
	const copyId = useCopySessionId();

	const details =
		request !== null
			? sessionMentionDetails(request.sessionId, request.fallbackLabel, row, {
					currentSessionId,
					homeDirectory,
				})
			: null;

	const openTarget = useCallback(() => {
		if (request === null) return;
		onClose();
		onOpen(request.sessionId, row);
	}, [onClose, onOpen, request, row]);

	return (
		<Sheet
			visible={request !== null}
			onClose={onClose}
			title={t("mobile.session_health.menu_title")}
			detent="content"
			testID={SURFACE.sessionMentionSheet}
			footer={
				details !== null ? (
					details.isCurrent ? (
						<Button
							label={t("mobile.home.picker.badge_this_chat")}
							onPress={onClose}
							variant="outline"
							disabled
							testID={CONTROL.sessionMentionOpen}
						/>
					) : (
						<Button
							label={t("mobile.asks.open_conversation")}
							onPress={openTarget}
							variant="primary"
							testID={CONTROL.sessionMentionOpen}
						/>
					)
				) : undefined
			}
		>
			{details !== null ? (
				<View className="gap-3">
					{/* Full untruncated title in the scrollable body: keeps the Sheet
					 *  header at its compact 1-line chrome budget while letting long
					 *  session names wrap without any line cutoff. */}
					<Text className="text-body font-medium text-ink">
						{details.title}
					</Text>
					<SessionMentionFacts
						key={details.sessionId}
						details={details}
						onCopyId={copyId}
						copyTestID={CONTROL.sessionMentionCopyId}
					/>
				</View>
			) : null}
		</Sheet>
	);
};

export type SessionMentionHoverCardProps = {
	request: SessionMentionHoverRequest;
	store: ListStoreApi;
	currentSessionId?: string;
	homeDirectory?: string | null;
	onPointerEnter: () => void;
	onPointerLeave: () => void;
	onDismiss: () => void;
	onOpen: (sessionId: string, row: SessionSummary | undefined) => void;
};

const HOVER_CARD_WIDTH = 288;
const HOVER_CARD_SEED_HEIGHT = 180;

/**
 * Lazy web-only pointer hover popover. Mounted by `SessionMentionHost` ONLY
 * while a non-touch pointer hovers a chip (zero nodes at rest).
 */
export const SessionMentionHoverCard = ({
	request,
	store,
	currentSessionId,
	homeDirectory,
	onPointerEnter,
	onPointerLeave,
	onDismiss,
	onOpen,
}: SessionMentionHoverCardProps) => {
	const row = useStore(store, (state) =>
		state.sessionsById.get(request.sessionId),
	);
	const copyId = useCopySessionId();
	const viewport = useWindowDimensions();
	const shadow = useShadow("overlay");
	const { variables } = useTextScale();
	const [measuredHeight, setMeasuredHeight] = useState(HOVER_CARD_SEED_HEIGHT);

	useEffect(() => {
		if (Platform.OS !== "web" || typeof window === "undefined") return;
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape") onDismiss();
		};
		const onScroll = () => onDismiss();
		window.addEventListener("keydown", onKey);
		window.addEventListener("scroll", onScroll, true);
		return () => {
			window.removeEventListener("keydown", onKey);
			window.removeEventListener("scroll", onScroll, true);
		};
	}, [onDismiss]);

	const details = sessionMentionDetails(
		request.sessionId,
		request.fallbackLabel,
		row,
		{ currentSessionId, homeDirectory },
	);
	const pos = sessionMentionPopoverPosition(request.rect, viewport, {
		width: HOVER_CARD_WIDTH,
		height: measuredHeight,
	});

	const positionStyle = {
		position: "fixed",
		top: pos.y,
		left: pos.x,
		width: HOVER_CARD_WIDTH,
		zIndex: Z_LEVELS.sheet,
	} as unknown as ViewStyle;

	const webHoverHandlers = {
		onPointerEnter,
		onPointerLeave,
	} as Record<string, unknown>;

	const card = (
		<ScopedVariables variables={variables}>
			<DirectionView
				testID={SURFACE.sessionMentionPopover}
				role="dialog"
				aria-label={details.title}
				className="gap-3 rounded-md border border-hairline bg-elevated p-3"
				style={[positionStyle, shadow]}
				onLayout={(event: LayoutChangeEvent) => {
					const h = event.nativeEvent.layout.height;
					if (h > 0 && Math.abs(h - measuredHeight) > 1) setMeasuredHeight(h);
				}}
				{...webHoverHandlers}
			>
				{/* No line cap: hovering a truncated chip must expose the full title. */}
				<Text className="text-body font-medium text-ink">{details.title}</Text>
				<SessionMentionFacts
					key={details.sessionId}
					details={details}
					compact
					onCopyId={copyId}
				/>
				{details.isCurrent ? (
					<Text className="text-meta text-ink-dim">
						{t("mobile.home.picker.badge_this_chat")}
					</Text>
				) : (
					<Pressable
						accessibilityRole={ROLE.button}
						accessibilityLabel={t("mobile.asks.open_conversation")}
						onPress={() => {
							onDismiss();
							onOpen(request.sessionId, row);
						}}
						className="items-center rounded-sm bg-accent px-3 py-2"
					>
						<Text className="text-body-sm font-medium text-on-accent">
							{t("mobile.asks.open_conversation")}
						</Text>
					</Pressable>
				)}
			</DirectionView>
		</ScopedVariables>
	);

	return Platform.OS === "web" ? renderWebPortal(card) : card;
};
