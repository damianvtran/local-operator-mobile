/**
 * React driver for `cloudTarget` on Home: wires `connectionStore` relay `/healthz`
 * probes, `useCloudCapacity()` and explicit timers into the pure reducer in
 * `cloud-target.ts`, and persists user preferences via `cloud-target-store.ts`.
 *
 * Never switches an already-created live conversation and never touches the
 * phone's `route` (`route` changes only via explicit computer selection).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CloudComputeMode } from "@/connection/cloud-client";
import {
	useConnection,
	useConnectionState,
} from "@/features/auth/connection-provider";
import { isRelayError } from "@/relay";
import {
	CLOUD_TARGET_TIMING,
	type ComputeTarget,
	canUseCloudNow,
	type FallbackPolicy,
	type FallbackPromptState,
} from "./cloud-target";
import {
	selectCloudNewChatTarget,
	selectComputerNewChatTarget,
	useCloudTargetStore,
} from "./cloud-target-store";
import { useCloudCapacity } from "./use-cloud-capacity";

export interface HomeCloudTargetController {
	preferredTarget: ComputeTarget;
	draftTarget: ComputeTarget;
	isCloudTarget: boolean;
	computeMode: CloudComputeMode;
	cloudAvailable: boolean;
	cloudReady: boolean;
	canRunCloudCompute: boolean;
	localUnreachable: boolean;
	policy: FallbackPolicy;
	idleTimeoutSeconds: number;
	spotFallback: boolean;
	connectComputerCardDismissed: boolean;
	fallbackPrompt: FallbackPromptState | null;
	canUseNow: boolean;
	/** Seconds since fallback wait started (for `starting.overdue` display). */
	waitElapsedSeconds: number;
	/** Send decision flow entry for an UNSENT Home draft: returns true when the
	 *  caller should send to cloud right now; false when caller should send local
	 *  or await fallback resolution (`fallbackPrompt` drives banner/choice). */
	decideSendTarget: (
		draftKey: string,
		computerName: string | null,
		localConnected: boolean,
	) => "local" | "cloud";
	useCloudNow: () => void;
	keepWaitingLocal: () => void;
	switchDraftToLocal: () => void;
	selectCloudForDraft: (mode?: CloudComputeMode) => void;
	selectComputerForDraft: () => void;
	markConversationStarted: (target: ComputeTarget) => void;
	dismissConnectComputerCard: () => void;
	dismissFallbackExplainer: () => void;
	fallbackExplainerDismissed: boolean;
}

