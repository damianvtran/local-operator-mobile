/**
 * A mounted conversation row repaints its keyed copy on a late backend language
 * frame (PR #302 agent review R1 / QA Q2).
 *
 * THE DEFECT. `SessionRow` is memoised on the session's identity (perf audit
 * P11, `session-row-renders.test.ts`), and the conversation list re-renders it
 * only when a prop moves. `t()` reads the locale at call time, but nothing
 * re-rendered an already-mounted row when the config stream moved the
 * language: the "new" marker, the agents count chip and the row's tag
 * announcement kept the old language until the minute tick moved `now`
 * (`conversations-pane.tsx`), up to 60 s later.
 *
 * WHY A MOUNTED TEST. Only a real render through the memo proves a frame moves
 * the painted words; a source assertion could prove the hook call is present,
 * not that it reaches the chips. So the REAL `SessionRow` renders the REAL
 * `ListRow` (where the chips live) through react-dom, the language moves ONLY
 * through the config store's real reducer, and the props never change — the
 * memo is never handed a reason to re-render. Only boundaries Node cannot load
 * are replaced: react-native's primitives (recorded), the avatar pipeline
 * (`AgentListRow` forwards to the real `ListRow` without a picture), the tag
 * line (the ROW's announcement is what is asserted), and the connection
 * provider's `useLocaleFrame`, bound to this test's config store in the same way
 * `projects/__tests__/locale-frame-mounted.test.tsx` does.
 *
 * A busy row carries a direct reply and open asks independently. Both the
 * badge and the spoken "new" must repaint without losing the working state.
 */
import {
	act,
	createElement,
	Fragment,
	isValidElement,
	type ReactNode,
} from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useStore } from "zustand";
import type { SessionSummary } from "@/contracts";
import {
	activeDirection,
	activeLocale,
	renderFor,
	resetLocaleSource,
	setLocaleSource,
} from "@/i18n";
import { createConfigStore } from "@/state/config-store";
import { type DomShim, installDomShim } from "@/testing/dom-shim";
import { asksBadgeId } from "@/ui/a11y";

const host = vi.hoisted(() => ({
	texts: [] as string[],
	classes: new Map<string, string>(),
	icons: [] as string[],
	scale: 1,
	store: null as unknown as ReturnType<
		typeof import("@/state/config-store").createConfigStore
	>,
}));

function strings(node: unknown): string[] {
	if (typeof node === "string") return [node];
	if (Array.isArray(node)) return node.flatMap(strings);
	return [];
}

/** Records every string prop (accessible names included) and string child it
 *  is handed, and renders element-valued props so nested copy is recorded. */
function Recorder(props: Record<string, unknown>): ReactNode {
	const nested: ReactNode[] = [];
	for (const [name, value] of Object.entries(props)) {
		if (name === "children") continue;
		if (typeof value === "string") host.texts.push(value);
		else if (isValidElement(value)) nested.push(value);
	}
	const children =
		typeof props.children === "function"
			? (props.children as (state: { pressed: boolean }) => ReactNode)({
					pressed: false,
				})
			: (props.children as ReactNode);
	if (typeof props.className === "string") {
		if (typeof props.testID === "string")
			host.classes.set(props.testID, props.className);
		if (typeof children === "string")
			host.classes.set(children, props.className);
	}
	host.texts.push(...strings(children));
	return createElement(Fragment, null, ...nested, children ?? null);
}

vi.mock("react-native", () => {
	class Value {
		constructor(public value: number) {}
		setValue(next: number): void {
			this.value = next;
		}
	}
	const animation = { start: () => undefined, stop: () => undefined };
	return {
		View: Recorder,
		Text: Recorder,
		Pressable: Recorder,
		ActivityIndicator: () => null,
		Animated: {
			View: Recorder,
			Value,
			loop: () => animation,
			sequence: () => animation,
			timing: () => animation,
		},
		Platform: { OS: "ios", select: (o: Record<string, unknown>) => o.ios },
		PixelRatio: { getFontScale: () => 1 },
		useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1 }),
	};
});
vi.mock("lucide-react-native", () => ({
	Check: () => {
		host.icons.push("Check");
		return null;
	},
	CircleAlert: () => {
		host.icons.push("CircleAlert");
		return null;
	},
	Pin: () => {
		host.icons.push("Pin");
		return null;
	},
}));
vi.mock("react-native-svg", () => ({
	default: (props: Record<string, unknown>) => {
		host.icons.push(`Svg:${props.width}x${props.height}`);
		return (props.children as ReactNode) ?? null;
	},
	Rect: () => {
		host.icons.push("Rect");
		return null;
	},
}));
vi.mock("@/ui/appearance", () => ({
	useTokenColor: () => "#000000",
	useReducedMotion: () => true,
}));
vi.mock("@/ui/text-scale-provider", () => ({
	useTextScale: () => ({ effectiveScale: host.scale }),
}));
vi.mock("@/ui/components/shimmer", () => ({ Shimmer: () => null }));
vi.mock("@/features/sessions/tag-line", () => ({
	SessionTagLine: () => null,
}));
vi.mock("@/features/session/outbox", () => ({ useOutboxPhase: () => null }));
vi.mock("@/features/auth/connection-provider", () => ({
	useLocaleFrame: () => useStore(host.store, (state) => state.language),
}));
vi.mock("@/features/agent-avatar/agent-avatar-view", async () => {
	const { ListRow } = await import("@/ui/components/list-row");
	return {
		AgentListRow: ({
			avatarRef: _avatarRef,
			avatarTestID: _avatarTestID,
			reserveLeading: _reserveLeading,
			...props
		}: Record<string, unknown>) =>
			createElement(ListRow, props as Parameters<typeof ListRow>[0]),
	};
});

