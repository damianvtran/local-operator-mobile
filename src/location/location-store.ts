/**
 * Per-session live location prompt + capture status store (pure zustand/vanilla).
 *
 * Two writers feed `prompts[sessionId]`, in arrival order:
 * - live `event: location_prompt` SSE frames (`publishSseLocationPrompt`), which
 *   arrive immediately without waiting for a whole projection repaint; and
 * - session snapshot / projection-delta reconciliation (`syncProjectionPrompt`),
 *   which is authoritative on (re)connect and clears stale local state when the
 *   server clears `location_prompt` or sets `status: "closed"`.
 *
 * Never stores coordinates. Safe to import in Node/vitest.
 */

import { createStore } from "zustand/vanilla";
import type { LocationPrecision } from "./types";

export interface NormalizedLocationPrompt {
	requestId: string;
	sessionId: string | null;
	nonce: string;
	/** `"consent"` = waiting on Layer-1 gate; `"fix"` or null = capture after consent. */
	kind: string | null;
	targetDeviceId: string | null;
	/** Null when omitted by the emitter (broker targets mobile by device id). */
	targetSurface: string | null;
	precision: LocationPrecision;
	createdAtMs: number | null;
	expiresAtMs: number | null;
}

function toEpochMs(msValue: unknown, secValue: unknown): number | null {
	if (typeof msValue === "number" && Number.isFinite(msValue)) return msValue;
	if (typeof secValue === "number" && Number.isFinite(secValue)) {
		// Epoch seconds are ~1.8e9 today while epoch ms are ~1.8e12.
		return secValue < 1e12 ? secValue * 1000 : secValue;
	}
	return null;
}

export function normalizeLocationPrompt(
	raw: unknown,
): NormalizedLocationPrompt | null {
	if (raw === null || typeof raw !== "object" || Array.isArray(raw))
		return null;
	const obj = raw as Record<string, unknown>;
	if (
		typeof obj.status === "string" &&
		obj.status.length > 0 &&
		obj.status !== "open" &&
		obj.status !== "pending"
	) {
		return null;
	}
	if (typeof obj.request_id !== "string" || obj.request_id.length === 0)
		return null;
	const precision: LocationPrecision =
		obj.precision === "coarse" || obj.precision === "precise"
			? obj.precision
			: "balanced";
	return {
		requestId: obj.request_id,
		sessionId: typeof obj.session_id === "string" ? obj.session_id : null,
		nonce: typeof obj.nonce === "string" ? obj.nonce : "",
		kind: typeof obj.kind === "string" ? obj.kind : null,
		targetDeviceId:
			typeof obj.target_device_id === "string" ? obj.target_device_id : null,
		targetSurface:
			typeof obj.target_surface === "string" ? obj.target_surface : null,
		precision,
		createdAtMs: toEpochMs(obj.created_at_ms, obj.created_at),
		expiresAtMs: toEpochMs(obj.expires_at_ms, obj.expires_at),
	};
}

export type LocationUiStatusKind =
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

export interface LocationSessionStatus {
	kind: LocationUiStatusKind;
	requestId: string | null;
}

export interface LocationStoreState {
	prompts: Record<string, NormalizedLocationPrompt | null>;
	status: Record<string, LocationSessionStatus>;
	/** Canonical `this_device_id` from `GET /api/location-consent` when known. */
	thisDeviceId: string | null;
	/** Locally derived device ids only (install/push/operator); server `this_device_id`
	 *  is held separately and NEVER added to `localIds` (S-4). */
	localIds: string[];
}

const initialState = (): LocationStoreState => ({
	prompts: {},
	status: {},
	thisDeviceId: null,
	localIds: [],
});

export const createLocationStore = () =>
	createStore<LocationStoreState>()(() => initialState());

export type LocationStoreApi = ReturnType<typeof createLocationStore>;

export const locationStore = createLocationStore();

