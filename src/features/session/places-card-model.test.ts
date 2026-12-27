import { describe, expect, it } from "vitest";
import {
	formatCostUsd,
	formatDistanceText,
	GOOGLE_MAPS_BRAND,
	isSafeGoogleMapsUrl,
	placesCardModel,
	placesFromDetailsResponse,
	STUB_REFRESH_DETAIL_USD,
	shouldRenderPlacesCard,
	stubRefreshPlan,
	WALK_BETA_WARNING,
} from "./places-card-model";

const richDetails = () => ({
	kind: "places_card",
	version: 1,
	action: "nearby",
	state: "ready",
	status: "ok",
	origin_kind: "device_gps",
	results: [
		{
			id: "ChIJ1",
			place_id: "ChIJ1",
			name: "Cafe One",
			short_address: "123 King St W",
			address: "123 King St W, Toronto",
			rating: 4.6,
			review_count: 812,
			price_level: "$$",
			open_now: true,
			distance_meters: 650,
			distance_label: "0.65 km straight-line",
			maps_uri: "https://maps.google.com/?cid=123",
			maps_directions_url:
				"https://www.google.com/maps/dir/?api=1&destination_place_id=ChIJ1",
		},
		{
			place_id: "ChIJ2",
			name: "Walk Target",
			rating: null,
			price_level: "PRICE_LEVEL_UNSPECIFIED",
			open_now: false,
			travel: {
				mode: "WALK",
				duration_seconds: 600,
				duration_human: "10 min",
			},
			maps_uri: "https://maps.app.goo.gl/abc",
			maps_directions_url: "https://evilgoogle.com/phish",
		},
		{
			place_id: "ChIJ3",
			name: "No Meta Cafe",
			price_level: "",
			maps_uri: "javascript:alert(1)",
			maps_directions_url: "http://maps.google.com/dir",
		},
	],
	routes: [
		{
			mode: "DRIVE",
			duration_human: "7 min",
			duration_seconds: 402,
			duration_seconds_static: 473,
			distance_km: 1.5,
			distance_mi: 0.9,
			traffic: true,
			maps_directions_url: "https://www.google.com/maps/dir/?api=1",
		},
	],
	modes_failed: [{ mode: "TRANSIT", reason: "no transit coverage" }],
	warnings: [WALK_BETA_WARNING],
	cost: { amount_usd: 0.037 },
	cost_usd: 0.037,
	attribution: "Google Maps",
	data_providers: [
		{ name: "TripAdvisor", uri: "https://www.tripadvisor.com/" },
	],
	map_image: { aspect_w: 960, aspect_h: 520 },
	card_stub: false,
});

