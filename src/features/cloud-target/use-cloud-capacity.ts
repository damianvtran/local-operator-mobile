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
import { type CloudClient, createCloudClient } from "@/connection/cloud-client";
import { useConnection } from "@/features/auth/connection-provider";
import {
	canonicalCanRunCloudCompute,
	canonicalCloudReady,
	canonicalFreeHoursEnabled,
	canonicalRemainingFreeSeconds,
} from "./cloud-capacity";
import {
	fetchCloudCapacityNow,
	selectCloudAvailable,
	useCloudCapacitySlice,
} from "./cloud-capacity-store";

export { fetchCloudCapacityNow, selectCloudAvailable, useCloudCapacitySlice };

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
		if (
			!radientSignedIn ||
			radientAccountId === null ||
			radientAccountId === ""
		) {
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
		// Never fetch under a shared sentinel when account id is unresolved.
		const account = radientAccountId;
		void fetchCloudCapacityNow(account, client, { force: false });
		return subscribeForeground(() => {
			void fetchCloudCapacityNow(account, client, { force: true });
		});
	}, [radientSignedIn, radientAccountId, coldStartSettled, client]);

	return refresh;
}

// The ordinary OAuth accessor remains usable while retiring the push device.
// It must never restore Cloud authority after synchronous withdrawal.
function useCloudAuthority() {
	const { cloudGrant, radientSignedIn, radientAccountId, coldStartSettled } =
		useConnection();
	const grant =
		radientSignedIn &&
		cloudGrant?.current() &&
		cloudGrant.accountId === radientAccountId
			? cloudGrant
			: null;
	const access = grant?.access;
	const client = useMemo(
		() => createCloudClient({ accessToken: access ?? (async () => null) }),
		[access],
	);
	return {
		client,
		radientAccountId: grant?.accountId ?? null,
		radientSignedIn: grant !== null,
		coldStartSettled,
	};
}

/**
 * Primitive boolean-only subscription for sign-in/landing callers
 * (`welcome.tsx`, `sign-in.tsx`, `account-card.tsx`). Kicks the shared deduped
 * capacity fetch on mount, but never re-renders its host component when
 * background slice fields move without changing canonical `cloudAvailable`.
 */
export function useCloudAvailability(): boolean {
	const { client, radientAccountId, radientSignedIn, coldStartSettled } =
		useCloudAuthority();
	useCapacityLifecycle(
		radientSignedIn,
		radientAccountId,
		coldStartSettled,
		client,
	);
	return useCloudCapacitySlice((s) =>
		selectCloudAvailable(
			radientSignedIn,
			radientAccountId !== null &&
				radientAccountId !== "" &&
				s.accountId === radientAccountId
				? s.capacity
				: null,
			radientAccountId !== null &&
				radientAccountId !== "" &&
				s.accountId === radientAccountId
				? s.failed
				: false,
		),
	);
}

export function useCloudCapacity() {
	const { client, radientAccountId, radientSignedIn, coldStartSettled } =
		useCloudAuthority();
	const slice = useCloudCapacitySlice();
	const refresh = useCapacityLifecycle(
		radientSignedIn,
		radientAccountId,
		coldStartSettled,
		client,
	);

	const hasAccount = radientAccountId !== null && radientAccountId !== "";
	const accountMatches =
		hasAccount &&
		slice.accountId !== null &&
		slice.accountId === radientAccountId;
	const capacityForAccount = accountMatches ? slice.capacity : null;
	const pending = accountMatches && slice.pending;
	const failed = accountMatches && slice.failed;

	const cloudAvailable = selectCloudAvailable(
		radientSignedIn,
		capacityForAccount,
		failed,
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
