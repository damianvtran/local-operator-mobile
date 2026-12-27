import { useState } from "react";
import { Linking, Pressable, Text, View } from "react-native";
import type { TranscriptEntry, TranscriptEntryDetails } from "@/contracts";
import { useConnection } from "@/features/auth/connection-provider";
import { sendLocationCancel } from "@/features/operator-pairing/location";
import { t } from "@/i18n";
import { ensureLocationIdentityWarm } from "@/location/identity-transport";
import {
	clearSessionLocationPrompt,
	setSessionLocationStatus,
} from "@/location/location-store";
import type { RelayEndpoints } from "@/relay";
import { CONTROL, SURFACE } from "@/ui/a11y";
import { useTheme } from "@/ui/appearance";
import { Button } from "@/ui/components/button";
import { TOUCH_FLOOR } from "@/ui/layout";
import {
	GOOGLE_MAPS_BRAND,
	isSafeProviderUri,
	MAPS_TERMS_URL,
	type PlaceRowModel,
	placesCardModel,
	placesErrorRetryAllowed,
	placesFromDetailsResponse,
	stubRefreshPlan,
} from "../places-card-model";
import { PlaceRows, placesControlId, RouteRows } from "./places-card-rows";
import type { EntryDetailsLoader } from "./tool-row";
import { TranscriptImage } from "./transcript-image";

export type PlacesCardProps = {
	entry: TranscriptEntry;
	sessionId?: string;
	loadImage?: (entryId: string, index: number) => Promise<string | null>;
	loadEntryDetails?: EntryDetailsLoader;
	testID?: string;
	/** Injected in tests; production reads the live client from `useConnection`. */
	endpoints?:
		| (Pick<RelayEndpoints, "mapsPlaceDetails" | "locationCancelHttp"> &
				Partial<Pick<RelayEndpoints, "entryDetails">>)
		| null;
};

const NOOP_IMAGE_LOADER = async (
	_entryId: string,
	_index: number,
): Promise<string | null> => null;

/**
 * Google Maps places card (D5 topology matching reference mockups 05 & 07):
 * map on top inside ONE outer container with Google attribution directly beneath,
 * cost & accuracy note outside below, verbatim warnings, then unboxed hairline rows.
 */
