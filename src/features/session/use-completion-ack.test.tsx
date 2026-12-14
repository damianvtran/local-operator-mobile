/** Mount the production gate and send through the real relay client and
 * response validator. Only the OS events, focus and network are synthetic. */
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type {
	CompletionAttention,
	SessionProjection,
	SessionSummary,
	TranscriptEntry,
} from "@/contracts";
import { sidebarAttention } from "@/features/sessions/session-projection";
import { RelayEndpoints, RelayHttpClient } from "@/relay";
import { drawerRows } from "@/state/drawer-reads";
import { createListStore } from "@/state/list-store";
import { type DomShim, installDomShim } from "@/testing/dom-shim";
import { ACK_CHECK_MS } from "./completion-ack";
import {
	type CompletionAckInput,
	useCompletionAck,
} from "./use-completion-ack";

const host = vi.hoisted(() => ({
	focused: true,
	listener: null as null | ((state: string) => void),
}));
vi.mock("expo-router", () => ({ useIsFocused: () => host.focused }));
vi.mock("react-native", () => ({
	AppState: {
		currentState: "active",
		addEventListener: (_event: string, listener: (state: string) => void) => {
			host.listener = listener;
			return {
				remove: () => {
					host.listener = null;
				},
			};
		},
	},
}));

const human = {
	sequence: 4,
	completion_token: "reply",
	anchor_id: "a4",
	kind: "complete",
	at_ms: 4000,
} as const;
const retained: CompletionAttention = {
	conversation_id: "session/abc",
	completion_token: "ambient",
	anchor_id: "a7",
	kind: "complete",
	unseen: true,
	revision: [7, 2],
	human_unread: human,
	human_unread_supported: true,
};
const entry = { id: "a4", final: true, text_complete: true } as TranscriptEntry;
const visible = { sessionId: "abc", anchorId: "a4", token: "reply" };
const reader = (anchor: typeof visible) => ({ current: () => anchor });
const projection = (attention: CompletionAttention) =>
	({
		session_id: "abc",
		streaming: false,
		attention,
		transcript: [entry],
	}) as SessionProjection;
let dom: DomShim;
let root: ReturnType<typeof createRoot>;
let client: RelayEndpoints;
let requests: unknown[];
let answer: CompletionAttention;
let respond: () => Promise<Response>;
function Probe(props: CompletionAckInput) {
	useCompletionAck(props);
	return null;
}
async function draw(overrides: Partial<CompletionAckInput> = {}) {
	await act(async () =>
		root.render(
			createElement(Probe, {
				sessionId: "abc",
				endpoints: client,
				projection: projection(retained),
				entries: [entry],
				anchorReader: reader(visible),
				blocked: false,
				...overrides,
			}),
		),
	);
	await act(async () => {
		await vi.advanceTimersByTimeAsync(ACK_CHECK_MS);
	});
}
beforeEach(() => {
	vi.useFakeTimers();
	host.focused = true;
	dom = installDomShim();
	root = createRoot(dom.container as Element);
	requests = [];
	answer = {
		...retained,
		human_unread: null,
		revision: [8, 4],
		completion_token: "later-wake",
	};
	respond = async () => Response.json({ ok: true, attention: answer });
	client = new RelayEndpoints(
		new RelayHttpClient({
			baseUrl: "https://synthetic.example.invalid",
			auth: () => ({ origin: null, cookie: null, credentials: "omit" }),
			fetchImpl: async (url, init) => {
				requests.push([
					String(url),
					init?.method,
					JSON.parse(String(init?.body)),
				]);
				return respond();
			},
		}),
	);
});
afterEach(async () => {
	await act(async () => root.unmount());
	dom.dispose();
	vi.useRealTimers();
	expect(host.listener).toBeNull();
});

/** Same press → live projection → validated relay receipt → drawer path as
 * the session screen, with no mounted end marker and no list repaint. */
function selection(overrides: Partial<SessionSummary> = {}, cached = false) {
	const list = createListStore();
	const row = {
		session_id: "abc",
		unseen: true,
		human_unread: human,
		...overrides,
	} as SessionSummary;
	const frame = (next: SessionSummary) =>
		list
			.getState()
			.applyFrame(
				{ sessions: [next], degraded: [], digest: "original" },
				1,
				0,
				cached ? "cache" : "live",
			);
	frame(row);
	const press = () => list.getState().beginDrawerVisit(row, "opened", 0);
	press();
	const visit = (patch: Partial<CompletionAckInput> = {}) =>
		draw({
			drawer: {
				list,
				generation: 0,
				routeKey: "opened",
				visit: list.getState().drawerVisit,
			},
			anchorReader: { current: null },
			entries: [],
			...patch,
		});
	const marks = () => {
		const { sessions, drawerReads } = list.getState();
		return sidebarAttention(
			drawerRows(sessions, drawerReads)[0] as SessionSummary,
		);
	};
	return { row, list, frame, press, visit, marks };
}

