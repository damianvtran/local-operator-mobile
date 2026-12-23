/**
 * The composer's decisions, as pure functions: which command the one primary
 * control sends, what the receipt says, and what happens to a retained
 * instruction when a send comes back ambiguous.
 *
 * The invariant this module exists to protect is `docs/relay/contract.md` § 5.1:
 * **the UUID is the identity of the body.** A typed instruction whose delivery is
 * unknown is retained under its own `command_id`, and every later attempt replays
 * those same bytes under that same id — because re-sending after an ambiguous
 * failure under a FRESH id is exactly the duplicate the envelope exists to
 * prevent. The state machine is here rather than in the component so the rule can
 * be tested without a screen, a socket or a storage adapter.
 *
 * Two behaviours are deliberately NOT here, because they need React state and
 * have no rule to get wrong: the auto-growing field's height, and the image
 * thumbnail strip.
 *
 * No React, no React Native.
 */

import type { PromptImage } from "@/contracts";
import {
	type AttachSource,
	cameraFailureLine,
	type PasteVia,
} from "@/features/session/attach-rule";
import { healthCopy, healthResumeCopy } from "@/features/session/health-copy";
import {
	SKILLS_TOO_LARGE,
	skillsTooLargeMessage,
} from "@/features/session/skills/skill-send";
import { t } from "@/i18n";
import type { ContinuationOp, RelayError } from "@/relay";
import { sameImages } from "@/relay/retry-envelope";
import { SendPreparationError } from "@/relay/send-command";

/* ------------------------------------------------------------------- copy */

/**
 * One place for every sentence the composer can say.
 *
 * The web client's own wording, kept verbatim where it exists: these are reviewed
 * product sentences, and a native port that rewords them makes the two clients
 * describe one state two ways. `U5`'s rule is the reason "earlier" is used in all
 * three places a retained instruction is named — the alert, the retry button and
 * the delivered acknowledgement — rather than "previous"/"pending"/"last".
 */
