import { Linking, Text, View } from "react-native";
import { activeLocale, type NoParamKey, t } from "@/i18n";
import { CONTROL } from "@/ui/a11y";
import { Button } from "@/ui/components/button";
import {
	formatDistanceText,
	isSafeGoogleMapsUrl,
	type PlaceRowModel,
	type RouteRowModel,
	type TravelModeKey,
	travelModeKey,
} from "../places-card-model";

/** Composite testID assembled outside JSX so no literal `testID` is typed. */
export const placesControlId = (base: string, key: string): string =>
	`${base}-${key}`;

const MODE_LABEL_KEYS: Record<TravelModeKey, NoParamKey> = {
	drive: "mobile.places.mode.drive",
	walk: "mobile.places.mode.walk",
	bicycle: "mobile.places.mode.bicycle",
	transit: "mobile.places.mode.transit",
	other: "mobile.places.mode.other",
};

export function openGoogleMapsLink(url: string | null): void {
	if (isSafeGoogleMapsUrl(url)) void Linking.openURL(url);
}

/** Localized ETA from seconds using mobile.places ICU keys (never English "min"/"h"). */
export function formatDurationLabel(seconds: number | null): string | null {
	if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return null;
	const totalMin = Math.max(1, Math.round(seconds / 60));
	if (totalMin < 60)
		return t("mobile.places.duration_min", { count: totalMin });
	const hours = Math.floor(totalMin / 60);
	const rem = totalMin % 60;
	if (rem === 0) {
		// C14: exact hours use house hour unit key (localized, plural-correct in
		// all 12 locales) instead of rendering `60 min` / `120 min`.
		return t("mobile.time.short.hours", { count: hours });
	}
	return t("mobile.places.duration_h_min", {
		hours: String(hours),
		minutes: String(rem),
	});
}

const priceLabel = (priceLevel: string | null): string | null => {
	// Switch on NORMALIZED tokens from `normalizePriceLevel` (C15/m2):
	// `PRICE_LEVEL_FREE` normalizes to `"FREE"` — the previous switch matched
	// `PRICE_LEVEL_FREE` and fell through to `default: return priceLevel`, leaking
	// literal English `"FREE"` on every locale.
	switch (priceLevel) {
		case "FREE":
			return t("mobile.places.price_free");
		case "$":
		case "$$":
		case "$$$":
		case "$$$$":
			return priceLevel;
		default:
			return null;
	}
};

