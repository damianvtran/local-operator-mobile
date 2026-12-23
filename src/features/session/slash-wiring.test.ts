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
			'commands: !reply && controlPolicy.allows("slash") && composer.images.length === 0 ? withModelCommand(runtime.commands) : []',
		);
		expect(screen).toContain("commands: runtime.commands,");
		// A leading slash in a reply is neither a refused nor a runnable command.
		const hook = read("./use-composer.ts");
		expect(hook).toContain(
			"!reply && slashRefusal !== null && draftImages.length === 0 && parseKnownSlashDraft(trimmed, commands) !== null",
		);
		expect(hook).toContain(
			"!reply && payloadImages === undefined && jobId === null ? parseKnownSlashDraft(trimmed, commands) : null",
		);
	});
	it("routes only ordinary field edits through the tray hook", () => {
		const screen = read("../../../app/(app)/session/[id].tsx");
		expect(screen).toContain(
			"onDraftChange={reply ? composer.setDraft : skills.onChangeText}",
		);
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
