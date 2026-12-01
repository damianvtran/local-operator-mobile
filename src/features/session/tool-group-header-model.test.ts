import { describe, expect, it } from "vitest";

import type { TranscriptEntry } from "@/contracts";
import { revealTarget } from "@/features/session/find";
import {
	detectSingleActionFamily,
	entryReceiptFamily,
} from "@/features/session/fold-model";
import { groupContainment } from "@/features/session/group-containment";
import {
	ACTIVE_ELAPSED_REVEAL_S,
	buildToolGroupHeader,
	dedupeIntents,
	formatToolGroupDuration,
	normalizeIntent,
	toolGroupAccessibleName,
} from "@/features/session/tool-group-header-model";
import {
	barPhrases,
	condensePlan,
	factsOverRows,
	groupPlan,
	singleReceiptSenderOf,
	syncSegmentStartAnchors,
} from "@/features/session/turn-condensing";

const row = (
	over: Partial<TranscriptEntry> & Pick<TranscriptEntry, "id" | "kind">,
): TranscriptEntry => ({
	text: "",
	tool_call_id: "",
	tool_name: "",
	tool_state: "done",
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
});

const user = (id: string, text = "Check the repository") =>
	row({ id, kind: "user", text });
const answer = (id: string, text = "All done.") =>
	row({ id, kind: "assistant", text });
const streaming = (id: string, text = "Working on it") =>
	row({ id, kind: "assistant", text, final: false, text_complete: false });
const tool = (id: string, name = "read", over: Partial<TranscriptEntry> = {}) =>
	row({
		id,
		kind: "tool",
		tool_name: name,
		tool_call_id: `call-${id}`,
		tool_state: "done",
		elapsed_s: 0,
		...over,
	});

describe("tool-group-header-model: normalization and duration formatting", () => {
	it("normalizes whitespace and trailing punctuation without altering tense", () => {
		expect(normalizeIntent("  Checking   Anthropic IPO...  ")).toBe(
			"Checking Anthropic IPO",
		);
		expect(normalizeIntent("Reading config…")).toBe("Reading config");
		expect(normalizeIntent("Running tests:")).toBe("Running tests");
		expect(normalizeIntent("   ...")).toBeNull();
		expect(normalizeIntent(null)).toBeNull();
	});

	it("deduplicates intents case-insensitively in chronological order", () => {
		expect(
			dedupeIntents([
				"Reading config.",
				"reading config",
				null,
				"Running tests...",
				"Running tests",
			]),
		).toEqual(["Reading config", "Running tests"]);
	});

	it("formats compact durations cleanly without trailing 0s/0m", () => {
		expect(ACTIVE_ELAPSED_REVEAL_S).toBe(10);
		expect(formatToolGroupDuration(10)).toBe("10s");
		expect(formatToolGroupDuration(45)).toBe("45s");
		expect(formatToolGroupDuration(69)).toBe("1m 9s");
		expect(formatToolGroupDuration(120)).toBe("2m");
		expect(formatToolGroupDuration(3600)).toBe("1h");
		expect(formatToolGroupDuration(3900)).toBe("1h 5m");
	});
});