/** Local outcome states that must survive a server `location_prompt: null` clear:
 *  our own `location_cancel` (or already-settled server state) produced that clear,
 *  so resetting them to `idle` on the ack would self-destruct the Settings/authority/
 *  calm-terminal CTA before the user can read or tap it. Transient `"error"` (which
 *  paints a Retry CTA) is deliberately NOT preserved: once the server prompt closed,
 *  Retry must not linger over a dead `request_id` (D2 residual). */
const PRESERVED_ON_SERVER_CLEAR: ReadonlySet<LocationUiStatusKind> = new Set([
	"os_denied",
	"authority_required",
	"capture_failed",
	"request_ended",
	"consent_revoked",
]);

/** Live SSE `location_prompt` frame arrived (payload already parsed or null). */
export function publishSseLocationPrompt(
	sessionId: string,
	rawPrompt: unknown,
): void {
	const normalized = normalizeLocationPrompt(rawPrompt);
	locationStore.setState((state) => {
		const prevStatus = state.status[sessionId];
		let nextStatus: LocationSessionStatus | undefined;
		if (normalized === null) {
			nextStatus =
				prevStatus !== undefined &&
				PRESERVED_ON_SERVER_CLEAR.has(prevStatus.kind)
					? prevStatus
					: { kind: "idle", requestId: null };
		} else if (
			prevStatus !== undefined &&
			PRESERVED_ON_SERVER_CLEAR.has(prevStatus.kind) &&
			prevStatus.requestId === normalized.requestId
		) {
			// Same still-open request: don't wipe an outcome banner on a replayed frame.
			nextStatus = prevStatus;
		} else {
			// Explicit new prompt id (or in-flight status): clear stale outcome banners.
			nextStatus = { kind: "idle", requestId: normalized.requestId };
		}
		return {
			...state,
			prompts: { ...state.prompts, [sessionId]: normalized },
			status: { ...state.status, [sessionId]: nextStatus },
		};
	});
}

/** Reconciles from session snapshot / projection delta (`undefined` treated as
 *  absent on relays that never published the field — clears any prior prompt). */
export function syncProjectionLocationPrompt(
	sessionId: string,
	rawPrompt: unknown,
): void {
	publishSseLocationPrompt(sessionId, rawPrompt ?? null);
}

/** Clears `prompts[sessionId]` ONLY when it still belongs to `requestId` (never
 *  a newer `location_prompt` that superseded it in flight); leaves `status` to the
 *  caller's `onStatus` write so terminal banners can still render. */
export function clearMatchingSessionLocationPrompt(
	sessionId: string,
	requestId: string,
): void {
	locationStore.setState((state) => {
		if (state.prompts[sessionId]?.requestId !== requestId) return state;
		const prompts = { ...state.prompts };
		prompts[sessionId] = null;
		return { ...state, prompts };
	});
}

export function clearSessionLocationPrompt(sessionId: string): void {
	locationStore.setState((state) => {
		const prompts = { ...state.prompts };
		const status = { ...state.status };
		delete prompts[sessionId];
		delete status[sessionId];
		return { ...state, prompts, status };
	});
}

export function setSessionLocationStatus(
	sessionId: string,
	kind: LocationUiStatusKind,
	requestId: string | null = null,
): void {
	locationStore.setState((state) => ({
		...state,
		status: { ...state.status, [sessionId]: { kind, requestId } },
	}));
}

export function setLocationDeviceIdentity(
	thisDeviceId: string | null,
	extraLocalIds: Iterable<string>,
): void {
	locationStore.setState((state) => {
		// Union local ids (never clobber pushDeviceId/operatorDeviceId added by another
		// surface, and never fold server-supplied `thisDeviceId` into capture matching).
		const ids = new Set<string>(state.localIds);
		for (const id of extraLocalIds) {
			if (typeof id === "string" && id.length > 0) ids.add(id);
		}
		return {
			...state,
			thisDeviceId:
				thisDeviceId !== null && thisDeviceId.length > 0
					? thisDeviceId
					: state.thisDeviceId,
			localIds: [...ids],
		};
	});
}

export function readLocalDeviceIdSet(): ReadonlySet<string> {
	return new Set(locationStore.getState().localIds);
}
