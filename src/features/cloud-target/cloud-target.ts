/**
 * Pure new-chat target & local-unreachability state machine for mobile
 * Radient Cloud (RFC §7.3 items 2–4).
 *
 * Separates `route` (which computer the phone's transport is attached to) from
 * `preferredNewChatTarget` (where the NEXT new conversation runs). Switching
 * the new-chat target NEVER touches `route` and never tears down local SSE/list
 * sync, and NEVER switches an already-created live conversation.
 *
 * Pure TypeScript with zero React Native / zustand imports: Node `vitest` drives
 * every timing transition with explicit `at` timestamps.
 */

import type { RouteProfile } from "@/connection";
import {
	CLOUD_IDLE_TIMEOUTS,
	type CloudComputeMode,
	isCloudComputeMode,
} from "@/connection/cloud-client";
import { CONNECTOR_WAIT } from "./cloud-target-timing";

export type ComputeTarget =
	| { kind: "computer"; route: RouteProfile | null }
	| { kind: "cloud"; computeMode: CloudComputeMode };

export type FallbackPolicy = "auto" | "ask" | "wait";

export const FALLBACK_POLICIES = ["auto", "ask", "wait"] as const;

/** Persisted `preferenceStore` keys (non-secret device preferences). */
export const CLOUD_PREF_KEYS = {
	preferredNewChatTarget: "cloud.preferredNewChatTarget",
	computeDefault: "cloud.computeDefault",
	policy: "cloud.fallbackPolicy",
	idleTimeoutSeconds: "cloud.idleTimeoutSeconds",
	spotFallback: "cloud.spotFallback",
	connectComputerCardDismissed: "cloud.connectComputerCard.dismissed",
	fallbackExplainerDismissed: "cloud.fallbackExplainer.dismissed",
} as const;

export const CLOUD_TARGET_TIMING = {
	probeTimeoutMs: CONNECTOR_WAIT.probeTimeoutMs,
	pollMs: CONNECTOR_WAIT.pollMs,
	minFailedProbes: 3,
	unreachableSpanMs: 12_000,
	sendWaitMaxMs: 8_000,
	useNowEnabledAfterMs: 2_000,
	stableLocalRevertMs: 60_000,
} as const;

export const CONNECTOR_WAIT_PROBE_TIMEOUT_MS = 4_000;
export const CONNECTOR_WAIT_POLL_MS = 4_000;

export interface FallbackPromptState {
	computerName: string | null;
	draftKey: string;
	phase: "waiting" | "asking" | "fallback_active" | "keep_waiting";
	startedAt: number;
	/** Auto-switch at the 8 s cap when policy is `auto`; false when `ask`/`wait`. */
	autoAtDeadline: boolean;
	/** Target compute mode to use on fallback (`fast` on mobile per CTO D1). */
	fallbackComputeMode: CloudComputeMode;
}

export interface CloudTargetMachineState {
	preferredNewChatTarget: ComputeTarget;
	computeDefault: CloudComputeMode;
	policy: FallbackPolicy;
	idleTimeoutSeconds: number;
	spotFallback: boolean;
	connectComputerCardDismissed: boolean;
	fallbackExplainerDismissed: boolean;

	/** Consecutive failed `/healthz` probe timestamps (only failures in window). */
	failedProbeTimes: readonly number[];
	/** Consecutive failure count for the current streak. */
	consecutiveFailures: number;
	localUnreachable: boolean;
	/** Since when local has been continuously live (`/healthz` ok + route live). */
	localLiveSince: number | null;
	/** Last timestamp a `/healthz` probe succeeded — cancels a pending wait. */
	lastHealthyProbeAt: number | null;
	cloudReady: boolean;
	/** Last automatic fallback time: new drafts hold on cloud until local
	 *  stays continuously live for 60 s (anti-flap hysteresis, RFC §7.3 item 3). */
	lastFallbackAt: number | null;

