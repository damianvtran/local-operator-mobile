import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * SOURCE CHECK on how the session screen feeds the slash sheet its catalogue
 * state (QA round 1, Q1).
 *
 * The sheet's loading and failed lines are tested on the component
 * (`slash-sheet.test.tsx`) and the decision on `slashSheetStatus`, but the
 * screen never passed `loading`, so in the app the sheet said "No matching
 * commands" while `GET /api/commands` was held, and again when it failed. The
 * hook has no Node renderer here (`vitest.config.ts`), so the two hand-offs are
 * pinned in source: the read records its own failure, and the screen passes
 * both facts on.
 */
const read = (path: string) =>
	readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8").replace(
		/\s+/g,
		" ",
	);

describe("the slash sheet's catalogue state", () => {
	it("is recorded by the commands read: a null answer is a failed read", () => {
		const hook = read("./use-session.ts");
		expect(hook).toContain("setCommandsFailed(commandList === null);");
		/* The catalogue's OWN in-flight flag. The session's `loading` is cleared
		 *  by the first stream frame (it means "no frame yet"), so a held
		 *  `GET /api/commands` still read "No matching commands" on top of it —
		 *  measured on the web export with the request held. */
		expect(hook).toContain("setCommandsLoading(true);");
		expect(hook).toContain("if (!cancelled) setCommandsLoading(false);");
		expect(hook).toContain(
			"commandsLoading: ownsProjection ? commandsLoading : false,",
		);
		expect(hook).toContain(
			"commandsFailed: ownsProjection ? commandsFailed : false,",
		);
	});

	it("is handed to the sheet by the session screen", () => {
		const screen = read("../../../app/(app)/session/[id].tsx");
		const sheet = screen.slice(screen.indexOf("<SlashSheet"));
		const props = sheet.slice(0, sheet.indexOf("/>"));
		expect(props).toContain("loading={runtime.commandsLoading}");
		expect(props).toContain("failed={runtime.commandsFailed}");
	});

	/* The screen cannot be mounted by this runner, so the three hand-offs that
	 * make the sheet dismissible are pinned in source; the behaviour itself is
	 * walked in `slash.test.ts` ("dismissing the slash sheet"). */
	it("can be dismissed: onClose remembers the token and one `slash` feeds every reader", () => {
		const screen = read("../../../app/(app)/session/[id].tsx");
		const sheet = screen.slice(screen.indexOf("<SlashSheet"));
		const props = sheet.slice(0, sheet.indexOf("/>"));
		expect(props).not.toContain("onClose={() => undefined}");
		expect(props).toContain(
			"if (slash !== null) setSlashDismissedToken(slash);",
		);
		expect(props).toContain("visible={slash !== null}");
		expect(screen).toContain(
			"visibleSlashQuery(composer.draft, slashDismissedToken)",
		);
		/* A dismissed sheet must not hold the read-receipt gate nor pin the card. */
		expect(screen).toContain("slash: slash !== null,");
		expect(screen).toContain("slashQuery={slash}");
		expect(screen).toContain("settleSlashDismissal(composer.draft, dismissed)");
	});

	it("dismisses only an applied fill-only pick, using the new draft, not the pre-pick token", () => {
		const sheet = read("./components/slash-sheet.tsx");
		const hook = read("./use-composer.ts");
		const screen = read("../../../app/(app)/session/[id].tsx");
		expect(sheet).toContain("onPress={() => onPick(command)}");
		expect(hook).toContain(
			"if (inFlight.current) return; setDraft(tap.fill); if (!tap.submit) { onFillOnly(tap.fill); return; }",
		);
		const props = screen.slice(screen.indexOf("<SlashSheet"));
		const pick = props.slice(0, props.indexOf("/>"));
		expect(pick).toContain(
			"composer.slash(command, (fill) => setSlashDismissedToken(slashQuery(fill)), )",
		);
	});

	it("keeps the Sheet mounted through close and gives it the composer focus fallback", () => {
		const composer = read("./components/composer.tsx");
		const sheet = read("./components/slash-sheet.tsx");
		expect(composer).toContain("{slashSheet}");
		expect(sheet).toContain("<Sheet visible={visible} onClose={onClose}");
		expect(sheet).toContain("returnFocusTestID={CONTROL.composerInput}");
	});
});
