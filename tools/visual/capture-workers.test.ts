import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { runCapture, runCaptureWorkerPool } from "./capture.ts";

function makeItems(count: number) {
	return Array.from({ length: count }, (_, i) => ({
		cell: `S4/cell-${i}`,
	}));
}

function assertExactPartition(
	total: number,
	result: {
		completed: Array<{ slot: number }>;
		abandoned: Array<{ slot: number }>;
	},
) {
	const seen = [
		...result.completed.map((c) => c.slot),
		...result.abandoned.map((a) => a.slot),
	];
	expect(seen).toHaveLength(total);
	expect(new Set(seen).size).toBe(total);
	expect([...seen].sort((a, b) => a - b)).toEqual(
		Array.from({ length: total }, (_, i) => i),
	);
	// Output arrays preserve deterministic ascending slot order.
	expect(result.completed.map((c) => c.slot)).toEqual(
		[...result.completed.map((c) => c.slot)].sort((a, b) => a - b),
	);
	expect(result.abandoned.map((a) => a.slot)).toEqual(
		[...result.abandoned.map((a) => a.slot)].sort((a, b) => a - b),
	);
}

describe("runCaptureWorkerPool multi-worker accounting (MAJOR-4)", () => {
	it("isolates one stopped worker so healthy sibling workers finish the remaining queue with zero double-accounting", async () => {
		const items = makeItems(12);
		const result = await runCaptureWorkerPool({
			items,
			workers: ["w0", "w1", "w2", "w3"],
			deadlineMs: 60_000,
			startedAt: 0,
			now: () => 100,
			processItem: async (worker, item, slot) => {
				// Simulate asynchronous completion order shuffling.
				await new Promise((r) => setTimeout(r, (slot % 3) * 5));
				if (worker === "w1") {
					return { status: "worker-stopped", reason: "w1 browser crashed" };
				}
				return { status: "done", value: `${worker}:${item.cell}` };
			},
		});

		assertExactPartition(items.length, result);
		expect(result.deadlineHit).toBe(false);
		// Only w1's single failed slot is abandoned; w0, w2, w3 drain all other 11 slots.
		expect(result.abandoned).toHaveLength(1);
		expect(result.completed).toHaveLength(11);
		expect(result.abandoned[0]?.reason).toBe("w1 browser crashed");
	});

	it("reconciles unvisited slots once when all workers stop mid-run without duplicating or dropping any slot", async () => {
		const items = makeItems(8);
		const result = await runCaptureWorkerPool({
			items,
			workers: ["w0", "w1"],
			deadlineMs: 60_000,
			startedAt: 0,
			now: () => 100,
			processItem: async (worker, item, slot) => {
				await new Promise((r) => setTimeout(r, 5));
				if (slot < 2) {
					return { status: "done", value: `${worker}:${item.cell}` };
				}
				return {
					status: "worker-stopped",
					reason: `${worker} target closed`,
				};
			},
		});

		assertExactPartition(items.length, result);
		expect(result.deadlineHit).toBe(false);
		expect(result.completed.map((c) => c.slot)).toEqual([0, 1]);
		expect(result.abandoned.map((a) => a.slot)).toEqual([2, 3, 4, 5, 6, 7]);
		// Remaining unvisited slots (4..7) get reconciled once with the worker-stop reason.
		for (const entry of result.abandoned) {
			expect(entry.reason).toContain("target closed");
		}
	});

	it("never double-counts in-flight cells when the deadline expires mid-run", async () => {
		const items = makeItems(10);
		let clock = 0;
		const result = await runCaptureWorkerPool({
			items,
			workers: ["w0", "w1", "w2"],
			deadlineMs: 5_000,
			startedAt: 0,
			now: () => clock,
			processItem: async (worker, item, slot) => {
				// First 3 slots start before the deadline; advance clock past deadline while in-flight.
				await new Promise((r) => setTimeout(r, (3 - slot) * 5));
				clock = 6_000;
				if (slot === 1) {
					return { status: "abandoned", reason: "cell 1 timed out" };
				}
				return { status: "done", value: `${worker}:${item.cell}` };
			},
		});

		assertExactPartition(items.length, result);
		expect(result.deadlineHit).toBe(true);
		// Slots 0 and 2 completed while in-flight; slot 1 failed on its own; slots 3..9 hit deadline.
		expect(result.completed.map((c) => c.slot)).toEqual([0, 2]);
		expect(result.abandoned.map((a) => a.slot)).toEqual([
			1, 3, 4, 5, 6, 7, 8, 9,
		]);
		const slot1 = result.abandoned.find((a) => a.slot === 1);
		expect(slot1?.reason).toBe("cell 1 timed out");
		for (const entry of result.abandoned.filter((a) => a.slot >= 3)) {
			expect(entry.reason).toBe(
				"the run passed its 5 s deadline with 7 cell(s) left",
			);
		}
	});

	it("refuses --seed-route combined with --workers > 1 before starting any browser (MINOR-2)", async () => {
		const out = mkdtempSync(join(tmpdir(), "lo-capture-workers-refuse-"));
		try {
			await expect(
				runCapture({
					dir: resolve(import.meta.dirname, "../../e2e/fixtures/audit-canary"),
					out,
					cells: ["path:/clean/clean"],
					devices: ["iphone-se"],
					themes: ["dark"],
					scales: [{ id: "100", factor: 1 }],
					tier: "core",
					plan: false,
					port: 0,
					consecutive: false,
					yes: true,
					strict: true,
					settleMs: 100,
					cellTimeoutMs: 5_000,
					deadlineMs: 60_000,
					workers: 2,
					noSeed: false,
					seed: {
						route: "http://127.0.0.1:9999",
						password: null,
						name: null,
					},
					tokens: resolve(
						import.meta.dirname,
						"../../design/tokens/tokens.json",
					),
					canvasContext: "fixture",
				}),
			).rejects.toThrow(/--seed-route cannot be combined with --workers > 1/);
		} finally {
			rmSync(out, { recursive: true, force: true });
		}
	});
});