	/** Per-unsent-draft fallback state; cleared once a conversation is created. */
	draftKey: string | null;
	draftTarget: ComputeTarget | null;
	/** Explicit pick/undo wins over background health changes for this draft. */
	draftPinned: boolean;
	fallbackPrompt: FallbackPromptState | null;
}

export const DEFAULT_CLOUD_TARGET_STATE: CloudTargetMachineState = {
	preferredNewChatTarget: { kind: "computer", route: null },
	computeDefault: "fast",
	policy: "auto",
	idleTimeoutSeconds: 1800,
	spotFallback: false,
	connectComputerCardDismissed: false,
	fallbackExplainerDismissed: false,
	failedProbeTimes: [],
	consecutiveFailures: 0,
	localUnreachable: false,
	localLiveSince: null,
	lastHealthyProbeAt: null,
	cloudReady: false,
	lastFallbackAt: null,
	draftKey: null,
	draftTarget: null,
	draftPinned: false,
	fallbackPrompt: null,
};

export type CloudTargetEvent =
	| { type: "route_changed" }
	| {
			type: "health_probe";
			at: number;
			/** True only for a 2xx unauthenticated `/healthz` answer. */
			ok: boolean;
			/** HTTP status when an HTTP answer arrived (401/402 are ignored). */
			status?: number;
			/** True when this `/healthz` probe timed out or failed at transport. */
			transportFailure?: boolean;
	  }
	/**
	 * Stream lifecycle / gateway events — NEVER evidence of local computer
	 * unreachability. Local home route SSE closes every 60 s by lease; cloud
	 * runner SSE stays open up to 1,200 s / 1,800 s gateway cap and blips.
	 */
	| {
			type: "stream_lifecycle";
			origin: "local_home_sse" | "cloud_route_sse" | "transport";
			at: number;
			reason: "lease_close" | "stream_close" | "disconnect" | "reconnect";
	  }
	/** HTTP refusals on business routes: 401 auth and 402 billing are NOT offline. */
	| { type: "http_response"; status: number; at: number }
	| { type: "cloud_capacity"; cloudReady: boolean; at: number }
	| { type: "policy_changed"; policy: FallbackPolicy; at: number }
	| { type: "compute_default_changed"; computeMode: CloudComputeMode }
	| { type: "idle_timeout_changed"; seconds: number }
	| { type: "spot_fallback_changed"; enabled: boolean }
	| { type: "connect_card_dismissed" }
	| { type: "explainer_dismissed" }
	| {
			type: "preferred_target_selected";
			target: ComputeTarget;
			at: number;
			draftKey?: string | null;
	  }
	| {
			type: "draft_opened";
			draftKey: string;
			at: number;
			/** True when a computer is usable/paired for this account. */
			hasUsableComputer: boolean;
			/** True while local computer route is live and connected. */
			localConnected: boolean;
			cloudAvailable: boolean;
	  }
	| {
			type: "send_requested";
			draftKey: string;
			at: number;
			computerName?: string | null;
			localConnected: boolean;
			cloudAvailable: boolean;
	  }
	| { type: "send_tick"; at: number }
	| { type: "use_cloud_now"; at: number }
	| { type: "keep_waiting_local"; at: number }
	| { type: "switch_draft_to_local"; at: number }
	| {
			type: "live_conversation_started";
			target: ComputeTarget;
			at: number;
	  };

/** Effective local reachability evidence: ONLY `/healthz` transport/non-auth failure. */
function isCountableHealthFailure(input: {
	ok: boolean;
	status?: number;
	transportFailure?: boolean;
}): boolean {
	if (input.ok) return false;
	// 401 (auth) and 402 (tunnel billing) are explicitly NOT local-down signals.
	if (input.status === 401 || input.status === 402) return false;
	return input.transportFailure === true || typeof input.status === "number";
}

