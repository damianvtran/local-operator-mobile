import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PendingEcho } from "@/features/session/pending-echo";
import type { StartupSnapshot } from "./startup-coordinator";

/**
 * Operator report, TestFlight 906 (2026-11-13), asserted on RENDERED markup
 * (the Node server renderer with host primitives serialised as data
 * attributes — `steer-bubble.test.tsx`'s pattern):
 *
 *  1. "remove this conversation started banner at the top of conversations
 *     started on mobile" — no idle row; only a compact needs-answer row.
 *  2. "make sure that the user message appears smoothly in the view
 *     optimistically … and that the thinking state … [is] resolved
 *     immediately" — before the start returns, the preview carries the
 *     message and the working line.
 *  4. "The image attachment doesn't appear optimistically with the user
 *     message" — the pending row paints the envelope's own image, and seeds the
 *     cache the settled row reads, so handover keeps the picture.
 */

vi.mock("react-native", async (importOriginal) => {
	const actual = await importOriginal<typeof import("react-native")>();
	const { createElement } = await import("react");
	type HostProps = {
		children?: import("react").ReactNode;
		className?: string;
		testID?: string;
		accessibilityLabel?: string;
	};
	const host =
		(tag: string) =>
		({ children, className, testID, accessibilityLabel }: HostProps) =>
			createElement(
				tag,
				{
					"data-class": className,
					"data-testid": testID,
					"aria-label": accessibilityLabel,
				},
				children,
			);
	return {
		...actual,
		View: host("div"),
		Text: host("span"),
		Pressable: ({
			children,
			testID,
			onPress,
			accessibilityLabel,
			accessibilityRole,
		}: Omit<HostProps, "children"> & {
			children?:
				| React.ReactNode
				| ((state: { pressed: boolean }) => React.ReactNode);
			onPress?: () => void;
			accessibilityRole?: string;
		}) => {
			if (testID && onPress) presses.set(testID, onPress);
			return createElement(
				"div",
				{
					"data-testid": testID,
					"aria-label": accessibilityLabel,
					role: accessibilityRole,
				},
				typeof children === "function"
					? children({ pressed: false })
					: children,
			);
		},
		ActivityIndicator: () => null,
		ScrollView: host("div"),
	};
});
/* The live bar is the REAL `TurnBar` (that is the point: one bar, one look); only
 * its native chevron icon is stubbed, as `turn-bar.test.ts` does. */
vi.mock("lucide-react-native", async () => {
	const { createElement } = await import("react");
	return {
		ChevronRight: () => createElement("svg", { "data-chevron": "" }),
	};
});
vi.mock("@/ui/appearance", async () => {
	const { THEMES } = await import("@/ui/tokens.gen");
	return {
		useReducedMotion: () => false,
		useTheme: () => ({ active: THEMES[0] }),
		useTokenColor: (role: string) => `token:${role}`,
	};
});
vi.mock("@/ui/text-scale-provider", () => ({
	useTextScale: () => ({ effectiveScale: 1 }),
}));
vi.mock("@/features/session/components/user-message-clamp", async () => {
	const { createElement } = await import("react");
	return {
		UserMessageClamp: ({ children }: { children: React.ReactNode }) =>
			createElement("section", { "data-clamp": "" }, children),
	};
});
/* The image view stands in for `expo-image`: it prints what the real
 * component's FIRST frame would paint — the cache's synchronous answer for
 * exactly the (loader, entry, index) it was handed. */
