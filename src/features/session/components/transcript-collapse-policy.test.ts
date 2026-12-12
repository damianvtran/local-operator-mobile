import { readFileSync } from "node:fs";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TranscriptEntry } from "@/contracts";
import { type DomShim, installDomShim } from "@/testing/dom-shim";

/**
 * WHICH rows fold, per kind — the policy half of design item 9.
 *
 * The probe records every `CollapsedRow` the row decides to use, so an assertion
 * is about the DECISION (fold / do not fold, and what the summary line says)
 * rather than about pixels. The primitive's own behaviour — one line, press to
 * expand in place, `aria-expanded` — is `collapsed-row.test.ts`.
 *
 * The never-collapsible kinds are asserted here as absences, which is the only
 * way to state "never": the assistant's answer (it is the page), the reader's
 * own prompt and steers and every error notice (review round 1, R1-2 / U1 / D2:
 * the relay and the desktop both keep them open), a settled `ask` receipt and
 * the tool rows (already one-line disclosures of their own — folding them
 * again would nest one fold in another).
 */

type FoldSeen = {
	glyph: string;
	label?: string;
	summary: string;
	meta?: string;
	accessibilityLabel?: string;
	action?: unknown;
};

type CalmSeen = {
	label: string;
	accessibilityLabel?: string;
};

const folds = vi.hoisted(() => ({
	seen: [] as FoldSeen[],
	calm: [] as CalmSeen[],
	toolRows: [] as string[],
	pressedButtons: [] as Array<{
		onPress?: () => void;
		accessibilityRole?: string;
		accessibilityLabel?: string;
		className?: string;
	}>,
	views: [] as Array<{ className?: string }>,
	texts: [] as Array<{ text: string; className?: string; dir?: string }>,
}));

vi.mock("react-native", async () => {
	const passthrough = ({ children }: { children?: React.ReactNode }) =>
		children ?? null;
	return {
		Platform: { OS: "web" },
		View: (props: { children?: React.ReactNode; className?: string }) => {
			folds.views.push({ className: props.className });
			return props.children ?? null;
		},
		Text: (props: {
			children?: React.ReactNode;
			className?: string;
			dir?: string;
		}) => {
			const text =
				typeof props.children === "string" || typeof props.children === "number"
					? String(props.children)
					: "";
			folds.texts.push({
				text,
				className: props.className,
				dir: props.dir,
			});
			return props.children ?? null;
		},
		Pressable: (props: {
			children?: React.ReactNode;
			onPress?: () => void;
			accessibilityRole?: string;
			accessibilityLabel?: string;
			className?: string;
		}) => {
			if (props.accessibilityRole === "button") {
				folds.pressedButtons.push({
					onPress: props.onPress,
					accessibilityRole: props.accessibilityRole,
					accessibilityLabel: props.accessibilityLabel,
					className: props.className,
				});
			}
			return props.children ?? null;
		},
		ScrollView: passthrough,
		StyleSheet: {
			create: (value: unknown) => value,
			flatten: (v: unknown) => v,
		},
	};
});

vi.mock("lucide-react-native", () => ({
	ChevronRight: () => null,
}));

/* The row's choices, with both fold primitives recorded instead of drawn. */
vi.mock(
	"@/features/session/components/collapsed-row",
	async (importOriginal) => {
		const actual =
			await importOriginal<
				typeof import("@/features/session/components/collapsed-row")
			>();
		return {
			...actual,
			/* Recorded, and its expanded content drawn as if open — so an
			 *  assertion can ask what the reader gets once they expand it. */
			CollapsedRow: (props: FoldSeen & { children?: unknown }) => {
				folds.seen.push({
					glyph: props.glyph,
					label: props.label,
					summary: props.summary,
					meta: props.meta,
					accessibilityLabel: props.accessibilityLabel,
					action: props.action,
				});
				return (props.children ?? null) as never;
			},
		};
	},
);

vi.mock("@/features/session/components/calm-receipt-disclosure", () => ({
	CalmReceiptDisclosure: (props: CalmSeen & { children?: unknown }) => {
		folds.calm.push({
			label: props.label,
			accessibilityLabel: props.accessibilityLabel,
		});
		return (props.children ?? null) as never;
	},
}));

