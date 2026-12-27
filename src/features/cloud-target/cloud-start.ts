/**
 * Pure (React-free) orchestration of Home's cloud start and ≤8 s fallback
 * resolution on the shared `useCloudTargetStore` machine (RFC §7.3 items 2–4).
 *
 * - Never sends to local while `localConnected` is false.
 * - Subscribes to store transitions (no busy polling): resolves `cloud` when
 *   `useCloudNow` or `auto` deadline moves the draft to `fallback_active`, and
 *   resolves `keep_waiting` / `ask` so typed text and draft stay untouched.
 * - `startCloudSessionFromPrompt` creates the cloud session through
 *   `POST /cloud/sessions` with an idempotency key (`client_request_id`) so a
 *   retried tap can never create two VMs, and navigation lands on
 *   `/session/<session_id>?cloud=1` where `CloudEndpoints` streams & steers it.
 */

import {
	type CloudClient,
	type CloudComputeMode,
	cloudRequestId,
} from "@/connection/cloud-client";
import {
	CLOUD_TARGET_TIMING,
	type CloudTargetEvent,
	type CloudTargetMachineState,
	type FallbackPolicy,
} from "./cloud-target";
import { useCloudTargetStore } from "./cloud-target-store";

export type CloudSendResolution =
	| { kind: "local" }
	| { kind: "cloud"; computeMode: CloudComputeMode }
	| { kind: "ask" }
	| { kind: "keep_waiting" };

export async function resolveUnsentHomeSend(input: {
	draftKey: string;
	computerName: string | null;
	localConnected: boolean;
	cloudAvailable: boolean;
	policy?: FallbackPolicy;
	/** Override store for isolated tests (defaults to shared app store). */
	store?: {
		getState: () => {
			machine: CloudTargetMachineState;
			dispatch: (event: CloudTargetEvent) => void;
		};
		subscribe: (listener: () => void) => () => void;
	};
}): Promise<CloudSendResolution> {
	const store = input.store ?? useCloudTargetStore;
	const state = store.getState().machine;
	const target = state.draftTarget ?? state.preferredNewChatTarget;

	if (target.kind === "cloud" && input.cloudAvailable) {
		return { kind: "cloud", computeMode: target.computeMode };
	}
	if (input.localConnected) return { kind: "local" };
	if (!input.cloudAvailable) return { kind: "keep_waiting" };

	store.getState().dispatch({
		type: "send_requested",
		draftKey: input.draftKey,
		at: Date.now(),
		computerName: input.computerName,
		localConnected: false,
		cloudAvailable: input.cloudAvailable,
	});

	const readOutcome = (): CloudSendResolution | null => {
		const m = store.getState().machine;
		const prompt = m.fallbackPrompt;
		const tNow = m.draftTarget ?? m.preferredNewChatTarget;
		if (
			tNow.kind === "cloud" &&
			(prompt === null || prompt.phase === "fallback_active")
		) {
			return { kind: "cloud", computeMode: tNow.computeMode };
		}
		if (prompt?.phase === "keep_waiting") return { kind: "keep_waiting" };
		if (prompt?.phase === "asking") return { kind: "ask" };
		return null;
	};

	const immediate = readOutcome();
	if (immediate !== null) return immediate;

	// Still inside initial grace/connecting window: await machine transition
	// (`send_tick` timers, `use_cloud_now`, or policy change) up to 8 s + margin.
	return await new Promise<CloudSendResolution>((resolve) => {
		let settled = false;
		const finish = (value: CloudSendResolution) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			unsubscribe();
			resolve(value);
		};
		const unsubscribe = store.subscribe(() => {
			const next = readOutcome();
			if (next !== null) finish(next);
		});
		const timer = setTimeout(() => {
			// Last chance tick at cap, then never dispatch to unreachable local.
			store.getState().dispatch({ type: "send_tick", at: Date.now() });
			finish(readOutcome() ?? { kind: "keep_waiting" });
		}, CLOUD_TARGET_TIMING.sendWaitMaxMs + 250);
	});
}

export async function startCloudSessionFromPrompt(input: {
	client: Pick<CloudClient, "createSession">;
	text: string;
	computeMode: CloudComputeMode;
	idleTimeoutSeconds: number;
	model?: string;
}): Promise<{ sessionId: string; status: string }> {
	const clientRequestId = cloudRequestId();
	const result = await input.client.createSession({
		client_request_id: clientRequestId,
		prompt: input.text,
		compute_mode: input.computeMode,
		...(input.model ? { model: input.model } : {}),
		idle_timeout_seconds: input.idleTimeoutSeconds,
	});
	return { sessionId: result.session_id, status: result.status };
}
