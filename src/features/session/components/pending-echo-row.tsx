import { memo, useRef } from "react";
import { Pressable, Text, View } from "react-native";

import { useLocaleFrame } from "@/features/auth/connection-provider";
import { TranscriptImage } from "@/features/session/components/transcript-image";
import { UserMessageClamp } from "@/features/session/components/user-message-clamp";
import type { ImageLoader } from "@/features/session/image-cache";
import {
	LOCAL_ECHO_IMAGES,
	type PendingEcho,
	pendingEchoBoxClass,
	pendingEchoCaption,
	puttable,
	seedPendingEchoImages,
} from "@/features/session/pending-echo";
import { userBubbleFill } from "@/features/session/user-bubble";
import { t } from "@/i18n";
import {
	pendingEchoDiscardId,
	pendingEchoId,
	pendingEchoRetryId,
	ROLE,
	transcriptImageId,
	userMessageMoreId,
} from "@/ui/a11y";
import { useTheme } from "@/ui/appearance";
import { Button } from "@/ui/components/button";
import { cx } from "@/ui/variants";

/**
 * The row for one instruction that is in flight — what the user just sent —
 * ported from the relay's `PendingEchoRow` (`components/transcript.tsx`).
 *
 * It takes the box of the row its OP settles into — the user bubble, for a
 * prompt and a steer alike (`transcript-row.tsx`'s `user`/`steer` arm) — so
 * reconciliation keeps the same shape. Dimmer ink and no accent leading edge
 * distinguish a pending message from the one the turn is on.
 *
 * NO spinner, no shimmer: the pinned working line is the session's one
 * in-progress animation, and a second per row is the competing-patterns defect
 * that rule exists for. A normal send needs no extra line below its bubble.
 *
 * A row KEPT after a failed send (`echo.failure`) keeps the same box and says
 * so in `danger` ink on the caption alone — the message itself is unchanged,
 * only its fate is. A `refused` row is the whole row as one button that puts
 * the text back in the composer (`putBackPendingEcho`); its name is the visible
 * text plus caption, so what a screen reader announces is what is on screen.
 */
