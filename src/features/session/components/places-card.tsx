import { useState } from "react";
import { Linking, Text, View } from "react-native";
import type { TranscriptEntry, TranscriptEntryDetails } from "@/contracts";
import { useConnection } from "@/features/auth/connection-provider";
import { sendLocationCancel } from "@/features/operator-pairing/location";
import { t } from "@/i18n";
import type { RelayEndpoints } from "@/relay";
import { CONTROL, SURFACE } from "@/ui/a11y";
import { useTheme } from "@/ui/appearance";
import { Button } from "@/ui/components";
import {
	GOOGLE_MAPS_BRAND,
	isSafeProviderUri,
	MAPS_TERMS_URL,
	type PlaceRowModel,
	placesCardModel,
	placesFromDetailsResponse,
	stubRefreshPlan,
	travelModeKey,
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

const MODE_KEYS = {
	drive: "mobile.places.mode.drive",
	walk: "mobile.places.mode.walk",
	bicycle: "mobile.places.mode.bicycle",
	transit: "mobile.places.mode.transit",
	other: "mobile.places.mode.other",
} as const;

/**
 * Google Maps places card (`ToolResult.details.kind === "places_card"`).
 *
 * Brand & attribution invariants (P3 / Google Maps terms):
 * - `Google Maps` literal is a hardcoded constant, NEVER passed to `t()`,
 *   `numberOfLines={1}`, 14sp, `#5E5E5E` on light side / `#FFFFFF` on dark side.
 * - Map image renders UNCROPPED through `TranscriptImage` (`expo-image` `contain`
 *   + existing authenticated `loadAttachments` loader) — never `cover`.
 * - Cost and `accuracy_note` (IP network estimate) sit OUTSIDE the Google
 *   attribution container in the app's own metadata footer.
 * - Warnings (`WALK` beta warning verbatim) render unconditionally — never
 *   hidden behind a disclosure.
 * - Stub Refresh updates LOCAL component state only via `POST /api/maps/details`.
 * - Never wired to TTS (`tts_safe` is always false in Phase 1).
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

	// Stub refresh state is strictly local to this card instance.
	const [refreshed, setRefreshed] = useState<PlaceRowModel[] | null>(null);
	const [refreshing, setRefreshing] = useState(false);
	const [refreshFailed, setRefreshFailed] = useState(false);

	const onRefreshStub = () => {
		if (refreshing || endpoints === null) return;
		const plan = stubRefreshPlan(model.placeIds);
		if (plan.ids.length === 0) return;
		setRefreshing(true);
		setRefreshFailed(false);
		void (async () => {
			try {
				// Sequential bounded fetch of ≤3 place_ids keeps concurrency <= 1 (< 3)
				// and avoids burst spend on an old historical card.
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
				// Non-destructive inline card-local failure: historical stub stays intact.
				setRefreshFailed(true);
			} finally {
				setRefreshing(false);
			}
		})();
	};

	const onCancelPending = () => {
		if (model.requestId === null) return;
		if (endpoints !== null) {
			void sendLocationCancel({
				endpoints,
				sessionId,
				requestId: model.requestId,
			}).catch(() => undefined);
		}
	};

	const brandColor = isDark ? "#FFFFFF" : "#5E5E5E";
	const stubPlan = stubRefreshPlan(model.placeIds);
	const isError = model.state === "error";

	return (
		<View className="w-full gap-2 py-2" testID={testID}>
			{entry.details_lazy === true && lazyDetails === null ? (
				<View className="gap-1">
					<Button
						testID={CONTROL.placesLazyExpand}
						label={t("mobile.places.show_card")}
						variant="outline"
						size="md"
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

			{/* Live pending progress — no coordinates, no cost. */}
			{!awaitingLazy && model.state === "pending" ? (
				<View className="flex-row flex-wrap items-center justify-between gap-2 rounded-md border border-accent-border bg-accent-wash px-3 py-2">
					<Text className="min-w-0 flex-1 text-body-sm text-ink">
						{model.phase !== null
							? phaseLabel(model.phase)
							: model.targetLabel !== null
								? t("mobile.places.pending_for", {
										target: model.targetLabel,
									})
								: t("mobile.places.banner_capturing")}
					</Text>
					{model.requestId !== null && endpoints !== null ? (
						<Button
							testID={CONTROL.placesCancelPending}
							label={t("mobile.places.cancel")}
							variant="quiet"
							size="md"
							onPress={onCancelPending}
						/>
					) : null}
				</View>
			) : null}

			{/* Error / non-card summary: verbatim `message` + retry hint, NEVER cost. */}
			{!awaitingLazy && isError ? (
				<View className="gap-1 rounded-md border border-hairline bg-sunken px-3 py-2">
					{model.message !== null ? (
						<Text className="text-body-sm text-ink">{model.message}</Text>
					) : null}
					<Text className="text-meta text-ink-muted">
						{t("mobile.places.retry_hint")}
					</Text>
				</View>
			) : null}

			{/* Stub card: honest historical state — no names, addresses or prices invented. */}
			{!awaitingLazy && model.cardStub ? (
				<View className="gap-2 rounded-md border border-hairline bg-surface p-2.5">
					<Text
						testID={SURFACE.placesStubNotice}
						className="text-body-sm text-ink-muted"
					>
						{t("mobile.places.stub_notice")}
					</Text>
					<Text className="text-meta text-ink-muted">
						{t("mobile.places.place_count", { count: model.placeCount })}
					</Text>
					{refreshed !== null ? (
						<PlaceRows places={refreshed} entryId={entry.id} />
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
							size="md"
							loading={refreshing}
							disabled={refreshing || endpoints === null}
							onPress={onRefreshStub}
						/>
					) : null}
				</View>
			) : null}

			{/* Live results & routes. */}
			{!awaitingLazy &&
			!model.cardStub &&
			!isError &&
			model.state !== "pending" ? (
				<View className="gap-2">
					{model.state === "empty" ||
					(model.results.length === 0 &&
						model.routes.length === 0 &&
						model.state === "ready") ? (
						<Text className="text-body-sm text-ink-muted">
							{t("mobile.places.empty")}
						</Text>
					) : null}
					{model.results.length > 0 ? (
						<PlaceRows places={model.results} entryId={entry.id} />
					) : null}
					{model.routes.length > 0 ? <RouteRows routes={model.routes} /> : null}
					{model.modesFailed.length > 0 ? (
						<View className="gap-0.5">
							{model.modesFailed.map((m) => (
								<Text
									key={`${m.modeKey}-${m.mode ?? ""}`}
									className="text-meta text-ink-muted"
								>
									{t("mobile.places.mode_unavailable", {
										mode: t(MODE_KEYS[travelModeKey(m.mode)]),
									})}
								</Text>
							))}
						</View>
					) : null}
				</View>
			) : null}

			{/* Verbatim warnings — always visible, never collapsed. */}
			{!awaitingLazy && model.warnings.length > 0 ? (
				<View
					testID={SURFACE.placesWarning}
					className="gap-1 rounded-md border border-warning-border bg-warning-wash px-3 py-2"
				>
					{model.warnings.map((warning) => (
						<Text key={warning} className="text-body-sm text-warning">
							{warning}
						</Text>
					))}
				</View>
			) : null}

			{/* Uncropped map image via existing authenticated attachment loader. */}
			{!awaitingLazy &&
			!model.cardStub &&
			!isError &&
			model.firstImageIndex !== null &&
			loadImage !== undefined ? (
				<TranscriptImage
					entryId={entry.id}
					index={model.firstImageIndex}
					mimeType="image/png"
					load={loadImage}
					testID={placesControlId(SURFACE.placesCard, `map-${entry.id}`)}
				/>
			) : null}

			{/* Google attribution container: ONLY Google brand & third-party provider
			    attributions belong inside. */}
			{!awaitingLazy && !isError ? (
				<View
					testID={SURFACE.placesCard}
					className="gap-1.5 rounded-md border border-hairline bg-surface px-3 py-2"
				>
					<View className="flex-row flex-wrap items-center justify-between gap-2">
						<Text
							numberOfLines={1}
							accessibilityLabel={GOOGLE_MAPS_BRAND}
							style={{ fontSize: 14, color: brandColor }}
						>
							{GOOGLE_MAPS_BRAND}
						</Text>
						<Button
							testID={CONTROL.placesTerms}
							label={t("mobile.places.terms")}
							variant="quiet"
							size="md"
							onPress={() => {
								if (isSafeProviderUri(MAPS_TERMS_URL))
									void Linking.openURL(MAPS_TERMS_URL);
							}}
						/>
					</View>
					{model.dataProviders.length > 0 ? (
						<View className="flex-row flex-wrap items-center gap-x-3 gap-y-1">
							{model.dataProviders.map((provider, idx) =>
								provider.uri !== null ? (
									<Text
										key={`${provider.name}-${provider.uri ?? "unlinked"}`}
										className="text-meta text-accent"
										onPress={() => {
											if (isSafeProviderUri(provider.uri))
												void Linking.openURL(provider.uri);
										}}
										accessibilityRole="link"
										testID={placesControlId(
											CONTROL.placesProviderLink,
											String(idx),
										)}
									>
										{provider.name}
									</Text>
								) : (
									<Text
										key={`${provider.name}-${provider.uri ?? "unlinked"}`}
										className="text-meta text-ink-muted"
									>
										{provider.name}
									</Text>
								),
							)}
						</View>
					) : null}
				</View>
			) : null}

			{/* App metadata footer OUTSIDE Google container: billed cost + IP accuracy note. */}
			{!awaitingLazy &&
			(model.costText !== null || model.accuracyNote !== null) ? (
				<View className="gap-0.5 px-1">
					{model.costText !== null ? (
						<Text className="text-meta text-ink-muted">
							{t("mobile.places.cost", { cost: model.costText })}
						</Text>
					) : null}
					{model.accuracyNote !== null ? (
						<Text className="text-meta text-ink-muted">
							{model.accuracyNote}
						</Text>
					) : null}
				</View>
			) : null}
		</View>
	);
};

function phaseLabel(phase: string): string {
	switch (phase) {
		case "waiting_consent":
			return t("mobile.places.banner_consent");
		case "querying_places":
			return t("mobile.places.phase_querying");
		default:
			return t("mobile.places.banner_capturing");
	}
}
