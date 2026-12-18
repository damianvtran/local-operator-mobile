/**
 * The ONE live ask watcher for the running app, wired to the real clock, the real
 * foreground and keyboard, the haptic helper and the reader's switch.
 *
 * Module scope, like the list and connection stores: one route at a time per
 * process, and the banner host, the session screen's bar pulse and the count all
 * read the same instance. What changes with the route - the relay client and the
 * route the reader is looking at - arrives through `askWatchBridge`, set by the
 * host, so this file imports no provider (and stays out of the provider's import
 * cycle).
 */
import { useEffect, useState } from "react";
import { AppState, Keyboard } from "react-native";
import { useStore } from "zustand";

import type { PendingAsk } from "@/contracts";
import { listStore } from "@/features/auth/connection-provider";
import { createAskWatch } from "@/features/session/ask-watch";
import { haptic } from "@/lib/haptics";
import { notificationPreferencesStore } from "@/notifications/notification-preferences";
import type { RelayEndpoints } from "@/relay/endpoints";

export const askWatchBridge: {
	relay: () => RelayEndpoints | null;
	currentSessionId: () => string | null;
} = { relay: () => null, currentSessionId: () => null };

export const askWatch = createAskWatch({
	read: async () => {
		const client = askWatchBridge.relay();
		if (client === null) throw new Error("no route");
		return (await client.asks()).asks;
	},
	now: Date.now,
	currentSessionId: () => askWatchBridge.currentSessionId(),
	sessionName: (id) => {
		const name = listStore.getState().sessionsById.get(id)?.conversation_name;
		const trimmed = name?.trim() ?? "";
		return trimmed.length > 0 ? trimmed : undefined;
	},
	foreground: () => AppState.currentState === "active",
	typing: () => Keyboard.isVisible?.() ?? false,
	hapticEnabled: () =>
		notificationPreferencesStore.getState().preferences.askHaptic,
	haptic,
});

/** Every ask the last read returned, or `null` before one. */
export const useWatchedAsks = (): readonly PendingAsk[] | null =>
	useStore(askWatch.store, (state) => state.asks);

/** A counter that goes up once per NEW arrival cue that landed in this
 *  conversation (the bar pulses on each change). A merged cue is the same
 *  arrival grown, not a second one, so it does not pulse again. */
export const useAskPulse = (sessionId: string): number => {
	const cue = useStore(askWatch.store, (state) => state.cue);
	const seq = useStore(askWatch.store, (state) => state.cueSeq);
	const [pulses, setPulses] = useState(0);
	// biome-ignore lint/correctness/useExhaustiveDependencies: `seq` is the trigger; `cue` is read at that moment.
	useEffect(() => {
		if (seq === 0 || cue === null || cue.merged) return;
		if (cue.sameConversation && cue.sessionIds.includes(sessionId)) {
			setPulses((count) => count + 1);
		}
	}, [seq]);
	return pulses;
};
