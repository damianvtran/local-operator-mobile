/** Mount the production gate and send through the real relay client and
 * response validator. Only the OS events, focus and network are synthetic. */
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type {
	CompletionAttention,
	SessionProjection,
	TranscriptEntry,
} from "@/contracts";
import { RelayEndpoints, RelayHttpClient } from "@/relay";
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
				return Response.json({ ok: true, attention: answer });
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
