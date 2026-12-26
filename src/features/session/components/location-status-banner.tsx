import { useRouter } from "expo-router";
import { useEffect, useMemo, useRef } from "react";
import { AppState, Pressable, Text, View } from "react-native";
import { useStore } from "zustand";
import { useConnection } from "@/features/auth/connection-provider";
import {
	sendLocationCancel,
	submitLocationProvide,
} from "@/features/operator-pairing/location";
import { t } from "@/i18n";
import {
	createLocationCaptureController,
	type LocationCaptureController,
} from "@/location/capture-controller";
import { defaultLocationSensorAdapter } from "@/location/client";
import { knownLocalDeviceIds } from "@/location/device-headers";
import { loadLocalIdentityFacts } from "@/location/local-identity";
import {
	type LocationUiStatusKind,
	locationStore,
	setLocationDeviceIdentity,
	setSessionLocationStatus,
	syncProjectionLocationPrompt,
} from "@/location/location-store";
import type { LocationSensorAdapter } from "@/location/types";
import type { RelayEndpoints } from "@/relay";
import { CONTROL, LIVE_REGION, SURFACE } from "@/ui/a11y";
import { Button } from "@/ui/components";

/**
 * Compact live location status above the composer (beside `PendingCard`).
 *
 * Renders `null` (zero layout change on ordinary sessions) unless there is an
 * active `location_prompt` for this phone OR an actionable location state
 * (`os_denied` / `authority_required`) from the capture controller.
 * Tapping the backgrounded banner resumes capture on foreground; `Cancel` sends
 * `location_cancel` via the daemon's idempotent endpoint. Never runs location
 * APIs from notification background handlers.
 */
export const LocationStatusBanner = ({
	sessionId,
	projectionPrompt,
	endpoints: injectedEndpoints,
	sensor = defaultLocationSensorAdapter,
}: {
	sessionId: string;
	/** Raw `projection.location_prompt` from the session store (`undefined` when absent). */
	projectionPrompt?: unknown;
	endpoints?: Pick<
		RelayEndpoints,
		| "command"
		| "operatorChallenge"
		| "locationProvideHttp"
		| "locationCancelHttp"
		| "locationConsent"
	> | null;
	sensor?: LocationSensorAdapter;
}) => {
	const connection = useConnection();
	const router = useRouter();
	const endpoints =
		injectedEndpoints !== undefined ? injectedEndpoints : connection.relay();
	const endpointsRef = useRef(endpoints);
	endpointsRef.current = endpoints;

	// Reconcile snapshot/delta prompts into the shared location store in arrival
	// order. Live SSE `location_prompt` events write to the same store. On first
	// mount a null projection never clobbers a live SSE prompt already received.
	const prevProjectionRef = useRef<unknown>(undefined);
	const mountedSyncRef = useRef(false);
	useEffect(() => {
		const first = !mountedSyncRef.current;
		mountedSyncRef.current = true;
		if (first && projectionPrompt == null) return;
		if (!first && Object.is(prevProjectionRef.current, projectionPrompt))
			return;
		prevProjectionRef.current = projectionPrompt;
		syncProjectionLocationPrompt(sessionId, projectionPrompt ?? null);
	}, [sessionId, projectionPrompt]);

	const livePrompt = useStore(
		locationStore,
		(state) => state.prompts[sessionId] ?? null,
	);
	const uiStatus = useStore(
		locationStore,
		(state) =>
			state.status[sessionId] ?? ({ kind: "idle", requestId: null } as const),
	);

	const controllerRef = useRef<LocationCaptureController | null>(null);
	const controller = useMemo(() => {
		const ctrl = createLocationCaptureController({
			sensor,
			isAppActive: () => AppState.currentState === "active",
			getLocalDeviceIds: () => new Set(locationStore.getState().localIds),
			submitProvide: async ({ requestId, nonce, fix }) => {
				const eps = endpointsRef.current;
				if (eps === null) throw new Error("relay not connected");
				const facts = await loadLocalIdentityFacts();
				const headers = facts.deviceHeaders;
				await submitLocationProvide({
					endpoints: eps,
					sessionId,
					requestId,
					nonce,
					fix,
					deviceHeaders: headers,
					recaptureFix: () =>
						sensor.captureOnce(
							livePromptRef.current?.precision ?? "balanced",
							12_000,
						),
				});
			},
			sendCancel: async ({ requestId }) => {
				const eps = endpointsRef.current;
				if (eps === null) return;
				await sendLocationCancel({
					endpoints: eps,
					sessionId,
					requestId,
				});
			},
			onStatus: (status) => {
				setSessionLocationStatus(sessionId, status.kind, status.requestId);
			},
		});
		controllerRef.current = ctrl;
		return ctrl;
	}, [sensor, sessionId]);
	const livePromptRef = useRef(livePrompt);
	livePromptRef.current = livePrompt;

	useEffect(() => {
		void loadLocalIdentityFacts().then((facts) => {
			setLocationDeviceIdentity(null, knownLocalDeviceIds(facts.identity));
			controller.setAppActive(AppState.currentState === "active");
			void endpointsRef.current
				?.locationConsent()
				.then((summary) => {
					const tid = summary.this_device_id ?? null;
					if (tid)
						setLocationDeviceIdentity(tid, locationStore.getState().localIds);
				})
				.catch(() => undefined);
		});
		const sub = AppState.addEventListener("change", (next) => {
			controller.setAppActive(next === "active");
		});
		return () => {
			sub.remove();
			controller.dispose();
		};
	}, [controller]);

	// Drive controller from the reconciled store prompt (`livePrompt` updates on
	// both SSE `location_prompt` frames and projection snapshot/delta syncs).
	useEffect(() => {
		controller.updatePrompt(livePrompt);
	}, [controller, livePrompt]);

	const onOpenSettings = () => {
		void sensor.openSystemSettings().catch(() => undefined);
	};
	const onPair = () => {
		router.push({ pathname: "/pair", params: { origin: "approval" } });
	};
	const onCancel = () => {
		void controller.cancelByUser();
	};

	return (
		<LocationStatusBannerView
			kind={uiStatus.kind}
			onOpenSettings={onOpenSettings}
			onPair={onPair}
			onCancel={onCancel}
			onResume={() => controller.resumeOrRetry()}
		/>
	);
};