describe("places-card-model rendering & omission rules", () => {
	it("parses a rich nearby card with Google attribution and cost outside container", () => {
		const m = placesCardModel({ tool_name: "places", details: richDetails() });
		expect(m.state).toBe("ready");
		expect(m.results).toHaveLength(3);
		const first = m.results[0];
		expect(first?.name).toBe("Cafe One");
		expect(first?.rating).toBe(4.6);
		expect(first?.reviewCount).toBe(812);
		expect(first?.priceLevel).toBe("$$");
		expect(first?.openNow).toBe(true);
		expect(first?.travel).toBeNull();
		expect(first?.straightLineMeters).toBe(650);
		expect(first?.directionsUrl).toContain("https://www.google.com/maps/dir/");
		expect(m.costText).toBe("$0.037");
		expect(m.attribution).toBe(GOOGLE_MAPS_BRAND);
		expect(m.attribution).toBe("Google Maps");
		expect(m.dataProviders).toEqual([
			{ name: "TripAdvisor", uri: "https://www.tripadvisor.com/" },
		]);
	});

	it("omits null rating, empty/unspecified price_level, non-boolean open_now, bad URLs", () => {
		const m = placesCardModel({ tool_name: "places", details: richDetails() });
		const second = m.results[1];
		expect(second?.rating).toBeNull();
		expect(second?.priceLevel).toBeNull();
		expect(second?.openNow).toBe(false);
		expect(second?.travel?.durationHuman).toBe("10 min");
		expect(second?.travel?.mode).toBe("WALK");
		// travel chip present → no straight-line label competing
		expect(second?.straightLineMeters).toBeNull();
		// evilgoogle.com rejected even in details
		expect(second?.directionsUrl).toBeNull();

		const third = m.results[2];
		expect(third?.rating).toBeNull();
		expect(third?.priceLevel).toBeNull();
		expect(third?.openNow).toBeNull();
		expect(third?.mapsUri).toBeNull();
		expect(third?.directionsUrl).toBeNull();
	});

	it("renders straight-line distance never as walk/drive ETA", () => {
		const m = placesCardModel({
			tool_name: "places",
			details: {
				kind: "places_card",
				state: "ready",
				results: [
					{ place_id: "a", name: "A", distance_meters: 1200 },
					{ place_id: "b", name: "B", distance_label: "800 m" },
				],
			},
		});
		expect(m.results.map((r) => r.straightLineMeters)).toEqual([1200, 800]);
	});

	it("origin_kind network_approx omits personal distance and keeps accuracy_note outside brand block", () => {
		const m = placesCardModel({
			tool_name: "places",
			details: {
				kind: "places_card",
				state: "ready",
				origin_kind: "network_approx",
				accuracy_note:
					"Estimated from network location and may not reflect where you are.",
				results: [
					{ place_id: "a", name: "A", distance_label: "0.73 km straight-line" },
				],
			},
		});
		expect(m.isNetworkApprox).toBe(true);
		expect(m.results[0]?.straightLineMeters).toBeNull();
		expect(m.accuracyNote).toContain("network location");
	});

	it("WALK warning verbatim present only when supplied in warnings array", () => {
		const withWalk = placesCardModel({
			tool_name: "places",
			details: { ...richDetails(), warnings: [WALK_BETA_WARNING] },
		});
		expect(withWalk.warnings).toContain(
			"Walking routes are in beta and may miss clear sidewalks or pedestrian paths.",
		);
		const withoutWalk = placesCardModel({
			tool_name: "places",
			details: { ...richDetails(), warnings: [] },
		});
		expect(withoutWalk.warnings).toEqual([]);
	});

	it("URL allowlist rejects evilgoogle.com, javascript:, http: and accepts Google hosts", () => {
		expect(isSafeGoogleMapsUrl("https://evilgoogle.com/maps")).toBe(false);
		expect(isSafeGoogleMapsUrl("https://evilgoogle.com/maps")).toBe(false);
		expect(isSafeGoogleMapsUrl("https://google.com.evil.org/maps")).toBe(false);
		expect(isSafeGoogleMapsUrl("javascript:alert(1)")).toBe(false);
		expect(isSafeGoogleMapsUrl("http://maps.google.com/maps")).toBe(false);
		expect(isSafeGoogleMapsUrl("data:text/html,hi")).toBe(false);
		expect(isSafeGoogleMapsUrl("https://user:pass@google.com/maps")).toBe(
			false,
		);
		expect(isSafeGoogleMapsUrl("https://www.google.com/maps/place/x")).toBe(
			true,
		);
		expect(isSafeGoogleMapsUrl("https://maps.google.com/?cid=1")).toBe(true);
		expect(isSafeGoogleMapsUrl("https://maps.app.goo.gl/xyz")).toBe(true);
	});

	it("route rows map modes, live traffic only on DRIVE, static ETA when differs", () => {
		const m = placesCardModel({ tool_name: "places", details: richDetails() });
		const r = m.routes[0];
		expect(r?.modeKey).toBe("drive");
		expect(r?.durationHuman).toBe("7 min");
		expect(r?.liveTraffic).toBe(true);
		expect(r?.staticDurationSeconds).toBe(473);
		expect(r?.distanceLabel).toBe("1.5\u00a0km");
		expect(m.modesFailed[0]?.modeKey).toBe("transit");
	});

	it("error cards never show cost; empty cards keep billed cost; pending shows phase/target", () => {
		const err = placesCardModel({
			tool_name: "places",
			details: {
				kind: "places_card",
				state: "error",
				message: "Location sharing wasn't enabled.",
				cost_usd: 0.032,
			},
		});
		expect(err.costText).toBeNull();
		expect(err.message).toBe("Location sharing wasn't enabled.");

		const empty = placesCardModel({
			tool_name: "places",
			details: { kind: "places_card", state: "empty", cost_usd: 0.032 },
		});
		expect(empty.costText).toBe("$0.032");

		const pending = placesCardModel({
			tool_name: "places",
			details: {
				kind: "places_card",
				state: "pending",
				request_id: "req-9",
				target_label: "Test phone",
				partial: JSON.stringify({
					location_progress: {
						phase: "capturing_gps",
						target_label: "Test phone",
					},
				}),
			},
		});
		expect(pending.state).toBe("pending");
		expect(pending.phase).toBe("capturing_gps");
		expect(pending.targetLabel).toBe("Test phone");
		expect(pending.requestId).toBe("req-9");
	});

	it("card_stub strips place rows, keeps count & place_ids, caps refresh to 3 at $0.017", () => {
		const m = placesCardModel({
			tool_name: "places",
			details: {
				kind: "places_card",
				state: "stub",
				card_stub: true,
				results: [{ place_id: "p1", name: "Secret Old Cafe" }],
				place_ids: ["p1", "p2", "p3", "p4"],
			},
		});
		expect(m.cardStub).toBe(true);
		expect(m.results).toEqual([]);
		expect(m.placeCount).toBe(4);
		const plan = stubRefreshPlan(m.placeIds);
		expect(plan.ids).toEqual(["p1", "p2", "p3"]);
		expect(plan.estimateText).toBe("$0.051");
		expect(STUB_REFRESH_DETAIL_USD).toBe(0.017);
		expect(stubRefreshPlan(["only"]).estimateText).toBe("$0.017");

		const parsed = placesFromDetailsResponse({
			results: [{ place_id: "p1", name: "Refreshed One", rating: 4.5 }],
		});
		expect(parsed[0]?.name).toBe("Refreshed One");
	});

	it("formatCostUsd trims trailing zeros cleanly and shouldRenderPlacesCard gates non-cards", () => {
		expect(formatCostUsd(0.037)).toBe("$0.037");
		expect(formatCostUsd(0.0325)).toBe("$0.0325");
		expect(formatCostUsd(0)).toBe("$0");
		expect(
			shouldRenderPlacesCard({ tool_name: "places", details: richDetails() }),
		).toBe(true);
		expect(
			shouldRenderPlacesCard({
				tool_name: "places",
				details: { status: "location_declined" },
			}),
		).toBe(false);
		expect(
			shouldRenderPlacesCard({ tool_name: "bash", details: richDetails() }),
		).toBe(false);
	});
});