/* `collapsed-row.tsx` reads the text scale (its large-text stack, D1); the
 *  real provider pulls the native `react-native` tree this harness stubs. */
vi.mock("@/ui/text-scale-provider", () => ({
	useTextScale: () => ({ effectiveScale: 1, scale: 1 }),
}));
vi.mock("@/features/session/components/markdown", () => ({
	Markdown: () => null,
}));
vi.mock("@/features/session/components/tool-row", () => ({
	ToolRow: (props: { entry: { tool_name: string } }) => {
		folds.toolRows.push(props.entry.tool_name);
		return null;
	},
}));
vi.mock("@/features/session/components/ask-response-row", () => ({
	AskResponseRow: () => null,
}));
/* The reader's bubble reads its native fill from the active palette
 *  (`transcript-row.tsx`'s `UserBox`); the real module reaches `uniwind`,
 *  which Node cannot load. Same stub as `transcript-fold-state.test.ts`. */
vi.mock("@/ui/appearance", () => ({
	useReducedMotion: () => false,
	useTheme: () => ({ active: { colors: {} } }),
	// The user bubble renders through `SelectableMessage` (PR #233), which reads
	// the accent for its selection tint; its value is not under test here.
	useTokenColor: () => "#000000",
}));
vi.mock("@/features/session/components/transcript-image", () => ({
	TranscriptImage: () => null,
}));
vi.mock("@/features/session/components/imagegen-card", () => ({
	ImageGenCard: () => null,
}));
/* The prompt's `Show more` fade (`user-message-clamp.tsx`) draws with
 *  `react-native-svg`, whose Flow source Node cannot parse. Same stub as
 *  `transcript-fold-state.test.ts`. */
vi.mock("react-native-svg", () => {
	const passthrough = ({ children }: { children?: React.ReactNode }) =>
		children ?? null;
	return {
		__esModule: true,
		default: passthrough,
		Defs: passthrough,
		LinearGradient: passthrough,
		Rect: passthrough,
		Stop: passthrough,
	};
});

const { TranscriptRow } = await import(
	"@/features/session/components/transcript-row"
);
const { GROUP_STEP_PT, GroupInsetContext } = await import(
	"@/features/session/components/trace-rail"
);
const { shouldFold, firstLine } = await import(
	"@/features/session/components/collapsed-row"
);
const { DirectionProvider } = await import("@/ui/direction");

const seed = JSON.parse(
	readFileSync(
		new URL("../../../../fixtures/relay/http/history-ok.json", import.meta.url),
		"utf8",
	),
).body.entries[0] as TranscriptEntry;

const LONG = `${"A peer asked whether the deploy had finished. ".repeat(3)}`;
const SHORT = "done";

const entry = (over: Partial<TranscriptEntry>): TranscriptEntry => ({
	...seed,
	id: "collapse-row",
	text: "",
	images: [],
	details: {},
	...over,
});

let dom: DomShim | null = null;
let root: ReturnType<typeof createRoot> | null = null;

const render = async (
	row: TranscriptEntry,
	extra: {
		onOpenAgent?: (jobId: string) => void;
		groupInsetPt?: number;
		direction?: "ltr" | "rtl";
		locale?: string;
	} = {},
) => {
	folds.seen.length = 0;
	folds.calm.length = 0;
	folds.toolRows.length = 0;
	folds.pressedButtons.length = 0;
	folds.views.length = 0;
	folds.texts.length = 0;
	const {
		groupInsetPt = 0,
		direction = "ltr",
		locale = direction === "rtl" ? "ur" : "en",
		...rowProps
	} = extra;
	const element = createElement(
		DirectionProvider,
		{ direction, locale } as Parameters<typeof DirectionProvider>[0],
		createElement(
			GroupInsetContext.Provider,
			{ value: groupInsetPt },
			createElement(TranscriptRow, { entry: row, ...rowProps }),
		),
	);
	await act(async () => root?.render(element));
	return folds.seen;
};

type TextNode = { nodeValue?: unknown; childNodes?: TextNode[] };
/** Every string the row put in the tree, in order. */
const textOf = (node: TextNode): string =>
	String(node.nodeValue ?? "") + (node.childNodes ?? []).map(textOf).join("");

