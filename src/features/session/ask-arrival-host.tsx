import { usePathname, useRouter } from "expo-router";
import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { AccessibilityInfo, AppState, Platform } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useStore } from "zustand";

import {
	listStore,
	type StreamHealth,
	useConnection,
	useListState,
} from "@/features/auth/connection-provider";
import {
	answerLocation,
	answerNavigation,
	sessionIdOfPath,
} from "@/features/session/ask-arrival-route";
import {
	STALL_REFRESH_MS,
	streamLiveness,
} from "@/features/session/ask-foreground";
import { judgePill, PILL_HIDDEN, samePill } from "@/features/session/ask-live";
import { requestAskOpen } from "@/features/session/ask-open-request";
import {
	askSheetPresence,
	bannerStillOwed,
	noteAskArrivals,
} from "@/features/session/ask-sheet-presence";
import {
	askLiveness,
	askWatch,
	askWatchBridge,
} from "@/features/session/ask-watch-live";
import {
	AskArrivalBanner,
	bannerTitle,
} from "@/features/session/components/ask-arrival-banner";
import { t } from "@/i18n";
import { loadNotificationPreferences } from "@/notifications/notification-preferences";

/** How often the stall check looks: a third of the silence it waits for, so a
 *  stall is acted on within `STALL_REFRESH_MS` plus this (<= 40 s), not up to
 *  twice the window. The rule itself (`streamLiveness`) stays 30 s. */
const STALL_CHECK_MS = STALL_REFRESH_MS / 3;

/** The list stream's health as the stall check's three-way connection. */
const connectionOf = (health: StreamHealth) =>
	health === "live"
		? "connected"
		: health === "connecting" || health === "degraded"
			? "reconnecting"
			: "disconnected";

/**
 * Mounted once above the navigator: feeds the ask watcher what only a screen
 * knows, decides WHEN to read the asks, and draws the arrival banner over every
 * screen (the conversation, Sessions, the inbox, another conversation).
 *
 * WHEN IT READS `GET /api/asks` - never on a timer of its own invention:
 *  - the list stream's per-row `asks_open` changed (a question was raised or
 *    settled anywhere);
 *  - a live list first arrived for this connection, or the connection changed;
 *  - the app came back to the front;
 *  - the stall check (`streamLiveness`) says the stream has been silent for
 *    `STALL_REFRESH_MS`.
 * Reads coalesce (`createAskWatch`), so a burst of these is one read.
 */
