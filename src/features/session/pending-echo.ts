/**
 * Pending echoes — the client-local row for an instruction that is in flight.
 *
 * Ported from the relay's web client (`local_operator/mobile/web/src/pending-echo.ts`
 * in the Local Operator repository) so the phone and the relay reconcile a sent
 * message by the same rules. Before this, a send — and especially a STEER, the one
 * flow that exists only while a turn is running — left the user's words in the
 * composer until the daemon answered, so on a phone link a send looked like
 * nothing had happened until the message popped into the conversation. The row is
 * painted as soon as its UUID is reserved, and withdrawn or replaced the instant
 * the truth about it arrives.
 *
 * ## Reconciliation is by IDENTITY, never by words
 *
 * The key is the retry envelope's own `command_id`, and it is exact because that
 * id is ALSO the id of the user message the session will write: the relay's phone
 * route hands `message_id=command.command_id` to `Session.prompt`, the durable
 * writer keeps it as the transcript entry id, and the projection emits the row
 * with `id=message.id` — live and on replay alike. Matching on the TEXT instead
 * would take a second "yes" for the first one already on screen and never paint
 * it.
 *
 * The KIND is not part of the identity: the fold writes a phone row as `user`, as
 * `steer`, or — for a hub-envelope rewrite — as `parent_message`, all under that
 * one id (`COMMAND_ROW_KINDS`). Matching `user` alone shipped a permanent
 * duplicate on the relay's steer path.
 *
 * ## Exactly one row, structurally
 *
 * A held echo is never rendered while the transcript already carries its id (see
 * `usePendingEchoes`), so the pending row and its real row cannot both be on
 * screen in any frame — including the frame between the projection arriving and
 * the store entry being dropped. That holds whichever arrives first: a real row
 * that lands BEFORE the echo is even registered (a fast steer echo racing the
 * POST's resolution) filters the echo out on its first render.
 *
 * ## Everything that ends an echo
 *
 *   - the transcript carries the id: the real row owns the message now (drop);
 *   - the send threw and the composer is EMPTY: the draft goes back into it and
 *     the row comes down — the composer's failure line (with its Retry under
 *     the SAME envelope id when delivery is ambiguous) is the honest state;
 *   - the send threw while the reader had typed something since: the row STAYS,
 *     re-captioned as a failure (`failure`), because it is now the only place
 *     the sent words are visible — a definitive refusal discards the envelope,
 *     and overwriting the new draft would lose THAT text instead. A refused row
 *     puts itself back ahead of the draft on a tap (`putBackPendingEcho`); an
 *     unconfirmed one waits for the composer's Retry, which repaints it under
 *     the same id. (Review round 1, R1/Q1/U1 and U3: withdrawing it lost text.)
 *
 * There is deliberately NO timeout, as on the relay: a `prompt admitted` that the
 * transcript has not caught up with yet, and a steer queued for a later step, are
 * both rows the session genuinely still owes.
 *
 * Nothing is persisted: the retry envelope already survives a relaunch and the
 * composer's mount offers the retained retry. The echo is still PRIVATE content —
 * it holds what the user typed — so `clearAuthorizationData` drops it with every
 * other content-bearing store.
 */
import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import type { PromptImage, TranscriptEntry } from "@/contracts";
import {
	type ImageLoader,
	transcriptImages,
} from "@/features/session/image-cache";
import { USER_BUBBLE_FRAME_CLASS } from "@/features/session/user-bubble";
import { t } from "@/i18n";
import type { ContinuationEnvelope, ContinuationOp } from "@/relay";
import { sameImages } from "@/relay/retry-envelope";