beforeEach(() => {
	dom = installDomShim();
	// `DirectionProvider`'s web effect syncs `dir`/`lang` on `document.documentElement`;
	// `dom-shim` omits `documentElement`, so provide a minimal attribute store.
	const attrs = new Map<string, string>();
	(globalThis.document as unknown as Record<string, unknown>).documentElement =
		{
			getAttribute: (name: string) => attrs.get(name) ?? null,
			setAttribute: (name: string, value: string) => attrs.set(name, value),
			removeAttribute: (name: string) => attrs.delete(name),
		};
	vi.stubGlobal("requestAnimationFrame", () => 0);
	vi.stubGlobal("cancelAnimationFrame", () => {});
	root = createRoot(dom.container as Element);
});
afterEach(async () => {
	await act(async () => root?.unmount());
	root = null;
	dom?.dispose();
	dom = null;
	vi.unstubAllGlobals();
});

describe("the fold threshold, stated once", () => {
	it("folds a body that does not fit one line, and leaves a short one alone", () => {
		expect(shouldFold(SHORT)).toBe(false);
		expect(shouldFold("x".repeat(80))).toBe(false);
		expect(shouldFold("x".repeat(81))).toBe(true);
		expect(shouldFold(`first line\nsecond line`)).toBe(true);
		// A body that merely OPENS with a blank line still has one line.
		expect(shouldFold(`\n\n${SHORT}\n`)).toBe(false);
		expect(shouldFold("   ")).toBe(false);
	});

	it("summarises with the first line that carries anything", () => {
		expect(firstLine("\n\n  first real line\nsecond")).toBe("first real line");
		expect(firstLine("")).toBe("");
	});
});

