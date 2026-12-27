/**
 * Shared Radient Cloud capacity read + client factory (P8).
 *
 * One zustand slice keyed by Radient `account_id`, one in-flight fetch, re-read
 * on `AppState` foreground and explicit `refresh()`. Never blocks rendering:
 * while no capacity answer has been received on a signed-in Radient session,
 * canonical `cloudAvailable` is optimistically true (`cloud-capacity.ts`), and a
 * transient network failure on a later poll never flips an available surface
 * off — only an explicit server `enabled:false` / `preview_not_enabled` /
 * `sign_in` answer does. This also keeps `useCloudAvailability()`'s primitive
 * boolean selector stable so a background poll never re-renders landing cards.
 */

import { useCallback, useEffect, useMemo, useRef } from "react";
import { AppState } from "react-native";
import { create } from "zustand";
import {
	type CloudCapacity,
	type CloudClient,
	CloudError,
	createCloudClient,
} from "@/connection/cloud-client";
import { useConnection } from "@/features/auth/connection-provider";
import {
	canonicalCanRunCloudCompute,
	canonicalCloudAvailable,
	canonicalCloudReady,
	canonicalFreeHoursEnabled,
	canonicalRemainingFreeSeconds,
} from "./cloud-capacity";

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
function subscribeForeground(onActive: () => void): () => void {
	try {
		const subscription = AppState.addEventListener("change", (state) => {
			if (state === "active") onActive();
		});
		return () => subscription.remove();
	} catch {
		return () => undefined;
	}
}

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
			const hardOff =
				cause instanceof CloudError && cause.kind === "preview_not_enabled";
			const held = useCloudCapacitySlice.getState().capacity;
			useCloudCapacitySlice.setState({
				pending: false,
				failed: true,
				capacity:
					held ?? (hardOff ? ({ enabled: false } as CloudCapacity) : null),
			});
		} finally {
			inFlight.delete(accountId);
		}
	})();
	inFlight.set(accountId, run);
	return run;
}

function useCapacityLifecycle(
	radientSignedIn: boolean,
	radientAccountId: string | null,
	coldStartSettled: boolean,
	client: CloudClient,
) {
	const accountRef = useRef(radientAccountId);
	accountRef.current = radientAccountId;
	const clientRef = useRef(client);
	clientRef.current = client;

	const refresh = useCallback(async (force = true) => {
		const account = accountRef.current;
		if (!account) return;
		await fetchCloudCapacityNow(account, clientRef.current, { force });
	}, []);

	useEffect(() => {
		if (!radientSignedIn) {
			if (useCloudCapacitySlice.getState().accountId !== null) {
				useCloudCapacitySlice.setState({
					accountId: null,
					capacity: null,
					pending: false,
					failed: false,
					fetchedAt: null,
				});
			}
			return;
		}
		if (!coldStartSettled) return;
		const account = radientAccountId ?? "radient-account";
		void fetchCloudCapacityNow(account, client, { force: false });
		return subscribeForeground(() => {
			void fetchCloudCapacityNow(account, client, { force: true });
		});
	}, [radientSignedIn, radientAccountId, coldStartSettled, client]);

	return refresh;
}

function selectCloudAvailable(
	radientSignedIn: boolean,
	capacity: CloudCapacity | null,
): boolean {
	return canonicalCloudAvailable({
		radientSignedIn,
		capacity,
		capacityPending: capacity === null,
	});
}

/**
 * Primitive boolean-only subscription for sign-in/landing callers
 * (`welcome.tsx`, `sign-in.tsx`, `account-card.tsx`). Kicks the shared deduped
 * capacity fetch on mount, but never re-renders its host component when
 * background slice fields move without changing canonical `cloudAvailable`.
 */
export function useCloudAvailability(): boolean {
	const {
		radientSignedIn,
		radientAccountId,
		coldStartSettled,
		radientAccessToken,
	} = useConnection();
	const client = useMemo(
		() =>
			createCloudClient({
				accessToken: radientAccessToken ?? (async () => null),
			}),
		[radientAccessToken],
	);
	useCapacityLifecycle(
		radientSignedIn,
		radientAccountId ?? null,
		coldStartSettled,
		client,
	);
	return useCloudCapacitySlice((s) =>
		selectCloudAvailable(
			radientSignedIn,
			s.accountId === radientAccountId ||
				radientAccountId === null ||
				s.accountId === "radient-account"
				? s.capacity
				: null,
		),
	);
}

export function useCloudCapacity() {
	const {
		radientAccessToken,
		radientSignedIn,
		radientAccountId,
		coldStartSettled,
	} = useConnection();
	const slice = useCloudCapacitySlice();

	const client = useMemo(
		() => createCloudClient({ accessToken: radientAccessToken }),
		[radientAccessToken],
	);
	const refresh = useCapacityLifecycle(
		radientSignedIn,
		radientAccountId,
		coldStartSettled,
		client,
	);

	const capacityForAccount =
		slice.accountId !== null &&
		(radientAccountId === null || slice.accountId === radientAccountId)
			? slice.capacity
			: null;
	const pending = slice.accountId !== null && slice.pending;
	const failed = slice.failed;

	const cloudAvailable = selectCloudAvailable(
		radientSignedIn,
		capacityForAccount,
	);
	const cloudReady = canonicalCloudReady({
		capacityApiReachable:
			capacityForAccount !== null ||
			(!failed && pending) ||
			slice.fetchedAt !== null,
		capacity: capacityForAccount,
	});

	return {
		capacity: capacityForAccount,
		capacityPending: pending,
		capacityFailed: failed,
		cloudAvailable,
		cloudReady,
		canRunCloudCompute: canonicalCanRunCloudCompute(capacityForAccount),
		remainingFreeSeconds: canonicalRemainingFreeSeconds(capacityForAccount),
		freeHoursEnabled: canonicalFreeHoursEnabled(capacityForAccount),
		refresh,
		client,
	};
}
