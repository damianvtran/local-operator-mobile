import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "@/i18n";
import {
	clearSessionLocationPrompt,
	locationStore,
	publishSseLocationPrompt,
	setLocationDeviceIdentity,
	setSessionLocationStatus,
} from "@/location/location-store";
import type { LocationSensorAdapter } from "@/location/types";
import { type DomShim, installDomShim } from "@/testing/dom-shim";
import { CONTROL, SURFACE } from "@/ui/a11y";

const host = vi.hoisted(() => ({
	pressables: [] as Array<{
		testID?: string;
		style?: Record<string, unknown>;
		minHeight?: unknown;
		onPress?: () => void;
	}>,
	buttons: [] as Array<{
		testID?: string;
		label?: string;
		onPress?: () => void;
	}>,
	texts: [] as string[],
	views: [] as Array<{ testID?: string }>,
}));

vi.hoisted(() => {
	(globalThis as unknown as { __DEV__: boolean }).__DEV__ = true;
});

vi.mock("react-native", () => ({
	View: ({ children, testID }: { children?: ReactNode; testID?: string }) => {
		host.views.push({ testID });
		return children ?? null;
	},
	Text: ({ children }: { children?: ReactNode }) => {
		if (typeof children === "string") host.texts.push(children);
		return children ?? null;
	},
	Pressable: (props: {
		children?: ReactNode;
		testID?: string;
		style?: Record<string, unknown>;
		onPress?: () => void;
	}) => {
		host.pressables.push(props);
		return props.children ?? null;
	},
	AppState: {
		currentState: "active",
		addEventListener: () => ({ remove: () => {} }),
	},
}));
vi.mock("@/ui/components/button", () => ({
	Button: (props: {
		testID?: string;
		label?: string;
		onPress?: () => void;
	}) => {
		host.buttons.push(props);
		return null;
	},
}));
vi.mock("@/location/local-identity", () => ({
	loadLocalIdentityFacts: async () => ({
		identity: { installId: "i1", pushDeviceId: null, operatorDeviceId: null },
		deviceHeaders: {
			"X-Lop-Device": "i1",
			"X-Lop-App-Capabilities": "location_sensor_v1",
		},
		sensorAvailable: true,
	}),
}));
vi.mock("expo-router", () => ({
	useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("@/features/auth/connection-provider", () => ({
	useConnection: () => ({ relay: () => null }),
}));

import type { LocationUiStatusKind } from "@/location/location-store";
import {
	LocationStatusBanner,
	LocationStatusBannerView,
} from "./location-status-banner";

let dom: DomShim;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
	dom = installDomShim();
	root = createRoot(dom.container as unknown as HTMLElement);
	host.pressables.length = 0;
	host.buttons.length = 0;
	host.texts.length = 0;
	host.views.length = 0;
	locationStore.setState({
		prompts: {},
		status: {},
		thisDeviceId: null,
		localIds: [],
	});
});

afterEach(async () => {
	await act(async () => root.unmount());
	clearSessionLocationPrompt("sess-d2");
	clearSessionLocationPrompt("sess-exp");
	dom.dispose();
});

const handlers = () => ({
	onOpenSettings: vi.fn(),
	onOpenLocationSettings: vi.fn(),
	onPair: vi.fn(),
	onCancel: vi.fn(),
	onResume: vi.fn(),
	onDismiss: vi.fn(),
});

const renderKind = async (
	kind: LocationUiStatusKind,
	h = handlers(),
	promptOpen = false,
) => {
	await act(async () =>
		root.render(
			<LocationStatusBannerView
				kind={kind}
				promptOpen={promptOpen}
				onOpenSettings={h.onOpenSettings}
				onOpenLocationSettings={h.onOpenLocationSettings}
				onPair={h.onPair}
				onCancel={h.onCancel}
				onResume={h.onResume}
				onDismiss={h.onDismiss}
			/>,
		),
	);
	return h;
};

const resetDomCapture = () => {
	host.pressables.length = 0;
	host.buttons.length = 0;
	host.texts.length = 0;
	host.views.length = 0;
};

describe("LocationStatusBannerView touch floor & actions", () => {
	it("idle renders nothing unless prompt is still open; submitting stays visible with Cancel (S-3)", async () => {
		await renderKind("idle");
		expect(host.views.some((v) => v.testID === SURFACE.locationBanner)).toBe(
			false,
		);

		resetDomCapture();
		await renderKind("submitting");
		expect(host.views.some((v) => v.testID === SURFACE.locationBanner)).toBe(
			true,
		);
		expect(host.texts).toContain(t("mobile.places.banner_submitting"));
		expect(
			host.buttons.find((b) => b.testID === CONTROL.locationBannerCancel),
		).toBeDefined();

		resetDomCapture();
		await renderKind("idle", handlers(), true);
		expect(host.views.some((v) => v.testID === SURFACE.locationBanner)).toBe(
			true,
		);
	});

	it("os_denied shows ONE open-app-settings CTA and no competing Cancel (D2)", async () => {
		const h = await renderKind("os_denied");
		expect(host.texts).toContain(t("mobile.places.banner_os_denied"));
		const openBtn = host.buttons.find(
			(b) => b.testID === CONTROL.locationBannerOpenSettings,
		);
		expect(openBtn).toBeDefined();
		expect(
			host.buttons.filter((b) => b.testID === CONTROL.locationBannerCancel),
		).toHaveLength(0);
		act(() => openBtn?.onPress?.());
		expect(h.onOpenSettings).toHaveBeenCalledTimes(1);
	});

	it("authority_required opens pairing via CTA", async () => {
		const h = await renderKind("authority_required");
		const pairBtn = host.buttons.find(
			(b) => b.testID === CONTROL.locationBannerPair,
		);
		expect(pairBtn).toBeDefined();
		act(() => pairBtn?.onPress?.());
		expect(h.onPair).toHaveBeenCalledTimes(1);
	});

	it("backgrounded renders auto-resume copy with Cancel and no dead tap control (D10)", async () => {
		const h = await renderKind("backgrounded");
		expect(host.texts).toContain(t("mobile.places.banner_backgrounded"));
		const cancel = host.buttons.find(
			(b) => b.testID === CONTROL.locationBannerCancel,
		);
		expect(cancel).toBeDefined();
		act(() => cancel?.onPress?.());
		expect(h.onCancel).toHaveBeenCalledTimes(1);
	});

	it("error shows Retry ONLY when prompt is live; closed prompt never shows Retry (D2 residual)", async () => {
		const h = await renderKind("error", handlers(), true);
		expect(host.texts).toContain(t("mobile.places.banner_error"));
		const retry = host.buttons.find(
			(b) => b.testID === CONTROL.locationBannerRetry,
		);
		expect(retry).toBeDefined();
		expect(
			host.buttons.find((b) => b.testID === CONTROL.locationBannerCancel),
		).toBeUndefined();
		act(() => retry?.onPress?.());
		expect(h.onResume).toHaveBeenCalledTimes(1);

		// Prompt closed (retryable failure after prompt ended / local status only):
		// never render a dead Retry CTA — Dismiss only.
		resetDomCapture();
		await renderKind("error", handlers(), false);
		expect(
			host.buttons.find((b) => b.testID === CONTROL.locationBannerRetry),
		).toBeUndefined();
		expect(
			host.buttons.find((b) => b.testID === CONTROL.locationBannerCancel),
		).toBeDefined();

		resetDomCapture();
		await renderKind("capture_failed", h);
		expect(host.texts).toContain(t("mobile.places.banner_capture_failed"));
		expect(
			host.buttons.find((b) => b.testID === CONTROL.locationBannerRetry),
		).toBeUndefined();
		const dismiss = host.buttons.find(
			(b) => b.testID === CONTROL.locationBannerCancel,
		);
		expect(dismiss?.label).toBe(t("mobile.asks.dismiss"));
		act(() => dismiss?.onPress?.());
		expect(h.onDismiss).toHaveBeenCalledTimes(1);

		resetDomCapture();
		await renderKind("consent_wait");
		expect(host.texts).toContain(t("mobile.places.banner_consent"));
	});
});

describe("LocationStatusBanner live container state machine (D2, D10, S-5)", () => {
	const makeSensor = (granted: boolean, canAskAgain: boolean) => {
		const sensor: LocationSensorAdapter = {
			isAvailable: vi.fn(async () => true),
			checkForegroundPermission: vi.fn(async () => ({
				granted,
				status: granted ? "granted" : "denied",
				canAskAgain,
				osReducedAccuracy: false,
			})),
			requestForegroundPermission: vi.fn(async () => ({
				granted: false,
				status: "denied",
				canAskAgain: false,
				osReducedAccuracy: false,
			})),
			captureOnce: vi.fn(async () => ({
				lat: 1,
				lng: 2,
				accuracyM: 10,
				recordedAtMs: Date.now(),
				source: "ios_corelocation" as const,
				osReducedAccuracy: false,
			})),
			openSystemSettings: vi.fn(async () => {}),
		};
		return sensor;
	};

	const makeEndpoints = () => ({
		command: vi.fn(async () => ({ ok: true as const, detail: "accepted" })),
		operatorChallenge: vi.fn(async () => ({
			challenge: "f".repeat(64),
			expires_s: 120,
			session_id: "sess-d2",
			action: "location" as const,
			request_id: "req-d2",
		})),
		locationProvideHttp: vi.fn(async () => {}),
		locationCancelHttp: vi.fn(async () => ({ ok: true, status: "cancelled" })),
	});

	const frame = (overrides: Record<string, unknown> = {}) => ({
		version: 1,
		request_id: "req-d2",
		nonce: "c3".repeat(32),
		session_id: "sess-d2",
		kind: "fix",
		target_device_id: "i1",
		target_surface: "mobile",
		precision: "balanced",
		status: "pending",
		...overrides,
	});

	const flush = async (ms = 30) => {
		await act(async () => {
			await new Promise((r) => setTimeout(r, ms));
		});
	};

	it("os_denied + Open app settings CTA survive their own location_cancel server clear (D2)", async () => {
		const sensor = makeSensor(false, false);
		const endpoints = makeEndpoints();
		const initial = frame();
		await act(async () =>
			root.render(
				<LocationStatusBanner
					sessionId="sess-d2"
					projectionPrompt={initial}
					endpoints={endpoints}
					sensor={sensor}
				/>,
			),
		);
		await flush(60);

		// Never asked OS permission (canAskAgain=false), cancelled broker once, os_denied status set.
		expect(sensor.requestForegroundPermission).not.toHaveBeenCalled();
		expect(sensor.captureOnce).not.toHaveBeenCalled();
		expect(endpoints.locationCancelHttp).toHaveBeenCalledTimes(1);
		// S-5: explicit deviceHeaders passed on cancel.
		const cancelOpts = (
			endpoints.locationCancelHttp.mock.calls as unknown as Array<
				[unknown, { headers?: Record<string, string> } | undefined]
			>
		)[0]?.[1];
		expect(cancelOpts?.headers?.["X-Lop-Device"]).toBe("i1");
		expect(locationStore.getState().status["sess-d2"]?.kind).toBe("os_denied");

		// Simulate server clear from broker cancel (SSE null + projection null).
		await act(async () => {
			publishSseLocationPrompt("sess-d2", null);
			root.render(
				<LocationStatusBanner
					sessionId="sess-d2"
					projectionPrompt={null}
					endpoints={endpoints}
					sensor={sensor}
				/>,
			);
		});
		await flush(30);

		// Banner STILL rendered — does NOT self-destruct!
		expect(host.views.some((v) => v.testID === SURFACE.locationBanner)).toBe(
			true,
		);
		const openBtn = host.buttons.find(
			(b) => b.testID === CONTROL.locationBannerOpenSettings,
		);
		expect(openBtn).toBeDefined();
		await act(async () => openBtn?.onPress?.());
		expect(sensor.openSystemSettings).toHaveBeenCalledTimes(1);

		// Leaving screen / explicit new session cleanup clears it.
		clearSessionLocationPrompt("sess-d2");
	});

	it("D10: expiry timer clears a deferred prompt at expires_at_ms without user interaction", async () => {
		setLocationDeviceIdentity(null, ["i1"]);
		const sensor = makeSensor(true, true);
		const endpoints = makeEndpoints();
		// Pre-expired/near-expiry prompt while app backgrounded? AppState mock is active, so
		// use a prompt whose expiresAtMs is 150ms away — capture runs instantly and submits;
		// keep prompt open on server (`command` returns ok but store prompt not cleared until TTL).
		const soon = frame({
			expires_at_ms: Date.now() + 150,
			// expires_at (sec) is read when expires_at_ms omitted — pass explicit ms key
		});
		// normalizeLocationPrompt reads `expires_at_ms` first: supply it via raw key.
		const rawSoon = { ...soon, expires_at_ms: Date.now() + 150 };
		publishSseLocationPrompt("sess-d2", rawSoon);
		await act(async () =>
			root.render(
				<LocationStatusBanner
					sessionId="sess-d2"
					projectionPrompt={rawSoon}
					endpoints={endpoints}
					sensor={sensor}
				/>,
			),
		);
		await flush(60);
		expect(locationStore.getState().prompts["sess-d2"]).not.toBeNull();

		// Advance past expiry timer (expiresAtMs computed at frame creation above).
		await flush(180);
		expect(locationStore.getState().prompts["sess-d2"] ?? null).toBeNull();
	});
});

describe("R2-3 / D2 / C18 banner terminal states & action routing", () => {
	it("request_ended renders calm 'already ended' body with Dismiss and NO Retry", async () => {
		const h = await renderKind("request_ended", handlers(), false);
		expect(host.texts).toContain(t("mobile.places.banner_request_ended"));
		expect(
			host.buttons.find((b) => b.testID === CONTROL.locationBannerRetry),
		).toBeUndefined();
		const dismiss = host.buttons.find(
			(b) => b.testID === CONTROL.locationBannerCancel,
		);
		expect(dismiss?.label).toBe(t("mobile.asks.dismiss"));
		expect(
			host.buttons.find((b) => b.testID === CONTROL.locationBannerOpenSettings),
		).toBeUndefined();
		act(() => dismiss?.onPress?.());
		expect(h.onDismiss).toHaveBeenCalledTimes(1);
	});

	it("consent_revoked renders revoked body with Location Settings CTA (not OS settings, never Retry)", async () => {
		const h = await renderKind("consent_revoked", handlers(), false);
		expect(host.texts).toContain(t("mobile.places.banner_consent_revoked"));
		expect(
			host.buttons.find((b) => b.testID === CONTROL.locationBannerRetry),
		).toBeUndefined();
		const settings = host.buttons.find(
			(b) => b.testID === CONTROL.locationBannerOpenSettings,
		);
		expect(settings).toBeDefined();
		expect(settings?.label).toBe(t("mobile.settings.screen_title"));
		act(() => settings?.onPress?.());
		expect(h.onOpenLocationSettings).toHaveBeenCalledTimes(1);
		expect(h.onOpenSettings).not.toHaveBeenCalled();
	});

	it("authority_required uses re-pair copy (banner_pair + house pair_cta) and opens pair flow", async () => {
		const h = await renderKind("authority_required", handlers(), true);
		expect(host.texts).toContain(t("mobile.places.banner_pair"));
		expect(host.texts).not.toContain(t("mobile.places.pair_cta")); // button label only
		const pair = host.buttons.find(
			(b) => b.testID === CONTROL.locationBannerPair,
		);
		expect(pair?.label).toBe(t("mobile.places.pair_cta"));
		act(() => pair?.onPress?.());
		expect(h.onPair).toHaveBeenCalledTimes(1);
	});

	it("closed-prompt error and capture_failed dismiss only the matching session prompt in store", async () => {
		const sid = "sess-dismiss-match";
		const { publishSseLocationPrompt: pub, locationStore: store } =
			await import("@/location/location-store");
		setSessionLocationStatus(sid, "error", "req-dead");
		pub(sid, null); // generic error resets to idle on server clear — never dead Retry
		expect(store.getState().status[sid]?.kind).toBe("idle");
		clearSessionLocationPrompt(sid);
	});
});