export const composerCopy = () => ({
	/* The web client's sentence here is `Message Local Operator…`, and this port
	 * shortens it ON PURPOSE: the field's content box is 166 pt on the 320 pt phone
	 * and a placeholder is one line, so the sentence renders 184 pt at 100 % text and
	 * 368 pt at 200 %. The overlay that used to clamp it cut MID-WORD inside the
	 * product name at the DEFAULT scale (`Message Local Opera…`) — truncated copy
	 * rather than an abbreviation, seen by every user at 100 % (design round 2, D2).
	 * `Message…` measures 73.3 pt at 100 % and 146.5 pt at 200 % in that box, so it
	 * fits unellipsized at every scale and the platform's own `::placeholder` paints
	 * it — see `Textarea` for why the overlay was dropped rather than kept. The
	 * trailing ellipsis is the design's own convention for this field (the § 12 mock
	 * ends the sentence the same way) and is what distinguishes it from the field's
	 * visible `label`, which is also the word `Message`. */
	placeholder: "Message…",
	/** A send that could not reach the runtime at all. Never the raw fetch error:
	 *  "Load failed" was a shipped first impression (U3). */
	continuationError: "Couldn’t continue this conversation. Try again.",
	/** Only for a steer, where a live turn is the context. */
	steerError: "Couldn’t send this instruction. Try again.",
	/** The retained envelope is older than the visible draft. */
	retainedError:
		"An earlier instruction may have been delivered. Retry that earlier instruction before sending your current draft.",
	retryLabel: "Retry earlier instruction",
	retryPreparationFailed: t("mobile.session.composer.retry_not_sent_storage"),
	retryDisabledHint: "Resolve the earlier instruction first.",
	/** A positive outcome, so it renders in the success roles, never the danger
	 *  container the failure alert uses (D11). */
	/** The reuse case: the typed text was NOT sent as a new instruction. */
	reusedDraftNotice:
		"An earlier message was still unsent, so it went first. Your new text was not sent — it is below, ready when you are.",
	/* The delivered-earlier acknowledgement is catalogue copy now:
	 *  `earlierWentThroughNotice` in `pending-echo.ts` (UX round 1, U2). */
	/** An ended session is NOT a dead composer: a send REOPENS it (the daemon
	 *  wakes a host for a prompt with no live entry), so the primary stays
	 *  enabled. The failure sentence below is the web client's own
	 *  `relay.health.*` string (#3008), kept verbatim. The placeholder is the
	 *  standard `placeholder` above in every state: the operator retired the
	 *  ended-only "Send to reopen in your home folder…" (2026-11-11), since the
	 *  header's status word already says the session ended. The old
	 *  "Start a new one from the sessions list" sentence is gone: nothing reads
	 *  it once the ended state stopped disabling (review round 1, n1). */
	/** The ended sentences below are READ FROM THE CATALOGUE, not restated
	 *  (review round 3, M2 / QA Q12 / UX U14 / design D12): this file used to
	 *  hold literal copies, and the copies were what rendered — so a locale wave
	 *  would have missed them. `check-strings` could not catch it either: it
	 *  treats an exact mirror of a catalogue value as a deliberate one, and it
	 *  scans only `-copy.ts` modules. Reading the value makes divergence
	 *  impossible rather than merely detectable. */
	/** The send-failure sentence when reopening an ended session failed. The two
	 *  honest remedies are send again, or Resume from the header's status sheet —
	 *  the same sentence the sheet's own failure uses. */
	endedSendFailed: healthCopy()["relay.health.ended_send_failed"],
	/** The send-failure sentence when the session DID reopen (or was live) but
	 *  the stored model/effort was refused, so the message was held back. Kept
	 *  apart from `endedSendFailed`, whose "tap Ended" remedy no longer exists
	 *  once the header reads Live/Idle (PR #350 D2/U1). It ends on a
	 *  button-neutral "try again" because it shows on two paths with different
	 *  working controls: after Send (Send enabled) and after Retry of a held
	 *  instruction (Send disabled, the card's Retry works) — naming either
	 *  button would be false on the other path (PR #353 U1). */
	settingsNotApplied: t("mobile.session.composer.settings_not_applied"),
	/** Under the composer while a send to an ENDED session is in flight: the
	 *  send IS the reopen and the daemon's engage takes seconds, so "…" on the
	 *  button alone said nothing (UX round 1, U2). The same acceptance line the
	 *  health sheet shows after Resume, so one act has one sentence. */
	reopening: healthResumeCopy().reopening,
	/** The retry button under `endedSendFailed`: the sentence's own verb, so the
	 *  reader is not told to "Try again" beside a button that says something
	 *  else. The generic envelope case keeps `retryLabel`. */
	endedRetryLabel: "Try again",
	/** The resume affordance, driven by `stop_reason === "aborted"` (the wire
	 *  fact), never by `streaming` — a turn that completes also stops streaming,
	 *  and only an aborted one should offer to resume. */
	resumeLabel: "Retry earlier instruction",
	attaching: "Attaching…",
	/** A picked image that could not be read. Said, never swallowed: collapsing it
	 *  into "nothing attached" tells the reader nothing happened when their image
	 *  was lost. */
	attachError: "Couldn’t attach that image. Try again.",
	/** The paste affordance found no image to attach. Deliberately reports only the
	 *  OUTCOME: `getImageAsync` answers `null` both for an empty clipboard and for
	 *  an iOS 16+ paste denial, and the platform offers no way to tell them apart
	 *  (`attach.ts`), so a sentence about the clipboard's CONTENTS would be false
	 *  for the denial arm. */
	pasteEmpty: "No image was pasted. Copy an image, then try again.",
});

/**
 * An ended-session reopen error owns the existing combined card, but a local
 * retry failure says nothing about the original command's delivery. Keep that
 * uncertainty and its explicit earlier-instruction target visible in both modes.
 * This projection is shared with real-hook regressions so their assertions cover
 * the labels the component actually selects, not just the receipt classification.
 */
export const composerFeedback = ({
	ended,
	error,
	retainedMessage,
}: { ended: boolean } & Record<"error" | "retainedMessage", string | null>) => {
	const reopenFailure =
		ended &&
		retainedMessage !== null &&
		error === composerCopy().endedSendFailed;
	return {
		retainedText: reopenFailure ? error : retainedMessage,
		errorText: reopenFailure ? null : error,
		retryLabel: reopenFailure
			? composerCopy().endedRetryLabel
			: composerCopy().retryLabel,
	};
};

