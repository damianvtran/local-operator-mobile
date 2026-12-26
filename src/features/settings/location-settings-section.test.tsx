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
vi.mock("@/ui/components/segmented", () => ({
	Segmented: (props: {
		value: string;
		onChange: (next: string) => void;
		options: Array<{ value: string; label: string; testID: string }>;
	}) => {
		for (const opt of props.options) {
			host.buttons.push({
				testID: opt.testID,
				label: opt.label,
				disabled: false,
				onPress: () => props.onChange(opt.value),
			});
		}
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
			"X-Lop-Device-Key": "device-key-test-value",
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
		let revoked = false;
		const locationConsent = vi.fn(async () =>
			revoked ? summary({ devices: [] }) : summary(),
		);
		const revokeLocationConsent = vi.fn(async () => {
			revoked = true;
			return summary({ devices: [] });
		});
		const updateLocationConsent = vi.fn(async () => summary());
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
		const mark = host.texts.length;
		await act(async () => revoke?.onPress?.());
		await flush();
		const after = host.texts.slice(mark);
		expect(revokeLocationConsent).toHaveBeenCalledTimes(1);
		expect(revokeLocationConsent).toHaveBeenCalledWith(
			expect.objectContaining({
				allDevices: false,
				blockAll: false,
				headers: expect.objectContaining({
					"X-Lop-Device": "install-this",
					"X-Lop-Device-Key": "device-key-test-value",
				}),
			}),
		);
		expect(after).toContain(t("mobile.places.settings.revoked_done"));
		expect(after).not.toContain(t("mobile.places.settings.not_remembered"));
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
						revokeLocationConsent: vi.fn(async () => summary()),
						updateLocationConsent: vi.fn(async () => summary()),
					}}
				/>,
			),
		);
		await flush();
		expect(host.texts).toContain(t("mobile.places.settings.not_remembered"));
	});

	it("network_approx switch and precision buttons call POST /api/location-consent; OS settings link opens", async () => {
		const locationConsent = vi.fn(async () => summary());
		const updateLocationConsent = vi.fn(async () => summary());
		await act(async () =>
			root.render(
				<LocationSettingsSection
					endpoints={{
						locationConsent,
						revokeLocationConsent: vi.fn(async () => summary()),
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
		await act(async () =>
			latestBtn(CONTROL.locationSettingsOsSettings)?.onPress?.(),
		);
		expect(host.openSettings).toHaveBeenCalled();
	});
});

describe("Settings C1/S-2/C3/D3 honest state & error handling", () => {
	const deniedSummary = () =>
		summary({
			privacy_location_access: "deny",
			location_access_setting: "deny",
			devices: [{ device_id: "install-this", scopes: [], revoked_at: 12345 }],
		} as Partial<LocationConsentSummary>);

	it("C1: privacy.location_access='deny' renders blocked copy, never not_remembered/remembered", async () => {
		const locationConsent = vi.fn(async () => deniedSummary());
		await act(async () =>
			root.render(
				<LocationSettingsSection
					endpoints={{
						locationConsent,
						revokeLocationConsent: vi.fn(async () => deniedSummary()),
						updateLocationConsent: vi.fn(async () => deniedSummary()),
					}}
				/>,
			),
		);
		await flush();
		expect(host.texts).toContain(t("mobile.places.settings.blocked"));
		expect(host.texts).not.toContain(
			t("mobile.places.settings.not_remembered"),
		);
		expect(host.texts).not.toContain(t("mobile.places.settings.remembered"));
	});

	it("S-2: Block location requests sends block_all:true and Allow requests lifts deny via all_devices:true, block_all:false", async () => {
		let current: LocationConsentSummary = summary();
		const locationConsent = vi.fn(async () => current);
		const revokeLocationConsent = vi.fn(
			async (opts?: { blockAll?: boolean; allDevices?: boolean }) => {
				if (opts?.blockAll === true) current = deniedSummary();
				else if (opts?.allDevices === true && opts?.blockAll === false)
					current = summary({ devices: [] });
				return current;
			},
		);
		const updateLocationConsent = vi.fn(async () => current);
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
		const blockBtn = latestBtn(CONTROL.locationSettingsBlockRequests);
		expect(blockBtn).toBeDefined();
		await act(async () => blockBtn?.onPress?.());
		await flush();
		expect(revokeLocationConsent).toHaveBeenLastCalledWith(
			expect.objectContaining({ allDevices: true, blockAll: true }),
		);

		const allowBtn = latestBtn(CONTROL.locationSettingsAllowRequests);
		expect(allowBtn).toBeDefined();
		await act(async () => allowBtn?.onPress?.());
		await flush();
		expect(revokeLocationConsent).toHaveBeenLastCalledWith(
			expect.objectContaining({ allDevices: true, blockAll: false }),
		);
	});

	it("D3/C3: failed GET never claims not_remembered and offers Retry; failed mutation shows change_failed not load_failed", async () => {
		let shouldFailGet = true;
		const locationConsent = vi.fn(async () => {
			if (shouldFailGet) throw new Error("network down");
			return summary({ devices: [] });
		});
		const updateLocationConsent = vi.fn(async () => {
			throw new Error("write failed");
		});
		const revokeLocationConsent = vi.fn(async () => summary());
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
		expect(host.texts).toContain(t("mobile.places.settings.load_failed"));
		expect(host.texts).not.toContain(
			t("mobile.places.settings.not_remembered"),
		);
		expect(latestBtn(CONTROL.locationSettingsRevoke)?.disabled).toBe(true);

		shouldFailGet = false;
		const mark1 = host.texts.length;
		await act(async () =>
			latestBtn(CONTROL.locationSettingsRetry)?.onPress?.(),
		);
		await flush();
		expect(host.texts.slice(mark1)).not.toContain(
			t("mobile.places.settings.load_failed"),
		);
		expect(host.texts.slice(mark1)).toContain(
			t("mobile.places.settings.not_remembered"),
		);

		const mark2 = host.texts.length;
		await act(async () =>
			latestBtn(CONTROL.locationSettingsPrecisionPrecise)?.onPress?.(),
		);
		await flush();
		expect(host.texts.slice(mark2)).toContain(
			t("mobile.places.settings.change_failed"),
		);
		expect(host.texts.slice(mark2)).not.toContain(
			t("mobile.places.settings.load_failed"),
		);
	});

	it("C3: failed Revoke shows revoke_failed and never revoked_done", async () => {
		const locationConsent = vi.fn(async () => summary());
		const revokeLocationConsent = vi.fn(async () => {
			throw new Error("revoke failed");
		});
		const updateLocationConsent = vi.fn(async () => summary());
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
		await act(async () =>
			latestBtn(CONTROL.locationSettingsRevoke)?.onPress?.(),
		);
		await flush();
		expect(host.texts).toContain(t("mobile.places.settings.revoke_failed"));
		expect(host.texts).not.toContain(t("mobile.places.settings.revoked_done"));
	});
});
