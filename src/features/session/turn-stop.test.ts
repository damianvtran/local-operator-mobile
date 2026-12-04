import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installDomShim } from "@/testing/dom-shim";
import {
	resetTurnStopForTests,
	STOPPING_BOUND_MS,
	stopTurn,
	useTurnStopping,
} from "./turn-stop";

const sessionId = "composer-stop-fixture";
let dom: ReturnType<typeof installDomShim>;
let root: ReturnType<typeof createRoot>;
let stopping: boolean;

function ComposerStopState({ alive }: { alive: boolean }) {
	stopping = useTurnStopping(sessionId, alive);
	return null;
}
const render = (alive: boolean) =>
	act(() => root.render(createElement(ComposerStopState, { alive })));

beforeEach(() => {
	vi.useFakeTimers();
	dom = installDomShim();
	root = createRoot(dom.container as Element);
	render(true);
});
afterEach(() => {
	act(() => root.unmount());
	resetTurnStopForTests();
	dom.dispose();
	vi.useRealTimers();
});

describe("the composer Stop's per-session latch", () => {
	it("joins a repeated request and re-arms if the relay was not reached", async () => {
		const send = vi.fn(async () => false);
		await act(async () => {
			const first = stopTurn(sessionId, send);
			expect(stopTurn(sessionId, send)).toBe(first);
			expect(await first).toBe(false);
		});
		expect(send).toHaveBeenCalledTimes(1);
		expect(stopping).toBe(false);
		await act(async () => {
			await stopTurn(sessionId, send);
		});
		expect(send).toHaveBeenCalledTimes(2);
	});

	it("re-arms at the bound if the relay accepted Stop but the turn is still live", async () => {
		const send = vi.fn(async () => true);
		await act(async () => {
			await stopTurn(sessionId, send);
		});
		expect(stopping).toBe(true);
		act(() => vi.advanceTimersByTime(STOPPING_BOUND_MS - 1));
		await act(async () => {
			await stopTurn(sessionId, send);
		});
		expect(send).toHaveBeenCalledTimes(1);
		act(() => vi.advanceTimersByTime(1));
		expect(stopping).toBe(false);
	});

	it("re-arms immediately for the next turn after the previous turn ended", async () => {
		const send = vi.fn(async () => true);
		await act(async () => {
			await stopTurn(sessionId, send);
		});
		expect(stopping).toBe(true);
		render(false);
		render(true);
		expect(stopping).toBe(false);
		await act(async () => {
			await stopTurn(sessionId, send);
		});
		expect(send).toHaveBeenCalledTimes(2);
	});
});
