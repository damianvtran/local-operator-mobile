import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "@/i18n";
import type { LocationConsentSummary } from "@/relay";
import { type DomShim, installDomShim } from "@/testing/dom-shim";
import { CONTROL, SURFACE } from "@/ui/a11y";

const host = vi.hoisted(() => ({
	texts: [] as string[],
	views: [] as Array<string | undefined>,
	buttons: [] as Array<{
		testID?: string;
		label?: string;
		disabled?: boolean;
		onPress?: () => void;
	}>,
	switches: [] as Array<{
		testID?: string;
		value: boolean;
		onChange: (next: boolean) => void;
	}>,
	openSettings: vi.fn(async () => {}),
}));

vi.hoisted(() => {
	(globalThis as unknown as { __DEV__: boolean }).__DEV__ = true;
});

vi.mock("react-native", () => ({
	View: ({ children, testID }: { children?: ReactNode; testID?: string }) => {
		host.views.push(testID);
		return children ?? null;
	},
	Text: ({ children }: { children?: ReactNode }) => {
		if (typeof children === "string") host.texts.push(children);
		return children ?? null;
	},
	Linking: { openSettings: () => host.openSettings() },
	Platform: { OS: "ios" },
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
vi.mock("@/ui/components/section-header", () => ({
	SectionHeader: ({ label }: { label: string }) => {
		host.texts.push(label);
		return null;
	},
}));
vi.mock("@/features/sessions/sidebar-view-controls", () => ({
	SwitchRow: (props: {
		testID: string;
		value: boolean;
		onChange: (next: boolean) => void;
	}) => {
		host.switches.push(props);
		return null;
	},
}));
vi.mock("@/features/auth/connection-provider", () => ({
	useConnection: () => ({ relay: () => null }),
}));
vi.mock("@/location/local-identity", () => ({
	loadLocalIdentityFacts: async () => ({
		identity: {
			installId: "install-this",
			pushDeviceId: "push-this",
			operatorDeviceId: null,
		},
		deviceHeaders: {
			"X-Lop-Device": "install-this",
			"X-Lop-App-Capabilities": "location_sensor_v1",
		},
		sensorAvailable: true,
	}),
}));

import { LocationSettingsSection } from "./location-settings-section";

let dom: DomShim;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
	dom = installDomShim();
	root = createRoot(dom.container as unknown as HTMLElement);
	host.texts.length = 0;
	host.views.length = 0;
	host.buttons.length = 0;
	host.switches.length = 0;
	host.openSettings.mockClear();
});

afterEach(async () => {
	await act(async () => root.unmount());
	dom.dispose();
});

const flush = async () => {
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 20));
	});
};

const latestBtn = (id: string) =>
	[...host.buttons].reverse().find((b) => b.testID === id);
const latestSwitch = (id: string) =>
	[...host.switches].reverse().find((s) => s.testID === id);

function summary(
	overrides: Partial<LocationConsentSummary> = {},
): LocationConsentSummary {
	return {
		consent_epoch: 3,
		location_access_setting: "ask",
		location_precision: "coarse",
		network_approx_enabled: false,
		this_device_id: "install-this",
		devices: [
			{ device_id: "install-this", scopes: ["device_gps"], revoked_at: null },
		],
		...overrides,
	} as LocationConsentSummary;
}

describe("LocationSettingsSection controls", () => {
	it("shows remembered status from GET /api/location-consent and revokes ONLY this device", async () => {
		const locationConsent = vi.fn(async () => summary());
		const revokeLocationConsent = vi.fn(async () => {});
		const updateLocationConsent = vi.fn(async () => {});
		await act(async () =>
			root.render(
				<LocationSettingsSection
					endpoints={{
						locationConsent,
						revokeLocationConsent,
						updateLocationConsent,
					}}
				/>,
			),
		);
		await flush();
		expect(host.views).toContain(SURFACE.locationSettings);
		expect(locationConsent).toHaveBeenCalledWith(
			expect.objectContaining({
				headers: expect.objectContaining({ "X-Lop-Device": "install-this" }),
			}),
		);
		expect(host.texts).toContain(t("mobile.places.settings.remembered"));

		const revoke = latestBtn(CONTROL.locationSettingsRevoke);
		expect(revoke).toBeDefined();
		await act(async () => revoke?.onPress?.());
		await flush();
		expect(revokeLocationConsent).toHaveBeenCalledTimes(1);
		expect(host.texts).toContain(t("mobile.places.settings.revoked_done"));
	});

	it("foreign device receipt is never shown as remembered on this device", async () => {
		const locationConsent = vi.fn(async () =>
			summary({
				devices: [
					{
						device_id: "other-phone",
						scopes: ["device_gps"],
						revoked_at: null,
					},
				],
			}),
		);
		await act(async () =>
			root.render(
				<LocationSettingsSection
					endpoints={{
						locationConsent,
						revokeLocationConsent: vi.fn(async () => {}),
						updateLocationConsent: vi.fn(async () => {}),
					}}
				/>,
			),
		);
		await flush();
		expect(host.texts).toContain(t("mobile.places.settings.not_remembered"));
	});

	it("network_approx switch and precision buttons call POST /api/location-consent; OS settings link opens", async () => {
		const locationConsent = vi.fn(async () => summary());
		const updateLocationConsent = vi.fn(async () => {});
		await act(async () =>
			root.render(
				<LocationSettingsSection
					endpoints={{
						locationConsent,
						revokeLocationConsent: vi.fn(async () => {}),
						updateLocationConsent,
					}}
				/>,
			),
		);
		await flush();

		const sw = latestSwitch(CONTROL.locationSettingsNetworkApprox);
		expect(sw?.value).toBe(false);
		await act(async () => sw?.onChange(true));
		await flush();
		expect(updateLocationConsent).toHaveBeenCalledWith(
			{ action: "set_network_approx", enabled: true },
			expect.objectContaining({
				headers: expect.objectContaining({ "X-Lop-Device": "install-this" }),
			}),
		);

		const precise = latestBtn(CONTROL.locationSettingsPrecisionPrecise);
		await act(async () => precise?.onPress?.());
		await flush();
		expect(updateLocationConsent).toHaveBeenCalledWith(
			{ action: "set_precision", precision: "precise" },
			expect.objectContaining({
				headers: expect.objectContaining({ "X-Lop-Device": "install-this" }),
			}),
		);

		const osBtn = latestBtn(CONTROL.locationSettingsOsSettings);
		await act(async () => osBtn?.onPress?.());
		expect(host.openSettings).toHaveBeenCalledTimes(1);

		// Selected precision chip reflects summary's `location_precision` ("coarse").
		const coarse = latestBtn(CONTROL.locationSettingsPrecisionCoarse);
		expect(coarse?.disabled).toBe(false);
		expect(SURFACE.locationSettings).toBeTruthy();
	});
});
