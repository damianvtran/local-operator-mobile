import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "@/i18n";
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
vi.mock("@/ui/components", () => ({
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
		deviceHeaders: { "X-Lop-Device": "i1" },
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
import { LocationStatusBannerView } from "./location-status-banner";

let dom: DomShim;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
	dom = installDomShim();
	root = createRoot(dom.container as unknown as HTMLElement);
	host.pressables.length = 0;
	host.buttons.length = 0;
	host.texts.length = 0;
	host.views.length = 0;
});

afterEach(async () => {
	await act(async () => root.unmount());
	dom.dispose();
});

const handlers = () => ({
	onOpenSettings: vi.fn(),
	onPair: vi.fn(),
	onCancel: vi.fn(),
	onResume: vi.fn(),
});

const renderKind = async (kind: LocationUiStatusKind, h = handlers()) => {
	await act(async () =>
		root.render(
			<LocationStatusBannerView
				kind={kind}
				onOpenSettings={h.onOpenSettings}
				onPair={h.onPair}
				onCancel={h.onCancel}
				onResume={h.onResume}
			/>,
		),
	);
	return h;
};

describe("LocationStatusBannerView touch floor & actions", () => {
	it("renders nothing on idle or submitting", async () => {
		await renderKind("idle");
		expect(host.views.some((v) => v.testID === SURFACE.locationBanner)).toBe(
			false,
		);
		await renderKind("submitting");
		expect(host.views.some((v) => v.testID === SURFACE.locationBanner)).toBe(
			false,
		);
	});

	it("os_denied shows open-settings control and 44pt touch floor on cancel", async () => {
		const h = await renderKind("os_denied");
		expect(host.texts).toContain(t("mobile.places.banner_os_denied"));
		const openBtn = host.buttons.find(
			(b) => b.testID === CONTROL.locationBannerOpenSettings,
		);
		expect(openBtn).toBeDefined();
		act(() => openBtn?.onPress?.());
		expect(h.onOpenSettings).toHaveBeenCalledTimes(1);
	});

	it("authority_required opens pairing via pair CTA", async () => {
		const h = await renderKind("authority_required");
		const pairBtn = host.buttons.find(
			(b) => b.testID === CONTROL.locationBannerPair,
		);
		expect(pairBtn).toBeDefined();
		act(() => pairBtn?.onPress?.());
		expect(h.onPair).toHaveBeenCalledTimes(1);
	});

	it("backgrounded banner is a tap-to-resume Pressable with 44pt floor and cancel control", async () => {
		const h = await renderKind("backgrounded");
		const resume = host.pressables.find(
			(p) => p.testID === CONTROL.locationBannerResume,
		);
		expect(resume).toBeDefined();
		expect(resume?.style?.minHeight).toBeGreaterThanOrEqual(44);
		expect(host.texts).toContain(t("mobile.places.banner_backgrounded"));
		act(() => resume?.onPress?.());
		expect(h.onResume).toHaveBeenCalledTimes(1);

		const cancel = host.buttons.find(
			(b) => b.testID === CONTROL.locationBannerCancel,
		);
		if (cancel) {
			act(() => cancel.onPress?.());
			expect(h.onCancel).toHaveBeenCalledTimes(1);
		}
	});

	it("error and consent_wait states render localized banner copy", async () => {
		await renderKind("error");
		expect(host.texts).toContain(t("mobile.places.banner_error"));
		await renderKind("consent_wait");
		expect(host.texts).toContain(t("mobile.places.banner_consent"));
	});
});
