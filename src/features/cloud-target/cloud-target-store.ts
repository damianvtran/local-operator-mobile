/**
 * Zustand binding for the cloud target machine + `preferenceStore` persistence.
 *
 * Stores only non-secret device preferences (target kind/compute mode, fallback
 * policy, idle timeout, spot fallback, dismissal flags) in `preferenceStore`.
 * `route` is NEVER persisted here and NEVER written to `connectionStore`: picking
 * a new-chat target must not tear down the phone's live computer route.
 */

import { create } from "zustand";
import type { CloudComputeMode } from "@/connection/cloud-client";
import {
	CLOUD_PREF_KEYS,
	type CloudTargetEvent,
	type CloudTargetMachineState,
	cloudTargetReducer,
	DEFAULT_CLOUD_TARGET_STATE,
	type FallbackPolicy,
	parsePersistedCloudPrefs,
} from "./cloud-target";

interface CloudTargetStoreState {
	machine: CloudTargetMachineState;
	hydrated: boolean;
	/** Radient account that currently owns the in-memory target preference. */
	accountScopeId: string | null;
	/**
	 * Bind target preference to `accountId` synchronously (idempotent when the
	 * account has not changed). Resets A's in-memory target when account becomes
	 * B so a fresh Home mount under B never adopts A's `preferredNewChatTarget`,
	 * even if A switched accounts while Home was unmounted.
	 */
	syncAccountScope: (accountId: string | null, signedIn: boolean) => void;
	dispatch: (event: CloudTargetEvent) => void;
	setPreferredComputeMode: (mode: CloudComputeMode) => void;
	setPolicy: (policy: FallbackPolicy) => void;
	setIdleTimeoutSeconds: (seconds: number) => void;
	setSpotFallback: (enabled: boolean) => void;
	dismissConnectComputerCard: () => void;
	dismissFallbackExplainer: () => void;
	/** Clear per-account in-memory draft target/prompt on sign-out or account switch. */
	resetForAccountChange: () => void;
	hydrate: () => Promise<void>;
}

async function persistSafe(key: string, value: string): Promise<void> {
	try {
		// Loaded lazily so importing the store never evaluates native file/storage
		// modules in headless renderers that mock leaf UI only.
		const { preferenceStore } = await import("@/state/preferences");
		await preferenceStore.set(key, value);
	} catch {
		// Best-effort preference persistence: never block a UI choice on disk.
	}
}

const PREFERRED_TARGET_OWNER_KEY = "mobile.cloud.target.owner_account_id";

