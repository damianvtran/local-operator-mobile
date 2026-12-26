import { renderToStaticMarkup } from "react-dom/server";
import type { TextProps } from "react-native";
import { expect, it, vi } from "vitest";
import { OwnTunnelSettings } from "./own-tunnel-settings";

const host = vi.hoisted(() => ({
	platform: { OS: "android" },
	baseUrl: "https://example.invalid:37395",
	addresses: [] as TextProps[],
}));
vi.mock("react-native", () => ({
	Platform: host.platform,
	View: ({ children }: { children: React.ReactNode }) => children,
	Text: (props: TextProps) => {
		if (props.children === host.baseUrl) host.addresses.push(props);
		return props.children;
	},
}));
vi.mock("@/features/auth/connection-provider", () => ({
	useConnection: () => ({
		savedTunnel: { baseUrl: host.baseUrl, password: null },
	}),
	useLocaleFrame: () => null,
}));
vi.mock("@/features/auth/tunnel-test", () => ({ runTunnelTest: vi.fn() }));
vi.mock("@/ui/components/alert", () => ({ Alert: () => null }));
vi.mock("@/ui/components/dialog", () => ({ Dialog: () => null }));
vi.mock("@/ui/components/button", () => ({ Button: () => null }));
vi.mock("@/ui/components/input", () => ({ Input: () => null }));
vi.mock("@/ui/components/section-header", () => ({
	SectionHeader: () => null,
}));

it.each(["android", "ios", "web"])(
	"saved address on %s: only Android reflows the port in an LTR block",
	(os) => {
		host.platform.OS = os;
		host.addresses.length = 0;
		expect(renderToStaticMarkup(<OwnTunnelSettings />)).toContain(host.baseUrl);
		expect(host.addresses).toHaveLength(1);
		const [address] = host.addresses;
		expect(address?.className).toContain("text-mono-sm");
		expect(address?.numberOfLines).toBe(os === "android" ? undefined : 1);
		if (os === "android") {
			expect(address?.style).toMatchObject({
				direction: "ltr",
				writingDirection: "ltr",
			});
		} else {
			expect(address?.style).toBeUndefined();
		}
	},
);
