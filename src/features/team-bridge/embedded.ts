import { createContext, useContext } from "react";
import type { Target } from "@/team-bridge/model";
import type { ReplyThreadTarget } from "@/team-bridge/reply-threads";
import type { TeamBridgeDraft } from "@/team-bridge/thread-drafts";

/** A nested, non-addressable stack: no notification or deep link can select
 * a hosted identity, and no hosted target can reach the account router. */
export const EmbeddedBridge = createContext<{
	params: Record<string, string>;
	open: (target: Target) => void;
	reply: (target: ReplyThreadTarget, compose: boolean) => void;
	back: () => void;
	directory: () => void;
	drafts: Map<string, TeamBridgeDraft>;
} | null>(null);
export const useEmbeddedBridge = () => useContext(EmbeddedBridge);
