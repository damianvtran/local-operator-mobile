import { describe, expect, it } from "vitest";
import type { TranscriptEntry } from "@/contracts";
import { newestTurnCarriesLiveness } from "./startup-live-bar";

const row = (
	id: string,
	kind: TranscriptEntry["kind"],
	over: Partial<TranscriptEntry> = {},
): TranscriptEntry =>
	({
		id,
		kind,
		text: "",
		tool_call_id: "",
		tool_name: "",
		tool_state: "interrupted",
		summary: "",
		intent: "",
		diff_added: 0,
		diff_removed: 0,
		elapsed_s: 0,
		error: "",
		details: {},
		images: [],
		final: true,
		text_complete: true,
		...over,
	}) as TranscriptEntry;

describe("newestTurnCarriesLiveness", () => {
	const user = row("u1", "user", { text: "go" });

	it("is false with no rows and with only the opening user row", () => {
		expect(newestTurnCarriesLiveness([])).toBe(false);
		expect(newestTurnCarriesLiveness([user])).toBe(false);
	});

	it("is true once the newest turn has a tool, reasoning or streamed text row", () => {
		expect(
			newestTurnCarriesLiveness([
				user,
				row("t", "tool", { tool_name: "bash" }),
			]),
		).toBe(true);
		expect(newestTurnCarriesLiveness([user, row("r", "reasoning")])).toBe(true);
		expect(
			newestTurnCarriesLiveness([user, row("a", "assistant", { text: "hi" })]),
		).toBe(true);
	});

	it("ignores rows that are not the model working: notices, blank placeholders, steers", () => {
		expect(
			newestTurnCarriesLiveness([
				user,
				row("n", "notice", { text: "warning" }),
				row("a", "assistant"),
				row("s", "steer", { text: "also" }),
			]),
		).toBe(false);
	});

	it("reads the NEWEST turn only: an older turn's answer does not carry a new prompt", () => {
		expect(
			newestTurnCarriesLiveness([
				user,
				row("a", "assistant", { text: "done" }),
				row("u2", "user", { text: "and now?" }),
			]),
		).toBe(false);
	});
});
