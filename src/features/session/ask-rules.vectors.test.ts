/**
 * Runs every case in `fixtures/relay/synthetic/ask-rules.vectors.json` against the
 * functions that implement the ask rules (arrival cue, waiting count, queue
 * order, advance after send, state vocabulary, stall check).
 *
 * The vectors file is the canonical copy: the relay web page vendors the same
 * file and runs the same cases against its own port, so a behaviour change is a
 * change to the JSON first (see `fixtures/relay/README.md`). This runner reads
 * only plain JSON and calls plain functions - it must stay that way so the other
 * runner can be a line-for-line twin.
 */

import { describe, expect, it } from "vitest";
import { loadFixture } from "../../testing/fixtures";
import {
	type ArrivalAsk,
	type ArrivalState,
	INITIAL_ARRIVAL_STATE,
	type StreamConnection,
	stepArrival,
	streamLiveness,
} from "./ask-foreground";
import { type AskStateRow, askStateReading } from "./ask-state";
import {
	type AskOrderFacts,
	advanceAfterSettle,
	askSheetTitle,
	waitingAsks,
	waitingCount,
} from "./asks";

interface Vectors {
	provenance: { kind: string };
	version: number;
	arrival: {
		name: string;
		steps: {
			prev: ArrivalAsk[] | null;
			next: ArrivalAsk[];
			foreground: boolean;
			typing: boolean;
			now: number;
			currentSessionId?: string | null;
			expect: { cue: Record<string, unknown> | null; noKeys?: string[] };
		}[];
	}[];
	waiting_count: {
		name: string;
		asks: AskOrderFacts[];
		expect: { count: number; title: unknown };
	}[];
	order: { name: string; asks: AskOrderFacts[]; expect: string[] }[];
	advance: {
		name: string;
		asks: AskOrderFacts[];
		settled: string;
		expect: unknown;
	}[];
	state: {
		name: string;
		row: AskStateRow;
		now: number;
		answeredHere?: boolean;
		notSent?: boolean;
		expect: unknown;
	}[];
	stall: {
		name: string;
		input: {
			now: number;
			lastFrameAt: number | null;
			connection: StreamConnection;
			lastRefreshAt?: number | null;
		};
		expect: string;
	}[];
}

const vectors = loadFixture<Vectors>("synthetic/ask-rules.vectors.json");

describe("ask-rules vectors", () => {
	it("is a synthetic, versioned file with every section populated", () => {
		expect(vectors.provenance.kind).toBe("synthetic");
		expect(vectors.version).toBe(1);
		for (const section of [
			"arrival",
			"waiting_count",
			"order",
			"advance",
			"state",
			"stall",
		] as const) {
			expect(vectors[section].length, section).toBeGreaterThan(0);
		}
	});

	describe("arrival cue", () => {
		it.each(vectors.arrival.map((c) => [c.name, c] as const))(
			"%s",
			(_name, vector) => {
				let state: ArrivalState = INITIAL_ARRIVAL_STATE;
				for (const [index, step] of vector.steps.entries()) {
					const out = stepArrival(state, step);
					state = out.state;
					const where = `step ${index + 1}`;
					if (step.expect.cue === null) {
						expect(out.cue, where).toBeNull();
					} else {
						expect(out.cue, where).toMatchObject(step.expect.cue);
					}
					for (const key of step.expect.noKeys ?? []) {
						expect(out.cue ?? {}, where).not.toHaveProperty(key);
					}
				}
			},
		);
	});

	describe("waiting count and sheet title", () => {
		it.each(vectors.waiting_count.map((c) => [c.name, c] as const))(
			"%s",
			(_name, vector) => {
				expect(waitingCount(vector.asks)).toBe(vector.expect.count);
				expect(askSheetTitle(vector.asks)).toEqual(vector.expect.title);
			},
		);
	});

	describe("queue order", () => {
		it.each(vectors.order.map((c) => [c.name, c] as const))(
			"%s",
			(_name, vector) => {
				expect(waitingAsks(vector.asks).map((row) => row.ask_id)).toEqual(
					vector.expect,
				);
			},
		);
	});

	describe("advance after send", () => {
		it.each(vectors.advance.map((c) => [c.name, c] as const))(
			"%s",
			(_name, vector) => {
				expect(advanceAfterSettle(vector.asks, vector.settled)).toEqual(
					vector.expect,
				);
			},
		);
	});

	describe("state vocabulary", () => {
		it.each(vectors.state.map((c) => [c.name, c] as const))(
			"%s",
			(_name, vector) => {
				expect(
					askStateReading(vector.row, {
						now: vector.now,
						answeredHere: vector.answeredHere,
						notSent: vector.notSent,
					}),
				).toEqual(vector.expect);
			},
		);
	});

	describe("stall check", () => {
		it.each(vectors.stall.map((c) => [c.name, c] as const))(
			"%s",
			(_name, vector) => {
				expect(streamLiveness(vector.input)).toBe(vector.expect);
			},
		);
	});
});