export const PlacesCard = ({
	entry,
	sessionId = "",
	loadImage,
	loadEntryDetails,
	testID,
	endpoints: injectedEndpoints,
}: PlacesCardProps) => {
	const connection = useConnection();
	const endpoints = injectedEndpoints ?? connection.relay();
	const { isDark } = useTheme();
	const [lazyDetails, setLazyDetails] = useState<TranscriptEntryDetails | null>(
		null,
	);
	const [lazyStatus, setLazyStatus] = useState<"idle" | "loading" | "error">(
		"idle",
	);

	const onLoadLazyDetails = () => {
		if (lazyStatus === "loading") return;
		setLazyStatus("loading");
		const fetcher: Promise<TranscriptEntryDetails | null> =
			loadEntryDetails !== undefined
				? loadEntryDetails(entry.id)
				: sessionId !== "" && endpoints?.entryDetails !== undefined
					? endpoints
							.entryDetails(sessionId, entry.id)
							.then((res) => res.details as TranscriptEntryDetails)
					: Promise.resolve(null);
		void fetcher
			.then((details) => {
				if (details === null) {
					setLazyStatus("error");
					return;
				}
				setLazyDetails(details);
				setLazyStatus("idle");
			})
			.catch(() => setLazyStatus("error"));
	};

	const model = placesCardModel(
		lazyDetails !== null
			? { ...entry, details: lazyDetails, details_lazy: false }
			: entry,
	);
	const awaitingLazy = entry.details_lazy === true && lazyDetails === null;

	// Stub refresh state is strictly local to this card instance (P3 / N2).
	const [refreshed, setRefreshed] = useState<PlaceRowModel[] | null>(null);
	const [refreshing, setRefreshing] = useState(false);
	const [refreshFailed, setRefreshFailed] = useState(false);

	const onRefreshStub = () => {
		if (refreshing || endpoints === null || refreshed !== null) return;
		const plan = stubRefreshPlan(model.placeIds);
		if (plan.ids.length === 0) return;
		setRefreshing(true);
		setRefreshFailed(false);
		void (async () => {
			try {
				const collected: PlaceRowModel[] = [];
				for (const placeId of plan.ids) {
					const json = await endpoints.mapsPlaceDetails({
						place_id: placeId,
						detail: "pro",
					});
					collected.push(...placesFromDetailsResponse(json));
				}
				if (collected.length > 0) setRefreshed(collected);
				else setRefreshFailed(true);
			} catch {
				setRefreshFailed(true);
			} finally {
				setRefreshing(false);
			}
		})();
	};

	// R2-2: Cancel shows an in-flight `cancelling` state, NEVER clears the prompt
	// optimistically (leaving broker pending until 900s TTL), sends a WARMED
	// `location_cancel` (no `{}` header override — transport merges warm pair),
	// and clears local state ONLY on confirmation or already-closed code.
	// Transient network/5xx failures surface `cancel_failed` with a working
	// Cancel button to tap again.
	const [cancelAttempt, setCancelAttempt] = useState<{
		requestId: string | null;
		phase: "idle" | "cancelling" | "error" | "done";
	}>({ requestId: null, phase: "idle" });
	const cancelPhase =
		cancelAttempt.requestId === model.requestId ? cancelAttempt.phase : "idle";

	const onCancelPending = () => {
		const rid = model.requestId;
		if (rid === null || cancelPhase === "cancelling" || cancelPhase === "done")
			return;
		if (endpoints === null) {
			setCancelAttempt({ requestId: rid, phase: "error" });
			return;
		}
		setCancelAttempt({ requestId: rid, phase: "cancelling" });
		void (async () => {
			try {
				await ensureLocationIdentityWarm();
				const result = await sendLocationCancel({
					endpoints,
					sessionId,
					requestId: rid,
					reason: "cancelled",
				});
				if (result.settled) {
					if (sessionId !== "") {
						clearSessionLocationPrompt(sessionId);
						setSessionLocationStatus(sessionId, "idle", null);
					}
					setCancelAttempt({ requestId: rid, phase: "done" });
				} else {
					// `status: "ignored"` is NOT confirmed cancellation: keep prompt
					// and offer working Cancel again rather than claiming success.
					setCancelAttempt({ requestId: rid, phase: "error" });
				}
			} catch {
				setCancelAttempt({ requestId: rid, phase: "error" });
			}
		})();
	};

	const brandColor = isDark ? "#FFFFFF" : "#5E5E5E";
	const stubPlan = stubRefreshPlan(model.placeIds);
	const isError = model.state === "error";
	// C13: never render raw daemon English `model.message` prose (model-facing
	// "Tell me" voice, desktop Settings paths) — key localized body by status.
	const errorBody =
		model.status === "location_declined"
			? t("mobile.places.error_declined")
			: model.status === "os_permission_denied"
				? t("mobile.places.error_os_denied")
				: model.status === "device_capability_unavailable"
					? t("mobile.places.error_capability")
					: model.status === "network_area_unavailable"
						? t("mobile.places.error_network_area")
						: t("mobile.places.banner_error");
	const retryAllowed = placesErrorRetryAllowed(model.status, model.retryable);
	const pendingCancelledLocally =
		cancelAttempt.requestId === model.requestId &&
		cancelAttempt.phase === "done";
	return (
		<View className="gap-2" testID={SURFACE.placesCard}>
			{awaitingLazy ? (
				<View className="gap-2">
					<Button
						testID={CONTROL.placesLazyExpand}
						label={
							lazyStatus === "error"
								? t("mobile.places.retry")
								: t("mobile.places.show_card")
						}
						variant="outline"
						size="sm"
						loading={lazyStatus === "loading"}
						disabled={lazyStatus === "loading"}
						onPress={onLoadLazyDetails}
					/>
					{lazyStatus === "error" ? (
						<Text className="text-meta text-danger">
							{t("mobile.places.lazy_failed")}
						</Text>
					) : null}
				</View>
			) : null}

			{!awaitingLazy &&
			model.state === "pending" &&
			!pendingCancelledLocally ? (
				<View className="gap-2 rounded-md border border-hairline bg-surface p-2.5">
					<Text className="text-body-sm text-ink">
						{phaseLabel(model.phase)}
					</Text>
					{model.targetLabel !== null ? (
						<Text className="text-meta text-ink-muted">
							{t("mobile.places.pending_for", { target: model.targetLabel })}
						</Text>
					) : null}
					{cancelPhase === "error" ? (
						<Text
							accessibilityLiveRegion="polite"
							className="text-meta text-danger"
						>
							{t("mobile.places.cancel_failed")}
						</Text>
					) : null}
					{model.requestId !== null ? (
						<View className="flex-row">
							<Button
								testID={CONTROL.placesCancelPending}
								label={t("mobile.places.cancel")}
								variant="quiet"
								size="sm"
								loading={cancelPhase === "cancelling"}
								disabled={cancelPhase === "cancelling"}
								onPress={onCancelPending}
							/>
						</View>
					) : null}
				</View>
			) : null}

			{!awaitingLazy && (isError || pendingCancelledLocally) ? (
				<View className="gap-1 rounded-md border border-hairline bg-sunken px-3 py-2">
					<Text className="text-body-sm text-ink">
						{pendingCancelledLocally
							? t("mobile.places.banner_error")
							: errorBody}
					</Text>
					{!pendingCancelledLocally && retryAllowed ? (
						<Text className="text-meta text-ink-muted">
							{t("mobile.places.retry_hint")}
						</Text>
					) : !pendingCancelledLocally &&
						model.status === "location_declined" ? (
						<Text className="text-meta text-ink-muted">
							{t("mobile.places.declined_hint")}
						</Text>
					) : null}
				</View>
			) : null}

			{!awaitingLazy && model.cardStub ? (
				<View className="gap-2 rounded-md border border-hairline bg-surface p-2.5">
					<Text
						testID={SURFACE.placesStubNotice}
						className="text-body-sm text-ink-muted"
					>
						{refreshed !== null
							? t("mobile.places.refreshed_count_note", {
									shown: refreshed.length,
									count: model.placeCount,
								})
							: t("mobile.places.stub_notice")}
					</Text>
					{refreshed === null ? (
						<Text className="text-meta text-ink-muted">
							{t("mobile.places.place_count", { count: model.placeCount })}
						</Text>
					) : null}
					{refreshed !== null ? (
						<PlaceRows
							places={refreshed}
							isNetworkApprox={model.isNetworkApprox}
						/>
					) : null}
					{refreshFailed ? (
						<Text className="text-meta text-danger">
							{t("mobile.places.refresh_failed")}
						</Text>
					) : null}
					{model.placeCount > 0 ? (
						<Button
							testID={CONTROL.placesRefreshStub}
							label={
								refreshing
									? t("mobile.places.refresh_loading")
									: t("mobile.places.refresh_estimate", {
											cost: stubPlan.estimateText,
										})
							}
							variant="outline"
							size="sm"
							loading={refreshing}
							disabled={refreshing || refreshed !== null || endpoints === null}
							onPress={onRefreshStub}
						/>
					) : null}
				</View>
			) : null}

			{!awaitingLazy && model.state === "ready" ? (
				<>
					{/* ONE Google visual container: map on top + Google attribution
					    directly attached beneath it inside the same border (D5). */}
					<View
						className="overflow-hidden rounded-md border border-hairline bg-surface"
						testID={SURFACE.placesAttribution}
					>
						{model.firstImageIndex !== null ? (
							<TranscriptImage
								entryId={entry.id}
								index={model.firstImageIndex}
								mimeType="image/png"
								load={loadImage ?? NOOP_IMAGE_LOADER}
								fullWidthAspect={
									model.mapImageAspect.w / model.mapImageAspect.h
								}
								testID={placesControlId(SURFACE.placesCard, `map-${entry.id}`)}
							/>
						) : null}
						<View className="gap-1 border-t border-hairline px-2.5 py-1">
							<View className="flex-row flex-wrap items-center gap-x-3">
								<Text
									numberOfLines={1}
									accessibilityLabel={GOOGLE_MAPS_BRAND}
									style={{
										fontSize: 14,
										lineHeight: 18,
										color: brandColor,
									}}
								>
									{GOOGLE_MAPS_BRAND}
								</Text>
								<Pressable
									testID={CONTROL.placesTerms}
									accessibilityRole="link"
									accessibilityLabel={t("mobile.places.terms")}
									style={{ minHeight: TOUCH_FLOOR, justifyContent: "center" }}
									onPress={() => openExternalTerms()}
								>
									<Text className="text-meta text-accent">
										{t("mobile.places.terms")}
									</Text>
								</Pressable>
							</View>
							{model.dataProviders.length > 0 ? (
								<View className="flex-row flex-wrap gap-x-3">
									{model.dataProviders.map((provider, idx) =>
										provider.uri !== null && isSafeProviderUri(provider.uri) ? (
											<Pressable
												key={provider.uri ?? provider.name}
												testID={placesControlId(
													CONTROL.placesProviderLink,
													String(idx),
												)}
												accessibilityRole="link"
												accessibilityLabel={provider.name}
												style={{
													minHeight: TOUCH_FLOOR,
													justifyContent: "center",
												}}
												onPress={() => {
													if (isSafeProviderUri(provider.uri)) {
														void Linking.openURL(provider.uri as string);
													}
												}}
											>
												<Text className="text-meta text-accent">
													{provider.name}
												</Text>
											</Pressable>
										) : (
											<Text
												key={provider.uri ?? provider.name}
												className="self-center py-2 text-meta text-ink-muted"
											>
												{provider.name}
											</Text>
										),
									)}
								</View>
							) : null}
						</View>
					</View>

					{/* Cost & accuracy note stay plain and OUTSIDE the Google container. */}
					{model.costText !== null ||
					model.isNetworkApprox ||
					model.accuracyNote !== null ? (
						<View className="gap-0.5">
							{model.costText !== null ? (
								<Text className="text-meta text-ink-muted">
									{t("mobile.places.cost", { cost: model.costText })}
								</Text>
							) : null}
							{model.isNetworkApprox ? (
								<Text className="text-meta text-ink-muted">
									{t("mobile.places.accuracy_network_approx")}
								</Text>
							) : model.accuracyNote !== null ? (
								<Text className="text-meta text-ink-muted">
									{model.accuracyNote}
								</Text>
							) : null}
						</View>
					) : null}

					{model.warnings.length > 0 ? (
						<View
							testID={SURFACE.placesWarning}
							className="gap-1 rounded-sm bg-sunken px-2 py-1.5"
						>
							{model.warnings.map((w) => (
								<Text key={w} className="text-meta text-warning">
									{w}
								</Text>
							))}
						</View>
					) : null}

					<PlaceRows
						places={model.results}
						isNetworkApprox={model.isNetworkApprox}
					/>
					{model.routes.length > 0 ? <RouteRows routes={model.routes} /> : null}
					{model.modesFailed.map((m, idx) => (
						<Text
							key={m.mode ?? m.modeKey}
							className="text-meta text-ink-muted"
						>
							{t("mobile.places.mode_unavailable", {
								mode:
									m.modeKey === "other" && m.mode !== null
										? m.mode
										: t(modeKeyLabel(m.modeKey)),
							})}
						</Text>
					))}
				</>
			) : null}
			{testID ? <View testID={testID} /> : null}
		</View>
	);
};

function openExternalTerms(): void {
	void Linking.openURL(MAPS_TERMS_URL);
}

const modeKeyLabel = (
	key: "drive" | "walk" | "bicycle" | "transit" | "other",
) => {
	switch (key) {
		case "drive":
			return "mobile.places.mode.drive" as const;
		case "walk":
			return "mobile.places.mode.walk" as const;
		case "bicycle":
			return "mobile.places.mode.bicycle" as const;
		case "transit":
			return "mobile.places.mode.transit" as const;
		default:
			return "mobile.places.mode.other" as const;
	}
};

function phaseLabel(phase: string | null): string {
	switch (phase) {
		case "waiting_consent":
			return t("mobile.places.banner_consent");
		case "awaiting_os_permission":
			return t("mobile.places.phase_awaiting_permission");
		case "querying_places":
			return t("mobile.places.phase_querying");
		case "capturing_gps":
		case "capturing":
			return t("mobile.places.banner_capturing");
		default:
			return t("mobile.places.banner_capturing");
	}
}
