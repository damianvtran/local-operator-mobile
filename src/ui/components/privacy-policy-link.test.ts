import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { GestureResponderEvent, PressableProps } from "react-native";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CONTROL } from "@/ui/a11y";
import { PrivacyPolicyLink } from "@/ui/components/privacy-policy-link";

const { openBrowserAsync, showToast, event } = vi.hoisted(() => ({
	openBrowserAsync: vi.fn(),
	showToast: vi.fn(),
	event: { press: undefined as PressableProps["onPress"] },
}));
vi.mock("expo-web-browser", () => ({ openBrowserAsync }));
vi.mock("@/state/ui-store", () => ({
	useUiStore: (select: (store: { showToast: typeof showToast }) => unknown) =>
		select({ showToast }),
}));
vi.mock("react-native", async (importOriginal) => {
	const native = await importOriginal<typeof import("react-native")>();
	return {
		...native,
		Pressable: (props: PressableProps) => {
			event.press = props.onPress;
			return createElement(native.Pressable, props);
		},
	};
});

beforeEach(() => {
	vi.resetAllMocks();
	event.press = undefined;
});

const render = (testID: string) =>
	renderToStaticMarkup(createElement(PrivacyPolicyLink, { testID }));
const press = () => {
	expect(event.press).toBeTypeOf("function");
	event.press?.({} as GestureResponderEvent);
};

describe("Privacy policy link", () => {
	it.each([CONTROL.welcomePrivacyPolicy, CONTROL.settingsPrivacyPolicy])(
		"opens the public store policy from the accessible %s link",
		async (testID) => {
			openBrowserAsync.mockResolvedValueOnce({ type: "dismiss" });
			const html = render(testID);
			expect(html).toContain('role="link"');
			expect(html).toContain('aria-label="Privacy policy"');
			expect(html).toContain(`data-testid="${testID}"`);
			expect(openBrowserAsync).not.toHaveBeenCalled();
			press();
			await Promise.resolve();
			expect(openBrowserAsync).toHaveBeenCalledExactlyOnceWith(
				"https://radienthq.com/privacy-policy",
			);
			expect(showToast).not.toHaveBeenCalled();
		},
	);
	it("surfaces a retry if the platform cannot open the browser", async () => {
		openBrowserAsync.mockRejectedValueOnce(new Error("no browser activity"));
		render(CONTROL.welcomePrivacyPolicy);
		press();
		await Promise.resolve();
		expect(showToast).toHaveBeenCalledExactlyOnceWith("Try again", "danger");
	});
});
