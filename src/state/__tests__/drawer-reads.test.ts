import { describe, expect, it } from "vitest";
import type { SessionSummary } from "@/contracts";
import { isNeedsYouSession } from "@/features/sessions/session-projection";
import { drawerRows, matchingRead, pendingVisit } from "@/state/drawer-reads";
import { createListStore } from "@/state/list-store";

const row = (
	id: string,
	overrides: Partial<SessionSummary> = {},
): SessionSummary =>
	({
		session_id: id,
		section: "active",
		pinned: false,
		conversation_name: id,
		cwd: `/home/me/${id}`,
		model_label: "anthropic/claude-opus-5",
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
		tags: [],
		...overrides,
	}) as SessionSummary;

describe("drawer-reads urgentNotice tracking", () => {
	it("clears the exact visited urgentNotice without masking a newer high-priority revision", () => {
		const store = createListStore();
		const first = row("alpha", {
			agent_unread_at_ms: 1000,
			agent_urgent_at_ms: 1000,
		});
		store.getState().applyFrame({ degraded: [], sessions: [first] });

		store.getState().beginDrawerVisit(first, "route-1", 0);
		expect(store.getState().drawerVisit).toEqual({
			sessionId: "alpha",
			routeKey: "route-1",
			reply: undefined,
			notice: 1000,
			urgentNotice: 1000,
		});

		store
			.getState()
			.recordDrawerRead("alpha", { urgentNotice: 1000 }, 0, "route-1");
		// Independent tracking: clearing urgentNotice leaves notice pending on visit
		// if only urgentNotice was recorded, and removes alpha from Needs you.
		expect(store.getState().drawerVisit).toEqual({
			sessionId: "alpha",
			routeKey: "route-1",
			reply: undefined,
			notice: 1000,
			urgentNotice: undefined,
		});
		const afterClear = drawerRows(
			store.getState().sessions,
			store.getState().drawerReads,
		);
		expect(afterClear[0]?.agent_urgent_at_ms).toBeUndefined();
		expect(afterClear[0]?.agent_unread_at_ms).toBe(1000);
		expect(isNeedsYouSession(afterClear[0] as SessionSummary)).toBe(false);

		// A newer high-priority notify revision must NOT be masked by the prior clear.
		const newer = row("alpha", {
			agent_unread_at_ms: 2000,
			agent_urgent_at_ms: 2000,
		});
		store.getState().applyFrame({ degraded: [], sessions: [newer] });
		expect(store.getState().drawerReads.has("alpha")).toBe(false);
		const afterNewer = drawerRows(
			store.getState().sessions,
			store.getState().drawerReads,
		);
		expect(afterNewer[0]?.agent_urgent_at_ms).toBe(2000);
		expect(isNeedsYouSession(afterNewer[0] as SessionSummary)).toBe(true);
	});

	it("tracks notice and urgentNotice independently when timestamps diverge", () => {
		const s = row("beta", {
			agent_unread_at_ms: 3000,
			agent_urgent_at_ms: 2000,
		});
		// Reading the urgent notice clears urgentNotice while keeping the newer baseline notice.
		expect(matchingRead(s, { notice: 1000, urgentNotice: 2000 })).toEqual({
			reply: undefined,
			notice: undefined,
			urgentNotice: 2000,
		});
		// Retiring urgentNotice from a visit preserves an unread reply or distinct notice.
		const visit = {
			sessionId: "beta",
			routeKey: "r1",
			notice: 3000,
			urgentNotice: 2000,
		};
		expect(pendingVisit(visit, { urgentNotice: 2000 })).toEqual({
			sessionId: "beta",
			routeKey: "r1",
			reply: undefined,
			notice: 3000,
			urgentNotice: undefined,
		});
		expect(
			pendingVisit(visit, { notice: 3000, urgentNotice: 2000 }),
		).toBeNull();
	});

	it("ignores urgentNotice overlays on remote rows", () => {
		const remote = row("gamma", {
			locality: "remote",
			agent_urgent_at_ms: 5000,
		});
		expect(matchingRead(remote, { urgentNotice: 5000 })).toBeNull();
	});
});