const { SessionRow } = await import("@/features/sessions/session-row");
const { DirectionProvider } = await import("@/ui/direction");

const SESSION = {
	session_id: "session-1",
	section: "active",
	pinned: false,
	conversation_name: "Payments",
	cwd: "/home/me/payments",
	model_label: "anthropic/claude-opus-5",
	streaming: false,
	needs_attention: false,
	unseen: true,
	human_unread: {
		sequence: 2,
		at_ms: 1_700_000_000_000,
		completion_token: "direct",
		anchor_id: "a2",
		kind: "complete",
	},
	asks_open: 2,
	pending_kind: "",
	leaving: "",
	updating: "",
	subagents_running: 3,
	subagents_queued: 0,
	todos_open: 0,
	mtime: 1_700_000_000,
	completion_kind: "",
	tags: [{ id: "t1", name: "work" }],
} as unknown as SessionSummary;

/** The keyed copy this row paints, with the arguments it paints it with. */
const COPY = [
	["mobile.sidebar.row.new", {}],
	["mobile.sidebar.row_label.working", {}],
	["mobile.sidebar.row.asks", { count: 2 }],
	["mobile.sidebar.row.agents", { count: 3 }],
	["mobile.sidebar.tags.announcement", { names: "work" }],
] as const;

let dom: DomShim;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
	host.store = createConfigStore({ now: () => 1 });
	host.texts = [];
	host.classes.clear();
	host.icons = [];
	host.scale = 1;
	setLocaleSource(() => host.store.getState().language);
	dom = installDomShim();
	root = createRoot(dom.container as Element);
});
afterEach(async () => {
	await act(async () => root.unmount());
	dom.dispose();
	resetLocaleSource();
});

const frame = (language: string, at: number): void =>
	host.store
		.getState()
		.applyFrame({ changed_keys: ["language"], language }, at);

/** Whether some recorded string carries `text` (the tag announcement is folded
 *  into the row's one accessible name, so it is a substring there). */
const painted = (text: string): boolean =>
	host.texts.some((recorded) => recorded.includes(text));

describe("a queued ask is distinct from the folder, unread dot and blocking gate", () => {
	const badge = asksBadgeId(SESSION.session_id);
	async function paint(changes: Partial<SessionSummary>, section = "active") {
		host.texts = [];
		host.classes.clear();
		host.icons = [];
		await act(async () =>
			root.render(
				<DirectionProvider
					direction={activeDirection()}
					locale={activeLocale()}
				>
					<SessionRow
						session={{ ...SESSION, subagents_running: 0, ...changes }}
						section={section}
						selected
						now={1_700_000_100}
						tagsAssignable={false}
						reserveLeading={false}
						onActivate={() => undefined}
					/>
				</DirectionProvider>,
			),
		);
	}

	it("keeps the warning ask count when read and removes it on resolution", async () => {
		frame("en", 2);
		for (const unseen of [true, false]) {
			await paint({ asks_open: 1, unseen });
			expect(host.classes.get(badge)).toContain("bg-warning-wash");
			expect(host.classes.get(badge)).toContain("border-warning-border");
			expect(host.classes.get("1 ask")).toContain("text-warning");
			expect(
				host.texts.filter((text) => text.includes("1 ask, not a blocker")),
			).toEqual([expect.stringContaining(SESSION.conversation_name)]);
			expect(painted(renderFor("mobile.sidebar.row.new", {}, "en"))).toBe(
				unseen,
			);
		}
		await paint({ asks_open: 0, unseen: false });
		expect(host.texts).not.toContain(badge);
		expect(painted("1 ask")).toBe(false);
	});

	it("keeps a real gate in danger ink beside a warning ask badge, never badges a legacy gate", async () => {
		frame("en", 2);
		await paint({
			needs_attention: true,
			pending_kind: "approval",
			streaming: true,
		});
		expect(host.classes.get("approval")).toContain("text-danger");
		expect(host.classes.get(badge)).toContain("bg-warning-wash");
		await paint({
			needs_attention: true,
			pending_kind: "ask",
			asks_open: undefined,
		});
		expect(host.classes.get("question")).toContain("text-danger");
		expect(host.texts).not.toContain(badge);
	});

	it("renders urgent PriorityBars + status word, error CircleAlert, and elevated Pin cues", async () => {
		frame("en", 2);
		await paint(
			{
				asks_open: 0,
				unseen: false,
				human_unread: null,
				agent_unread_at_ms: 1_700_000_050_000,
				agent_urgent_at_ms: 1_700_000_050_000,
				pinned: true,
			},
			"needs_you",
		);
		expect(host.icons).toContain("Svg:14x12");
		expect(host.icons.filter((name) => name === "Rect")).toHaveLength(3);
		expect(host.icons).toContain("Pin");
		expect(host.classes.get("urgent")).toContain("text-warning");
		expect(painted("urgent update")).toBe(true);
		expect(painted("pinned")).toBe(true);

		// In Pinned section itself, the redundant pin glyph and "pinned" suffix stay off.
		await paint(
			{
				asks_open: 0,
				unseen: false,
				human_unread: null,
				pinned: true,
			},
			"pinned",
		);
		expect(host.icons).not.toContain("Pin");
		expect(painted("pinned")).toBe(false);

		// Unread resting error paints CircleAlert + "error" in text-danger + "stopped with an error".
		await paint(
			{
				asks_open: 0,
				unseen: true,
				human_unread: {
					sequence: 3,
					at_ms: 1_700_000_050_000,
					completion_token: "err",
					anchor_id: "a3",
					kind: "error",
				},
			},
			"needs_you",
		);
		expect(host.icons).toContain("CircleAlert");
		expect(host.classes.get("error")).toContain("text-danger");
		expect(painted("stopped with an error")).toBe(true);
	});

	it("keeps the Urdu count at large text while progress yields", async () => {
		frame("ur", 2);
		host.scale = 3;
		await paint({
			subagents_running: 3,
			needs_attention: true,
			pending_kind: "ask",
		});
		const asks = renderFor("mobile.sidebar.row.asks", { count: 2 }, "ur");
		expect(host.classes.get(asks)).toContain("text-warning");
		expect(host.classes.get(asks)).toContain("leading-none");
		expect(
			host.classes.has(
				renderFor("mobile.sidebar.row_status.question", {}, "ur"),
			),
		).toBe(false);
		expect(host.texts).not.toContain(
			renderFor("mobile.sidebar.row.agents", { count: 3 }, "ur"),
		);
	});
});