it("acknowledges just the selected displaced reply on a live foreground visit, without a measured end", async () => {
	const { list, press, visit, marks, frame, row } = selection({
		agent_unread_at_ms: 100,
	});
	const selected = list.getState().drawerVisit;
	press();
	expect(list.getState().drawerVisit).toBe(selected);
	await visit({ blocked: true });
	expect(list.getState().drawerReads.size).toBe(0);
	expect(requests).toEqual([]);
	await visit({ projection: { ...projection(retained), transcript: [] } });
	expect(requests).toEqual([
		[
			"https://synthetic.example.invalid/api/sessions/abc/seen",
			"POST",
			{ completion_token: "reply", target: "human_unread" },
		],
	]);
	expect(marks()).toMatchObject({ unread: false, focused: false });
	expect(list.getState().drawerVisit).toBeNull();
	expect(list.getState().lastDigest).toBe("original");
	expect(list.getState().sessions[0]).toBe(row);
	frame({ ...row, asks_open: 2 });
	expect(marks()).toMatchObject({ unread: false, focused: true, asks: 2 });
	await visit();
	expect(requests).toHaveLength(1);
	frame({
		...row,
		human_unread: { ...human, sequence: 5, completion_token: "new" },
	});
	expect(marks()).toMatchObject({ unread: true, focused: true });
	list.getState().reset();
	expect(list.getState().drawerReads.size).toBe(0);
});

it("removes only the selected notice from this drawer, never a newer one or an Inbox item", async () => {
	const { row, list, visit, frame, marks } = selection({
		agent_unread_at_ms: 100,
		unseen: false,
		human_unread: null,
	});
	await visit({ projection: { ...projection(retained), attention: {} } });
	expect(marks().focused).toBe(false);
	expect(list.getState().sessions[0]?.agent_unread_at_ms).toBe(100);
	frame({ ...row, agent_unread_at_ms: 101 });
	expect(marks()).toMatchObject({ unread: true, focused: true, atMs: 101 });
	expect(requests).toEqual([]);
});

it("clears agent_urgent_at_ms on visit independently of normal notice and re-elevates on a newer urgent revision", async () => {
	const { row, list, visit, frame, marks } = selection({
		agent_unread_at_ms: 200,
		agent_urgent_at_ms: 200,
		unseen: false,
		human_unread: null,
	});
	expect(list.getState().drawerVisit).toMatchObject({
		notice: 200,
		urgentNotice: 200,
	});
	await visit({ projection: { ...projection(retained), attention: {} } });
	expect(marks()).toMatchObject({
		urgentNotice: 0,
		unread: false,
		focused: false,
	});
	expect(list.getState().drawerVisit).toBeNull();
	expect(list.getState().sessions[0]?.agent_urgent_at_ms).toBe(200);
	// A newer normal notice wakes Unread without re-elevating the cleared urgent revision.
	frame({ ...row, agent_unread_at_ms: 250, agent_urgent_at_ms: 200 });
	expect(marks()).toMatchObject({
		urgentNotice: 0,
		unread: true,
		focused: true,
	});
	// A newer high-priority revision immediately re-elevates to Needs you.
	frame({ ...row, agent_unread_at_ms: 300, agent_urgent_at_ms: 300 });
	expect(marks()).toMatchObject({
		urgentNotice: 300,
		focused: true,
		atMs: 300,
	});
	expect(requests).toEqual([]);
});

it("rejects a warm list, different route, replacement, background, session exit and account switch", async () => {
	const cached = selection({}, true);
	await cached.visit();
	const { visit, list, row, press } = selection();
	await visit({
		drawer: {
			list,
			routeKey: "other",
			generation: 0,
			visit: list.getState().drawerVisit,
		},
	});
	await visit({
		projection: { ...projection(retained), session_id: "elsewhere" },
	});
	host.listener?.("background");
	await visit();
	host.focused = false;
	await visit();
	host.focused = true;
	host.listener?.("active");
	await visit();
	press();
	await visit({
		projection: projection({
			...retained,
			human_unread: { ...human, sequence: 5, completion_token: "next" },
		}),
	});
	expect(list.getState().drawerVisit).toBeNull();
	press();
	const old = list.getState().drawerVisit;
	list.getState().reset();
	list.getState().applyFrame({ degraded: [], sessions: [row] });
	await visit({
		drawer: { list, routeKey: "opened", generation: 0, visit: old },
	});
	expect(requests).toEqual([]);
});

