import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TranscriptEntry } from "@/contracts";
import { t } from "@/i18n";
import { type DomShim, installDomShim } from "@/testing/dom-shim";
import { CONTROL, SURFACE } from "@/ui/a11y";
import { GOOGLE_MAPS_BRAND, WALK_BETA_WARNING } from "../places-card-model";

const host = vi.hoisted(() => ({
	isDark: false,
	texts: [] as Array<{
		text: string;
		scope: string;
		style?: Record<string, unknown>;
		numberOfLines?: number;
		accessibilityLabel?: string;
		onPress?: () => void;
	}>,
	buttons: [] as Array<{
		testID?: string;
		label?: string;
		disabled?: boolean;
		onPress?: () => void;
	}>,
	images: [] as Array<Record<string, unknown>>,
	openURL: vi.fn(async (_url: string) => {}),
}));

vi.hoisted(() => {
	(globalThis as unknown as { __DEV__: boolean }).__DEV__ = true;
});

vi.mock("react-native", async () => {
	const React = await import("react");
	const ScopeCtx = React.createContext("");
	const flat = (c: unknown): string => {
		if (c === null || c === undefined || typeof c === "boolean") return "";
		if (typeof c === "string" || typeof c === "number") return String(c);
		if (Array.isArray(c)) return c.map(flat).join("");
		return "";
	};
	return {
		View: ({
			children,
			testID,
			style,
		}: {
			children?: ReactNode;
			testID?: string;
			style?: Record<string, unknown>;
		}) => {
			const parent = React.useContext(ScopeCtx);
			const scope = testID ? (parent ? `${parent}>${testID}` : testID) : parent;
			void style;
			return React.createElement(ScopeCtx.Provider, { value: scope }, children);
		},
		Text: ({
			children,
			style,
			numberOfLines,
			accessibilityLabel,
			onPress,
		}: {
			children?: ReactNode;
			style?: Record<string, unknown>;
			numberOfLines?: number;
			accessibilityLabel?: string;
			onPress?: () => void;
		}) => {
			const scope = React.useContext(ScopeCtx);
			host.texts.push({
				text: flat(children),
				scope,
				...(style ? { style } : {}),
				...(numberOfLines !== undefined ? { numberOfLines } : {}),
				...(accessibilityLabel ? { accessibilityLabel } : {}),
				...(onPress ? { onPress } : {}),
			});
			return children ?? null;
		},
		Pressable: ({ children }: { children?: ReactNode }) => children ?? null,
		Linking: { openURL: (url: string) => host.openURL(url) },
		Platform: { OS: "ios" },
	};
});

vi.mock("@/ui/components", () => ({
	Button: (props: {
		testID?: string;
		label?: string;
		disabled?: boolean;
		onPress?: () => void;
	}) => {
		host.buttons.push(props);
		return null;
	},
}));
vi.mock("@/ui/components/button", () => ({
	Button: (props: {
		testID?: string;
		label?: string;
		disabled?: boolean;
		onPress?: () => void;
	}) => {
		host.buttons.push(props);
		return null;
	},
}));
vi.mock("@/ui/appearance", () => ({
	useTheme: () => ({ isDark: host.isDark }),
	useTokenColor: () => "#000000",
}));
vi.mock("@/features/auth/connection-provider", () => ({
	useConnection: () => ({ relay: () => null }),
}));
vi.mock("./transcript-image", () => ({
	TranscriptImage: (props: Record<string, unknown>) => {
		host.images.push(props);
		return null;
	},
}));

import { PlacesCard } from "./places-card";

let dom: DomShim;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
	dom = installDomShim();
	root = createRoot(dom.container as unknown as HTMLElement);
	host.isDark = false;
	host.texts.length = 0;
	host.buttons.length = 0;
	host.images.length = 0;
	host.openURL.mockClear();
});

afterEach(async () => {
	await act(async () => root.unmount());
	dom.dispose();
});

function richDetails(overrides: Record<string, unknown> = {}) {
	return {
		kind: "places_card",
		state: "ready",
		results: [
			{
				id: "p1",
				place_id: "p1",
				name: "Good Ground Coffee",
				short_address: "10 King St",
				rating: 4.5,
				review_count: 120,
				maps_uri: "https://maps.google.com/?cid=1",
				maps_directions_url:
					"https://www.google.com/maps/dir/?api=1&destination_place_id=p1",
			},
			{
				id: "evil",
				name: "Phishing Link",
				maps_uri: "https://evilgoogle.com/fake",
				maps_directions_url: "javascript:alert(1)",
			},
		],
		cost_usd: 0.037,
		accuracy_note: "Network-based approximate location",
		warnings: [WALK_BETA_WARNING],
		...overrides,
	};
}

function entryOf(
	details: Record<string, unknown>,
	extra: Record<string, unknown> = {},
) {
	return {
		id: "entry-1",
		kind: "tool",
		tool_name: "places",
		details,
		images: [{ index: 0, alt: "Map" }],
		...extra,
	} as unknown as TranscriptEntry;
}

const latestButton = (testID: string) =>
	[...host.buttons].reverse().find((b) => b.testID === testID);
const flush = async () => {
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 20));
	});
};

