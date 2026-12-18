import { describe, expect, it, vi } from "vitest";

import type { PendingAsk } from "@/contracts";
import { createAskWatch } from "./ask-watch";

/* Synthetic ids only (a-3f07, a-9a2c). */
const ask = (
	id: string,
	session: string,
	extra: Partial<PendingAsk> = {},
): PendingAsk =>
	({
		ask_id: id,
		session_id: session,
		created_at: 1,
		expires_at: 0,
		timeout_s: 0,
		urgent: false,
		status: "open",
		delivered: false,
		questions: [{ question: `Question ${id}?`, header: "", options: [] }],
		...extra,
	}) as PendingAsk;

const harness = (over: Record<string, unknown> = {}) => {
	let rows: PendingAsk[] = [];
	let fail = false;
	let clock = 1_000;
	const haptic = vi.fn();
	const deps = {
		read: vi.fn(async () => {
			if (fail) throw new Error("down");
			return rows;
		}),
		now: () => clock,
		currentSessionId: () => null as string | null,
		sessionName: (id: string) => (id === "s1" ? "Fraud watch" : "Billing"),
		foreground: () => true,
		typing: () => false,
		hapticEnabled: () => true,
		haptic,
		...over,
	};
	const watch = createAskWatch(deps);
	return {
		watch,
		haptic,
		deps,
		set: (next: PendingAsk[]) => {
			rows = next;
		},
		failing: (value: boolean) => {
			fail = value;
		},
		tick: (ms: number) => {
			clock += ms;
		},
	};
};

describe("the ask watcher", () => {
	it("raises no cue on the first read, only a baseline", async () => {
		const h = harness();
		h.set([ask("a-3f07", "s1")]);
		await h.watch.refresh();
		expect(h.watch.store.getState().cue).toBeNull();
		expect(h.watch.store.getState().asks).toHaveLength(1);
		expect(h.haptic).not.toHaveBeenCalled();
	});

	it("raises one cue naming the OTHER conversation, with a light haptic", async () => {
		const h = harness();
		await h.watch.refresh();
		h.set([ask("a-3f07", "s1")]);
		await h.watch.refresh();
		const state = h.watch.store.getState();
		expect(state.cue).toMatchObject({
			titleKey: "one",
			sessionName: "Fraud watch",
			question: "Question a-3f07?",
			haptic: "light",
			announce: "polite",
			autoHideMs: 8_000,
			sameConversation: false,
		});
		expect(state.cueSeq).toBe(1);
		expect(h.haptic).toHaveBeenCalledWith("light");
	});

	it("an urgent ask buzzes the stronger one and stays until acted on", async () => {
		const h = harness();
		await h.watch.refresh();
		h.set([ask("a-9a2c", "s2", { urgent: true })]);
		await h.watch.refresh();
		expect(h.watch.store.getState().cue).toMatchObject({
			urgent: true,
			autoHideMs: null,
			announce: "assertive",
		});
		expect(h.haptic).toHaveBeenCalledWith("warning");
	});

	it("never buzzes when the reader turned the switch off, still shows the banner", async () => {
		const h = harness({ hapticEnabled: () => false });
		await h.watch.refresh();
		h.set([ask("a-3f07", "s1")]);
		await h.watch.refresh();
		expect(h.watch.store.getState().cue).not.toBeNull();
		expect(h.haptic).not.toHaveBeenCalled();
	});

	it("merges a second arrival inside the window into one banner, no second buzz", async () => {
		const h = harness();
		await h.watch.refresh();
		h.set([ask("a-3f07", "s1")]);
		await h.watch.refresh();
		h.tick(1_000);
		h.set([ask("a-3f07", "s1"), ask("a-9a2c", "s1")]);
		await h.watch.refresh();
		expect(h.watch.store.getState().cue).toMatchObject({
			titleKey: "many_same",
			count: 2,
			merged: true,
		});
		expect(h.haptic).toHaveBeenCalledTimes(1);
	});

	it("does not replay a backlog that rose while backgrounded", async () => {
		let front = true;
		const h = harness({ foreground: () => front });
		await h.watch.refresh();
		front = false;
		h.set([ask("a-3f07", "s1")]);
		await h.watch.refresh();
		front = true;
		await h.watch.refresh();
		expect(h.watch.store.getState().cue).toBeNull();
		expect(h.watch.store.getState().asks).toHaveLength(1);
	});

	it("coalesces reads that arrive while one is in flight into exactly one more", async () => {
		const h = harness();
		await h.watch.refresh();
		h.deps.read.mockClear();
		const first = h.watch.refresh();
		void h.watch.refresh();
		void h.watch.refresh();
		await first;
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(h.deps.read).toHaveBeenCalledTimes(2);
	});

	it("keeps the last good list when a read fails", async () => {
		const h = harness();
		h.set([ask("a-3f07", "s1")]);
		await h.watch.refresh();
		h.failing(true);
		await h.watch.refresh();
		expect(h.watch.store.getState().asks).toHaveLength(1);
	});

	it("dismissing the banner keeps the ask in the count", async () => {
		const h = harness();
		await h.watch.refresh();
		h.set([ask("a-3f07", "s1")]);
		await h.watch.refresh();
		h.watch.dismissCue();
		expect(h.watch.store.getState().cue).toBeNull();
		expect(h.watch.store.getState().asks).toHaveLength(1);
	});

	it("reads the stall from the later of the last frame and the last attempt", async () => {
		const h = harness();
		await h.watch.refresh();
		const input = { lastFrameAt: 1_000, connection: "connected" } as const;
		h.tick(29_000);
		expect(h.watch.liveness(input)).toBe("live");
		h.tick(1_000);
		expect(h.watch.liveness(input)).toBe("refresh-now");
		await h.watch.refresh();
		expect(h.watch.liveness(input)).toBe("live");
	});

	it("a reset forgets the baseline, so the next read raises nothing", async () => {
		const h = harness();
		await h.watch.refresh();
		h.watch.reset();
		h.set([ask("a-3f07", "s1")]);
		await h.watch.refresh();
		expect(h.watch.store.getState().cue).toBeNull();
	});

	it("a read that outlives a reset does not free the slot of the read after it", async () => {
		const pending: Array<(rows: PendingAsk[]) => void> = [];
		const h = harness({
			read: vi.fn(
				() =>
					new Promise<PendingAsk[]>((resolve) => {
						pending.push(resolve);
					}),
			),
		});
		void h.watch.refresh(); // read 1, epoch 0
		h.watch.reset();
		void h.watch.refresh(); // read 2, epoch 1: holds the slot
		expect(h.deps.read).toHaveBeenCalledTimes(2);
		pending[0]?.([]); // read 1 settles late
		await Promise.resolve();
		await Promise.resolve();
		/* The slot still belongs to read 2, so this coalesces instead of starting a
		 * third read beside it. */
		void h.watch.refresh();
		expect(h.deps.read).toHaveBeenCalledTimes(2);
		pending[1]?.([]);
		await new Promise((resolve) => setTimeout(resolve, 0));
		/* The one coalesced follow-up runs once read 2 is done. */
		expect(h.deps.read).toHaveBeenCalledTimes(3);
	});
});
