import { composerCopy } from "@/features/session/composer";
import { isRelayError, type RelayEndpoints } from "@/relay";

/**
 * One slash command, sent — with the three effects a send has, and nothing else.
 *
 * This exists because the tap path is a send: the row the reader taps runs a
 * command, and it must be indistinguishable from typing `/help` and pressing the
 * primary. Written inline in the composer's tap handler it was none of those
 * things: `void endpoints.command(...)` with no in-flight flag (so a double tap
 * sent it twice), no `catch` (so a refusal carrying a code the client is supposed
 * to decide on became an unhandled rejection with no surface), and no draft clear
 * — which closes the picker if it was still open for this visit.
 *
 * The effects are injected rather than closed over so this stays a plain module:
 * the composer is a hook inside a component, and the RN renderer cannot be loaded
 * by the test runner (react-native's Flow source is not parseable), so a send
 * that only exists inside that hook cannot be tested at all. The seam that
 * carries the draft is the one worth testing.
 *
 * `client` is narrowed to `command` on purpose: this function decides about ONE
 * request's lifecycle, and nothing here should grow the ability to make a second.
 */
export type SlashSendInput = {
	client: Pick<RelayEndpoints, "command">;
	sessionId: string;
	/** The command to run, already derived from the catalogue entry. */
	request: { command: string; args: string };
	/** The state the composer owns; a send reports into it and keeps no copy. */
	effects: {
		setSending: (sending: boolean) => void;
		setError: (message: string | null) => void;
		setDraft: (draft: string) => void;
		/** True while the draft the request was built from is still the one on
		 *  screen. A clear or edit during the request means its reply must not
		 *  repaint or clear the next draft (the composer's × stays live in flight).
		 *  `/model` alone still reports a REFUSAL then, because the reader must
		 *  know why the switch did not happen; a caller scopes that to their chat.
		 *  Success needs no banner: the model chip and ✓ already show the model. */
		stillOwnsDraft?: () => boolean;
		/** The caller's synchronous in-flight guard, released however this ends. */
		released?: () => void;
	};
};

/** `true` when the command was admitted, `false` when it was refused or unreachable. */
export const sendSlashCommand = async (
	input: SlashSendInput,
): Promise<boolean> => {
	const { effects } = input;
	const ownsDraft = () => effects.stillOwnsDraft?.() ?? true;
	const reportsError = () => input.request.command === "model" || ownsDraft();
	effects.setSending(true);
	effects.setError(null);
	try {
		const ack = await input.client.command(input.sessionId, {
			op: "slash_result",
			command: input.request.command,
			args: input.request.args,
		});
		/* The routed op answers 200 with `refused: true` when the command ran and
		 * declined (a bad argument, a command this session cannot do): the draft is
		 * the reader's to fix, exactly as on the 422 path. */
		if (ack.refused === true) {
			if (reportsError())
				effects.setError(ack.detail || composerCopy().continuationError);
			return false;
		}
		/* Clearing the draft closes any sheet still open after an immediate pick.
		 * A refused immediate pick keeps the draft and the row the reader can try
		 * again. For typed sends the reader may already have dismissed the token
		 * to write its arguments; a refusal leaves that draft editable. */
		if (ownsDraft()) effects.setDraft("");
		/* Never paint `ack.detail` (`model: …`) as a green success notice: on a
		 * TUI-hosted owner that detail is the read-back whether the switch landed
		 * or refused, and on a confirmed switch it is noise the model chip already
		 * says. Refusals above still reach `setError`. */
		return true;
	} catch (failure) {
		if (reportsError())
			effects.setError(
				isRelayError(failure)
					? failure.displayableMessage
					: composerCopy().continuationError,
			);
		return false;
	} finally {
		/* Always, which is the half that makes a second tap safe: the disable is on
		 * the primary and on this path's own control, so it must not latch. The ref
		 * is released in the same breath, or the composer would latch instead. */
		effects.released?.();
		effects.setSending(false);
	}
};
