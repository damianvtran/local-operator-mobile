import { useRouter } from "expo-router";
import { useEffect, useMemo, useRef } from "react";
import { AppState, Text, View } from "react-native";
import { useStore } from "zustand";
import { useConnection } from "@/features/auth/connection-provider";
import {
	sendLocationCancel,
	submitLocationProvide,
} from "@/features/operator-pairing/location";
import { t } from "@/i18n";
import {
	createLocationCaptureController,
	isWellFormedLocationPrompt,
} from "@/location/capture-controller";
import { defaultLocationSensorAdapter } from "@/location/client";
import { knownLocalDeviceIds } from "@/location/device-headers";
import { loadLocalIdentityFacts } from "@/location/local-identity";
import {
	clearMatchingSessionLocationPrompt,
	clearSessionLocationPrompt,
	type LocationUiStatusKind,
	locationStore,
	setLocationDeviceIdentity,
	setSessionLocationStatus,
	syncProjectionLocationPrompt,
} from "@/location/location-store";
import type { LocationSensorAdapter } from "@/location/types";
import type { RelayEndpoints } from "@/relay";
import { CONTROL, LIVE_REGION, SURFACE } from "@/ui/a11y";
import { Button } from "@/ui/components/button";

const BROKER_MAX_FIX_AGE_MS = 115_000;

/**
 * Compact live location status mounted inside the session's measured `after`
 * band (above `DrawerSwipeClaim`/`Composer`).
 *
 * Renders `null` unless there is an active `location_prompt` for this phone OR
 * an un-dismissed local outcome (`os_denied`, `authority_required`,
 * `capture_failed`, `error`). While an eligible prompt is still open locally,
 * status + `Cancel` stay visible even during `submitting` (S-3), so a warm GPS
 * fix never vanishes before the user can read or cancel it. Never runs location
 * APIs from notification background handlers.
 */
