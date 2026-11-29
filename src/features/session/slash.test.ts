import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import type { SlashCommand } from "@/contracts";
import {
	argumentHint,
	filterCommands,
	parseSlashDraft,
	settleSlashDismissal,
	slashQuery,
	slashSheetStatus,
	slashTap,
	slashTapRequest,
	tapFillsOnly,
	visibleSlashQuery,
} from "@/features/session/slash";

/**
 * The slash rules that have actually changed behaviour underneath a client.
 *
 * Only the decisions are asserted — the trigger, the ranking, and what a tap does —
 * because those are the three that have produced a defect. A test per exported
 * function would double this file and prove nothing extra.
 */

const command = (
	name: string,
	overrides: Partial<SlashCommand> = {},
): SlashCommand => ({
	name,
	description: `${name} does a thing`,
	aliases: [],
	arguments: "none",
	...overrides,
});

const catalogue: SlashCommand[] = [
	command("rename", {
		description: "Rename this conversation",
		arguments: "required",
	}),
	command("review", {
		description: "Review the working tree",
		arguments: "optional",
	}),
	command("resume", { description: "Resume a past conversation" }),
	command("cost", { description: "Show spend" }),
];

describe("the slash trigger", () => {
	it("fires only on a leading slash, and only on one line", () => {
		expect(slashQuery("/re")).toBe("re");
		expect(slashQuery("/rename my session")).toBe("rename");
		// A slash inside a sentence is prose, and a multi-line draft is never a command.
		expect(slashQuery("see /re")).toBeNull();
		expect(slashQuery("/re\nmore")).toBeNull();
		expect(slashQuery("")).toBeNull();
	});

	it("takes only the first word as the filter, and the rest as the argument", () => {
		expect(parseSlashDraft("/rename my session")).toEqual({
			command: "rename",
			args: "my session",
		});
		expect(parseSlashDraft("/cost")).toEqual({ command: "cost", args: "" });
		expect(parseSlashDraft("not a command")).toBeNull();
	});
});

describe("filtering is a ranked subsequence match", () => {
	it("finds a command by the letters a thumb can spare", () => {
		// The web client's substring test misses this, which is the improvement the
		// flow asks for rather than a divergence.
		const names = filterCommands(catalogue, "rn").map(
			(row) => row.command.name,
		);
		expect(names).toContain("rename");
	});

	it("ranks a name match above a description match", () => {
		// A reader typing two characters means the verb. A description match exists only
		// so an empty result is rare, and it must never outrank the name.
		const focused: SlashCommand[] = [
			command("inspect", { description: "cost estimate for the turn" }),
			command("cost", { description: "show the spend" }),
		];
		expect(
			filterCommands(focused, "cost").map((row) => row.command.name),
		).toEqual(["cost", "inspect"]);
	});

	it("drops a command that matches nowhere, rather than padding the list", () => {
		// `review` has no `r-e-s` subsequence: the letters are not there, so a reader
		// typing `res` must not see it. (`rename` does match, via the `s` in its own
		// description; that is the fallback tier being modestly useful.)
		const names = filterCommands(catalogue, "res").map(
			(row) => row.command.name,
		);
		expect(names[0]).toBe("resume");
		expect(names).not.toContain("review");
	});

	it("keeps the catalogue's own order when nothing is typed", () => {
		// The relay ranks its own commands; re-sorting an unsearched list throws that
		// answer away.
		expect(
			filterCommands(catalogue, "").map((row) => row.command.name),
		).toEqual(["rename", "review", "resume", "cost"]);
	});
});

/**
 * The relay's own catalogue, committed as a fixture: 46 commands, 24 of which take
 * no argument and therefore run on a tap (`fixtures/relay/http/commands.json`).
 * Read from the fixture rather than hand-written here, because the class that broke
 * is defined by the CATALOGUE, not by this file's idea of it.
 */
const CATALOGUE: SlashCommand[] = JSON.parse(
	readFileSync(
		fileURLToPath(
			new URL("../../../fixtures/relay/http/commands.json", import.meta.url),
		),
		"utf8",
	),
).body.commands;

