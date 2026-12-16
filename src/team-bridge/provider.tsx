/**
 * Hub lifetime, independent of the relay's lifetime. Selecting a computer is
 * deliberately not a prerequisite: a Radient-signed-in phone can read messages
 * with every computer asleep. All hub requests use the connection provider's
 * single-flight OAuth accessor; no second token store exists here.
 */
import { useRouter } from "expo-router";
import {
	createContext,
	type ReactNode,
	useContext,
	useEffect,
	useMemo,
	useRef,
} from "react";
import { AppState, Platform } from "react-native";
import { useStore } from "zustand";
import { useConnection } from "@/features/auth/connection-provider";
import { clearBadgeSource, reassertBadge } from "@/notifications/app-badge";
import { registerBackgroundUnreadScope } from "@/notifications/background-clear";
import { registerBackgroundNotificationTask } from "@/notifications/background-task";
import { loadNotifications } from "@/notifications/native";
import {
	loadNotificationPreferences,
	teamBridgeWanted,
} from "@/notifications/notification-preferences";
import { addPushTokenChangeListener } from "@/notifications/push-token-changes";
import {
	enableAndroidBridgePresentation,
	retireAndroidBridgePresentation,
} from "@/team-bridge/android-presentation";
import { type AvatarCache, createAvatarCache } from "@/team-bridge/avatars";
import {
	backgroundUnreadScope,
	followTeamBridgeBadge,
	TEAM_BRIDGE_BADGE,
} from "@/team-bridge/badge";
import { createHubClient, type HubClient } from "@/team-bridge/client";
import { deliveredBridgeMessages } from "@/team-bridge/delivered-reads";
import { deviceBlocks } from "@/team-bridge/device-blocks";
import { deviceNoticeDismissals } from "@/team-bridge/notice-dismissals";
import {
	createBackoffRetry,
	createRegistrationMemory,
	installTeamBridgeNotifications,
	registerTeamBridgeDevice,
	subscribeTeamBridgeReceived,
	subscribeTeamBridgeTaps,
	unregisterTeamBridgeDevice,
} from "@/team-bridge/push";
import { retirementAccessForAccount } from "@/team-bridge/push-account";
import { createPushLifecycle } from "@/team-bridge/push-lifecycle";
import { teamBridgeThreadPath } from "@/team-bridge/push-payload";
import {
	registerTeamBridgeRetirement,
	retireTeamBridgeScope,
} from "@/team-bridge/retirement";
import {
	accountIdFromToken,
	CONVERSATIONS_FRESH_MS,
	createTeamBridgeStore,
	type TeamBridgeState,
	type TeamBridgeStore,
} from "@/team-bridge/store";
import { teamBridgeFixture } from "@/testing/team-bridge-fixture";

const Context = createContext<
	| (TeamBridgeStore & {
			hub: HubClient;
			avatars: AvatarCache;
			registerPush: () => Promise<void>;
			withdrawPush: () => Promise<void>;
	  })
	| null
>(null);

/**
 * The account boundary is the STORE's, never the children's.
 *
 * A different account still gets a fresh store BEFORE its children render: the
 * value below is memoised on `radientAccountId`, so the render that sees the new
 * id hands every reader the new store, and the `[value]` effects retire the old
 * one (store, avatar cache, push registration) in the same commit.
 *
 * This provider used to get that by keying itself on the account id. It wraps the
 * router (`app/_layout.tsx`), so the key remounted EVERY screen on every account
 * change — a Radient sign-in included. Welcome lost the `initiated` flag that lets
 * its own attempt navigate ("authorise does nothing"), and the (auth) stack was
 * rebuilt on its first route, `custom`: a Radient user stranded on the own-tunnel
 * guide with a Back that had nothing to pop (TestFlight 883, Ola). Pinned by
 * `__tests__/provider-keeps-router.test.ts`.
 */
