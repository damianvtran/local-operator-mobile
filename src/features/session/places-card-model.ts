/**
 * Pure view-model for `places` tool cards (P3 `ToolResult.details` contract).
 * Zero React / React Native imports so every omission, brand, cost and URL rule
 * is unit-testable in Node.
 */

export const GOOGLE_MAPS_BRAND = "Google Maps";

/** Canonical WALK beta sentence (reference/test constant — NEVER synthesised on
 *  cards; only strings present in `details.warnings` are rendered). */
export const WALK_BETA_WARNING =
	"Walking routes are in beta and may miss clear sidewalks or pedestrian paths.";

export const MAPS_TERMS_URL = "https://maps.google.com/help/terms_maps/";

export type TravelModeKey = "drive" | "walk" | "bicycle" | "transit" | "other";

export function travelModeKey(mode: string | null | undefined): TravelModeKey {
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

/** Strict allowlist for `Linking.openURL` on Google links: `https:` and exact or
 *  dot-suffixed `google.com` (never `evilgoogle.com`) or `maps.app.goo.gl`. */
export function isSafeGoogleMapsUrl(value: unknown): value is string {
	if (typeof value !== "string" || value.length === 0 || value.length > 2048)
		return false;
	try {
		const url = new URL(value);
		if (url.protocol !== "https:") return false;
		if (url.username !== "" || url.password !== "") return false;
		const host = url.hostname.toLowerCase();
		return (
			host === "google.com" ||
			host.endsWith(".google.com") ||
			host === "maps.app.goo.gl"
		);
	} catch {
		return false;
	}
}

/** Third-party `data_providers` attribution links: `https:` only, no userinfo. */
export function isSafeProviderUri(value: unknown): value is string {
	if (typeof value !== "string" || value.length === 0 || value.length > 2048)
		return false;
	try {
		const url = new URL(value);
		return url.protocol === "https:" && !url.username && !url.password;
	} catch {
		return false;
	}
}

function nonEmptyString(value: unknown): string | null {
	return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
	return value !== null && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

/** `"$0.032"` / `"$0.037"` / `"$0.0325"` — up to 4 decimals, trailing zeros trimmed. */
const TRAILING_ZEROS_RE = /0+$/;
const TRAILING_DOT_RE = /\.$/;

export function formatCostUsd(amount: number): string {
	if (!Number.isFinite(amount) || amount < 0) return "";
	const trimmed = amount
		.toFixed(4)
		.replace(TRAILING_ZEROS_RE, "")
		.replace(TRAILING_DOT_RE, "");
	return `$${trimmed.length > 0 ? trimmed : "0"}`;
}

/** Map Google `PRICE_LEVEL_*` enums (or pass `$` glyphs) to locale-safe tokens:
 *  `"FREE"` is localized by `PlaceRows` via `mobile.places.price_free`; `$` glyphs are
 *  locale-invariant symbols. Unknown/UNSPECIFIED enums NEVER render raw (m2). */
export function normalizePriceLevel(value: unknown): string | null {
	const raw = nonEmptyString(value);
	if (raw === null) return null;
	switch (raw) {
		case "PRICE_LEVEL_FREE":
			return "FREE";
		case "PRICE_LEVEL_INEXPENSIVE":
			return "$";
		case "PRICE_LEVEL_MODERATE":
			return "$$";
		case "PRICE_LEVEL_EXPENSIVE":
			return "$$$";
		case "PRICE_LEVEL_VERY_EXPENSIVE":
			return "$$$$";
		default:
			return /^\${1,4}$/.test(raw) || raw === "FREE" ? raw : null;
	}
}

/** Locale-aware numeric distance with NBSP before unit (`0,65\u00a0km` in fr). */
export function formatDistanceText(meters: number, locale: string): string {
	if (!Number.isFinite(meters) || meters < 0) return "";
	if (meters < 1000) {
		return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(Math.round(meters))}\u00a0m`;
	}
	const km = Number((meters / 1000).toFixed(2));
	return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(km)}\u00a0km`;
}

function parseDistanceMeters(
	distanceLabel: string | null,
	distanceMeters: number | null,
): number | null {
	if (
		distanceMeters !== null &&
		Number.isFinite(distanceMeters) &&
		distanceMeters >= 0
	) {
		return distanceMeters;
	}
	if (distanceLabel !== null) {
		const m = /^\s*(\d+(?:\.\d+)?)\s*(km|m)\b/i.exec(distanceLabel);
		if (m !== null && m[1] !== undefined) {
			const n = Number(m[1]);
			if (Number.isFinite(n) && n >= 0)
				return m[2]?.toLowerCase() === "km" ? n * 1000 : n;
		}
	}
	return null;
}

function localizedTextField(value: unknown): string | null {
	if (typeof value === "string") return nonEmptyString(value);
	const obj = asRecord(value);
	return obj ? nonEmptyString(obj.text) : null;
}

function shortAddressFrom(
	address: string | null,
	explicitShort: unknown,
	shortFormatted: unknown,
): string | null {
	const explicit =
		nonEmptyString(explicitShort) ?? nonEmptyString(shortFormatted);
	if (explicit !== null) return explicit;
	if (address === null) return null;
	const parts = address
		.split(",")
		.map((p) => p.trim())
		.filter(Boolean);
	if (parts.length >= 2) return `${parts[0]}, ${parts[1]}`;
	return address.slice(0, 100);
}

/** Keyless canonical URLs from `place_id` (mirrors `present.py` `clean_maps_url` /
 *  `directions_url_for_place` safe char allowlist, max 128 chars). */
function safePlaceIdChars(placeId: string): string {
	return placeId.replace(/[^A-Za-z0-9_:-]/g, "").slice(0, 128);
}

function keylessMapsUrl(placeId: string | null): string | null {
	if (placeId === null) return null;
	const safeId = safePlaceIdChars(placeId);
	return safeId.length > 0
		? `https://www.google.com/maps/search/?api=1&query_place_id=${safeId}`
		: null;
}

function keylessDirectionsUrl(placeId: string | null): string | null {
	if (placeId === null) return null;
	const safeId = safePlaceIdChars(placeId);
	return safeId.length > 0
		? `https://www.google.com/maps/dir/?api=1&destination_place_id=${safeId}&dir_action=navigate`
		: null;
}

export interface PlaceRowModel {
	id: string | null;
	placeId: string | null;
	name: string | null;
	rating: number | null;
	reviewCount: number | null;
	priceLevel: string | null;
	openNow: boolean | null;
	shortAddress: string | null;
	address: string | null;
	travel: {
		mode: string | null;
		durationHuman: string;
		traffic: boolean;
	} | null;
	/** Numeric straight-line meters (null when hidden for IP-centroid origin or
	 *  travel row); localized label is built with `t()` in `PlaceRows` (C6/D8). */
	straightLineMeters: number | null;
	directionsUrl: string | null;
	mapsUri: string | null;
}

function parsePlaceRow(
	raw: unknown,
	isNetworkApprox: boolean,
	options?: { keylessFallback?: boolean },
): PlaceRowModel | null {
	const r = asRecord(raw);
	if (r === null) return null;
	const placeId = nonEmptyString(r.place_id) ?? nonEmptyString(r.id);
	const rating =
		typeof r.rating === "number" && Number.isFinite(r.rating) ? r.rating : null;
	const reviewCount =
		typeof r.review_count === "number" && Number.isFinite(r.review_count)
			? r.review_count
			: typeof r.userRatingCount === "number" &&
					Number.isFinite(r.userRatingCount)
				? r.userRatingCount
				: typeof r.user_ratings_total === "number" &&
						Number.isFinite(r.user_ratings_total)
					? r.user_ratings_total
					: null;
	const priceLevel = normalizePriceLevel(r.price_level);
	const opening =
		asRecord(r.currentOpeningHours) ?? asRecord(r.regularOpeningHours);
	const openNow =
		typeof r.open_now === "boolean"
			? r.open_now
			: opening !== null && typeof opening.openNow === "boolean"
				? opening.openNow
				: null;
	const travelObj = asRecord(r.travel);
	const travelDuration =
		travelObj !== null ? nonEmptyString(travelObj.duration_human) : null;
	const travel =
		travelObj !== null && travelDuration !== null
			? {
					mode: nonEmptyString(travelObj.mode),
					durationHuman: travelDuration,
					traffic: travelObj.traffic === true,
				}
			: null;
	const rawDist = r.straight_line_distance_meters ?? r.distance_meters;
	const distanceMeters =
		typeof rawDist === "number" && Number.isFinite(rawDist) ? rawDist : null;
	const address =
		nonEmptyString(r.address) ??
		nonEmptyString(r.formatted_address) ??
		nonEmptyString(r.formattedAddress);
	const directMaps = isSafeGoogleMapsUrl(r.maps_uri)
		? r.maps_uri
		: isSafeGoogleMapsUrl(r.googleMapsUri)
			? r.googleMapsUri
			: null;
	const directDirections = isSafeGoogleMapsUrl(r.maps_directions_url)
		? r.maps_directions_url
		: null;
	return {
		id: nonEmptyString(r.id) ?? placeId,
		placeId,
		name: localizedTextField(r.name) ?? localizedTextField(r.displayName),
		rating,
		reviewCount,
		priceLevel,
		openNow,
		shortAddress: shortAddressFrom(
			address,
			r.short_address,
			r.shortFormattedAddress,
		),
		address,
		travel,
		// IP-centroid origins NEVER show a personal "distance from you".
		straightLineMeters:
			isNetworkApprox || travel !== null
				? null
				: parseDistanceMeters(nonEmptyString(r.distance_label), distanceMeters),
		// Only synthesize keyless URLs on stub-refresh details (M4); card rows keep
		// strict allowlist semantics so explicit unsafe URLs never become links.
		directionsUrl:
			directDirections ??
			(options?.keylessFallback ? keylessDirectionsUrl(placeId) : null),
		mapsUri:
			directMaps ?? (options?.keylessFallback ? keylessMapsUrl(placeId) : null),
	};
}

export interface RouteRowModel {
	mode: string | null;
	modeKey: TravelModeKey;
	durationHuman: string | null;
	durationSeconds: number | null;
	liveTraffic: boolean;
	/** Static seconds when present and different from traffic ETA; formatted via
	 *  ICU plural catalogue keys in `RouteRows` (C6/D8), never hardcoded `min`/`h`. */
	staticDurationSeconds: number | null;
	distanceLabel: string | null;
	directionsUrl: string | null;
}

function parseRouteRow(raw: unknown): RouteRowModel | null {
	const r = asRecord(raw);
	if (r === null) return null;
	const mode = nonEmptyString(r.mode);
	const durSec =
		typeof r.duration_seconds === "number" ? r.duration_seconds : null;
	const staticSec =
		typeof r.duration_seconds_static === "number"
			? r.duration_seconds_static
			: null;
	const showStatic = staticSec !== null && staticSec !== durSec;
	const km = typeof r.distance_km === "number" ? r.distance_km : null;
	const mi = typeof r.distance_mi === "number" ? r.distance_mi : null;
	const distanceLabel =
		km !== null
			? `${Number(km.toFixed(2))}\u00a0km`
			: mi !== null
				? `${Number(mi.toFixed(2))}\u00a0mi`
				: null;
	return {
		mode,
		modeKey: travelModeKey(mode),
		durationHuman: nonEmptyString(r.duration_human),
		durationSeconds: durSec !== null && Number.isFinite(durSec) ? durSec : null,
		liveTraffic: r.traffic === true && mode === "DRIVE",
		staticDurationSeconds: showStatic && staticSec !== null ? staticSec : null,
		distanceLabel,
		directionsUrl: isSafeGoogleMapsUrl(r.maps_directions_url)
			? r.maps_directions_url
			: null,
	};
}

export type PlacesCardState =
	| "ready"
	| "pending"
	| "empty"
	| "error"
	| "stub"
	| "unknown";

export interface PlacesCardModel {
	state: PlacesCardState;
	action: string | null;
	results: PlaceRowModel[];
	routes: RouteRowModel[];
	modesFailed: { mode: string | null; modeKey: TravelModeKey }[];
	warnings: string[];
	originKind: string | null;
	isNetworkApprox: boolean;
	accuracyNote: string | null;
	targetLabel: string | null;
	requestId: string | null;
	phase: string | null;
	message: string | null;
	status: string | null;
	retryable: boolean | null;
	mapImageAspect: { w: number; h: number };
	firstImageIndex: number | null;
	cardStub: boolean;
	placeIds: string[];
	placeCount: number;
	/** Formatted `$0.032` — ALWAYS null on error cards. */
	costText: string | null;
	attribution: string;
	dataProviders: { name: string; uri: string | null }[];
}

function readProgressPhase(d: Record<string, unknown>): string | null {
	const direct = asRecord(d.location_progress);
	if (direct) return nonEmptyString(direct.phase);
	let partial = d.partial;
	if (typeof partial === "string") {
		try {
			partial = JSON.parse(partial);
		} catch {
			partial = null;
		}
	}
	const partialObj = asRecord(partial);
	const lp = partialObj ? asRecord(partialObj.location_progress) : null;
	return lp ? nonEmptyString(lp.phase) : null;
}

export function isPlacesCardDetails(details: unknown): boolean {
	const d = asRecord(details);
	if (d === null) return false;
	if (d.kind === "places_card" || d.kind === "places") return true;
	if (d.card_stub === true) return true;
	return (
		typeof d.state === "string" &&
		["ready", "pending", "empty", "error", "stub"].includes(d.state)
	);
}

export interface PlacesCardEntryLike {
	id?: string;
	tool_name?: string;
	tool_state?: string;
	error?: string;
	details?: unknown;
	images?: readonly { index: number; mime_type?: string }[];
	details_lazy?: boolean;
}

export function shouldRenderPlacesCard(entry: PlacesCardEntryLike): boolean {
	if (entry.tool_name !== "places") return false;
	// Lazy-stripped cards arrive with `details_lazy: true` and stripped details;
	// PlacesCard fetches them on demand via loadEntryDetails.
	if (entry.details_lazy === true) return true;
	return isPlacesCardDetails(entry.details);
}

export function placesCardModel(entry: PlacesCardEntryLike): PlacesCardModel {
	const d = asRecord(entry.details) ?? {};
	const originKind = nonEmptyString(d.origin_kind);
	const isNetworkApprox =
		originKind === "network_approx" ||
		d.location_origin === "approximate_network";
	const rawResults = Array.isArray(d.results) ? d.results : [];
	const results = rawResults
		.map((r) => parsePlaceRow(r, isNetworkApprox))
		.filter((r): r is PlaceRowModel => r !== null);
	const routes = (Array.isArray(d.routes) ? d.routes : [])
		.map(parseRouteRow)
		.filter((r): r is RouteRowModel => r !== null);
	const modesFailed = (Array.isArray(d.modes_failed) ? d.modes_failed : [])
		.map((m) => {
			// present.py:361 allows `modes_failed` items that are `str` or `dict` (m5).
			const mode =
				typeof m === "string"
					? nonEmptyString(m)
					: nonEmptyString(asRecord(m)?.mode);
			return { mode, modeKey: travelModeKey(mode) };
		})
		.filter((m) => m.mode !== null || m.modeKey !== "other");

	const rawState = nonEmptyString(d.state);
	const state: PlacesCardState =
		rawState === "ready" ||
		rawState === "pending" ||
		rawState === "empty" ||
		rawState === "error" ||
		rawState === "stub"
			? rawState
			: results.length > 0 || routes.length > 0
				? "ready"
				: "unknown";

	const cardStub = d.card_stub === true || state === "stub";
	const placeIds = Array.isArray(d.place_ids)
		? d.place_ids.filter(
				(id): id is string => typeof id === "string" && id.length > 0,
			)
		: [];
	const mapImage = asRecord(d.map_image);
	const images = Array.isArray(entry.images) ? entry.images : [];
	const firstImageIndex =
		images.length > 0 && typeof images[0]?.index === "number"
			? images[0].index
			: null;

	const costObj = asRecord(d.cost);
	const rawCost =
		typeof d.cost_usd === "number"
			? d.cost_usd
			: costObj && typeof costObj.amount_usd === "number"
				? costObj.amount_usd
				: null;
	const costText =
		state === "error" || rawCost === null ? null : formatCostUsd(rawCost);

	const dataProviders = (
		Array.isArray(d.data_providers) ? d.data_providers : []
	)
		.map((p) => {
			const obj = asRecord(p);
			if (obj === null) return null;
			const name = nonEmptyString(obj.name);
			if (name === null) return null;
			return {
				name,
				uri: isSafeProviderUri(obj.uri) ? obj.uri : null,
			};
		})
		.filter((p): p is { name: string; uri: string | null } => p !== null);

	return {
		state,
		action: nonEmptyString(d.action),
		results: cardStub ? [] : results,
		routes,
		modesFailed,
		warnings: Array.isArray(d.warnings)
			? d.warnings.filter(
					(w): w is string => typeof w === "string" && w.length > 0,
				)
			: [],
		originKind,
		isNetworkApprox,
		accuracyNote: nonEmptyString(d.accuracy_note),
		targetLabel: nonEmptyString(d.target_label),
		requestId: nonEmptyString(d.request_id),
		phase: readProgressPhase(d),
		message:
			nonEmptyString(d.message) ??
			(state === "error" ? nonEmptyString(entry.error ?? null) : null),
		status: nonEmptyString(d.status),
		retryable: typeof d.retryable === "boolean" ? d.retryable : null,
		mapImageAspect: {
			w:
				mapImage !== null &&
				typeof mapImage.aspect_w === "number" &&
				mapImage.aspect_w > 0
					? mapImage.aspect_w
					: 960,
			h:
				mapImage !== null &&
				typeof mapImage.aspect_h === "number" &&
				mapImage.aspect_h > 0
					? mapImage.aspect_h
					: 520,
		},
		firstImageIndex,
		cardStub,
		placeIds,
		placeCount: placeIds.length,
		costText,
		attribution: GOOGLE_MAPS_BRAND,
		dataProviders,
	};
}

/** Place details per Google `pro` SKU ($0.017 each); refresh up to 3 `place_ids`. */
export const STUB_REFRESH_DETAIL_USD = 0.017;
export const STUB_REFRESH_MAX_PLACES = 3;

export function stubRefreshPlan(placeIds: readonly string[]): {
	ids: string[];
	estimateText: string;
} {
	const ids = placeIds.slice(0, STUB_REFRESH_MAX_PLACES);
	const raw = STUB_REFRESH_DETAIL_USD * Math.max(1, ids.length);
	return {
		ids,
		estimateText: `$${raw.toFixed(3)}`,
	};
}

/** Parses upstream `/v1/maps/places/details` JSON from daemon `/api/maps/details`.
 *  `http_api.py:proxy_maps_details` returns the RAW upstream dict verbatim (no
 *  `present.py` normalization), so we normalize both `present.py` snake_case and
 *  raw Google/upstream shapes (`place_id`/`id`, `name`/`name.text`/`displayName.text`,
 *  `formatted_address`/`formattedAddress`, `maps_uri`/`googleMapsUri`,
 *  `review_count`/`userRatingCount`, `open_now`/`currentOpeningHours.openNow`) and
 *  derive keyless Maps/directions fallbacks from `place_id` (M4). Stub refresh is a
 *  user-triggered detail view, so `isNetworkApprox=false` applies (distances are
 *  only shown if upstream supplies them, never synthesized here). */
/** Statuses that never earn `retry_hint` regardless of `details.retryable` (C13):
 *  daemon `_declined_payload` / `cancelled` / `os_permission_denied` / capability
 *  and network-area errors are non-retryable by definition. */
const PLACES_NEVER_RETRY_STATUSES: ReadonlySet<string> = new Set([
	"location_declined",
	"cancelled",
	"location_cancelled",
	"os_permission_denied",
	"device_capability_unavailable",
	"network_area_unavailable",
]);

/** Fallback retryable statuses when `details.retryable` is absent (today's LOP
 *  `present.py` `build_places_details` omits `retryable` from `details` — putting
 *  it only in model-facing `content` text, which C13 proved on `tool.py:250-272`). */
const PLACES_FALLBACK_RETRYABLE_STATUSES: ReadonlySet<string> = new Set([
	"location_unavailable",
	"location_expired",
	"rate_limited",
	"timeout",
]);

export function placesErrorRetryAllowed(
	status: string | null,
	retryable: boolean | null,
): boolean {
	if (status !== null && PLACES_NEVER_RETRY_STATUSES.has(status)) return false;
	if (retryable !== null) return retryable === true;
	return status !== null && PLACES_FALLBACK_RETRYABLE_STATUSES.has(status);
}

export function placesFromDetailsResponse(
	json: Record<string, unknown>,
): PlaceRowModel[] {
	if (Array.isArray(json.results)) {
		return json.results
			.map((r) => parsePlaceRow(r, false, { keylessFallback: true }))
			.filter((r): r is PlaceRowModel => r !== null);
	}
	const place = asRecord(json.place) ?? asRecord(json.result) ?? json;
	const row = parsePlaceRow(place, false, { keylessFallback: true });
	return row !== null && (row.name !== null || row.placeId !== null)
		? [row]
		: [];
}