describe("tool-group-header-model: 3-state active-turn vs finished-turn tense", () => {
	it("State 1 (segmentActive === true): shows live present-tense intent + shimmer + timer eligibility", () => {
		const res = buildToolGroupHeader({
			segmentActive: true,
			turnActive: true,
			intents: ["Reading config", "Checking test failures"],
			activeTool: { intent: "Checking test failures", displayName: "bash" },
			steps: 2,
			durationS: 4,
			singleFamily: "commands",
		});
		expect(res).toEqual({
			label: "Checking test failures",
			kind: "active-intent",
			showShimmer: true,
			allowLiveElapsed: true,
		});
	});

	it("State 1 (segmentActive === true): falls back to Working when active tool has no intent, and Thinking in an inter-tool gap", () => {
		const working = buildToolGroupHeader({
			segmentActive: true,
			turnActive: true,
			intents: [],
			activeTool: { intent: null, displayName: "bash" },
			steps: 1,
			durationS: 0,
		});
		expect(working).toEqual({
			label: "Working",
			kind: "active-fallback",
			showShimmer: true,
			allowLiveElapsed: true,
		});

		const thinkingGap = buildToolGroupHeader({
			segmentActive: true,
			turnActive: true,
			intents: ["Reading config"],
			activeTool: null,
			steps: 1,
			durationS: 2,
		});
		expect(thinkingGap).toEqual({
			label: "Thinking",
			kind: "thinking-gap",
			showShimmer: true,
			allowLiveElapsed: true,
		});
	});

	it("State 1 (active wait tool): displays wait intent or falls back to 'Waiting for jobs' — never bare Thinking", () => {
		const withIntent = buildToolGroupHeader({
			segmentActive: true,
			turnActive: true,
			intents: ["Reading config", "Waiting for coder"],
			activeTool: {
				toolName: "wait",
				intent: "Waiting for coder",
				displayName: "wait",
			},
			steps: 2,
			durationS: 5,
		});
		expect(withIntent).toEqual({
			label: "Waiting for coder",
			kind: "active-intent",
			showShimmer: true,
			allowLiveElapsed: true,
		});

		// Older backend with null/empty intent on `wait`: MUST say "Waiting for jobs",
		// never stale prior intent, "Working", or bare "Thinking".
		const withoutIntent = buildToolGroupHeader({
			segmentActive: true,
			turnActive: true,
			intents: ["Reading config"],
			activeTool: {
				toolName: "wait",
				intent: null,
				displayName: "wait",
			},
			steps: 2,
			durationS: 5,
		});
		expect(withoutIntent).toEqual({
			label: "Waiting for jobs",
			kind: "active-fallback",
			showShimmer: true,
			allowLiveElapsed: true,
		});
		expect(withoutIntent.label).not.toBe("Thinking");
		expect(withoutIntent.label).not.toBe("Working");
		expect(withoutIntent.label).not.toBe("Reading config");
	});

	it("State 2 (segmentActive === false && turnActive === true): dimmed, no shimmer/timer, keeps present-tense latestIntent", () => {
		const earlier = buildToolGroupHeader({
			segmentActive: false,
			turnActive: true,
			intents: ["Reading config", "Scanning logs"],
			steps: 2,
			durationS: 6,
			singleFamily: "files",
		});
		expect(earlier).toEqual({
			label: "Scanning logs",
			kind: "turn-active-intent",
			showShimmer: false,
			allowLiveElapsed: false,
		});

		// Single peer receipt still renders `Message from <name>` even mid-turn.
		const receipt = buildToolGroupHeader({
			segmentActive: false,
			turnActive: true,
			intents: [],
			steps: 0,
			durationS: null,
			receiptSender: "Ada",
		});
		expect(receipt).toEqual({
			label: "Message from Ada",
			kind: "settled-receipt",
			showShimmer: false,
			allowLiveElapsed: false,
		});
	});

	it("State 3 (turnActive === false): strictly past tense — NEVER leaves present-participle -ing intents", () => {
		// Known duration >= 1s -> `Worked for <duration>` (never the `-ing` intent!)
		const withDuration = buildToolGroupHeader({
			segmentActive: false,
			turnActive: false,
			intents: ["Checking Anthropic IPO reporting"],
			steps: 4,
			durationS: 14,
			singleFamily: "files",
		});
		expect(withDuration).toEqual({
			label: "Worked for 14s",
			kind: "settled-summary",
			showShimmer: false,
			allowLiveElapsed: false,
		});
		expect(withDuration.label).not.toContain("Checking");

		// Rounded minutes + Steered prefix.
		expect(
			buildToolGroupHeader({
				segmentActive: false,
				turnActive: false,
				intents: ["Running suite"],
				steps: 5,
				durationS: 120,
				steered: true,
			}).label,
		).toBe("Steered · Worked for 2m");

		// Duration unknown/zero -> clean past-tense single-family prose.
		expect(
			buildToolGroupHeader({
				segmentActive: false,
				turnActive: false,
				intents: ["Reading files"],
				steps: 4,
				durationS: 0,
				singleFamily: "files",
			}).label,
		).toBe("Explored 4 files");
		expect(
			buildToolGroupHeader({
				segmentActive: false,
				turnActive: false,
				intents: ["Running commands"],
				steps: 3,
				durationS: null,
				singleFamily: "commands",
			}).label,
		).toBe("Ran 3 commands");
		expect(
			buildToolGroupHeader({
				segmentActive: false,
				turnActive: false,
				intents: ["Editing files"],
				steps: 2,
				durationS: 0.4,
				singleFamily: "edits",
			}).label,
		).toBe("Edited 2 files");
		expect(
			buildToolGroupHeader({
				segmentActive: false,
				turnActive: false,
				steps: 1,
				durationS: 0,
				singleFamily: "web",
			}).label,
		).toBe("Searched the web");
		expect(
			buildToolGroupHeader({
				segmentActive: false,
				turnActive: false,
				steps: 2,
				durationS: 0,
				singleFamily: "web",
			}).label,
		).toBe("Ran 2 web searches");
		expect(
			buildToolGroupHeader({
				segmentActive: false,
				turnActive: false,
				steps: 2,
				durationS: 0,
				singleFamily: "searches",
			}).label,
		).toBe("Ran 2 searches");
		expect(
			buildToolGroupHeader({
				segmentActive: false,
				turnActive: false,
				steps: 2,
				durationS: 0,
				singleFamily: "tasks",
			}).label,
		).toBe("Ran 2 tasks");

		// Mixed family or partial -> `Worked · N steps` / `Worked · N+ steps`.
		expect(
			buildToolGroupHeader({
				segmentActive: false,
				turnActive: false,
				intents: ["Investigating outage"],
				steps: 3,
				durationS: 0,
				singleFamily: null,
			}).label,
		).toBe("Worked · 3 steps");
		expect(
			buildToolGroupHeader({
				segmentActive: false,
				turnActive: false,
				steps: 7,
				durationS: 20,
				partial: true,
			}).label,
		).toBe("Worked · 7+ steps");

		// Single peer/bridge receipt.
		expect(
			buildToolGroupHeader({
				segmentActive: false,
				turnActive: false,
				steps: 0,
				durationS: 0,
				receiptSender: "Release Bot",
			}).label,
		).toBe("Message from Release Bot");
	});

	it("accessible name omits failure tallies and includes optional headline & live timer", () => {
		expect(
			toolGroupAccessibleName({
				label: "Checking build",
				headline: "Fix CI",
				liveElapsedText: "14s",
			}),
		).toBe("Fix CI: Checking build, 14s");
		expect(
			toolGroupAccessibleName({
				label: "Worked for 12s",
				headline: "",
			}),
		).toBe("Worked for 12s");
	});
});

