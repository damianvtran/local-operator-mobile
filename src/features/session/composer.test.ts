import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";
import {
	acknowledgedCurrentDraft,
	attachmentLabel,
	composerControls,
	composerCopy,
	composerFeedback,
	endedPromptSendable,
	noticeActionName,
	receiptForError,
} from "@/features/session/composer";
import { healthCopy } from "@/features/session/health-copy";
import { ENGLISH_CATALOGUE, t } from "@/i18n";
import { RelayError } from "@/relay";

/**
 * The composer's state machine and its two error-taxonomy decisions.
 *
 * Everything here is a rule that a screen cannot state and a reviewer cannot see:
 * which command one control sends, why it is disabled, and whether an
 * acknowledgement is allowed to clear the draft in front of the reader.
 */

describe("receipt rendering preserves command certainty", () => {
	it.each([false, true])(
		"keeps fresh unsent storage errors visible without an older envelope (ended=%s)",
		(ended) => {
			const message = "Not sent. Local preparation failed.";
			const feedback = composerFeedback({
				ended,
				error: message,
				retainedMessage: null,
			});
			expect(feedback.retainedText).toBeNull();
			expect(feedback.errorText).toBe(message);
		},
	);

	it("retains the existing combined ended reopen failure and its action", () => {
		const feedback = composerFeedback({
			ended: true,
			error: composerCopy().endedSendFailed,
			retainedMessage: composerCopy().retainedError,
		});
		expect(feedback.retainedText).toBe(composerCopy().endedSendFailed);
		expect(feedback.errorText).toBeNull();
		expect(feedback.retryLabel).toBe(composerCopy().endedRetryLabel);
	});

	it("keeps a postdispatch uncertain receipt and earlier-instruction recovery", () => {
		const message = receiptForError(
			new RelayError("transport", "lost ack"),
			"steer",
		).message;
		const feedback = composerFeedback({
			ended: false,
			error: message,
			retainedMessage: composerCopy().retainedError,
		});
		expect(feedback.errorText).toBe(message);
		expect(feedback.retainedText).toBe(composerCopy().retainedError);
		expect(feedback.retryLabel).toBe(composerCopy().retryLabel);
	});
});