describe("a tap sends the command it named, never the token typed so far (Q1)", () => {
	const runsImmediately = CATALOGUE.filter((c) => c.arguments === "none");

	it("covers the class that broke: every no-argument command in the relay's catalogue", () => {
		expect(runsImmediately.length).toBe(24);
		expect(CATALOGUE.length).toBe(46);
	});

	it("sends the WHOLE command for every one of them", () => {
		// The defect: the reader types `/he`, the sheet filters, they tap `/help`, and
		// the request on the wire carried `command: "he"` — the partial token — because
		// the send path re-parsed the draft ref, which React had assigned during the
		// render that preceded the tap.
		for (const entry of runsImmediately) {
			const request = slashTapRequest(entry);
			expect(request, entry.name).toEqual({
				command: entry.name,
				args: "",
			});
			// And explicitly not the prefix a reader would have typed to reach the row.
			const typedSoFar = `/${entry.name}`.slice(0, 3);
			expect(request?.command, entry.name).not.toBe(
				typedSoFar.replace("/", ""),
			);
		}
	});

	it("sends nothing for a command that takes text: that tap only fills the field", () => {
		for (const entry of CATALOGUE.filter((c) => c.arguments !== "none")) {
			expect(slashTapRequest(entry), entry.name).toBeNull();
			expect(slashTap(entry).submit, entry.name).toBe(false);
		}
	});

	it("is derived from the command, so the token typed so far cannot reach the wire", () => {
		// The claim is about the REQUEST, not about determinism: the draft the reader
		// had typed (`/he`) parses to a different command than the row they tapped, and
		// only one of the two is what a tap sends. (An earlier version of this case
		// compared `slashTapRequest(help)` with `slashTapRequest(help)` — the same call
		// with the same argument, which passes for any implementation and proved
		// nothing; review round 2, F3a.)
		const help = CATALOGUE.find((c) => c.name === "help");
		expect(help).toBeDefined();
		if (help === undefined) return;
		const tapped = slashTapRequest(help);
		const typed = parseSlashDraft("/he");
		expect(typed).toEqual({ command: "he", args: "" });
		expect(tapped).toEqual({ command: "help", args: "" });
		expect(tapped).not.toEqual(typed);
	});
});

describe("what a tap does is a property of the catalogue", () => {
	it("fills and waits for a command that takes text", () => {
		for (const args of ["required", "optional"] as const) {
			expect(tapFillsOnly(args)).toBe(true);
			expect(slashTap(command("x", { arguments: args }))).toEqual({
				fill: "/x ",
				submit: false,
			});
		}
	});

	it("runs a command that takes none", () => {
		expect(slashTap(command("cost"))).toEqual({ fill: "/cost", submit: true });
	});

	it("hints the one case where a row waits for text", () => {
		expect(argumentHint(command("x", { arguments: "required" }))).toBe("…");
		expect(argumentHint(command("x", { arguments: "optional" }))).toBeNull();
	});
});

/**
 * The slash TAP is a send, so it takes the composer as `runSend` does.
 *
 * The call site lives in a React hook (`use-composer.ts`), which the Node runner
 * cannot render; the defect it guards is a missing STATEMENT, which no rendered
 * assertion here can see either. So the source is read and the tap arm pinned:
 * the cancellation must precede the send, and `inFlight` must be held only once
 * the arm is actually going to send (agent review round 1 — a tap-cleared draft
 * could otherwise receive a transcript still in flight, annotated with the wrong
 * `dictated`/`mixed` provenance).
 */
describe("the slash tap takes the composer as a send does", () => {
	const source = readFileSync(
		fileURLToPath(new URL("./use-composer.ts", import.meta.url)),
		"utf8",
	);
	const start = source.indexOf("const slash = useCallback(");
	const end = source.indexOf("const controls = useMemo(");
	const slashArm = source.slice(start, end);

	it("reads the tap arm from the real hook, not an empty slice", () => {
		expect(start).toBeGreaterThan(-1);
		expect(end).toBeGreaterThan(start);
		expect(slashArm).toContain("sendSlashCommand(");
	});

	it("cancels an in-flight dictation before the tap sends", () => {
		const cancel = slashArm.indexOf("cancelDictationForSend()");
		const send = slashArm.indexOf("sendSlashCommand(");
		expect(
			cancel,
			"the slash tap sends without cancelDictationForSend()",
		).toBeGreaterThan(-1);
		expect(cancel, "the cancel must precede the send").toBeLessThan(send);
	});

	it("holds `inFlight` only once it will actually send", () => {
		const guard = slashArm.indexOf("if (request === null) return;");
		const hold = slashArm.indexOf("inFlight.current = true;");
		expect(guard).toBeGreaterThan(-1);
		expect(
			hold,
			"a return before the send would leak inFlight",
		).toBeGreaterThan(guard);
	});
});

describe("slashSheetStatus (the line under the rows)", () => {
	/* QA round 1, Q1: the sheet said "No matching commands" over an empty filter
	 *  while the catalogue was still being read, and again when the read failed —
	 *  a false statement about a list that had not arrived. */
	it("says loading while the first read is in flight and nothing is held", () => {
		expect(
			slashSheetStatus({ held: 0, shown: 0, loading: true, failed: false }),
		).toBe("loading");
	});

	it("says the read failed, not that nothing matched, when nothing is held", () => {
		expect(
			slashSheetStatus({ held: 0, shown: 0, loading: false, failed: true }),
		).toBe("failed");
	});

	it("keeps showing held rows through a re-read or a failed re-read", () => {
		expect(
			slashSheetStatus({ held: 5, shown: 5, loading: true, failed: false }),
		).toBeNull();
		expect(
			slashSheetStatus({ held: 5, shown: 5, loading: false, failed: true }),
		).toBeNull();
	});

	it("says no match only when a held catalogue matched nothing", () => {
		expect(
			slashSheetStatus({ held: 5, shown: 0, loading: false, failed: false }),
		).toBe("no_matches");
		/* A filter that matches nothing in a held catalogue is a fact even while a
		 *  re-read runs. */
		expect(
			slashSheetStatus({ held: 5, shown: 0, loading: true, failed: false }),
		).toBe("no_matches");
	});
});

