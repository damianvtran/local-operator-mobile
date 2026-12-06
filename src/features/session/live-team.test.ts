import { describe, expect, it, vi } from "vitest";
import type { CommandAck, SessionProjection } from "@/contracts";
import type { RelayEndpoints } from "@/relay";
import {
	type LiveTeamOwner,
	liveTeamCommand,
	liveTeamFrame,
	teamArgs,
	teamReceiptAccepted,
} from "./live-team";

vi.mock("@/features/auth/connection-provider", () => ({}));
vi.mock("@/features/session/runtime", () => ({}));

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
			await liveTeamCommand(owner, choice, catalogue);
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

	it("does not send off the offered scope, while busy, or for the current or an unlisted team", () => {
		for (const frame of [
			null,
			{ team: "old", busy: true },
			{ team: "promote", busy: false },
		]) {
			const { owner, command } = makeOwner(frame);
			expect(liveTeamCommand(owner, "promote", catalogue)).toBeNull();
			expect(command).not.toHaveBeenCalled();
		}
		const { owner, command } = makeOwner({ team: "old", busy: false });
		expect(liveTeamCommand(owner, "unlisted", catalogue)).toBeNull();
		expect(command).not.toHaveBeenCalled();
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