export function useHomeCloudTarget(
	draftKey: string,
	hasUsableComputer: boolean,
): HomeCloudTargetController {
	const store = useCloudTargetStore();
	const machine = store.machine;
	const { cloudAvailable, cloudReady, canRunCloudCompute } = useCloudCapacity();
	const connection = useConnection();
	const route = useConnectionState((s) => s.route);
	const phase = useConnectionState((s) => s.phase);
	const localConnected =
		route !== null && phase === "live" && connection.relay() !== null;

	// Hydrate persisted prefs once.
	useEffect(() => {
		void useCloudTargetStore.getState().hydrate();
	}, []);

	// Bind machine's cloudReady to shared capacity read.
	useEffect(() => {
		store.dispatch({
			type: "cloud_capacity",
			cloudReady,
			at: Date.now(),
		});
	}, [cloudReady, store]);

	// `/healthz` probe loop every `pollMs` while a local computer route exists.
	const relayRef = useRef(connection.relay());
	relayRef.current = connection.relay();
	const hasRoute = route !== null;
	useEffect(() => {
		if (!hasRoute) return;
		let cancelled = false;
		let inFlight = false;
		const probe = async () => {
			if (cancelled || inFlight) return;
			inFlight = true;
			const controller = new AbortController();
			const timer = setTimeout(
				() => controller.abort(),
				CLOUD_TARGET_TIMING.probeTimeoutMs,
			);
			try {
				const client = relayRef.current;
				if (!client) {
					useCloudTargetStore.getState().dispatch({
						type: "health_probe",
						at: Date.now(),
						ok: false,
						transportFailure: true,
					});
					return;
				}
				let timedOut = false;
				await new Promise<void>((resolve, reject) => {
					const timeoutId = setTimeout(() => {
						timedOut = true;
						reject(new Error("healthz probe timed out"));
					}, CLOUD_TARGET_TIMING.probeTimeoutMs);
					client
						.healthz()
						.then(() => {
							clearTimeout(timeoutId);
							resolve();
						})
						.catch((err: unknown) => {
							clearTimeout(timeoutId);
							reject(err);
						});
				}).catch((err: unknown) => {
					if (timedOut) throw err;
					throw err;
				});
				if (!cancelled) {
					useCloudTargetStore.getState().dispatch({
						type: "health_probe",
						at: Date.now(),
						ok: true,
					});
				}
			} catch (cause) {
				if (cancelled) return;
				// 401 (auth) and 402 (tunnel billing) NEVER count as local down.
				if (
					isRelayError(cause) &&
					(cause.status === 401 || cause.status === 402)
				) {
					return;
				}
				const status = isRelayError(cause)
					? (cause.status ?? undefined)
					: undefined;
				useCloudTargetStore.getState().dispatch({
					type: "health_probe",
					at: Date.now(),
					ok: false,
					status,
					transportFailure: status === undefined,
				});
			} finally {
				clearTimeout(timer);
				inFlight = false;
			}
		};
		void probe();
		const interval = setInterval(() => {
			void probe();
		}, CLOUD_TARGET_TIMING.pollMs);
		return () => {
			cancelled = true;
			clearInterval(interval);
		};
	}, [hasRoute]);

	// Open/reset draft target when Home draft identity changes. `hasUsableComputer`
	// reflects real paired computers (never inferred from the default target).
	// biome-ignore lint/correctness/useExhaustiveDependencies: only reset per-draft target when draft identity changes; mid-draft flag changes must not clobber fallback state
	useEffect(() => {
		store.dispatch({
			type: "draft_opened",
			draftKey,
			at: Date.now(),
			hasUsableComputer,
			localConnected,
			cloudAvailable,
		});
		// Only on draft identity change — per-render flag changes must not reset
		// an active fallback choice on the same draft.
	}, [draftKey, store]);

	// Timer ticks during active fallback waiting window.
	const promptActive = machine.fallbackPrompt?.phase === "waiting";
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		if (!promptActive) return;
		const id = setInterval(() => {
			const at = Date.now();
			setNow(at);
			store.dispatch({ type: "send_tick", at });
		}, 250);
		return () => clearInterval(id);
	}, [promptActive, store]);

	const decideSendTarget = useCallback(
		(
			key: string,
			computerName: string | null,
			localOk: boolean,
		): "local" | "cloud" => {
			const current = useCloudTargetStore.getState().machine;
			const target = current.draftTarget ?? current.preferredNewChatTarget;
			if (target.kind === "cloud") return "cloud";
			if (localOk) return "local";
			// Local unreachable: start machine's send decision (≤8 s wait / policy).
			useCloudTargetStore.getState().dispatch({
				type: "send_requested",
				draftKey: key,
				at: Date.now(),
				computerName,
				localConnected: false,
				cloudAvailable,
			});
			// Never dispatch to local while `!localOk`.
			return "cloud";
		},
		[cloudAvailable],
	);

	return useMemo(
		() => ({
			preferredTarget: machine.preferredNewChatTarget,
			draftTarget: machine.draftTarget ?? machine.preferredNewChatTarget,
			isCloudTarget:
				(machine.draftTarget ?? machine.preferredNewChatTarget).kind ===
				"cloud",
			computeMode:
				(machine.draftTarget ?? machine.preferredNewChatTarget).kind === "cloud"
					? (
							(machine.draftTarget ??
								machine.preferredNewChatTarget) as Extract<
								ComputeTarget,
								{ kind: "cloud" }
							>
						).computeMode
					: machine.computeDefault,
			cloudAvailable,
			cloudReady,
			canRunCloudCompute,
			localUnreachable: machine.localUnreachable,
			policy: machine.policy,
			idleTimeoutSeconds: machine.idleTimeoutSeconds,
			spotFallback: machine.spotFallback,
			connectComputerCardDismissed: machine.connectComputerCardDismissed,
			fallbackPrompt: machine.fallbackPrompt,
			canUseNow: canUseCloudNow(
				machine.fallbackPrompt,
				promptActive ? now : Date.now(),
			),
			waitElapsedSeconds:
				machine.fallbackPrompt?.phase === "waiting"
					? Math.floor((now - machine.fallbackPrompt.startedAt) / 1000)
					: 0,
			decideSendTarget,
			useCloudNow: () =>
				useCloudTargetStore
					.getState()
					.dispatch({ type: "use_cloud_now", at: Date.now() }),
			keepWaitingLocal: () =>
				useCloudTargetStore
					.getState()
					.dispatch({ type: "keep_waiting_local", at: Date.now() }),
			switchDraftToLocal: () =>
				useCloudTargetStore
					.getState()
					.dispatch({ type: "switch_draft_to_local", at: Date.now() }),
			selectCloudForDraft: (mode?: CloudComputeMode) => {
				const chosen =
					mode ??
					(useCloudTargetStore.getState().machine.computeDefault || "fast");
				selectCloudNewChatTarget(chosen);
			},
			selectComputerForDraft: () => selectComputerNewChatTarget(),
			markConversationStarted: (target) =>
				useCloudTargetStore.getState().dispatch({
					type: "live_conversation_started",
					target,
					at: Date.now(),
				}),
			dismissConnectComputerCard: () =>
				useCloudTargetStore.getState().dismissConnectComputerCard(),
			dismissFallbackExplainer: () =>
				useCloudTargetStore.getState().dismissFallbackExplainer(),
			fallbackExplainerDismissed: machine.fallbackExplainerDismissed,
		}),
		[
			machine,
			cloudAvailable,
			cloudReady,
			canRunCloudCompute,
			promptActive,
			now,
			decideSendTarget,
		],
	);
}