/** The accessible name for a short visible action: the full sentence when it
 *  already contains the visible word, else the word then the sentence. The
 *  visible label must be IN the name (label-in-name, U-10) in every locale, and
 *  a translation of "Retry earlier instruction" is not obliged to start with
 *  the translation of "Retry". */
export const noticeActionName = (label: string, sentence: string): string =>
	sentence.toLocaleLowerCase().includes(label.toLocaleLowerCase())
		? sentence
		: `${label}, ${sentence}`;

/**
 * The error line for an attach that failed after the reader chose a source.
 *
 * The camera gets its own sentence because its failures are different facts: a
 * photo library pick that fails lost an image the reader already chose ("Couldn't
 * attach that image"), while a camera failure is usually that the camera never
 * opened (Android with no camera app, access revoked between the permission
 * check and the launch) — telling that reader their "image" failed to attach
 * describes an image that never existed.
 */
export const attachFailureLine = (
	source: AttachSource,
	failure: unknown,
): string =>
	source === "camera" ? cameraFailureLine(failure) : composerCopy().attachError;

/**
 * The line for a paste that came back with no image.
 *
 * `getImageAsync` answers `null` for an empty clipboard AND for an iOS "Don't
 * Allow" on the paste prompt, so the sheet's Paste row can only name the outcome
 * (`pasteEmpty`). The chip is different: it is only offered while `hasImages` is
 * true, so on iOS an empty answer to a chip press is almost always the DENIAL,
 * and "Copy an image" sends the reader after something they already did (UX
 * review round 1, U3). Android has no paste prompt, so a chip miss there is the
 * image having gone, which `pasteEmpty` already says.
 *
 * The sheet's Paste row on iOS (2026-11-22 design consult): an empty answer is
 * either an empty clipboard or a refusal, and the reader cannot tell which, so
 * the line names both remedies — copy an image, and choose Allow Paste if the
 * system asks (`paste.empty_ios`). `pasteEmpty` was true but left a reader who
 * had just refused the prompt with only "copy an image".
 */
export const pasteNothingLine = (via: PasteVia, os: string): string => {
	if (os !== "ios") return composerCopy().pasteEmpty;
	return via === "offer"
		? t("mobile.composer_input.paste.denied")
		: t("mobile.composer_input.paste.empty_ios");
};

/* ------------------------------------------------------------------- the op */

/** Which op the primary control sends, from the one fact that decides it. */
export const chooseOp = (streaming: boolean): ContinuationOp =>
	streaming ? "steer" : "prompt";

/* --------------------------------------------------------------- the control */

export interface PrimaryControl {
	kind: "send" | "steer";
	/** The visible label. The control's geometry does NOT change with it: the
	 *  width is pinned at the render site, because a control that grows when its
	 *  label changes moves the thing under the thumb about to press it
	 *  (`components.md` § 12). */
	label: string;
	op: ContinuationOp;
	disabled: boolean;
	accessibilityLabel: string;
}

export interface ComposerControls {
	primary: PrimaryControl;
	/** Layout only. A busy retained visit keeps its Stop slot beside the primary;
	 *  the screen owns the authority to enable it. */
	stopVisible: boolean;
	/** A send is in flight: the primary reads `…` and is disabled. */
	sending: boolean;
	/** Whether a send could go out if there were something to send: the primary's
	 *  disabled test WITHOUT the empty-draft check. ↑ (send now) is offered on this,
	 *  because the words it sends do not exist yet when it is pressed. */
	sendReady: boolean;
	/** True while the × clear must stay disabled: an attachment read or a durable
	 *  prompt/retry in flight. A slash command in flight does not block it. */
	clearBlocked: boolean;
	/** Why the primary is disabled, when the reason is one the reader must be
	 *  told. `null` when it is disabled for the self-evident reason (no draft). */
	disabledReason: string | null;
	/** Pressing the primary ARMS (or disarms) the draft instead of sending it:
	 *  the outbox's healthy first attempt is in flight and this composer may
	 *  queue one second message behind it. No id is minted, nothing is written. */
	arm: boolean;
	/** The draft is armed; the primary shows it. */
	armed: boolean;
	/** The session's health verdict is ENDED. Carried explicitly because the
	 *  primary stays ENABLED (a send reopens the session), so a reader of these
	 *  controls cannot infer it from `disabledReason` any more — the composer's
	 *  own state marker and the placeholder both read this field. */
	ended: boolean;
}