export const AskArrivalHost = () => {
	const router = useRouter();
	const pathname = usePathname();
	const insets = useSafeAreaInsets();
	const connection = useConnection();
	const cue = useStore(askWatch.store, (state) => state.cue);
	const cueSeq = useStore(askWatch.store, (state) => state.cueSeq);
	const sheetOpen = useStore(
		askSheetPresence,
		(state) => state.openTokens.length > 0,
	);

	/* The bridge: what the watcher reads off the route. A LAYOUT effect, not a
	 * render-phase write (a render can be abandoned and must not publish), yet
	 * still before any passive effect below that triggers a read, so a read
	 * started by the very frame that rendered this sees the route it belongs
	 * to. */
	useLayoutEffect(() => {
		askWatchBridge.relay = connection.relay;
		askWatchBridge.currentSessionId = () => sessionIdOfPath(pathname);
	}, [connection.relay, pathname]);

	useEffect(() => {
		void loadNotificationPreferences().catch(() => undefined);
	}, []);

	/* One signature of "which rows have how many open asks": a change is a
	 * question raised or settled somewhere. Rows without asks drop out so
	 * unrelated list frames do not read. */
	const signature = useListState((state) =>
		state.sessions
			.filter((row) => (row.asks_open ?? 0) > 0)
			.map((row) => `${row.session_id}:${row.asks_open}`)
			.join(","),
	);
	const generation = useListState((state) => state.connectionGeneration);
	const live = useListState((state) => state.liveFrameAt !== null);

	useEffect(() => {
		/* A new connection (another computer, a sign-in) forgets the baseline: asks
		 * seen on the old one say nothing about arrivals on this one. */
		void generation;
		askWatch.reset();
	}, [generation]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: `signature` is the trigger, not an input.
	useEffect(() => {
		if (live) void askWatch.refresh();
	}, [signature, live, generation]);

	useEffect(() => {
		const sub = AppState.addEventListener("change", (state) => {
			if (state === "active") void askWatch.refresh();
		});
		return () => sub.remove();
	}, []);

	const health = connection.streamHealth;
	const healthRef = useRef(health);
	healthRef.current = health;

	/* The pill's reading, judged by the SAME rule as the stall refresh below
	 * (`streamLiveness`) but from the last SUCCESSFUL read: the refresh rule counts
	 * an attempt, so a refresh that fails restarts its own 30 s clock (no loop),
	 * yet must not clear the pill - only a read that landed does (spec §6). */
	const judge = useCallback(() => {
		if (AppState.currentState !== "active") return;
		const connectionNow = connectionOf(healthRef.current);
		const lastFrameAt = listStore.getState().lastFrameAt;
		const lastReadAt = askWatch.store.getState().readAt;
		const next = judgePill({
			now: Date.now(),
			connection: connectionNow,
			lastFrameAt,
			lastReadAt,
		});
		if (!samePill(askLiveness.getState(), next)) askLiveness.setState(next);
	}, []);

	// biome-ignore lint/correctness/useExhaustiveDependencies: `health` is the trigger; `judge` reads it through the ref.
	useEffect(judge, [health, judge]);
	useEffect(() => {
		/* A read that landed is what clears the pill: judge when one does. */
		let seen = askWatch.store.getState().readAt;
		const stop = askWatch.store.subscribe((state) => {
			if (state.readAt === seen) return;
			seen = state.readAt;
			judge();
		});
		/* No pill for a conversation or a connection that is gone. */
		return () => {
			stop();
			askLiveness.setState(PILL_HIDDEN);
		};
	}, [judge]);
	useEffect(() => {
		const timer = setInterval(() => {
			if (AppState.currentState !== "active") return;
			judge();
			const verdict = askWatch.liveness({
				lastFrameAt: listStore.getState().lastFrameAt,
				connection: connectionOf(healthRef.current),
			});
			if (verdict === "refresh-now") void askWatch.refresh();
		}, STALL_CHECK_MS);
		return () => clearInterval(timer);
	}, [judge]);

	/* A cue that lands while an asks sheet is open: the sheet is a native Modal and
	 * covers this banner, so the sheet draws its own "N new questions arrived" strip
	 * from what is reported here (ask-sheet-presence.ts). */
	useEffect(() => {
		if (cue !== null) noteAskArrivals(cue.askIds);
	}, [cue]);

	/* The sheet just closed over a banner the reader has already been shown inside
	 * it (Show, or the sheet drawing that ask): drop it instead of repeating it. A
	 * banner for anything the sheet did not show stays, with a fresh timer below. */
	const wasSheetOpen = useRef(false);
	useEffect(() => {
		const closed = wasSheetOpen.current && !sheetOpen;
		wasSheetOpen.current = sheetOpen;
		if (!closed) return;
		const shown = askWatch.store.getState().cue;
		if (
			shown !== null &&
			!bannerStillOwed(shown.askIds, askSheetPresence.getState().acknowledged)
		) {
			askWatch.dismissCue();
		}
	}, [sheetOpen]);

	/* Auto-hide per the cue. A merged cue replaces the banner, so the timer
	 * restarts with it (`cueSeq`). An urgent cue has no timer. It does not run
	 * while a sheet covers the banner: a timer that expires unseen is a banner
	 * silently lost, so it starts (afresh) when the sheet closes. */
	useEffect(() => {
		if (cue === null || cue.autoHideMs === null || sheetOpen) return;
		void cueSeq;
		const timer = setTimeout(askWatch.dismissCue, cue.autoHideMs);
		return () => clearTimeout(timer);
	}, [cue, cueSeq, sheetOpen]);

	/* The announcement. iOS has an imperative API (an assertive cue interrupts, a
	 * polite one queues); Android's is the banner's live region. */
	useEffect(() => {
		if (cue === null || Platform.OS !== "ios") return;
		void cueSeq;
		const text = t("mobile.asks.arrival.announce", {
			title: bannerTitle(cue),
			question: cue.question,
		});
		if (cue.announce === "assertive") {
			AccessibilityInfo.announceForAccessibility(text);
		} else {
			AccessibilityInfo.announceForAccessibilityWithOptions?.(text, {
				queue: true,
			});
		}
	}, [cue, cueSeq]);

	const answer = useCallback(() => {
		const shown = askWatch.store.getState().cue;
		if (shown === null) return;
		const sessionId = shown.sessionIds[0];
		const askId = shown.askIds[0];
		askWatch.dismissCue();
		if (sessionId === undefined || sessionId === "" || askId === undefined) {
			return;
		}
		/* The request first: the screen consumes it once it is in front. On the
		 * conversation already open nothing navigates; elsewhere the screen is
		 * PUSHED, so Back returns to where the reader was (spec §1 case b). */
		requestAskOpen(sessionId, askId);
		const move = answerNavigation(pathname, sessionId);
		if (move === "stay") return;
		const location = answerLocation(
			sessionId,
			listStore.getState().sessionsById.get(sessionId),
		);
		if (move === "back") {
			/* Pop to the conversation already in the stack instead of stacking a second
			 * copy of it over the sub-screen. The pop REPLACES the route's params, so it
			 * carries the same owner hints the push does. */
			router.dismissTo(location as never);
			return;
		}
		router.push(location as never);
	}, [pathname, router]);

	if (cue === null) return null;
	return (
		<AskArrivalBanner
			cue={cue}
			top={insets.top + 8}
			onAnswer={answer}
			onClose={askWatch.dismissCue}
		/>
	);
};