describe("single-tier condensing: immediate tool #1, failed-tool rollup, and 3-state integration", () => {
	it("rolls failed, error, interrupted, and refused tool calls into ONE unified tool group (never splits)", () => {
		const entries: TranscriptEntry[] = [
			user("u1", "Fix the failing checks"),
			tool("t1", "read", {
				tool_state: "done",
				elapsed_s: 1,
				intent: "Reading config",
			}),
			tool("t2", "bash", {
				tool_state: "failed",
				error: "exit code 1",
				elapsed_s: 2,
				intent: "Running unit tests",
			}),
			tool("t3", "edit", {
				tool_state: "done",
				elapsed_s: 1,
				intent: "Patching retry logic",
			}),
			tool("t4", "bash", {
				tool_state: "failed",
				error: "timeout",
				elapsed_s: 3,
				intent: "Re-running integration tests",
			}),
			tool("t5", "bash", {
				tool_state: "running",
				elapsed_s: 1,
				intent: "Retrying test suite",
			}),
		];

		const plan = condensePlan({
			entries,
			expanded: new Set(),
			latch: new Map(),
			live: true,
		});

		const bars = plan.items.filter((item) => item.kind === "bar");
		expect(bars).toHaveLength(1);
		expect(bars[0]).toMatchObject({
			id: "turn-bar-u1",
			turnKey: "u1",
			segmentActive: true,
			turnActive: true,
		});
		expect(bars[0]?.facts.steps).toBe(5);
		expect(bars[0]?.facts.failed).toBe(2);
		expect(plan.bars[0]?.hiddenIds).toEqual(["t1", "t2", "t3", "t4", "t5"]);

		// Expanding shows all 5 rows flat directly under depth 1 (no nested FoldBar).
		const opened = condensePlan({
			entries,
			expanded: new Set(["u1"]),
			latch: plan.latch,
			live: true,
		});
		expect(opened.items.some((item) => item.kind === "fold")).toBe(false);
		expect(opened.items.map((item) => item.id)).toEqual([
			"u1",
			"turn-bar-u1",
			"t1",
			"t2",
			"t3",
			"t4",
			"t5",
		]);
		const depth = groupContainment(opened.items, opened.turns, [], opened.bars);
		for (const id of ["t1", "t2", "t3", "t4", "t5"]) {
			expect(depth.get(id)).toBe(1);
		}
	});

	it("also rolls interrupted tool calls and Bridge refusals into the same group without splitting", () => {
		const entries: TranscriptEntry[] = [
			user("u1"),
			tool("t1", "read", { tool_state: "done", elapsed_s: 1 }),
			tool("t2", "bash", { tool_state: "interrupted", elapsed_s: 2 }),
			tool("t3", "bridge", {
				tool_state: "failed",
				elapsed_s: 1,
				details: {
					bridge_row: { op: "post", outcome: "refused", code: "denied" },
				} as TranscriptEntry["details"],
			}),
			tool("t4", "read", { tool_state: "done", elapsed_s: 1 }),
			answer("a1"),
		];
		const plan = condensePlan({
			entries,
			expanded: new Set(),
			latch: new Map(),
			live: false,
		});
		const bars = plan.items.filter((item) => item.kind === "bar");
		expect(bars).toHaveLength(1);
		expect(plan.bars[0]?.hiddenIds).toEqual(["t1", "t2", "t3", "t4"]);
	});

	it("condenses immediately from tool #1 with stable key across tool #1 -> #3 -> live/durable handoff -> settled", () => {
		// Tool #1 live (`tc-c1`).
		const f1 = condensePlan({
			entries: [
				user("u1"),
				tool("tc-c1", "read", {
					tool_call_id: "c1",
					tool_state: "running",
					intent: "Reading README",
				}),
			],
			expanded: new Set(),
			latch: new Map(),
			live: true,
		});
		const bar1 = f1.items.find((item) => item.kind === "bar");
		expect(bar1).toMatchObject({
			id: "turn-bar-u1",
			turnKey: "u1",
			segmentActive: true,
			turnActive: true,
		});

		// Tool #1 becomes durable (`m:c1`) + tools #2 and #3 arrive.
		const f2 = condensePlan({
			entries: [
				user("u1"),
				tool("m:c1", "read", {
					tool_call_id: "c1",
					tool_state: "done",
					elapsed_s: 1,
					intent: "Reading README",
				}),
				tool("tc-c2", "grep", {
					tool_call_id: "c2",
					tool_state: "done",
					elapsed_s: 2,
					intent: "Searching usages",
				}),
				tool("tc-c3", "read", {
					tool_call_id: "c3",
					tool_state: "running",
					intent: "Inspecting tests",
				}),
			],
			expanded: new Set(),
			latch: f1.latch,
			live: true,
		});
		const bar2 = f2.items.find((item) => item.kind === "bar");
		expect(bar2?.id).toBe("turn-bar-u1");
		expect(bar2?.turnKey).toBe("u1");
		expect(bar2?.facts.steps).toBe(3);

		// Closing answer settles -> SAME bar id/key, transitions smoothly to past tense.
		const f3 = condensePlan({
			entries: [
				user("u1"),
				tool("m:c1", "read", {
					tool_call_id: "c1",
					tool_state: "done",
					elapsed_s: 1,
					intent: "Reading README",
				}),
				tool("m:c2", "grep", {
					tool_call_id: "c2",
					tool_state: "done",
					elapsed_s: 2,
					intent: "Searching usages",
				}),
				tool("m:c3", "read", {
					tool_call_id: "c3",
					tool_state: "done",
					elapsed_s: 2,
					intent: "Inspecting tests",
				}),
				answer("a1", "Done."),
			],
			expanded: new Set(),
			latch: f2.latch,
			live: false,
		});
		const bar3 = f3.items.find((item) => item.kind === "bar");
		expect(bar3).toMatchObject({
			id: "turn-bar-u1",
			turnKey: "u1",
			segmentActive: false,
			turnActive: false,
		});
		expect(
			buildToolGroupHeader({
				segmentActive: bar3!.segmentActive,
				turnActive: bar3!.turnActive,
				intents: bar3!.facts.intents,
				steps: bar3!.facts.steps,
				durationS: bar3!.facts.durationS,
				singleFamily: bar3!.facts.singleFamily,
			}).label,
		).toBe("Worked for 5s");
	});

	it("enforces all 3 tense states across a multi-segment turn from active -> streaming -> finished", () => {
		// Mid-turn: earlier tool group before mid-turn prose + live tool group at tail.
		const midTurn = condensePlan({
			entries: [
				user("u1"),
				tool("t1", "read", {
					tool_state: "done",
					elapsed_s: 3,
					intent: "Inspecting schema",
				}),
				answer("mid", "Found the schema mismatch; running the migration."),
				tool("t2", "bash", {
					tool_state: "running",
					elapsed_s: 1,
					intent: "Running migration",
				}),
			],
			expanded: new Set(),
			latch: new Map(),
			live: true,
		});
		const midBars = midTurn.items.filter((item) => item.kind === "bar");
		expect(midBars).toHaveLength(2);
		// Earlier segment inside still-running turn: State 2 (dimmed, keeps present-tense intent).
		expect(midBars[0]).toMatchObject({
			segmentActive: false,
			turnActive: true,
		});
		expect(
			buildToolGroupHeader({
				segmentActive: midBars[0]!.segmentActive,
				turnActive: midBars[0]!.turnActive,
				intents: midBars[0]!.facts.intents,
				steps: midBars[0]!.facts.steps,
				durationS: midBars[0]!.facts.durationS,
			}),
		).toMatchObject({
			label: "Inspecting schema",
			showShimmer: false,
			allowLiveElapsed: false,
		});
		// Live tail segment: State 1 (shimmering present-tense intent + live timer).
		expect(midBars[1]).toMatchObject({
			segmentActive: true,
			turnActive: true,
		});
		expect(
			buildToolGroupHeader({
				segmentActive: midBars[1]!.segmentActive,
				turnActive: midBars[1]!.turnActive,
				intents: midBars[1]!.facts.intents,
				activeTool: midBars[1]!.facts.activeTool,
				steps: midBars[1]!.facts.steps,
				durationS: midBars[1]!.facts.durationS,
			}),
		).toMatchObject({
			label: "Running migration",
			showShimmer: true,
			allowLiveElapsed: true,
		});

		// Streaming closing answer: both tool groups are State 2 until answer settles.
		const streamingEnd = condensePlan({
			entries: [
				user("u1"),
				tool("t1", "read", {
					tool_state: "done",
					elapsed_s: 3,
					intent: "Inspecting schema",
				}),
				answer("mid", "Found the schema mismatch; running the migration."),
				tool("t2", "bash", {
					tool_state: "done",
					elapsed_s: 4,
					intent: "Running migration",
				}),
				streaming("a2", "Migration complete"),
			],
			expanded: new Set(),
			latch: midTurn.latch,
			live: true,
		});
		const streamBars = streamingEnd.items.filter((item) => item.kind === "bar");
		expect(streamBars.map((b) => [b.segmentActive, b.turnActive])).toEqual([
			[false, true],
			[false, true],
		]);

		// Closing answer settles: BOTH bars flip immediately to State 3 (strictly past tense).
		const finished = condensePlan({
			entries: [
				user("u1"),
				tool("t1", "read", {
					tool_state: "done",
					elapsed_s: 3,
					intent: "Inspecting schema",
				}),
				answer("mid", "Found the schema mismatch; running the migration."),
				tool("t2", "bash", {
					tool_state: "done",
					elapsed_s: 4,
					intent: "Running migration",
				}),
				answer("a2", "Migration complete."),
			],
			expanded: new Set(),
			latch: streamingEnd.latch,
			live: true, // even before `live` flips false, settled closing answer ends the turn
		});
		const doneBars = finished.items.filter((item) => item.kind === "bar");
		expect(doneBars.map((b) => [b.segmentActive, b.turnActive])).toEqual([
			[false, false],
			[false, false],
		]);
		expect(
			doneBars.map(
				(b) =>
					buildToolGroupHeader({
						segmentActive: b.segmentActive,
						turnActive: b.turnActive,
						intents: b.facts.intents,
						steps: b.facts.steps,
						durationS: b.facts.durationS,
						singleFamily: b.facts.singleFamily,
					}).label,
			),
		).toEqual(["Worked for 3s", "Worked for 4s"]);
	});

	it("keeps media artifacts, error notices, ask records, user_run, and prose outside tool groups", () => {
		const entries: TranscriptEntry[] = [
			user("u1"),
			tool("t1", "read", { elapsed_s: 1 }),
			tool("img", "generate_image", { elapsed_s: 4 }),
			tool("bang", "bash", { details: { user_run: true }, elapsed_s: 1 }),
			row({
				id: "err",
				kind: "notice",
				text: "Rate limited",
				details: { severity: "error" },
			}),
			row({ id: "ask", kind: "ask_response", text: "Yes" }),
			tool("t2", "bash", { elapsed_s: 2 }),
			answer("a1"),
		];
		const plan = condensePlan({
			entries,
			expanded: new Set(),
			latch: new Map(),
			live: false,
		});
		const visibleIds = plan.items
			.filter((item) => item.kind === "entry")
			.map((item) => item.id);
		expect(visibleIds).toEqual(["u1", "img", "bang", "err", "ask", "a1"]);
		expect(plan.items.filter((item) => item.kind === "bar")).toHaveLength(2);
	});

	it("keeps between-call assistant prose visible and splits tool groups around text while merging blank assistant rows", () => {
		const entries: TranscriptEntry[] = [
			user("u1"),
			answer("p0", "I'll start by reading the config."),
			tool("t1", "read", { elapsed_s: 1, intent: "Reading config" }),
			row({ id: "blank", kind: "assistant", text: "   " }),
			tool("t2", "grep", { elapsed_s: 2, intent: "Searching call sites" }),
			answer("p1", "Dispatching the coder now."),
			tool("t3", "task", {
				tool_state: "running",
				elapsed_s: 1,
				intent: "Delegating implementation",
			}),
		];

		// Active turn: both prose updates stay visible outside the two tool groups.
		const active = condensePlan({
			entries,
			expanded: new Set(),
			latch: new Map(),
			live: true,
		});
		expect(active.items.map((item) => `${item.kind}:${item.id}`)).toEqual([
			"entry:u1",
			"entry:p0",
			"bar:turn-bar-u1",
			"entry:p1",
			"bar:fold-bar-fold:call:call-t3",
		]);
		expect(active.bars.map((b) => [...b.hiddenIds])).toEqual([
			["t1", "blank", "t2"],
			["t3"],
		]);

		// Settled turn: both prose updates still stay visible around the two settled groups.
		const settledEntries: TranscriptEntry[] = [
			...entries.slice(0, -1),
			tool("t3", "task", {
				tool_state: "done",
				elapsed_s: 4,
				intent: "Delegating implementation",
			}),
			answer("p2", "All finished."),
		];
		const settled = condensePlan({
			entries: settledEntries,
			expanded: new Set(),
			latch: active.latch,
			live: false,
		});
		expect(
			settled.items
				.filter((item) => item.kind === "entry")
				.map((item) => item.id),
		).toEqual(["u1", "p0", "p1", "p2"]);
		expect(settled.bars).toHaveLength(2);
	});

	it("rolls picture-only read calls into the tool group with image refs while keeping media generators outside", () => {
		const entries: TranscriptEntry[] = [
			user("u1"),
			tool("t1", "read", { elapsed_s: 1, intent: "Reading config" }),
			tool("t2", "read", {
				elapsed_s: 1,
				intent: "Inspecting screenshot",
				images: [{ index: 0, mime_type: "image/png" }],
			}),
			tool("t3", "bash", { elapsed_s: 2, intent: "Checking dimensions" }),
			tool("gen", "generate_image", {
				elapsed_s: 5,
				images: [{ index: 0, mime_type: "image/png" }],
			}),
			tool("vid", "bash", {
				elapsed_s: 2,
				videos: [{ index: 0, mime_type: "video/mp4" }],
			} as Partial<TranscriptEntry>),
			answer("a1"),
		];
		const plan = condensePlan({
			entries,
			expanded: new Set(),
			latch: new Map(),
			live: false,
		});
		// t1, t2 (image read), and t3 stay ONE unified tool group; gen and vid stay outside!
		expect(plan.bars).toHaveLength(1);
		expect(plan.bars[0]?.hiddenIds).toEqual(["t1", "t2", "t3"]);
		expect(plan.bars[0]?.facts.images).toEqual([
			{ entryId: "t2", index: 0, mimeType: "image/png" },
		]);
		expect(
			plan.items.filter((item) => item.kind === "entry").map((item) => item.id),
		).toEqual(["u1", "gen", "vid", "a1"]);
	});

	it("carries active wait toolName through condensePlan so Wait never falls back to bare Thinking", () => {
		const plan = condensePlan({
			entries: [
				user("u1"),
				tool("t1", "read", {
					tool_state: "done",
					elapsed_s: 1,
					intent: "Reading spec",
				}),
				tool("t2", "wait", {
					tool_state: "running",
					elapsed_s: 3,
					intent: "",
				}),
			],
			expanded: new Set(),
			latch: new Map(),
			live: true,
		});
		const bar = plan.items.find((item) => item.kind === "bar");
		expect(bar?.segmentActive).toBe(true);
		expect(bar?.facts.activeTool?.toolName).toBe("wait");
		expect(
			buildToolGroupHeader({
				segmentActive: bar!.segmentActive,
				turnActive: bar!.turnActive,
				intents: bar!.facts.intents,
				activeTool: bar!.facts.activeTool,
				steps: bar!.facts.steps,
				durationS: bar!.facts.durationS,
			}).label,
		).toBe("Waiting for jobs");
	});

	it("detects single action family cleanly and returns null on mixed or unmapped tools", () => {
		expect(
			detectSingleActionFamily([tool("a", "read"), tool("b", "grep")]),
		).toBe("files");
		expect(
			detectSingleActionFamily([tool("a", "edit"), tool("b", "apply_patch")]),
		).toBe("edits");
		expect(
			detectSingleActionFamily([tool("a", "read"), tool("b", "bash")]),
		).toBeNull();
		expect(detectSingleActionFamily([tool("a", "send")])).toBeNull();
	});

	it("anchors active segment start instants monotonically without resetting between tools", () => {
		const p1 = condensePlan({
			entries: [
				user("u1"),
				tool("t1", "read", { tool_state: "running", elapsed_s: 0 }),
			],
			expanded: new Set(),
			latch: new Map(),
			live: true,
		});
		const g1 = groupPlan({
			items: p1.items,
			expanded: new Set(),
			latch: new Map(),
		});
		const a1 = syncSegmentStartAnchors(new Map(), g1.items, 100_000);
		expect(a1.get("u1")).toBe(100_000);

		// 6s later, tool 1 done and tool 2 running: anchor MUST NOT reset forward.
		const p2 = condensePlan({
			entries: [
				user("u1"),
				tool("t1", "read", { tool_state: "done", elapsed_s: 3 }),
				tool("t2", "bash", { tool_state: "running", elapsed_s: 0 }),
			],
			expanded: new Set(),
			latch: p1.latch,
			live: true,
		});
		const g2 = groupPlan({
			items: p2.items,
			expanded: new Set(),
			latch: g1.latch,
		});
		const a2 = syncSegmentStartAnchors(a1, g2.items, 106_000);
		expect(a2.get("u1")).toBe(100_000);

		// Rejoin on an already-elapsed active segment seeds start in the past.
		const rejoin = condensePlan({
			entries: [
				user("u2"),
				tool("r1", "read", { tool_state: "done", elapsed_s: 8 }),
				tool("r2", "bash", { tool_state: "running", elapsed_s: 6 }),
			],
			expanded: new Set(),
			latch: new Map(),
			live: true,
		});
		const aRejoin = syncSegmentStartAnchors(new Map(), rejoin.items, 200_000);
		expect(aRejoin.get("u2")).toBe(186_000);

		// Settling drops the anchor cleanly.
		const settled = condensePlan({
			entries: [
				user("u1"),
				tool("t1", "read", { tool_state: "done", elapsed_s: 3 }),
				answer("a1"),
			],
			expanded: new Set(),
			latch: p2.latch,
			live: false,
		});
		const aDone = syncSegmentStartAnchors(a2, settled.items, 110_000);
		expect(aDone.has("u1")).toBe(false);
	});

	it("rolls mid-turn context compaction into ONE unified tool group while keeping post-answer compaction visible", () => {
		const compaction = (id: string, text = "Context compacted") =>
			row({ id, kind: "compaction", text });

		// Active mid-turn: [tool 1, compaction, tool 2 (running)] -> ONE tool group.
		const activeEntries: TranscriptEntry[] = [
			user("u1", "Analyze the full codebase"),
			tool("t1", "read", {
				tool_state: "done",
				elapsed_s: 2,
				intent: "Reading source tree",
			}),
			compaction("c1"),
			tool("t2", "bash", {
				tool_state: "running",
				elapsed_s: 1,
				intent: "Running full suite",
			}),
		];

		const activePlan = condensePlan({
			entries: activeEntries,
			expanded: new Set(),
			latch: new Map(),
			live: true,
		});
		const activeBars = activePlan.items.filter((item) => item.kind === "bar");
		expect(activeBars).toHaveLength(1);
		expect(activeBars[0]?.facts.steps).toBe(2);
		expect(activePlan.bars[0]?.hiddenIds).toEqual(["t1", "c1", "t2"]);
		expect(
			activePlan.items.some(
				(item) => item.kind === "entry" && item.entry.id === "c1",
			),
		).toBe(false);

		// Expanding renders t1, c1, t2 in exact chronological order inside the group.
		const expandedPlan = condensePlan({
			entries: activeEntries,
			expanded: new Set(["u1"]),
			latch: activePlan.latch,
			live: true,
		});
		const openEntries = expandedPlan.items.filter(
			(item) => item.kind === "entry" && item.inOpenGroup === true,
		);
		expect(
			openEntries.map((item) => (item.kind === "entry" ? item.entry.id : "")),
		).toEqual(["t1", "c1", "t2"]);

		// Settled turn with mid-turn compaction + standalone post-answer /compact:
		// mid-turn c1 stays rolled into the single tool group, closing answer a1
		// settles the turn, and post-answer c2 stays visible outside any bar.
		const settledEntries: TranscriptEntry[] = [
			user("u1", "Analyze the full codebase"),
			tool("t1", "read", { tool_state: "done", elapsed_s: 2 }),
			compaction("c1"),
			tool("t2", "bash", { tool_state: "done", elapsed_s: 3 }),
			answer("a1", "Everything passed."),
			compaction("c2", "Manual /compact"),
		];
		const settledPlan = condensePlan({
			entries: settledEntries,
			expanded: new Set(),
			latch: new Map(),
			live: false,
		});
		expect(
			settledPlan.items.map((item) =>
				item.kind === "bar" ? `bar:${item.turnKey}` : item.id,
			),
		).toEqual(["u1", "bar:u1", "a1", "c2"]);
		const settledBar = settledPlan.items.find((item) => item.kind === "bar");
		expect(settledBar?.kind === "bar" && settledBar.turnActive).toBe(false);
		expect(settledBar?.kind === "bar" && settledBar.facts.steps).toBe(2);
	});

	it("keeps tools condensed across reasoning/image-read when peers are non-contiguous (R-MAJOR-1)", () => {
		const peer = (id: string) =>
			row({ id, kind: "peer_message", text: "ping" });
		const reasoning = (id: string) =>
			row({ id, kind: "reasoning", text: "planning" });

		const entries: TranscriptEntry[] = [
			user("u1", "Audit the screenshot"),
			peer("p1"),
			reasoning("r1"),
			tool("t1", "read", {
				tool_state: "done",
				elapsed_s: 1,
				images: [{ index: 0, mime_type: "image/png" }],
			}),
			peer("p2"),
			tool("t2", "bash", { tool_state: "done", elapsed_s: 2 }),
			answer("a1", "Checked."),
		];

		const plan = condensePlan({
			entries,
			expanded: new Set(),
			latch: new Map(),
			live: false,
		});
		const grouped = groupPlan({
			items: plan.items,
			expanded: new Set(),
			latch: new Map(),
		});

		const bars = grouped.items.filter((item) => item.kind === "bar");
		expect(bars).toHaveLength(1);
		expect(grouped.groups).toHaveLength(0);
		expect(bars[0]?.facts.steps).toBe(2);
		expect(bars[0]?.facts.images).toEqual([
			{ entryId: "t1", index: 0, mimeType: "image/png" },
		]);
		expect(
			grouped.items.map((item) =>
				item.kind === "bar" ? `bar:${item.turnKey}` : item.id,
			),
		).toEqual(["u1", "bar:u1", "a1"]);
	});

	it("does not dissolve an expanded active TurnBar when 2 peers arrive mid-turn (R-MAJOR-1)", () => {
		const peer = (id: string) =>
			row({ id, kind: "peer_message", text: "status update" });
		const expanded = new Set(["u1"]);

		const beforeEntries: TranscriptEntry[] = [
			user("u1", "Check tests"),
			tool("t1", "bash", { tool_state: "done", elapsed_s: 1 }),
			tool("t2", "read", { tool_state: "done", elapsed_s: 1 }),
		];
		const beforePlan = condensePlan({
			entries: beforeEntries,
			expanded,
			latch: new Map(),
			live: true,
		});
		const beforeGrouped = groupPlan({
			items: beforePlan.items,
			expanded,
			latch: new Map(),
		});
		expect(
			beforeGrouped.items.map((item) => `${item.kind}:${item.id}`),
		).toEqual(["entry:u1", "bar:turn-bar-u1", "entry:t1", "entry:t2"]);

		const afterEntries: TranscriptEntry[] = [
			...beforeEntries,
			peer("p1"),
			peer("p2"),
		];
		const afterPlan = condensePlan({
			entries: afterEntries,
			expanded,
			latch: beforePlan.latch,
			live: true,
		});
		const afterGrouped = groupPlan({
			items: afterPlan.items,
			expanded,
			latch: beforeGrouped.latch,
		});
		// Expanded TurnBar("u1") stays mounted & open; trailing peers form QuietGroupBar below.
		expect(afterGrouped.items.map((item) => `${item.kind}:${item.id}`)).toEqual(
			[
				"entry:u1",
				"bar:turn-bar-u1",
				"entry:t1",
				"entry:t2",
				"group:quiet-group-qg:p1",
			],
		);
	});

	it("refreshes latched facts.images[].entryId and barView.hiddenIds across live -> durable handoff (R-MAJOR-2)", () => {
		const liveEntries: TranscriptEntry[] = [
			user("u1", "Inspect the screenshot"),
			tool("tc-c1", "bash", {
				tool_call_id: "c1",
				tool_state: "done",
				elapsed_s: 2,
			}),
			tool("tc-img1", "read", {
				tool_call_id: "c-img1",
				tool_state: "done",
				elapsed_s: 1,
				images: [{ index: 0, mime_type: "image/png" }],
			}),
			answer("a1", "Done."),
		];
		const livePlan = condensePlan({
			entries: liveEntries,
			expanded: new Set(),
			latch: new Map(),
			live: false,
		});
		expect(livePlan.latch.has("u1")).toBe(true);
		expect(livePlan.bars[0]?.facts.images?.[0]?.entryId).toBe("tc-img1");

		// Durable history replaces live tc-* IDs with durable <msg>:<call> IDs.
		const durableEntries: TranscriptEntry[] = [
			user("u1", "Inspect the screenshot"),
			tool("m2:c1", "bash", {
				tool_call_id: "c1",
				tool_state: "done",
				elapsed_s: 2,
			}),
			tool("m99:c-img1", "read", {
				tool_call_id: "c-img1",
				tool_state: "done",
				elapsed_s: 1,
				images: [{ index: 0, mime_type: "image/png" }],
			}),
			answer("a1", "Done."),
		];
		const durablePlan = condensePlan({
			entries: durableEntries,
			expanded: new Set(),
			latch: livePlan.latch,
			live: false,
		});
		const durableGrouped = groupPlan({
			items: durablePlan.items,
			expanded: new Set(),
			latch: new Map(),
		});

		const durableBar = durablePlan.items.find((item) => item.kind === "bar");
		expect(durableBar?.kind === "bar" && durableBar.facts.images).toEqual([
			{ entryId: "m99:c-img1", index: 0, mimeType: "image/png" },
		]);
		expect(durableBar?.kind === "bar" && durableBar.facts.steps).toBe(2);
		expect(durablePlan.bars[0]?.hiddenIds).toEqual(["m2:c1", "m99:c-img1"]);

		// Find-in-Transcript / revealTarget resolves the durable ID inside the latched bar.
		expect(
			revealTarget(
				{
					items: durableGrouped.items,
					turns: durablePlan.turns,
					bars: durablePlan.bars,
					groups: durableGrouped.groups,
				},
				new Set(),
				"m2:c1",
			),
		).toEqual({ kind: "turn", turnKey: "u1" });

		// Cap-drive invariance: even after rows slide off the tail, durable IDs persist.
		const slidPlan = condensePlan({
			entries: [user("u1", "Inspect the screenshot"), answer("a1", "Done.")],
			expanded: new Set(),
			latch: durablePlan.latch,
			live: false,
		});
		const slidBar = slidPlan.items.find((item) => item.kind === "bar");
		expect(slidBar?.kind === "bar" && slidBar.facts.images?.[0]?.entryId).toBe(
			"m99:c-img1",
		);
	});

	it("rolls subagent_message (even without details.direction) and non-error hub_message notices into ONE tool group while keeping unstamped parent_message launch visible", () => {
		const entries: TranscriptEntry[] = [
			user("u1", "Coordinate subagents"),
			tool("t1", "read", { tool_state: "done", elapsed_s: 1 }),
			row({
				id: "sm1",
				kind: "subagent_message",
				text: "Subagent finished step 1",
				details: {},
			}),
			row({
				id: "hm1",
				kind: "notice",
				custom_type: "hub_message",
				text: "Hub update",
				details: { severity: "warning" },
			}),
			tool("t2", "bash", { tool_state: "done", elapsed_s: 2 }),
			answer("a1", "All subagents complete."),
		];
		const plan = condensePlan({
			entries,
			expanded: new Set(),
			latch: new Map(),
			live: false,
		});
		const bars = plan.items.filter((item) => item.kind === "bar");
		expect(bars).toHaveLength(1);
		expect(bars[0]?.facts.steps).toBe(2);
		expect(plan.bars[0]?.hiddenIds).toEqual(["t1", "sm1", "hm1", "t2"]);

		// Unstamped legacy parent_message launch rows stay visible outside tool groups.
		const withLaunch = condensePlan({
			entries: [
				user("u1", "Start"),
				tool("t1", "read", { tool_state: "done", elapsed_s: 1 }),
				row({
					id: "pm-launch",
					kind: "parent_message",
					text: "Parent launch prompt",
					details: {},
				}),
				tool("t2", "bash", { tool_state: "done", elapsed_s: 1 }),
				answer("a1", "Done."),
			],
			expanded: new Set(),
			latch: new Map(),
			live: false,
		});
		expect(
			withLaunch.items.map((item) =>
				item.kind === "bar" ? `bar:${item.turnKey}` : item.id,
			),
		).toEqual(["u1", "bar:u1", "pm-launch", "bar:fold:call:call-t2", "a1"]);
	});

	it("classes the operator's own child row as no receipt family, while the parent's stamped hub row stays `incoming` (round 3, M5)", () => {
		const stamped = { direction: "to_child", steer: true } as const;
		expect(
			entryReceiptFamily(
				row({
					id: "op1",
					kind: "parent_message",
					text: "please also check the retries",
					details: { ...stamped, actor: "operator", surface: "mobile" },
				}),
			),
		).toBeNull();
		expect(
			entryReceiptFamily(
				row({
					id: "h1",
					kind: "parent_message",
					text: "Focus on the envelope",
					details: { ...stamped, actor: "parent", label: "manager" },
				}),
			),
		).toBe("incoming");
	});
});