const IDLE_LOCATION_STATUS = { kind: "idle", requestId: null } as const;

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
	> | null;
	sensor?: LocationSensorAdapter;
}) => {
	const connection = useConnection();
	const router = useRouter();
	const endpoints =
		injectedEndpoints !== undefined ? injectedEndpoints : connection.relay();
	const endpointsRef = useRef(endpoints);
	endpointsRef.current = endpoints;
	const headersRef = useRef<Record<string, string>>({});
	const sensorRef = useRef(sensor);
	sensorRef.current = sensor;

	// Reconcile snapshot/delta prompts into the shared location store in arrival
	// order. On first mount a null projection never clobbers a live SSE prompt.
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

	// Leaving the session screen resets local outcome banners for that session (D2).
	useEffect(
		() => () => {
			clearSessionLocationPrompt(sessionId);
		},
		[sessionId],
	);

	const livePrompt = useStore(
		locationStore,
		(state) => state.prompts[sessionId] ?? null,
	);
	const uiStatus = useStore(
		locationStore,
		// Stable module-level fallback reference: a fresh object literal here would
		// make useSyncExternalStore's getSnapshot change identity on every store
		// read and loop forceStoreRerender once idle status is cleared (D10).
		(state) => state.status[sessionId] ?? IDLE_LOCATION_STATUS,
	);
	const livePromptRef = useRef(livePrompt);
	livePromptRef.current = livePrompt;

	const controller = useMemo(() => {
		return createLocationCaptureController({
			sensor,
			isAppActive: () => AppState.currentState === "active",
			getLocalDeviceIds: () => new Set(locationStore.getState().localIds),
			isPromptLive: (requestId) => {
				const p = locationStore.getState().prompts[sessionId];
				return p != null && p.requestId === requestId;
			},
			onPromptCleared: (requestId) => {
				clearMatchingSessionLocationPrompt(sessionId, requestId);
			},
			submitProvide: async ({ requestId, nonce, fix }) => {
				const eps = endpointsRef.current;
				if (eps === null) throw new Error("relay not connected");
				const facts = await loadLocalIdentityFacts();
				headersRef.current = facts.deviceHeaders;
				await submitLocationProvide({
					endpoints: eps,
					sessionId,
					requestId,
					nonce,
					fix,
					deviceHeaders: facts.deviceHeaders,
					recaptureFix: () => {
						const p = livePromptRef.current;
						const minRecordedAtMs = Math.max(
							p?.createdAtMs ?? 0,
							Date.now() - BROKER_MAX_FIX_AGE_MS,
						);
						return sensor.captureOnce(p?.precision ?? "balanced", 12_000, {
							minRecordedAtMs,
						});
					},
				});
			},
			sendCancel: async ({ requestId, reason }) => {
				const eps = endpointsRef.current;
				if (eps === null) return;
				// Always read warm facts before cancel so a cold/stale snapshot never
				// sends `{}` or bare headers on `/api/location-cancel` (R2-2 / S-5).
				headersRef.current = (await loadLocalIdentityFacts()).deviceHeaders;
				await sendLocationCancel({
					endpoints: eps,
					sessionId,
					requestId,
					reason,
					deviceHeaders: headersRef.current,
				});
			},
			onStatus: (status) => {
				setSessionLocationStatus(sessionId, status.kind, status.requestId);
			},
		});
	}, [sensor, sessionId]);

	useEffect(() => {
		void loadLocalIdentityFacts().then((facts) => {
			headersRef.current = facts.deviceHeaders;
			// S-4: ONLY locally derived ids enter `localIds` (never summary.this_device_id).
			setLocationDeviceIdentity(null, knownLocalDeviceIds(facts.identity));
			controller.setAppActive(AppState.currentState === "active");
			// Re-feed any prompt that arrived before localIds were populated.
			const current = locationStore.getState().prompts[sessionId] ?? null;
			if (current !== null) controller.updatePrompt(current);
		});
		const sub = AppState.addEventListener("change", (next) => {
			controller.setAppActive(next === "active");
		});
		return () => {
			sub.remove();
			controller.dispose();
		};
	}, [controller, sessionId]);

	// Drive controller from reconciled store prompt (SSE or projection).
	useEffect(() => {
		controller.updatePrompt(livePrompt);
	}, [controller, livePrompt]);

	// Expiry timer (D10): clear stale local prompt + banner at `expires_at_ms` so a
	// deferred/error prompt never stays live-looking after broker expiry.
	useEffect(() => {
		if (livePrompt === null || livePrompt.expiresAtMs === null) return;
		const expiresAtMs = livePrompt.expiresAtMs;
		const requestId = livePrompt.requestId;
		const due = Math.max(0, expiresAtMs - Date.now());
		const timer = setTimeout(() => {
			if (livePromptRef.current?.requestId !== requestId) return;
			controller.updatePrompt(null);
			clearSessionLocationPrompt(sessionId);
		}, due);
		return () => clearTimeout(timer);
	}, [livePrompt, sessionId, controller]);

	const onOpenSettings = () => {
		void sensor.openSystemSettings().catch(() => undefined);
	};
	const onPair = () => {
		router.push({ pathname: "/pair", params: { origin: "approval" } });
	};
	const onCancel = () => {
		// Immediate local dismissal via shared store (PlacesCard Cancel uses the same
		// store clear, D10), then idempotent server cancel settles broker.
		clearSessionLocationPrompt(sessionId);
		void controller.cancelByUser();
	};
	const onDismiss = () => {
		controller.dismissStatus();
		setSessionLocationStatus(sessionId, "idle", null);
	};

	// Keep banner mounted while an open eligible prompt exists (S-3), OR while an
	// actionable local outcome is still un-dismissed (D2).
	const localIds = useStore(locationStore, (state) => state.localIds);
	const openForThisDevice =
		livePrompt !== null &&
		isWellFormedLocationPrompt(livePrompt) &&
		(livePrompt.kind === "fix" || livePrompt.kind === "consent") &&
		livePrompt.targetSurface === "mobile" &&
		livePrompt.targetDeviceId !== null &&
		localIds.includes(livePrompt.targetDeviceId) &&
		(livePrompt.expiresAtMs === null || Date.now() < livePrompt.expiresAtMs);

	return (
		<LocationStatusBannerView
			kind={
				uiStatus.kind === "idle" && openForThisDevice
					? "submitting"
					: uiStatus.kind
			}
			promptOpen={openForThisDevice}
			onOpenSettings={onOpenSettings}
			onOpenLocationSettings={() => {
				// `consent_revoked` is LOP consent access, not an OS permission —
				// take the user to app Settings → Location, never OS GPS pane.
				router.push("/settings");
			}}
			onPair={onPair}
			onCancel={onCancel}
			onResume={() => controller.resumeOrRetry()}
			onDismiss={onDismiss}
		/>
	);
};