/** Whether a failed probe at `at` is part of a streak that spans ≥12 s with ≥3 failures. */
export function isStreakUnreachable(
	times: readonly number[],
	now: number,
): boolean {
	void now;
	const count = CLOUD_TARGET_TIMING.minFailedProbes;
	if (times.length < count) return false;
	const latest = times[times.length - 1] ?? 0;
	const windowStart = times[times.length - count] ?? latest;
	return latest - windowStart >= CLOUD_TARGET_TIMING.unreachableSpanMs;
}

function pruneFailureWindow(times: readonly number[], now: number): number[] {
	// Keep a trailing window long enough to span the 12 s proof window; never
	// accumulate an unbounded array on a permanently offline computer.
	const cutoff = now - 60_000;
	return times.filter((t) => t >= cutoff);
}

function beginFallbackWait(
	state: CloudTargetMachineState,
	input: { draftKey: string; at: number; computerName?: string | null },
): CloudTargetMachineState {
	const fallbackComputeMode: CloudComputeMode = "fast";
	const policy = state.policy;
	if (policy === "wait" || state.draftPinned) {
		return {
			...state,
			fallbackPrompt: {
				computerName: input.computerName ?? null,
				draftKey: input.draftKey,
				phase: "keep_waiting",
				startedAt: input.at,
				autoAtDeadline: false,
				fallbackComputeMode,
			},
		};
	}
	return {
		...state,
		draftKey: input.draftKey,
		fallbackPrompt: {
			computerName: input.computerName ?? null,
			draftKey: input.draftKey,
			phase: "waiting",
			startedAt: input.at,
			autoAtDeadline: policy === "auto",
			fallbackComputeMode,
		},
	};
}

function activateCloudFallback(
	state: CloudTargetMachineState,
	computerName: string | null,
	at: number,
): CloudTargetMachineState {
	return {
		...state,
		lastFallbackAt: at,
		draftTarget: {
			kind: "cloud",
			computeMode: state.fallbackPrompt?.fallbackComputeMode ?? "fast",
		},
		fallbackPrompt: {
			computerName,
			draftKey: state.fallbackPrompt?.draftKey ?? state.draftKey ?? "",
			phase: "fallback_active",
			startedAt: state.fallbackPrompt?.startedAt ?? 0,
			autoAtDeadline: false,
			fallbackComputeMode: "fast",
		},
	};
}