vi.mock("@/features/session/components/transcript-image", async () => {
	const { createElement } = await import("react");
	const { transcriptImages } = await import("@/features/session/image-cache");
	return {
		TranscriptImage: ({
			entryId,
			index,
			load,
			testID,
		}: {
			entryId: string;
			index: number;
			load: (id: string, i: number) => Promise<string | null>;
			testID: string;
		}) =>
			createElement("img", {
				"data-testid": testID,
				"data-entry": entryId,
				src: transcriptImages.peek(load, entryId, index)?.uri ?? "SKELETON",
			}),
	};
});
const runtime = {
	streaming: false,
	entries: [] as unknown[],
	projection: null as null | Record<string, unknown>,
	streamingRowId: null,
	loadImage: async () => null,
	supplements: [],
	projectionPid: null,
	loadSupplementDocument: () => undefined,
	loadSupplementFile: () => undefined,
	loadSupplementSound: () => undefined,
	supplementCommand: () => undefined,
};
vi.mock("@/features/session/use-session", () => ({
	useSessionRuntime: () => runtime,
}));
vi.mock("expo-router", () => ({
	useIsFocused: () => true,
	useRouter: () => ({ push: () => {} }),
	useNavigationContainerRef: () => ({
		isReady: () => false,
		getRootState: () => undefined,
		dispatch: () => undefined,
	}),
}));
/* The list stands in as its own three slots, in the order it renders them:
 * the empty state (only with no rows), then the pending footer. */
vi.mock("@/features/session/components/transcript-list", async () => {
	const { createElement } = await import("react");
	return {
		TranscriptList: ({
			entries,
			empty,
			pending,
			liveBar,
			testID,
		}: {
			entries: unknown[];
			empty?: React.ReactElement | null;
			pending?: React.ReactElement | null;
			liveBar?: unknown;
			testID: string;
		}) =>
			createElement(
				"main",
				{
					"data-testid": testID,
					// What the host ASKED the list for; whether the list adds the bar is
					// `transcript-live-bar.test.ts`'s (it owns the plan).
					"data-live-bar": liveBar == null ? "" : JSON.stringify(liveBar),
				},
				entries.length === 0 ? (empty ?? null) : null,
				pending ?? null,
			),
	};
});

// Run the real Button over a host shim: capture what it actually wires to
// Pressable, without replacing the action selection or the button itself.
const presses = vi.hoisted(() => new Map<string, () => void>());

const { StartupPending } = await import("@/features/home/startup-pending");
const { StartupPreview, StartupTranscript } = await import(
	"./startup-transcript"
);
const { PendingEchoRow } = await import(
	"@/features/session/components/pending-echo-row"
);
const { transcriptImages } = await import("@/features/session/image-cache");
const { echoImageUri, LOCAL_ECHO_IMAGES } = await import(
	"@/features/session/pending-echo"
);
const { t } = await import("@/i18n");

const IMAGE = { data_b64: "iVBORw0KGgo=", mime_type: "image/png" };
const echo = (overrides: Partial<PendingEcho> = {}): PendingEcho => ({
	commandId: "cmd-1",
	text: "look at this",
	imageCount: 1,
	images: [IMAGE],
	op: "prompt",
	accepted: false,
	...overrides,
});

const LIVE_BAR_ATTR = /data-live-bar="([^"]*)"/;
const BAR_DIV = /<div[^>]*data-testid="live-turn-bar"/;
const PADDED_BAR_DIV =
	/<div data-class="pt-2"><div[^>]*data-testid="live-turn-bar"/;

/** The spec the host passed the (stand-in) list's `liveBar`, or `null`. */
const liveBarAsked = (markup: string): Record<string, unknown> | null => {
	const raw = markup.match(LIVE_BAR_ATTR)?.[1] ?? "";
	return raw === "" ? null : JSON.parse(raw.replaceAll("&quot;", '"'));
};

beforeEach(() => {
	presses.clear();
	runtime.projection = null;
	runtime.entries = [];
});