describe("the send/steer morph", () => {
	it("keeps one control in one place through every state", () => {
		const base = {
			hasDraft: true,
			hasImages: false,
			sending: false,
			envelopePending: false,
			ended: false,
		};
		const idle = composerControls({ ...base, streaming: false });
		const live = composerControls({ ...base, streaming: true });

		// The COMMAND changes and the label changes; nothing about the geometry does,
		// which is why the width is pinned at the render site.
		expect(idle.primary.op).toBe("prompt");
		expect(live.primary.op).toBe("steer");
		expect(idle.primary.kind).toBe("send");
		expect(live.primary.kind).toBe("steer");
		// Stop exists exactly while a turn runs.
		expect(idle.stopVisible).toBe(false);
		expect(live.stopVisible).toBe(true);
	});

	it("is send-ready with an empty draft (↑ sends words that do not exist yet), but not when a send could not go", () => {
		const base = {
			streaming: false,
			hasDraft: false,
			hasImages: false,
			sending: false,
			envelopePending: false,
			ended: false,
		};
		const empty = composerControls(base);
		expect(empty.primary.disabled).toBe(true);
		expect(empty.sendReady).toBe(true);
		for (const delta of [
			{ sending: true },
			{ envelopePending: true },
			{ connected: false },
			{ cached: true },
			{ awaitingVisit: true },
		])
			expect(
				composerControls({ ...base, ...delta }).sendReady,
				JSON.stringify(delta),
			).toBe(false);
	});

	it("disables an empty draft and says nothing about it, because nothing is wrong", () => {
		const empty = composerControls({
			streaming: false,
			hasDraft: false,
			hasImages: false,
			sending: false,
			envelopePending: false,
			ended: false,
		});
		expect(empty.primary.disabled).toBe(true);
		expect(empty.disabledReason).toBeNull();
	});

	it("treats an attachment as content, so a caption-less image can be sent", () => {
		const imageOnly = composerControls({
			streaming: false,
			hasDraft: false,
			hasImages: true,
			sending: false,
			envelopePending: false,
			ended: false,
		});
		expect(imageOnly.primary.disabled).toBe(false);
	});

	it("blocks the primary while an instruction's delivery is unknown, and names why", () => {
		const blocked = composerControls({
			streaming: false,
			hasDraft: true,
			hasImages: false,
			sending: false,
			envelopePending: true,
			ended: false,
		});
		// A second, differently keyed instruction sent while the first may already be
		// admitted is the duplicate the envelope exists to prevent.
		expect(blocked.primary.disabled).toBe(true);
		expect(blocked.disabledReason).toBe(composerCopy().retryDisabledHint);
	});

	it("reads `…` while sending, so the reader is told the control is busy", () => {
		const sending = composerControls({
			streaming: false,
			hasDraft: true,
			hasImages: false,
			sending: true,
			envelopePending: false,
			ended: false,
		});
		expect(sending.primary.label).toBe("…");
		// The face is the glyph in every non-sending state; the op is in the
		// accessible label, which is what a screen reader and Maestro both read.
		expect(
			composerControls({
				streaming: true,
				hasDraft: true,
				hasImages: false,
				sending: false,
				envelopePending: false,
				ended: false,
			}).primary.accessibilityLabel,
		).toBe("Steer the running turn");
		expect(sending.sending).toBe(true);
	});

	it("keeps the primary ENABLED on an ended session, because a send reopens it", () => {
		const ended = composerControls({
			streaming: false,
			hasDraft: true,
			hasImages: true,
			sending: false,
			envelopePending: false,
			ended: true,
		});
		// A send to an ended session is itself resume-then-send (the daemon wakes a
		// host for a prompt with no live entry), so the primary is the way back —
		// disabling it would refuse the one action that revives the session. The
		// placeholder stays the standard one; the header's status says "Ended".
		expect(ended.primary.disabled).toBe(false);
		expect(ended.disabledReason).toBeNull();
	});

	it("an ended session with an unresolved instruction still blocks on the instruction, without a third sentence", () => {
		// Both can be true at once. The retained instruction is the thing that
		// blocks a second send (the duplicate hazard), so the primary stays
		// disabled. But on an ended session the retained card already carries the
		// ended sentence and the one Retry; "Resolve the earlier instruction first"
		// under it was the third stacked message UX U7 / design D5 measured.
		const both = composerControls({
			streaming: false,
			hasDraft: true,
			hasImages: false,
			sending: false,
			envelopePending: true,
			ended: true,
		});
		expect(both.primary.disabled).toBe(true);
		expect(both.disabledReason).toBeNull();
		// A live session keeps the hint: there it is the only sentence that says
		// why the primary is dead.
		expect(
			composerControls({
				streaming: false,
				hasDraft: true,
				hasImages: false,
				sending: false,
				envelopePending: true,
				ended: false,
			}).disabledReason,
		).toBe(composerCopy().retryDisabledHint);
	});
});

describe("an acknowledgement clears the draft only when it IS the draft", () => {
	it("clears when the acknowledged bytes are what the reader sees", () => {
		expect(
			acknowledgedCurrentDraft(
				{ text: "run the tests" },
				{ text: "run the tests" },
			),
		).toBe(true);
	});

	it("keeps an edit made while the request was in flight", () => {
		// The ack proves the OLD instruction was delivered and says nothing about the
		// text now on screen; clearing it would discard work the reader never sent.
		expect(
			acknowledgedCurrentDraft(
				{ text: "run the tests" },
				{ text: "run the tests and the linter" },
			),
		).toBe(false);
	});

	it("treats a different attachment set as a different instruction", () => {
		const image = { data_b64: "AAAA", mime_type: "image/png" };
		expect(
			acknowledgedCurrentDraft(
				{ text: "look", images: [image] },
				{ text: "look", images: [] },
			),
		).toBe(false);
		// Order is part of the identity: the wire carries a list.
		expect(
			acknowledgedCurrentDraft(
				{
					text: "look",
					images: [image, { data_b64: "BBBB", mime_type: "image/png" }],
				},
				{
					text: "look",
					images: [{ data_b64: "BBBB", mime_type: "image/png" }, image],
				},
			),
		).toBe(false);
	});
});