export function cloudTargetReducer(
	state: CloudTargetMachineState,
	event: CloudTargetEvent,
): CloudTargetMachineState {
	switch (event.type) {
		case "route_changed":
			// Health evidence belongs to one selected device, never to the account.
			return {
				...state,
				failedProbeTimes: [],
				consecutiveFailures: 0,
				localUnreachable: false,
				localLiveSince: null,
				lastHealthyProbeAt: null,
				lastFallbackAt: null,
				fallbackPrompt: null,
			};
		case "health_probe": {
			// Ignore 401/402 responses even if a caller mislabelled them non-ok.
			if (event.status === 401 || event.status === 402 || event.status === 403)
				return state;
			if (event.ok) {
				const liveSince =
					state.localLiveSince !== null && !state.localUnreachable
						? state.localLiveSince
						: event.at;
				// A healthy `/healthz` answer BEFORE fallback completes cancels the
				// pending wait/ask/keep_waiting prompt immediately (never switch to
				// paid cloud at 8 s after the Mac answered at 4 s). Only a draft
				// already in `fallback_active` stays put (anti-flap hysteresis).
				const activePrompt = state.fallbackPrompt;
				const promptBeforeFallback =
					activePrompt !== null && activePrompt.phase !== "fallback_active";
				return {
					...state,
					failedProbeTimes: [],
					consecutiveFailures: 0,
					localUnreachable: false,
					localLiveSince: liveSince,
					lastHealthyProbeAt: event.at,
					fallbackPrompt: promptBeforeFallback ? null : activePrompt,
				};
			}
			if (!isCountableHealthFailure(event)) return state;
			const times = pruneFailureWindow(
				[...state.failedProbeTimes, event.at],
				event.at,
			);
			const consecutiveFailures = state.consecutiveFailures + 1;
			// ≥3 consecutive failed /healthz probes whose first→last span is ≥12 s.
			const spanReached =
				consecutiveFailures >= CLOUD_TARGET_TIMING.minFailedProbes &&
				event.at -
					(times[times.length - consecutiveFailures] ?? times[0] ?? event.at) >=
					CLOUD_TARGET_TIMING.unreachableSpanMs;
			// Once declared unreachable, stay unreachable until a healthy probe.
			const localUnreachable = state.localUnreachable || spanReached;
			return {
				...state,
				failedProbeTimes: times,
				consecutiveFailures,
				localUnreachable,
				localLiveSince: null,
			};
		}

		case "stream_lifecycle":
			// Explicitly ignored: SSE 60 s lease closes, 1,200/1,800 s runner stream
			// closes and transport reconnect blips never declare local down.
			return state;

		case "http_response":
			// 401 auth and 402 tunnel-billing responses never count as unreachable.
			return state;

		case "cloud_capacity":
			// Idempotent write: returning `state` unchanged avoids notifying
			// subscribers on every mount/poll (Designer B1 loop guard).
			if (state.cloudReady === event.cloudReady) return state;
			return { ...state, cloudReady: event.cloudReady };

		case "policy_changed": {
			const next: CloudTargetMachineState = { ...state, policy: event.policy };
			if (next.fallbackPrompt?.phase === "waiting") {
				next.fallbackPrompt = {
					...next.fallbackPrompt,
					autoAtDeadline: event.policy === "auto",
				};
			}
			return next;
		}

		case "compute_default_changed":
			return {
				...state,
				computeDefault: event.computeMode,
				draftTarget:
					state.draftTarget?.kind === "cloud" && !state.fallbackPrompt
						? { kind: "cloud", computeMode: event.computeMode }
						: state.draftTarget,
				preferredNewChatTarget:
					state.preferredNewChatTarget.kind === "cloud"
						? { kind: "cloud", computeMode: event.computeMode }
						: state.preferredNewChatTarget,
			};

		case "idle_timeout_changed":
			return CLOUD_IDLE_TIMEOUTS.includes(
				event.seconds as (typeof CLOUD_IDLE_TIMEOUTS)[number],
			)
				? { ...state, idleTimeoutSeconds: event.seconds }
				: state;

		case "spot_fallback_changed":
			return { ...state, spotFallback: event.enabled };

		case "connect_card_dismissed":
			return { ...state, connectComputerCardDismissed: true };

		case "explainer_dismissed":
			return { ...state, fallbackExplainerDismissed: true };

		case "preferred_target_selected":
			return {
				...state,
				preferredNewChatTarget: event.target,
				draftTarget: event.draftKey != null ? event.target : null,
				draftPinned: (event.draftKey ?? state.draftKey) !== null,
				draftKey: event.draftKey ?? state.draftKey,
				// Explicit user pick cancels an active auto-fallback prompt on the draft
				// and ends auto-fallback anti-flap hold (user chose directly).
				fallbackPrompt: null,
				lastFallbackAt: null,
			};

		case "draft_opened": {
			// Capacity, sign-in and health settle independently of Home mounting.
			// Re-evaluate only an untouched draft; a pending Send owns its wait.
			const sameDraft = state.draftKey === event.draftKey;
			if (sameDraft && (state.draftPinned || state.fallbackPrompt !== null))
				return state;
			// A new draft defaults back to local once local has been continuously
			// live for ≥60 s (anti-flap hysteresis); otherwise keeps preferred.
			const stableLocal =
				state.localLiveSince !== null &&
				!state.localUnreachable &&
				event.at - state.localLiveSince >=
					CLOUD_TARGET_TIMING.stableLocalRevertMs;
			let baseTarget = state.preferredNewChatTarget;
			let lastFallbackAt = state.lastFallbackAt;
			if (
				baseTarget.kind === "computer" &&
				event.cloudAvailable &&
				!event.hasUsableComputer
			) {
				// No device is a landing, not a fallback. Respect a chosen tier.
				baseTarget = { kind: "cloud", computeMode: state.computeDefault };
			} else if (
				baseTarget.kind === "computer" &&
				event.cloudAvailable &&
				state.cloudReady &&
				state.policy === "auto" &&
				state.localUnreachable
			) {
				baseTarget = { kind: "cloud", computeMode: "fast" };
				lastFallbackAt ??= event.at;
			} else if (
				state.lastFallbackAt !== null &&
				event.cloudAvailable &&
				state.policy === "auto"
			) {
				// After an automatic fallback, new drafts revert to local ONLY once
				// local has stayed continuously live for 60 s.
				if (!sameDraft && stableLocal && event.localConnected) {
					baseTarget = { kind: "computer", route: null };
					lastFallbackAt = null;
				} else {
					baseTarget = { kind: "cloud", computeMode: "fast" };
				}
			}
			// Repeated health probes must not cause a render/dispatch loop.
			if (
				sameDraft &&
				lastFallbackAt === state.lastFallbackAt &&
				state.draftTarget?.kind === baseTarget.kind &&
				(baseTarget.kind === "computer" ||
					(state.draftTarget.kind === "cloud" &&
						state.draftTarget.computeMode === baseTarget.computeMode))
			)
				return state;
			// Switching to a new draft never changes `route`; resets per-draft state.
			return {
				...state,
				lastFallbackAt,
				draftKey: event.draftKey,
				draftTarget: baseTarget,
				draftPinned: false,
				fallbackPrompt: null,
			};
		}

		case "send_requested": {
			// Already a cloud-targeted draft → send straight to cloud.
			const target = state.draftTarget ?? state.preferredNewChatTarget;
			if (target.kind === "cloud") return state;
			if (event.localConnected) return state;
			if (!event.cloudAvailable) return state;
			// Already declared unreachable after ≥3 failed probes over ≥12 s:
			// route immediately to cloud `Faster` (or ask first per policy).
			if (state.localUnreachable) {
				// Never route into an offline cloud API: when cloud is not ready the
				// only honest option is to keep waiting on local.
				if (state.policy === "wait" || state.draftPinned || !state.cloudReady) {
					return beginFallbackWait(state, {
						draftKey: event.draftKey,
						at: event.at,
						computerName: event.computerName,
					});
				}
				if (state.policy === "auto") {
					return activateCloudFallback(
						{
							...state,
							draftKey: event.draftKey,
							fallbackPrompt: {
								computerName: event.computerName ?? null,
								draftKey: event.draftKey,
								phase: "waiting",
								startedAt: event.at,
								autoAtDeadline: true,
								fallbackComputeMode: "fast",
							},
						},
						event.computerName ?? null,
						event.at,
					);
				}
				return {
					...state,
					draftKey: event.draftKey,
					fallbackPrompt: {
						computerName: event.computerName ?? null,
						draftKey: event.draftKey,
						phase: "asking",
						startedAt: event.at,
						autoAtDeadline: false,
						fallbackComputeMode: "fast",
					},
				};
			}
			// Within initial connecting/grace window → bounded ≤8 s wait with
			// `Use Radient Cloud now` enabled after 2 s.
			return beginFallbackWait(state, {
				draftKey: event.draftKey,
				at: event.at,
				computerName: event.computerName,
			});
		}

		case "send_tick": {
			const prompt = state.fallbackPrompt;
			if (prompt === null || prompt.phase !== "waiting") return state;
			const elapsed = event.at - prompt.startedAt;
			if (state.policy === "wait") {
				return {
					...state,
					fallbackPrompt: { ...prompt, phase: "keep_waiting" },
				};
			}
			if (elapsed < CLOUD_TARGET_TIMING.sendWaitMaxMs) return state;
			// Never auto-switch at the 8 s deadline if local already answered
			// during the wait window.
			if (
				state.lastHealthyProbeAt !== null &&
				state.lastHealthyProbeAt >= prompt.startedAt
			) {
				return { ...state, fallbackPrompt: null };
			}
			// At the 8 s cap: never fall back into an unreachable cloud API.
			if (!state.cloudReady) {
				return {
					...state,
					fallbackPrompt: { ...prompt, phase: "keep_waiting" },
				};
			}
			// A deadline limits how long Send waits; it isn't an outage probe.
			// Discovery, inactive billing and a single transport blip all need an
			// explicit choice unless the selected route actually failed its health window.
			if (
				state.policy === "auto" &&
				prompt.autoAtDeadline &&
				state.localUnreachable
			) {
				return activateCloudFallback(state, prompt.computerName, event.at);
			}
			return {
				...state,
				fallbackPrompt: { ...prompt, phase: "asking" },
			};
		}

		case "use_cloud_now": {
			if (state.fallbackPrompt === null) return state;
			const prompt = state.fallbackPrompt;
			if (
				prompt.phase === "waiting" &&
				event.at - prompt.startedAt < CLOUD_TARGET_TIMING.useNowEnabledAfterMs
			) {
				// Button is disabled before 2 s; reducer enforces the floor too.
				return state;
			}
			// User explicitly tapped `Use Radient Cloud now` on a cloudAvailable
			// session — honour explicit choice (auto-fallback itself still requires
			// `cloudReady`).
			return activateCloudFallback(state, prompt.computerName, event.at);
		}

		case "keep_waiting_local":
			return {
				...state,
				draftPinned: true,
				draftTarget: {
					kind: "computer",
					route:
						state.preferredNewChatTarget.kind === "computer"
							? state.preferredNewChatTarget.route
							: null,
				},
				fallbackPrompt: state.fallbackPrompt
					? {
							...state.fallbackPrompt,
							phase: "keep_waiting",
							autoAtDeadline: false,
						}
					: null,
			};

		case "switch_draft_to_local":
			// `Switch to {computer}` one-tap undo: moves UNSENT draft target back to
			// local, preserving typed text. Never touches `route` or live sessions.
			return {
				...state,
				draftPinned: true,
				draftTarget: {
					kind: "computer",
					route:
						state.preferredNewChatTarget.kind === "computer"
							? state.preferredNewChatTarget.route
							: null,
				},
				fallbackPrompt: null,
			};

		case "live_conversation_started":
			// Conversation created: its session is pinned to that target for life.
			// Clear per-draft prompt/override so a later draft starts clean and
			// this conversation never switches when local comes back.
			return {
				...state,
				draftTarget: null,
				draftKey: null,
				draftPinned: false,
				fallbackPrompt: null,
			};
	}
}