export interface ComposerControlInput {
	/** Drafts survive refusal; their presence must not authorize a write without admission. */
	connected?: boolean;
	/** The screen shows the warm-cache frame (`runtime.hydrated`), not a live
	 *  one. A cached frame must never be sendable: the content may be minutes
	 *  old, and its `streaming` is forced false, so a send would be `prompt`
	 *  even while the desktop turn is still running (PR #246 R1/Q1-1). */
	cached?: boolean;
	/** Back retained a frame, but this visit hasn't confirmed which turn is current. */
	awaitingVisit?: boolean;
	streaming: boolean;
	hasDraft: boolean;
	hasImages: boolean;
	/** A send is in flight. */
	sending: boolean;
	/** An instruction is retained whose delivery is unknown. */
	envelopePending: boolean;
	/** The phase of the durable outbox's (`outbox.ts`) earlier send on this
	 *  session, or absent/`null` when it owns none. Any phase blocks the primary
	 *  like `envelopePending` (one unresolved instruction per session), and the
	 *  hint matches what the ROW says (UX round 1, U3 / review R6): still
	 *  sending → wait; stopped (`failed`) → Retry or Discard it above; being
	 *  discarded → a moment. Typed inline so this module stays free of the
	 *  outbox import. */
	outboxPhase?: "sending" | "waiting" | "failed" | "discarding" | null;
	/** This composer may ARM a second message while its first is in flight: the
	 *  session's own editor only (a child's composer and a reply editor send
	 *  nothing a queue could safely hold). */
	queueable?: boolean;
	/** The in-flight send's command id is known (the outbox entry carries it).
	 *  Arming remembers that id so the drain can tell an acknowledged first send
	 *  from a refused one; until `onHeld` publishes it there is nothing to bind
	 *  the armed draft to, so the arrow is not offered. Omitted = known. */
	inflightKnown?: boolean;
	/** The draft in front of the reader is armed to go out once the earlier
	 *  message is acknowledged (`use-composer.ts`). */
	armed?: boolean;
	/** The draft is a command the phone runs itself (bare `/model`). Pressing the
	 *  primary sends nothing, so nothing that blocks a send disables it. */
	localCommand?: boolean;
	/** The session's health verdict is ENDED (from the dot, not just
	 *  `projection.ended`): a send REOPENS it, so the primary is NOT disabled
	 *  for this. Retained in the input because the placeholder and the send-
	 *  failure sentence read it, and because an ended session suppresses the
	 *  aborted-turn Resume affordance (the health sheet owns Resume now). */
	ended: boolean;
	/** Whether the × clear must stay disabled: an attachment read or a durable
	 *  prompt/retry in flight. Omitted, falls back to `sending`. */
	clearBlocked?: boolean;
}

/** What a press-time visit check is asked: `true` a turn action that needs the
 *  projection (steer), `false` an ordinary send that may precede any frame, and
 *  `"ended-prompt"` the waking prompt of an ended, live, non-streaming session
 *  (`endedPromptSendable`), which needs no snapshot. */
export type VisitMode = boolean | "ended-prompt";

/**
 * Whether an ENDED conversation may send without waiting for its snapshot.
 *
 * Invariant: a send to an ended session is a `prompt` that the relay wakes
 * (the daemon's prompt-wake path), so what it needs from the screen is only
 * that the "ended" verdict is LIVE. `cached` is the warm-cache frame
 * (`runtime.hydrated`), whose verdict can be minutes old: a cached "ended" must
 * never unlock a send, because the desktop may have resumed the turn since. A
 * streaming screen is never in this mode (a steer needs the turn's authority).
 * If a live "ended" is itself stale, the relay answers `422 already streaming`
 * and `reconciledOp` replays it as a steer under the same id, so the worst case
 * is a reconciled op, not a lost or duplicated message.
 * Pinned by `composer.test.ts` and `use-composer-queue.test.ts` (cached+ended
 * fenced, live ended sends, streaming never).
 */
export const endedPromptSendable = (input: {
	ended: boolean;
	streaming: boolean;
	cached?: boolean;
}): boolean => input.ended && !input.streaming && input.cached !== true;

