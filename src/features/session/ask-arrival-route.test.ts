import { describe, expect, it } from "vitest";

import { answerNavigation, sessionIdOfPath } from "./ask-arrival-route";

describe("sessionIdOfPath", () => {
	it("names the conversation for its screen and for what sits under it", () => {
		expect(sessionIdOfPath("/session/s1")).toBe("s1");
		expect(sessionIdOfPath("/session/s1/")).toBe("s1");
		expect(sessionIdOfPath("/session/s1/agent/job-7")).toBe("s1");
		expect(sessionIdOfPath("/session/s1/video")).toBe("s1");
		expect(sessionIdOfPath("/session/a%20b")).toBe("a b");
	});

	it("is null off the conversation routes", () => {
		expect(sessionIdOfPath("/")).toBeNull();
		expect(sessionIdOfPath("/notifications")).toBeNull();
		expect(sessionIdOfPath("/sessions/s1")).toBeNull();
	});
});

describe("answerNavigation (the banner's Answer)", () => {
	it("stays on the conversation's own screen", () => {
		expect(answerNavigation("/session/s1", "s1")).toBe("stay");
		expect(answerNavigation("/session/s1/", "s1")).toBe("stay");
	});

	it("goes back from a sub-screen of the same conversation instead of staying put", () => {
		expect(answerNavigation("/session/s1/agent/job-7", "s1")).toBe("back");
		expect(answerNavigation("/session/s1/video", "s1")).toBe("back");
	});

	it("pushes from anywhere else, including another conversation's sub-screen", () => {
		expect(answerNavigation("/", "s1")).toBe("push");
		expect(answerNavigation("/notifications", "s1")).toBe("push");
		expect(answerNavigation("/session/s2", "s1")).toBe("push");
		expect(answerNavigation("/session/s2/agent/job-7", "s1")).toBe("push");
	});
});
