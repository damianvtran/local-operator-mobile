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
	/** All local ids this phone legitimately answers to (`install_id`, push
	 *  `device_id`, paired operator `deviceId`, `this_device_id`). */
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

/** Live SSE `location_prompt` frame arrived (payload already parsed or null). */
export function publishSseLocationPrompt(
	sessionId: string,
	rawPrompt: unknown,
): void {
	const normalized = normalizeLocationPrompt(rawPrompt);
	locationStore.setState((state) => ({
		prompts: { ...state.prompts, [sessionId]: normalized },
		status:
			normalized === null
				? {
						...state.status,
						[sessionId]: { kind: "idle", requestId: null },
					}
				: state.status,
	}));
}

/** Reconciles from session snapshot / projection delta (`undefined` treated as
 *  absent on relays that never published the field — clears any prior prompt). */
export function syncProjectionLocationPrompt(
	sessionId: string,
	rawPrompt: unknown,
): void {
	publishSseLocationPrompt(sessionId, rawPrompt ?? null);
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
	const ids = new Set<string>(extraLocalIds);
	if (thisDeviceId !== null && thisDeviceId.length > 0) ids.add(thisDeviceId);
	locationStore.setState((state) => ({
		...state,
		thisDeviceId:
			thisDeviceId !== null && thisDeviceId.length > 0 ? thisDeviceId : null,
		localIds: [...ids],
	}));
}

export function readLocalDeviceIdSet(): ReadonlySet<string> {
	return new Set(locationStore.getState().localIds);
}