/**
 * The dismissal the session screen keeps (operator report, 2026-11-28: the
 * Commands sheet could not be closed). The sheet's visibility is the draft, so
 * "close" cannot clear anything the reader did not choose to clear; it remembers
 * the command token that was dismissed instead. The screen's `slash` value is
 * `visibleSlashQuery(draft, dismissed)`, and an effect keeps `dismissed` honest
 * with `settleSlashDismissal`. These rules carry the acceptance walk;
 * `slash-wiring.test.ts` pins the hand-offs in the screen the Node runner can't mount.
 */
describe("dismissing the slash sheet", () => {
	/** The screen's state machine, as the screen runs it: derive, then settle. */
	const walk = () => {
		let draft = "";
		let dismissed: string | null = null;
		const settle = () => {
			dismissed = settleSlashDismissal(draft, dismissed);
		};
		return {
			type: (next: string) => {
				draft = next;
				settle();
			},
			pick: (picked: SlashCommand) => {
				const tap = slashTap(picked);
				draft = tap.fill;
				if (!tap.submit) dismissed = slashQuery(draft);
				settle();
				return slashTapRequest(picked);
			},
			/** X, backdrop and the back gesture all call the same onClose. */
			close: () => {
				const visible = visibleSlashQuery(draft, dismissed);
				if (visible !== null) dismissed = visible;
			},
			get slash() {
				return visibleSlashQuery(draft, dismissed);
			},
			get draft() {
				return draft;
			},
		};
	};

	it("opens on a bare `/`, and closing it hides the sheet but keeps the draft", () => {
		const screen = walk();
		screen.type("/");
		expect(screen.slash).toBe("");
		screen.close();
		expect(screen.slash).toBeNull();
		screen.close(); // A second close during the exit can't reopen a bare slash.
		expect(screen.slash).toBeNull();
		expect(screen.draft).toBe("/");
	});

	it("stays closed while the reader edits arguments of the dismissed command", () => {
		const screen = walk();
		screen.type("/rename ");
		screen.close();
		expect(screen.slash).toBeNull();
		screen.type("/rename m");
		expect(screen.slash).toBeNull();
		screen.type("/rename my session");
		expect(screen.slash).toBeNull();
		expect(parseSlashDraft(screen.draft)).toEqual({
			command: "rename",
			args: "my session",
		});
		screen.type("/ren my session");
		expect(screen.slash).toBe("ren");
		screen.type("/rename my session");
		expect(screen.slash).toBe("rename");
	});

	it("closes on a fill-only pick and keeps the completed draft for Send", () => {
		const screen = walk();
		screen.type("/re");
		expect(
			screen.pick(command("rename", { arguments: "optional" })),
		).toBeNull();
		expect(screen.draft).toBe("/rename ");
		expect(screen.slash).toBeNull();
		screen.type("/rename new title");
		expect(screen.slash).toBeNull();
		expect(parseSlashDraft(screen.draft)).toEqual({
			command: "rename",
			args: "new title",
		});
	});

	it("leaves an immediate pick available for retry unless the request clears the draft", () => {
		const screen = walk();
		screen.type("/co");
		expect(screen.pick(command("cost"))).toEqual({ command: "cost", args: "" });
		expect(screen.draft).toBe("/cost");
		expect(screen.slash).toBe("cost");
		// sendSlashCommand clears the draft on success only (send-slash.test.ts).
		screen.type("");
		expect(screen.slash).toBeNull();
	});

	it("reopens when the reader edits the dismissed command token", () => {
		const screen = walk();
		screen.type("/re");
		screen.close();
		expect(screen.slash).toBeNull();
		screen.type("/ren");
		expect(screen.slash).toBe("ren");
	});

	it("reopens when the draft is deleted back to the dismissed text", () => {
		const screen = walk();
		screen.type("/");
		screen.close();
		screen.type("/r");
		screen.type("/");
		expect(screen.slash).toBe("");
	});

	it("reopens on a fresh `/` after the draft was cleared", () => {
		const screen = walk();
		screen.type("/");
		screen.close();
		screen.type("");
		screen.type("/");
		expect(screen.slash).toBe("");
	});

	it("is a no-op for a draft that is not a slash draft", () => {
		const screen = walk();
		screen.type("hello");
		expect(screen.slash).toBeNull();
		expect(visibleSlashQuery("hello", null)).toBeNull();
		expect(visibleSlashQuery("/help", null)).toBe("help");
	});

	it("keeps a bare slash as the empty token, distinct from no slash", () => {
		expect(settleSlashDismissal("/", "")).toBe("");
		expect(settleSlashDismissal("/r", "")).toBeNull();
		expect(settleSlashDismissal("", "")).toBeNull();
	});
});