/**
 * The send / steer / stop morph (`components.md` § 12), in one function.
 *
 * The morph is the COMMAND, not the glyph: the same control, in the same place,
 * sends `prompt` when the session is idle and `steer` when a turn is running.
 * That is the part a naive port gets wrong by reading `streaming` at a different
 * moment than the send does — so the op is computed here, once, and handed to the
 * sender rather than recomputed at the call site.
 */
export const composerControls = (
	input: ComposerControlInput,
): ComposerControls => {
	const op = chooseOp(input.streaming);
	const hasContent = input.hasDraft || input.hasImages;
	/* An unresolved instruction blocks the primary: sending a second, differently
	 * keyed instruction while the first may already be admitted is the duplicate
	 * hazard, and the disabled control must say why (U4). */
	const outboxPhase = input.outboxPhase ?? null;
	const blocked = input.envelopePending || outboxPhase !== null;
	/* A retry with an EMPTY draft is sendable on the reference client (it replays
	 * the envelope's own bytes), and it is the reason the check below is not simply
	 * `!hasContent`: but the primary is deliberately NOT that control. The retry
	 * lives on its own control in the alert, so the primary stays disabled and its
	 * hint says which act resolves it — one control, one meaning. */
	/* An ended session is deliberately NOT in this sum: a send reopens it (the
	 *  daemon's prompt-wake path), so disabling the primary would refuse the one
	 *  action that brings the session back. The reader is told what a send does
	 *  by the placeholder, not by a dead control. */
	const cached = input.cached === true;
	const awaitingVisit = input.awaitingVisit === true;
	/* `awaitingVisit` fences a send until the snapshot confirms which turn is
	 * current; an ended, non-streaming, live frame has no turn to confirm. */
	const visitFenced = awaitingVisit && !endedPromptSendable(input);
	const sendReady =
		input.connected !== false &&
		!cached &&
		!visitFenced &&
		!input.sending &&
		!blocked;
	const local = input.localCommand === true;
	/* A second message while the first is in its healthy in-flight attempt
	 * (`outboxPhase === "sending"`) may be ARMED: outbox.ts keeps ONE send per
	 * conversation, so arming writes nothing and mints no id; the hook sends it
	 * as a normal send after the first is acknowledged. Not offered for `waiting`
	 * / `failed` / `discarding` (those keep their lines), though an already-armed
	 * draft stays armed through `waiting`. */
	const arm =
		!local &&
		input.queueable === true &&
		input.inflightKnown !== false &&
		outboxPhase === "sending" &&
		hasContent &&
		input.connected !== false &&
		!cached &&
		!visitFenced;
	const armed = input.armed === true && hasContent;
	const disabled = arm || local ? false : !sendReady || !hasContent;
	return {
		primary: {
			kind: input.streaming ? "steer" : "send",
			// `↑` whatever the op: the spec's morph is "same control, same place,
			// different command". The word lives in the accessible label, not on the
			// face, because a 96 pt "Steer" pill squeezed the field at 320 pt until its
			// placeholder broke mid-word (captured frame, iphone-se).
			label: input.sending && !arm ? "…" : "↑",
			op,
			disabled,
			accessibilityLabel: arm
				? armed
					? t("mobile.session.outbox.composer_disarm")
					: t("mobile.session.outbox.composer_arm")
				: input.sending
					? "Sending"
					: input.streaming
						? "Steer the running turn"
						: "Send message",
		},
		stopVisible: input.streaming && input.connected !== false && !cached,
		sending: input.sending,
		sendReady,
		/* A durable send owns its draft snapshot; a slash command does not, so
		 * the reader's clear stays available while one is in flight. */
		clearBlocked: input.clearBlocked ?? input.sending,
		/* On an ENDED session the retained card already carries the one sentence
		 *  (the ended one) and its Retry; a third line saying "resolve the
		 *  earlier instruction first" under it was the stack UX U7 / design D5
		 *  measured. */
		/* A cached frame says WHY the primary is dead (design D2): the same
		 *  "Reconnecting" the header dot already reads, so the two never disagree
		 *  and no new copy is minted. Only with a draft — an empty field is the
		 *  self-evident case, and the hint would sit under every cold open. */
		/* Invariant: a primary that is disabled while the reader has content says
		 *  why, with two exemptions. (1) The hook's own `sending` (face `…`, one
		 *  round trip): the control is busy, not blocked. (2) An ENDED session with
		 *  a retained envelope and nothing in the outbox: the retained card already
		 *  carries the one sentence (see the `blocked && !input.ended` arm below).
		 *  Outbox lines need content too (an empty box shows none: the pending row
		 *  already carries the caption). A queueable composer's healthy first
		 *  attempt (`sending`) is the armable state and is enabled, so it needs no
		 *  line; a NON-queueable one (child composer, reply editor) cannot arm, so
		 *  it says to wait. An armed draft keeps its own line through every phase
		 *  except `failed` / `discarding`, which keep theirs. */
		disabledReason: local
			? null
			: armed && outboxPhase !== "failed" && outboxPhase !== "discarding"
				? t("mobile.session.outbox.composer_armed")
				: hasContent && outboxPhase === "failed"
					? t("mobile.session.outbox.composer_stopped")
					: hasContent && outboxPhase === "discarding"
						? t("mobile.session.outbox.composer_discarding")
						: hasContent &&
								(outboxPhase === "waiting" ||
									(outboxPhase === "sending" && input.queueable === false))
							? t("mobile.session.outbox.composer_wait")
							: outboxPhase === null && blocked && !input.ended
								? composerCopy().retryDisabledHint
								: hasContent &&
										(cached || visitFenced || input.connected === false)
									? healthCopy()["relay.health.reconnecting"]
									: null,
		arm,
		armed,
		ended: input.ended,
	};
};

