import { describe, expect, it } from "vitest";

import type { SessionSummary } from "@/contracts";
import { createListStore } from "@/state/list-store";

function makeSession(
	id: string,
	overrides: Partial<SessionSummary> = {},
): SessionSummary {
	return {
		session_id: id,
		section: "active",
		pinned: false,
		conversation_name: `Session ${id}`,
		cwd: "/Users/dev/project",
		model_label: "claude-sonnet-4",
		streaming: false,
		needs_attention: false,
		unseen: false,
		pending_kind: "",
		leaving: "",
		updating: "",
		subagents_running: 0,
		subagents_queued: 0,
		todos_open: 0,
		mtime: 1_700_000_000,
		completion_kind: "",
		...overrides,
	};
}

describe("listStore sessionsById O(1) index", () => {
	it("starts empty and populates on applyFrame", () => {
		const store = createListStore();
		expect(store.getState().sessionsById.size).toBe(0);

		const a = makeSession("sess-a");
		const b = makeSession("sess-b", { streaming: true });
		store.getState().applyFrame({
			sessions: [a, b],
			degraded: [],
			digest: "d1",
		});

		const byId = store.getState().sessionsById;
		expect(byId.size).toBe(2);
		expect(byId.get("sess-a")).toBe(a);
		expect(byId.get("sess-b")).toBe(b);
		expect(byId.get("missing")).toBeUndefined();
	});

	it("replaces a starting row with its named runtime exactly once", () => {
		const store = createListStore();
		const starting = makeSession("new", { conversation_name: "" });
		const named = makeSession("new", { conversation_name: "Review the plan" });
		const other = makeSession("other", {
			conversation_name: "Review the plan",
		});
		store.getState().applyFrame({ sessions: [starting], degraded: [] });
		store.getState().applyFrame({
			sessions: [starting, named, other],
			degraded: [],
			digest: "named",
		});
		expect(store.getState().sessions).toEqual([named, other]);
		expect(store.getState().sessionsById.get("new")).toBe(named);
		store.getState().applyDelta({
			base_digest: "named",
			digest: "live",
			upsert: [{ ...named, streaming: true }],
			remove: [],
		});
		expect(store.getState().sessions).toEqual([
			{ ...named, streaming: true },
			other,
		]);
	});

	it("preserves Map identity on identical frames and confirmUnchanged", () => {
		const store = createListStore();
		const a = makeSession("sess-a");
		store.getState().applyFrame({
			sessions: [a],
			degraded: [],
			digest: "d1",
		});
		const firstMap = store.getState().sessionsById;

		// Structurally identical frame must keep both sessions[] and sessionsById.
		store.getState().applyFrame({
			sessions: [makeSession("sess-a")],
			degraded: [],
			digest: "d1",
		});
		expect(store.getState().sessionsById).toBe(firstMap);

		expect(store.getState().confirmUnchanged("d1")).toBe(true);
		expect(store.getState().sessionsById).toBe(firstMap);
	});

	it("preserves unchanged SessionSummary object identity when another session updates or reorders", () => {
		const store = createListStore();
		const a = makeSession("sess-a");
		const b = makeSession("sess-b");
		store.getState().applyFrame({
			sessions: [a, b],
			degraded: [],
			digest: "d1",
		});

		const heldA = store.getState().sessionsById.get("sess-a");

		// Frame mutates sess-b and moves it ahead of sess-a.
		store.getState().applyFrame({
			sessions: [
				makeSession("sess-b", { streaming: true, conversation_name: "Busy B" }),
				makeSession("sess-a"),
			],
			degraded: [],
			digest: "d2",
		});

		expect(store.getState().sessionsById.get("sess-a")).toBe(heldA);
		expect(store.getState().sessionsById.get("sess-b")?.streaming).toBe(true);
		expect(store.getState().sessionsById.get("sess-b")?.conversation_name).toBe(
			"Busy B",
		);
	});

	it("maintains sessionsById across applyDelta upserts, removes, and reorders", () => {
		const store = createListStore();
		const a = makeSession("sess-a");
		const b = makeSession("sess-b");
		store.getState().applyFrame({
			sessions: [a, b],
			degraded: [],
			digest: "d1",
		});
		const heldA = store.getState().sessionsById.get("sess-a");

		const c = makeSession("sess-c", { needs_attention: true });
		const ok = store.getState().applyDelta({
			base_digest: "d1",
			digest: "d2",
			upsert: [c],
			remove: ["sess-b"],
			order: ["sess-c", "sess-a"],
		});
		expect(ok).toBe(true);

		const byId = store.getState().sessionsById;
		expect(byId.size).toBe(2);
		expect(byId.get("sess-a")).toBe(heldA);
		expect(byId.get("sess-b")).toBeUndefined();
		expect(byId.get("sess-c")).toBe(c);
	});

	it("clears sessionsById on reset", () => {
		const store = createListStore();
		store.getState().applyFrame({
			sessions: [makeSession("sess-a")],
			degraded: [],
			digest: "d1",
		});
		expect(store.getState().sessionsById.size).toBe(1);

		store.getState().reset();
		expect(store.getState().sessionsById.size).toBe(0);
		expect(store.getState().sessionsById.get("sess-a")).toBeUndefined();
	});
});
