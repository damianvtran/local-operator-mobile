/**
 * The tap router, mounted once above the router (like the deep-link resolver
 * beside it): a notification the reader taps becomes a pending destination, and
 * the resolver takes it from there — the same path a link takes, with the same
 * rank and the same once-only consumption (ADR 0006 §6.2-6.6).
 *
 * This is the wiring #35 left explicit ("the real trigger waits on S7, the code
 * path does not"): the router is live from this build on, so the day S7's first
 * push lands, the tap already has a route. Renders nothing.
 */

import { useEffect, useRef } from "react";
import { noteConversationPush } from "@/features/deep-links/pending";
import {
	sessionTarget,
	useOpenTopLevel,
} from "@/features/sessions/top-level-navigation";
import {
	ensureAndroidSoundChannels,
	subscribeConversationPushesReceived,
	subscribeNotificationTaps,
} from "@/notifications/native";
import { warmSync } from "@/state/warm-sync";
import { useCustomSoundPrefetch } from "./use-custom-sound-prefetch";
import { useNotificationCategories } from "./use-notification-categories";
import { useSessionNotificationSync } from "./use-session-notification-sync";
import { useSessionPushRegistration } from "./use-session-push-registration";

export const useNotificationTapRouting = (): void => {
	const openTopLevel = useOpenTopLevel();
	const openTopLevelRef = useRef(openTopLevel);
	openTopLevelRef.current = openTopLevel;
	// Registration first: the prefetch needs the device key a registration
	// mints, and re-runs on `onPushRegistration` once it lands.
	useSessionPushRegistration();
	useCustomSoundPrefetch();
	// Cross-device tray/list convergence on foreground `attention` wakes and on
	// app-active / live-list resume (catches what a background push could not).
	useSessionNotificationSync();
	// iOS stack summaries (`categories.ts`): separate hook so a language change
	// re-registers the categories without re-subscribing the listeners below.
	useNotificationCategories();
	useEffect(() => {
		let cancelled = false;
		let unsubscribe: (() => void) | null = null;
		let unsubscribeReceived: (() => void) | null = null;
		/* The Android sound channels are created at app start, before any delivery could
		 * name it (ADR 0006 §5's FCM requirement). Failure is silent by design —
		 * see `ensureAndroidSoundChannels`. */
		void ensureAndroidSoundChannels();
		void (async () => {
			const received = await subscribeConversationPushesReceived((push) => {
				void warmSync.received(push.conversation);
			});
			if (cancelled) received();
			else unsubscribeReceived = received;
			const teardown = await subscribeNotificationTaps(
				noteConversationPush,
				(request) => {
					if (cancelled) return;
					// Foreground tap on `location_request`: open the session screen through
					// the app's one top-level navigation helper (which re-pulls fresh
					// FrontendSessionState on seed). NEVER run GPS from a push handler.
					openTopLevelRef.current(sessionTarget(request.sessionId));
				},
			);
			if (cancelled) {
				teardown();
			} else {
				unsubscribe = teardown;
			}
		})();
		return () => {
			cancelled = true;
			unsubscribe?.();
			unsubscribeReceived?.();
		};
	}, []);
};
