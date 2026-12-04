import { describe, expect, it } from "vitest";

import {
	recordSlashPicker,
	slashPickerDiagnostics,
} from "@/features/session/slash-diagnostics";

/* #433: the picker-decision trail is the only channel a TestFlight build has,
 *  so it must stay small and carry no content (Settings → Copy diagnostics). */
describe("slashPickerDiagnostics", () => {
	it("is null until a decision, then keeps the newest eight with time and kind", () => {
		expect(slashPickerDiagnostics()).toBeNull();
		const at = Date.UTC(2026, 11, 3, 22, 50, 1, 123);
		recordSlashPicker("app-state-inactive", "ended", at);
		expect(slashPickerDiagnostics()).toBe(
			"2026-12-03T22:50:01.123Z ended app-state-inactive",
		);
		const kinds = [
			"live",
			"ended",
			"remote",
			"live",
			"ended",
			"remote",
			"live",
			"ended",
			"remote",
			"live",
		] as const;
		for (const [i, kind] of kinds.entries())
			recordSlashPicker("draft-unread", kind, at + (i + 1) * 1000);
		const entries = slashPickerDiagnostics()?.split(", ");
		expect(entries).toHaveLength(8);
		expect(entries?.[0]).toBe("2026-12-03T22:50:04.123Z remote draft-unread");
		expect(entries?.at(-1)).toBe("2026-12-03T22:50:11.123Z live draft-unread");
	});

	/* Review round 2, M3: two successful opens (two entries each) must not
	 *  push out the refusal before them. */
	it("keeps a refusal behind two accepted opens and their presentations", () => {
		const at = Date.UTC(2026, 11, 3, 23, 0, 0, 0);
		recordSlashPicker("navigation-unfocused", "live", at);
		for (const [i, entry] of (
			["opened", "shown", "opened", "shown"] as const
		).entries())
			recordSlashPicker(entry, "live", at + (i + 1) * 1000);
		const entries = slashPickerDiagnostics()?.split(", ") ?? [];
		expect(entries.slice(-5)).toEqual([
			"2026-12-03T23:00:00.000Z live navigation-unfocused",
			"2026-12-03T23:00:01.000Z live opened",
			"2026-12-03T23:00:02.000Z live shown",
			"2026-12-03T23:00:03.000Z live opened",
			"2026-12-03T23:00:04.000Z live shown",
		]);
	});
});
