/**
 * The subagent screen, mounted for real against a fixture relay.
 *
 * THE REPORT (TestFlight, operator): "subagent transcripts don't properly show
 * … Should use the same transcript components as the main view. Also the
 * subagent title text is way too large". A RUNNING qa-tester child 24 minutes
 * in drew "This subagent has no transcript rows of its own." The screen drew
 * `detail.transcript`, which a current Core always sends empty (Core
 * `mobile/projection.py`: "transcript is intentionally left empty here"); the
 * rows live behind `GET …/agents/{job}/history`, which nothing called.
 *
 * WHAT IS REAL HERE. The screen module (`app/(app)/session/[id]/agent/[jobId].tsx`),
 * `useSubagentTranscript`, the main view's `HistoryWindow` and its merge, the
 * status badge, the copy. WHAT IS STUBBED, and why: the Node host cannot load
 * `TranscriptList` (its react-native dependencies ship Flow source — `import`
 * fails with "Unexpected token 'typeof'"), so it is replaced by a recorder of
 * the props the screen hands it — the assertion is on what the SAME list the
 * main view uses is given. The kit's `Screen`/controls (uniwind, safe-area) are
 * likewise recorders; the title's size class is asserted against the real
 * `BridgeThreadTitleView` drawing below. The rendered frames are QA's.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { act, createElement, isValidElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
	HistoryResponse,
	SubagentDetail,
	TranscriptEntry,
} from "@/contracts";
import { RelayError } from "@/relay/errors";
import { type DomShim, installDomShim } from "@/testing/dom-shim";
import { CONTROL, SURFACE } from "@/ui/a11y";

const host = vi.hoisted(() => ({
	list: null as null | Record<string, unknown>,
	screen: null as null | Record<string, unknown>,
	presses: new Map<string, () => void>(),
	texts: [] as string[],
	runtime: null as null | Record<string, unknown>,
	/** The route's params; a test reuses the mounted screen for a sibling by
	 *  changing `jobId` and re-rendering (R1-5). */
	params: { id: "root", jobId: "job-qa" },
	/** The props the screen handed the prompt's clamp (design round 1, D1). */
	clamp: null as null | Record<string, unknown>,
	/** What `useWindowDimensions` reports. */
	window: { width: 430, height: 932 },
	/** The props the pane handed the child's composer, or `null` when the relay
	 *  advertised no messaging and the unsupported sentence stood in. */
	composer: null as null | Record<string, unknown>,
	/** The relay's capability block the route reads off the list frame. */
	capabilities: null as null | Record<string, unknown>,
	/** What `useCompactChrome` answers (short landscape). */
	compact: false,
	/** The input the pane handed `useComposer` (its `child` target, D2/M3). */
	composerInput: null as null | Record<string, unknown>,
	/** The props the pane handed the run-settings sheet (M3). */
	sheet: null as null | Record<string, unknown>,
	/** The route's router: `setParams` records the re-key (m1/D6). */
	router: { back: vi.fn(), push: vi.fn(), setParams: vi.fn() },
}));

vi.mock("expo-router", () => ({
	useIsFocused: () => true,
	useLocalSearchParams: () => host.params,
	useRouter: () => host.router,
}));
vi.mock("@/features/session/use-session", () => ({
	useSessionRuntime: () => host.runtime,
}));
vi.mock("@/features/session/components/transcript-list", async () => {
	// The real list filters hidden harness notices BEFORE deciding it is empty
	// (`transcript-list.tsx`, `visibleTranscriptEntries`), so the recorder does
	// the same with the real filter: a notices-only child reaches the empty slot.
	const { visibleTranscriptEntries } =
		await vi.importActual<typeof import("./projection")>("./projection");
	return {
		TranscriptList: (props: Record<string, unknown>) => {
			host.list = props;
			/* The empty element on no rows, and the FOOTER either way: the real
			 *  list paints its footer under an empty list too, and the settled
			 *  child's resume hint lives there (PR #417 round 1, D1). */
			return createElement(
				"div",
				null,
				visibleTranscriptEntries(props.entries as TranscriptEntry[]).length ===
					0
					? ((props.empty as ReactNode) ?? null)
					: null,
				(props.footer as ReactNode) ?? null,
			);
		},
	};
});
vi.mock("@/features/session/components/todos-panel", () => ({
	TodosPanel: () => null,
}));
/* The child's composer and its neighbours (`SubagentPane`,
 * `docs/SUBAGENT_COMPOSER.md` §6): recorders, because this test is about the
 * transcript's wiring, and the composer's own hook reaches storage, dictation
 * and the outbox — surfaces the Node host cannot load and this test does not
 * assert. The relay here advertises NO messaging capability (`useListState`
 * answers `capabilities: null`), so the pane renders the unsupported sentence
 * and the composer stub is never asked to send. */