describe("the error taxonomy the reader sees", () => {
	const ambiguous = () =>
		new RelayError("transport", "the request did not reach the relay");
	const rejected = () =>
		new RelayError("rejected", "no such session", {
			status: 404,
			serverError: "no such session",
			envelope: "clear",
		});
	const expired = () =>
		new RelayError("radiant-login-required", "401", {
			status: 401,
			detail: "Your Radient session expired.",
			envelope: "clear-all",
		});

	it("classifies by the envelope directive the error layer already resolved", () => {
		expect(receiptForError(ambiguous()).kind).toBe("ambiguous");
		expect(receiptForError(rejected()).kind).toBe("rejected");
		expect(receiptForError(expired()).kind).toBe("sign-out");
	});

	it("renders the gateway's own sentence rather than inventing one", () => {
		const refusal = new RelayError("gateway-refused", "503", {
			status: 503,
			detail: "The connector is not authorized for this tunnel.",
			reason: "tunnel_not_authorized",
		});
		expect(receiptForError(refusal).message).toBe(
			"The connector is not authorized for this tunnel.",
		);
	});

	it("never shows a raw runtime string when the class forbids copy", () => {
		// A transport failure's own `message` is the fetch layer's prose, and it was a
		// shipped first impression ("Load failed", U3). The product's sentence is what a
		// reader gets instead.
		const bare = new RelayError("transport", "Load failed");
		// A transport error has no `detail`, so the class falls back to the product's
		// own words — which is the point: `String(exception)` must not reach a screen.
		expect(receiptForError(bare).message).not.toBe("Load failed");
		expect([
			composerCopy().continuationError,
			composerCopy().steerError,
		]).toContain(receiptForError(bare).message);
	});

	it("words a failed STEER as a steer, whatever the error class (TestFlight 578)", () => {
		/* The shipped defect: a transport failure while steering a live turn read
		 * "Couldn’t continue this conversation." because the fallback keyed on the
		 * error class alone. The op that was sent decides now. */
		const bare = new RelayError("transport", "Load failed");
		expect(receiptForError(bare, "steer").message).toBe(
			composerCopy().steerError,
		);
		expect(receiptForError(rejected(), "steer").message).toBe(
			"no such session",
		);
		/* A prompt keeps the class-keyed wording it always had. */
		expect(receiptForError(bare, "prompt").message).toBe(
			composerCopy().continuationError,
		);
	});
});

describe("attachment metadata shown before send", () => {
	it("reports the DECODED size, not the base64 length", () => {
		// 4 base64 characters are 3 bytes, so a label built from the encoded length is
		// a third too large — a number the reader would compare against a file size.
		const image = { data_b64: "A".repeat(4096), mime_type: "image/png" };
		expect(attachmentLabel(image)).toBe("PNG · 3 KB");
	});

	it("floors a sub-kilobyte size instead of rounding it to zero", () => {
		// D58-2: the 70-byte fixture chip read `PNG · 0 KB` beside a visible image,
		// which reads as a broken or empty attachment. Anything under 1 KB says so.
		const image = { data_b64: "A".repeat(96), mime_type: "image/png" };
		expect(attachmentLabel(image)).toBe("PNG · < 1 KB");
	});
});

describe("the composer's ended copy has ONE source", () => {
	/* Review round 3, M2 / QA Q12 / UX U14 / design D12: this file's module used
	 * to hold literal copies of three catalogue sentences, and the copies were what
	 * rendered. `check-strings` cannot see that shape — it treats an exact mirror of
	 * a catalogue value as a deliberate one, and it scans only `-copy.ts` modules —
	 * so the binding is asserted here instead. Reading the catalogue makes
	 * divergence impossible; this test fails if a future edit re-inlines a literal. */
	const source = readFileSync(
		new URL("./composer.ts", import.meta.url),
		"utf8",
	);
	it("reads the failure sentence from the catalogue", () => {
		expect(composerCopy().endedSendFailed).toBe(
			healthCopy()["relay.health.ended_send_failed"],
		);
	});
	it("carries none of those sentences as a literal", () => {
		expect(source).not.toContain(
			healthCopy()["relay.health.ended_send_failed"],
		);
	});
	/* In-flight sends to an ended session show the transcript's Thinking bar
	 * (`sessionLiveBar`), not a subtext above `Message…`: the subtext unmounted on
	 * ACK and moved the composer card mid-send (operator, 2026-12-25). */
	it("has no in-flight reopening subtext or composer copy entry", () => {
		const component = readFileSync(
			new URL("./components/composer.tsx", import.meta.url),
			"utf8",
		);
		expect(composerCopy()).not.toHaveProperty("reopening");
		expect(component).not.toContain("composerReopening");
	});
});

