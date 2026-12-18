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
import { createStore, useStore } from "zustand";

import { listStore, useListState } from "@/features/auth/connection-provider";
import {
	liveInboxBadge,
	PILL_HIDDEN,
	type PillReading,
	waitingTotal,
} from "@/features/session/ask-live";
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

/** The connection pill's reading, published by the arrival host (which owns the
 *  clock and the stream's health) and read by the pill and the bar. A store of
 *  its own, not the watcher's: the watcher knows reads, the host knows streams. */
export const askLiveness = createStore<PillReading>(() => PILL_HIDDEN);

export const useAskPillReading = (): PillReading => useStore(askLiveness);

/** How many asks wait, live: the number the row chips show, summed. */
export const useWaitingAskCount = (): number =>
	useListState((state) => waitingTotal(state.sessions));

/** The inbox entry point's number (the home bell, the rail's Inbox row): the
 *  relay's unread updates plus the asks waiting now, `liveInboxBadge`. */
export const useLiveInboxBadge = (
	block: Parameters<typeof liveInboxBadge>[0],
): number | null => liveInboxBadge(block, useWaitingAskCount());

/** The asks the watcher last read, or `null` before its first success. */
export const useWatchedAsks = () =>
	useStore(askWatch.store, (state) => state.asks);
