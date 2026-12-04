import { describe, expect, it } from "vitest";

import {
	recordSlashRefusal,
	slashPickerDiagnostics,
} from "@/features/session/slash-diagnostics";

/* #433: the refused-open trail is the only channel a TestFlight build has, so
 *  it must stay small and carry no content (Settings → Copy diagnostics). */
describe("slashPickerDiagnostics", () => {
	it("is null until a refusal, then keeps the newest five with time and kind", () => {
		expect(slashPickerDiagnostics()).toBeNull();
		const at = Date.UTC(2026, 11, 3, 22, 50, 1, 123);
		recordSlashRefusal("app-state-inactive", "ended", at);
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
		] as const;
		for (const [i, kind] of kinds.entries())
			recordSlashRefusal("draft-unread", kind, at + (i + 1) * 1000);
		const entries = slashPickerDiagnostics()?.split(", ");
		expect(entries).toHaveLength(5);
		expect(entries?.[0]).toBe("2026-12-03T22:50:04.123Z remote draft-unread");
		expect(entries?.at(-1)).toBe("2026-12-03T22:50:08.123Z live draft-unread");
	});
});
