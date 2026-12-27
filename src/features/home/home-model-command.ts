import { sendSlashCommand } from "@/features/session/send-slash";
import {
	isBareModelCommand,
	parseKnownSlashDraft,
} from "@/features/session/slash";
import type { RelayEndpoints } from "@/relay";
import { enqueueSessionCommand } from "@/relay/session-command-chain";

/**
 * Run one chat's model commands in the order they were made.
 *
 * Kept as the Home-facing spelling of the per-session command chain
 * (`@/relay/session-command-chain`): a model switch and a prompt/steer on the
 * same session share ONE ordered lane, so a switch made while a send is in
 * flight dispatches only once the send's reply has settled.
 */
export const enqueueModelCommand = <T>(
	chat: object,
	run: () => Promise<T>,
): Promise<T> => enqueueSessionCommand(chat, run);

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
	/** Route connectivity (`connected && !authBlocked && !offline`); strict
	 *  `=== false` so callers that omit it keep pre-cloud behaviour. */
	connected?: boolean;
	/** Whether Radient Cloud can accept a new start for this draft right now. */
	canCloudStart?: boolean;
}): boolean => {
	const {
		unconfirmed,
		heldQueue,
		draft,
		imageCount,
		connected,
		canCloudStart = false,
	} = input;
	if (draft.trim() === "" && imageCount === 0) return true;
	if (connected === false && !canCloudStart) return true;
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
