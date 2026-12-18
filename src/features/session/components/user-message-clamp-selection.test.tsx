import { act, type ReactNode, useImperativeHandle } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installDomShim } from "@/testing/dom-shim";

const host = vi.hoisted(() => ({
	views: [] as Record<string, unknown>[],
	texts: [] as Record<string, unknown>[],
	inputs: [] as Record<string, unknown>[],
	pressables: [] as Record<string, unknown>[],
}));

vi.mock("react-native", async () => {
	const React = await import("react");
	const record = (bucket: Record<string, unknown>[], tag: string) =>
		function Host({ children, ...props }: { children?: ReactNode }) {
			bucket.push(props);
			return React.createElement(tag, null, children);
		};
	return {
		Platform: { OS: "ios" },
		View: record(host.views, "div"),
		Text: record(host.texts, "span"),
		ScrollView: record(host.views, "div"),
		Pressable: record(host.pressables, "div"),
		TextInput: ({
			value,
			ref,
			...props
		}: {
			value?: string;
			ref?: unknown;
			children?: ReactNode;
		}) => {
			useImperativeHandle(ref as never, () => ({ setSelection: () => {} }));
			host.inputs.push({ value, ...props });
			return React.createElement("textarea", { value, readOnly: true });
		},
	};
});
vi.mock("lucide-react-native", () => ({
	ChevronDown: () => null,
	ChevronUp: () => null,
}));
vi.mock("react-native-svg", () => ({
	default: () => null,
	Defs: () => null,
	LinearGradient: () => null,
	Rect: () => null,
	Stop: () => null,
}));
vi.mock("@/ui/text-scale-provider", () => ({
	useTextScale: () => ({ effectiveScale: 1 }),
}));
vi.mock("@/ui/appearance", async () => {
	const { THEMES } = await import("@/ui/tokens.gen");
	const active = THEMES[0];
	return {
		useTheme: () => ({ active }),
		useTokenColor: (role: string) =>
			(active.colors as Record<string, string>)[role] ?? "#000000",
	};
});

const { UserMessageClamp } = await import(
	"@/features/session/components/user-message-clamp"
);
const { SelectableLeafText, SelectableMessage } = await import(
	"@/features/session/components/selectable-message"
);
const { exitTextSelection } = await import("@/features/session/text-selection");
const { userMessageLineHeight } = await import(
	"@/features/session/user-message-clamp"
);

const LONG = "A long instruction with enough words to overflow the clamp.";
const touch = { nativeEvent: { pageX: 4, pageY: 4, touches: [{}] } };

let dom: ReturnType<typeof installDomShim>;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
	host.views.length = 0;
	host.texts.length = 0;
	host.inputs.length = 0;
	host.pressables.length = 0;
	vi.useFakeTimers();
	dom = installDomShim();
	root = createRoot(dom.container as Element);
});
afterEach(async () => {
	await act(async () => root.unmount());
	exitTextSelection();
	vi.useRealTimers();
	dom.dispose();
});

const render = async () => {
	await act(async () =>
		root.render(
			<UserMessageClamp testID="more">
				{(expand) => (
					<SelectableMessage text={LONG} textClassName="body" onEnter={expand}>
						<SelectableLeafText>{LONG}</SelectableLeafText>
					</SelectableMessage>
				)}
			</UserMessageClamp>,
		),
	);
	await act(async () =>
		handler(
			host.views.find((props) => props.onLayout),
			"onLayout",
		)({
			nativeEvent: { layout: { height: 20 * userMessageLineHeight(1) } },
		}),
	);
};
const control = () =>
	host.pressables
		.filter((props) => props.accessibilityRole === "button")
		.at(-1);
const outer = () =>
	host.views
		.filter(
			(props) =>
				props.onTouchStart &&
				(props.style as { maxHeight?: number } | undefined)?.maxHeight,
		)
		.at(-1);
const inner = () =>
	host.views
		.filter(
			(props) =>
				props.onTouchStart &&
				!(props.style as { maxHeight?: number } | undefined)?.maxHeight,
		)
		.at(-1);
const handler = (
	props: Record<string, unknown> | undefined,
	key: string,
): ((event?: unknown) => void) => {
	const value = props?.[key];
	if (typeof value !== "function") {
		throw new Error(`missing ${key} on the recorded host`);
	}
	return value as (event?: unknown) => void;
};
const start = (props: Record<string, unknown> | undefined) =>
	handler(props, "onTouchStart")(touch);
const end = (props: Record<string, unknown> | undefined) =>
	handler(props, "onTouchEnd")();
const capture = (props: Record<string, unknown> | undefined) =>
	handler(props, "onTouchStartCapture")(touch);
const move = (props: Record<string, unknown> | undefined, event: unknown) =>
	handler(props, "onTouchMove")(event);

describe("the real clamp + SelectableMessage path", () => {
	it("a short body tap toggles once without entering selection", async () => {
		await render();
		const outside = outer();
		const inside = inner();
		await act(async () => {
			capture(outside);
			start(inside);
			start(outside);
			end(inside);
			end(outside);
		});
		expect(control()?.accessibilityLabel).toBe("Show less");
		expect(host.inputs).toHaveLength(0);
	});

	it("a long press opens the closed clamp for iOS selection and does not toggle it shut", async () => {
		await render();
		const outside = outer();
		const inside = inner();
		await act(async () => {
			capture(outside);
			start(inside);
			start(outside);
			vi.advanceTimersByTime(500);
			end(inside);
			end(outside);
		});
		expect(control()?.accessibilityLabel).toBe("Show less");
		expect(host.inputs.at(-1)?.value).toBe(LONG);
	});

	it("a drag neither toggles nor enters selection", async () => {
		await render();
		const outside = outer();
		const inside = inner();
		const moveEvent = { nativeEvent: { pageX: 40, pageY: 4, touches: [{}] } };
		await act(async () => {
			capture(outside);
			start(inside);
			start(outside);
			move(inside, moveEvent);
			move(outside, moveEvent);
			end(inside);
			end(outside);
		});
		expect(control()?.accessibilityLabel).toBe("Show more");
		expect(host.inputs).toHaveLength(0);
	});
});
