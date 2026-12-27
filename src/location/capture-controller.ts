/**
 * Pure capture controller for phone `location_prompt` execution.
 *
 * Invariants (all testable in Node without `react-native` or `expo-location`):
 * - **Dedup by `request_id`** (`location:<request_id>` keys): re-renders, SSE
 *   replays and AppState transitions never start a second capture for one prompt.
 * - **Fail-closed prompt admission (S-3).** Auto-capture runs ONLY for broker's
 *   post-consent shape: `kind === "fix"`, `target_surface === "mobile"`, non-null
 *   `target_device_id` in this phone's locally derived id set, a 64-char lowercase
 *   hex `nonce` and a non-empty `request_id`. Missing/unknown fields never touch
 *   OS permission or GPS and never cancel another device's prompt. Layer-1
 *   approval happens on `PendingCard`, never here.
 * - **Layer-1 first, OS permission second; foreground only.** Capture runs ONLY
 *   while `AppState` is active. OS prompt at most once per `request_id` and never
 *   when `canAskAgain === false`.
 * - **Broker never hangs (M2).** Non-askable OS denial, sensor/capture failure
 *   (including stale pre-prompt cached fixes rejected locally) and terminal submit
 *   failures all send one best-effort `location_cancel` so the broker settles
 *   immediately instead of waiting `PENDING_TTL_S`. `broker.cancel_request` is
 *   idempotent and NEVER writes a sticky `deny`.
 * - **Server clear wins over late GPS.** Clearing/changing the prompt marks local
 *   runs cancelled; an in-flight `captureOnce` that resolves afterwards checks
 *   `run.cancelled` and NEVER submits stale coordinates. Actionable outcome
 *   banners (`os_denied`, `capture_failed`, `authority_required`) survive that
 *   server-clear ack until the user acts, a new prompt id arrives or screen exits.
 */

import { isSigningAuthorityRefusal } from "@/features/operator-pairing/approval";
import { classifyLocationProvideFailure } from "./location-error";
import type { NormalizedLocationPrompt } from "./location-store";
import type {
	LocationCancelReason,
	LocationFix,
	LocationSensorAdapter,
} from "./types";

export interface CaptureControllerStatus {
	kind:
		| "idle"
		| "consent_wait"
		| "capturing"
		| "backgrounded"
		| "os_denied"
		| "authority_required"
		| "submitting"
		| "capture_failed"
		| "request_ended"
		| "consent_revoked"
		| "error";
	requestId: string | null;
}

export interface CaptureControllerDeps {
	sensor: LocationSensorAdapter;
	isAppActive: () => boolean;
	getLocalDeviceIds: () => ReadonlySet<string>;
	submitProvide: (input: {
		requestId: string;
		nonce: string;
		fix: LocationFix;
	}) => Promise<unknown>;
	sendCancel: (input: {
		requestId: string;
		reason: LocationCancelReason;
		detail?: string;
	}) => Promise<unknown>;
	onStatus: (status: CaptureControllerStatus) => void;
	/** True while the server-side `location_prompt` is still open for `requestId`. */
	isPromptLive?: (requestId: string) => boolean;
	/** Clears local store prompt ONLY if it is still `requestId` (never a newer prompt). */
	onPromptCleared?: (requestId: string) => void;
	now?: () => number;
	/** Measured budget (spec §C.3): OS sheet <3 s, cold Wi-Fi fix 3–8 s, 12 s cap. */
	captureTimeoutMs?: number;
}

interface CaptureRun {
	key: string;
	requestId: string;
	prompt: NormalizedLocationPrompt;
	/** Set synchronously before first `await` so re-entrant triggers never overlap. */
	started: boolean;
	askedPermission: boolean;
	/** Local capture/submit attempt finished (blocks automatic re-capture). */
	settled: boolean;
	/** `location_cancel` already dispatched (independent of `settled` — M2). */
	cancelSent: boolean;
	cancelled: boolean;
}

const DEFAULT_CAPTURE_TIMEOUT_MS = 12_000;
const NONCE_HEX_64_RE = /^[0-9a-f]{64}$/;
/** Broker freshness floor is `now_ms - 120_000`; keep 5 s skew margin under it. */
const BROKER_MAX_FIX_AGE_MS = 115_000;