describe("1 — no 'Conversation started' banner", () => {
	it("renders no idle row above a just-started conversation", () => {
		runtime.projection = { pending: null, streaming: false, activity: "" };
		const markup = renderToStaticMarkup(
			createElement(StartupTranscript, {
				sessionId: "s1",
				onStreaming: () => {},
			}),
		);
		expect(markup).not.toContain("Conversation started");
		expect(markup).not.toContain(t("mobile.session.conversation_details"));
		expect(markup).not.toContain('data-testid="startup-open-conversation"');
		expect(markup).not.toContain('data-testid="startup-needs-answer"');
	});

	it("keeps one compact, catalogued row when the agent needs an answer", () => {
		runtime.projection = {
			pending: { kind: "ask" },
			streaming: false,
			activity: "",
		};
		const markup = renderToStaticMarkup(
			createElement(StartupTranscript, {
				sessionId: "s1",
				onStreaming: () => {},
			}),
		);
		expect(markup).toContain('data-testid="startup-needs-answer"');
		expect(markup).toContain(t("mobile.home.transcript.needs_answer"));
		expect(markup).not.toContain("This conversation needs your answer.");
		expect(markup).toContain('data-testid="startup-open-conversation"');
		/* Design round 1, D2: the one action on the row reads as a button (the
		 *  outline variant's control border), not as the label's quiet ink.
		 *  Source-level: this file's host mocks do not render Button's frame. */
		const source = readFileSync(
			new URL("./startup-transcript.tsx", import.meta.url),
			"utf8",
		);
		const action = source.slice(
			source.indexOf("answer_in_conversation"),
			source.indexOf("testID={CONTROL.startupOpenConversation}"),
		);
		expect(action).toContain('variant="outline"');
		expect(action).not.toContain('variant="quiet"');
	});
});

describe("start recovery rendered beside the saved message", () => {
	it.each(["starting", "unconfirmed", "recover"] as const)(
		"an empty %s hold explains the fixed settings and shows no active controls",
		(phase) => {
			const snapshot: StartupSnapshot = {
				version: 1,
				scope: "synthetic",
				sessionId: null,
				phase,
				createRequestId: "00000000-0000-4000-8000-000000000001",
				draft: { text: "", images: [] },
				selection: { cwd: "/synthetic" },
				queue: [],
				delivered: [],
				loaded: true,
				retrying: false,
				error: null,
			};
			const markup = renderToStaticMarkup(
				<StartupPending
					snapshot={snapshot}
					onRetry={vi.fn()}
					onResume={vi.fn()}
					onOpenConversations={vi.fn()}
					onViewQueue={vi.fn()}
				/>,
			);
			expect(markup).toContain(t("mobile.home.start.paused_settings"));
			expect(markup).not.toContain(t("mobile.home.starting"));
			expect(presses.size).toBe(0);
			// Use the same no-work decision for the splash, work list and Send.
			const home = readFileSync(
				new URL("../home/home.tsx", import.meta.url),
				"utf8",
			);
			expect(home).toContain(
				"const starting = hasStartingWork(startup.snapshot)",
			);
			expect(home).toContain('starting ? "Queue message" : "Send message"');
		},
	);

	it.each([
		[
			"unconfirmed",
			undefined,
			true,
			"startup-retry",
			"Retry",
			"mobile.home.start.unconfirmed_keyed",
		],
		[
			"refused",
			"receipts",
			true,
			"startup-retry",
			"Retry",
			"mobile.home.start.receipts_unavailable",
		],
		[
			"unconfirmed",
			"capability",
			false,
			"startup-retry",
			"Retry",
			"mobile.home.start.capability_unconfirmed",
		],
		[
			"unconfirmed",
			"conflict",
			true,
			"startup-check-conversations",
			"Open conversations",
			"mobile.home.start.conflict",
		],
		[
			"unconfirmed",
			undefined,
			false,
			"startup-check-conversations",
			"Open conversations",
			"mobile.home.start.unconfirmed_legacy",
		],
		[
			"recover",
			undefined,
			true,
			"startup-resume",
			"Resume",
			"mobile.home.start.indeterminate",
		],
	] as const)(
		"%s / %s, keyed=%s paints and wires just %s",
		(phase, startHold, keyed, id, label, message) => {
			const snapshot: StartupSnapshot = {
				version: 1,
				scope: "synthetic",
				sessionId: null,
				phase,
				startHold,
				...(keyed
					? { createRequestId: "00000000-0000-4000-8000-000000000001" }
					: {}),
				draft: { text: "", images: [] },
				selection: { cwd: "/synthetic" },
				queue: [{ op: "prompt", command_id: "c1", text: "saved text" }],
				delivered: [],
				loaded: true,
				retrying: false,
				error: t(message),
			};
			const handlers = {
				onRetry: vi.fn(),
				onResume: vi.fn(),
				onOpenConversations: vi.fn(),
				onViewQueue: vi.fn(),
			};
			const markup = renderToStaticMarkup(
				<StartupPending snapshot={snapshot} {...handlers} />,
			);
			expect(markup).toContain(
				`data-testid="${id}" aria-label="${label}" role="button"`,
			);
			expect(markup).toContain('data-testid="startup-view-queue"');
			expect([...presses.keys()]).toEqual([id, "startup-view-queue"]);
			expect(markup).toContain('role="button"');
			presses.get(id)?.();
			expect(handlers.onRetry).toHaveBeenCalledTimes(
				id === "startup-retry" ? 1 : 0,
			);
			expect(handlers.onResume).toHaveBeenCalledTimes(
				id === "startup-resume" ? 1 : 0,
			);
			expect(handlers.onOpenConversations).toHaveBeenCalledTimes(
				id === "startup-check-conversations" ? 1 : 0,
			);
			expect(handlers.onViewQueue).not.toHaveBeenCalled();
		},
	);

	it("keeps the saved prompt visible without an ambiguous caption or spinner", async () => {
		const { startupEchoes } = await import("./startup-echoes");
		const echoes = startupEchoes({
			phase: "unconfirmed",
			createRequestId: "00000000-0000-4000-8000-000000000001",
			queue: [{ op: "prompt", command_id: "c1", text: "saved text" }],
			delivered: [],
		});
		const markup = renderToStaticMarkup(<StartupPreview echoes={echoes} />);
		expect(markup).toContain("saved text");
		expect(markup).toContain(t("mobile.home.start.message_saved"));
		expect(markup).not.toContain(
			t("mobile.session.pending_echo.not_confirmed_plain"),
		);
		expect(markup).not.toContain('data-testid="startup-working-line"');
	});
});