/** One in-flight command, as the row that stands in for it needs it. */
export interface PendingEcho {
	/** The create idempotency key is not necessarily the runner's row id.
	 * A successful create owns exactly the first user turn in this new chat. */
	cloudStart?: boolean;
	/** The envelope's id, and the id the session will write its row under. */
	commandId: string;
	/** Exactly the body the envelope carries — never the live draft. */
	text: string;
	/** Recovery must never feed generated text into the ordinary slash/skill editor. */
	literalReply?: { path?: string };
	/** How many images the envelope carries. */
	imageCount: number;
	/** The receipt distinguishes a queued steer from an accepted prompt. Both
	 *  take the same bubble as their eventual transcript row. */
	op: ContinuationOp;
	/** Whether the daemon ACKNOWLEDGED the command (the POST answered 2xx): the
	 *  only thing separating "we do not know yet" from "the session has it and
	 *  has not written the row yet". */
	accepted: boolean;
	/** Set when the send threw and the row was KEPT because the reader had typed
	 *  since (see the header): `refused` — definitively not delivered, the row
	 *  is the text's only copy and puts itself back on a tap; `unconfirmed` — a
	 *  timeout or transport loss, and the retained envelope behind the composer's
	 *  Retry still holds it. Absent while the send is live. */
	failure?: "refused" | "unconfirmed";
	/** Set while the durable outbox (`outbox.ts`) owns this send after its first
	 *  attempt failed with an UNKNOWN or temporary outcome: `waiting` — it is
	 *  backing off and will try again by itself under the SAME id; `exhausted` —
	 *  it stopped trying (the keep-trying window ran out, or the failure needs the
	 *  reader) and the row offers Retry and Discard; `discarded` — the reader
	 *  tapped Discard: no more attempts, the envelope is (being) cleared, and
	 *  the row's tap puts the words back in the composer like a `refused` row
	 *  (UX round 1, U2). Its caption says the message may already have arrived,
	 *  because an earlier attempt may have been admitted. Absent for every send
	 *  the composer still owns, so the pre-outbox captions are unchanged. */
	outbox?: "waiting" | "exhausted" | "discarded";
	/** The envelope's own image objects, in envelope order. Two jobs:
	 *
	 *  - DISPLAY (operator, TestFlight 906: "the image attachment doesn't appear
	 *    optimistically with the user message so it can look like the image
	 *    didn't send until it loads a few seconds later"). The row paints the
	 *    bytes the phone already holds, rather than a count, and seeds the
	 *    transcript image cache under the id the settled row will carry
	 *    (`seedPendingEchoImages`), so handover paints the same picture with no
	 *    skeleton between.
	 *  - PUT-BACK: a `refused` row hands them back with its text
	 *    (`putBackPendingEcho`), since nothing else holds them once the envelope
	 *    is discarded.
	 *
	 *  Holding them here adds no new exposure: the envelope already holds the
	 *  same bytes for the life of the send, and `clearPendingEchoes` drops them
	 *  — and their seeded `data:` copies in the image cache — at the auth
	 *  boundary with every other content-bearing store. */
	images?: readonly PromptImage[];
}

/** The kinds a user-authored row is written under, carrying the command id the
 *  client minted (see the header). An id-only test is deliberately not used:
 *  `notice`, `tool` and `assistant` ids are minted by the session, the provider
 *  or the fold, and a collision there would retire a row the session never
 *  wrote. */
const COMMAND_ROW_KINDS: ReadonlySet<TranscriptEntry["kind"]> = new Set([
	"user",
	"steer",
	"parent_message",
]);

/** The optimistic bubble and the turn's `Thinking` bar already acknowledge a
 *  normal send and carry every in-progress phase from tap through wake, ACK,
 *  stream hand-off AND background outbox retry (`waiting`) as ONE indicator.
 *  Transient `waiting` and session-surface `sent` captions render `null`: a
 *  subtext that appears and disappears under the bubble causes layout jitter
 *  (operator report). Reserve captions for non-transient/actionable states:
 *  failures (`refused`/`unconfirmed`), outbox `exhausted`/`discarded` (which
 *  name the Retry/Discard or put-back affordance), steer queue position, and
 *  `sent` on the new-session startup surface only. */
