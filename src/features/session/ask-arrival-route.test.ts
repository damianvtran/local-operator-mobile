import { describe, expect, it } from "vitest";

import { sessionSummarySchema } from "@/contracts";
import {
	answerLocation,
	answerNavigation,
	sessionIdOfPath,
} from "./ask-arrival-route";

const row = (locality: "remote" | "local") =>
	sessionSummarySchema.parse({
		session_id: "s1",
		conversation_name: "Synthetic",
		section: "active",
		mtime: 0,
		owner_device: "synthetic-owner",
		locality,
	});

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

describe("answerLocation (shared by the push and the pop)", () => {
	it("keeps a remote conversation's owner hints, so the back branch does not drop them", () => {
		expect(answerLocation("s1", row("remote"))).toBe(
			"/session/s1?remote=1&owner=synthetic-owner",
		);
	});

	it("is the bare route for a local conversation or an unlisted one", () => {
		expect(answerLocation("s1", row("local"))).toBe("/session/s1");
		expect(answerLocation("a b", undefined)).toBe("/session/a%20b");
	});
});
