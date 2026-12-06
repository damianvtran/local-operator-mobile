import {
	type ProjectionOwner,
	sameProjectionOwner,
} from "@/state/projection-store";
import type { SessionRelaySource } from "./relay-source";

export { type ProjectionOwner, sameProjectionOwner };

/** Admission controls requests, not the existence of already received rows.
 * Expiry keeps owned rows and the genuine refusal; a refusal before any frame
 * needs recovery, never the invitation to start an empty conversation. */
export const sessionContent = (
	reason: SessionRelaySource["reason"],
	ownsProjection: boolean,
	hasError = false,
): "disconnected" | "loading" | "recovery" | "transcript" => {
	if (reason === "no-route") return "disconnected";
	if (ownsProjection) return "transcript";
	if (reason === "pending") return "loading";
	if (reason === "refused" || hasError) return "recovery";
	return "loading";
};