export function pendingEchoCaption(
	echo: PendingEcho,
	streaming: boolean,
	/** Where the row is drawn. On the new-conversation home (`startup`) an
	 *  unconfirmed start has NO retry below it — by design nothing re-POSTs a
	 *  start — so its caption must not point at one (QA round 1, Q3). */
	surface: "session" | "startup" = "session",
): string | null {
	/* The failure captions name the remedy where the eye already is: the row is
	 *  what the reader watched go out, so it is where they look for what became
	 *  of it (design round 1, on the failure state). */
	if (echo.failure === "refused")
		return t("mobile.session.pending_echo.not_sent");
	if (echo.failure === "unconfirmed")
		return t(
			surface === "startup"
				? "mobile.session.pending_echo.not_confirmed_plain"
				: "mobile.session.pending_echo.not_confirmed",
		);
	/* `exhausted`/`discarded` are terminal outbox stops with their own remedy
	 *  controls: keep their status visible even without a receipt. */
	if (echo.outbox === "discarded")
		return t("mobile.session.pending_echo.discarded");
	if (echo.outbox === "exhausted")
		return t("mobile.session.pending_echo.exhausted");
	/* Background outbox retry is in-progress work already carried by the
	 *  `Thinking` bar; a second subtext below the bubble causes layout jitter
	 *  (operator request). */
	if (echo.outbox === "waiting") return null;
	if (!echo.accepted) return null;
	if (echo.op !== "steer")
		return surface === "startup" ? t("mobile.session.pending_echo.sent") : null;
	return streaming
		? t("mobile.session.pending_echo.queued_step")
		: t("mobile.session.pending_echo.queued_next");
}

/** Per session, because two conversations can each have a send in flight. */
const echoes = new Map<string, PendingEcho[]>();
const listeners = new Set<() => void>();

/** One stable empty list, so a session with no echo keeps a referentially stable
 *  snapshot (`useSyncExternalStore` compares with Object.is). */
const NONE: PendingEcho[] = [];