it.each([
	"newer projection",
	"already read",
	"newer list",
	"unsupported target",
	"session change",
	"blur",
	"stale",
	"reset",
])("revokes an offscreen tap before catch-up on %s", async (reason) => {
	const { list, visit, frame, row } = selection();
	const old = projection({
		...retained,
		revision: [3, 2],
		completion_token: "previous",
		anchor_id: "a3",
		human_unread: {
			...human,
			sequence: 3,
			completion_token: "previous",
			anchor_id: "a3",
		},
	});
	await visit({ projection: old });
	expect(requests).toEqual([]);
	expect(list.getState().drawerVisit?.reply).toEqual(human);
	const newer = { ...human, sequence: 5, completion_token: "replacement" };
	switch (reason) {
		case "newer projection":
			await visit({
				projection: projection({ ...retained, human_unread: newer }),
			});
			break;
		case "already read":
			await visit({
				projection: projection({
					...retained,
					revision: [7, 4],
					human_unread: null,
				}),
			});
			break;
		case "newer list":
			frame({ ...row, human_unread: newer });
			break;
		case "unsupported target":
			await visit({
				projection: projection({ ...retained, human_unread_supported: false }),
			});
			break;
		case "session change":
			await visit({ sessionId: "other", projection: null });
			break;
		case "blur":
			host.focused = false;
			await visit({ projection: old });
			host.focused = true;
			break;
		case "stale":
			list.getState().markStale();
			frame(row);
			break;
		case "reset":
			list.getState().reset();
			list.getState().applyFrame({ degraded: [], sessions: [row] });
			break;
	}
	expect(list.getState().drawerVisit).toBeNull();
	await visit();
	expect(requests).toEqual([]);
	expect(list.getState().drawerReads.size).toBe(0);
});

it.each([false, true])(
	"retires the equivalent in-flight selection without consuming a fresh notice (reselected: %s)",
	async (reselect) => {
		const { visit, frame, row, list, marks } = selection({
			agent_unread_at_ms: 100,
		});
		let finish!: (response: Response) => void;
		respond = () =>
			new Promise((resolve) => {
				finish = resolve;
			});
		await visit();
		expect(marks().unread).toBe(true);
		await visit({ blocked: true });
		const next = { ...row, agent_unread_at_ms: 101 };
		frame(next);
		if (reselect) list.getState().beginDrawerVisit(next, "opened", 0);
		expect(list.getState().drawerVisit?.reply).toEqual(human);
		await act(async () => {
			finish(Response.json({ ok: true, attention: answer }));
		});
		expect(list.getState().drawerVisit?.reply).toBeUndefined();
		expect(list.getState().drawerVisit?.notice).toBe(
			reselect ? 101 : undefined,
		);
		expect(marks()).toMatchObject({ unread: true, atMs: 101 });
		await visit();
		expect(list.getState().drawerVisit).toBeNull();
		expect(marks().unread).toBe(!reselect);
		expect(requests).toHaveLength(1);
	},
);

it("does not reuse a settled selection or its send guard after a generation change", async () => {
	const { list, visit, row, press } = selection();
	await visit();
	press();
	expect(list.getState().drawerVisit).toBeNull();
	list.getState().reset();
	list.getState().applyFrame({ degraded: [], sessions: [row] });
	list.getState().beginDrawerVisit(row, "opened", 1);
	await visit({
		drawer: {
			list,
			generation: 1,
			routeKey: "opened",
			visit: list.getState().drawerVisit,
		},
	});
	expect(requests).toHaveLength(2);
	expect(list.getState().drawerVisit).toBeNull();
});

