import { describe, expect, it } from "vitest";

import {
	activeHomeSessionHeaderFacts,
	type HomeHeaderFacts,
	type HomeHeaderFactsScope,
	homeSessionHeaderTitled,
	reduceHomeSessionHeaderFacts,
} from "./home-session-header";

const scopeOf = (
	sessionId: string | null,
	computerId: string | null = "computer-1",
): HomeHeaderFactsScope => ({ sessionId, computerId });

const factsOf = (
	overrides: Partial<HomeHeaderFacts> = {},
): HomeHeaderFacts => ({
	sessionId: "session-1",
	computerId: "computer-1",
	title: "Investigate tunnel drops",
	health: "live",
	waiting: false,
	degraded: false,
	...overrides,
});

const report = (facts: HomeHeaderFacts) => ({ type: "report", facts }) as const;

describe("home adopted-session header facts", () => {
	it("keeps the computer chip while title is blank or whitespace", () => {
		for (const title of ["", "   ", "\n\t  \n"]) {
			const scope = scopeOf("session-1");
			const state = reduceHomeSessionHeaderFacts(
				null,
				report(factsOf({ title })),
				scope,
			);
			const active = activeHomeSessionHeaderFacts(state, scope);
			expect(active?.title).toBe("");
			expect(homeSessionHeaderTitled(active, false)).toBe(false);
		}
	});

	it("switches to the title once trimmed conversation_name is non-empty on phone only", () => {
		const scope = scopeOf("session-1");
		const state = reduceHomeSessionHeaderFacts(
			null,
			report(factsOf({ title: "  Fix SSE reconnect  " })),
			scope,
		);
		const active = activeHomeSessionHeaderFacts(state, scope);
		expect(active?.title).toBe("Fix SSE reconnect");
		expect(homeSessionHeaderTitled(active, false)).toBe(true);
		// D12: split keeps its own header (and pane switcher) even when named.
		expect(homeSessionHeaderTitled(active, true)).toBe(false);
	});

	it("returns the SAME reference (Object.is) when reported primitives are unchanged", () => {
		const scope = scopeOf("session-1");
		const initial = reduceHomeSessionHeaderFacts(
			null,
			report(factsOf()),
			scope,
		);
		const again = reduceHomeSessionHeaderFacts(
			initial,
			report(factsOf()),
			scope,
		);
		expect(Object.is(again, initial)).toBe(true);

		// A surrounding-whitespace-only edit normalizes to the same trimmed title.
		const padded = reduceHomeSessionHeaderFacts(
			initial,
			report(factsOf({ title: `  ${initial?.title}  ` })),
			scope,
		);
		expect(Object.is(padded, initial)).toBe(true);

		// No-op clear on already-empty state also bails out.
		expect(
			Object.is(
				reduceHomeSessionHeaderFacts(
					null,
					{ type: "clear", sessionId: "session-1", computerId: "computer-1" },
					scope,
				),
				null,
			),
		).toBe(true);
	});

	it("updates reference on rename, health, waiting or degraded change", () => {
		const scope = scopeOf("session-1");
		const initial = reduceHomeSessionHeaderFacts(
			null,
			report(factsOf()),
			scope,
		);
		const renamed = reduceHomeSessionHeaderFacts(
			initial,
			report(factsOf({ title: "Generated title" })),
			scope,
		);
		expect(renamed).not.toBe(initial);
		expect(renamed?.title).toBe("Generated title");

		const workingWait = reduceHomeSessionHeaderFacts(
			renamed,
			report(factsOf({ title: "Generated title", waiting: true })),
			scope,
		);
		expect(workingWait?.waiting).toBe(true);
		expect(homeSessionHeaderTitled(workingWait, false)).toBe(true);

		const clearedByClear = reduceHomeSessionHeaderFacts(
			workingWait,
			{ type: "clear", sessionId: "session-1", computerId: "computer-1" },
			scope,
		);
		expect(clearedByClear).toBeNull();
	});

	it("ignores stale live reports and stale unmount cleanups from a previous session", () => {
		const scope2 = scopeOf("session-2");
		const current = reduceHomeSessionHeaderFacts(
			null,
			report(factsOf({ sessionId: "session-2", title: "Second chat" })),
			scope2,
		);

		// Late report from session-1 must not overwrite session-2's title.
		const afterStaleReport = reduceHomeSessionHeaderFacts(
			current,
			report(factsOf({ sessionId: "session-1", title: "Old chat" })),
			scope2,
		);
		expect(Object.is(afterStaleReport, current)).toBe(true);

		// Unmount cleanup from session-1 must NOT clear session-2's facts.
		const afterStaleClear = reduceHomeSessionHeaderFacts(
			afterStaleReport,
			{ type: "clear", sessionId: "session-1", computerId: "computer-1" },
			scope2,
		);
		expect(Object.is(afterStaleClear, current)).toBe(true);
		expect(activeHomeSessionHeaderFacts(afterStaleClear, scope2)?.title).toBe(
			"Second chat",
		);
	});

	it("reverts to chip synchronously on sessionId -> null or new sessionId BEFORE cleanup runs", () => {
		const scope1 = scopeOf("session-1");
		const state1 = reduceHomeSessionHeaderFacts(
			null,
			report(factsOf({ title: "First chat" })),
			scope1,
		);

		// 1. New chat: sessionId becomes null in render; cleanup has NOT run yet.
		const nullScope = scopeOf(null);
		const activeOnNull = activeHomeSessionHeaderFacts(state1, nullScope);
		expect(activeOnNull).toBeNull();
		expect(homeSessionHeaderTitled(activeOnNull, false)).toBe(false);
		// And session-1's later cleanup is ignored (no pointless state write).
		expect(
			reduceHomeSessionHeaderFacts(
				state1,
				{ type: "clear", sessionId: "session-1", computerId: "computer-1" },
				nullScope,
			),
		).toBe(state1);

		// 2. Direct switch session-1 -> session-2: session-1's title never matches
		//    the new scope even in the render before any effect runs.
		const scope2 = scopeOf("session-2");
		expect(activeHomeSessionHeaderFacts(state1, scope2)).toBeNull();
		// Out-of-order sequence: session-2 reports FIRST, then session-1 cleans up.
		const state2 = reduceHomeSessionHeaderFacts(
			state1,
			report(factsOf({ sessionId: "session-2", title: "Second chat" })),
			scope2,
		);
		const afterLateS1Cleanup = reduceHomeSessionHeaderFacts(
			state2,
			{ type: "clear", sessionId: "session-1", computerId: "computer-1" },
			scope2,
		);
		expect(Object.is(afterLateS1Cleanup, state2)).toBe(true);
		expect(
			activeHomeSessionHeaderFacts(afterLateS1Cleanup, scope2)?.title,
		).toBe("Second chat");
	});

	it("fences by computerId (tunnelId) so a computer switch never flashes another computer's session title", () => {
		const scopeA = scopeOf("session-1", "computer-a");
		const stateA = reduceHomeSessionHeaderFacts(
			null,
			report(factsOf({ computerId: "computer-a", title: "Computer A chat" })),
			scopeA,
		);
		expect(
			homeSessionHeaderTitled(
				activeHomeSessionHeaderFacts(stateA, scopeA),
				false,
			),
		).toBe(true);

		// Same sessionId string on a new computer (or before startup resets it):
		// selector hides computer A's title immediately in render.
		const scopeB = scopeOf("session-1", "computer-b");
		expect(activeHomeSessionHeaderFacts(stateA, scopeB)).toBeNull();

		// Late report and cleanup from computer A are both ignored under scope B.
		expect(
			reduceHomeSessionHeaderFacts(
				stateA,
				report(
					factsOf({ computerId: "computer-a", title: "Computer A renamed" }),
				),
				scopeB,
			),
		).toBe(stateA);
		expect(
			reduceHomeSessionHeaderFacts(
				stateA,
				{ type: "clear", sessionId: "session-1", computerId: "computer-a" },
				scopeB,
			),
		).toBe(stateA);

		// Even if sessionId + title are identical on B, a B-tagged report re-tags.
		const stateB = reduceHomeSessionHeaderFacts(
			stateA,
			report(factsOf({ computerId: "computer-b", title: "Computer A chat" })),
			scopeB,
		);
		expect(stateB?.computerId).toBe("computer-b");
		expect(
			homeSessionHeaderTitled(
				activeHomeSessionHeaderFacts(stateB, scopeB),
				false,
			),
		).toBe(true);
	});
});
