import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PillReading } from "@/features/session/ask-live";
import { type DomShim, installDomShim } from "@/testing/dom-shim";

const probe = vi.hoisted(() => ({
	reading: { kind: "none", updatedAt: null } as {
		kind: string;
		updatedAt: number | null;
	},
	pressables: [] as Array<{
		accessibilityLabel?: string;
		accessibilityState?: { busy?: boolean };
		onPress?: () => void;
		style?: { minHeight?: number };
	}>,
	live: [] as Array<string | undefined>,
	texts: [] as string[],
	announced: [] as string[],
	pressed: false,
	classes: [] as string[],
	os: "ios",
}));

vi.mock("react-native", async () => {
	const React = await import("react");
	return {
		Platform: {
			get OS() {
				return probe.os;
			},
		},
		AccessibilityInfo: {
			announceForAccessibilityWithOptions: (text: string) => {
				probe.announced.push(text);
			},
		},
		View: ({
			children,
			accessibilityLiveRegion,
			className,
		}: {
			children?: React.ReactNode;
			accessibilityLiveRegion?: string;
			className?: string;
		}) => {
			probe.live.push(accessibilityLiveRegion);
			if (className) probe.classes.push(className);
			return React.createElement("div", null, children ?? null);
		},
		Pressable: (props: {
			children?:
				| React.ReactNode
				| ((state: { pressed: boolean }) => React.ReactNode);
			accessibilityState?: { busy?: boolean };
			accessibilityLabel?: string;
			onPress?: () => void;
			style?: { minHeight?: number };
		}) => {
			probe.pressables.push(props);
			const body =
				typeof props.children === "function"
					? props.children({ pressed: probe.pressed })
					: props.children;
			return React.createElement("div", null, body ?? null);
		},
		Text: ({ children }: { children?: React.ReactNode }) => {
			probe.texts.push(String(children));
			return React.createElement("span", null, children ?? null);
		},
	};
});
vi.mock("@/features/session/ask-watch-live", () => ({
	useAskPillReading: () => probe.reading as PillReading,
}));

import { AskConnectionPill } from "@/features/session/components/ask-connection-pill";

let shim: DomShim;
let root: ReturnType<typeof createRoot>;
const onRefresh = vi.fn();
const draw = () =>
	act(() => root.render(createElement(AskConnectionPill, { onRefresh })));
const NOW = 1_800_000_000_000;

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(NOW);
	shim = installDomShim();
	root = createRoot(shim.container as Element);
	probe.reading = { kind: "none", updatedAt: null };
	probe.pressables = [];
	probe.live = [];
	probe.texts = [];
	probe.announced = [];
	probe.pressed = false;
	probe.classes = [];
	probe.os = "ios";
	onRefresh.mockClear();
});
afterEach(() => {
	act(() => root.unmount());
	shim.dispose();
	vi.useRealTimers();
});

const grace = () => act(() => vi.advanceTimersByTime(6_000));

describe("the connection pill (spec §6)", () => {
	it("draws nothing while live, inside an always-mounted polite live region", () => {
		draw();
		grace();
		expect(probe.pressables).toHaveLength(0);
		expect(new Set(probe.live)).toEqual(new Set(["polite"]));
	});

	it("says Not live with the age and offers Tap to refresh, after the grace", () => {
		probe.reading = { kind: "not_live", updatedAt: NOW - 180_000 };
		draw();
		expect(probe.pressables).toHaveLength(0);
		grace();
		expect(probe.texts.at(-1)).toBe(
			"Not live — updated 3 min ago · Tap to refresh",
		);
	});

	it("says Reconnecting… while it comes back", () => {
		probe.reading = { kind: "reconnecting", updatedAt: NOW - 5_000 };
		draw();
		grace();
		expect(probe.texts.at(-1)).toBe("Reconnecting…");
	});

	it("is one 44 pt button whose tap refreshes", () => {
		probe.reading = { kind: "not_live", updatedAt: null };
		draw();
		grace();
		const pill = probe.pressables.at(-1);
		expect(pill?.style?.minHeight).toBeGreaterThanOrEqual(44);
		act(() => pill?.onPress?.());
		expect(onRefresh).toHaveBeenCalledTimes(1);
	});

	it("says the read is under way until it settles, and ignores a second tap meanwhile", async () => {
		let settle: () => void = () => undefined;
		onRefresh.mockImplementationOnce(
			() => new Promise<void>((resolve) => (settle = resolve)),
		);
		probe.reading = { kind: "not_live", updatedAt: NOW - 60_000 };
		draw();
		grace();
		act(() => probe.pressables.at(-1)?.onPress?.());
		expect(probe.texts.at(-1)).toBe("Reading questions…");
		expect(probe.pressables.at(-1)?.accessibilityState?.busy).toBe(true);
		act(() => probe.pressables.at(-1)?.onPress?.());
		expect(onRefresh).toHaveBeenCalledTimes(1);
		await act(async () => settle());
		expect(probe.texts.at(-1)).toBe(
			"Not live — updated 1 min ago · Tap to refresh",
		);
		expect(probe.pressables.at(-1)?.accessibilityState?.busy).toBe(false);
	});

	it("paints a pressed state", () => {
		probe.reading = { kind: "not_live", updatedAt: null };
		probe.pressed = true;
		draw();
		grace();
		expect(probe.classes.at(-1)).toContain("bg-warning-border");
		probe.classes = [];
		probe.pressed = false;
		draw();
		expect(probe.classes.at(-1)).toContain("bg-warning-wash");
	});

	it("reads an age down, never up: 90 s is 1 min ago, not 2", () => {
		probe.reading = { kind: "not_live", updatedAt: NOW - 90_000 };
		draw();
		grace();
		expect(probe.texts.at(-1)).toContain("1 min ago");
	});

	it("its screen-reader name carries no age, and ticking never re-announces it", () => {
		probe.reading = { kind: "not_live", updatedAt: NOW - 60_000 };
		draw();
		grace();
		const label = probe.pressables.at(-1)?.accessibilityLabel;
		expect(label).toBe("Not live. Tap to refresh.");
		expect(probe.announced).toEqual([label]);
		// Two minutes of ticking: the visible age moves, the name and the
		// announcement do not.
		act(() => vi.advanceTimersByTime(120_000));
		expect(probe.texts.at(-1)).toContain("3 min ago");
		expect(probe.pressables.at(-1)?.accessibilityLabel).toBe(label);
		expect(probe.announced).toEqual([label]);
	});

	it("says nothing for a not-live blip shorter than the grace", () => {
		probe.reading = { kind: "reconnecting", updatedAt: NOW };
		draw();
		act(() => vi.advanceTimersByTime(3_000));
		probe.reading = { kind: "none", updatedAt: null };
		draw();
		grace();
		expect(probe.pressables).toHaveLength(0);
		expect(probe.announced).toEqual([]);
	});
});