it("does not duplicate a pending receipt on reselection or hide a reply arriving in flight", async () => {
	const { visit, press, frame, row, list, marks } = selection();
	let finish!: (response: Response) => void;
	respond = () =>
		new Promise((resolve) => {
			finish = resolve;
		});
	await visit();
	await visit({ blocked: true });
	press();
	await visit();
	expect(requests).toHaveLength(1);
	expect(marks().unread).toBe(true);
	frame({
		...row,
		human_unread: { ...human, sequence: 6, completion_token: "later" },
	});
	await act(async () => {
		finish(Response.json({ ok: true, attention: answer }));
	});
	expect(list.getState().drawerReads.size).toBe(0);
	expect(list.getState().drawerVisit).toBeNull();
	expect(marks().unread).toBe(true);
});

it("keeps a failed read outstanding and cancels its selection on disconnect", async () => {
	const { list, marks, visit } = selection();
	respond = async () =>
		Response.json({ error: "superseded_completion_token" }, { status: 409 });
	await visit();
	expect(requests.length).toBeGreaterThan(0);
	expect(marks().focused).toBe(true);
	list.getState().markStale();
	expect(list.getState().drawerVisit).toBeNull();
	await visit();
	expect(marks().focused).toBe(true);
});

it("does not clear the drawer on a stale receipt and only accepts the exact settled head", async () => {
	const { visit, marks } = selection();
	const latest = {
		...retained,
		anchor_id: "a4",
		completion_token: "reply",
		revision: [4, 2] as [number, number],
	};
	answer = {
		...latest,
		revision: [4, 4],
		unseen: false,
		human_unread: null,
		completion_token: "stale",
	};
	await visit({ projection: projection(latest) });
	expect(marks().unread).toBe(true);
	answer = { ...answer, completion_token: "reply" };
	await visit({ projection: projection(latest) });
	expect(marks().unread).toBe(false);
	expect(requests.at(-1)).toEqual([
		"https://synthetic.example.invalid/api/sessions/abc/seen",
		"POST",
		{ completion_token: "reply" },
	]);
});

it("never inherits visibility across sessions, anchors, tokens, background or covered views", async () => {
	await draw({ anchorReader: { current: null } });
	await draw({ anchorReader: reader({ ...visible, sessionId: "other" }) });
	await draw({ anchorReader: reader({ ...visible, anchorId: "a7" }) });
	await draw({ anchorReader: reader({ ...visible, token: "previous" }) });
	await draw({ blocked: true });
	await draw({
		projection: projection({ ...retained, human_unread_supported: undefined }),
	});
	await draw({
		projection: {
			...projection(retained),
			transcript: [{ ...entry, text_complete: false }],
		},
	});
	host.focused = false;
	await draw();
	host.listener?.("background");
	host.focused = true;
	await draw();
	expect(requests).toEqual([]);
	host.listener?.("active");
	await draw();
	await draw();
	expect(requests).toEqual([
		[
			"https://synthetic.example.invalid/api/sessions/abc/seen",
			"POST",
			{ completion_token: "reply", target: "human_unread" },
		],
	]);
});

it("does not follow a targeted read with a broad read of the refreshed ambient head", async () => {
	const before: CompletionAttention = {
		...retained,
		revision: [2, 0],
		human_unread: { ...human, sequence: 1 },
	};
	answer = { ...before, revision: [2, 1], human_unread: null };
	const rows = [entry, { ...entry, id: "a7" }];
	await draw({
		projection: { ...projection(before), transcript: rows },
		entries: rows,
	});
	// Even seeing B after A's receipt has landed cannot authorize reading B.
	await draw({
		projection: { ...projection(answer), transcript: rows },
		entries: rows,
		anchorReader: reader({ ...visible, anchorId: "a7", token: "ambient" }),
	});
	expect(requests).toEqual([
		[
			"https://synthetic.example.invalid/api/sessions/abc/seen",
			"POST",
			{ completion_token: "reply", target: "human_unread" },
		],
	]);
});

it("sends a plain current token for a legacy head and retries a false success", async () => {
	const current: CompletionAttention = {
		...retained,
		human_unread: undefined,
		human_unread_supported: undefined,
		completion_token: "reply",
		anchor_id: "a4",
		revision: [4, 0],
	};
	answer = current;
	await draw({ projection: projection(current) });
	expect(requests).toHaveLength(2);
	answer = { ...current, unseen: false, revision: [4, 4] };
	await draw({ projection: projection(current) });
	await draw({ projection: projection(current) });
	expect(requests).toHaveLength(3);
	for (const sent of requests)
		expect(sent).toEqual([
			"https://synthetic.example.invalid/api/sessions/abc/seen",
			"POST",
			{ completion_token: "reply" },
		]);
});
