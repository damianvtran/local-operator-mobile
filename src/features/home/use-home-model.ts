import { useLayoutEffect, useMemo, useRef, useState } from "react";

import { getStartupAuthorization } from "@/connection/startup-authorization";
import type { ModelEntry } from "@/contracts";
import { routeHomeModel } from "@/features/home/home-model-command";
import { modelLabel } from "@/features/home/picker-model";
import {
	type LiveSettingsProjection,
	type SettingsOutcome,
	useLiveSettingsSwitch,
} from "@/features/session/live-settings";
import { t } from "@/i18n";
import {
	type CommandBody,
	enqueueSessionCommand,
	isRelayError,
	type RelayEndpoints,
} from "@/relay";

/** The conversation an action belongs to. The startup coordinator keeps its
 *  identity through adoption and New chat replaces it, so it names the chat on
 *  its own; the route separates computers. `null` is a press made before the
 *  draft storage opened, which the first coordinator then takes over. */
type Owner = { coordinator: object; route: string } | null;

type Feedback = { owner: Owner; kind: "error" | "notice"; text: string };

/**
 * `/model` on Home: the sheet it opens, the switch it sends, and the outcome.
 *
 * A pick on an ADOPTED session speaks the same deferred-settings contract as
 * the session screen (`features/session/live-settings.ts`): `set_model` with
 * `defer_ok: true` + `request_id`, dispatched on the per-session command chain
 * so it cannot interleave with an in-flight send, an optimistic selection that
 * moves the chips and the picked row at once, and an outcome taken ONLY from
 * the runtime (`settings_results.model` for that `request_id`, else the
 * projection showing the requested model) — never from the ack's `detail`,
 * which is the runtime's read-back of the served model and reads the same
 * whether a switch landed or was refused.
 *
 * An outcome is stored WITH its owner and shown while that chat is on screen, so
 * editing the draft, closing the sheet or leaving Home cannot hide it, and it
 * can never appear in another chat.
 */
