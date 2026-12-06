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
		const store = read("../../state/catalogue-store.ts");
		expect(hook).toContain(
			"store.fetchCommands(scope, endpoints, { force: forceCatalogue })",
		);
		/* The catalogue's OWN in-flight and failure flags now live in the shared
		 *  scoped `catalogueStore` (`catalogue-store.ts`) rather than session-local
		 *  state, so the slash sheet still distinguishes loading, failed, and empty. */
		expect(store).toContain("loading: true,");
		expect(store).toContain("loading: false, failed: true,");
		expect(store).toContain("loading: false, failed: false,");
		expect(hook).toContain(
			"commandsLoading: ownsProjection ? catalogue.commands.loading : false,",
		);
		expect(hook).toContain(
			"commandsFailed: ownsProjection ? catalogue.commands.failed : false,",
		);
	});

	it("is handed to the sheet by the session screen", () => {
		const screen = read("../../../app/(app)/session/[id].tsx");
		const sheet = screen.slice(screen.indexOf("<SlashSheet"));
		const props = sheet.slice(0, sheet.indexOf("/>"));
		expect(props).toContain("loading={runtime.commandsLoading}");
		expect(props).toContain("failed={runtime.commandsFailed}");
	});

	/* The mounted native-host test drives the hook and real Sheet. Pin the
	 * remaining route boundary here: storage writes cannot use the input path. */
	it("only arms from the composer edit path, and every reader sees the visit's query", () => {
		const screen = read("../../../app/(app)/session/[id].tsx");
		const sheet = screen.slice(screen.indexOf("<SlashSheet"));
		const props = sheet.slice(0, sheet.indexOf("/>"));
		expect(screen).toContain(
			'useSlashPicker({ sessionId, focused, allowed: controlPolicy.allows("slash"), draftReady: composer.draftReady,',
		);
		/* The diagnostic's session kind reads the same facts as the policy and
		 *  the header's Ended dot (#433). */
		expect(screen).toContain(
			'kind: remoteConversation ? "remote" : headerHealth(runtime.projection, runtime.link) === "ended" ? "ended" : "live", draft: composer.draft, onEdit: skills.onChangeText, })',
		);
		expect(screen).toContain("onDraftChange={slashPicker.edit}");
		expect(screen).toContain("const slash = slashPicker.query;");
		expect(props).toContain("visible={slash !== null}");
		expect(props).toContain("onClose={slashPicker.close}");
		expect(props).toContain("returnFocus={slashPicker.returnFocus}");
		/* #433 review round 2, M3: the trail records the native presentation. */
		expect(props).toContain("onShown={slashPicker.shown}");
		/* A dismissed sheet must not hold the read-receipt gate nor pin the card. */
		expect(screen).toContain("slash: slash !== null,");
		expect(screen).toContain("slashQuery={slash}");
	});

	it("closes on an applied fill-only pick, not on an in-flight refusal or instant pick", () => {
		const sheet = read("./components/slash-sheet.tsx");
		const hook = read("./use-composer.ts");
		const screen = read("../../../app/(app)/session/[id].tsx");
		expect(sheet).toContain("onPress={() => onPick(command)}");
		expect(hook).toContain(
			"if (inFlight.current) return; setDraft(tap.fill); if (!tap.submit) { onFillOnly(tap.fill); return; }",
		);
		const props = screen.slice(screen.indexOf("<SlashSheet"));
		const pick = props.slice(0, props.indexOf("/>"));
		expect(pick).toContain("composer.slash(command, slashPicker.close)");
	});

	it("keeps the Sheet mounted through close and gives it the composer focus fallback", () => {
		const composer = read("./components/composer.tsx");
		const sheet = read("./components/slash-sheet.tsx");
		expect(composer).toContain("{slashSheet}");
		expect(sheet).toContain("<Sheet visible={visible} onClose={onClose}");
		expect(sheet).toContain(
			"returnFocusTestID={returnFocus ? CONTROL.composerInput : undefined}",
		);
	});
});