describe("2 — the first message is on screen before the start returns", () => {
	it("the preview paints the message, its image and the working line at once", () => {
		const markup = renderToStaticMarkup(
			createElement(StartupPreview, { echoes: [echo()] }),
		);
		expect(markup).toContain("look at this");
		expect(markup).toContain('data-testid="pending-echo-cmd-1"');
		expect(markup).toContain(t("mobile.session.pending_echo.sending"));
		expect(markup).toContain('data-testid="live-turn-bar"');
		/* The optimistic bar is the turn bar's own look (shimmering "Thinking"),
		 * not the retired spinner row's "Working" — and nothing to open behind it. */
		expect(markup).toContain(t("relay.transcript.tool_group.thinking"));
		expect(markup).not.toContain(
			t("relay.chrome.session.subtitle.working_plain"),
		);
		expect(markup).not.toContain("data-chevron");
		/* Hand-over geometry: the bar sits under the message at the `pt-2` the list
		 * gives the real bar after a user row, so the swap to the adopted
		 * transcript moves it by nothing (measured 8 pt when it was flush). */
		expect(markup).toMatch(PADDED_BAR_DIV);
	});

	it("names the agent a chat was started with until the turn reports in", () => {
		const markup = renderToStaticMarkup(
			createElement(StartupPreview, {
				echoes: [echo()],
				startingAs: "Lopdev",
			}),
		);
		expect(markup).toContain(
			t("mobile.home.identity.starting_with", { name: "Lopdev" }),
		);
	});

	it("a failed row is marked and gets no working line spinning beside it", () => {
		const markup = renderToStaticMarkup(
			createElement(StartupPreview, {
				echoes: [echo({ failure: "unconfirmed" })],
			}),
		);
		/* A legacy start has no Retry: its caption cannot point at a replay. */
		expect(markup).toContain(
			t("mobile.session.pending_echo.not_confirmed_plain"),
		);
		expect(markup).not.toContain(
			t("mobile.session.pending_echo.not_confirmed"),
		);
		expect(markup).not.toContain('data-testid="live-turn-bar"');
	});

	it("after adoption the row sits in the transcript, not under a 'waiting' line", () => {
		const markup = renderToStaticMarkup(
			createElement(StartupTranscript, {
				sessionId: "s1",
				onStreaming: () => {},
				echoes: [echo({ accepted: true })],
			}),
		);
		expect(markup).toContain('data-testid="pending-echo-cmd-1"');
		/* The adopted transcript asks its list for the bar (from the send, before
		 * the relay reports anything) instead of painting a second one itself. */
		expect(markup).not.toMatch(BAR_DIV);
		expect(liveBarAsked(markup)).toMatchObject({
			unanswered: true,
			testID: "live-turn-bar",
		});
		expect(markup).not.toContain(t("mobile.home.transcript.waiting"));
	});

	it("hands over to the real entry with the same id: never both on screen", () => {
		runtime.entries = [{ id: "cmd-1", kind: "user", text: "look at this" }];
		const markup = renderToStaticMarkup(
			createElement(StartupTranscript, {
				sessionId: "s1",
				onStreaming: () => {},
				echoes: [echo({ accepted: true })],
			}),
		);
		expect(markup).not.toContain('data-testid="pending-echo-cmd-1"');
	});
});

