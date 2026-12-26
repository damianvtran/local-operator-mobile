/**
 * Foreground + app-active cross-device convergence for computer notifications.
 *
 * Why this exists alongside `background-task.ts`:
 *  - Silent `attention` pushes arrive while the app is IN THE FOREGROUND via
 *    `addNotificationReceivedListener`, and were previously ignored (only
 *    conversation alert pushes were read there). Reading on desktop while the
 *    phone sits open on Home left iOS banners and list unread markers stale.
 *  - A phone whose app was FORCE-QUIT or OFFLINE while the reader cleared
 *    sessions on desktop never receives the silent push at all. Running one
 *    reconcile once the route is live with its first frame (`liveFrameAt !==
 *    null`) and on every return to `AppState === "active"` cleans the delivered
 *    tray from authoritative state without needing a push to have arrived.
 *
 * Never touches Team Bridge banners or `attention.db` completion tokens, never
 * marks anything read (read-only reconcile + list repaint), and never opens
 * credentials: only runs on an already-live route with its `client`.
 */

import { useEffect, useRef } from "react";
import { AppState } from "react-native";

import {
	connectionStore,
	currentWarmScope,
	listStore,
	useConnection,
	useConnectionState,
	useListState,
} from "@/features/auth/connection-provider";
import { pushComputerHandles } from "@/features/session/warm-store";
import type { RelayEndpoints } from "@/relay";
import { isUsable } from "@/state/connection-store";
import { attentionPushFromData } from "./payload";
import {
	loadNativeTrayPort,
	reconcileRelaySessionBanners,
} from "./relay-session-reconcile";
import { sessionPushRouteKey } from "./session-push-registration-state";

/** Coalesce bursts of silent `attention` pushes into one reconcile pass. */
export const FOREGROUND_RECONCILE_DEBOUNCE_MS = 750;

export const useSessionNotificationSync = (): void => {
	const { relay } = useConnection();
	const relayRef = useRef(relay);
	relayRef.current = relay;

	const route = useConnectionState((s) => s.route);
	const revision = useConnectionState((s) => s.revision);
	const live = useConnectionState((s) => isUsable(s));
	const generation = useListState((s) => s.connectionGeneration);
	const liveFrameAt = useListState((s) => s.liveFrameAt);
	const routeKey = route ? sessionPushRouteKey(route) : null;
	const ready = live && route !== null && liveFrameAt !== null;

	useEffect(() => {
		if (!ready || route === null || routeKey === null) return;
		let stopped = false;
		let running = false;
		let queued = false;
		let timer: ReturnType<typeof setTimeout> | null = null;
		let currentRun: AbortController | null = null;

		const isCurrent = (
			controller: AbortController,
			client: RelayEndpoints,
		): boolean =>
			!stopped &&
			!controller.signal.aborted &&
			AppState.currentState === "active" &&
			listStore.getState().connectionGeneration === generation &&
			// `connectionStore` revision bumps on startRoute / endRoute only.
			connectionStore.getState().revision === revision &&
			relayRef.current() === client;

		const run = async (): Promise<void> => {
			if (stopped || running || AppState.currentState !== "active") {
				if (running && !stopped && AppState.currentState === "active")
					queued = true;
				return;
			}
			const client = relayRef.current();
			if (client === null) return;
			running = true;
			const controller = new AbortController();
			currentRun = controller;
			try {
				const tray = await loadNativeTrayPort();
				if (tray === null || !isCurrent(controller, client)) return;
				let expectedComputer: string | null = null;
				try {
					expectedComputer = await pushComputerHandles.lookup({
						accountId: currentWarmScope()?.accountId ?? null,
						routeKey,
					});
				} catch {
					expectedComputer = null;
				}
				if (!isCurrent(controller, client)) return;
				await reconcileRelaySessionBanners(
					client,
					{
						tray,
						list: listStore,
						generation,
						isCurrent: () => isCurrent(controller, client),
					},
					{ signal: controller.signal, expectedComputer },
				);
			} catch {
				/* Best-effort foreground sync never surfaces an error banner. */
			} finally {
				running = false;
				if (currentRun === controller) currentRun = null;
				if (queued && !stopped && AppState.currentState === "active") {
					queued = false;
					schedule(0);
				}
			}
		};

		const schedule = (delayMs: number): void => {
			if (stopped || AppState.currentState !== "active") return;
			if (running) {
				queued = true;
				return;
			}
			if (timer !== null) clearTimeout(timer);
			timer = setTimeout(() => {
				timer = null;
				void run();
			}, delayMs);
		};

		const cancelPending = (): void => {
			queued = false;
			if (timer !== null) {
				clearTimeout(timer);
				timer = null;
			}
			currentRun?.abort();
		};

		const appStateSub = AppState.addEventListener("change", (state) => {
			if (state === "active") schedule(0);
			else cancelPending();
		});

		let disposedSub = false;
		let removeReceived: (() => void) | null = null;
		void import("./native")
			.then(({ loadNotifications }) => loadNotifications())
			.then((module) => {
				if (module === null) return;
				if (stopped || disposedSub) return;
				try {
					const subscription = module.addNotificationReceivedListener(
						(notification) => {
							if (stopped || AppState.currentState !== "active") return;
							const attention = attentionPushFromData(
								notification.request.content.data,
							);
							if (attention !== null)
								schedule(FOREGROUND_RECONCILE_DEBOUNCE_MS);
						},
					);
					removeReceived = () => subscription.remove();
					if (stopped || disposedSub) {
						subscription.remove();
						removeReceived = null;
					}
				} catch {
					/* Binary without listener support: foreground/AppState still run. */
				}
			})
			.catch(() => undefined);

		// Initial pass once this generation has a live frame: clears banners read
		// on desktop while this phone's app was force-quit or offline.
		schedule(0);

		return () => {
			stopped = true;
			disposedSub = true;
			cancelPending();
			appStateSub.remove();
			removeReceived?.();
		};
	}, [ready, route, routeKey, generation, revision]);
};