/** Whether `Use Radient Cloud now` is enabled at `now` (after 2 s of waiting). */
export function canUseCloudNow(
	prompt: FallbackPromptState | null,
	now: number,
): boolean {
	if (prompt === null) return false;
	if (prompt.phase === "asking" || prompt.phase === "keep_waiting") return true;
	if (prompt.phase !== "waiting") return false;
	return now - prompt.startedAt >= CLOUD_TARGET_TIMING.useNowEnabledAfterMs;
}

/** What a Send tap should do right now on an unsent draft. */
export type CloudSendDecision =
	| { kind: "local" }
	| { kind: "cloud"; computeMode: CloudComputeMode }
	| { kind: "wait" }
	| { kind: "ask" }
	| { kind: "keep_waiting_local" };

export function cloudSendDecision(
	state: CloudTargetMachineState,
	input: { localConnected: boolean; now: number },
): CloudSendDecision {
	const target = state.draftTarget ?? state.preferredNewChatTarget;
	const prompt = state.fallbackPrompt;
	if (prompt?.phase === "fallback_active") {
		return {
			kind: "cloud",
			computeMode: target.kind === "cloud" ? target.computeMode : "fast",
		};
	}
	if (prompt?.phase === "asking") {
		return { kind: "ask" };
	}
	if (prompt?.phase === "waiting") {
		// If the 8 s deadline passed and `auto` switched, caller advances ticks;
		// pure read reports waiting while prompt is still in `waiting`.
		if (
			input.now - prompt.startedAt >= CLOUD_TARGET_TIMING.sendWaitMaxMs &&
			state.policy === "auto" &&
			state.cloudReady
		) {
			return { kind: "cloud", computeMode: "fast" };
		}
		return { kind: "wait" };
	}
	if (prompt?.phase === "keep_waiting") return { kind: "keep_waiting_local" };
	if (target.kind === "cloud")
		return { kind: "cloud", computeMode: target.computeMode };
	if (input.localConnected) return { kind: "local" };
	return { kind: "wait" };
}