vi.mock("@/features/session/components/composer", () => ({
	Composer: (props: Record<string, unknown>) => {
		host.composer = props;
		return null;
	},
}));
vi.mock("@/features/session/components/model-sheet", () => ({
	SessionRunSettingsSheet: (props: Record<string, unknown>) => {
		host.sheet = props;
		return null;
	},
}));
vi.mock("@/features/session/components/pending-echo-row", () => ({
	PendingEchoRows: () => null,
}));
vi.mock("@/features/session/pending-echo", () => ({
	usePendingEchoes: () => [],
}));
vi.mock("@/features/session/outbox", () => ({
	outbox: { discard: vi.fn() },
}));
vi.mock("@/features/session/use-composer", () => ({
	useComposer: (input: Record<string, unknown>) => {
		host.composerInput = input;
		return {
			draft: "",
			draftReady: true,
			setDraft: vi.fn(),
			images: [],
			addImage: vi.fn(),
			removeImage: vi.fn(),
			clearImages: vi.fn(),
			clearUnsentDraft: vi.fn(),
			dismissError: vi.fn(),
			attach: vi.fn(),
			pasteFile: vi.fn(),
			pasteImages: vi.fn(),
			attaching: false,
			abandonAttach: vi.fn(),
			retained: null,
			sending: false,
			sendMark: 0,
			error: null,
			notice: null,
			controls: {},
			send: vi.fn(),
			retry: vi.fn(),
			putBack: vi.fn(),
			stop: vi.fn(),
			recall: vi.fn(),
			stopping: false,
			slash: vi.fn(),
			answerApproval: vi.fn(),
			answerAsk: vi.fn(),
			voice: null,
		};
	},
}));
/* The keyboard store reads `Platform` and the native keyboard events (the
 * pane's composer budget is keyboard-aware, PR #417 D1); a keyboard that is
 * down is the one state the Node host has. */
