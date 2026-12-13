/**
 * Ack-on-view: the phone's half of the completion read receipt.
 *
 * This is the native mirror of the web's `use-completion-view.ts` — same gates,
 * same cadence, same refusal discipline — expressed with `AppState` and the
 * transcript's own geometry instead of `document.visibilityState` and
 * `elementFromPoint`. The rule it implements (ADR 0006 §1.3 / :367-372):
 * **only a gesture, or a result a human actually rendered, may acknowledge
 * anything** — arriving, tapping or being woken by a push is NOT a read.
 *
 * What counts as "rendered", in this app's terms:
 *
 * - the app is foregrounded (`AppState === "active"`),
 * - the session screen is the focused route,
 * - the completion is present, settled (`!streaming`), and `unseen`,
 * - the anchored completion is COMPLETE (`final && text_complete` — the web
 *   selector's `data-completion-complete` half): a settled row can still be a
 *   transport-capped prefix, and a prefix's "end" is not the end,
 * - the token and anchor exist and the attention record names THIS
 *   conversation (identity is part of the verdict, never assumed),
 * - no sheet or panel holds the screen (the web's `blocked`), and
 * - the completion's END is genuinely on screen — the anchor row's bottom
 *   inside the transcript viewport, computed from the list's measurements
 *   (`completion-visibility.ts`, fed by `TranscriptList`).
 *
 * A resolved call is not a read. A current head must settle on its exact
 * token. A displaced reply settles only at its own sequence, with the broad
 * head still unseen. Any other verdict keeps the check running. Consecutive unresolved outcomes back the 500 ms cadence off up to
 * one attempt a minute; a `409` resolves itself the same way every other
 * refusal does: the next attempt re-reads the token the CURRENT projection
 * names (the daemon wakes the projection stream on a supersede; the refusal
 * carries no state on purpose).
 *
 * No `device_id` is sent: pre-registration it is meaningless, and the scope
 * says so. No local clearing either: the visible claim is the mark clearing on
 * the repaint the daemon wakes, never an optimistic edit.
 */

import { useIsFocused } from "expo-router";
import { type RefObject, useEffect, useRef } from "react";
import { AppState } from "react-native";

import type { SessionProjection, TranscriptEntry } from "@/contracts";
import {
	ACK_CHECK_MS,
	ACK_FAILURES_BEFORE_BACKOFF,
	type AckGates,
	type AnchorReader,
	attentionRecord,
	completionAnchorEntry,
	completionForView,
	isRetained,
	mayAcknowledge,
	retryDelayMs,
	settlesCompletion,
} from "@/features/session/completion-ack";
import { entryComplete } from "@/features/session/completion-visibility";
import type { RelayEndpoints } from "@/relay";

export interface CompletionAckInput {
	sessionId: string;
	/** The session screen's own relay client — the same one the composer sends
	 *  through. `null` while there is no route. */
	endpoints: RelayEndpoints | null;
	projection: SessionProjection | null;
	/** The rows the transcript renders — the live tail AND the history the
	 *  reader paged in — so an anchor that fell out of the live frame still
	 *  resolves (`completionAnchorEntry`, issue #322). */
	entries: readonly TranscriptEntry[];
	/** A visibility reading is evidence only for the row actually measured. */
	anchorReader: RefObject<AnchorReader | null>;
	/** A sheet or panel is open (models, effort, asks, slash, todos/subagents). */
	blocked: boolean;
}

