import { describe, expect, it } from "vitest";
import {
	openAgentTarget,
	splitChildFromValue,
} from "@/features/session/subagent-split-hook";

/**
 * The phone-push vs tablet-split fork a subagent tap takes (PR #417 agent
 * review round 1, m3): it had only the state-marker test and the hook-forced
 * frames, and a fork that silently pushed on a tablet (or split on a phone)
 * would have passed both.
 */
describe("openAgentTarget", () => {
	it("opens the child beside the conversation when the layout splits", () => {
		expect(openAgentTarget(true, "6714def86197", "job-run")).toEqual({
			kind: "split",
			jobId: "job-run",
		});
	});

	it("pushes the child's route on a phone", () => {
		expect(openAgentTarget(false, "6714def86197", "job-run")).toEqual({
			kind: "push",
			href: "/session/6714def86197/agent/job-run",
		});
	});
});

describe("splitChildFromValue", () => {
	it("reads a job id and treats blank or absent as nothing selected", () => {
		expect(splitChildFromValue("job-run")).toBe("job-run");
		expect(splitChildFromValue("  job-run ")).toBe("job-run");
		expect(splitChildFromValue("")).toBeNull();
		expect(splitChildFromValue("   ")).toBeNull();
		expect(splitChildFromValue(null)).toBeNull();
	});
});