describe("an ended session's composer shows the standard placeholder", () => {
	/* Operator feedback (2026-11-11): an ended session's field read "Send to
	 * reopen in your home folder…"; it must read like every other composer. The
	 * placeholder is picked inline in the component, which has no render test,
	 * so the component source is the oracle: one unconditional expression, and
	 * neither the retired copy key nor its catalogue entry survives. */
	const component = readFileSync(
		new URL("./components/composer.tsx", import.meta.url),
		"utf8",
	);
	it("passes the standard placeholder to the field in every state", () => {
		/* `restingPlaceholder` IS `composerCopy().placeholder` unless the host
		 * passes its own (a subagent's page: "Message this subagent"); the pin
		 * reads both halves so the session's field still gets the standard one. */
		expect(component).toContain(
			"const restingPlaceholder = placeholder ?? composerCopy().placeholder;",
		);
		/* The field's placeholder is the resting one, blanked only while the Undo
		 * after Clear draft is drawn in its place (`composerFieldPlaceholder`). */
		expect(component).toMatch(
			/placeholder=\{composerFieldPlaceholder\(\s*restingPlaceholder,\s*undoShowing,?\s*\)\}/,
		);
		expect(component).not.toContain("endedPlaceholder");
		expect(composerCopy()).not.toHaveProperty("endedPlaceholder");
	});
	it("retires the ended-only placeholder sentence from the catalogue", () => {
		expect(ENGLISH_CATALOGUE).not.toHaveProperty(
			"mobile.session_health.ended_placeholder",
		);
		expect(Object.values(ENGLISH_CATALOGUE)).not.toContain(
			"Send to reopen in your home folder…",
		);
	});
});

describe("the failure notice's short actions keep a whole accessible name (D6)", () => {
	it("uses the sentence when it already contains the visible word", () => {
		expect(noticeActionName("Retry", composerCopy().retryLabel)).toBe(
			"Retry earlier instruction",
		);
		expect(noticeActionName("Dismiss", "Dismiss error")).toBe("Dismiss error");
	});

	it("leads with the visible word when the sentence does not contain it", () => {
		/* Label-in-name (U-10) has to hold in every locale and for the reopen
		 *  wording, neither of which is obliged to contain the short word. */
		expect(noticeActionName("Retry", composerCopy().endedRetryLabel)).toBe(
			"Retry, Try again",
		);
		expect(noticeActionName("Réessayer", "Renvoyer l’instruction")).toBe(
			"Réessayer, Renvoyer l’instruction",
		);
	});
});

describe("a warm-cache frame is never sendable (PR #246 R1/Q1-1, D2)", () => {
	const base = {
		connected: true,
		streaming: false,
		hasDraft: true,
		hasImages: false,
		sending: false,
		envelopePending: false,
		ended: false,
	};

	it("a hydrated frame disables the primary even with a route and a draft, and says why", () => {
		const cached = composerControls({ ...base, cached: true });
		expect(cached.primary.disabled).toBe(true);
		expect(cached.disabledReason).toBe(
			healthCopy()["relay.health.reconnecting"],
		);
		// No stop control for a turn the cached frame cannot know is running.
		expect(
			composerControls({ ...base, cached: true, streaming: true }).stopVisible,
		).toBe(false);
	});

	it("the first live frame (cached → false) enables it again", () => {
		const live = composerControls({ ...base, cached: false });
		expect(live.primary.disabled).toBe(false);
		expect(live.disabledReason).toBeNull();
	});

	it("an empty cached composer carries no hint: the dead control is self-evident", () => {
		const empty = composerControls({ ...base, cached: true, hasDraft: false });
		expect(empty.primary.disabled).toBe(true);
		expect(empty.disabledReason).toBeNull();
	});
});

