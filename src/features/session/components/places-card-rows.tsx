import { Linking, Text, View } from "react-native";
import { type NoParamKey, t } from "@/i18n";
import { CONTROL } from "@/ui/a11y";
import { Button } from "@/ui/components";
import {
	isSafeGoogleMapsUrl,
	type PlaceRowModel,
	type RouteRowModel,
	type TravelModeKey,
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

/** Shared row layout for live results AND locally refreshed stub rows. */
export const PlaceRows = ({
	places,
}: {
	places: readonly PlaceRowModel[];
	entryId?: string;
}) => (
	<View className="gap-2">
		{places.map((place) => {
			const selectorKey = place.placeId ?? place.id ?? "place";
			const reactKey = place.mapsUri ?? place.directionsUrl ?? selectorKey;
			return (
				<View
					key={reactKey}
					className="gap-1.5 rounded-md border border-hairline bg-surface p-2.5"
				>
					{place.name !== null ? (
						<Text className="text-body-sm font-semibold text-ink">
							{place.name}
						</Text>
					) : null}
					{place.rating !== null ? (
						<Text className="text-meta text-ink-muted">
							{place.reviewCount !== null
								? t("mobile.places.rating_summary", {
										rating: place.rating.toFixed(1),
										count: place.reviewCount,
									})
								: t("mobile.places.rating_star", {
										rating: place.rating.toFixed(1),
									})}
						</Text>
					) : null}
					{place.priceLevel !== null || place.openNow !== null ? (
						<View className="flex-row flex-wrap items-center gap-2">
							{place.priceLevel !== null ? (
								<Text className="text-meta text-ink-muted">
									{place.priceLevel}
								</Text>
							) : null}
							{place.openNow !== null ? (
								<View
									className={
										place.openNow
											? "self-start rounded-sm border border-success-border bg-success-wash px-2"
											: "self-start rounded-sm border border-hairline bg-sunken px-2"
									}
								>
									<Text
										className={
											place.openNow
												? "text-meta text-success"
												: "text-meta text-ink-muted"
										}
									>
										{place.openNow
											? t("mobile.places.open_now")
											: t("mobile.places.closed")}
									</Text>
								</View>
							) : null}
						</View>
					) : null}
					{place.shortAddress !== null || place.address !== null ? (
						<Text className="text-body-sm text-ink-muted">
							{place.shortAddress ?? place.address}
						</Text>
					) : null}
					{place.travel !== null ? (
						<View className="flex-row flex-wrap items-center gap-2">
							<View className="self-start rounded-sm bg-sunken px-2 py-0.5">
								<Text className="text-meta text-ink">
									{t("mobile.places.mode_duration", {
										mode: t(
											MODE_LABEL_KEYS[travelModeKeyOf(place.travel.mode)],
										),
										duration: place.travel.durationHuman,
									})}
								</Text>
							</View>
						</View>
					) : place.straightLineLabel !== null ? (
						<Text className="text-meta text-ink-muted">
							{place.straightLineLabel}
						</Text>
					) : null}
					{place.directionsUrl !== null || place.mapsUri !== null ? (
						<View className="flex-row flex-wrap gap-2 pt-1">
							{place.directionsUrl !== null ? (
								<Button
									testID={placesControlId(
										CONTROL.placesDirections,
										selectorKey,
									)}
									label={t("mobile.places.directions")}
									variant="outline"
									size="md"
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
									size="md"
									onPress={() => openGoogleMapsLink(place.mapsUri)}
								/>
							) : null}
						</View>
					) : null}
				</View>
			);
		})}
	</View>
);

function travelModeKeyOf(mode: string | null): TravelModeKey {
	switch (mode) {
		case "DRIVE":
			return "drive";
		case "WALK":
			return "walk";
		case "BICYCLE":
			return "bicycle";
		case "TRANSIT":
			return "transit";
		default:
			return "other";
	}
}

export const RouteRows = ({ routes }: { routes: readonly RouteRowModel[] }) => (
	<View className="gap-2">
		{routes.map((route, index) => (
			<View
				key={`${route.mode ?? "mode"}-${route.durationHuman ?? ""}-${route.distanceLabel ?? ""}`}
				className="gap-1 rounded-md border border-hairline bg-sunken p-2.5"
			>
				<View className="flex-row flex-wrap items-center gap-2">
					<Text className="text-body-sm font-semibold text-ink">
						{t(MODE_LABEL_KEYS[route.modeKey])}
					</Text>
					{route.durationHuman !== null ? (
						<Text className="text-body-sm text-ink">{route.durationHuman}</Text>
					) : null}
					{route.liveTraffic ? (
						<Text className="text-meta text-ink-muted">
							{t("mobile.places.live_traffic")}
						</Text>
					) : null}
					{route.distanceLabel !== null ? (
						<Text className="text-meta text-ink-muted">
							{route.distanceLabel}
						</Text>
					) : null}
				</View>
				{route.staticDurationHuman !== null ? (
					<Text className="text-meta text-ink-muted">
						{t("mobile.places.non_traffic", {
							duration: route.staticDurationHuman,
						})}
					</Text>
				) : null}
				{route.directionsUrl !== null ? (
					<View className="pt-1">
						<Button
							testID={placesControlId(
								CONTROL.placesDirections,
								`route-${route.mode ?? "route"}-${index}`,
							)}
							label={t("mobile.places.directions")}
							variant="outline"
							size="md"
							onPress={() => openGoogleMapsLink(route.directionsUrl)}
						/>
					</View>
				) : null}
			</View>
		))}
	</View>
);
