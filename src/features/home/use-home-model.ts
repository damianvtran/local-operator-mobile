import { useLayoutEffect, useRef, useState } from "react";

import { getStartupAuthorization } from "@/connection/startup-authorization";
import type { ModelEntry } from "@/contracts";
import {
	enqueueModelCommand,
	routeHomeModel,
} from "@/features/home/home-model-command";
import { isRelayError, type RelayEndpoints } from "@/relay";

/** The conversation an action belongs to. The startup coordinator keeps its
 *  identity through adoption and New chat replaces it, so it names the chat on
 *  its own; the route separates computers. `null` is a press made before the
 *  draft storage opened, which the first coordinator then takes over. */
type Owner = { coordinator: object; route: string } | null;

type Feedback = { owner: Owner; kind: "error" | "notice"; text: string };

/**
 * `/model` on Home: the sheet it opens, the switch it sends, and the outcome.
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
}) {
	const { coordinator, route, sessionId, client, unavailable } = input;
	const live = useRef(input);
	live.current = input;
	const [feedback, setFeedback] = useState<Feedback | null>(null);
	const [picker, setPicker] = useState<{ owner: Owner } | null>(null);
	const latestPick = useRef<object | null>(null);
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

	/** Home's client, one command at a time per chat (see the queue). */
	const authorization = getStartupAuthorization();
	const queued: Pick<RelayEndpoints, "command"> | null =
		client === null || coordinator === null
			? null
			: {
					command: (sid, body) =>
						enqueueModelCommand(coordinator, () =>
							getStartupAuthorization() === authorization
								? client.command(sid, body)
								: Promise.reject(new Error("authorization changed")),
						),
				};

	const pickerOpen = shows(picker);
	/** The open sheet switches the running chat rather than editing a start. */
	const switching = pickerOpen && sessionId !== null;
	const shown = shows(feedback) ? feedback : null;

	return {
		error: shown?.kind === "error" ? shown.text : null,
		notice: shown?.kind === "notice" ? shown.text : null,
		clear: () => setFeedback(null),
		pickerOpen,
		switching,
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
		/** Switch the running chat. Once submitted it is not the sheet's to cancel:
		 *  closing the sheet changes only where the outcome is read. */
		pick: (model: Pick<ModelEntry, "provider" | "model_id">): void => {
			if (!switching || !isCurrent() || !live.current.focused) return;
			if (queued === null) {
				report("error", unavailable);
				return;
			}
			const pick = {};
			latestPick.current = pick;
			setFeedback(null);
			void queued
				.command(sessionId, {
					op: "set_model",
					provider: model.provider,
					model_id: model.model_id,
				})
				.then((ack) => {
					if (ack.refused === true) {
						report("error", ack.detail || unavailable);
						announce(ack.detail || unavailable);
						return;
					}
					report("notice", ack.detail || null);
					announce(ack.detail);
					/* Only this visit's sheet, and only when no later pick waits in it. */
					if (latestPick.current === pick)
						setPicker((open) => (open === picker ? null : open));
				})
				.catch((failure: unknown) => {
					const text = isRelayError(failure)
						? failure.displayableMessage
						: unavailable;
					report("error", text);
					// A lost request is not a refusal: the switch may have landed.
					if (isRelayError(failure) && failure.kind === "rejected")
						announce(text);
				});
		},
	};
}
