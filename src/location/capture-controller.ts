/**
 * Pure capture controller for phone `location_prompt` execution.
 *
 * Invariants (all testable in Node without `react-native` or `expo-location`):
 * - **Dedup by `request_id`** (`location:<request_id>` keys): re-renders, SSE
 *   replays and AppState transitions never start a second capture for one prompt.
 * - **Layer-1 first, OS permission second.** Prompts of `kind: "consent"` show a
 *   waiting banner and never touch OS location APIs. Capture runs ONLY while the
 *   app is foreground-active, on `target_surface` `"mobile"` (or omitted), and
 *   when `target_device_id` is null or one of this phone's own ids.
 * - **Fresh OS permission read per capture; OS prompt at most once per `request_id`.**
 *   Already-granted skips `requestForegroundPermission` entirely. Non-askable
 *   denial (`canAskAgain === false`) NEVER calls the OS request (it cannot show
 *   a dialog on iOS) and sends one `location_cancel` `os_denied`.
 * - **Server clear wins over late GPS.** Clearing/changing the prompt marks local
 *   runs cancelled; an in-flight `captureOnce` that resolves afterwards checks
 *   `run.cancelled` and NEVER submits stale coordinates.
 * - **Never from background tasks.** Nothing here runs in notification handlers.
 */

import { isSigningAuthorityRefusal } from "@/features/operator-pairing/approval";
import { isTargetDeviceMatch } from "./device-headers";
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
	settled: boolean;
	cancelled: boolean;
}

const DEFAULT_CAPTURE_TIMEOUT_MS = 12_000;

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

	const isTargetEligible = (prompt: NormalizedLocationPrompt): boolean => {
		if (prompt.targetSurface !== null && prompt.targetSurface !== "mobile")
			return false;
		return isTargetDeviceMatch(prompt.targetDeviceId, deps.getLocalDeviceIds());
	};

	const finishCancel = async (
		run: CaptureRun,
		reason: LocationCancelReason,
		detail?: string,
	): Promise<void> => {
		if (run.settled || disposed) return;
		run.settled = true;
		try {
			await deps.sendCancel({
				requestId: run.requestId,
				reason,
				...(detail !== undefined ? { detail } : {}),
			});
		} catch {
			/* Cancel is best-effort cleanup; server TTL still bounds broker state. */
		}
	};

	const tryStart = async (run: CaptureRun): Promise<void> => {
		if (disposed || run.cancelled || run.settled || run.started) return;
		if (isExpired(run.prompt)) {
			run.settled = true;
			emit("idle", null);
			return;
		}
		if (!isTargetEligible(run.prompt)) {
			run.settled = true;
			return;
		}
		if (run.prompt.kind === "consent") {
			emit("consent_wait", run.requestId);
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
			// Native module absent (or permission bridge failed): broker resolves fast.
			emit("idle", null);
			await finishCancel(run, "unsupported_capability");
			return;
		}

		const permReduced = perm.osReducedAccuracy;
		let fix: LocationFix;
		try {
			fix = await deps.sensor.captureOnce(run.prompt.precision, timeoutMs);
		} catch {
			if (run.cancelled || run.settled || disposed) return;
			emit("error", run.requestId);
			await finishCancel(run, "fix_failed");
			return;
		}
		// Server may have cleared `location_prompt` while GPS was in flight.
		if (run.cancelled || run.settled || disposed) return;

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
			emit("idle", null);
		} catch (failure) {
			if (run.cancelled || disposed) return;
			if (
				isSigningAuthorityRefusal(failure) ||
				(failure instanceof Error && failure.name === "AuthorityNotReadyError")
			) {
				emit("authority_required", run.requestId);
			} else {
				emit("error", run.requestId);
			}
		}
	};

	return {
		/** Feed the latest `location_prompt` (or null/undefined when cleared). */
		updatePrompt(prompt: NormalizedLocationPrompt | null): void {
			if (disposed) return;
			if (prompt === null) {
				// Cancel in-flight local work so late GPS is never submitted. Preserve
				// actionable `os_denied`/`authority_required` banners until next prompt.
				for (const run of runs.values()) {
					if (!run.settled) run.cancelled = true;
				}
				runs.clear();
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

			const key = `location:${prompt.requestId}`;
			const existing = runs.get(key);
			if (existing !== undefined) {
				existing.prompt = prompt;
				// Deferred (`consent_wait` / `backgrounded`) runs may now be runnable.
				if (!existing.started && !existing.settled && !existing.cancelled) {
					void tryStart(existing);
				}
				return;
			}

			// Another prompt superseded a previous one: cancel old local runs first.
			for (const run of runs.values()) {
				if (!run.settled && run.requestId !== prompt.requestId)
					run.cancelled = true;
			}
			// Drop settled history for superseded prompts; keep only current key.
			for (const k of [...runs.keys()]) {
				if (k !== key) runs.delete(k);
			}

			if (!isTargetEligible(prompt) || isExpired(prompt)) {
				for (const r of runs.values()) {
					if (!r.settled) r.cancelled = true;
				}
				runs.clear();
				emit("idle", null);
				return;
			}

			const run: CaptureRun = {
				key,
				requestId: prompt.requestId,
				prompt,
				started: false,
				askedPermission: false,
				settled: false,
				cancelled: false,
			};
			runs.set(key, run);
			void tryStart(run);
		},

		setAppActive(active: boolean): void {
			if (disposed) return;
			if (!active) return; // In-flight foreground OS prompt may finish; no new starts.
			for (const run of runs.values()) {
				if (!run.started && !run.settled && !run.cancelled) {
					void tryStart(run);
				}
			}
			// Prompts still in `backgrounded` status: refresh banner if still backgrounded.
			if (currentStatus.kind === "backgrounded" && deps.isAppActive()) {
				// tryStart above already emitted `capturing` when runnable.
			}
		},

		/** User tapped the backgrounded banner to resume, or Retry after failure. */
		resumeOrRetry(): void {
			if (disposed) return;
			for (const [key, run] of [...runs.entries()]) {
				if (
					run.settled &&
					(currentStatus.kind === "error" || currentStatus.kind === "os_denied")
				) {
					runs.delete(key);
					const fresh: CaptureRun = {
						...run,
						started: false,
						askedPermission: false,
						settled: false,
						cancelled: false,
					};
					runs.set(fresh.key, fresh);
					void tryStart(fresh);
					return;
				}
			}
			for (const run of runs.values()) {
				if (!run.started && !run.settled) void tryStart(run);
			}
		},

		/** User tapped Cancel on banner: local cancel + ordinary `location_cancel`. */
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
