import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type DomShim, installDomShim } from "@/testing/dom-shim";
import { ASK_BAR_STALE_GRACE_MS, useAskBarStale } from "./ask-bar-stale";

let shim: DomShim;
let root: ReturnType<typeof createRoot>;
let seen: boolean[] = [];

const Probe = ({ notLive }: { notLive: boolean }) => {
	seen.push(useAskBarStale(notLive));
	return null;
};
const draw = (notLive: boolean) =>
	act(() => root.render(createElement(Probe, { notLive })));
const last = () => seen[seen.length - 1];

beforeEach(() => {
	vi.useFakeTimers();
	shim = installDomShim();
	root = createRoot(shim.container as Element);
	seen = [];
});
afterEach(() => {
	act(() => root.unmount());
	shim.dispose();
	vi.useRealTimers();
});

describe("the ask bar's stale mark", () => {
	it("is not shown on entry: a cold mount that goes live inside the grace never says it", () => {
		draw(true);
		act(() => vi.advanceTimersByTime(ASK_BAR_STALE_GRACE_MS - 1));
		expect(last()).toBe(false);
		draw(false);
		act(() => vi.advanceTimersByTime(ASK_BAR_STALE_GRACE_MS * 2));
		expect(seen.every((value) => value === false)).toBe(true);
	});

	it("is shown once the conversation has been not live for the whole grace", () => {
		draw(true);
		act(() => vi.advanceTimersByTime(ASK_BAR_STALE_GRACE_MS));
		expect(last()).toBe(true);
	});

	it("clears the moment the conversation is live again, and starts a fresh grace after", () => {
		draw(true);
		act(() => vi.advanceTimersByTime(ASK_BAR_STALE_GRACE_MS));
		expect(last()).toBe(true);
		draw(false);
		expect(last()).toBe(false);
		draw(true);
		act(() => vi.advanceTimersByTime(ASK_BAR_STALE_GRACE_MS - 1));
		expect(last()).toBe(false);
	});
});