describe("4 — the image is in the optimistic bubble, and stays at handover", () => {
	it("paints the envelope's own bytes on the first frame, not a count", () => {
		const loader = async () => "relay-uri";
		const markup = renderToStaticMarkup(
			createElement(PendingEchoRow, {
				echo: echo({ commandId: "cmd-img" }),
				streaming: false,
				loadImage: loader,
			}),
		);
		expect(markup).toContain(`src="${echoImageUri(IMAGE)}"`);
		expect(markup).not.toContain("SKELETON");
		expect(markup).not.toContain(
			t("mobile.session.pending_echo.images", { count: 1 }),
		);
		// The SETTLED row (entry id = command id, image index 0, same loader)
		// peeks a settled source: no skeleton, no fetch at handover.
		expect(transcriptImages.peek(loader, "cmd-img", 0)?.uri).toBe(
			echoImageUri(IMAGE),
		);
	});

	it("paints before a session exists, under the local loader", () => {
		const markup = renderToStaticMarkup(
			createElement(PendingEchoRow, {
				echo: echo({ commandId: "cmd-pre" }),
				streaming: false,
			}),
		);
		expect(markup).toContain(`src="${echoImageUri(IMAGE)}"`);
		expect(
			transcriptImages.peek(LOCAL_ECHO_IMAGES, "cmd-pre", 0),
		).toBeDefined();
	});

	it("never overwrites the relay's own answer with the local copy", () => {
		const loader = async () => "x";
		transcriptImages.seed(loader, "cmd-known", 0, "relay-answer");
		renderToStaticMarkup(
			createElement(PendingEchoRow, {
				echo: echo({ commandId: "cmd-known" }),
				streaming: false,
				loadImage: loader,
			}),
		);
		expect(transcriptImages.peek(loader, "cmd-known", 0)?.uri).toBe(
			"relay-answer",
		);
	});

	/* Agent review round 1, M1: each seed is a whole file as a `data:` string,
	 *  so it is held under the ONE loader the settled row asks, and it leaves
	 *  at the auth boundary with the echoes. */
	it("seeds under the session's loader only, and the auth boundary drops it", async () => {
		const { clearPendingEchoes } = await import(
			"@/features/session/pending-echo"
		);
		const loader = async () => "x";
		transcriptImages.seed(loader, "relay-row", 0, "blob:relay");
		renderToStaticMarkup(
			createElement(PendingEchoRow, {
				echo: echo({ commandId: "cmd-session" }),
				streaming: false,
				loadImage: loader,
			}),
		);
		expect(transcriptImages.peek(loader, "cmd-session", 0)?.uri).toBe(
			echoImageUri(IMAGE),
		);
		expect(
			transcriptImages.peek(LOCAL_ECHO_IMAGES, "cmd-session", 0),
		).toBeUndefined();
		clearPendingEchoes();
		expect(transcriptImages.peek(loader, "cmd-session", 0)).toBeUndefined();
		// A relay answer is not a seed and stays.
		expect(transcriptImages.peek(loader, "relay-row", 0)?.uri).toBe(
			"blob:relay",
		);
	});
});