function emit(): void {
	for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

/** Paint the row for a held envelope. Idempotent per id: a retry of an envelope
 *  whose echo is still up must not paint a second row. A row kept as a FAILURE
 *  is the exception: the composer's Retry replays that envelope under the same
 *  id, clearing the failure caption in place while the send is live. */
export function registerPendingEcho(
	sessionId: string,
	echo: PendingEcho,
): void {
	const held = echoes.get(sessionId);
	if (held) {
		const index = held.findIndex((item) => item.commandId === echo.commandId);
		const existing = held[index];
		if (existing !== undefined) {
			if (existing.failure === undefined) return;
			const next = [...held];
			next[index] = echo;
			echoes.set(sessionId, next);
			emit();
			return;
		}
		echoes.set(sessionId, [...held, echo]);
	} else {
		echoes.set(sessionId, [echo]);
	}
	emit();
}

export function withdrawPendingEcho(
	sessionId: string,
	commandId: string,
): void {
	const held = echoes.get(sessionId);
	if (!held) return;
	const next = held.filter((item) => item.commandId !== commandId);
	if (next.length === held.length) return;
	if (next.length === 0) echoes.delete(sessionId);
	else echoes.set(sessionId, next);
	emit();
}

/** Record the daemon's acknowledgement. `op` is the op the command was finally
 *  delivered as: the send path may replay a refused prompt as a steer under the
 *  same id (or the reverse), and the row has to take the box it will settle
 *  into. A silent no-op when the echo is already gone — the transcript may have
 *  answered it first, and a steer's receipt can land after its row. */
export function markPendingEchoAccepted(
	sessionId: string,
	commandId: string,
	op?: ContinuationOp,
): void {
	const held = echoes.get(sessionId);
	if (!held) return;
	const index = held.findIndex((item) => item.commandId === commandId);
	const current = held[index];
	if (current === undefined) return;
	const nextOp = op ?? current.op;
	if (current.accepted && current.op === nextOp && current.outbox === undefined)
		return;
	const next = [...held];
	/* An outbox retry that lands is accepted like any send: its `outbox` retry
	 *  state must be cleared on the acknowledgement so `Thinking` hands over to
	 *  the normal send lifecycle. */
	const { outbox: _settled, ...rest } = current;
	next[index] = { ...rest, accepted: true, op: nextOp };
	echoes.set(sessionId, next);
	emit();
}

/** The composer surface the two helpers below move a draft through. */
export interface EchoDraft {
	/** The visible draft, trimmed, and how many images it holds — read at call
	 *  time, so text typed while the request was out is seen. */
	read(): { text: string; imageCount: number };
	clear(): void;
	restore(text: string, images: PromptImage[]): void;
	/** Put text and images back AHEAD of the current draft (a newline between
	 *  the two texts), leaving what the reader has typed since intact. */
	prepend(text: string, images: readonly PromptImage[]): void;
}

/** What `paintPendingEcho` did, for `unpaintPendingEcho` to undo. */
export interface PaintedEcho {
	commandId: string;
	/** The draft was moved out of the composer into the row. */
	movedDraft: boolean;
	/** The envelope IS the draft that was sent, but the reader edited it before
	 *  the hold resolved, so it was left in place — the composer still holds
	 *  (an edit of) these words, and a failure need not keep the row. */
	draftKeepsBody: boolean;
}

/** Paints the pending row for a just-held envelope and, when the envelope IS what
 *  the composer was sending, moves the draft out of the composer and into that
 *  row. Leaving it in both places reads as a send that had not happened — the
 *  relay's original defect.
 *
 *  A replay of a DIFFERENT body (an earlier unresolved envelope, or a Retry while
 *  the reader has typed something new) paints its row and leaves the draft:
 *  that text was not sent, and clearing it would be the loss the envelope design
 *  refuses. A new send masks the underlying editor until `onHeld`; only a
 *  durably held envelope can retire the stored draft. A retry is already held.
 *
 *  The clear also requires the composer to STILL hold exactly what was sent:
 *  `holdNew` persists and may queue behind another send, so the reader can type
 *  between the tap and this call, and that text is not in the envelope (review
 *  round 1, R3). */
export function paintPendingEcho(
	sessionId: string,
	envelope: ContinuationEnvelope,
	sent: { text: string; images: readonly PromptImage[] | undefined },
	draft: EchoDraft | null,
): PaintedEcho {
	registerPendingEcho(sessionId, {
		commandId: envelope.command_id,
		text: envelope.text,
		...(envelope.literalReply
			? { literalReply: { path: envelope.input_path } }
			: {}),
		imageCount: envelope.images?.length ?? 0,
		...(envelope.images?.length ? { images: envelope.images } : {}),
		op: envelope.op,
		accepted: false,
	});
	// A card editor retains its own text until admission. Never infer that an
	// equal-looking ordinary draft (including a provisional one) belongs to it.
	if (envelope.literalReply || !draft)
		return {
			commandId: envelope.command_id,
			movedDraft: false,
			draftKeepsBody: true,
		};
	const bodyIsDraft =
		envelope.text === sent.text && sameImages(envelope.images, sent.images);
	const visible = draft.read();
	const draftUnchanged =
		visible.text === sent.text &&
		visible.imageCount === (sent.images?.length ?? 0);
	const movedDraft = bodyIsDraft && draftUnchanged;
	if (movedDraft) draft.clear();
	return {
		commandId: envelope.command_id,
		movedDraft,
		draftKeepsBody: bodyIsDraft && !draftUnchanged,
	};
}

/** A send that threw. Where the sent words go depends on what they would
 *  displace (see the header):
 *
 *  - the composer is EMPTY: they go back into it and the row comes down, so the
 *    composer's failure line is about the text in front of the reader —
 *    `"restored"`;
 *  - the composer still holds (an edit of) them, the reader having typed
 *    between tap and hold: the row comes down, nothing is lost — `"none"`;
 *  - the reader has typed something new since: the row STAYS, captioned with
 *    `failure`, and the new draft is untouched — `"kept"`. The caller words
 *    its failure line for an EARLIER message, because the text in the composer
 *    is not the one that failed (UX round 1, U1).
 *
 *  `failure` is the composer's reading of the error: `refused` when the relay
 *  definitively did not take it (the envelope is discarded, so the row is the
 *  only copy left), `unconfirmed` when delivery is ambiguous (the retained
 *  envelope still holds it, and Retry repaints this row). */
export function unpaintPendingEcho(
	sessionId: string,
	painted: PaintedEcho | null,
	sent: { text: string; images: readonly PromptImage[] },
	draft: EchoDraft | null | "detached-reply",
	failure: "refused" | "unconfirmed",
): "none" | "restored" | "kept" {
	if (painted === null) return "none";
	if (draft === "detached-reply" && failure === "refused") {
		// A remount or later edit took away the original reply editor. Keep
		// the refused bytes in their own recoverable row, never the parked draft.
		refusePendingEcho(sessionId, painted.commandId);
		return "kept";
	}
	if (!draft || draft === "detached-reply") {
		withdrawPendingEcho(sessionId, painted.commandId);
		return "none";
	}
	const visible = draft.read();
	if (visible.text === "" && visible.imageCount === 0) {
		withdrawPendingEcho(sessionId, painted.commandId);
		draft.restore(sent.text, [...sent.images]);
		return "restored";
	}
	if (painted.draftKeepsBody) {
		withdrawPendingEcho(sessionId, painted.commandId);
		return "none";
	}
	failPendingEcho(
		sessionId,
		painted.commandId,
		failure,
		failure === "refused" ? sent.images : undefined,
	);
	return "kept";
}

/** Re-caption a row as failed, in place. A no-op when it is already gone. */
function failPendingEcho(
	sessionId: string,
	commandId: string,
	failure: "refused" | "unconfirmed",
	images: readonly PromptImage[] | undefined,
): void {
	const held = echoes.get(sessionId);
	if (!held) return;
	const index = held.findIndex((item) => item.commandId === commandId);
	const current = held[index];
	if (current === undefined) return;
	const next = [...held];
	next[index] = {
		...current,
		accepted: false,
		failure,
		...(images && images.length > 0 ? { images } : {}),
	};
	echoes.set(sessionId, next);
	emit();
}

/** The outbox's handle on a row it owns: re-caption it in place
 *  (`waiting`/`exhausted`), or clear the state when a new attempt starts. A
 *  no-op when the row is gone — the transcript may already carry it. */
export function setPendingEchoOutbox(
	sessionId: string,
	commandId: string,
	state: "waiting" | "exhausted" | "discarded" | undefined,
): void {
	const held = echoes.get(sessionId);
	if (!held) return;
	const index = held.findIndex((item) => item.commandId === commandId);
	const current = held[index];
	if (current === undefined || current.outbox === state) return;
	const next = [...held];
	const { outbox: _previous, ...rest } = current;
	next[index] = state === undefined ? rest : { ...rest, outbox: state };
	echoes.set(sessionId, next);
	emit();
}

/** The outbox's definitive refusal of a send it owned in the background: the
 *  row becomes the same `refused` row the composer leaves (tap to put back),
 *  because the envelope is discarded and the row is the text's only copy. */
export function refusePendingEcho(sessionId: string, commandId: string): void {
	setPendingEchoOutbox(sessionId, commandId, undefined);
	const echo = echoes
		.get(sessionId)
		?.find((item) => item.commandId === commandId);
	failPendingEcho(sessionId, commandId, "refused", echo?.images);
}

/** The current row for one id, or `undefined`. For the outbox's resume path,
 *  which must not repaint a row the composer already painted. */
export function pendingEchoFor(
	sessionId: string,
	commandId: string,
): PendingEcho | undefined {
	return echoes.get(sessionId)?.find((item) => item.commandId === commandId);
}

/** The tap on a `refused` row: its words (and images) go back into the
 *  composer AHEAD of whatever is there, and the row comes down — the composer
 *  is the one place a message is edited and sent from. A `discarded` outbox
 *  row (`puttable`) behaves the same: the reader chose to stop delivery, and
 *  its caption already warns that it may have arrived. A no-op for any other
 *  row: a live one is still going out, and an unconfirmed one may have been
 *  delivered, so putting it back would invite a duplicate (Retry is its path). */
export function putBackPendingEcho(
	sessionId: string,
	commandId: string,
	draft: EchoDraft,
	restoreReply?: (commandId: string, text: string, path?: string) => boolean,
): void {
	const echo = echoes
		.get(sessionId)
		?.find((item) => item.commandId === commandId);
	if (echo === undefined || !puttable(echo)) return;
	if (echo.literalReply) {
		// A blocked editor (e.g. an Ask) leaves the row available for later.
		if (restoreReply?.(commandId, echo.text, echo.literalReply.path))
			withdrawPendingEcho(sessionId, commandId);
		return;
	}
	withdrawPendingEcho(sessionId, commandId);
	draft.prepend(echo.text, echo.images ?? []);
}

/** Whether a row's tap puts its words back (see `putBackPendingEcho`). */
export const puttable = (echo: PendingEcho): boolean =>
	echo.failure === "refused" ||
	(echo.failure === undefined && echo.outbox === "discarded");

/** The composer's failure line while a `refused` row is kept: it names the
 *  EARLIER message, because the text in the composer is not what failed, and
 *  points at the row's remedy. `reason` is the relay's own receipt sentence. */
export const earlierNotSentMessage = (reason: string): string =>
	t("mobile.session.pending_echo.earlier_not_sent", { reason });

/** The acknowledgement of an earlier message while the composer holds text the
 *  reader has not sent — a Retry over a new draft, or a draft edited while the
 *  request was out. It claims only that the earlier one WENT (its row says
 *  whether it is queued), and calls the text below unsent rather than "edited":
 *  in the rapid-steer case it is the next message (UX round 1, U2). */
export const earlierWentThroughNotice = (): string =>
	t("mobile.session.pending_echo.earlier_went_through");

/** The pending row's inner box, per op: the settled bubble's frame EXACTLY
 *  (`USER_BUBBLE_FRAME_CLASS`), inner alignment included. Kept here, in a
 *  plain module, so a Node test can pin it.
 *
 *  NO `items-end` (QA round 1, Q2, PR #256). It once kept a short steer's
 *  right edge still while a wider caption sat INSIDE the box (design round 1,
 *  D1); the caption has since moved below the box, and once the box carried
 *  an image strip the class pushed a short text to the box's end edge — 181 pt
 *  right of where the settled row draws it, a jump at handover. The row
 *  around the box (`items-end`) is what aligns the bubble.
 *
 *  No hairline, the settled fill (agent review round 1, M1; design D2). The
 *  pending signal stays in ink (`ink-muted`). When present, the caption in
 *  `pending-echo-row.tsx` sits BELOW the box, on canvas: `ink-dim` and
 *  `danger` are contracted on canvas but not on `user-bubble`.
 *
 *  A steer takes the SAME box (operator report, iOS 2026-11-11): it used to be
 *  an unfilled `px-1` block, which read as bare indented text rather than the
 *  operator's own message. The `op` parameter stays so a caller still says
 *  which command the row is, but the answer no longer depends on it. */
export const pendingEchoBoxClass = (_op: ContinuationOp): string =>
	USER_BUBBLE_FRAME_CLASS;

/** The loader a pending row paints its images under when there is no session
 *  loader yet — the home's first send, before `POST /api/sessions/start` has
 *  answered with an id. It never fetches: every image it is asked for was
 *  seeded from the envelope first, and a miss is "not showable", the cache's
 *  `null`. Module-level so its cache scope is one stable identity. */
export const LOCAL_ECHO_IMAGES: ImageLoader = async () => null;

/** A `data:` source for an envelope image. The bytes are already base64 in the
 *  envelope, so this is a string join, not an encode. */
export const echoImageUri = (image: PromptImage): string =>
	`data:${image.mime_type};base64,${image.data_b64}`;

/** Seed the transcript image cache with an echo's own bytes, under the entry id
 *  and image index the SETTLED row will ask for. The id is the envelope's
 *  `command_id` (see the header), and the relay numbers a message's images by
 *  image block in order (`_image_refs_for_content`, `mobile/projection.py`),
 *  which is the envelope's order. So when the real row replaces the echo, its
 *  `TranscriptImage` peeks a settled source on its first frame: the picture
 *  stays, no skeleton, no fetch. Idempotent; never overwrites a relay answer. */
export function seedPendingEchoImages(
	loader: ImageLoader,
	echo: Pick<PendingEcho, "commandId" | "images">,
): void {
	echo.images?.forEach((image, index) => {
		/* Seeding runs on every render of the row; the URI is a copy of the whole
		 *  file, so build it only on a miss (agent review round 1, M1). */
		if (transcriptImages.peek(loader, echo.commandId, index) !== undefined)
			return;
		transcriptImages.seed(loader, echo.commandId, index, echoImageUri(image));
	});
}

/** Drop every echo on this device — for the auth boundary: a signed-out user's
 *  words must not be shown to whoever signs in next. */
export function clearPendingEchoScope(suffix: string): void {
	for (const key of echoes.keys()) if (key.endsWith(suffix)) echoes.delete(key);
	emit();
}

export function clearPendingEchoes(
	owner: "relay" | "cloud" | "all" = "all",
): void {
	/* The seeded copies of sent images outlive their echo (they are what the
	 *  settled row paints from), so they leave here even when no echo is left.
	 *  Only seeds are `data:`; a relay answer is a file or Blob URL. */
	if (owner !== "cloud")
		transcriptImages.forgetWhere((uri) => uri.startsWith("data:"));
	if (echoes.size === 0) return;
	// Only Cloud slots have both the reserved row prefix and grant suffix.
	for (const key of echoes.keys()) {
		const cloud = key.startsWith("cloud:") && key.includes("#cloud:");
		if (owner === "all" || cloud === (owner === "cloud")) echoes.delete(key);
	}
	emit();
}

/** The ids the transcript carries a user-authored row for. Exported for the
 *  home's startup rows, which reconcile against the same rule. */
export function projectedCommandIds(
	entries: readonly TranscriptEntry[],
): Set<string> {
	const ids = new Set<string>();
	for (const entry of entries) {
		if (COMMAND_ROW_KINDS.has(entry.kind)) ids.add(entry.id);
	}
	return ids;
}

/** Pure form of the hook's filter, for tests and for any caller outside React. */
export function owedPendingEchoes(
	held: readonly PendingEcho[],
	entries: readonly TranscriptEntry[],
): PendingEcho[] {
	const projected = projectedCommandIds(entries);
	const hasOpeningPrompt = entries.some((entry) => entry.kind === "user");
	return held.filter(
		(echo) =>
			!(echo.cloudStart && hasOpeningPrompt) && !projected.has(echo.commandId),
	);
}

/** The echoes this session still owes a row for — excluding any the transcript
 *  already answered, so exactly one row per command is ever on screen.
 *
 *  The session screen repaints on every streamed frame; see `live` for why the
 *  answer stays the same array until an echo actually changes. */
export function usePendingEchoes(
	sessionId: string,
	entries: readonly TranscriptEntry[],
): PendingEcho[] {
	const held = useSyncExternalStore(
		subscribe,
		() => echoes.get(sessionId) ?? NONE,
		() => echoes.get(sessionId) ?? NONE,
	);
	const projected = useMemo(() => {
		const ids = projectedCommandIds(entries);
		if (entries.some((entry) => entry.kind === "user")) {
			for (const echo of held) if (echo.cloudStart) ids.add(echo.commandId);
		}
		return ids;
	}, [entries, held]);
	/* Kept referentially STABLE while its contents are: `entries` is a new array
	 * on every streamed frame, so a plain memo would still hand the screen a new
	 * list ten times a second and re-render the footer that hosts the rows. */
	const previous = useRef<PendingEcho[]>(NONE);
	const live = useMemo(() => {
		const owed = held.filter((echo) => !projected.has(echo.commandId));
		const last = previous.current;
		if (
			owed.length === last.length &&
			owed.every((item, index) => item === last[index])
		)
			return last;
		return owed;
	}, [held, projected]);
	previous.current = live;
	/* Drop answered entries from module state. Separate from the filter on
	 * purpose: the filter makes the frame correct, this keeps a long-lived app
	 * from accumulating one dead entry per send — and stops a transcript that
	 * later loses the row (a re-cap) from resurrecting a phantom. */
	useEffect(() => {
		for (const echo of held) {
			if (projected.has(echo.commandId)) {
				withdrawPendingEcho(sessionId, echo.commandId);
			}
		}
	}, [held, projected, sessionId]);
	return live;
}
