import { sendSlashCommand } from "@/features/session/send-slash";
import {
	isBareModelCommand,
	parseKnownSlashDraft,
} from "@/features/session/slash";
import type { RelayEndpoints } from "@/relay";

const tails = new WeakMap<object, Promise<unknown>>();

/**
 * Run one chat's model commands in the order they were made.
 *
 * Two quick switches are two HTTP requests, and nothing on the way to the
 * runtime promises they arrive in the order they were sent, so the second waits
 * for the first to settle. Keyed by the chat's coordinator, so a hung request
 * holds up no other chat and the order survives Home remounting.
 */
export const enqueueModelCommand = <T>(
	chat: object,
	run: () => Promise<T>,
): Promise<T> => {
	const next = (tails.get(chat) ?? Promise.resolve()).then(run, run);
	tails.set(chat, next);
	return next;
};

/**
 * Whether Home's primary refuses this draft.
 *
 * An unconfirmed start over a held queue can take no further send. A bare
 * `/model` sends nothing, it only opens the sheet, so it alone is let through;
 * with an image or an argument it is a send like any other.
 */
export const homeSendDisabled = (input: {
	unconfirmed: boolean;
	heldQueue: boolean;
	draft: string;
	imageCount: number;
}): boolean => {
	const { unconfirmed, heldQueue, draft, imageCount } = input;
	if (draft.trim() === "" && imageCount === 0) return true;
	if (!unconfirmed || !heldQueue) return false;
	return imageCount > 0 || !isBareModelCommand(draft);
};

/** Intercept model before the startup queue can turn it into a prompt. */
export function routeHomeModel(input: {
	text: string;
	hasImages: boolean;
	sessionId: string | null;
	client: Pick<RelayEndpoints, "command"> | null;
	/** The chat this press was made in is still the one on screen. Read once, at
	 *  the press; the caller scopes the outcome, which can land much later. */
	owns: () => boolean;
	/** The draft is still the one submitted, so success may clear it. */
	ownsDraft: () => boolean;
	openPicker: () => void;
	setDraft: (text: string) => void;
	setError: (text: string | null) => void;
	setNotice: (text: string | null) => void;
	unavailable: string;
}): boolean {
	const parsed = parseKnownSlashDraft(input.text.trim(), []);
	if (parsed?.command !== "model") return false;
	if (!input.owns()) return true;
	input.setNotice(null);
	if (input.hasImages) {
		input.setError(input.unavailable);
		return true;
	}
	if (parsed.args.trim() === "") {
		input.setDraft("");
		input.setError(null);
		input.openPicker();
		return true;
	}
	if (input.sessionId === null || input.client === null) {
		input.setError(input.unavailable);
		return true;
	}
	void sendSlashCommand({
		client: input.client,
		sessionId: input.sessionId,
		request: parsed,
		effects: {
			setSending: () => {},
			setError: input.setError,
			setNotice: input.setNotice,
			setDraft: input.setDraft,
			stillOwnsDraft: input.ownsDraft,
		},
	});
	return true;
}