/** Presentational banner (exported so Node component tests render every state
 *  directly and press every control). */
export const LocationStatusBannerView = ({
	kind,
	onOpenSettings,
	onPair,
	onCancel,
	onResume,
}: {
	kind: LocationUiStatusKind;
	onOpenSettings: () => void;
	onPair: () => void;
	onCancel: () => void;
	onResume: () => void;
}) => {
	if (kind === "idle" || kind === "submitting") return null;

	let body: string;
	switch (kind) {
		case "consent_wait":
			body = t("mobile.places.banner_consent");
			break;
		case "backgrounded":
			body = t("mobile.places.banner_backgrounded");
			break;
		case "os_denied":
			body = t("mobile.places.banner_os_denied");
			break;
		case "authority_required":
			body = t("mobile.places.banner_pair");
			break;
		case "error":
			body = t("mobile.places.banner_error");
			break;
		default:
			body = t("mobile.places.banner_capturing");
			break;
	}

	return (
		<View
			testID={SURFACE.locationBanner}
			accessibilityLiveRegion={LIVE_REGION.polite}
			className="mx-4 mb-1 rounded-md border border-accent-border bg-accent-wash px-3 py-2"
		>
			{kind === "backgrounded" ? (
				<Pressable
					testID={CONTROL.locationBannerResume}
					accessibilityRole="button"
					onPress={onResume}
					className="min-h-11 justify-center"
					style={{ minHeight: 44 }}
				>
					<Text className="text-body-sm text-ink">{body}</Text>
				</Pressable>
			) : (
				<Text className="text-body-sm text-ink">{body}</Text>
			)}
			<View className="mt-1 flex-row flex-wrap gap-2">
				{kind === "os_denied" ? (
					<Button
						testID={CONTROL.locationBannerOpenSettings}
						label={t("mobile.places.open_settings")}
						variant="primary"
						size="md"
						onPress={onOpenSettings}
					/>
				) : null}
				{kind === "authority_required" ? (
					<Button
						testID={CONTROL.locationBannerPair}
						label={t("mobile.places.pair_cta")}
						variant="primary"
						size="md"
						onPress={onPair}
					/>
				) : null}
				{kind === "error" ? (
					<Button
						testID={CONTROL.locationBannerRetry}
						label={t("mobile.places.retry")}
						variant="outline"
						size="md"
						onPress={onResume}
					/>
				) : null}
				{kind !== "os_denied" && kind !== "authority_required" ? (
					<Button
						testID={CONTROL.locationBannerCancel}
						label={t("mobile.places.cancel")}
						variant="quiet"
						size="md"
						onPress={onCancel}
					/>
				) : null}
			</View>
		</View>
	);
};
