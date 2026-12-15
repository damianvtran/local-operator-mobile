import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * The wiring of slash commands into the ONE autocomplete tray (`$skill` and a
 * leading `/word` share it): the screen feeds the held catalogue to the tray and
 * the composer's send path, the field edits go through the tray's caret hook, and
 * the old Commands sheet is gone.
 *
 * Asserted over the source, as `skills-wiring.test.ts` does: the screen reaches
 * `uniwind`, which the Node host cannot import.
 */
const read = (path: string) =>
	readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8").replace(
		/\s+/g,
		" ",
	);

describe("slash commands use the skill tray", () => {
	it("feeds the held command catalogue to the tray and the send path", () => {
		const screen = read("../../../app/(app)/session/[id].tsx");
		expect(screen).toContain(
			'commands: controlPolicy.allows("slash") ? runtime.commands : [],',
		);
		expect(screen).toContain("commands: runtime.commands,");
	});
	it("routes the field's edits through the tray hook", () => {
		const screen = read("../../../app/(app)/session/[id].tsx");
		expect(screen).toContain("onDraftChange={skills.onChangeText}");
		expect(screen).not.toContain("useSlashPicker");
	});
	it("no longer mounts the Commands sheet", () => {
		const screen = read("../../../app/(app)/session/[id].tsx");
		const composer = read("./components/composer.tsx");
		expect(screen).not.toContain("SlashSheet");
		expect(screen).not.toContain("slashSheet");
		expect(composer).not.toContain("slashSheet");
		expect(composer).not.toContain("slashQuery");
	});
	it("the sheet, the picker and the visit diagnostics are deleted", () => {
		expect(() => read("./components/slash-sheet.tsx")).toThrow();
		expect(() => read("./use-slash-picker.ts")).toThrow();
	});
});