export function isWellFormedLocationPrompt(
	prompt: NormalizedLocationPrompt,
): boolean {
	return (
		prompt.requestId.length > 0 &&
		prompt.requestId.length <= 128 &&
		NONCE_HEX_64_RE.test(prompt.nonce)
	);
}

export function createLocationCaptureController(deps: CaptureControllerDeps) {
	const now = deps.now ?? (() => Date.now());
	const timeoutMs = deps.captureTimeoutMs ?? DEFAULT_CAPTURE_TIMEOUT_MS;
	const runs = new Map<string, CaptureRun>();
	let currentStatus: CaptureControllerStatus = {
		kind: "idle",
		requestId: null,
	};
	let disposed = false;

	const emit = (
		kind: CaptureControllerStatus["kind"],
		requestId: string | null,
	) => {
		if (disposed) return;
		currentStatus = { kind, requestId };
		deps.onStatus(currentStatus);
	};

	const isExpired = (prompt: NormalizedLocationPrompt): boolean =>
		prompt.expiresAtMs !== null && now() >= prompt.expiresAtMs;

	const isLocalTarget = (prompt: NormalizedLocationPrompt): boolean => {
		if (prompt.targetSurface !== "mobile") return false;
		if (prompt.targetDeviceId === null) return false;
		return deps.getLocalDeviceIds().has(prompt.targetDeviceId);
	};

	const isTargetEligible = (prompt: NormalizedLocationPrompt): boolean =>
		prompt.kind === "fix" &&
		isWellFormedLocationPrompt(prompt) &&
		isLocalTarget(prompt);

	const minFixTimestamp = (prompt: NormalizedLocationPrompt): number =>
		Math.max(prompt.createdAtMs ?? 0, now() - BROKER_MAX_FIX_AGE_MS);

	const finishCancel = async (
		run: CaptureRun,
		reason: LocationCancelReason,
		detail?: string,
	): Promise<void> => {
		// `run.settled` only gates capture; a terminal submit failure sets `settled`
		// before awaiting network, and STILL needs `location_cancel` so broker settles.
		if (run.cancelSent || disposed) return;
		run.cancelSent = true;
		run.settled = true;
		try {
			await deps.sendCancel({
				requestId: run.requestId,
				reason,
				...(detail !== undefined ? { detail } : {}),
			});
		} catch {
			/* Cancel is best-effort cleanup; broker expiry still bounds server state. */
		}
	};

	const tryStart = async (run: CaptureRun): Promise<void> => {
		if (disposed || run.cancelled || run.settled || run.started) return;
		if (isExpired(run.prompt)) {
			run.settled = true;
			if (isTargetEligible(run.prompt)) emit("idle", null);
			return;
		}
		if (
			run.prompt.kind === "consent" &&
			isWellFormedLocationPrompt(run.prompt) &&
			isLocalTarget(run.prompt)
		) {
			emit("consent_wait", run.requestId);
			return;
		}
		// S-3 fail closed: any non-`fix` kind, non-mobile surface, null/foreign target
		// device id, or malformed nonce is ignored — no OS read, no GPS, no cancel.
		if (!isTargetEligible(run.prompt)) {
			run.settled = true;
			return;
		}
		if (!deps.isAppActive()) {
			emit("backgrounded", run.requestId);
			return;
		}

		// Synchronous fence BEFORE any await: 3 renders in one tick still capture once.
		run.started = true;
		emit("capturing", run.requestId);

		let perm = await deps.sensor.checkForegroundPermission();
		if (run.cancelled || run.settled || disposed) return;

		if (perm !== null && !perm.granted) {
			if (perm.canAskAgain === false || run.askedPermission) {
				emit("os_denied", run.requestId);
				await finishCancel(run, "os_denied", "os_settings_required");
				return;
			}
			run.askedPermission = true;
			perm = await deps.sensor.requestForegroundPermission();
			if (run.cancelled || run.settled || disposed) return;
			if (perm === null || !perm.granted) {
				emit("os_denied", run.requestId);
				await finishCancel(run, "os_denied", "os_permission_denied");
				return;
			}
		}

		if (perm === null) {
			emit("capture_failed", run.requestId);
			await finishCancel(run, "unsupported_capability");
			return;
		}

		const permReduced = perm.osReducedAccuracy;
		let fix: LocationFix;
		try {
			fix = await deps.sensor.captureOnce(run.prompt.precision, timeoutMs, {
				minRecordedAtMs: minFixTimestamp(run.prompt),
			});
		} catch {
			if (run.cancelled || disposed) return;
			// Sensor timeout / failure: settle broker now, show calm non-retry CTA banner.
			emit("capture_failed", run.requestId);
			await finishCancel(run, "fix_failed");
			return;
		}
		if (run.cancelled || disposed) return;
		// Guard against custom/cached sensors returning a pre-prompt fix: submitting it
		// would guarantee a broker 409 `stale_fix`. Cancel and settle broker instead.
		if (fix.recordedAtMs < minFixTimestamp(run.prompt)) {
			emit("capture_failed", run.requestId);
			await finishCancel(run, "fix_failed", "stale_local_fix");
			return;
		}

		fix = {
			...fix,
			osReducedAccuracy: fix.osReducedAccuracy || permReduced,
		};
		run.settled = true; // settle locally before network so re-renders cannot re-POST
		emit("submitting", run.requestId);
		try {
			await deps.submitProvide({
				requestId: run.requestId,
				nonce: run.prompt.nonce,
				fix,
			});
			if (run.cancelled || disposed) return;
			// Stay visible (with Cancel) while server `location_prompt` is still open;
			// updatePrompt(null) on the server clear ack transitions us to `idle`.
			if (deps.isPromptLive?.(run.requestId) === false) {
				emit("idle", null);
			}
		} catch (failure) {
			if (run.cancelled || disposed) return;
			if (
				isSigningAuthorityRefusal(failure) ||
				(failure instanceof Error && failure.name === "AuthorityNotReadyError")
			) {
				emit("authority_required", run.requestId);
				await finishCancel(run, "cancelled", "authority_required");
				return;
			}
			// LOP #5964 contract §3.5 + R2-3: never offer Retry on dead, stale,
			// revoked, stale-nonce or deterministic 4xx refusals. Branch on exact
			// LOP machine code (`body.code ?? body.error` via locationErrorCode).
			const refusal = classifyLocationProvideFailure(failure);
			switch (refusal) {
				case "closed":
					// Already closed/consumed server-side (`unknown_or_closed_request`
					// 404 or 409 `already_settled`): calm settled terminal state, no
					// Retry, no redundant cancel loop on an already-closed request.
					run.cancelSent = true;
					deps.onPromptCleared?.(run.requestId);
					emit("request_ended", run.requestId);
					return;
				case "consent_revoked":
					// LOP already failed broker `req` as `revoked` server-side: calm
					// non-retryable state with Settings CTA (never Retry submit).
					run.cancelSent = true;
					deps.onPromptCleared?.(run.requestId);
					emit("consent_revoked", run.requestId);
					return;
				case "target_mismatch":
				case "nonce_mismatch":
					// Foreign-target prompt or superseded nonce: clear local prompt
					// quietly (no error, no Retry). NEVER call `location_cancel` here:
					// LOP broker.cancel_request binds non-empty by_device_id to
					// target_device_id (foreign cancels ignored as not_target_device),
					// and target_mismatch intentionally keeps req open for its real
					// target device (nonce_mismatch is already settled on LOP).
					run.cancelled = true;
					deps.onPromptCleared?.(run.requestId);
					emit("idle", null);
					return;
				case "stale":
				case "invalid_fix":
				case "client_terminal":
					// Deterministic non-retryable refusal: stop local prompt countdown
					// immediately (contract §3.5), show calm Dismiss-only CTA and send
					// best-effort `location_cancel` so broker settles immediately even
					// on LOP paths (e.g. 409 `stale_fix`) that leave `req` open.
					deps.onPromptCleared?.(run.requestId);
					emit("capture_failed", run.requestId);
					await finishCancel(run, "fix_failed");
					return;
				case "retryable":
					// Ambiguous network/5xx/timeout failure: server prompt may still
					// be open. Offer bounded manual Retry (guarded by promptOpen +
					// isPromptLive + expiry — never silent auto-retry loop).
					emit("error", run.requestId);
			}
		}
	};

	return {
		/** Feed the latest `location_prompt` (or null/undefined when cleared). */
		updatePrompt(prompt: NormalizedLocationPrompt | null): void {
			if (disposed) return;
			if (prompt === null) {
				for (const run of runs.values()) {
					if (!run.settled) run.cancelled = true;
				}
				runs.clear();
				// Preserve actionable outcome banners across our own cancel's server ack.
				if (
					currentStatus.kind === "capturing" ||
					currentStatus.kind === "backgrounded" ||
					currentStatus.kind === "submitting" ||
					currentStatus.kind === "consent_wait"
				) {
					emit("idle", null);
				}
				return;
			}

			// S-3: ignore malformed, foreign-target, or non-broker-kind prompts entirely.
			// Never cancel local runs or POST cancel with an untrusted/foreign request_id.
			if (
				!isWellFormedLocationPrompt(prompt) ||
				!isLocalTarget(prompt) ||
				(prompt.kind !== "fix" && prompt.kind !== "consent")
			) {
				return;
			}
			if (isExpired(prompt)) {
				emit("idle", null);
				return;
			}

			const key = `location:${prompt.requestId}`;
			const existing = runs.get(key);
			if (existing !== undefined) {
				existing.prompt = prompt;
				if (!existing.started && !existing.settled && !existing.cancelled) {
					void tryStart(existing);
				}
				return;
			}

			// Another eligible prompt superseded a previous one: cancel old local runs first.
			for (const run of runs.values()) {
				if (!run.settled && run.requestId !== prompt.requestId)
					run.cancelled = true;
			}
			for (const k of [...runs.keys()]) {
				if (k !== key) runs.delete(k);
			}

			const run: CaptureRun = {
				key,
				requestId: prompt.requestId,
				prompt,
				started: false,
				askedPermission: false,
				settled: false,
				cancelSent: false,
				cancelled: false,
			};
			runs.set(key, run);
			void tryStart(run);
		},

		setAppActive(active: boolean): void {
			if (disposed || !active) return;
			for (const run of runs.values()) {
				if (!run.started && !run.settled && !run.cancelled) {
					void tryStart(run);
				}
			}
			// Settings-return re-check: if the user enabled OS location permission in
			// system Settings, clear the `os_denied` banner (request already cancelled).
			if (currentStatus.kind === "os_denied") {
				void deps.sensor
					.checkForegroundPermission()
					.then((perm) => {
						if (
							!disposed &&
							currentStatus.kind === "os_denied" &&
							perm?.granted
						) {
							emit("idle", null);
						}
					})
					.catch(() => undefined);
			}
		},

		/** Retry after an ambiguous `error` — ONLY while the server prompt is still open
		 *  and unexpired (never replays a consumed/cancelled `request_id`, D2). */
		resumeOrRetry(): void {
			if (disposed || currentStatus.kind !== "error") return;
			for (const [key, run] of [...runs.entries()]) {
				if (run.requestId !== currentStatus.requestId) continue;
				if (
					isExpired(run.prompt) ||
					(deps.isPromptLive !== undefined && !deps.isPromptLive(run.requestId))
				) {
					runs.delete(key);
					emit("idle", null);
					return;
				}
				runs.delete(key);
				const fresh: CaptureRun = {
					...run,
					started: false,
					askedPermission: true,
					settled: false,
					cancelSent: false,
					cancelled: false,
				};
				runs.set(fresh.key, fresh);
				void tryStart(fresh);
				return;
			}
			// No tracked live run for this request: dismiss rather than guess a nonce.
			emit("idle", null);
		},

		/** User tapped Cancel/Dismiss on banner: local cancel + ordinary `location_cancel`. */
		async cancelByUser(): Promise<void> {
			const activeId =
				currentStatus.requestId ??
				[...runs.values()].find((r) => !r.settled)?.requestId ??
				null;
			for (const run of runs.values()) {
				run.cancelled = true;
				run.settled = true;
			}
			runs.clear();
			emit("idle", null);
			if (activeId !== null) {
				try {
					await deps.sendCancel({
						requestId: activeId,
						reason: "cancelled",
					});
				} catch {
					/* best-effort */
				}
			}
		},

		/** Local-only dismissal for already-cancelled `capture_failed` outcomes. */
		dismissStatus(): void {
			if (disposed) return;
			for (const [key, run] of [...runs.entries()]) {
				if (run.requestId === currentStatus.requestId) runs.delete(key);
			}
			emit("idle", null);
		},

		status(): CaptureControllerStatus {
			return currentStatus;
		},

		dispose(): void {
			disposed = true;
			for (const run of runs.values()) run.cancelled = true;
			runs.clear();
		},
	};
}

export type LocationCaptureController = ReturnType<
	typeof createLocationCaptureController
>;