export function TeamBridgeProvider({ children }: { children: ReactNode }) {
	const connection = useConnection();
	const router = useRouter();
	const unreadRefresh = useRef<() => Promise<void>>(() => Promise.resolve());
	const crossingRefresh = useRef<
		(
			event: "crossing_request_changed" | "crossing_approval_changed",
		) => Promise<void>
	>(() => Promise.resolve());
	const access = useRef(connection.radientAccessToken);
	access.current = connection.radientAccessToken;
	const retirementAccess = useRef(connection.radientRetirementAccessToken);
	retirementAccess.current = connection.radientRetirementAccessToken;
	const fixture = useMemo(() => teamBridgeFixture(), []);
	const value = useMemo(() => {
		// The connection's accessor is refreshable across account replacements.
		// A retiring UI client must never replay its upload (or cleanup) as the
		// replacement account; token ownership is not a second auth lifecycle.
		const owner = connection.radientAccountId;
		const accessToken = async (options?: {
			force?: boolean;
		}): Promise<string | null> => {
			// Check before the general accessor: even a rejected old request must
			// not spend the replacement provider's refresh grant (including A→null→A).
			if (!scope.isActive()) return null;
			const token = fixture ? fixture.token : await access.current(options);
			return scope.isActive() &&
				(fixture || (owner && accountIdFromToken(token) === owner))
				? token
				: null;
		};
		const hub = createHubClient({
			accessToken,
			...(fixture ? { baseUrl: fixture.baseUrl } : {}),
		});
		// Captured by this account's value, not read from a later render.
		let registeredHub: { hub: HubClient; token: string } | null = null;
		const bindAccount = async (retiring = false) => {
			const token = await (retiring && !fixture
				? owner
					? retirementAccess.current({ accountId: owner })
					: null
				: accessToken());
			if (!token) return null;
			// Push cleanup must not accidentally DELETE under a replacement login.
			// Pin this operation's grant; the general UI client remains refreshable.
			return {
				token,
				hub: createHubClient({
					accessToken: async () => token,
					...(fixture ? { baseUrl: fixture.baseUrl } : {}),
				}),
			};
		};
		// Dedupe and backoff for THIS account's hub registration; a new account
		// value starts clean (`push.ts`, RATE DISCIPLINE).
		const registration = createRegistrationMemory();
		// A trigger refused by the backoff gets one retry when it ends; `pushes`
		// re-checks the preference, sign-in and lease, so a late fire is safe.
		const backoffRetry = createBackoffRetry(registration, () => {
			void pushes.register().catch(() => undefined);
		});
		const pushes = createPushLifecycle({
			closePresentation: () => retireAndroidBridgePresentation(owner),
			register: async (isCurrent) => {
				/* The Team Bridge switch (Settings → Notifications) is app-only:
				 * the hub has no per-type filter, so "off" means this phone is not
				 * registered with it at all. Checked here, after the stored choice
				 * is read, so launch and foreground re-registration honour it too. */
				if (!teamBridgeWanted(await loadNotificationPreferences())) {
					if (isCurrent()) retireAndroidBridgePresentation(owner);
					return;
				}
				const bound = await bindAccount();
				if (!bound || !isCurrent()) return;
				registeredHub = bound;
				const outcome = await registerTeamBridgeDevice(
					bound.hub,
					isCurrent,
					registration,
				);
				if (!isCurrent()) return;
				if (owner && (outcome === "registered" || outcome === "unchanged"))
					enableAndroidBridgePresentation(owner);
				if (outcome === "backoff") backoffRetry.arm();
			},
			unregister: async () => {
				// Withdraw and sign-out: nothing may re-register this account.
				backoffRetry.cancel();
				const bound = registeredHub ?? (await bindAccount(true));
				if (bound) {
					const cleanup = createHubClient({
						accessToken: retirementAccessForAccount(bound.token, (options) =>
							fixture
								? Promise.resolve(fixture.token)
								: retirementAccess.current(options),
						),
						...(fixture ? { baseUrl: fixture.baseUrl } : {}),
					});
					await unregisterTeamBridgeDevice(cleanup);
				}
				registeredHub = null;
				// The row is gone (or going): the next register must PUT, not
				// skip as "unchanged". A pending backoff still stands.
				registration.accepted = null;
			},
		});
		const scope = createTeamBridgeStore({
			hub: () => hub,
			accessToken,
			dismissals: deviceNoticeDismissals,
			blocks: Platform.OS === "android" ? deviceBlocks : undefined,
			delivered: deliveredBridgeMessages,
		});
		return {
			...scope,
			hub,
			// Created with this account-keyed value, so a different account
			// never reads this cache (`src/team-bridge/avatars.ts`).
			avatars: createAvatarCache(),
			pushes,
			backoffRetry,
			registerPush: () => pushes.register(),
			/** The Team Bridge switch turned off: DELETE this phone's hub
			 *  registration, ordered after any PUT already in flight. */
			withdrawPush: () => pushes.withdraw(),
		};
	}, [fixture, connection.radientAccountId]);
	useEffect(() => {
		const remove = registerTeamBridgeRetirement(() => {
			value.actions.retire();
			return retireTeamBridgeScope(value);
		});
		// The icon badge follows THIS account's unread total for exactly the
		// provider's lifetime (`src/team-bridge/badge.ts`).
		const stopBadge = followTeamBridgeBadge(value.store);
		return () => {
			// The account boundary: a retired store never publishes the reset that
			// would clear the badge, so A's count is dropped here before B reads.
			stopBadge();
			void clearBadgeSource(TEAM_BRIDGE_BADGE);
			/*
			 * `value` is memoised on the account id, so this teardown IS the account
			 * boundary, including a direct A→B replacement without signed-out (and
			 * provider unmount). Permanently retire the store and clear decoded media:
			 * A's late upload refusal must not reset B's module-level image cache.
			 */
			value.actions.retire();
			// Account replacement retires this value; drop its photos now
			// rather than waiting for the collector, and retire reads in flight.
			value.avatars.clear();
			remove();
			// Synchronously, so no backoff retry can fire across the boundary.
			value.backoffRetry.cancel();
			void value.pushes.retire().catch(() => undefined);
		};
	}, [value]);
	useEffect(() => {
		if (!connection.coldStartSettled && !fixture) return;
		if (!connection.radientSignedIn && !fixture) {
			value.pushes.suspend();
			value.actions.reset();
			// Signed out: no Bridge count may stay on the icon.
			void clearBadgeSource(TEAM_BRIDGE_BADGE);
			value.avatars.clear();
			void value.actions.checkStatus();
			return;
		}
		value.pushes.activate();
		// Signed in: the silent attention push may now re-read THIS account's
		// unread from the background (`notifications/background-clear.ts`). The
		// registration lasts exactly as long as this signed-in branch, so a task
		// that runs signed out, or after the switch, finds no scope and writes
		// nothing.
		const stopBackground = registerBackgroundUnreadScope(
			backgroundUnreadScope(value),
		);
		void registerBackgroundNotificationTask();
		let disposed = false;
		const current = () => !disposed && value.isActive();
		const refresh = () => {
			if (!current()) return;
			const state = value.store.getState();
			if (state.gate === "open") {
				void value.actions.refreshUnread(current).then(() => {
					if (!current()) return;
					const latest = value.store.getState();
					if (latest.crossingEnabled && !latest.crossingSummaryKnown) {
						void value.actions.refreshCrossingSummary(current);
					}
				});
			} else if (state.gate === "plan_required" && state.crossingEnabled) {
				// Free/Personal accounts can still receive incoming Crossing requests.
				void value.actions.refreshCrossingSummary(current);
			}
			void value.registerPush().catch(() => undefined);
		};
		void value.actions.checkStatus().then(refresh);
		// A silent push is best effort. While active, use the existing list
		// freshness window even if no Bridge screen is mounted. Polling must
		// never trigger device registration or run in the background.
		let poll: ReturnType<typeof setInterval> | undefined;
		const polling = (active: boolean) => {
			clearInterval(poll);
			if (active)
				poll = setInterval(async () => {
					if (!current()) return;
					// Recover launch-offline without repeatedly asking a refused gate.
					if (value.store.getState().gate === "unavailable")
						await value.actions.checkStatus();
					if (!current() || AppState.currentState !== "active") return;
					const state = value.store.getState();
					if (state.gate === "open") {
						void value.actions.refreshUnread();
					} else if (state.gate === "plan_required" && state.crossingEnabled) {
						void value.actions.refreshCrossingSummary();
					}
				}, CONVERSATIONS_FRESH_MS);
		};
		polling(AppState.currentState === "active");
		const subscription = AppState.addEventListener("change", (state) => {
			polling(state === "active");
			if (state === "active") {
				// Re-write the known number at once (the OS may hold another), then
				// the refresh's answer moves it through the store subscription.
				void reassertBadge();
				refresh();
			}
		});
		let tokenSubscription: { remove: () => void } | undefined;
		// Providers can rotate a token while the app is running, not just at launch.
		void loadNotifications()
			.then((module) => {
				if (!module || disposed) return;
				// Only a CHANGED token: every registration's own token read fires
				// this event, and reacting to that echo is the loop that PUT
				// ~20/s in builds 1139/1157 (`push-token-changes.ts`).
				tokenSubscription = addPushTokenChangeListener(module, () => {
					void value.registerPush().catch(() => undefined);
				});
			})
			.catch(() => undefined);
		return () => {
			disposed = true;
			clearInterval(poll);
			stopBackground();
			subscription.remove();
			tokenSubscription?.remove();
		};
	}, [connection.coldStartSettled, connection.radientSignedIn, fixture, value]);

	useEffect(() => {
		let disposed = false;
		let teardown: (() => void) | undefined;
		void installTeamBridgeNotifications();
		void subscribeTeamBridgeTaps((push) => {
			// The route owns admission. A cold tap can arrive before OAuth restore;
			// routing now retains its destination while the gate waits for restore.
			router.push(teamBridgeThreadPath(push) as never);
			// The tap says the account's unread or Crossing queue moved; re-read it for the badge.
			if (push.approval) {
				void crossingRefresh.current("crossing_approval_changed");
			} else {
				void unreadRefresh.current();
			}
		}).then((stop) => {
			if (disposed) stop();
			else teardown = stop;
		});
		return () => {
			disposed = true;
			teardown?.();
		};
	}, [router]);
	useEffect(() => {
		// The ref, not `value`, so the once-per-process tap effect above reaches
		// the CURRENT account's store after an account switch.
		if (
			!fixture &&
			(!connection.coldStartSettled || !connection.radientSignedIn)
		)
			return;
		let disposed = false;
		unreadRefresh.current = () => value.actions.refreshUnread();
		crossingRefresh.current = (event) =>
			value.actions.handleCrossingEvent(event);
		let teardown: (() => void) | undefined;
		// A Team Bridge push arriving while the app runs (foreground, or a
		// background delivery the OS hands to JS) means unread moved: re-read the
		// authoritative total rather than counting pushes (ADR 0006 §1.4).
		void subscribeTeamBridgeReceived(
			(push) => {
				if (disposed) return;
				if (push.approval) {
					void value.actions.handleCrossingEvent("crossing_approval_changed");
				} else {
					void value.actions.refreshUnread();
				}
			},
			() => {
				if (!disposed && AppState.currentState === "active")
					void value.actions.refreshUnread(() => !disposed);
			},
			(event) => {
				if (!disposed) void value.actions.handleCrossingEvent(event);
			},
		).then((stop) => {
			if (disposed) stop();
			else teardown = stop;
		});
		return () => {
			disposed = true;
			unreadRefresh.current = () => Promise.resolve();
			crossingRefresh.current = () => Promise.resolve();
			teardown?.();
		};
	}, [value, fixture, connection.coldStartSettled, connection.radientSignedIn]);
	return <Context.Provider value={value}>{children}</Context.Provider>;
}

/** Render the same messaging screens without mounting account effects, push
 * registration/retirement, badge publishers or notification routing. */
export function EmbeddedTeamBridgeProvider({
	value,
	children,
}: {
	value: TeamBridgeStore & { hub: HubClient; avatars: AvatarCache };
	children: ReactNode;
}) {
	const scoped = useMemo(() => {
		const unsupported = async () => {
			throw new Error("No device registration in an embedded workspace");
		};
		return { ...value, registerPush: unsupported, withdrawPush: unsupported };
	}, [value]);
	return <Context.Provider value={scoped}>{children}</Context.Provider>;
}

export function useTeamBridge() {
	const context = useContext(Context);
	if (!context) throw new Error("Team Bridge needs its hub provider");
	return context;
}

export function useTeamBridgeState<T>(
	selector: (state: TeamBridgeState) => T,
): T {
	return useStore(useTeamBridge().store, selector);
}