/* -------------------------------------------------------------- the envelope */

/** What a send's outcome means for the READER. */
export type SendReceipt =
	/** No dispatch began; preserve both the draft and any older retained envelope. */
	| { kind: "not-sent"; message: string }
	/** Delivery is unknown. Keep the envelope and offer the retry. */
	| { kind: "ambiguous"; message: string }
	/** A pre-admission rejection. Clear the envelope; a replay is never useful. */
	| { kind: "rejected"; message: string }
	/** `401`: the identity that owned the envelopes is gone. Clear them all. */
	| { kind: "sign-out"; message: string };

/**
 * Read a failure into the sentence the reader sees and the class of outcome it is.
 *
 * This deliberately does NOT decide the envelope's fate. That decision belongs to
 * `settleOutcomeFromError`, which maps the same `RelayError` onto the store's own
 * four outcomes — the store already knows the status table, and a second copy of
 * it here is how one failure ends up with two rules. What this function owns is the
 * wording, because wording is a product decision and the store has no opinion on it.
 */
export const receiptForError = (
	error: RelayError,
	/** The op that was SENT, when the caller knows it. A steer's failure always
	 *  reads as the steer sentence: keying the fallback on the error class alone
	 *  told a reader steering a live turn "Couldn’t continue this conversation"
	 *  for every transport failure (TestFlight 578, while the header said
	 *  Working). Omitted, the class decides, as before. */
	op?: ContinuationOp,
): SendReceipt => {
	if (error.code === "image_too_large")
		return {
			kind: "rejected",
			message: t("mobile.session.composer.images_too_large"),
		};
	if (error instanceof SendPreparationError) {
		return {
			kind: "not-sent",
			message: t("mobile.session.composer.not_sent_storage"),
		};
	}
	/*
	 * The sentence, in the order the three sources deserve to be trusted:
	 *
	 *   1. `detail` — the GATEWAY's own sentence, written for a phone and already
	 *      reviewed (`RELAY_DETAIL`). It is the product's vocabulary.
	 *   2. `serverError` — the relay's or the edge's own `error` string / body text,
	 *      which is also product copy ("Tunnel temporarily unavailable").
	 *   3. the product's own sentence for the class.
	 *
	 * `error.message` is deliberately NOT in that list, and neither is
	 * `displayableMessage()` — which falls back to it. A transport error's message is
	 * the RUNTIME's prose ("Load failed", "Failed to fetch", a platform string), and
	 * surfacing it was a shipped first impression of a failure (U3). A class with no
	 * relay-supplied sentence gets the product's words instead.
	 */
	/* A skill set over the relay's body budget is a REFUSAL WITH A REMEDY, not a
	 * transient failure. Keyed on the wire's typed code, so the sentence survives
	 * the relay rewording its own prose, and localized rather than the relay's
	 * English `error` string. */
	const message =
		error.code === SKILLS_TOO_LARGE
			? skillsTooLargeMessage()
			: /* The two relay-supplied fields, filtered the way the error layer's own
				 * accessor filters them (`relay/errors.ts` `displayableMessage`): trimmed,
				 * EMPTY rejected, and markup rejected. `??` alone was weaker than the rule
				 * this cites — it does not fall through on `""`, and an HTML body
				 * (`<html><body>502 Bad Gateway</body></html>`) is an ordinary relay answer
				 * the accessor's docblock names explicitly.
				 *
				 * Deliberately NOT the accessor itself: it falls back to `error.message`, and
				 * for this path the fallback is the composer's OWN sentence for the op — a
				 * receipt that reads "Load failed" was a shipped first impression (U3). The
				 * banner's copy is a different question from a receipt's, so it is a
				 * different call. */
				([error.detail, error.serverError]
					.map((value) => value?.trim() ?? "")
					.find((value) => value !== "" && !value.startsWith("<")) ??
				(op === "steer" || error.kind === "ambiguous-delivery"
					? composerCopy().steerError
					: composerCopy().continuationError));
	if (error.envelope === "clear-all") return { kind: "sign-out", message };
	if (error.envelope === "keep") return { kind: "ambiguous", message };
	return { kind: "rejected", message };
};