describe("singleReceiptSenderOf and factsOverRows receiptSender wiring", () => {
	it("populates receiptSender for a single peer_message using conversation_name -> model_label -> session_id -> pid", () => {
		const byName = factsOverRows([
			row({
				id: "p1",
				kind: "peer_message",
				text: "Ping",
				details: {
					sender: {
						conversation_name: "Planner",
						model_label: "claude-opus-5",
						session_id: "sess-1",
						pid: 4210,
					},
				},
			}),
		]);
		expect(byName.receiptSender).toBe("Planner");
		expect(barPhrases(byName)).toEqual(["Message from Planner"]);

		const byModel = factsOverRows([
			row({
				id: "p2",
				kind: "peer_message",
				text: "Ping",
				details: { sender: { model_label: "gpt-6", pid: 4210 } },
			}),
		]);
		expect(byModel.receiptSender).toBe("gpt-6");
		expect(barPhrases(byModel)).toEqual(["Message from gpt-6"]);

		const byPid = factsOverRows([
			row({
				id: "p3",
				kind: "peer_message",
				text: "Ping",
				details: { sender: { pid: 92064 } },
			}),
		]);
		expect(byPid.receiptSender).toBe("pid 92064");
		expect(barPhrases(byPid)).toEqual(["Message from pid 92064"]);

		// Non-positive PIDs (`0` = unknown/disk-rebuilt process, negative) are rejected (R-MINOR-2).
		expect(
			factsOverRows([
				row({
					id: "p-zero-pid",
					kind: "peer_message",
					text: "Ping",
					details: { sender: { pid: 0 } },
				}),
			]).receiptSender,
		).toBeUndefined();
		expect(
			factsOverRows([
				row({
					id: "p-neg-pid",
					kind: "peer_message",
					text: "Ping",
					details: { sender: { pid: -5 } },
				}),
			]).receiptSender,
		).toBeUndefined();

		// Quiet `no_reply` alongside a single peer receipt still resolves receiptSender.
		const withQuietClose = factsOverRows([
			row({
				id: "p4",
				kind: "peer_message",
				text: "Ack",
				details: { sender: { conversation_name: "Reviewer" } },
			}),
			tool("nr1", "no_reply"),
		]);
		expect(withQuietClose.steps).toBe(0);
		expect(withQuietClose.receiptSender).toBe("Reviewer");
		expect(barPhrases(withQuietClose)).toEqual(["Message from Reviewer"]);
	});

	it("populates receiptSender for a single non-operator hub receipt and excludes operator rows", () => {
		const subByLabel = factsOverRows([
			row({
				id: "s1",
				kind: "subagent_message",
				text: "Finished pass",
				details: { direction: "to_parent", label: "coder", job_id: "job-7" },
			}),
		]);
		expect(subByLabel.receiptSender).toBe("coder");
		expect(barPhrases(subByLabel)).toEqual(["Message from coder"]);

		const subByJobId = factsOverRows([
			row({
				id: "s2",
				kind: "subagent_message",
				text: "Finished pass",
				details: { direction: "to_parent", job_id: "job-9" },
			}),
		]);
		expect(subByJobId.receiptSender).toBe("job-9");

		const parentBySender = factsOverRows([
			row({
				id: "pm1",
				kind: "parent_message",
				text: "Check logs",
				details: {
					direction: "to_child",
					sender: { conversation_name: "Orchestrator" },
				},
			}),
		]);
		expect(parentBySender.receiptSender).toBe("Orchestrator");
		expect(barPhrases(parentBySender)).toEqual(["Message from Orchestrator"]);

		// Operator receipt on a child session MUST NOT populate receiptSender.
		const operatorRow = factsOverRows([
			row({
				id: "op1",
				kind: "parent_message",
				text: "Steer from phone",
				details: {
					direction: "to_child",
					actor: "operator",
					surface: "mobile",
				},
			}),
		]);
		expect(operatorRow.receiptSender).toBeUndefined();

		// Whitespace/bidi/control-only `hub_message` labels return `null` rather
		// than leaking hardcoded English `"Subagent"` (R-MAJOR-3).
		expect(
			singleReceiptSenderOf([
				row({
					id: "hm-bidi",
					kind: "notice",
					custom_type: "hub_message",
					text: "Update",
					details: { label: " \u202e\u200b\u0007 " },
				}),
			]),
		).toBeNull();
		expect(
			singleReceiptSenderOf([
				row({
					id: "hm-named",
					kind: "notice",
					custom_type: "hub_message",
					text: "Update",
					details: { label: " reviewer " },
				}),
			]),
		).toBe("reviewer");
	});

	it("populates receiptSender for a single team_bridge_message receipt", () => {
		const byBridgeReceipt = factsOverRows([
			row({
				id: "b1",
				kind: "notice",
				custom_type: "team_bridge_message",
				text: "Deploy looks good",
				details: {
					bridge_receipt: {
						v: 1,
						sender: { name: "Ada" },
						conversation: { kind: "channel", label: "release" },
					},
				},
			}),
		]);
		expect(byBridgeReceipt.receiptSender).toBe("Ada");
		expect(barPhrases(byBridgeReceipt)).toEqual(["Message from Ada"]);

		const bySenderName = factsOverRows([
			row({
				id: "b2",
				kind: "notice",
				custom_type: "team_bridge_message",
				text: "Ping",
				details: {
					sender: { name: "Ola" } as TranscriptEntry["details"]["sender"],
				},
			}),
		]);
		expect(bySenderName.receiptSender).toBe("Ola");
	});

	it("returns null when multiple receipts or any foldable tool call are present", () => {
		expect(
			singleReceiptSenderOf([
				row({
					id: "p1",
					kind: "peer_message",
					details: { sender: { conversation_name: "A" } },
				}),
				row({
					id: "p2",
					kind: "peer_message",
					details: { sender: { conversation_name: "B" } },
				}),
			]),
		).toBeNull();

		const mixed = factsOverRows([
			row({
				id: "p1",
				kind: "peer_message",
				details: { sender: { conversation_name: "A" } },
			}),
			tool("t1", "read", { elapsed_s: 2 }),
		]);
		expect(mixed.steps).toBe(1);
		expect(mixed.receiptSender).toBeUndefined();
		expect(barPhrases(mixed)).toEqual(["Worked for 2s"]);
	});
});