describe("PlacesCard mounted invariants", () => {
	it("Google Maps literal: numberOfLines 1, 14sp, #5E5E5E light / #FFFFFF dark, never cost inside attribution", async () => {
		await act(async () =>
			root.render(<PlacesCard entry={entryOf(richDetails())} />),
		);
		const brand = host.texts.find((x) => x.text === "Google Maps");
		expect(brand).toBeDefined();
		// D5: root card surface carries SURFACE.placesCard; brand also sits inside
		// the nested Google attribution container SURFACE.placesAttribution.
		expect(brand?.scope.split(">").includes(SURFACE.placesCard)).toBe(true);
		expect(brand?.scope).toContain(SURFACE.placesAttribution);
		expect(brand?.numberOfLines).toBe(1);
		expect(brand?.accessibilityLabel).toBe(GOOGLE_MAPS_BRAND);
		expect(brand?.style?.fontSize).toBe(14);
		expect(brand?.style?.color).toBe("#5E5E5E");
		// No translated string invents or alters brand casing.
		expect(host.texts.some((x) => x.text === "Google maps")).toBe(false);

		// Cost and accuracy_note sit OUTSIDE the Google attribution container.
		const cost = host.texts.find(
			(x) => x.text === t("mobile.places.cost", { cost: "$0.037" }),
		);
		expect(cost).toBeDefined();
		expect(cost?.scope.includes(SURFACE.placesAttribution)).toBe(false);
		expect(cost?.scope.split(">").includes(SURFACE.placesCard)).toBe(true);
		const accNote = host.texts.find(
			(x) =>
				x.text === "Network-based approximate location" ||
				x.text === t("mobile.places.accuracy_network_approx"),
		);
		expect(accNote?.scope.includes(SURFACE.placesAttribution)).toBe(false);
		expect(accNote?.scope.split(">").includes(SURFACE.placesCard)).toBe(true);

		// WALK warning verbatim, always visible in its warning row without pressing anything.
		const walk = host.texts.find((x) => x.text === WALK_BETA_WARNING);
		expect(walk).toBeDefined();
		expect(walk?.scope).toContain(SURFACE.placesWarning);

		// Third-party links only for safe URLs: phisher place has no View/Directions buttons.
		expect(
			host.buttons.find((b) =>
				b.testID?.startsWith(`${CONTROL.placesDirections}-`),
			),
		).toBeDefined();
		expect(
			host.buttons.some(
				(b) => b.testID?.includes("evil") || b.label?.includes("Phishing"),
			),
		).toBe(false);

		// Dark theme swaps brand ink to #FFFFFF.
		host.isDark = true;
		await act(async () =>
			root.render(<PlacesCard entry={entryOf(richDetails())} />),
		);
		const darkBrand = [...host.texts]
			.reverse()
			.find((x) => x.text === "Google Maps");
		expect(darkBrand?.style?.color).toBe("#FFFFFF");
	});

	it("opens only allowlisted Google Maps URLs and renders uncropped map through loadImage", async () => {
		const loadImage = vi.fn(async () => "data:image/png;base64,AAAA");
		await act(async () =>
			root.render(
				<PlacesCard entry={entryOf(richDetails())} loadImage={loadImage} />,
			),
		);
		const dirBtn = host.buttons.find((b) =>
			b.testID?.startsWith(`${CONTROL.placesDirections}-`),
		);
		await act(async () => dirBtn?.onPress?.());
		expect(host.openURL).toHaveBeenCalledWith(
			"https://www.google.com/maps/dir/?api=1&destination_place_id=p1",
		);
		expect(host.images).toHaveLength(1);
		expect(host.images[0]?.load).toBe(loadImage);
		expect(host.images[0]?.index).toBe(0);
	});

	it("error card hides cost and stub Refresh writes only local state via /api/maps/details", async () => {
		await act(async () =>
			root.render(
				<PlacesCard
					entry={entryOf({
						kind: "places_card",
						state: "error",
						message: "No location.",
						cost_usd: 0.03,
					})}
				/>,
			),
		);
		expect(
			host.texts.some(
				(x) => x.text === t("mobile.places.cost", { cost: "$0.03" }),
			),
		).toBe(false);
		expect(host.texts.some((x) => x.text === "No location.")).toBe(true);

		const entry = entryOf({
			kind: "places_card",
			state: "stub",
			card_stub: true,
			place_ids: ["a", "b"],
			results: [],
		});
		const mapsPlaceDetails = vi.fn(async (input: { place_id: string }) => ({
			results: [{ place_id: input.place_id, name: `Fresh ${input.place_id}` }],
		}));
		await act(async () =>
			root.render(
				<PlacesCard
					entry={entry}
					endpoints={{ mapsPlaceDetails, locationCancelHttp: vi.fn() }}
				/>,
			),
		);
		// Stub never renders old names or initial results.
		expect(host.texts.some((x) => x.text === "Fresh a")).toBe(false);
		const btn = latestButton(CONTROL.placesRefreshStub);
		expect(btn).toBeDefined();
		await act(async () => btn?.onPress?.());
		await flush();
		expect(mapsPlaceDetails).toHaveBeenCalledTimes(2);
		expect(host.texts.some((x) => x.text === "Fresh a")).toBe(true);
		expect(host.texts.some((x) => x.text === "Fresh b")).toBe(true);
		// Original transcript entry object is not mutated.
		expect((entry.details as { results: unknown[] }).results).toHaveLength(0);
	});

	it("details_lazy card expands via loadEntryDetails and then renders places", async () => {
		const loadEntryDetails = vi.fn(async () =>
			richDetails(),
		) as unknown as import("./tool-row").EntryDetailsLoader;
		await act(async () =>
			root.render(
				<PlacesCard
					entry={entryOf({}, { details_lazy: true })}
					loadEntryDetails={loadEntryDetails}
				/>,
			),
		);
		expect(host.texts.some((x) => x.text === "Good Ground Coffee")).toBe(false);
		const expand = latestButton(CONTROL.placesLazyExpand);
		expect(expand).toBeDefined();
		await act(async () => expand?.onPress?.());
		await flush();
		expect(loadEntryDetails).toHaveBeenCalledWith("entry-1");
		expect(host.texts.some((x) => x.text === "Good Ground Coffee")).toBe(true);
	});
});
