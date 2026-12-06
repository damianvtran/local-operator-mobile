import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import type { CommandAck, SessionProjection } from "@/contracts";
import {
	sessionListFrameSchema,
	sessionProjectionSchema,
} from "@/contracts/schemas.ts";
import { listStore } from "@/features/auth/connection-provider";
import { sessions } from "@/features/session/runtime";
import { remoteConversationOf } from "@/features/sessions/session-navigation";
import type { RelayEndpoints } from "@/relay";
import { installDomShim } from "@/testing/dom-shim";
import { fixtureBody } from "@/testing/fixture-relay";
import {
	checkLiveTeamSwitch,
	type LiveTeamOwner,
	liveTeamFrame,
	liveTeamOwnerKey,
	liveTeamSwitchState,
	subscribeLiveTeamSwitch,
	switchLiveTeam,
	teamArgs,
	teamReceiptAccepted,
	useLiveTeamOwner,
} from "./live-team";

const connection = vi.hoisted(() => ({
	route: { mode: "lan", baseUrl: "https://relay.invalid" },
	phase: "live" as const,
	revision: 1,
	tunnelId: "local",
}));
vi.mock("@/features/auth/connection-provider", async () => {
	const { createListStore } = await import("@/state/list-store");
	const { useStore } = await import("zustand");
	const listStore = createListStore();
	return {
		listStore,
		connectionStore: { getState: () => connection },
		useConnectionState: (select: (state: typeof connection) => unknown) =>
			select(connection),
		useListState: (
			select: (state: ReturnType<typeof listStore.getState>) => unknown,
		) => useStore(listStore, select),
	};
});
vi.mock("@/features/session/runtime", async () => {
	const { createProjectionStore } = await import("@/state/projection-store");
	return { sessions: createProjectionStore() };
});

const accepted = {
	ok: true,
	detail: "Accepted",
	refused: false,
	tone: "success",
} as const;

function makeOwner(frame: ReturnType<LiveTeamOwner["read"]>) {
	const command = vi.fn().mockResolvedValue(accepted);
	const owner: LiveTeamOwner = {
		scope: { revision: 1, tunnelId: "local", sessionId: "session" },
		client: { command } as unknown as RelayEndpoints,
		pid: 12,
		kind: "daemon",
		frame: { team: "old", busy: false },
		read: () => frame,
	};
	return { owner, command };
}

const catalogue = [{ name: "promote" }, { name: "clear" }];