describe("a disabled arrow with content always says why (#549)", () => {
	const reconnecting = healthCopy()["relay.health.reconnecting"];
	const phases = [null, "sending", "waiting", "failed", "discarding"] as const;
	const bools = [false, true];

	/* Every combination of the inputs that can disable the primary. The invariant:
	 * content + disabled => a reason line, except while the control's own send is
	 * in flight (face `…`, one round trip), and except the documented
	 * ended-with-retained-instruction case whose card carries the sentence (D5).
	 * A queueable composer's healthy first attempt is enabled (armable), and a
	 * non-queueable one says to wait: neither is exempt. */
	const matrix = () => {
		const rows: Array<Parameters<typeof composerControls>[0]> = [];
		for (const connected of [true, false])
			for (const cached of bools)
				for (const awaitingVisit of bools)
					for (const streaming of bools)
						for (const ended of bools)
							for (const envelopePending of bools)
								for (const sending of bools)
									for (const queueable of bools)
										for (const armed of bools)
											for (const outboxPhase of phases)
												rows.push({
													connected,
													cached,
													awaitingVisit,
													streaming,
													ended,
													envelopePending,
													sending,
													queueable,
													armed,
													outboxPhase,
													hasDraft: true,
													hasImages: false,
												});
		return rows;
	};

	it("holds across the whole input matrix", () => {
		let checked = 0;
		for (const input of matrix()) {
			const controls = composerControls(input);
			if (!controls.primary.disabled) continue;
			if (input.sending) continue;
			if (
				input.ended &&
				input.envelopePending &&
				input.outboxPhase === null &&
				input.connected !== false &&
				!input.cached
			)
				continue;
			checked++;
			expect(controls.disabledReason, JSON.stringify(input)).not.toBeNull();
		}
		expect(checked).toBeGreaterThan(100);
	});

	it("an armed draft keeps its own line in every phase but `failed` / `discarding`, including `waiting`", () => {
		let checked = 0;
		for (const input of matrix()) {
			if (!input.armed) continue;
			const reason = composerControls(input).disabledReason;
			checked++;
			expect(reason, JSON.stringify(input)).toBe(
				input.outboxPhase === "failed"
					? t("mobile.session.outbox.composer_stopped")
					: input.outboxPhase === "discarding"
						? t("mobile.session.outbox.composer_discarding")
						: t("mobile.session.outbox.composer_armed"),
			);
		}
		expect(checked).toBeGreaterThan(100);
	});

	it("a non-queueable composer (child, reply editor) in a healthy first attempt says to wait instead of going silent", () => {
		const at = (queueable: boolean | undefined) =>
			composerControls({
				streaming: false,
				hasDraft: true,
				hasImages: false,
				sending: false,
				envelopePending: false,
				ended: false,
				outboxPhase: "sending",
				queueable,
			});
		const child = at(false);
		expect(child.primary.disabled).toBe(true);
		expect(child.disabledReason).toBe(t("mobile.session.outbox.composer_wait"));
		// Armable, so enabled and silent.
		expect(at(true).primary.disabled).toBe(false);
		expect(at(true).disabledReason).toBeNull();
		// An empty box says nothing (the pending row carries the caption).
		expect(
			composerControls({
				streaming: false,
				hasDraft: false,
				hasImages: false,
				sending: false,
				envelopePending: false,
				ended: false,
				outboxPhase: "sending",
				queueable: false,
			}).disabledReason,
		).toBeNull();
	});

	it("an empty box shows no outbox line, whatever the phase", () => {
		for (const outboxPhase of phases)
			expect(
				composerControls({
					streaming: false,
					hasDraft: false,
					hasImages: false,
					sending: false,
					envelopePending: false,
					ended: false,
					outboxPhase,
				}).disabledReason,
			).toBeNull();
	});

	it("a healthy first attempt shows no 'still sending' line; a stalled or failed one does", () => {
		const at = (outboxPhase: (typeof phases)[number]) =>
			composerControls({
				streaming: false,
				hasDraft: true,
				hasImages: false,
				sending: false,
				envelopePending: false,
				ended: false,
				outboxPhase,
			}).disabledReason;
		expect(at("sending")).toBeNull();
		expect(at("waiting")).toBe(t("mobile.session.outbox.composer_wait"));
		expect(at("failed")).toBe(t("mobile.session.outbox.composer_stopped"));
		expect(at("discarding")).toBe(
			t("mobile.session.outbox.composer_discarding"),
		);
	});

	it("names the wait for the snapshot or a missing route with the header's own word", () => {
		const base = {
			streaming: false,
			hasDraft: true,
			hasImages: false,
			sending: false,
			envelopePending: false,
			ended: false,
		};
		expect(
			composerControls({ ...base, awaitingVisit: true }).disabledReason,
		).toBe(reconnecting);
		expect(composerControls({ ...base, connected: false }).disabledReason).toBe(
			reconnecting,
		);
		// An empty box stays quiet: the dead arrow is self-evident.
		expect(
			composerControls({ ...base, hasDraft: false, awaitingVisit: true })
				.disabledReason,
		).toBeNull();
	});
});

