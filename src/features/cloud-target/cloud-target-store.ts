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

export const useCloudTargetStore = create<CloudTargetStoreState>(
	(set, get) => ({
		machine: DEFAULT_CLOUD_TARGET_STATE,
		hydrated: false,
		dispatch: (event) => {
			set((state) => {
				const next = cloudTargetReducer(state.machine, event);
				// Returning the exact `state` reference lets zustand skip notify on
				// no-op reducer transitions (prevents passive-effect render loops).
				return next === state.machine ? state : { machine: next };
			});
		},
		setPreferredComputeMode: (mode) => {
			const machine = get().machine;
			const target =
				machine.preferredNewChatTarget.kind === "cloud"
					? { kind: "cloud" as const, computeMode: mode }
					: machine.preferredNewChatTarget;
			get().dispatch({
				type: "preferred_target_selected",
				target,
				at: Date.now(),
			});
			get().dispatch({ type: "compute_default_changed", computeMode: mode });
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
			try {
				const { preferenceStore } = await import("@/state/preferences");
				const keys = Object.values(CLOUD_PREF_KEYS);
				const values = await Promise.all(
					keys.map(
						async (key) => [key, await preferenceStore.get(key)] as const,
					),
				);
				const raw: Record<string, string | null> = {};
				for (const [k, v] of values) raw[k] = v;
				const parsed = parsePersistedCloudPrefs(raw);
				const current = get().machine;
				set({
					hydrated: true,
					machine: {
						...current,
						preferredNewChatTarget:
							parsed.preferredTargetKind === "cloud"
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
				set({ hydrated: true });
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