describe("which event kinds fold", () => {
	it.each([
		["parent message (unstamped)", { kind: "parent_message", text: LONG }],
		["subagent message (unstamped)", { kind: "subagent_message", text: LONG }],
		["notice", { kind: "notice", text: LONG }],
		["compaction", { kind: "compaction", text: LONG }],
		[
			"warning notice",
			{ kind: "notice", text: LONG, details: { severity: "warning" } },
		],
	] as [string, Partial<TranscriptEntry>][])(
		"folds a %s to one line",
		async (_name, over) => {
			const seen = await render(entry(over));
			expect(seen).toHaveLength(1);
			expect(folds.calm).toHaveLength(0);
			expect(seen[0]?.summary).toBe(firstLine(String(over.text)));
		},
	);

	it.each([
		["long sent message", { kind: "user", text: LONG }],
		["multi-line sent message", { kind: "user", text: "one\ntwo\nthree" }],
		["long steer", { kind: "steer", text: LONG }],
		[
			"error notice",
			{
				kind: "notice",
				text: `${LONG}\n${LONG}`,
				details: { severity: "error" },
			},
		],
	] as [string, Partial<TranscriptEntry>][])(
		"never folds a %s, at any length (R1-2 / U1 / D2)",
		async (_name, over) => {
			expect(await render(entry(over))).toHaveLength(0);
			expect(folds.calm).toHaveLength(0);
			// …and the whole text is on screen.
			expect(textOf(dom?.container as TextNode)).toContain(String(over.text));
		},
	);

	it("renders standalone wake notices via CalmReceiptDisclosure and keeps CollapsedRow with woken meta inside a group (m5 / Q6)", async () => {
		// Standalone (`GroupInsetContext = 0`): calm disclosure using localized "Wake".
		const standaloneSeen = await render(
			entry({ kind: "notice", text: LONG, details: { notice_kind: "wake" } }),
		);
		expect(standaloneSeen).toHaveLength(0);
		expect(folds.calm).toEqual([{ label: "Wake" }]);
		expect(textOf(dom?.container as TextNode)).toContain(LONG);

		// Short standalone wake and `wake_prompt` custom_type also render calmly.
		await render(
			entry({
				kind: "notice",
				custom_type: "wake_prompt",
				text: "Check CI",
			}),
		);
		expect(folds.seen).toHaveLength(0);
		expect(folds.calm).toEqual([{ label: "Wake" }]);
		expect(textOf(dom?.container as TextNode)).toContain("Check CI");

		// Empty standalone wake notice renders a non-interactive dimmed text line (no chevron / button; MAJOR-3 / D4).
		await render(
			entry({
				kind: "notice",
				text: "   ",
				details: { notice_kind: "wake" },
			}),
		);
		expect(folds.calm).toHaveLength(0);
		expect(folds.seen).toHaveLength(0);
		expect(folds.pressedButtons).toHaveLength(0);
		expect(textOf(dom?.container as TextNode)).toContain("Wake");

		// Error and warning wake notices NEVER collapse calmly.
		await render(
			entry({
				kind: "notice",
				text: LONG,
				details: { notice_kind: "wake", severity: "error" },
			}),
		);
		expect(folds.calm).toHaveLength(0);
		expect(folds.seen).toHaveLength(0);

		await render(
			entry({
				kind: "notice",
				text: LONG,
				details: { notice_kind: "wake", severity: "warning" },
			}),
		);
		expect(folds.calm).toHaveLength(0);
		expect(folds.seen).toHaveLength(1);

		// Inside a group (`GroupInsetContext > 0`): technical CollapsedRow with woken meta.
		const groupedSeen = await render(
			entry({ kind: "notice", text: LONG, details: { notice_kind: "wake" } }),
			{ groupInsetPt: GROUP_STEP_PT },
		);
		expect(folds.calm).toHaveLength(0);
		expect(groupedSeen[0]?.meta).toBe("woken");
		expect(groupedSeen[0]?.accessibilityLabel).toContain("woken");
	});

	it("renders standalone non-error ask tool calls via CalmReceiptDisclosure and keeps ToolRow inside groups or on error", async () => {
		// Standalone (`GroupInsetContext = 0`) non-error ask tool extracts question via projection.ts.
		await render(
			entry({
				kind: "tool",
				tool_name: "ask",
				tool_state: "done",
				summary: "ask",
				details: {
					args: {
						questions: [
							{ id: "q1", question: "Which branch should I target?" },
						],
					},
					output: "Queued ask a-745e",
				},
			}),
		);
		expect(folds.seen).toHaveLength(0);
		expect(folds.toolRows).toHaveLength(0);
		expect(folds.calm).toEqual([
			{ label: "Ask · Which branch should I target?" },
		]);
		expect(textOf(dom?.container as TextNode)).toContain("Queued ask a-745e");

		// Standalone ask with no expandable details renders a non-interactive dimmed line (no chevron / button; MAJOR-3 / D4).
		await render(
			entry({
				kind: "tool",
				tool_name: "ask",
				tool_state: "running",
				summary: "ask",
				details: {},
			}),
		);
		expect(folds.toolRows).toHaveLength(0);
		expect(folds.calm).toHaveLength(0);
		expect(folds.pressedButtons).toHaveLength(0);
		expect(textOf(dom?.container as TextNode)).toContain("Ask");

		// Standalone ask with only timeout arg shows "Ask" (never "Ask · 45m"; MAJOR-2) and expands to args.
		await render(
			entry({
				kind: "tool",
				tool_name: "ask",
				tool_state: "done",
				summary: "45m",
				details: { args: { timeout: "45m" } },
			}),
		);
		expect(folds.toolRows).toHaveLength(0);
		expect(folds.calm).toEqual([{ label: "Ask" }]);

		// Standalone failed or error-bearing ask tool keeps technical ToolRow.
		await render(
			entry({
				kind: "tool",
				tool_name: "ask",
				tool_state: "failed",
				error: "ask queue closed",
				details: {},
			}),
		);
		expect(folds.calm).toHaveLength(0);
		expect(folds.toolRows).toEqual(["ask"]);

		// Inside a group (`GroupInsetContext > 0`): non-error ask keeps technical ToolRow.
		await render(
			entry({
				kind: "tool",
				tool_name: "ask",
				tool_state: "done",
				summary: "ask",
				details: {
					args: {
						questions: [
							{ id: "q1", question: "Which branch should I target?" },
						],
					},
				},
			}),
			{ groupInsetPt: GROUP_STEP_PT },
		);
		expect(folds.calm).toHaveLength(0);
		expect(folds.toolRows).toEqual(["ask"]);
	});

	it("renders a standalone hub receipt calmly and preserves open route + Job line when expanded", async () => {
		const opened: string[] = [];
		const seen = await render(
			entry({
				kind: "subagent_message",
				text: LONG,
				details: {
					direction: "to_parent",
					job_id: "job-7",
					label: "coder",
					expects_reply: true,
				},
			}),
			{ onOpenAgent: (jobId) => opened.push(jobId) },
		);
		// Standalone (`GroupInsetContext = 0`): calm disclosure, NOT technical CollapsedRow.
		expect(seen).toHaveLength(0);
		expect(folds.calm).toEqual([{ label: "Message from coder" }]);
		const openBtn = folds.pressedButtons.find(
			(b) => b.accessibilityLabel === "Open coder",
		);
		expect(openBtn?.accessibilityRole).toBe("button");
		openBtn?.onPress?.();
		expect(opened).toEqual(["job-7"]);
		const drawn = textOf(dom?.container as TextNode);
		expect(drawn).toContain("Job job-7");
		expect(drawn).toContain("Reply requested");
		expect(drawn).not.toContain("to_parent");
		expect(drawn).toContain(LONG);
	});

	it("renders a standalone peer message (short or long) as calm disclosure with sender name or fallback", async () => {
		await render(
			entry({
				kind: "peer_message",
				text: "ok",
				details: {
					sender: { conversation_name: "reviewer", session_id: "s-2" },
				},
			}),
		);
		expect(folds.seen).toHaveLength(0);
		expect(folds.calm).toEqual([{ label: "Message from reviewer" }]);
		expect(textOf(dom?.container as TextNode)).toContain("ok");

		// Unknown sender falls back to localized "Peer message" (never "Message from another session").
		await render(entry({ kind: "peer_message", text: LONG }));
		expect(folds.seen).toHaveLength(0);
		expect(folds.calm).toEqual([{ label: "Peer message" }]);
	});

	it("renders standalone Team Bridge and non-music/non-error job_result notices calmly", async () => {
		await render(
			entry({
				kind: "notice",
				custom_type: "team_bridge_message",
				text: "Deploy looks green",
				details: {
					bridge_receipt: {
						v: 1,
						sender: { name: "Ada" },
						conversation: { kind: "channel", label: "release" },
					},
				},
			}),
		);
		expect(folds.seen).toHaveLength(0);
		expect(folds.calm).toEqual([{ label: "Message from Ada" }]);
		expect(textOf(dom?.container as TextNode)).toContain("#release");

		// Team Bridge receipt with no sender name falls back to localized "Peer message".
		await render(
			entry({
				kind: "notice",
				custom_type: "team_bridge_message",
				text: "ping",
				details: {},
			}),
		);
		expect(folds.calm).toEqual([{ label: "Peer message" }]);

		// Non-error job_result extracts job label into "Message from <job>".
		await render(
			entry({
				kind: "notice",
				custom_type: "job_result",
				text: "background job 'nightly-lint' completed:\n0 warnings",
			}),
		);
		expect(folds.seen).toHaveLength(0);
		expect(folds.calm).toEqual([{ label: "Message from nightly-lint" }]);

		// A retained relay flattens report lines; report words are not the verdict.
		await render(
			entry({
				kind: "notice",
				details: { custom_kind: "job_result" },
				text: "background job 'reviewer's check' completed: No tests failed.",
			}),
		);
		expect(folds.calm).toEqual([{ label: "Message from reviewer's check" }]);

		// The screenshot's held completion remains separate, with its warning
		// stated on the disclosure even before the full result is opened.
		await render(
			entry({
				kind: "notice",
				custom_type: "job_result",
				text: "background job 'nightly-lint' completed: 0 warnings [session warning] held when it arrived — no turn ran for it at that point",
				details: {
					severity: "warning",
					job_status: "completed",
					job_held: true,
					label: "nightly-lint",
				},
			}),
		);
		expect(folds.calm).toEqual([{ label: "Held · Message from nightly-lint" }]);
		expect(textOf(dom?.container as TextNode)).toContain("no turn ran for it");

		// Anonymous non-error job_result falls back to "Job result".
		await render(
			entry({
				kind: "notice",
				custom_type: "job_result",
				text: "Done cleanly.",
			}),
		);
		expect(folds.calm).toEqual([{ label: "Job result" }]);

		// The retained producer needn't send severity to signal a failed job.
		const failedJob = entry({
			kind: "notice",
			custom_type: "job_result",
			text: "background job 'nightly-lint' failed: exit 1",
		});
		await render(failedJob);
		expect(folds.calm).toEqual([
			{ label: "Failed · Message from nightly-lint" },
		]);
		expect(folds.seen).toHaveLength(0);
		await render({ ...failedJob, details: { severity: "error" } });
		expect(folds.calm).toEqual([
			{ label: "Failed · Message from nightly-lint" },
		]);
		await render(failedJob, { groupInsetPt: GROUP_STEP_PT });
		expect(folds.calm).toHaveLength(0);
		expect(textOf(dom?.container as TextNode)).toContain("✗");
		expect(textOf(dom?.container as TextNode)).toContain("exit 1");

		// Warning job_result NEVER collapses calmly (R-MINOR-1: matches fold-model.ts).
		await render(
			entry({
				kind: "notice",
				custom_type: "job_result",
				text: "background job 'nightly-lint' completed with warnings",
				details: { severity: "warning" },
			}),
		);
		expect(folds.calm).toHaveLength(0);

		// Music job_result NEVER collapses calmly.
		await render(
			entry({
				kind: "notice",
				custom_type: "job_result",
				text: "Generated track ready",
				details: { music: { title: "Demo" } } as TranscriptEntry["details"],
			}),
		);
		expect(folds.calm).toHaveLength(0);
	});

	it.each([
		"background job 'Compile' completed: full verification' failed: exit 3",
		"background job 'Compile' failed: full verification' completed: exit 0",
	])("keeps ambiguous flattened job verdicts visible: %s", async (header) => {
		const text = `${header} ${LONG}`;
		await render(entry({ kind: "notice", custom_type: "job_result", text }));
		expect(folds.calm).toHaveLength(0);
		expect(folds.seen).toHaveLength(0);
		expect(textOf(dom?.container as TextNode)).toContain(header);
	});

	it("does not infer success from a relay-capped job label", async () => {
		const prefix = "background job 'Compile' completed: ";
		// The relay caps at 400 code points; check astral characters, not JS units.
		const text = `${[...`${prefix}${"🔧verification ".repeat(33)}`].slice(0, 399).join("")}…`;
		const legacy = entry({ kind: "notice", custom_type: "job_result", text });
		await render(legacy);
		expect(folds.calm).toHaveLength(0);
		expect(folds.seen).toHaveLength(0);
		expect(textOf(dom?.container as TextNode)).toContain(text);

		await render({
			...legacy,
			details: { job_status: "failed", label: "Compile verification" },
		});
		expect(folds.calm).toEqual([
			{ label: "Failed · Message from Compile verification" },
		]);
		await render({
			...legacy,
			details: { job_status: "completed", label: "Compile verification" },
		});
		expect(folds.calm).toEqual([
			{ label: "Message from Compile verification" },
		]);
		await render({ ...legacy, details: { job_status: "other" } });
		expect(folds.calm).toHaveLength(0);
		expect(folds.seen).toHaveLength(0);

		const frameCapped = {
			...legacy,
			text: `${prefix}verification…`,
			text_complete: false,
		};
		await render(frameCapped);
		expect(folds.calm).toHaveLength(0);
		expect(folds.seen).toHaveLength(0);
		await render({
			...frameCapped,
			details: {
				job_status: "completed",
				job_held: true,
				label: "Compile verification",
			},
		});
		expect(folds.calm).toEqual([
			{ label: "Held · Message from Compile verification" },
		]);
	});

	it("leaves a hard-sliced legacy held report visible without inventing a verdict", async () => {
		const marker =
			"[session warning] held when it arrived — no turn ran for it at that point";
		// Older Core slices the report before flattening whitespace, without
		// adding an ellipsis. The false failure is inside a completed job's name.
		const producerReport = `background job 'Compile' failed: ${"review    ".repeat(40)}' completed: all checks passed`;
		const prefix = producerReport
			.slice(0, 399 - marker.length)
			.replace(/\s+/g, " ")
			.trim();
		const text = `${prefix} ${marker}`;
		expect(text.length).toBeLessThan(400);
		await render(
			entry({
				kind: "notice",
				custom_type: "job_result",
				text,
				details: { severity: "warning" },
			}),
		);
		expect(folds.calm).toHaveLength(0);
		expect(folds.seen).toHaveLength(0);
		expect(textOf(dom?.container as TextNode)).toContain(marker);
	});

	it("omits blank prose blocks on empty-body standalone receipts (R-MINOR-3)", async () => {
		await render(
			entry({
				kind: "peer_message",
				text: "",
				details: { sender: { conversation_name: "reviewer" } },
			}),
		);
		expect(folds.calm).toEqual([{ label: "Message from reviewer" }]);
		expect(
			folds.texts.filter((node) => node.className?.includes("text-body-read")),
		).toHaveLength(0);

		await render(
			entry({
				kind: "subagent_message",
				text: "",
				details: { direction: "to_parent", label: "coder", job_id: "job-9" },
			}),
		);
		expect(folds.calm).toEqual([{ label: "Message from coder" }]);
		expect(
			folds.texts.filter((node) => node.className?.includes("text-body-read")),
		).toHaveLength(0);
	});

	it("avoids empty spacer row when standalone hub has open control without text meta, styles focus/hover (D4/D6), and applies composedDir in RTL", async () => {
		const opened: string[] = [];
		await render(
			entry({
				kind: "subagent_message",
				text: "Ready for merge",
				details: { direction: "to_parent", job_id: "job-bare-7" },
			}),
			{ onOpenAgent: (jobId) => opened.push(jobId) },
		);
		expect(folds.calm).toEqual([{ label: "Message from job-bare-7" }]);
		// No empty `min-w-0 flex-1` spacer row when `route` and `intentLine` are absent.
		expect(
			folds.views.some((v) => v.className?.includes("min-w-0 flex-1")),
		).toBe(false);
		expect(folds.views.some((v) => v.className === "items-start")).toBe(true);
		// D6: `openAgentControl` carries web hover/active wash and focus-visible ring.
		const openBtn = folds.pressedButtons.find(
			(b) => b.accessibilityLabel === "Open job-bare-7",
		);
		expect(openBtn?.className).toContain("web:focus-visible:outline");
		expect(openBtn?.className).toContain("web:hover:bg-row-hover");
		openBtn?.onPress?.();
		expect(opened).toEqual(["job-bare-7"]);

		// D4: RTL standalone hub route & intent metadata carry `dir="rtl"` via `composedDir`.
		await render(
			entry({
				kind: "subagent_message",
				text: "Build finished",
				details: {
					direction: "to_parent",
					job_id: "job-7",
					label: "coder",
					expects_reply: true,
				},
			}),
			{ direction: "rtl", locale: "ur", onOpenAgent: () => {} },
		);
		const routeText = folds.texts.find((t) => t.text === "Job job-7");
		const intentText = folds.texts.find((t) => t.text === "Reply requested");
		expect(routeText?.dir).toBe("rtl");
		expect(intentText?.dir).toBe("rtl");
	});

	it("keeps operator hub receipts and unstamped child launch prompts untouched", async () => {
		// Operator message on a child session (`actor: "operator"`): never calm disclosure.
		const opSeen = await render(
			entry({
				kind: "parent_message",
				text: "Please check the logs",
				details: {
					direction: "to_child",
					actor: "operator",
					surface: "mobile",
					steer: true,
				},
			}),
		);
		expect(folds.calm).toHaveLength(0);
		expect(opSeen).toHaveLength(1);
		expect(opSeen[0]?.label).toBe("Hub · From You");

		// Unstamped parent launch prompt (no `direction`): never calm disclosure.
		const launchSeen = await render(
			entry({
				kind: "parent_message",
				text: "Implement the fix",
				details: {},
			}),
		);
		expect(folds.calm).toHaveLength(0);
		expect(launchSeen).toHaveLength(0);
	});

	it("keeps technical CollapsedRow style when expanded INSIDE a group (GroupInsetContext > 0)", async () => {
		const opened: string[] = [];
		const subSeen = await render(
			entry({
				kind: "subagent_message",
				text: LONG,
				details: {
					direction: "to_parent",
					job_id: "job-7",
					label: "coder",
				},
			}),
			{
				onOpenAgent: (jobId) => opened.push(jobId),
				groupInsetPt: GROUP_STEP_PT,
			},
		);
		expect(folds.calm).toHaveLength(0);
		expect(subSeen).toHaveLength(1);
		expect(subSeen[0]?.glyph).toBe("↳");
		expect(subSeen[0]?.label).toBe("Hub · From coder");
		const action = subSeen[0]?.action as {
			props: {
				onPress: () => void;
				accessibilityRole: string;
				accessibilityLabel: string;
			};
		};
		expect(action.props.accessibilityRole).toBe("button");
		expect(action.props.accessibilityLabel).toBe("Open coder");
		action.props.onPress();
		expect(opened).toEqual(["job-7"]);

		// Long peer message inside a group keeps technical `↔` CollapsedRow.
		const peerSeen = await render(
			entry({
				kind: "peer_message",
				text: `first line\n${LONG}`,
				details: {
					sender: { conversation_name: "reviewer", session_id: "s-2" },
				},
			}),
			{ groupInsetPt: GROUP_STEP_PT },
		);
		expect(folds.calm).toHaveLength(0);
		expect(peerSeen).toHaveLength(1);
		expect(peerSeen[0]?.glyph).toBe("↔");
		expect(peerSeen[0]?.label).toBe("reviewer");
		expect(peerSeen[0]?.accessibilityLabel).toBe("peer reviewer: first line");

		// Short peer message inside a group keeps its uncollapsed technical rail.
		const shortPeerSeen = await render(
			entry({
				kind: "peer_message",
				text: "ok",
				details: {
					sender: { conversation_name: "reviewer", session_id: "s-2" },
				},
			}),
			{ groupInsetPt: GROUP_STEP_PT },
		);
		expect(folds.calm).toHaveLength(0);
		expect(shortPeerSeen).toHaveLength(0);

		// Short hub receipt inside a group folds with `Hub · From coder` in both directions.
		for (const direction of ["to_child", "to_parent"] as const) {
			const seen = await render(
				entry({
					kind:
						direction === "to_child" ? "parent_message" : "subagent_message",
					text: "ok",
					details: { direction, label: "coder" },
				}),
				{ groupInsetPt: GROUP_STEP_PT },
			);
			expect(folds.calm, direction).toHaveLength(0);
			expect(seen, direction).toHaveLength(1);
			expect(seen[0]?.label).toBe("Hub · From coder");
			expect(seen[0]?.summary).toBe("ok");
			expect(textOf(dom?.container as TextNode)).not.toContain(direction);
		}
	});

	it("keeps a short sent message as it was, with no chevron", async () => {
		expect(await render(entry({ kind: "user", text: SHORT }))).toHaveLength(0);
	});

	it("never folds a sent message that carries an image", async () => {
		expect(
			await render(
				entry({
					kind: "user",
					text: LONG,
					images: [{ index: 0, mime_type: "image/png" }],
				}),
			),
		).toHaveLength(0);
	});

	it("never folds the assistant's answer", async () => {
		expect(await render(entry({ kind: "assistant", text: LONG }))).toHaveLength(
			0,
		);
	});

	it("never folds an ask", async () => {
		expect(
			await render(entry({ kind: "ask_response", text: LONG })),
		).toHaveLength(0);
		expect(
			await render(entry({ kind: "ask_timeout", text: LONG })),
		).toHaveLength(0);
	});

	it("never folds a tool row — it is already a one-line disclosure", async () => {
		expect(
			await render(
				entry({
					kind: "tool",
					text: LONG,
					tool_name: "read_file",
					tool_state: "done",
				}),
			),
		).toHaveLength(0);
	});

	it("names who a folded hub receipt came from and its intent as meta inside a group", async () => {
		const seen = await render(
			entry({
				kind: "parent_message",
				text: LONG,
				details: {
					sender: { conversation_name: "manager", session_id: "s-1" },
					direction: "to_child",
					expects_reply: true,
				},
			}),
			{ groupInsetPt: GROUP_STEP_PT },
		);
		expect(seen[0]?.glyph).toBe("↳");
		expect(seen[0]?.label).toBe("Hub · From manager");
		expect(seen[0]?.meta).toBe("Reply requested");
	});
});
