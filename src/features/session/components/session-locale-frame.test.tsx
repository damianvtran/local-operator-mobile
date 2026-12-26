/**
 * Session-surface components repaint localized copy on a live language frame
 * while memoised ancestors keep their props and never re-render.
 *
 * Reproduces the live SSE defect where the session transcript's older-edge
 * label (`mobile.session.history.load`) stayed in the previous language after
 * `ar`/`ko` frames because `t()` reads the catalogue without subscribing.
 * Both components below sit inside `memo()` wrappers whose props never change;
 * only `configStore`'s real `applyFrame` reducer moves the language, and
 * `useLocaleFrame` runs its production body (`useStore` over that store) with
 * the real `t()` runtime (`setLocaleSource` bound to the same store).
 */
import { act, createElement, memo, type ReactNode, useId } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useStore } from "zustand";
import type { TodoPhase } from "@/contracts";
import type { InlinePlan } from "@/features/session/components/use-inline-todos";
import { renderFor, resetLocaleSource, setLocaleSource } from "@/i18n";
import { createConfigStore } from "@/state/config-store";
import { type DomShim, installDomShim } from "@/testing/dom-shim";

const host = vi.hoisted(() => ({
	store: null as unknown as ReturnType<
		typeof import("@/state/config-store").createConfigStore
	>,
	pressables: new Map<
		string,
		{ testID?: string; label: string | undefined; text: string }
	>(),
}));

vi.mock("@/features/auth/connection-provider", () => ({
	useLocaleFrame: () => useStore(host.store, (state) => state.language),
}));
vi.mock("@/ui/appearance", () => ({ useTokenColor: () => "#111111" }));
vi.mock("@/ui/layout", () => ({ TOUCH_FLOOR: 44 }));
vi.mock("react-native-svg", () => ({
	default: () => null,
	Circle: () => null,
	Path: () => null,
}));
vi.mock("react-native", () => {
	type Props = {
		children?: ReactNode;
		accessibilityLabel?: string;
		testID?: string;
	};
	const textOf = (node: ReactNode): string => {
		if (typeof node === "string" || typeof node === "number")
			return String(node);
		if (Array.isArray(node)) return node.map(textOf).join("");
		if (node && typeof node === "object" && "props" in node)
			return textOf((node.props as Props).children);
		return "";
	};
	return {
		View: ({ children, testID }: Props) =>
			createElement("div", { "data-testid": testID }, children),
		Text: ({ children, testID }: Props) =>
			createElement("span", { "data-testid": testID }, children),
		Pressable: ({ children, accessibilityLabel, testID }: Props) => {
			const id = useId();
			host.pressables.set(id, {
				...(testID === undefined ? {} : { testID }),
				label: accessibilityLabel,
				text: textOf(children),
			});
			return createElement("div", null, children);
		},
		ActivityIndicator: () => createElement("i", null),
		Animated: {
			View: ({ children }: Props) => createElement("div", null, children),
			Value: class {
				setValue() {}
				stopAnimation() {}
			},
			timing: () => ({ start() {}, stop() {} }),
		},
	};
});

import { OlderHistoryEdge } from "./older-history-edge";
import { InlineTodos } from "./todos-panel";

const NOOP = () => {};

/* Mounted once under memo() wrappers with constant props: the wrappers bail
 * out on every language frame, so only the components' own subscriptions can
 * repaint them. */
const EDGE_PROPS = {
	loading: false,
	retry: false,
	onPress: NOOP,
	testID: "older-edge",
} as const;
const StaticEdge = memo(() => <OlderHistoryEdge {...EDGE_PROPS} />);

const PHASES: TodoPhase[] = [
	{
		name: "",
		items: [
			{ text: "one", status: "done", reason: "" },
			{ text: "two", status: "pending", reason: "" },
			{ text: "three", status: "pending", reason: "" },
		],
	},
];
const PLAN: InlinePlan = {
	owner: "owner-1",
	phases: PHASES,
	live: false,
	running: false,
	open: false,
	reduceMotion: true,
	toggle: NOOP,
	markResize: NOOP,
};
const StaticTodos = memo(() => <InlineTodos plan={PLAN} />);

let dom: DomShim;
let root: ReturnType<typeof createRoot>;

const frame = (language: string, at: number) =>
	host.store
		.getState()
		.applyFrame({ changed_keys: ["language"], language }, at);

const labels = (): {
	edge: string | undefined;
	todos: { label: string | undefined; text: string } | undefined;
} => {
	const buttons = [...host.pressables.values()];
	const edge = buttons.find((b) => b.testID === "older-edge");
	const todos = buttons.find((b) => b.testID !== "older-edge");
	return {
		edge: edge?.label,
		todos:
			todos === undefined
				? undefined
				: { label: todos.label, text: todos.text },
	};
};

beforeEach(() => {
	host.store = createConfigStore({ now: () => 1 });
	host.pressables.clear();
	setLocaleSource(() => host.store.getState().language);
	dom = installDomShim();
	root = createRoot(dom.container as Element);
});

afterEach(async () => {
	await act(async () => root.unmount());
	dom.dispose();
	resetLocaleSource();
});

describe("session copy under memo boundaries follows a live language frame", () => {
	it("repaints OlderHistoryEdge and InlineTodos across en -> ar -> ko -> fr", async () => {
		const expected = (locale: string) => {
			const progress = renderFor(
				"mobile.session.todos.progress",
				{ closed: 1, total: 3 },
				locale,
			);
			return {
				edge: renderFor("mobile.session.history.load", {}, locale) as
					| string
					| undefined,
				todos: { label: progress, text: progress },
			};
		};
		const locales = ["en", "ar", "ko", "fr"];
		// Guard against an English fallback passing as a repaint on any key.
		expect(new Set(locales.map((l) => expected(l).edge)).size).toBe(
			locales.length,
		);
		expect(new Set(locales.map((l) => expected(l).todos.label)).size).toBe(
			locales.length,
		);

		await act(async () => {
			frame("en", 1);
			root.render(
				<>
					<StaticEdge />
					<StaticTodos />
				</>,
			);
		});
		expect(labels()).toEqual(expected("en"));

		let at = 2;
		for (const locale of ["ar", "ko", "fr"]) {
			await act(async () => frame(locale, at++));
			expect(labels()).toEqual(expected(locale));
		}
	});
});