describe("live team command", () => {
	it("escapes exact catalogue names; only the separate clear action sends a verb", async () => {
		const { owner, command } = makeOwner({ team: "old", busy: false });
		for (const choice of ["promote", "clear", null]) {
			await switchLiveTeam(owner, choice, catalogue);
			checkLiveTeamSwitch(owner, true);
		}
		expect(command.mock.calls).toEqual([
			["session", { op: "slash_result", command: "team", args: "=promote" }],
			["session", { op: "slash_result", command: "team", args: "=clear" }],
			["session", { op: "slash_result", command: "team", args: "clear" }],
		]);
		expect(
			["=clear", "chart anything", "team\n", "x;hi", "-name", ""].map(teamArgs),
		).toEqual(Array(6).fill(null));
	});

	it("does not send off the offered scope, while busy, or for the current or an unlisted team", async () => {
		for (const frame of [
			null,
			{ team: "old", busy: true },
			{ team: "promote", busy: false },
		]) {
			const { owner, command } = makeOwner(frame);
			await switchLiveTeam(owner, "promote", catalogue);
			expect(command).not.toHaveBeenCalled();
		}
		const { owner, command } = makeOwner({ team: "old", busy: false });
		await switchLiveTeam(owner, "unlisted", catalogue);
		expect(command).not.toHaveBeenCalled();
	});

	it("holds the same owner's POST and readback across unsubscribe, reconnect, and another surface", async () => {
		const { owner, command } = makeOwner(null);
		let frame: ReturnType<LiveTeamOwner["read"]> = owner.frame;
		owner.read = () => frame;
		const state = (candidate: LiveTeamOwner) =>
			liveTeamSwitchState(candidate.client, liveTeamOwnerKey(candidate));
		let finish!: (ack: CommandAck) => void;
		command.mockImplementationOnce(
			() =>
				new Promise<CommandAck>((resolve) => {
					finish = resolve;
				}),
		);
		const listener = vi.fn();
		const close = subscribeLiveTeamSwitch(
			owner.client,
			liveTeamOwnerKey(owner),
			listener,
		);
		const pending = switchLiveTeam(owner, "promote", catalogue);
		expect(listener).toHaveBeenCalledTimes(1);
		close();
		frame = null;
		await switchLiveTeam(owner, "clear", catalogue);
		const reopened = { ...owner, scope: { ...owner.scope }, read: () => frame };
		frame = owner.frame;
		const stop = subscribeLiveTeamSwitch(
			reopened.client,
			liveTeamOwnerKey(reopened),
			listener,
		);
		try {
			expect(state(reopened)).toEqual({ kind: "sending", choice: "promote" });
			await switchLiveTeam(reopened, "clear", catalogue);
			expect(command).toHaveBeenCalledTimes(1);
			for (const other of [
				{ ...owner, client: makeOwner(owner.frame).owner.client },
				{ ...owner, scope: { ...owner.scope, revision: 2 } },
				{ ...owner, scope: { ...owner.scope, tunnelId: "other" } },
				{ ...owner, scope: { ...owner.scope, sessionId: "other" } },
				{ ...owner, pid: 99 },
				{ ...owner, kind: "other" },
			])
				expect(state(other)).toBeNull();
			frame = null; // The receipt alone cannot release exclusion.
			finish(accepted);
			await pending;
			expect(state(reopened)).toEqual({ kind: "waiting", choice: "promote" });
			checkLiveTeamSwitch(reopened, true);
			expect(state(reopened)?.kind).toBe("waiting");
			frame = owner.frame;
			await switchLiveTeam(reopened, "clear", catalogue);
			expect(command).toHaveBeenCalledTimes(1);
			frame = { team: "promote", busy: false };
			checkLiveTeamSwitch(reopened);
			expect(state(reopened)).toBeNull();
			await switchLiveTeam(reopened, "clear", catalogue);
			expect(command).toHaveBeenCalledTimes(2);
		} finally {
			stop();
		}
	});

	it("admits a reopened listed owner only after fresh local proof and rejects a captured press after recall reverses", async () => {
		const { owner, command } = makeOwner(null);
		const sid = owner.scope.sessionId;
		const projection = sessionProjectionSchema.parse({
			...sessionProjectionSchema.parse(
				fixtureBody("sse/sse-projection-live-idle.json"),
			),
			session_id: sid,
			pid: owner.pid,
			effective_identity: { speaker: "", team: "", role_of_speaker: "" },
		});
		const local = sessionListFrameSchema.parse({
			sessions: [
				{
					session_id: sid,
					section: "active",
					conversation_name: "Reopened",
					mtime: 1,
				},
			],
			degraded: [],
		});
		const remote = {
			...local,
			sessions: local.sessions.map((row) => ({
				...row,
				locality: "remote" as const,
			})),
		};
		const dom = installDomShim();
		const root = createRoot(dom.container as Element);
		const mounted: { current: LiveTeamOwner | null } = { current: null };
		function Screen() {
			mounted.current = useLiveTeamOwner(
				sid,
				{
					source: {
						endpoints: owner.client,
						reason: "ok",
						fromOrigin: false,
						baseUrl: null,
					},
					projection,
					turnActionsReady: true,
					canActOnVisit: () => true,
				},
				"listed",
			);
			return null;
		}
		try {
			sessions.getState().applyFrame(sid, projection, true, owner.scope);
			await act(async () => root.render(createElement(Screen)));
			expect(remoteConversationOf(undefined, "1")).toBe(true);
			expect(mounted.current).toBeNull();
			await act(async () =>
				listStore.getState().applyFrame(local, 1, undefined, "cache"),
			);
			expect(mounted.current).toBeNull();
			await act(async () => listStore.getState().applyFrame(remote));
			expect(mounted.current).toBeNull();
			await act(async () => listStore.getState().applyFrame(local));
			expect(remoteConversationOf(local.sessions[0], "1")).toBe(false);
			const recalled = mounted.current;
			if (!recalled)
				throw new Error("Live listed session did not expose Change team");
			expect(recalled.read()).toEqual({ team: "", busy: false });
			await act(async () => {
				listStore.getState().applyFrame(remote);
				await switchLiveTeam(recalled, "promote", catalogue);
			});
			expect(command).not.toHaveBeenCalled();
			expect(mounted.current).toBeNull();
		} finally {
			await act(async () => root.unmount());
			listStore.getState().reset();
			sessions.getState().reset();
			dom.dispose();
		}
	});

	it("treats old, durable and stale frames as unknown, not unbound", () => {
		const explicit = {
			pid: 12,
			streaming: false,
			activity: "",
			pending: null,
			effective_identity: { speaker: "", team: "", role_of_speaker: "" },
		} as SessionProjection;
		expect(liveTeamFrame(explicit)).toEqual({ team: "", busy: false });
		for (const frame of [
			{ ...explicit, effective_identity: undefined },
			{ ...explicit, pid: 0 },
			{ ...explicit, heartbeat_stale: true },
		]) {
			expect(liveTeamFrame(frame)).toBeNull();
		}
	});

	it("treats false, neutral and untyped receipt branches distinctly", () => {
		const ambiguous: CommandAck = { ok: true, detail: "No verdict" };
		expect(teamReceiptAccepted(accepted)).toBe(true);
		expect(teamReceiptAccepted({ ...accepted, refused: true })).toBe(false);
		expect(teamReceiptAccepted({ ...accepted, tone: "neutral" })).toBe(false);
		expect(teamReceiptAccepted(ambiguous)).toBe(false);
	});
});