const PendingEchoRowImpl = ({
	echo,
	streaming,
	onPutBack,
	onOutboxRetry,
	onOutboxDiscard,
	loadImage,
	surface,
}: {
	echo: PendingEcho;
	streaming: boolean;
	onPutBack?: (commandId: string) => void;
	/** The outbox's actions (`outbox.ts`): Retry on `exhausted` (stopped trying),
	 *  Discard on `waiting`/`exhausted`. Absent where no outbox runs (the startup
	 *  home); for `waiting` with no outbox handler nothing extra renders. */
	onOutboxRetry?: (commandId: string) => void;
	onOutboxDiscard?: (commandId: string) => void;
	/** The session's image loader, when there is a session. The echo's images
	 *  are seeded under it so the settled row paints them on its first frame. */
	loadImage?: ImageLoader;
	/** Where the row is drawn; picks the failure caption (`pendingEchoCaption`). */
	surface?: "session" | "startup";
}) => {
	/* pendingEchoCaption() and t() below read the live catalogue without
	 * subscribing: the locale frame repaints this memoised echo row. */
	useLocaleFrame();
	const caption = pendingEchoCaption(echo, streaming, surface);
	/* Seeded DURING render, before `TranscriptImage`'s lazy initialiser peeks:
	 *  an effect would run after that first frame and show the skeleton once.
	 *  `seed` is idempotent and never overwrites, so a re-render costs a map
	 *  lookup. With no session yet the row paints under `LOCAL_ECHO_IMAGES`;
	 *  once the session exists, under its loader only — the one the settled
	 *  row asks — since a second copy under the local loader is a whole file
	 *  of heap nothing reads (agent review round 1, M1). */
	const imageLoader = loadImage ?? LOCAL_ECHO_IMAGES;
	const imageGroup = echo.images?.map((_, index) => ({ index }));
	if (echo.images?.length) seedPendingEchoImages(imageLoader, echo);
	const { active } = useTheme();
	// The bubble `Show less` keeps in view inside the list's footer (D2).
	const bubble = useRef<View | null>(null);
	const body = (
		<>
			<View
				ref={bubble}
				className={pendingEchoBoxClass(echo.op)}
				/* The settled bubble's fill as an explicit style too
				 *  (`userBubbleFill`: the native fill did not paint from the class
				 *  alone on the operator's build; design round 1, D1). A steer is
				 *  filled like a prompt, as its settled row is. */
				style={userBubbleFill(active)}
			>
				{/* The SAME clamp as the settled row's `user`/`steer` arm: every
				 *  message, steer or prompt, clips to eight lines with `Show more`.
				 *  Without it a long send painted at full height
				 *  in flight and then shrank to the clamp at handover — the jump the
				 *  one-box rule in `user-bubble.ts` exists to prevent (agent review
				 *  PR #235 round 1, R1-M1). Uncontrolled: an echo is not in the list's
				 *  row-open map, and a reader who opens it mid-flight sees it re-clamp
				 *  when the settled row takes over, which is the settled default. */}
				{echo.text.length === 0 ? null : (
					<UserMessageClamp
						anchorRef={bubble}
						testID={userMessageMoreId(pendingEchoId(echo.commandId))}
					>
						<Text className="text-body-read text-ink-muted">{echo.text}</Text>
					</UserMessageClamp>
				)}
				{/* The reader's own images, painted from the bytes the phone holds
				 *  (operator, TestFlight 906: the image "can look like the image didn't
				 *  send until it loads a few seconds later"). The SAME component, frame
				 *  and spacing as the settled user row's (`transcript-row.tsx`, the
				 *  `user`/`steer` arm), keyed by the id that row will carry, so
				 *  handover moves nothing. A count could only promise the image. */}
				{echo.images?.length ? (
					<View className="flex-row flex-wrap gap-1.5 pt-1.5">
						{echo.images.map((image, index) => (
							<TranscriptImage
								// biome-ignore lint/suspicious/noArrayIndexKey: an envelope's images are immutable and their position IS their identity (the relay's image index).
								key={index}
								entryId={echo.commandId}
								index={index}
								mimeType={image.mime_type}
								group={imageGroup}
								load={imageLoader}
								onBubble
								testID={transcriptImageId(pendingEchoId(echo.commandId), index)}
							/>
						))}
					</View>
				) : echo.imageCount > 0 ? (
					<Text className="text-meta text-ink-muted">
						{t("mobile.session.pending_echo.images", {
							count: echo.imageCount,
						})}
					</Text>
				) : null}
			</View>
			{/* The caption sits BELOW the box, on canvas (design round 1, D2):
			 *  `ink-dim` and `danger` are contracted on canvas, and on `user-bubble`
			 *  they miss 4.5:1 in most light themes (min 4.12 / 3.70). Its own
			 *  85 % cap and `px-1` keep it under the box's end edge. A null caption
			 *  unmounts this `Text` with no wrapper or reserved height, which is what
			 *  keeps in-progress transitions jitter-free. */}
			{caption === null ? null : (
				<Text
					className={cx(
						"max-w-[85%] px-1 pt-0.5 text-meta",
						/* `discarded` is the reader's own choice, not a failure: dim. */
						echo.failure === undefined && echo.outbox !== "exhausted"
							? "text-ink-dim"
							: "text-danger",
					)}
					accessibilityLiveRegion="polite"
				>
					{caption}
				</Text>
			)}
			{/* For `waiting` (caption null) the controls sit directly under the
			 *  bubble with their existing `pt-0.5` spacing; for `exhausted` they sit
			 *  under its non-null caption. Quiet and small: a waiting send is not an
			 *  error, and Discard is the reader's way out of an automatic retry they
			 *  no longer want. Retry appears only once the outbox stopped trying. */}
			{/* A `discarded` row has no controls: the tap is already taken (U1),
			 * and the row itself is the put-back button. */}
			{(echo.outbox === "waiting" || echo.outbox === "exhausted") &&
			echo.failure === undefined &&
			(onOutboxRetry || onOutboxDiscard) ? (
				<View className="flex-row gap-2 pt-0.5">
					{echo.outbox === "exhausted" && onOutboxRetry ? (
						<Button
							label={t("mobile.session.outbox.retry")}
							variant="outline"
							size="sm"
							onPress={() => onOutboxRetry(echo.commandId)}
							testID={pendingEchoRetryId(echo.commandId)}
						/>
					) : null}
					{onOutboxDiscard ? (
						<Button
							label={t("mobile.session.outbox.discard")}
							variant="quiet"
							size="sm"
							onPress={() => onOutboxDiscard(echo.commandId)}
							testID={pendingEchoDiscardId(echo.commandId)}
						/>
					) : null}
				</View>
			) : null}
		</>
	);
	if (puttable(echo) && onPutBack) {
		return (
			<Pressable
				className="items-end px-4 py-1"
				testID={pendingEchoId(echo.commandId)}
				accessibilityRole={ROLE.button}
				onPress={() => onPutBack(echo.commandId)}
			>
				{body}
			</Pressable>
		);
	}
	return (
		<View
			className="items-end px-4 py-1"
			testID={pendingEchoId(echo.commandId)}
		>
			{body}
		</View>
	);
};

/** Memoised: the list footer that hosts these re-renders only when the echo set
 *  or the streaming flag changes, never per streamed transcript frame. */
export const PendingEchoRow = memo(PendingEchoRowImpl);

/** Every echo the session still owes, in send order, at the transcript's edge. */
export const PendingEchoRows = memo(function PendingEchoRows({
	echoes,
	streaming,
	onPutBack,
	onOutboxRetry,
	onOutboxDiscard,
	loadImage,
	surface,
}: {
	echoes: readonly PendingEcho[];
	streaming: boolean;
	/** The outbox's Retry / Discard (see `PendingEchoRow`); must be stable. */
	onOutboxRetry?: (commandId: string) => void;
	onOutboxDiscard?: (commandId: string) => void;
	/** The composer's put-back for a refused row; must be stable (the rows are
	 *  memoised on it). */
	onPutBack?: (commandId: string) => void;
	/** The session's image loader (see `PendingEchoRow`); must be stable. */
	loadImage?: ImageLoader;
	/** Where the rows are drawn (see `PendingEchoRow`). */
	surface?: "session" | "startup";
}) {
	if (echoes.length === 0) return null;
	return (
		<>
			{echoes.map((echo) => (
				<PendingEchoRow
					key={echo.commandId}
					echo={echo}
					streaming={streaming}
					onPutBack={onPutBack}
					onOutboxRetry={onOutboxRetry}
					onOutboxDiscard={onOutboxDiscard}
					loadImage={loadImage}
					surface={surface}
				/>
			))}
		</>
	);
});