/**
 * Operator (2026-12-04): "there's still a duplicate thinking indicator … I want ONE
 * element, like desktop". The startup transcript no longer paints a bar of its
 * own beside the list: it ASKS its list for one (`liveBar`), and the list — which
 * owns the plan — adds it only when no row carries the turn
 * (`transcript-live-bar.test.ts`). What the startup host owns, and these assert:
 * when it asks, with what label and clock, and that it never paints one itself.
 */
describe("5 — the startup host asks its list for the turn's one live bar", () => {
	const user = { id: "u1", kind: "user", text: "look into it" };
	const running = {
		pending: null,
		streaming: true,
		activity: "thinking",
		activity_started_s: 3,
	};
	const render = (
		extra: Partial<Parameters<typeof StartupTranscript>[0]> = {},
	) =>
		renderToStaticMarkup(
			createElement(StartupTranscript, {
				sessionId: "s1",
				onStreaming: () => {},
				...extra,
			}),
		);

	it("a running turn asks for the catalogued Thinking, seeded with the wire's age", () => {
		runtime.projection = running;
		runtime.entries = [user];
		const markup = render();
		expect(liveBarAsked(markup)).toEqual({
			label: null,
			elapsedS: 3,
			testID: "live-turn-bar",
			unanswered: false,
		});
		// It paints none itself: no second bar beside the list's.
		expect(markup).not.toMatch(BAR_DIV);
		expect(markup).not.toContain(">thinking<");
	});

	it("an unanswered send asks from the send, naming the agent until the turn reports in", () => {
		runtime.projection = null;
		runtime.entries = [];
		expect(
			liveBarAsked(
				render({
					echoes: [echo({ commandId: "cmd-2" })],
					startingAs: "Lopdev",
				}),
			),
		).toMatchObject({
			label: t("mobile.home.identity.starting_with", { name: "Lopdev" }),
			elapsedS: 0,
			unanswered: true,
		});
	});

	it("a message sent mid-turn asks once; the list keeps the running bar's single slot", () => {
		runtime.projection = running;
		runtime.entries = [
			user,
			{ id: "tc-1", kind: "tool", tool_state: "running" },
		];
		const asked = liveBarAsked(
			render({ echoes: [echo({ commandId: "cmd-2" })] }),
		);
		// ONE spec (the old two-flag `live || (running && !carried)` painted a
		// second bar for ~1 s); `unanswered` + a carried plan resolves to none.
		expect(asked).toMatchObject({ unanswered: true, label: null, elapsedS: 3 });
	});

	it("a settled turn asks for nothing", () => {
		runtime.projection = {
			pending: null,
			streaming: false,
			activity: "",
			stop_reason: "completed",
		};
		runtime.entries = [
			user,
			{ id: "a1", kind: "assistant", text: "Done", images: [] },
		];
		expect(liveBarAsked(render())).toBeNull();
	});

	it("a failed echo is withheld from the bar, as before", () => {
		runtime.projection = { pending: null, streaming: false, activity: "" };
		runtime.entries = [];
		expect(
			liveBarAsked(render({ echoes: [echo({ failure: "unconfirmed" })] })),
		).toBeNull();
	});
});