/** D5 topology: unboxed rows on one continuous surface separated by hairlines. */
export const PlaceRows = ({
	places,
	isNetworkApprox = false,
}: {
	places: readonly PlaceRowModel[];
	entryId?: string;
	isNetworkApprox?: boolean;
}) => {
	const locale = activeLocale();
	const ratingFmt = new Intl.NumberFormat(locale, {
		minimumFractionDigits: 1,
		maximumFractionDigits: 1,
	});
	const countFmt = new Intl.NumberFormat(locale);
	return (
		<View>
			{places.map((place, index) => {
				const selectorKey = place.placeId ?? place.id ?? `row-${index}`;
				const reactKey = `${selectorKey}-${index}`;
				const ratingText =
					place.rating !== null ? ratingFmt.format(place.rating) : null;
				const reviewsText =
					place.reviewCount !== null
						? countFmt.format(place.reviewCount)
						: null;
				const ratingA11y =
					ratingText !== null
						? reviewsText !== null
							? t("mobile.places.rating_a11y", {
									rating: ratingText,
									count: reviewsText,
								})
							: t("mobile.places.rating_a11y_no_count", {
									rating: ratingText,
								})
						: undefined;
				const priceText = priceLabel(place.priceLevel);
				const openText =
					place.openNow === true
						? t("mobile.places.open_now")
						: place.openNow === false
							? t("mobile.places.closed")
							: null;
				const metaParts = [
					ratingText !== null
						? reviewsText !== null
							? `★ ${ratingText} (${reviewsText})`
							: `★ ${ratingText}`
						: null,
					priceText,
				].filter((x): x is string => x !== null);
				const travelLabel =
					place.travel !== null
						? t("mobile.places.mode_duration", {
								mode: t(MODE_LABEL_KEYS[travelModeKey(place.travel.mode)]),
								duration:
									place.travel.durationHuman || t("mobile.places.live_traffic"),
							})
						: null;
				const distanceText =
					!isNetworkApprox && place.straightLineMeters !== null
						? t("mobile.places.straight_line_label", {
								distance: formatDistanceText(place.straightLineMeters, locale),
							})
						: null;
				return (
					<View
						key={reactKey}
						className={
							index === 0 ? "gap-1 py-3" : "gap-1 border-t border-hairline py-3"
						}
					>
						<View className="flex-row items-start gap-2">
							<Text className="pt-0.5 text-meta text-ink-muted">
								{`${index + 1}.`}
							</Text>
							<View className="min-w-0 flex-1 gap-1">
								{place.name !== null ? (
									<Text className="text-body-sm font-semibold text-ink">
										{place.name}
									</Text>
								) : null}
								{metaParts.length > 0 || openText !== null ? (
									<View className="flex-row flex-wrap items-center gap-x-2">
										{metaParts.length > 0 ? (
											<Text
												className="text-meta text-ink-muted"
												accessibilityLabel={ratingA11y}
											>
												{metaParts.join(" · ")}
											</Text>
										) : null}
										{openText !== null ? (
											<Text
												className={
													place.openNow === true
														? "text-meta text-success"
														: "text-meta text-ink-muted"
												}
											>
												{openText}
											</Text>
										) : null}
									</View>
								) : null}
								{travelLabel !== null ? (
									<Text className="text-meta text-ink-muted">
										{travelLabel}
									</Text>
								) : null}
								{distanceText !== null ? (
									<Text className="text-meta text-ink-muted">
										{distanceText}
									</Text>
								) : null}
								{place.shortAddress !== null ? (
									<Text className="text-meta text-ink-muted">
										{place.shortAddress}
									</Text>
								) : null}
							</View>
						</View>
						<View className="flex-row flex-wrap items-center gap-2">
							{place.directionsUrl !== null ? (
								<Button
									testID={placesControlId(
										CONTROL.placesDirections,
										selectorKey,
									)}
									label={t("mobile.places.directions")}
									variant="outline"
									size="sm"
									onPress={() => openGoogleMapsLink(place.directionsUrl)}
								/>
							) : null}
							{place.mapsUri !== null ? (
								<Button
									testID={placesControlId(
										CONTROL.placesViewOnMaps,
										selectorKey,
									)}
									label={t("mobile.places.view_on_maps")}
									variant="quiet"
									size="sm"
									onPress={() => openGoogleMapsLink(place.mapsUri)}
								/>
							) : null}
						</View>
					</View>
				);
			})}
		</View>
	);
};

export const RouteRows = ({ routes }: { routes: readonly RouteRowModel[] }) => (
	<View>
		{routes.map((route, index) => {
			const eta = formatDurationLabel(route.durationSeconds);
			const staticEta = formatDurationLabel(route.staticDurationSeconds);
			const durationText =
				eta ?? route.durationHuman ?? t("mobile.places.live_traffic");
			const modeText = t(MODE_LABEL_KEYS[route.modeKey]);
			return (
				<View
					key={
						route.directionsUrl ??
						`${route.mode ?? "route"}-${route.durationSeconds ?? route.durationHuman ?? "row"}`
					}
					className={
						index === 0 ? "gap-1 py-3" : "gap-1 border-t border-hairline py-3"
					}
				>
					<Text className="text-body-sm font-semibold text-ink">
						{t("mobile.places.mode_duration", {
							mode: modeText,
							duration: durationText,
						})}
					</Text>
					{staticEta !== null ? (
						<Text className="text-meta text-ink-muted">
							{t("mobile.places.non_traffic", { duration: staticEta })}
						</Text>
					) : null}
					{route.distanceLabel !== null ? (
						<Text className="text-meta text-ink-muted">
							{route.distanceLabel}
						</Text>
					) : null}
					{route.directionsUrl !== null ? (
						<View className="flex-row flex-wrap pt-1">
							<Button
								testID={placesControlId(
									CONTROL.placesDirections,
									`route-${route.mode ?? "route"}-${index}`,
								)}
								label={t("mobile.places.directions")}
								variant="outline"
								size="sm"
								onPress={() => openGoogleMapsLink(route.directionsUrl)}
							/>
						</View>
					) : null}
				</View>
			);
		})}
	</View>
);
