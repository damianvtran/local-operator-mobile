import { act, type PropsWithChildren, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type DomShim, installDomShim } from "@/testing/dom-shim";
import { CONTROL } from "@/ui/a11y";
import { OwnTunnelSettings } from "./own-tunnel-settings";

const host = vi.hoisted(() => ({
	presses: new Map<string, () => void>(),
	removeCustomRoute: vi.fn<() => Promise<void>>(),
}));
vi.mock("@/features/auth/connection-provider", () => ({
	useConnection: () => ({
		savedTunnel: { baseUrl: "https://example.invalid:37395", password: null },
		removeCustomRoute: host.removeCustomRoute,
	}),
	useLocaleFrame: () => null,
}));
vi.mock("@/features/auth/tunnel-test", () => ({ runTunnelTest: vi.fn() }));
vi.mock("@/lib/haptics", () => ({ haptic: vi.fn() }));
vi.mock("@/ui/appearance", () => ({ useTokenColor: () => "transparent" }));
vi.mock("@/ui/elevation", () => ({ useShadow: () => ({}) }));
vi.mock("@/ui/text-scale-provider", () => ({ useTextScale: () => ({}) }));
vi.mock("react-native-safe-area-context", () => ({
	useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock("uniwind", () => ({
	ScopedVariables: ({ children }: PropsWithChildren) => children,
}));
vi.mock("react-native", () => {
	type Press = { testID: string; onPress: () => void };
	const container = ({ children }: PropsWithChildren) => children;
	return {
		Platform: { OS: "android" },
		useWindowDimensions: () => ({ width: 360, height: 800 }),
		View: container,
		Text: container,
		ScrollView: container,
		Modal: (props: PropsWithChildren<{ visible: boolean }>) =>
			props.visible ? props.children : null,
		// Keep the real Button and Dialog. Only currently mounted controls can
		// be pressed, so a stale handler cannot pass for a visible confirmation.
		Pressable: ({ testID, onPress }: Press) => {
			useEffect(() => {
				host.presses.set(testID, onPress);
				return () => void host.presses.delete(testID);
			}, [testID, onPress]);
			return null;
		},
	};
});

const press = async (id: string) => {
	const handler = host.presses.get(id);
	if (!handler) throw new Error(`Missing button ${id}`);
	await act(async () => handler());
};

let dom: DomShim;
let root: ReturnType<typeof createRoot>;
beforeEach(async () => {
	host.removeCustomRoute.mockReset();
	dom = installDomShim();
	root = createRoot(dom.container as Element);
	await act(async () => root.render(<OwnTunnelSettings />));
	expect(host.presses.has(CONTROL.dialogConfirm)).toBe(false);
	await press(CONTROL.settingsTunnelRemove);
	expect(host.presses.has(CONTROL.dialogConfirm)).toBe(true);
	expect(host.removeCustomRoute).not.toHaveBeenCalled();
});
afterEach(async () => {
	await act(async () => root.unmount());
	dom.dispose();
});

it("keeps the confirmation open until tunnel removal succeeds", async () => {
	const removal = Promise.withResolvers<void>();
	host.removeCustomRoute.mockReturnValueOnce(removal.promise);
	await press(CONTROL.dialogConfirm);
	expect(host.removeCustomRoute).toHaveBeenCalledTimes(1);
	expect(host.presses.has(CONTROL.dialogConfirm)).toBe(true);
	await act(async () => removal.resolve());
	expect(host.presses.has(CONTROL.dialogConfirm)).toBe(false);
});

it("dismisses the confirmation on Cancel without removing the tunnel", async () => {
	await press(CONTROL.dialogCancel);
	expect(host.presses.has(CONTROL.dialogConfirm)).toBe(false);
	expect(host.removeCustomRoute).not.toHaveBeenCalled();
});
