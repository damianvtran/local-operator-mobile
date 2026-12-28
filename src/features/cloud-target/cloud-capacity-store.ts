/**
 * Pure Zustand capacity slice and `/cloud/capacity` fetcher (no React, no
 * `react-native` imports so Node tests exercise the real fetch + cache + off-switch
 * logic directly without native module mocks).
 *
 * `fetchCloudCapacityNow` keeps module-level `inFlight` single-flight per account
 * and caches by `account_id`; `selectCloudAvailable` is the exact canonical
 * availability selector used by `useCloudAvailability()`.
 */

import { create } from "zustand";
import {
	type CloudCapacity,
	type CloudClient,
	CloudError,
} from "@/connection/cloud-client";
import { canonicalCloudAvailable } from "./cloud-capacity";

interface CapacitySlice {
	accountId: string | null;
	capacity: CloudCapacity | null;
	pending: boolean;
	failed: boolean;
	fetchedAt: number | null;
}

export const useCloudCapacitySlice = create<CapacitySlice>(() => ({
	accountId: null,
	capacity: null,
	pending: false,
	failed: false,
	fetchedAt: null,
}));

const CAPACITY_MIN_INTERVAL_MS = 10_000;
const inFlight = new Map<string, Promise<void>>();

/** Test/host harnesses with partial `react-native` mocks may omit AppState. */
export async function fetchCloudCapacityNow(
	accountId: string,
	client: CloudClient,
	options: { force?: boolean } = {},
): Promise<void> {
	const current = useCloudCapacitySlice.getState();
	if (current.accountId !== accountId) {
		useCloudCapacitySlice.setState({
			accountId,
			capacity: null,
			pending: true,
			failed: false,
			fetchedAt: null,
		});
	}
	if (
		!options.force &&
		useCloudCapacitySlice.getState().fetchedAt !== null &&
		Date.now() - (useCloudCapacitySlice.getState().fetchedAt ?? 0) <
			CAPACITY_MIN_INTERVAL_MS
	) {
		return;
	}
	const existing = inFlight.get(accountId);
	if (existing) return existing;
	const run = (async () => {
		useCloudCapacitySlice.setState({ pending: true });
		try {
			const capacity = await client.capacity();
			if (useCloudCapacitySlice.getState().accountId !== accountId) return;
			useCloudCapacitySlice.setState({
				capacity,
				pending: false,
				failed: false,
				fetchedAt: Date.now(),
			});
		} catch (cause) {
			if (useCloudCapacitySlice.getState().accountId !== accountId) return;
			// Authoritative server cloud-off signals: 403 preview_not_enabled (account
			// off allowlist) and 404 (P3 `cloudFlagGate` disabled → 404 on `/capacity`).
			// Both MUST override any held warm cache so a preview removal or flag
			// rollback takes effect immediately. Only transient network/5xx failures
			// retain prior held capacity.
			const hardOff =
				cause instanceof CloudError &&
				(cause.kind === "preview_not_enabled" ||
					cause.kind === "not_found" ||
					cause.status === 404 ||
					(cause.status === 403 && cause.code === "preview_not_enabled"));
			const held = useCloudCapacitySlice.getState().capacity;
			useCloudCapacitySlice.setState({
				pending: false,
				failed: !hardOff,
				capacity: hardOff
					? ({
							...(held ?? { compute_modes: [] }),
							enabled: false,
							eligible: false,
						} as CloudCapacity)
					: (held ?? null),
			});
		} finally {
			inFlight.delete(accountId);
		}
	})();
	inFlight.set(accountId, run);
	return run;
}

export function selectCloudAvailable(
	radientSignedIn: boolean,
	capacity: CloudCapacity | null,
	capacityFailed = false,
): boolean {
	return canonicalCloudAvailable({
		radientSignedIn,
		capacity,
		// Optimistically true while a read is still outstanding; once a first-load
		// read FAILED with no capacity held, cloudAvailable must be false (never
		// stuck optimistic forever).
		capacityPending: capacity === null && !capacityFailed,
	});
}
