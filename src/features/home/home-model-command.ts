import { sendSlashCommand } from "@/features/session/send-slash";
import { parseKnownSlashDraft } from "@/features/session/slash";
import type { RelayEndpoints } from "@/relay";

/** Intercept model before the startup queue can turn it into a prompt. */
export function routeHomeModel(input: {
	text: string;
	hasImages: boolean;
	sessionId: string | null;
	client: Pick<RelayEndpoints, "command"> | null;
	owns: () => boolean;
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
			setError: (text) => {
				if (input.owns()) input.setError(text);
			},
			setNotice: (text) => {
				if (input.owns()) input.setNotice(text);
			},
			setDraft: (text) => {
				if (input.owns()) input.setDraft(text);
			},
			stillOwnsDraft: () => input.owns() && input.ownsDraft(),
		},
	});
	return true;
}