/**
 * Read a `200` acknowledgement.
 *
 * `duplicate` is not on the wire — the relay maps the runtime's ack to
 * `{"ok": true, "detail": "..."}` and the flag is lost — so the client derives it
 * from the one sentence the contract says it will see, and treats it as a SUCCESS
 * either way. It matters only for the receipt's wording: "already admitted" means
 * the reader's instruction is in the transcript and no second row was created
 * (§ 5.2), which is the outcome they wanted.
 */
/* ------------------------------------------------------- the draft after an ack */
/** The sentence for a failure whose outcome is ambiguous and which arrived while
 *  a turn was running. A live steer reads differently from a fresh prompt, because
 *  "couldn't send this instruction" and "couldn't continue this conversation" are
 *  two different expectations about what the session was doing. */
export const ambiguousMessage = (streaming: boolean): string =>
	streaming ? composerCopy().steerError : composerCopy().continuationError;

/* ------------------------------------------------------- the draft after an ack */

export interface DraftPayload {
	text: string;
	images?: PromptImage[];
}

/**
 * Whether the acknowledged envelope is the instruction the reader can still see.
 *
 * This is the `U1`/D11 case: the retained envelope predates an edit, so the ack
 * proves THAT instruction was delivered and says nothing about the draft in front
 * of the reader. Comparing them is what keeps the app from clearing a draft the
 * owner never sent — an acknowledgement presented as delivery of content the
 * server never received.
 *
 * Images are compared as the wire form, in order: the same bytes in the same
 * order is the same instruction.
 */
export const acknowledgedCurrentDraft = (
	envelope: DraftPayload,
	current: DraftPayload,
): boolean => {
	if (envelope.text !== current.text) return false;
	return sameImages(envelope.images, current.images);
};

/* --------------------------------------------------------------- attachments */

/**
 * The unit the reader sees for an attachment's cost, before send.
 *
 * Base64 is the wire form and is 4/3 of the bytes plus padding, so a reader shown
 * the encoded length would be shown a number a third too large. The estimate is
 * labelled as one for that reason.
 *
 * Anything under 1 KB reports `< 1 KB`, never `0 KB`: a rounded-to-zero size
 * beside a visible image reads as a broken or empty attachment (design round 1,
 * D58-2).
 */
export const attachmentLabel = (image: PromptImage): string => {
	const encoded = image.data_b64.length;
	const bytes = Math.floor((encoded * 3) / 4);
	const kb = bytes / 1024;
	const size =
		kb >= 1024
			? `${(kb / 1024).toFixed(1)} MB`
			: kb < 1
				? "< 1 KB"
				: `${Math.round(kb)} KB`;
	const kind = image.mime_type.replace("image/", "").toUpperCase();
	return `${kind} · ${size}`;
};

/**
 * The long edge a phone photo is downscaled to before upload.
 *
 * 1568 px is the session's own bound, and matching it here means the rebound the
 * runtime would otherwise do on the way in costs no pixels (`components.md` § 12).
 * The web client's canvas path, reproduced natively by the attachment component.
 */
export const MAX_IMAGE_EDGE = 1568;
