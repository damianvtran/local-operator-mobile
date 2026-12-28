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
 *   retried tap can never create two VMs. When files are queued, create omits
 *   `prompt`, waits for `running`, uploads files first, then sends the first
 *   prompt via `/steer` (cross-lane contract §5.4).
 */

import {
	type CloudClient,
	type CloudComputeMode,
	cloudRequestId,
	validateCloudUpload,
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
	/** Live getters so mid-wait local recovery is seen without stale snapshots. */
	isLocalConnected?: () => boolean;
	isCloudAvailable?: () => boolean;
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
	const liveLocal = () => input.isLocalConnected?.() ?? input.localConnected;
	const liveCloud = () => input.isCloudAvailable?.() ?? input.cloudAvailable;
	const state = store.getState().machine;
	const target = state.draftTarget ?? state.preferredNewChatTarget;

	if (target.kind === "cloud" && liveCloud()) {
		return { kind: "cloud", computeMode: target.computeMode };
	}
	if (liveLocal()) return { kind: "local" };
	if (!liveCloud()) return { kind: "keep_waiting" };

	store.getState().dispatch({
		type: "send_requested",
		draftKey: input.draftKey,
		at: Date.now(),
		computerName: input.computerName,
		localConnected: false,
		cloudAvailable: liveCloud(),
	});

	const readOutcome = (): CloudSendResolution | null => {
		// Within the existing wait window ONLY: if local recovers before timeout
		// (or draftTarget switched to local and local is live), send locally at
		// once and clear the fallback prompt — never after cloud handoff.
		if (liveLocal()) return { kind: "local" };
		const m = store.getState().machine;
		const prompt = m.fallbackPrompt;
		const tNow = m.draftTarget ?? m.preferredNewChatTarget;
		if (
			tNow.kind === "cloud" &&
			(prompt === null || prompt.phase === "fallback_active") &&
			liveCloud()
		) {
			return { kind: "cloud", computeMode: tNow.computeMode };
		}
		if (prompt?.phase === "keep_waiting") return { kind: "keep_waiting" };
		if (prompt?.phase === "asking") return { kind: "ask" };
		return null;
	};

	const immediate = readOutcome();
	if (immediate !== null) {
		if (
			immediate.kind === "local" &&
			store.getState().machine.fallbackPrompt !== null
		) {
			store.getState().dispatch({
				type: "switch_draft_to_local",
				at: Date.now(),
			});
		}
		return immediate;
	}

	// Still inside initial grace/connecting window: await machine transition
	// (`send_tick` timers, `use_cloud_now`, or policy change) up to 8 s + margin.
	return await new Promise<CloudSendResolution>((resolve) => {
		let settled = false;
		let timer: ReturnType<typeof setTimeout> | null = null;
		let interval: ReturnType<typeof setInterval> | null = null;
		const finish = (value: CloudSendResolution) => {
			if (settled) return;
			settled = true;
			if (timer !== null) clearTimeout(timer);
			if (interval !== null) clearInterval(interval);
			unsubscribe();
			if (
				value.kind === "local" &&
				store.getState().machine.fallbackPrompt !== null
			) {
				store.getState().dispatch({
					type: "switch_draft_to_local",
					at: Date.now(),
				});
			}
			resolve(value);
		};
		const check = () => {
			const next = readOutcome();
			if (next !== null) finish(next);
		};
		const unsubscribe = store.subscribe(check);
		// Re-read live getters periodically even without a store write (e.g. relay
		// route state changed outside this store's notifications).
		interval = setInterval(check, 200);
		timer = setTimeout(() => {
			// Last chance tick at cap, then never dispatch to unreachable local.
			store.getState().dispatch({ type: "send_tick", at: Date.now() });
			finish(readOutcome() ?? { kind: "keep_waiting" });
		}, CLOUD_TARGET_TIMING.sendWaitMaxMs + 250);
	});
}

export const CLOUD_UPLOAD_WAIT = {
	maxMs: 180_000,
	pollMs: 2_000,
} as const;

export interface QueuedCloudUploadFile {
	path: string;
	contentBase64: string;
}

const sleep = (ms: number, signal?: AbortSignal) =>
	new Promise<void>((resolve, reject) => {
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		const onAbort = () => {
			clearTimeout(timer);
			reject(new DOMException("Aborted", "AbortError"));
		};
		if (signal?.aborted) {
			onAbort();
			return;
		}
		signal?.addEventListener("abort", onAbort, { once: true });
	});

/**
 * Pure builder for `POST /cloud/sessions` body — keys are a strict subset of P3
 * `CloudCreateSessionRequest` JSON tags (cross-lane contract §1). `prompt` is
 * omitted when files must upload first; concrete `model` is included whenever
 * resolved (never `""` or `"default"`).
 */
export const CLOUD_CREATE_BODY_KEYS = [
	"client_request_id",
	"prompt",
	"images",
	"model",
	"compute_mode",
	"size",
	"repo_url",
	"repo_sha",
	"budget_usd",
	"allow_on_demand_fallback",
	"idle_timeout_seconds",
] as const;