/** Serializable minimal prefs stored in `preferenceStore` (never `route`). */
export interface PersistedCloudPrefs {
	preferredTargetKind: "computer" | "cloud";
	preferredComputeMode: CloudComputeMode;
	computeDefault: CloudComputeMode;
	policy: FallbackPolicy;
	idleTimeoutSeconds: number;
	spotFallback: boolean;
	connectComputerCardDismissed: boolean;
	fallbackExplainerDismissed: boolean;
}

export const DEFAULT_PERSISTED_CLOUD_PREFS: PersistedCloudPrefs = {
	preferredTargetKind: "computer",
	preferredComputeMode: "fast",
	computeDefault: "fast",
	policy: "auto",
	idleTimeoutSeconds: 1800,
	spotFallback: false,
	connectComputerCardDismissed: false,
	fallbackExplainerDismissed: false,
};

export const isFallbackPolicy = (value: unknown): value is FallbackPolicy =>
	value === "auto" || value === "ask" || value === "wait";

export function parsePersistedCloudPrefs(
	raw: Record<string, string | null | undefined>,
): PersistedCloudPrefs {
	const readJson = (s: string | null | undefined): unknown => {
		if (s == null || s === "") return undefined;
		try {
			return JSON.parse(s);
		} catch {
			return undefined;
		}
	};
	const targetObj = readJson(raw[CLOUD_PREF_KEYS.preferredNewChatTarget]);
	const targetRecord =
		targetObj !== null && typeof targetObj === "object"
			? (targetObj as Record<string, unknown>)
			: null;
	const computeDefaultRaw = raw[CLOUD_PREF_KEYS.computeDefault];
	const computeDefault: CloudComputeMode = isCloudComputeMode(computeDefaultRaw)
		? computeDefaultRaw
		: DEFAULT_PERSISTED_CLOUD_PREFS.computeDefault;
	const policyRaw =
		readJson(raw[CLOUD_PREF_KEYS.policy]) ?? raw[CLOUD_PREF_KEYS.policy];
	const policy: FallbackPolicy = isFallbackPolicy(policyRaw)
		? policyRaw
		: DEFAULT_PERSISTED_CLOUD_PREFS.policy;
	const idleRaw = Number(raw[CLOUD_PREF_KEYS.idleTimeoutSeconds]);
	const idleTimeoutSeconds = CLOUD_IDLE_TIMEOUTS.includes(
		idleRaw as (typeof CLOUD_IDLE_TIMEOUTS)[number],
	)
		? idleRaw
		: DEFAULT_PERSISTED_CLOUD_PREFS.idleTimeoutSeconds;
	const truthyFlag = (v: string | null | undefined) =>
		v === "1" || v === "true";
	return {
		preferredTargetKind: targetRecord?.kind === "cloud" ? "cloud" : "computer",
		preferredComputeMode: isCloudComputeMode(targetRecord?.computeMode)
			? targetRecord.computeMode
			: computeDefault,
		computeDefault,
		policy,
		idleTimeoutSeconds,
		spotFallback: truthyFlag(raw[CLOUD_PREF_KEYS.spotFallback]),
		connectComputerCardDismissed: truthyFlag(
			raw[CLOUD_PREF_KEYS.connectComputerCardDismissed],
		),
		fallbackExplainerDismissed: truthyFlag(
			raw[CLOUD_PREF_KEYS.fallbackExplainerDismissed],
		),
	};
}