vi.mock("@/features/session/keyboard-frame", () => ({
	useKeyboardFrame: () => ({ overlap: 0, height: 0, visible: false }),
}));
vi.mock("react-native-safe-area-context", () => ({
	useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock("@/features/auth/connection-provider", () => ({
	useListState: (select: (state: { capabilities: null }) => unknown) =>
		select({ capabilities: host.capabilities as null }),
	useLocaleFrame: () => "en",
}));
vi.mock("@/features/session/components/user-message-clamp", () => ({
	UserMessageClamp: (
		props: Record<string, unknown> & { children: ReactNode },
	) => {
		host.clamp = props;
		return props.children;
	},
}));
vi.mock("@/features/team-bridge/thread-chrome", () => ({
	BridgeThreadTitle: () => null,
}));
vi.mock("@/ui/appearance", () => ({ useTokenColor: () => "#000000" }));
// The title's real drawing is loaded below (`importActual`); these are the
// boundaries its module graph reaches that the Node host cannot load — the
// same stubs `thread-chrome.test.tsx` uses.
vi.mock("lucide-react-native", () => ({ Paperclip: () => null }));
vi.mock("@/ui/text-scale-provider", () => ({
	useTextScale: () => ({ effectiveScale: 1 }),
}));
vi.mock("@/ui/components/textarea", () => ({ Textarea: () => null }));
// `TOUCH_FLOOR` is read at import time by the real title module
// (`thread-chrome.tsx` `BRIDGE_TEXT_INSET`); the real `@/ui/layout` cannot be
// spread in, because it reads `Platform` from the stubbed react-native.
vi.mock("@/ui/layout", async () => ({
	useCompactChrome: () => host.compact,
	TOUCH_FLOOR: (await import("@/ui/variants")).touchFloorFor("other"),
}));
vi.mock("@/ui/components/back-icon", () => ({ BackIcon: () => null }));
vi.mock("@/ui/components", () => ({
	Screen: (props: Record<string, unknown> & { children: ReactNode }) => {
		host.screen = props;
		return props.children;
	},
	Badge: ({ label }: { label: string }) => {
		host.texts.push(`badge:${label}`);
		return null;
	},
	Button: ({
		label,
		onPress,
		testID,
	}: {
		label: string;
		onPress: () => void;
		testID: string;
	}) => {
		host.presses.set(testID, onPress);
		host.texts.push(label);
		return null;
	},
	EmptyState: ({ headline }: { headline: string }) => {
		host.texts.push(headline);
		return null;
	},
	IconButton: () => null,
	Skeleton: ({ testID }: { testID: string }) => {
		host.texts.push(`skeleton:${testID}`);
		return null;
	},
}));
vi.mock("react-native", async () => {
	const { createElement: draw } = await import("react");
	return {
		Platform: {
			OS: "web",
			select: (o: Record<string, unknown>) => o.web ?? o.default,
		},
		View: ({ children }: { children?: ReactNode }) => children ?? null,
		useWindowDimensions: () => host.window,
		// Records the words AND draws a span with the caller's class, so the
		// header test can read the real title's typographic step from markup (a
		// null here drew the title as '' and that test could never pass).
		Text: ({
			children,
			className,
		}: {
			children?: ReactNode;
			className?: string;
		}) => {
			const flat = Array.isArray(children) ? children.join("") : children;
			if (typeof flat === "string") host.texts.push(flat);
			return draw("span", { className }, children);
		},
	};
});

const { default: Subagent } = await import(
	"../../../app/(app)/session/[id]/agent/[jobId]"
);
const { BridgeThreadTitleView } = await vi.importActual<
	typeof import("@/features/team-bridge/thread-chrome")
>("@/features/team-bridge/thread-chrome");
const { sessionHeaderTitle } = await import("./header");
const { SUBAGENT_POLL_MS, SUBAGENT_NEWEST_FAILURES_BEFORE_NOTICE } =
	await import("./use-subagent-transcript");

const row = (id: string, text = id): TranscriptEntry => ({
	id,
	kind: "assistant",
	text,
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
	files: [],
	videos: [],
	final: true,
	text_complete: true,
});

const detailOf = (over: Partial<SubagentDetail> = {}): SubagentDetail => ({
	job_id: "job-qa",
	label: "as481-qa",
	agent: "qa-tester",
	status: "running",
	progress: "",
	elapsed_s: 1475,
	model_label: "anthropic/claude-opus-5-5",
	result_text: "",
	error_text: "",
	parent_job_id: null,
	session_id: null,
	prompt: "OPERATOR REQUEST (verbatim): add a Bedrock provider",
	launch_message_id: "m1",
	effort: "",
	ancestors: [],
	ancestor_ids: [],
	child_ids: [],
	peer_ids: [],
	// What a current Core sends: ALWAYS empty on the detail route.
	transcript: [],
	todos: [],
	activity: "",
	version: 1,
	...over,
});

type Relay = {
	detail: (job: string) => Promise<SubagentDetail | null>;
	history: (before?: string, job?: string) => Promise<HistoryResponse>;
};

let dom: DomShim;
let root: ReturnType<typeof createRoot>;
let relay: Relay;
const historyCalls: (string | undefined)[] = [];
const detailCalls: string[] = [];
/** A promise the test resolves or rejects by hand: a stalled relay. */
const deferred = <T,>() => {
	let resolve!: (value: T) => void;
	let reject!: (error: unknown) => void;
	const promise = new Promise<T>((ok, fail) => {
		resolve = ok;
		reject = fail;
	});
	return { promise, resolve, reject };
};
const tick = () =>
	act(async () => {
		await vi.advanceTimersByTimeAsync(SUBAGENT_POLL_MS);
	});

const mount = async () => {
	host.runtime = {
		projection: { conversation_name: "Add Bedrock provider" },
		source: { endpoints: null },
		models: [],
		hydrated: false,
		awaitingVisit: false,
		canActOnVisit: () => true,
		loadImage: vi.fn(),
		loadAgent: vi.fn((job: string) => {
			detailCalls.push(job);
			return relay.detail(job);
		}),
		loadAgentHistory: (job: string, before?: string) => {
			historyCalls.push(before);
			return relay.history(before, job);
		},
	};
	await act(async () => root.render(createElement(Subagent)));
	await act(async () => {
		await Promise.resolve();
	});
};
const settle = () =>
	act(async () => {
		for (let i = 0; i < 5; i += 1) await Promise.resolve();
	});
const listIds = () =>
	((host.list?.entries as TranscriptEntry[] | undefined) ?? []).map(
		(entry) => entry.id,
	);
const say = (text: string) => host.texts.some((seen) => seen.includes(text));

beforeEach(() => {
	dom = installDomShim();
	root = createRoot(dom.container as Element);
	host.list = null;
	host.screen = null;
	host.presses.clear();
	host.texts = [];
	historyCalls.length = 0;
	detailCalls.length = 0;
	host.params = { id: "root", jobId: "job-qa" };
	host.clamp = null;
	host.window = { width: 430, height: 932 };
	host.composer = null;
	host.capabilities = null;
	host.compact = false;
	host.composerInput = null;
	host.sheet = null;
	host.router = { back: vi.fn(), push: vi.fn(), setParams: vi.fn() };
});
afterEach(async () => {
	await act(async () => root.unmount());
	dom.dispose();
	vi.useRealTimers();
});

describe("the subagent screen's transcript", () => {
	it("draws the child's /history rows in the main view's list when the detail carries none (TestFlight report)", async () => {
		relay = {
			detail: async () => detailOf({ status: "completed" }),
			history: async () => ({
				entries: [row("e1"), row("e2"), row("e3")],
				has_more: false,
			}),
		};
		await mount();
		await settle();
		expect(listIds()).toEqual(["e1", "e2", "e3"]);
		expect(say("This subagent has no transcript rows of its own.")).toBe(false);
		// The main view's paging props, so the list behaves as it does there.
		expect(typeof host.list?.loadOlder).toBe("function");
		expect(typeof host.list?.retryHistory).toBe("function");
	});

	it("pages older rows through the main view's reader on the list's loadOlder", async () => {
		relay = {
			detail: async () => detailOf({ status: "completed" }),
			history: async (before) =>
				before === undefined
					? { entries: [row("e3"), row("e4")], has_more: true }
					: { entries: [row("e1"), row("e2")], has_more: false },
		};
		await mount();
		await settle();
		expect(listIds()).toEqual(["e3", "e4"]);
		expect(host.list?.hasOlder).toBe(true);
		await act(async () => {
			await (host.list?.loadOlder as (() => Promise<void>) | undefined)?.();
		});
		expect(historyCalls.at(-1)).toBe("e3");
		expect(listIds()).toEqual(["e1", "e2", "e3", "e4"]);
		expect(host.list?.hasOlder).toBe(false);
	});

	it("keeps a running child's tail fresh, merging by id, and stops once it settles", async () => {
		vi.useFakeTimers();
		let tail = [row("e1"), row("e2")];
		let status: SubagentDetail["status"] = "running";
		relay = {
			detail: async () => detailOf({ status }),
			history: async () => ({ entries: tail, has_more: false }),
		};
		await mount();
		await settle();
		expect(listIds()).toEqual(["e1", "e2"]);
		expect(host.list?.turnLive).toBe(true);

		// The child writes a row and edits its last one; the next tick merges both.
		tail = [row("e1"), row("e2", "e2 grown"), row("e3")];
		await act(async () => {
			await vi.advanceTimersByTimeAsync(SUBAGENT_POLL_MS);
		});
		await settle();
		expect(listIds()).toEqual(["e1", "e2", "e3"]);
		expect(
			((host.list?.entries ?? []) as TranscriptEntry[]).find(
				(r) => r.id === "e2",
			)?.text,
		).toBe("e2 grown");

		// The child settles: the detail refresh flips the badge and ends the poll.
		status = "completed";
		await act(async () => {
			await vi.advanceTimersByTimeAsync(SUBAGENT_POLL_MS);
		});
		await settle();
		expect(say("badge:completed")).toBe(true);
		expect(host.list?.turnLive).toBe(false);
		const settled = historyCalls.length;
		await act(async () => {
			await vi.advanceTimersByTimeAsync(SUBAGENT_POLL_MS * 5);
		});
		expect(historyCalls.length).toBe(settled);
	});

	it("stops polling a running child once the screen unmounts", async () => {
		vi.useFakeTimers();
		relay = {
			detail: async () => detailOf({ status: "running" }),
			history: async () => ({ entries: [row("e1")], has_more: false }),
		};
		await mount();
		await settle();
		await act(async () => {
			await vi.advanceTimersByTimeAsync(SUBAGENT_POLL_MS);
		});
		expect(historyCalls.length).toBeGreaterThanOrEqual(2);
		await act(async () => root.unmount());
		const after = historyCalls.length;
		await act(async () => {
			await vi.advanceTimersByTimeAsync(SUBAGENT_POLL_MS * 5);
		});
		expect(historyCalls.length).toBe(after);
		// A fresh root for the shared teardown's unmount.
		root = createRoot(dom.container as Element);
	});

	it("falls back to the detail's inline rows when /history 404s (older Core)", async () => {
		relay = {
			detail: async () =>
				detailOf({ status: "completed", transcript: [row("inline-1")] }),
			history: async () => {
				throw new RelayError("rejected", "Not Found", { status: 404 });
			},
		};
		await mount();
		await settle();
		expect(listIds()).toEqual(["inline-1"]);
		// No journal behind inline rows: no paging edge.
		expect(host.list?.loadOlder).toBeUndefined();
	});

	it("says the transcript is not kept — never 'no rows' — when /history 404s and nothing is inline", async () => {
		relay = {
			detail: async () => detailOf({ status: "completed" }),
			history: async () => {
				throw new RelayError("rejected", "Not Found", { status: 404 });
			},
		};
		await mount();
		await settle();
		expect(say("This subagent has no transcript rows of its own.")).toBe(false);
		expect(say("This subagent’s transcript wasn’t kept")).toBe(true);
	});

	it("only a successful EMPTY read says the child has no rows", async () => {
		relay = {
			detail: async () => detailOf({ status: "completed" }),
			history: async () => ({ entries: [], has_more: false }),
		};
		await mount();
		await settle();
		expect(say("This subagent has no transcript rows of its own.")).toBe(true);
	});

	it("a dropped link is a retryable state, not the empty line", async () => {
		let fail = true;
		relay = {
			detail: async () => detailOf({ status: "completed" }),
			history: async () => {
				if (fail) throw new RelayError("transport", "offline");
				return { entries: [row("e1")], has_more: false };
			},
		};
		await mount();
		await settle();
		expect(say("This subagent has no transcript rows of its own.")).toBe(false);
		expect(say("This subagent’s messages could not be loaded.")).toBe(true);
		const retry = host.presses.get(CONTROL.subagentRetry);
		expect(retry).toBeTypeOf("function");
		fail = false;
		await act(async () => retry?.());
		await settle();
		expect(listIds()).toEqual(["e1"]);
	});
});

/** A notice row Core folds as harness metadata (hidden by the list). */
const notice = (id: string, custom_type: string): TranscriptEntry => ({
	...row(id, `[${custom_type}] metadata`),
	kind: "notice",
	custom_type,
});

/** Agent review round 1 (PR #390): the poll under a slow or flaky relay, the
 *  404 classes, a reused screen, and rows the list will not draw. */
describe("the subagent screen under a slow, flaky or reused link", () => {
	it("keeps ONE detail read in flight on a stalled relay, and only its answer may write (R1-1)", async () => {
		vi.useFakeTimers();
		const stalled = deferred<SubagentDetail | null>();
		relay = {
			detail: async () =>
				detailCalls.length === 1
					? detailOf({ status: "running" })
					: stalled.promise,
			history: async () => ({ entries: [row("e1")], has_more: false }),
		};
		await mount();
		await settle();
		expect(say("badge:running")).toBe(true);
		// Ten ticks on a tunnel that never answers: the first refresh is still
		// open, so no further detail GETs pile up behind it (was one per tick).
		for (let i = 0; i < 10; i += 1) await tick();
		expect(detailCalls).toHaveLength(2);
		// The one open refresh lands: it settles the child and ends the poll.
		host.texts = [];
		await act(async () => stalled.resolve(detailOf({ status: "completed" })));
		await settle();
		expect(say("badge:completed")).toBe(true);
		expect(host.list?.turnLive).toBe(false);
		const settled = detailCalls.length;
		for (let i = 0; i < 5; i += 1) await tick();
		expect(detailCalls).toHaveLength(settled);
	});

	it("keeps a running child's dropped tick quiet over its rows, then holds a sustained failure steady (R1-2)", async () => {
		vi.useFakeTimers();
		let mode: "ok" | "fail" | "stall" = "ok";
		const stalled = deferred<HistoryResponse>();
		relay = {
			detail: async () => detailOf({ status: "running" }),
			history: async () => {
				if (mode === "fail") throw new RelayError("transport", "offline");
				if (mode === "stall") return stalled.promise;
				return { entries: [row("e1")], has_more: false };
			},
		};
		await mount();
		await settle();
		expect(listIds()).toEqual(["e1"]);
		mode = "fail";
		// Below the threshold: no footer, no live-region announcement.
		for (let i = 1; i < SUBAGENT_NEWEST_FAILURES_BEFORE_NOTICE; i += 1) {
			await tick();
			await settle();
			expect(host.list?.historyError).toBeNull();
		}
		await tick();
		await settle();
		expect(host.list?.historyError).toEqual(expect.any(String));
		expect(host.list?.historyErrorScope).toBe("newest");
		// The next tick's read clears the reader's own error as it starts; the
		// footer must not blink off while that read is in flight.
		mode = "stall";
		await tick();
		expect(host.list?.historyError).toEqual(expect.any(String));
		await act(async () =>
			stalled.resolve({ entries: [row("e1"), row("e2")], has_more: false }),
		);
		await settle();
		expect(listIds()).toEqual(["e1", "e2"]);
		expect(host.list?.historyError).toBeNull();
	});

	it("says 'no rows' — not a skeleton forever — when every row is a hidden notice (R1-3)", async () => {
		relay = {
			detail: async () => detailOf({ status: "completed" }),
			history: async () => ({
				entries: [
					notice("n1", "session_state"),
					notice("n2", "session_credential_binding_notice.v1"),
					{
						...notice("held", "job_result"),
						text: "[session warning] held when it arrived — no turn ran for it at that point",
						details: { job_held: true, severity: "warning" },
					},
				],
				has_more: false,
			}),
		};
		await mount();
		await settle();
		// A fresh frame: the opening render's skeleton (read in flight) is history.
		host.texts = [];
		await act(async () => root.render(createElement(Subagent)));
		expect(say("This subagent has no transcript rows of its own.")).toBe(true);
		expect(say("skeleton:")).toBe(false);
	});

	it("keeps waiting on a running child that 404s before it has a session of its own (R1-4a)", async () => {
		vi.useFakeTimers();
		let started = false;
		relay = {
			detail: async () => detailOf({ status: "queued" }),
			history: async () => {
				if (!started)
					throw new RelayError("rejected", "Not Found", { status: 404 });
				return { entries: [row("e1")], has_more: false };
			},
		};
		await mount();
		await settle();
		expect(say("This subagent’s transcript wasn’t kept")).toBe(false);
		// Queued, so it says it has not started rather than a skeleton that can
		// sit there for as long as the child waits (design round 1, D2). A fresh
		// frame: the opening render's skeleton (detail in flight) is history.
		host.texts = [];
		await act(async () => root.render(createElement(Subagent)));
		expect(say("Not started yet. Its messages appear here once it runs.")).toBe(
			true,
		);
		expect(say("skeleton:")).toBe(false);
		// Still polled: the 404 is "not yet", and the rows arrive once it starts.
		started = true;
		await tick();
		await settle();
		expect(listIds()).toEqual(["e1"]);
	});

	it("treats the gateway's unknown-tunnel 404 as a dead link with a retry, not a lost transcript (R1-4b)", async () => {
		relay = {
			detail: async () => detailOf({ status: "completed" }),
			history: async () => {
				throw new RelayError("unknown-tunnel", "Not Found", { status: 404 });
			},
		};
		await mount();
		await settle();
		expect(say("This subagent’s transcript wasn’t kept")).toBe(false);
		expect(say("This subagent’s messages could not be loaded.")).toBe(true);
		expect(host.presses.get(CONTROL.subagentRetry)).toBeTypeOf("function");
	});

	it("never lets the previous child's late answers set a reused screen's state (R1-5)", async () => {
		const first = {
			detail: deferred<SubagentDetail | null>(),
			history: deferred<HistoryResponse>(),
		};
		const sibling = deferred<HistoryResponse>();
		relay = {
			detail: async (job) =>
				job === "job-qa"
					? first.detail.promise
					: detailOf({ job_id: job, label: "sibling", status: "completed" }),
			history: async (_before, job) =>
				job === "job-qa" ? first.history.promise : sibling.promise,
		};
		await mount();
		// Reuse the mounted screen for a sibling while the first child's reads
		// are still open; its own first page is still in flight too.
		host.params = { id: "root", jobId: "job-sib" };
		await act(async () => root.render(createElement(Subagent)));
		await settle();
		// The first child's reads land late: a relay 404 and a running detail.
		await act(async () => {
			first.history.reject(
				new RelayError("rejected", "Not Found", { status: 404 }),
			);
			first.detail.resolve(detailOf({ status: "running" }));
		});
		await settle();
		// A fresh frame, so the assertions read the hook's state as it now is.
		host.texts = [];
		await act(async () => root.render(createElement(Subagent)));
		expect(say("This subagent’s transcript wasn’t kept")).toBe(false);
		expect(say("skeleton:")).toBe(true);
		expect(say("badge:completed")).toBe(true);
		expect(
			(host.screen?.titleNode as { props: { title: string } } | undefined)
				?.props.title,
		).toBe("sibling");
		// The sibling's own page then draws as usual.
		await act(async () =>
			sibling.resolve({ entries: [row("s1")], has_more: false }),
		);
		await settle();
		expect(listIds()).toEqual(["s1"]);
	});

	it("says the child is no longer available, under an unavailable badge, for an empty answer or a failed read", async () => {
		for (const detail of [
			async () => null,
			async () => {
				throw new RelayError("transport", "offline");
			},
		]) {
			host.texts = [];
			relay = {
				detail,
				history: async () => ({ entries: [], has_more: false }),
			};
			await mount();
			await settle();
			expect(say("This subagent is no longer available.")).toBe(true);
			expect(say("badge:unavailable")).toBe(true);
			await act(async () => root.unmount());
			root = createRoot(dom.container as Element);
		}
	});
});

describe("the subagent screen's header", () => {
	it("draws the child's label at the conversation header's size, not the 28 pt display title", async () => {
		relay = {
			detail: async () => detailOf({ status: "completed" }),
			history: async () => ({ entries: [], has_more: false }),
		};
		await mount();
		await settle();
		const node = host.screen?.titleNode;
		expect(isValidElement(node)).toBe(true);
		const props = (node as { props: { title: string; subtitle: string } })
			.props;
		expect(props.title).toBe("as481-qa");
		expect(props.subtitle).toContain("job-qa");
		expect(host.screen?.compact).toBe(false);

		// The real drawing the title node resolves to: the session header's step.
		const markup = renderToStaticMarkup(
			createElement(BridgeThreadTitleView, {
				title: props.title,
				subtitle: props.subtitle,
				compact: false,
				stacked: false,
			}),
		);
		const style = sessionHeaderTitle({ compact: false, stacked: false });
		expect(style.className).toContain("text-heading");
		expect(markup).toContain("as481-qa");
		expect(markup).toContain(`class="${style.className}"`);
		expect(markup).not.toContain("text-display");
	});

	it("keeps the screen's back control and testIDs", () => {
		/* The route keeps the chrome (back control, screen root); the body's
		 * surfaces moved with it into `SubagentPane` (`docs/SUBAGENT_COMPOSER.md`
		 * §6), which the tablet split mounts too — so both files are read. */
		const route = readFileSync(
			fileURLToPath(
				new URL(
					"../../../app/(app)/session/[id]/agent/[jobId].tsx",
					import.meta.url,
				),
			),
			"utf8",
		);
		const pane = readFileSync(
			fileURLToPath(new URL("./components/subagent-pane.tsx", import.meta.url)),
			"utf8",
		);
		for (const id of [
			"CONTROL.subagentBack",
			"SCREEN.subagent",
			"backToParentLabel(",
		]) {
			expect(route).toContain(id);
		}
		for (const id of [
			"SURFACE.subagentCrumb",
			"SURFACE.subagentStatus",
			"SURFACE.subagentPrompt",
			"SURFACE.subagentTranscript",
			"SURFACE.subagentComposer",
			"CONTROL.subagentComposerSend",
			"CONTROL.subagentComposerStop",
		]) {
			expect(pane).toContain(id);
		}
	});

	it("keeps the read-only body and the unsupported sentence on a relay without subagent messaging", async () => {
		relay.detail = async () => detailOf();
		relay.history = async () => ({ entries: [row("r1")], has_more: false });
		await mount();
		await settle();
		// No composer was mounted; the sentence stands where it would go.
		expect(host.composer).toBeNull();
		expect(say("predates subagent messaging")).toBe(true);
	});

	it("mounts the child's composer under the transcript once the relay advertises subagent messaging", async () => {
		host.capabilities = { features: { subagent_messaging: 1 } };
		relay.detail = async () => detailOf();
		relay.history = async () => ({ entries: [row("r1")], has_more: false });
		await mount();
		await settle();
		expect(host.composer).not.toBeNull();
		expect(host.composer?.testID).toBe(SURFACE.subagentComposer);
		expect(host.composer?.controlTestIDs).toEqual({
			send: CONTROL.subagentComposerSend,
			stop: CONTROL.subagentComposerStop,
		});
		// A RUNNING child: the field says it is a message, not a resume.
		expect(host.composer?.placeholder).toBe("Message this subagent");
		expect(say("predates subagent messaging")).toBe(false);
	});

	it("paints the resume placeholder and hint under a settled child", async () => {
		host.capabilities = { features: { subagent_messaging: 1 } };
		relay.detail = async () =>
			detailOf({ status: "completed", result_text: "Done." });
		relay.history = async () => ({ entries: [row("r1")], has_more: false });
		await mount();
		await settle();
		expect(host.composer?.placeholder).toBe(
			"Sending will resume this subagent",
		);
		/* The hint is the transcript's closing note (the list footer), so the
		 *  composer's own measured box never has to make room for it. */
		expect(say("Your message restarts it")).toBe(true);
		expect(host.list?.footer).not.toBeNull();
	});
});

/** Design review round 1 (PR #390): the pinned prompt's bound (D1), the queued
 *  line (D2), where the final result sits (D3) and the empty-state copy (D4). */
describe("the subagent screen after design round 1", () => {
	it("clamps the pinned prompt to three lines and bounds it when open (D1)", async () => {
		const { SUBAGENT_PROMPT_LINES, subagentPromptScrollMax } = await import(
			"./subagent-prompt"
		);
		const { TOUCH_FLOOR } = await import("@/ui/layout");
		relay = {
			detail: async () => detailOf({ status: "completed" }),
			history: async () => ({ entries: [row("e1")], has_more: false }),
		};
		await mount();
		await settle();
		expect(SUBAGENT_PROMPT_LINES).toBe(3);
		expect(host.clamp?.lines).toBe(3);
		// No layout has run in this host, so only the window bound applies; the
		// same function the geometry test proves is what reaches the clamp.
		expect(host.clamp?.expandedMaxHeight).toBe(
			subagentPromptScrollMax({
				windowHeight: 932,
				regionHeight: null,
				scale: 1,
				touchFloor: TOUCH_FLOOR,
			}),
		);
		host.window = { width: 320, height: 692 };
		await act(async () => root.render(createElement(Subagent)));
		expect(host.clamp?.expandedMaxHeight).toBe(Math.floor(692 * 0.45));
	});

	it("draws the final result AFTER the newest row once a child with rows has finished (D3)", async () => {
		relay = {
			detail: async () =>
				detailOf({ status: "completed", result_text: "All 12 rows PASS." }),
			history: async () => ({
				entries: [row("e1"), row("e2")],
				has_more: false,
			}),
		};
		await mount();
		await settle();
		expect(listIds()).toEqual(["e1", "e2"]);
		expect(host.list?.header).toBeNull();
		const footer = renderToStaticMarkup(
			host.list?.footer as React.ReactElement,
		);
		expect(footer).toContain("All 12 rows PASS.");
		expect(footer).toContain("result");
	});

	it("keeps the result as the header when there are no rows, or the child still runs (D3)", async () => {
		for (const [status, history] of [
			[
				"completed",
				async () => {
					throw new RelayError("rejected", "Not Found", { status: 404 });
				},
			],
			["running", async () => ({ entries: [row("e1")], has_more: false })],
		] as const) {
			relay = {
				detail: async () => detailOf({ status, result_text: "partial answer" }),
				history: history as Relay["history"],
			};
			await mount();
			await settle();
			/* The result is NOT in the footer. (The footer itself is not empty on a
			 *  settled child since PR #417 round 1: the resume hint lives there.) */
			const footer = host.list?.footer as React.ReactElement | null;
			expect(footer === null ? "" : renderToStaticMarkup(footer)).not.toContain(
				"partial answer",
			);
			expect(
				renderToStaticMarkup(host.list?.header as React.ReactElement),
			).toContain("partial answer");
			await act(async () => root.unmount());
			root = createRoot(dom.container as Element);
		}
	});

	it("says what failed in the subagent's own words, not borrowed strings (D4)", async () => {
		relay = {
			detail: async () => detailOf({ status: "completed" }),
			history: async () => {
				throw new RelayError("transport", "offline");
			},
		};
		await mount();
		await settle();
		expect(say("This subagent’s messages could not be loaded.")).toBe(true);
		expect(say("The latest messages could not be loaded.")).toBe(false);
		await act(async () => root.unmount());
		root = createRoot(dom.container as Element);

		host.texts = [];
		relay = {
			detail: async () => detailOf({ status: "completed" }),
			history: async () => {
				throw new RelayError("rejected", "Not Found", { status: 404 });
			},
		};
		await mount();
		await settle();
		expect(
			say(
				"This subagent’s transcript wasn’t kept, or the computer isn’t answering.",
			),
		).toBe(true);
		expect(say("Its transcript was not kept")).toBe(false);
	});
});

/** PR #417 agent review round 1: the composer's budget and compact form (D1/D2),
 *  the model picked for a resume (M3), and the route param following a re-key
 *  (m1/D6). */
describe("the subagent screen after PR #417 round 1", () => {
	const messaging = () => {
		host.capabilities = { features: { subagent_messaging: 1 } };
		relay.history = async () => ({ entries: [row("r1")], has_more: false });
	};

	it("hands the child's composer the window budget the session screen hands its own (D1)", async () => {
		messaging();
		relay.detail = async () => detailOf();
		await mount();
		await settle();
		// The measurement plumbing is wired: the composer can report its box and
		// its lift, and the host answers with a limit (null until a box exists).
		expect(typeof host.composer?.onMeasure).toBe("function");
		expect(typeof host.composer?.onLift).toBe("function");
		expect(host.composer).toHaveProperty("limit");
		expect(typeof host.composer?.measureKey).toBe("string");
		// Portrait: no compact cap.
		expect(host.composer?.compact).toBeNull();
	});

	it("takes the compact form in short landscape, exactly as the session composer does (D2)", async () => {
		messaging();
		host.compact = true;
		host.window = { width: 844, height: 390 };
		relay.detail = async () => detailOf();
		await mount();
		await settle();
		expect(host.screen?.compact).toBe(true);
		expect(host.composer?.compact).toEqual({
			maxHeight: Math.round(390 * 0.45),
		});
		expect(String(host.composer?.measureKey)).toContain("compact");
	});

	it("holds a model picked on a SETTLED child for the resume instead of sending child_set_model (M3)", async () => {
		messaging();
		relay.detail = async () =>
			detailOf({ status: "completed", result_text: "Done.", effort: "med" });
		await mount();
		await settle();
		const sheet = host.sheet as {
			onPickModel: (model: { provider: string; model_id: string }) => void;
			effort: { kind: string; lock?: { reason: string; value: string | null } };
		};
		// Effort has no wire path on a settled child: locked with the reason.
		expect(sheet.effort.kind).toBe("locked");
		expect(sheet.effort.lock?.value).toBe("med");
		await act(async () => {
			sheet.onPickModel({ provider: "openai", model_id: "o5" });
		});
		await settle();
		const child = (host.composerInput as { child: Record<string, unknown> })
			.child;
		expect(child.resumeModel).toBe("openai/o5");
		expect(child.live).toBe(false);
		expect(child.resumable).toBe(true);
		// The chip (model id, as chips are drawn) and the sheet's tick show the pick.
		expect(host.sheet?.selectedModel).toBe("openai/o5");
		expect(
			(host.composer as { modelChip: { text: string } }).modelChip.text,
		).toBe("o5");
	});

	it("a LIVE child keeps the child_set_model path: nothing is held for a resume", async () => {
		messaging();
		relay.detail = async () => detailOf({ effort: "med" });
		await mount();
		await settle();
		const child = (host.composerInput as { child: Record<string, unknown> })
			.child;
		expect(child.live).toBe(true);
		expect(child.resumeModel).toBeNull();
		// Not the resume lock: with no rungs read yet the row says the plain
		// fact ("none"), and with rungs it is the ladder.
		expect(["ladder", "none"]).toContain(
			(host.sheet as { effort: { kind: string } }).effort.kind,
		);
	});

	it("a resumed ack re-keys the ROUTE PARAM as well as the pane, so a reload lands on the live child (m1/D6)", async () => {
		messaging();
		relay.detail = async (job) => detailOf({ job_id: job });
		await mount();
		await settle();
		const child = (
			host.composerInput as {
				child: { onResumed: (next: string, from: string | null) => void };
			}
		).child;
		await act(async () => {
			child.onResumed("job-qa-r1", "job-qa");
		});
		await settle();
		expect(host.router.setParams).toHaveBeenCalledWith({ jobId: "job-qa-r1" });
		// The pane remounted on the new id and read its detail.
		expect(detailCalls).toContain("job-qa-r1");
		expect(
			(host.composerInput as { child: { jobId: string } }).child.jobId,
		).toBe("job-qa-r1");
	});
});
