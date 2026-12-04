import { readFileSync } from "node:fs";
import type React from "react";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { workingLine } from "@/features/session/projection";
import { decodeFrame } from "@/relay/sse";
import { createProjectionStore, readEntry } from "@/state/projection-store";
import { type DomShim, installDomShim } from "@/testing/dom-shim";

vi.mock("react-native", async () => {
	const { createElement } = await import("react");
	return {
		Platform: { OS: "web" },
		View: ({ children }: { children?: React.ReactNode }) =>
			createElement("div", null, children),
		Text: ({
			children,
			style,
		}: {
			children?: React.ReactNode;
			style?: { opacity?: number };
		}) => createElement("span", null, style?.opacity === 0 ? null : children),
	};
});
vi.mock("@/ui/components", () => ({ useReducedMotion: () => false }));

const { WorkingLine, usePhaseElapsed } = await import("./working-line");

type Node = {
	nodeValue?: string | null;
	textContent?: string | null;
	childNodes: Node[];
};
/* react-dom writes a lone string child as the element's `textContent` rather
 *  than a text node, so both are read. */
const textOf = (node: Node): string =>
	node.childNodes.length === 0
		? (node.nodeValue ?? node.textContent ?? "")
		: node.childNodes.map(textOf).join("");

let shim: DomShim;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
	vi.useFakeTimers();
	shim = installDomShim();
	root = createRoot(shim.container as Element);
});
afterEach(() => {
	act(() => root.unmount());
	shim.dispose();
	vi.useRealTimers();
});

const render = (props: React.ComponentProps<typeof WorkingLine>) =>
	act(() => root.render(createElement(WorkingLine, props)));
const screen = () => textOf(shim.container as Node);

describe("activity wire → projection store → standalone line", () => {
	it.each([128.4, 0, null])(
		"preserves the producer intent and phase age %s across reconnect",
		(age) => {
			// The fixture documents its synthetic provenance and relay source ref;
			// don't manufacture a second event shape just for the indicator.
			const fixture = JSON.parse(
				readFileSync(
					new URL(
						"../../../../fixtures/relay/synthetic/sse-projection-every-entry-kind.json",
						import.meta.url,
					),
					"utf8",
				),
			);
			const store = createProjectionStore();
			const id = "activity-wire-test";
			for (const version of [9, 1]) {
				store.getState().beginStream(id);
				const decoded = decodeFrame({
					event: fixture.event,
					data: JSON.stringify({
						...fixture.data,
						version,
						activity_started_s: age,
					}),
					receivedAt: 0,
				});
				expect(decoded.kind).toBe("projection");
				if (decoded.kind !== "projection")
					throw new Error("fixture did not decode");
				store.getState().applyFrame(id, decoded.data);
				const projection = readEntry(store.getState(), id).projection;
				expect(projection).not.toBeNull();
				if (projection === null)
					throw new Error("projection did not reach store");
				const line = workingLine(projection);
				expect(line).toEqual({
					activity: fixture.data.activity,
					startedS: age,
				});
				if (line === null) throw new Error("fixture did not name an activity");
				render(line);
				expect(screen().replace(/<[^>]*>/g, "")).toContain(
					fixture.data.activity,
				);
				store.getState().endStream(id);
			}
		},
	);
});

describe("the standalone working indicator", () => {
	it("keeps the optimistic startup activity with no invented time or stop", () => {
		render({ activity: "Starting conversation", startedS: null });
		expect(screen()).toContain("Starting conversation");
		expect(screen()).not.toContain("0s");
		expect(screen().toLowerCase()).not.toContain("stop");
	});

	it("keeps the compact status clock and resets it when the activity changes", () => {
		render({ activity: "Reading", startedS: 0, compact: true });
		expect(screen()).toContain("Reading0s");
		act(() => vi.advanceTimersByTime(3000));
		expect(screen()).toContain("Reading3s");
		render({ activity: "Running", startedS: 0, compact: true });
		expect(screen()).toContain("Running0s");
		expect(screen()).not.toContain("Reading");
	});
});

describe("usePhaseElapsed (one clock for the header and the line)", () => {
	const Reader = ({ id, startedS }: { id: string; startedS: number | null }) =>
		createElement(
			"i",
			null,
			`${id}=${usePhaseElapsed("thinking", startedS) ?? "none"};`,
		);

	it("two readers of one phase agree, even when the second mounts mid-second", () => {
		const both = (header: boolean) =>
			createElement(
				"b",
				null,
				createElement(Reader, { id: "line", startedS: 4 }),
				header ? createElement(Reader, { id: "header", startedS: 4 }) : null,
			);
		act(() => root.render(both(false)));
		act(() => vi.advanceTimersByTime(1500));
		expect(screen()).toBe("line=5;");
		// The header reader arrives half a second off the ticker's beat.
		act(() => root.render(both(true)));
		expect(screen()).toBe("line=5;header=5;");
		act(() => vi.advanceTimersByTime(3000));
		expect(screen()).toBe("line=8;header=8;");
	});

	it("a later turn with the same seed starts from its own instant; null stays null", () => {
		act(() => root.render(createElement(Reader, { id: "a", startedS: 0 })));
		act(() => vi.advanceTimersByTime(5000));
		expect(screen()).toBe("a=5;");
		act(() => root.render(createElement("b", null)));
		act(() => vi.advanceTimersByTime(2000));
		act(() => root.render(createElement(Reader, { id: "a", startedS: 0 })));
		expect(screen()).toBe("a=0;");
		act(() => root.render(createElement(Reader, { id: "a", startedS: null })));
		expect(screen()).toBe("a=none;");
	});
});