describe("an ended conversation sends without its snapshot, only when the frame is live (#549)", () => {
	const base = {
		connected: true,
		streaming: false,
		hasDraft: true,
		hasImages: false,
		sending: false,
		envelopePending: false,
		awaitingVisit: true,
		ended: true,
	};

	it("ended + awaitingVisit sends a waking prompt", () => {
		const controls = composerControls(base);
		expect(controls.primary.disabled).toBe(false);
		expect(controls.primary.op).toBe("prompt");
		expect(controls.disabledReason).toBeNull();
	});

	it("ended + CACHED stays fenced: a stale cached 'ended' can never misroute", () => {
		const controls = composerControls({ ...base, cached: true });
		expect(controls.primary.disabled).toBe(true);
		expect(controls.disabledReason).toBe(
			healthCopy()["relay.health.reconnecting"],
		);
		expect(
			endedPromptSendable({ ended: true, streaming: false, cached: true }),
		).toBe(false);
	});

	it("streaming + awaitingVisit is still blocked, with the reason line", () => {
		const controls = composerControls({ ...base, streaming: true });
		expect(controls.primary.disabled).toBe(true);
		expect(controls.disabledReason).toBe(
			healthCopy()["relay.health.reconnecting"],
		);
	});

	it("NOT ended + awaitingVisit is still blocked, with the reason line", () => {
		const controls = composerControls({ ...base, ended: false });
		expect(controls.primary.disabled).toBe(true);
		expect(controls.disabledReason).toBe(
			healthCopy()["relay.health.reconnecting"],
		);
	});

	it("an ended session with no route is still dead and says so", () => {
		const controls = composerControls({ ...base, connected: false });
		expect(controls.primary.disabled).toBe(true);
		expect(controls.disabledReason).toBe(
			healthCopy()["relay.health.reconnecting"],
		);
	});
});

