import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { activityCounts } from "@/features/session/activity-counts";
import { CONTROL } from "@/ui/a11y";

const target = vi.hoisted(() => ({
	onPress: undefined as (() => void) | undefined,
}));
vi.mock("react-native", async () => {
	const { createElement } = await import("react");
	type Children = { children?: import("react").ReactNode; className?: string };
	return {
		Pressable: ({
			children,
			className,
			onPress,
			accessibilityLabel,
			accessibilityRole,
			testID,
			style,
		}: Children & {
			onPress: () => void;
			accessibilityLabel: string;
			accessibilityRole: string;
			testID: string;
			style: import("react").CSSProperties;
		}) => {
			target.onPress = onPress;
			return createElement(
				"button",
				{
					className,
					role: accessibilityRole,
					"aria-label": accessibilityLabel,
					"data-testid": testID,
					style,
				},
				children,
			);
		},
		View: ({ children, className }: Children) =>
			createElement("span", { className }, children),
		Text: ({ children }: Children) => createElement("span", null, children),
	};
});
vi.mock("lucide-react-native", () => ({
	Bot: () => null,
	Hourglass: () => null,
	ListChecks: () => null,
}));
vi.mock("@/ui/appearance", () => ({ useTokenColor: () => "currentColor" }));
// The component subscribes to useLocaleFrame; static-markup tests pin one locale.
vi.mock("@/features/auth/connection-provider", () => ({
	useLocaleFrame: () => "en",
}));
vi.mock("@/ui/layout", () => ({ TOUCH_FLOOR: 44 }));
const { ActivityCounts } = await import("./activity-counts");

const facts = {
	tasks: { open: 2, total: 5 },
	agents: { running: 1, total: 6 },
};

describe("the portrait dock's count target", () => {
	it("is one independently wrapping, accessible button that opens the status sheet", () => {
		const onOpen = vi.fn();
		const html = renderToStaticMarkup(
			createElement(ActivityCounts, {
				counts: activityCounts(facts, 2),
				onOpen,
			}),
		);
		expect(html.match(/<button\b/g)).toHaveLength(1);
		expect(html).toContain(`data-testid="${CONTROL.sessionActivityCounts}"`);
		expect(html).toContain(
			'aria-label="Tasks 3/5, Agents 1/6, 2 queued messages"',
		);
		// This is now a direct dock child, not laid out by an animated wrapper.
		expect(html).toContain("max-w-full self-end flex-row flex-wrap");
		expect(html).toContain("min-height:44px;min-width:44px");
		expect(target.onPress).toBe(onOpen);
		target.onPress?.();
		expect(onOpen).toHaveBeenCalledOnce();
	});

	it("renders just the queue when a decision owns the dock and no node at zero", () => {
		const onOpen = vi.fn();
		const render = (queued: number) =>
			renderToStaticMarkup(
				createElement(ActivityCounts, {
					counts: activityCounts(null, queued),
					onOpen,
				}),
			);
		expect(render(1)).toContain('aria-label="1 queued message"');
		expect(render(0)).toBe("");
	});
});