export function buildCloudCreateBody(
	input: {
		text: string;
		computeMode: CloudComputeMode;
		idleTimeoutSeconds: number;
		model?: string;
		allowOnDemandFallback?: boolean;
		repoUrl?: string;
		repoSha?: string;
		hasFiles: boolean;
	},
	clientRequestId: string,
) {
	const model = input.model?.trim();
	return {
		client_request_id: clientRequestId,
		...(input.hasFiles ? {} : { prompt: input.text }),
		compute_mode: input.computeMode,
		...(model ? { model } : {}),
		idle_timeout_seconds: input.idleTimeoutSeconds,
		...(input.allowOnDemandFallback !== undefined
			? { allow_on_demand_fallback: input.allowOnDemandFallback }
			: {}),
		...(input.repoUrl ? { repo_url: input.repoUrl } : {}),
		...(input.repoSha ? { repo_sha: input.repoSha } : {}),
	};
}

export async function startCloudSessionFromPrompt(input: {
	client: Pick<CloudClient, "createSession"> &
		Partial<Pick<CloudClient, "steer" | "getSession" | "uploadFile">>;
	text: string;
	computeMode: CloudComputeMode;
	idleTimeoutSeconds: number;
	clientRequestId?: string;
	model?: string;
	allowOnDemandFallback?: boolean;
	repoUrl?: string;
	repoSha?: string;
	files?: readonly QueuedCloudUploadFile[];
	signal?: AbortSignal;
}): Promise<{
	sessionId: string;
	status: string;
	/** Server-validated `compute_mode` actually placed by create (D4/C16). */
	computeMode: CloudComputeMode;
}> {
	// Validate & normalize every upload path/size BEFORE creating the VM or
	// making any network call (defense-in-depth + no 180 s wasted provisioning).
	const validatedFiles = (input.files ?? []).map((file) => {
		const ok = validateCloudUpload({
			path: file.path,
			content_base64: file.contentBase64,
		});
		return { path: ok.path, content_base64: ok.content_base64 };
	});
	const clientRequestId = input.clientRequestId ?? cloudRequestId();
	const body = buildCloudCreateBody(
		{
			text: input.text,
			computeMode: input.computeMode,
			idleTimeoutSeconds: input.idleTimeoutSeconds,
			...(input.model !== undefined ? { model: input.model } : {}),
			...(input.allowOnDemandFallback !== undefined
				? { allowOnDemandFallback: input.allowOnDemandFallback }
				: {}),
			...(input.repoUrl !== undefined ? { repoUrl: input.repoUrl } : {}),
			...(input.repoSha !== undefined ? { repoSha: input.repoSha } : {}),
			hasFiles: (input.files?.length ?? 0) > 0,
		},
		clientRequestId,
	);
	const hasFiles = (input.files?.length ?? 0) > 0;
	const created = await input.client.createSession(body, {
		signal: input.signal,
	});

	if (!hasFiles) {
		return {
			sessionId: created.session_id,
			status: created.status,
			computeMode: created.compute_mode,
		};
	}

	if (
		!input.client.getSession ||
		!input.client.uploadFile ||
		!input.client.steer
	) {
		throw new Error(
			"File upload flow requires getSession, uploadFile and steer",
		);
	}
	const getSession = input.client.getSession;
	const uploadFile = input.client.uploadFile;
	const steer = input.client.steer;
	// Uploads-before-first-prompt: poll bounded until VM is running, then upload
	// sequentially, then send the first prompt via /steer with its own UUID.
	const deadline = Date.now() + CLOUD_UPLOAD_WAIT.maxMs;
	let status = created.status;
	for (;;) {
		const summary = await getSession(created.session_id, {
			signal: input.signal,
		});
		status = summary.status;
		if (status === "running") break;
		if (
			status === "capacity_unavailable" ||
			status === "failed" ||
			status === "deleting"
		) {
			throw Object.assign(new Error("Cloud start stopped before upload"), {
				kind:
					status === "capacity_unavailable" ? "capacity_unavailable" : "server",
				status: 503,
				code: status,
			});
		}
		if (Date.now() >= deadline) {
			throw Object.assign(new Error("Cloud start timed out before upload"), {
				kind: "unreachable",
				status: 503,
			});
		}
		await sleep(CLOUD_UPLOAD_WAIT.pollMs, input.signal);
	}

	for (const file of validatedFiles) {
		const uploaded = await uploadFile(
			created.session_id,
			{ path: file.path, content_base64: file.content_base64 },
			{ signal: input.signal },
		);
		if (uploaded.ok !== true) {
			throw Object.assign(new Error("Cloud file upload failed"), {
				kind: "server",
				status: 502,
			});
		}
	}

	if (input.text.trim() !== "") {
		await steer(
			created.session_id,
			{ text: input.text, request_id: cloudRequestId() },
			{ signal: input.signal },
		);
	}
	return {
		sessionId: created.session_id,
		status,
		computeMode: created.compute_mode,
	};
}