export const useCompletionAck = ({
	sessionId,
	endpoints,
	projection,
	entries,
	anchorReader,
	blocked,
}: CompletionAckInput): void => {
	/* The latest render, read per attempt rather than closed over — the desktop
	 * twin's `live.current` pattern, and the reason a superseded token heals:
	 * the attempt sends the token the CURRENT projection names. */
	const liveRef = useRef({
		sessionId,
		endpoints,
		projection,
		entries,
		anchorReader,
		blocked,
	});
	liveRef.current = {
		sessionId,
		endpoints,
		projection,
		entries,
		anchorReader,
		blocked,
	};

	const focused = useIsFocused();
	const focusedRef = useRef(focused);
	focusedRef.current = focused;

	const appActiveRef = useRef(AppState.currentState === "active");
	useEffect(() => {
		const subscription = AppState.addEventListener("change", (state) => {
			appActiveRef.current = state === "active";
		});
		return () => subscription.remove();
	}, []);

	const attention = attentionRecord(projection);
	const completion = completionForView(attention);

	/* The dependency list is FIELD-level on purpose — the web client's own list —
	 * and exhaustive-deps wants the OBJECTS (`attention`/`projection`). Listing
	 * them would be worse than the rule it satisfies: their identity changes on
	 * every frame the stream repaints, so the loop would be torn down and its
	 * refusal budget restarted constantly — the cadence exists precisely to keep
	 * a completion acknowledged ONCE, as the same completion. The fields below
	 * are the facts that make a NEW completion / a new anchor / new unseen-ness
	 * or a new conversation identity — the events this loop exists for. */
	// biome-ignore lint/correctness/useExhaustiveDependencies: see the comment above
	useEffect(() => {
		/* The loop exists only while there is something to acknowledge — the
		 * web's rule: `unseen` is the one fact the loop is ABOUT, and every other
		 * gate is asked again per attempt so a momentary flip cannot kill it. */
		if (
			completion === null ||
			projection === null ||
			projection.streaming ||
			blocked ||
			endpoints === null
		) {
			return;
		}

		let cancelled = false;
		let pending = false;
		let acknowledged = false;
		/** Consecutive unresolved outcomes, and the earliest next attempt. */
		let refusals = 0;
		let nextAttempt = 0;

		const unresolved = (reason: unknown) => {
			refusals += 1;
			if (refusals === ACK_FAILURES_BEFORE_BACKOFF) {
				console.warn(
					`[attention] could not mark ${sessionId} read after ${refusals} attempts; backing off`,
					reason,
				);
			}
			if (refusals >= ACK_FAILURES_BEFORE_BACKOFF) {
				nextAttempt = Date.now() + retryDelayMs(refusals);
			}
		};

		const check = () => {
			if (cancelled || pending || acknowledged) return;
			if (Date.now() < nextAttempt) return;
			const live = liveRef.current;
			const client = live.endpoints;
			const current = attentionRecord(live.projection);
			const observed = completionForView(current);
			const visible = live.anchorReader.current?.();
			if (
				!observed ||
				!visible ||
				visible.sessionId !== live.sessionId ||
				visible.token !== observed.token ||
				visible.anchorId !== observed.anchorId
			)
				return;
			/* The anchored row's completeness, re-read per attempt like every other
			 * gate — the transcript can change between attempts, and a row that is
			 * not loaded resolves to NOT complete (the unknown-geometry direction,
			 * by the CURRENT anchor_id). Loaded means RENDERED: paged-in history
			 * counts, not only the live frame's capped tail. */
			const anchorEntry = completionAnchorEntry(
				observed.anchorId,
				live.entries,
				live.projection?.transcript ?? [],
			);
			const gates: AckGates = {
				appActive: appActiveRef.current,
				focused: focusedRef.current,
				blocked: live.blocked,
				anchorVisible: true,
				completionComplete:
					anchorEntry !== undefined && entryComplete(anchorEntry),
				streaming: live.projection?.streaming === true,
				unseen: current?.unseen === true,
				hasToken: Boolean(observed.token),
				hasAnchor: Boolean(observed.anchorId),
				sameConversation:
					live.projection?.session_id === live.sessionId &&
					current?.conversation_id === `session/${live.sessionId}`,
				hasClient: client !== null,
			};
			if (!mayAcknowledge(gates) || client === null) return;
			pending = true;
			void client
				.seen(
					live.sessionId,
					observed.token,
					isRetained(observed) ? "human_unread" : undefined,
				)
				.then((answer) => {
					if (cancelled) return;
					/* Verify the exact observed target, never latch on resolution. */
					if (
						settlesCompletion(
							answer.attention,
							{
								conversationId: `session/${live.sessionId}`,
								...observed,
							},
							attentionRecord(liveRef.current.projection),
						)
					) {
						acknowledged = true;
					} else {
						unresolved("answer did not settle the rendered completion");
					}
				})
				.catch((error: unknown) => {
					/* A refusal is not a read. 409 `superseded_completion_token`
					 * resolves itself: the next attempt reads the token the current
					 * projection names (the daemon wakes its stream on a supersede,
					 * and the refusal deliberately carries no state). */
					unresolved(error);
				})
				.finally(() => {
					pending = false;
				});
		};

		const timer = setInterval(check, ACK_CHECK_MS);
		check();
		return () => {
			cancelled = true;
			clearInterval(timer);
		};
	}, [
		sessionId,
		endpoints,
		attention?.completion_token,
		completion?.anchorId,
		completion?.token,
		completion?.humanSequence,
		completion?.latestSequence,
		attention?.conversation_id,
		projection?.session_id,
		projection?.streaming,
		blocked,
	]);
};