/** Presentational banner (exported so Node component tests render every state
 *  directly and press every control). */
export const LocationStatusBannerView = ({
	kind,
	promptOpen = false,
	onOpenSettings,
	onOpenLocationSettings,
	onPair,
	onCancel,
	onResume,
	onDismiss,
}: {
	kind: LocationUiStatusKind;
	/** True while the server `location_prompt` is still open for this phone (S-3). */
	promptOpen?: boolean;
	onOpenSettings: () => void;
	/** Opens app Settings → Location for LOP `consent_revoked` (defaults to onOpenSettings). */
	onOpenLocationSettings?: () => void;
	onPair: () => void;
	onCancel: () => void;
	onResume: () => void;
	onDismiss?: () => void;
}) => {
	// `idle` renders only when a prompt is open for this device; `submitting` stays
	// visible with Cancel while prompt is open (or until server clear ack).
	if (kind === "idle" && !promptOpen) return null;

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
		case "capture_failed":
			body = t("mobile.places.banner_capture_failed");
			break;
		case "request_ended":
			body = t("mobile.places.banner_request_ended");
			break;
		case "consent_revoked":
			body = t("mobile.places.banner_consent_revoked");
			break;
		case "error":
			body = t("mobile.places.banner_error");
			break;
		case "submitting":
			body = t("mobile.places.banner_submitting");
			break;
		default:
			body = t("mobile.places.banner_capturing");
			break;
	}

	const isDecision =
		kind === "os_denied" ||
		kind === "authority_required" ||
		kind === "consent_revoked";

	return (
		<View
			testID={SURFACE.locationBanner}
			accessibilityLiveRegion={LIVE_REGION.polite}
			className={
				isDecision
					? "mx-0 rounded-md border border-accent-border bg-accent-wash px-3 py-2"
					: "mx-0 rounded-md border border-hairline bg-surface px-3 py-2"
			}
		>
			<Text className="text-body-sm text-ink">{body}</Text>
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
				{kind === "consent_revoked" ? (
					<>
						<Button
							testID={CONTROL.locationBannerOpenSettings}
							label={t("mobile.settings.screen_title")}
							variant="primary"
							size="md"
							onPress={onOpenLocationSettings ?? onOpenSettings}
						/>
						<Button
							testID={CONTROL.locationBannerCancel}
							label={t("mobile.asks.dismiss")}
							variant="quiet"
							size="md"
							onPress={onDismiss ?? onCancel}
						/>
					</>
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
				{kind === "error" && promptOpen ? (
					// Exactly one Retry action on an open, live prompt (D2 / S-3): guarded
					// by prompt liveness in container's `resumeOrRetry`. Never rendered
					// once prompt closed (`!promptOpen` renders Dismiss below — D2 residual).
					<Button
						testID={CONTROL.locationBannerRetry}
						label={t("mobile.places.retry")}
						variant="primary"
						size="md"
						onPress={onResume}
					/>
				) : null}
				{kind === "capture_failed" ||
				kind === "request_ended" ||
				(kind === "error" && !promptOpen) ? (
					// Non-retryable / already-settled / closed-prompt outcome: Dismiss only.
					<Button
						testID={CONTROL.locationBannerCancel}
						label={t("mobile.asks.dismiss")}
						variant="quiet"
						size="md"
						onPress={onDismiss ?? onCancel}
					/>
				) : null}
				{kind !== "os_denied" &&
				kind !== "consent_revoked" &&
				kind !== "authority_required" &&
				kind !== "capture_failed" &&
				kind !== "request_ended" &&
				kind !== "error" ? (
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
