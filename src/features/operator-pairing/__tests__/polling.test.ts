import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPairingPoller } from "../polling";

describe("foreground pairing polling", () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	it("does not poll while inactive and keeps one request in flight", async () => {
		let active = false;
		let resolve: (() => void) | undefined;
		const onPoll = vi.fn(
			() =>
				new Promise<void>((done) => {
					resolve = done;
				}),
		);
		const poller = createPairingPoller({
			deadline: Date.now() + 60_000,
			isActive: () => active,
			onPoll,
			onDeadline: vi.fn(),
		});
		poller.start();
		await vi.advanceTimersByTimeAsync(10_000);
		expect(onPoll).not.toHaveBeenCalled();
		active = true;
		await vi.advanceTimersByTimeAsync(1500);
		expect(onPoll).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(10_000);
		expect(onPoll).toHaveBeenCalledTimes(1);
		resolve?.();
		await Promise.resolve();
		poller.stop();
	});

	it("stops at the deadline but allows explicit Check Status recovery", async () => {
		const onPoll = vi.fn(async () => {});
		const onDeadline = vi.fn();
		const poller = createPairingPoller({
			deadline: Date.now() + 1500,
			isActive: () => true,
			onPoll,
			onDeadline,
		});
		poller.start();
		await vi.advanceTimersByTimeAsync(1500);
		expect(onDeadline).toHaveBeenCalledTimes(1);
		const calls = onPoll.mock.calls.length;
		await vi.advanceTimersByTimeAsync(10_000);
		expect(onPoll).toHaveBeenCalledTimes(calls);
		await poller.checkStatus();
		expect(onPoll).toHaveBeenCalledTimes(calls + 1);
		poller.stop();
	});

	it("a restart cannot leave a second interval alive", async () => {
		const onPoll = vi.fn(async () => {});
		const poller = createPairingPoller({
			deadline: Date.now() + 60_000,
			isActive: () => true,
			onPoll,
			onDeadline: vi.fn(),
		});
		poller.start();
		poller.start();
		poller.stop();
		poller.start();
		await vi.advanceTimersByTimeAsync(3000);
		expect(onPoll.mock.calls.length).toBeLessThanOrEqual(3);
		poller.stop();
	});
});