describe("a second message may be armed behind a healthy in-flight send (#549)", () => {
	const base = {
		connected: true,
		streaming: false,
		hasDraft: true,
		hasImages: false,
		sending: true,
		envelopePending: false,
		ended: false,
		queueable: true,
		outboxPhase: "sending" as const,
	};

	it("is enabled and armable only for a queueable composer in outbox phase `sending`", () => {
		const controls = composerControls(base);
		expect(controls.arm).toBe(true);
		expect(controls.primary.disabled).toBe(false);
		expect(controls.primary.label).toBe("↑");
		expect(controls.primary.accessibilityLabel).toBe(
			t("mobile.session.outbox.composer_arm"),
		);
		expect(controls.disabledReason).toBeNull();
		expect(
			composerControls({ ...base, armed: true }).primary.accessibilityLabel,
		).toBe(t("mobile.session.outbox.composer_disarm"));
	});

	it.each([
		["a child composer or reply editor (not queueable)", { queueable: false }],
		["an empty box", { hasDraft: false }],
		["a cached frame", { cached: true }],
		["a held visit on a live session", { awaitingVisit: true }],
		["no route", { connected: false }],
		["a waiting outbox", { outboxPhase: "waiting" as const }],
		["a failed outbox", { outboxPhase: "failed" as const }],
		["a discarding outbox", { outboxPhase: "discarding" as const }],
		["no outbox send", { outboxPhase: null, sending: false }],
	])("does not offer arming for %s", (_name, over) => {
		const controls = composerControls({ ...base, ...over });
		expect(controls.arm).toBe(false);
		expect(controls.armed).toBe(false);
	});

	it("is not offered until the in-flight send's id is known (`onHeld` has not published it)", () => {
		expect(composerControls({ ...base, inflightKnown: false }).arm).toBe(false);
		expect(composerControls({ ...base, inflightKnown: true }).arm).toBe(true);
	});

	it("an armed draft shows its quiet line, and stays armed through `waiting` under the same line", () => {
		const armed = composerControls({ ...base, armed: true });
		expect(armed.armed).toBe(true);
		expect(armed.disabledReason).toBe(
			t("mobile.session.outbox.composer_armed"),
		);
		const waiting = composerControls({
			...base,
			armed: true,
			outboxPhase: "waiting",
		});
		expect(waiting.armed).toBe(true);
		expect(waiting.primary.disabled).toBe(true);
		// The app, not the reader, sends it once delivered: the line must not
		// tell the reader to act (design D4).
		expect(waiting.disabledReason).toBe(
			t("mobile.session.outbox.composer_armed"),
		);
	});

	it("an armed flag over an emptied box is not armed", () => {
		expect(
			composerControls({ ...base, hasDraft: false, armed: true }).armed,
		).toBe(false);
	});
});

const WHITESPACE = /\s+/g;

describe("the cached-frame gate is wired end to end (PR #246 R1)", () => {
	/* The defect was wiring, not arithmetic: `hydrated` existed on the runtime
	 * and nothing passed it to the composer. Pin both hops and the hook's own
	 * refusal, so a send path (keyboard submit, slash run, retry) cannot bypass
	 * the disabled primary. */
	const screen = readFileSync(
		new URL("../../../app/(app)/session/[id].tsx", import.meta.url),
		"utf8",
	);
	const hook = readFileSync(
		new URL("./use-composer.ts", import.meta.url),
		"utf8",
	);

	/* Whitespace-insensitive: a reformat must not fail these, a dropped gate must. */
	const flat = (text: string) => text.replaceAll(WHITESPACE, " ");

	it("the conversation screen passes runtime.hydrated as the composer's cached flag", () => {
		expect(flat(screen)).toContain("cached: runtime.hydrated,");
	});

	it("a cached frame offers no pending approval card to answer", () => {
		expect(flat(screen)).toContain(
			"const pending = !isCloudRoute && runtime.turnActionsReady ? blockingPending(projection?.pending ?? null, projection?.asks) : null;",
		);
		const runtime = readFileSync(
			new URL("./use-session.ts", import.meta.url),
			"utf8",
		);
		expect(flat(runtime)).toContain(
			"focused && routeLive && ownsProjection && !hydrated && entry.connected && !entry.awaitingSnapshot && (acceptedVisit === visit || acceptedVisitRef.current === visit || sessionStreamPool.has(identity));",
		);
	});

	it("every send path in the hook refuses while cached", () => {
		const code = flat(hook);
		expect(code).toContain(
			"connected: endpoints !== null, cached, awaitingVisit,",
		);
		/* The gate stays the first statement of `send`; what follows it picks the
		 * op (a child's composer reads its target between the two — `docs/
		 * SUBAGENT_COMPOSER.md` §6), so the pin is the gate then the call, not
		 * the two adjacent. */
		expect(code).toMatch(
			/const endedPrompt = endedPromptSendable\(\{ ended, streaming, cached \}\); if \( cached \|\| \(awaitingVisit && !endedPrompt\) \|\| canActOnVisit\?\.\( awaitingVisit && endedPrompt \? "ended-prompt" : streaming,? \) === false \) \{ if \(disabledReasonRef.current === null\) \{ setAttachNotice\(healthCopy\(\)\["relay.health.reconnecting"\]\); \} return; \}(?:(?!useCallback).)*?void runSend\(/,
		);
		expect(code).toContain("held === null || endpoints === null || cached");
	});
});
