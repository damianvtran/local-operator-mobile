import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useStore } from "zustand";

import { createListStore } from "@/state/list-store";
import { type DomShim, installDomShim } from "@/testing/dom-shim";

/* The inbox's "Waiting on you" is one read; this is what re-reads it when the
 * list stream says a question was raised or settled. `useListState` is pointed
 * at a real list store so the signature is read off real frames. */
const holder = vi.hoisted(() => ({ store: null as unknown }));
vi.mock("@/features/auth/connection-provider", () => ({
	useListState: (selector: (state: unknown) => unknown) =>
		useStore(holder.store as never, selector as never),
	useLocaleFrame: () => null,
}));

import { useReloadOnWaitingChange } from "@/features/notifications/use-live-waiting";

const rows = (...open: Array<[string, number]>) =>
	open.map(([id, n]) => ({ session_id: id, asks_open: n })) as never;

let shim: DomShim;
let root: ReturnType<typeof createRoot>;
let store: ReturnType<typeof createListStore>;
const reload = vi.fn();
const Probe = () => {
	useReloadOnWaitingChange(reload);
	return null;
};
const frame = (...open: Array<[string, number]>) =>
	act(() => {
		store
			.getState()
			.applyFrame({ sessions: rows(...open), degraded: false } as never);
	});

beforeEach(() => {
	shim = installDomShim();
	root = createRoot(shim.container as Element);
	store = createListStore();
	holder.store = store;
	reload.mockClear();
});
afterEach(() => {
	act(() => root.unmount());
	shim.dispose();
});
const mount = () => act(() => root.render(createElement(Probe)));

describe("the inbox re-reads when the waiting asks change (spec §1(c))", () => {
	it("does not read on mount: the mount read owns the baseline", () => {
		frame(["s-71c4", 1]);
		mount();
		expect(reload).not.toHaveBeenCalled();
	});

	it("reads silently when a question arrives", () => {
		mount();
		frame(["s-71c4", 1]);
		expect(reload).toHaveBeenCalledTimes(1);
		expect(reload).toHaveBeenCalledWith({ silent: true });
	});

	it("reads when one settles and when one swaps for another at the same total", () => {
		frame(["s-71c4", 1], ["s-52d1", 1]);
		mount();
		frame(["s-71c4", 1]);
		expect(reload).toHaveBeenCalledTimes(1);
		frame(["s-52d1", 1]);
		expect(reload).toHaveBeenCalledTimes(2);
	});

	it("does not read for a frame that changes no ask tally", () => {
		frame(["s-71c4", 1]);
		mount();
		frame(["s-71c4", 1], ["s-52d1", 0]);
		expect(reload).not.toHaveBeenCalled();
	});
});