it.each([false, true])(
	"shows a peer question without a gate, count or local receipt (busy: %s)",
	async (busy) => {
		frame("fr", 2);
		await act(async () =>
			root.render(
				createElement(SessionRow, {
					session: {
						...SESSION,
						locality: "remote",
						reachable: true,
						owner_device_name: "Studio",
						pending: null,
						pending_queued: true,
						running: busy,
						live_state: busy ? "busy" : "idle",
					},
					section: "unread",
					selected: false,
					now: 1_700_000_100,
					tagsAssignable: false,
					reserveLeading: false,
					onActivate: () => undefined,
				}),
			),
		);
		const question = renderFor("mobile.sidebar.row_status.question", {}, "fr");
		expect(host.texts).toContain(question);
		expect(host.classes.get(question)).toContain("text-warning");
		expect(host.texts).not.toContain(asksBadgeId(SESSION.session_id));
		expect(
			painted(
				renderFor(
					"mobile.sidebar.row.asks_not_blocker",
					{ asks: question },
					"fr",
				),
			),
		).toBe(true);
		expect(
			painted(renderFor("mobile.sidebar.row_label.working", {}, "fr")),
		).toBe(busy);
		expect(
			painted(
				renderFor(
					"mobile.sidebar.row_label.waiting",
					{ kind: "question" },
					"fr",
				),
			),
		).toBe(false);
		expect(painted(renderFor("mobile.sidebar.row.new", {}, "fr"))).toBe(false);
		for (const count of [1, 2])
			expect(
				painted(renderFor("mobile.sidebar.row.asks", { count }, "fr")),
			).toBe(false);
	},
);

describe("a mounted conversation row repaints on a language frame", () => {
	it("follows fr → ur without a prop change or the minute tick", async () => {
		for (const [key, params] of COPY) {
			// Guard: a key whose fr and ur (or ur and English) render the same
			// could pass without any repaint.
			expect(renderFor(key, params, "fr")).not.toBe(
				renderFor(key, params, "ur"),
			);
			expect(renderFor(key, params, "ur")).not.toBe(
				renderFor(key, params, "en"),
			);
		}
		const onActivate = () => undefined;
		const onLongPress = () => undefined;
		frame("fr", 2);
		await act(async () =>
			root.render(
				createElement(SessionRow, {
					session: SESSION,
					section: "active",
					selected: false,
					now: 1_700_000_100,
					tagsAssignable: true,
					// Required prop; no row in this fixture list has a picture.
					reserveLeading: false,
					onActivate,
					onLongPress,
				}),
			),
		);
		for (const [key, params] of COPY) {
			expect(painted(renderFor(key, params, "fr"))).toBe(true);
		}

		host.texts = [];
		await act(async () => frame("ur", 3));
		for (const [key, params] of COPY) {
			expect(painted(renderFor(key, params, "ur"))).toBe(true);
			expect(painted(renderFor(key, params, "fr"))).toBe(false);
		}
	});
});