export const useCloudTargetStore = create<CloudTargetStoreState>(
	(set, get) => ({
		machine: DEFAULT_CLOUD_TARGET_STATE,
		hydrated: false,
		accountScopeId: null,
		syncAccountScope: (accountId, signedIn) => {
			const key =
				signedIn && accountId !== null && accountId !== "" ? accountId : null;
			if (get().accountScopeId === key) return;
			// Binding the first signed-in render must not overwrite this account's
			// saved choice before hydration has read and verified its owner.
			const firstBind = get().accountScopeId === null;
			set((state) => ({
				accountScopeId: key,
				hydrated: !firstBind && state.hydrated,
				machine: {
					...DEFAULT_CLOUD_TARGET_STATE,
					computeDefault: state.machine.computeDefault,
					policy: state.machine.policy,
					idleTimeoutSeconds: state.machine.idleTimeoutSeconds,
					spotFallback: state.machine.spotFallback,
					connectComputerCardDismissed:
						state.machine.connectComputerCardDismissed,
					fallbackExplainerDismissed: state.machine.fallbackExplainerDismissed,
				},
			}));
			if (!firstBind) {
				void persistSafe(
					CLOUD_PREF_KEYS.preferredNewChatTarget,
					JSON.stringify({ kind: "computer" }),
				);
				void persistSafe(PREFERRED_TARGET_OWNER_KEY, key ?? "");
			}
		},
		dispatch: (event) => {
			set((state) => {
				const next = cloudTargetReducer(state.machine, event);
				// Returning the exact `state` reference lets zustand skip notify on
				// no-op reducer transitions (prevents passive-effect render loops).
				return next === state.machine ? state : { machine: next };
			});
			if (event.type === "preferred_target_selected") {
				void persistSafe(
					PREFERRED_TARGET_OWNER_KEY,
					get().accountScopeId ?? "",
				);
			}
		},
		setPreferredComputeMode: (mode) => {
			// A speed setting is not an explicit computer selection and must not
			// pin a device on a Cloud-only landing or cancel a pending wait.
			get().dispatch({ type: "compute_default_changed", computeMode: mode });
			const target = get().machine.preferredNewChatTarget;
			void persistSafe(CLOUD_PREF_KEYS.computeDefault, mode);
			void persistSafe(
				CLOUD_PREF_KEYS.preferredNewChatTarget,
				JSON.stringify(
					target.kind === "cloud"
						? { kind: "cloud", computeMode: target.computeMode }
						: { kind: "computer" },
				),
			);
		},
		setPolicy: (policy) => {
			get().dispatch({ type: "policy_changed", policy, at: Date.now() });
			void persistSafe(CLOUD_PREF_KEYS.policy, policy);
		},
		setIdleTimeoutSeconds: (seconds) => {
			get().dispatch({ type: "idle_timeout_changed", seconds });
			void persistSafe(CLOUD_PREF_KEYS.idleTimeoutSeconds, String(seconds));
		},
		setSpotFallback: (enabled) => {
			get().dispatch({ type: "spot_fallback_changed", enabled });
			void persistSafe(CLOUD_PREF_KEYS.spotFallback, enabled ? "1" : "0");
		},
		dismissConnectComputerCard: () => {
			get().dispatch({ type: "connect_card_dismissed" });
			void persistSafe(CLOUD_PREF_KEYS.connectComputerCardDismissed, "1");
		},
		dismissFallbackExplainer: () => {
			get().dispatch({ type: "explainer_dismissed" });
			void persistSafe(CLOUD_PREF_KEYS.fallbackExplainerDismissed, "1");
		},
		resetForAccountChange: () => {
			set((state) => ({
				machine: {
					...state.machine,
					preferredNewChatTarget: { kind: "computer", route: null },
					draftTarget: null,
					draftKey: null,
					fallbackPrompt: null,
					lastFallbackAt: null,
					cloudReady: false,
				},
			}));
			void persistSafe(
				CLOUD_PREF_KEYS.preferredNewChatTarget,
				JSON.stringify({ kind: "computer" }),
			);
		},
		hydrate: async () => {
			if (get().hydrated) return;
			const scope = get().accountScopeId;
			try {
				const { preferenceStore } = await import("@/state/preferences");
				const keys = Object.values(CLOUD_PREF_KEYS);
				const values = await Promise.all(
					keys.map(
						async (key) => [key, await preferenceStore.get(key)] as const,
					),
				);
				const ownerRaw = await import("@/state/preferences").then(
					({ preferenceStore }) =>
						preferenceStore.get(PREFERRED_TARGET_OWNER_KEY),
				);
				if (get().accountScopeId !== scope) return;
				const raw: Record<string, string | null> = {};
				for (const [k, v] of values) raw[k] = v;
				const parsed = parsePersistedCloudPrefs(raw);
				const current = get().machine;
				// Never adopt another account's persisted cloud target (or a target
				// from before account scoping when signed into an account now).
				const ownerMatches =
					ownerRaw === (get().accountScopeId ?? "") ||
					(ownerRaw === null && get().accountScopeId === null);
				const adoptCloud =
					parsed.preferredTargetKind === "cloud" && ownerMatches;
				set({
					hydrated: true,
					machine: {
						...current,
						preferredNewChatTarget: current.draftPinned
							? current.preferredNewChatTarget
							: adoptCloud
								? { kind: "cloud", computeMode: parsed.preferredComputeMode }
								: {
										kind: "computer",
										route:
											current.preferredNewChatTarget.kind === "computer"
												? current.preferredNewChatTarget.route
												: null,
									},
						computeDefault: parsed.computeDefault,
						policy: parsed.policy,
						idleTimeoutSeconds: parsed.idleTimeoutSeconds,
						spotFallback: parsed.spotFallback,
						connectComputerCardDismissed: parsed.connectComputerCardDismissed,
						fallbackExplainerDismissed: parsed.fallbackExplainerDismissed,
					},
				});
			} catch {
				if (get().accountScopeId === scope) set({ hydrated: true });
			}
		},
	}),
);

/** Pick `Radient Cloud` for new chats WITHOUT touching `route`. */
export function selectCloudNewChatTarget(mode?: CloudComputeMode): void {
	const chosen =
		mode ?? useCloudTargetStore.getState().machine.computeDefault ?? "fast";
	useCloudTargetStore.getState().dispatch({
		type: "preferred_target_selected",
		target: { kind: "cloud", computeMode: chosen },
		at: Date.now(),
	});
	void persistSafe(
		CLOUD_PREF_KEYS.preferredNewChatTarget,
		JSON.stringify({ kind: "cloud", computeMode: chosen }),
	);
}

/** Pick local computer for new chats WITHOUT touching `route`. */
export function selectComputerNewChatTarget(): void {
	const current = useCloudTargetStore.getState().machine.preferredNewChatTarget;
	useCloudTargetStore.getState().dispatch({
		type: "preferred_target_selected",
		target: {
			kind: "computer",
			route: current.kind === "computer" ? current.route : null,
		},
		at: Date.now(),
	});
	void persistSafe(
		CLOUD_PREF_KEYS.preferredNewChatTarget,
		JSON.stringify({ kind: "computer" }),
	);
}
