import { describe, expect, it } from "vitest";
import { activityCounts, activityCountsLabel } from "./activity-counts";

describe("activityCounts", () => {
	const facts = {
		tasks: { open: 2, total: 5 },
		agents: { running: 1, total: 6 },
	};

	it("reads done/total tasks, running/total agents and the queue, in that order", () => {
		const counts = activityCounts(facts, 2);
		expect(counts.map((count) => [count.kind, count.text])).toEqual([
			["tasks", "3/5"],
			["agents", "1/6"],
			["queued", "2"],
		]);
		/* The words the capsules and the queued chip used to show are the
		 *  accessible name: the glyphs are not announced. */
		expect(activityCountsLabel(counts)).toBe(
			"Tasks 3/5, Agents 1/6, 2 queued messages",
		);
	});

	it("omits a list that does not exist, and keeps a zero that is a fact", () => {
		expect(
			activityCounts(
				{ tasks: { open: 0, total: 0 }, agents: { running: 0, total: 0 } },
				0,
			),
		).toEqual([]);
		expect(activityCounts({ tasks: null, agents: null }, 0)).toEqual([]);
		/* All done, none running: still facts about a list that exists. */
		expect(
			activityCounts(
				{ tasks: { open: 0, total: 4 }, agents: { running: 0, total: 3 } },
				0,
			).map((count) => count.text),
		).toEqual(["4/4", "0/3"]);
	});

	it("keeps the queue count when the tasks/agents counts yield to a pending card", () => {
		/* The host passes `null` facts while a pending card owns the slot (UX
		 *  U12); the queue shows nowhere else, so it must survive that. */
		expect(activityCounts(null, 1).map((count) => count.kind)).toEqual([
			"queued",
		]);
		expect(activityCountsLabel(activityCounts(null, 1))).toBe(
			"1 queued message",
		);
	});
});
