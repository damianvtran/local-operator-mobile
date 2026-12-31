/**
 * React driver for `cloudTarget` on Home: wires `connectionStore` relay `/healthz`
 * probes, `useCloudCapacity()` and explicit timers into the pure reducer in
 * `cloud-target.ts`, and persists user preferences via `cloud-target-store.ts`.
 *
 * Never switches an already-created live conversation and never touches the
 * phone's `route` (`route` changes only via explicit computer selection).
 *
 * Subscription rule (Designer B1): NEVER subscribe to the whole store object
 * (`useCloudTargetStore()` creates a new outer reference on every `set`, so an
 * effect dep on `store` loops `dispatch` → render → effect → `dispatch` until
 * React #185). Subscribe only to narrow slices (`s.machine`, `s.dispatch`).
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";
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
	cloudTargetReducer,
	DEFAULT_CLOUD_TARGET_STATE,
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
	editable = true,
	probeAllowed = true,
): HomeCloudTargetController {
	const connection = useConnection();
	const { radientAccountId, radientSignedIn } = connection;
	// Fence the first render synchronously, but never notify other Zustand
	// subscribers from inside render. Bind before paint and before hydration.
	const account = radientSignedIn && radientAccountId ? radientAccountId : null;
	const machine = useCloudTargetStore((s) =>
		s.accountScopeId === account ? s.machine : DEFAULT_CLOUD_TARGET_STATE,
	);
	useLayoutEffect(() => {
		useCloudTargetStore.getState().syncAccountScope(account, !!account);
		void useCloudTargetStore.getState().hydrate();
	}, [account]);
	const dispatch = useCloudTargetStore((s) => s.dispatch);
	const { cloudAvailable, cloudReady, canRunCloudCompute } = useCloudCapacity();
	const route = useConnectionState((s) => s.route);
	const phase = useConnectionState((s) => s.phase);
	const localConnected =
		route !== null && phase === "live" && connection.relay() !== null;

	// Bind machine's cloudReady to shared capacity read (narrow stable `dispatch`).
	useEffect(() => {
		dispatch({
			type: "cloud_capacity",
			cloudReady: !!account && cloudReady,
			at: Date.now(),
		});
	}, [account, cloudReady, dispatch]);

	// `/healthz` probe loop every `pollMs` while a local computer route exists,
	// paused while the app is backgrounded (battery/radio economy).
	const relayRef = useRef(connection.relay());
	relayRef.current = connection.relay();
	const routeKey =
		!probeAllowed || route === null ? null : JSON.stringify(route);
	const previousRoute = useRef(routeKey);
	useEffect(() => {
		if (previousRoute.current !== routeKey) {
			previousRoute.current = routeKey;
			dispatch({ type: "route_changed" });
		}
		if (routeKey === null) return;
		let cancelled = false;
		let inFlight = false;
		let interval: ReturnType<typeof setInterval> | null = null;
		let appStateSub: { remove: () => void } | null = null;
		const isForeground = () => {
			try {
				return AppState.currentState !== "background";
			} catch {
				return true;
			}
		};
		const probe = async () => {
			if (cancelled || inFlight) return;
			inFlight = true;
			try {
				const client = relayRef.current;
				// A missing grant while minting/refused is not a failed /healthz.
				if (!client) return;
				await new Promise<void>((resolve, reject) => {
					const timeoutId = setTimeout(() => {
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
				inFlight = false;
			}
		};
		const startLoop = () => {
			if (interval !== null || cancelled) return;
			void probe();
			interval = setInterval(() => {
				void probe();
			}, CLOUD_TARGET_TIMING.pollMs);
		};
		const stopLoop = () => {
			if (interval !== null) {
				clearInterval(interval);
				interval = null;
			}
		};
		if (isForeground()) startLoop();
		try {
			appStateSub = AppState.addEventListener("change", (next) => {
				if (next === "active") startLoop();
				else stopLoop();
			});
		} catch {
			if (interval === null) startLoop();
		}
		return () => {
			cancelled = true;
			stopLoop();
			appStateSub?.remove();
		};
	}, [routeKey, dispatch]);

	// Reconsider the *unsent* draft as sign-in, discovery and capacity settle.
	useEffect(() => {
		if (!editable || (machine.draftPinned && machine.draftKey === draftKey))
			return;
		const event = {
			type: "draft_opened" as const,
			draftKey,
			at: Date.now(),
			hasUsableComputer,
			localConnected,
			cloudAvailable,
		};
		if (cloudTargetReducer(machine, event) !== machine) dispatch(event);
	}, [
		draftKey,
		editable,
		hasUsableComputer,
		localConnected,
		cloudAvailable,
		dispatch,
		machine,
	]);

	// Timer ticks during active fallback waiting window.
	const promptActive = machine.fallbackPrompt?.phase === "waiting";
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		if (!promptActive) return;
		const id = setInterval(() => {
			const at = Date.now();
			setNow(at);
			dispatch({ type: "send_tick", at });
		}, 250);
		return () => clearInterval(id);
	}, [promptActive, dispatch]);

	return useMemo(() => {
		const target = machine.draftTarget ?? machine.preferredNewChatTarget;
		return {
			preferredTarget: machine.preferredNewChatTarget,
			draftTarget: target,
			isCloudTarget: target.kind === "cloud",
			computeMode:
				target.kind === "cloud" ? target.computeMode : machine.computeDefault,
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
			useCloudNow: () => dispatch({ type: "use_cloud_now", at: Date.now() }),
			keepWaitingLocal: () =>
				dispatch({ type: "keep_waiting_local", at: Date.now() }),
			switchDraftToLocal: () =>
				dispatch({ type: "switch_draft_to_local", at: Date.now() }),
			selectCloudForDraft: (mode?: CloudComputeMode) => {
				const chosen =
					mode ??
					(useCloudTargetStore.getState().machine.computeDefault || "fast");
				selectCloudNewChatTarget(chosen);
			},
			selectComputerForDraft: () => selectComputerNewChatTarget(),
			markConversationStarted: (target) =>
				dispatch({
					type: "live_conversation_started",
					target,
					at: Date.now(),
				}),
			dismissConnectComputerCard: () =>
				useCloudTargetStore.getState().dismissConnectComputerCard(),
			dismissFallbackExplainer: () =>
				useCloudTargetStore.getState().dismissFallbackExplainer(),
			fallbackExplainerDismissed: machine.fallbackExplainerDismissed,
		};
	}, [
		machine,
		cloudAvailable,
		cloudReady,
		canRunCloudCompute,
		promptActive,
		now,
		dispatch,
	]);
}