export function useHomeModel(input: {
	coordinator: object | null;
	route: string;
	sessionId: string | null;
	client: Pick<RelayEndpoints, "command"> | null;
	focused: boolean;
	draft: string;
	setDraft: (text: string) => void;
	unavailable: string;
	/** Speak a pick's outcome: the line it is drawn on does not take focus. */
	announce: (text: string) => void;
	/** The adopted session's live settings projection (`StartupTranscript`'s one
	 *  runtime reports the primitives). `null` before the first frame. */
	projection?: LiveSettingsProjection | null;
	/** Test seam for the synchronous-ack confirmation window. */
	confirmWindowMs?: number;
}) {
	const { coordinator, route, sessionId, client, unavailable } = input;
	const live = useRef(input);
	live.current = input;
	const [feedback, setFeedback] = useState<Feedback | null>(null);
	const [picker, setPicker] = useState<{ owner: Owner } | null>(null);
	const owner: Owner = coordinator === null ? null : { coordinator, route };

	const shows = (held: { owner: Owner } | null) =>
		held !== null &&
		(held.owner === null ||
			(held.owner.coordinator === coordinator && held.owner.route === route));
	const isCurrent = () =>
		live.current.coordinator === coordinator && live.current.route === route;

	useLayoutEffect(() => {
		if (coordinator === null) return;
		const adopt = <T extends { owner: Owner }>(held: T | null): T | null =>
			held !== null && held.owner === null
				? { ...held, owner: { coordinator, route } }
				: held;
		setFeedback(adopt);
		setPicker(adopt);
	}, [coordinator, route]);

	const report = (kind: Feedback["kind"], text: string | null) => {
		/* Another chat is on screen: its own outcome must not be replaced. With no
		 * coordinator the route is reopening and may return to this one. */
		if (live.current.coordinator !== null && !isCurrent()) return;
		setFeedback(text === null ? null : { owner, kind, text });
	};

	/** Only what the computer answered, and only to the reader of this chat. */
	const announce = (text: string) => {
		if (text !== "" && isCurrent() && live.current.focused)
			live.current.announce(text);
	};

	/** Home's client behind the auth fence (see the queue). */
	const authorization = getStartupAuthorization();
	const queued: Pick<RelayEndpoints, "command"> | null =
		client === null || coordinator === null
			? null
			: {
					command: (sid, body) =>
						enqueueSessionCommand(sid ?? coordinator, () =>
							getStartupAuthorization() === authorization
								? client.command(sid, body)
								: Promise.reject(new Error("authorization changed")),
						),
				};

	const pickerOpen = shows(picker);
	/** The open sheet switches the running chat rather than editing a start. */
	const switching = pickerOpen && sessionId !== null;
	const shown = shows(feedback) ? feedback : null;

	/* The adopted chat's optimistic live-switch state, fenced to this chat and
	 * session: adoption or New chat resets it. */
	const laneOwner = useMemo(
		() => ({ coordinator, route, sessionId }),
		[coordinator, route, sessionId],
	);
	const settleLiveSwitch = (outcome: SettingsOutcome) => {
		if (outcome.kind !== "model") return;
		const name = outcome.model !== null ? modelLabel(outcome.model) : null;
		/* The visible status sentence, NOT the chip's spoken label ("Model,
		 *  {model}"): a green notice is prose in every shipped locale (design D3). */
		const confirmed =
			name !== null
				? t("mobile.session.chip.model_switched", { model: name })
				: null;
		if (outcome.ok) {
			/* Success is said ONLY here — after the runtime's own verdict (a
			 * matching `settings_results.model.ok === true`) or after the
			 * projection actually shows the requested model. A queued ack is
			 * pending, not success. */
			if (confirmed !== null) {
				report("notice", confirmed);
				announce(confirmed);
			}
			return;
		}
		const text = outcome.message ?? unavailable;
		report("error", text);
		/* A lost request is not a refusal: the switch may have landed, so only a
		 * definite refusal (or a confirmed negative) is spoken. */
		const definite =
			outcome.via === "refusal"
				? isRelayError(outcome.failure) && outcome.failure.kind === "rejected"
				: true;
		if (definite) announce(text);
	};
	const lane = useLiveSettingsSwitch({
		owner: laneOwner,
		projection: input.projection ?? null,
		dispatch:
			queued === null || sessionId === null
				? null
				: (body) => queued.command(sessionId, body as CommandBody),
		onOutcome: settleLiveSwitch,
		confirmWindowMs: input.confirmWindowMs,
	});

	return {
		error: shown?.kind === "error" ? shown.text : null,
		notice: shown?.kind === "notice" ? shown.text : null,
		clear: () => setFeedback(null),
		pickerOpen,
		switching,
		/** The model the reader picked while the runtime has not confirmed it
		 *  (in-flight / queued / awaiting a synchronous ack's projection frame).
		 *  Home draws it ahead of the list row in the chips and the sheet. */
		optimisticModel: lane.optimisticModel,
		/** True while an optimistic model switch is pending confirmation. */
		modelPending: lane.optimisticModel !== null,
		openPicker: () => {
			if (isCurrent()) setPicker({ owner });
		},
		closePicker: () => setPicker(null),
		/** `true` when the draft was `/model` and must not become a prompt. */
		send: (hasImages: boolean): boolean => {
			const text = input.draft;
			return routeHomeModel({
				text,
				hasImages,
				sessionId,
				client: queued,
				owns: () => isCurrent() && live.current.focused,
				ownsDraft: () =>
					isCurrent() && live.current.draft.trim() === text.trim(),
				openPicker: () => setPicker({ owner }),
				setDraft: input.setDraft,
				setError: (message) => report("error", message),
				setNotice: (message) => report("notice", message),
				unavailable,
			});
		},
		/** Switch the running chat. The sheet closes SYNCHRONOUSLY on pick, before
		 *  the queued command: a switch can take 1–2 s on the relay and the sheet
		 *  must never float waiting on HTTP. The optimistic selection moves the
		 *  chips at once; the outcome lands on the composer's error/notice line,
		 *  which outlives the sheet. A pick is never dropped silently: with no
		 *  session yet or no transport the error line says why. */
		pick: (
			model: Pick<ModelEntry, "provider" | "model_id"> &
				Partial<Pick<ModelEntry, "connected">>,
		): void => {
			if (!isCurrent()) return;
			/* Close only this visit's sheet; never touch a later reopen from `.then()`. */
			setPicker((open) => (open === picker ? null : open));
			setFeedback(null);
			if (sessionId === null || queued === null) {
				report("error", unavailable);
				return;
			}
			const entry = model as ModelEntry;
			if (entry.connected === false) {
				report("error", unavailable);
				return;
			}
			// The outcome (confirmed / refused / timed out) arrives through
			// `settleLiveSwitch`; a rejection here is already reported there.
			void lane.switchModel(entry).catch(() => {});
		},
	};
}