describe("M4 stub refresh normalization, m2 price enums, m5 modes_failed and C6 labels", () => {
	it("M4: normalizes raw Google-shaped /api/maps/details payload with keyless URL fallbacks", () => {
		const rows = placesFromDetailsResponse({
			place: {
				id: "ChIJRaw123",
				displayName: { text: "Raw Google Cafe" },
				formattedAddress: "99 Queen St W, Toronto, ON",
				googleMapsUri: "https://maps.google.com/?cid=999",
				userRatingCount: 4210,
				rating: 4.4,
				currentOpeningHours: { openNow: true },
				price_level: "PRICE_LEVEL_MODERATE",
			},
		});
		expect(rows).toHaveLength(1);
		const row = rows[0];
		expect(row?.placeId).toBe("ChIJRaw123");
		expect(row?.name).toBe("Raw Google Cafe");
		expect(row?.address).toBe("99 Queen St W, Toronto, ON");
		expect(row?.shortAddress).toBe("99 Queen St W, Toronto");
		expect(row?.mapsUri).toBe("https://maps.google.com/?cid=999");
		expect(row?.reviewCount).toBe(4210);
		expect(row?.openNow).toBe(true);
		expect(row?.priceLevel).toBe("$$");
		expect(row?.directionsUrl).toContain("destination_place_id=ChIJRaw123");

		// `place_id` + name.text only (upstream variant with no maps URLs) still gets keyless links.
		const minimal = placesFromDetailsResponse({
			results: [{ place_id: "ABC:-_9", name: { text: "Nested Name" } }],
		});
		expect(minimal[0]?.name).toBe("Nested Name");
		expect(minimal[0]?.mapsUri).toContain("query_place_id=ABC:-_9");
		expect(minimal[0]?.directionsUrl).toContain("destination_place_id=ABC:-_9");
		expect(isSafeGoogleMapsUrl(minimal[0]?.mapsUri)).toBe(true);
	});

	it("m2: normalizes PRICE_LEVEL_* enums and drops unknown enum identifiers", () => {
		const m = placesCardModel({
			tool_name: "places",
			details: {
				kind: "places_card",
				state: "ready",
				results: [
					{ place_id: "1", price_level: "PRICE_LEVEL_FREE" },
					{ place_id: "2", price_level: "PRICE_LEVEL_VERY_EXPENSIVE" },
					{ place_id: "3", price_level: "PRICE_LEVEL_SOMETHING_NEW" },
					{ place_id: "4", price_level: "PRICE_LEVEL_UNSPECIFIED" },
					{ place_id: "5", price_level: "$$$" },
				],
			},
		});
		expect(m.results.map((r) => r.priceLevel)).toEqual([
			"FREE",
			"$$$$",
			null,
			null,
			"$$$",
		]);
	});

	it("m5: keeps string entries in modes_failed", () => {
		const m = placesCardModel({
			tool_name: "places",
			details: {
				kind: "places_card",
				state: "ready",
				modes_failed: ["WALK", { mode: "TRANSIT" }],
			},
		});
		expect(m.modesFailed.map((x) => x.mode)).toEqual(["WALK", "TRANSIT"]);
		expect(m.modesFailed.map((x) => x.modeKey)).toEqual(["walk", "transit"]);
	});

	it("C6: formatDistanceText localizes decimal separator with NBSP and no English words", () => {
		expect(formatDistanceText(650, "en")).toBe("650\u00a0m");
		expect(formatDistanceText(6500, "fr")).toBe("6,5\u00a0km");
		expect(formatDistanceText(1200, "en")).toBe("1.2\u00a0km");
		expect(formatDistanceText(800, "en")).toBe("800\u00a0m");
		expect(formatDistanceText(650, "fr")).not.toMatch(/straight-line|min|hour/);
	});

	it("D7/C9: parses status and retryable from details for honest retry hints", () => {
		const m = placesCardModel({
			tool_name: "places",
			details: {
				kind: "places_card",
				state: "error",
				status: "network_area_unavailable",
				retryable: false,
				message: "Network area unavailable.",
			},
		});
		expect(m.status).toBe("network_area_unavailable");
		expect(m.retryable).toBe(false);
	});
});
