import { act, type ReactNode, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CloudError, createCloudClient } from "@/connection/cloud-client";
import { createCloudEndpoints } from "@/connection/cloud-endpoints";
import {
	availableActions,
	cloudRequestApi,
	confirmedReceipt,
	parseRequestJson,
	type RequestItem,
	requestSetSchema,
} from "@/connection/cloud-requests";
import { installDomShim } from "@/testing/dom-shim";
import { CloudRequestSheet } from "./cloud-request-sheet";
import { CloudRequests } from "./cloud-requests";

vi.mock("expo-crypto", async () => ({
	randomUUID: (await import("node:crypto")).randomUUID,
}));
// Public requests_v1.1 get.body, deliberately independent of the request decoder.
const page = {
	schema: "requests_v1",
	session_id: "11111111111111111111111111111111",
	generation: 3,
	set_revision: "s30",
	trust_revision: "t8",
	availability: "live",
	capabilities: [
		"read",
		"deny",
		"ask_answer",
		"ask_respond",
		"ask_decline",
		"ask_dismiss",
		"ask_revise",
	],
	complete: true,
	total: 2,
	pending_count: 1,
	asks_open: 1,
	items: [
		{
			id: "r_gate1",
			kind: "approval",
			origin: "self",
			revision: "g4",
			binding: "b_gate1",
			state: "pending",
			detail_complete: false,
			actions: [{ action: "deny", proof: "none" }],
			reason: "authority_unavailable",
			gate: {
				request_id: "1111222233334444",
				kind: "approval",
				title: "bash",
				detail: "Run the workspace checks",
				options: [],
				secret: false,
				question_index: 0,
				question_total: 1,
				recommended: null,
				persist: false,
				approval_mode: "",
				approval_provenance: "",
				approval_global_mode: "",
				taint_raised: false,
				bridge_latched: false,
			},
		},
		{
			id: "r_ask1",
			kind: "ask",
			origin: "self",
			revision: "q2",
			binding: "b_ask1",
			state: "open",
			detail_complete: true,
			actions: [
				{ action: "ask_respond", proof: "none" },
				{ action: "ask_decline", proof: "none" },
				{ action: "ask_dismiss", proof: "none" },
			],
			ask: {
				ask_id: "a-1234",
				created_at: 1800000000000,
				expires_at: 1800003600000,
				timeout_s: 3600,
				urgent: false,
				status: "open",
				delivered: false,
				questions: [
					{
						id: "format",
						question: "Which format?",
						options: [
							{ label: "Table", description: "One row per item" },
							{ label: "List", description: "One bullet per item" },
						],
						multi: false,
						secret: false,
						persist: false,
						recommended: 0,
					},
				],
			},
		},
	],
};
const UUID_V4 =
	/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const sid = page.session_id;
const [gate, ask] = requestSetSchema.parse(page).items as [
	RequestItem,
	RequestItem,
];
const receipt = {
	id: "r_ask1",
	attempt_id: "30000000-0000-4000-8000-000000000001",
	action: "ask_respond",
	status: "settled",
	revision: "q3",
	state: "answered",
	delivered: false,
	answer_proof: { counted: false, surface: "remote", reason: "unsigned" },
};
const lapsed = {
	id: "r_lapsed1",
	kind: "ask",
	origin: "self",
	revision: "q6",
	binding: "b_lapsed1",
	state: "timed_out",
	detail_complete: true,
	actions: [{ action: "ask_dismiss", proof: "none" }],
	ask: {
		ask_id: "a-2345",
		created_at: 1800000000000,
		expires_at: 1800003600000,
		timeout_s: 3600,
		urgent: false,
		status: "timed_out",
		delivered: true,
		questions: [
			{
				id: "format",
				question: "Which format?",
				options: [
					{ label: "Table", description: "One row per item" },
					{ label: "List", description: "One bullet per item" },
				],
				multi: false,
				secret: false,
				persist: false,
				recommended: 0,
			},
		],
	},
};
const question = ask.ask?.questions[0];
const decision = () => ({
	action: "ask_respond" as const,
	answers: { format: ["Table"] },
});
function connect(results: unknown[] = []) {
	let current = true;
	const send = vi.fn<Parameters<typeof cloudRequestApi>[0]>(async () => {
		const result = await results.shift();
		if (result instanceof Error) throw result;
		return { result, status: 200 };
	});
	const client = new CloudRequests(sid, cloudRequestApi(send), () => current);
	const item = (index: number) => {
		const row = client.snapshot().set?.items[index];
		if (!row) throw new Error("Missing item");
		return row;
	};
	return {
		client,
		send,
		item,
		revoke: () => {
			current = false;
		},
	};
}
function detail(item: RequestItem) {
	const {
		schema,
		session_id,
		generation,
		set_revision,
		trust_revision,
		availability,
	} = page;
	return {
		schema,
		session_id,
		generation,
		set_revision,
		trust_revision,
		availability,
		item,
	};
}

// v1.1 GET /requests/{id}?attempt_id=…: a removed item may leave only
// a terminal identity. It is not a local payload or a fresh action offer.
describe("terminal Cloud request detail", () => {
	const cases = [
		{ name: "day_one_answer", source: ask, input: decision(), ack: receipt },
		{
			name: "deny",
			source: gate,
			input: { action: "deny" },
			ack: {
				id: gate.id,
				action: "deny",
				status: "settled",
				revision: "g5",
				state: "denied",
			},
		},
		{
			name: "timed_out_dismiss",
			source: lapsed,
			input: { action: "ask_dismiss" },
			ack: {
				id: lapsed.id,
				action: "ask_dismiss",
				status: "settled",
				revision: "q7",
				state: "dismissed",
			},
		},
	] as const;
	function terminal(index: 0 | 1 | 2, attempt_id: string) {
		const { source, ack } = cases[index];
		return {
			...detail(ask),
			set_revision: "s31",
			trust_revision: null,
			item: {
				id: source.id,
				kind: source.kind,
				origin: source.origin,
				state: ack.state,
				revision: ack.revision,
				detail_complete: false,
				actions: [],
			},
			receipt: { ...ack, attempt_id },
		};
	}
	async function lost(
		index: 0 | 1 | 2,
		change?: (body: ReturnType<typeof terminal>) => unknown,
	) {
		const { source, input } = cases[index];
		const pending = Promise.withResolvers<unknown>();
		const { client, item, send } = connect([
			new CloudError({ kind: "transport" }),
			pending.promise,
			{ ...page, total: 0, pending_count: 0, asks_open: 0, items: [] },
		]);
		client.observe({ requests: { ...page, total: 1, items: [source] } });
		const posted = client.submit(item(0), input);
		const id = client.snapshot().outcome?.attempt.attempt_id;
		if (!id) throw new Error("Missing attempt");
		const body = terminal(index, id);
		pending.resolve(change ? change(body) : body);
		await posted;
		expect(send.mock.calls.map(([verb]) => verb)).toEqual([
			"POST",
			"GET",
			"GET",
		]);
		expect(send.mock.calls[1]?.[2].query).toEqual({ attempt_id: id });
		expect(client.snapshot().set?.items).toEqual([]);
		expect(client.snapshot().outcome?.result).toEqual(
			change ? "unconfirmed" : body.receipt,
		);
		return body;
	}
	it.each([0, 1, 2] as const)(
		"reconciles terminal vector %i only on the receipt path",
		async (index) => {
			const body = await lost(index);
			expect(
				requestSetSchema.safeParse({ ...page, items: [body.item] }).success,
			).toBe(false);
			const api = cloudRequestApi(async () => ({ status: 200, result: body }));
			expect(
				await api.detail(sid, body.item.id, new AbortController().signal),
			).toBeNull();
		},
	);
	it("rejects mismatched or unsupported tombstones without resubmission", async () => {
		await lost(0, (b) => ({ ...b, receipt: undefined }));
		await lost(0, (b) => ({
			...b,
			receipt: { ...b.receipt, attempt_id: receipt.attempt_id },
		}));
		await lost(0, (b) => ({
			...b,
			receipt: { ...b.receipt, id: "r_another" },
		}));
		await lost(0, (b) => ({ ...b, generation: 4 }));
		await lost(1, (b) => ({ ...b, item: { ...b.item, state: "pending" } }));
		for (const patch of [
			{ state: "open" },
			{ actions: [{ action: "ask_respond", proof: "none" }] },
			{ revision: "q4" },
			{ state: "declined" },
			{ ask: { status: "answered" } },
			{ kind: "approval" },
			{ origin: "other" },
			{ binding: "still-active" },
			{ id: "r_another" },
		])
			await lost(0, (b) => ({ ...b, item: { ...b.item, ...patch } }));
		for (const patch of [
			{ status: "accepted" },
			{ answer_proof: undefined },
			{ action: "ask_revise" },
		])
			await lost(0, (b) => ({ ...b, receipt: { ...b.receipt, ...patch } }));
		await lost(0, (b) => ({ ...b, session_id: "foreign" }));
		await lost(0, (b) => ({
			...b,
			item: { ...b.item, state: "open" },
			receipt: { ...b.receipt, state: "open" },
		}));
	});
});

describe("Cloud request projection and gesture binding", () => {
	it("rejects ambiguous JSON, foreign IDs, mixed records and false claims of consent", () => {
		expect(parseRequestJson(JSON.stringify(page))).toEqual(page);
		expect(() =>
			parseRequestJson(
				String.raw`{"items":[{"secret":true,"se\u0063ret":false}]}`,
			),
		).toThrow();
		expect(() => parseRequestJson(String.raw`{"binding":"\uD800"}`)).toThrow();
		for (const id of [
			".",
			"..",
			"%2f",
			"wrong/path",
			"item?other",
			"cloud:x",
			"#fragment",
		]) {
			expect(
				requestSetSchema.safeParse({ ...page, items: [{ ...gate, id }] })
					.success,
			).toBe(false);
		}
		expect(
			requestSetSchema.safeParse({ ...page, items: [gate, gate] }).success,
		).toBe(false);
		expect(
			requestSetSchema.safeParse({
				...page,
				items: [{ ...gate, ask: ask.ask }],
			}).success,
		).toBe(false);
		const attempt = {
			id: ask.id,
			attempt_id: receipt.attempt_id,
			action: "ask_respond" as const,
			revision: ask.revision,
		};
		for (const patch of [
			{ id: gate.id },
			{ action: "deny" },
			{ revision: ask.revision },
			{ delivered: 1 },
			{ answer_proof: { ...receipt.answer_proof, counted: true } },
			{ answer_proof: undefined },
			{ state: "pending" },
			{ status: "accepted" },
			{ by: "device" },
		]) {
			expect(
				confirmedReceipt({ ...receipt, ...patch }, attempt, 200),
			).toBeNull();
		}
	});
	it("requires a fresh match for a paged detail, generation gap or trust change", async () => {
		const late = Promise.withResolvers<unknown>();
		const { client, send, item } = connect([
			late.promise,
			{ ...page, generation: 4, trust_revision: null },
		]);
		client.observe({ requests: page });
		const previous = item(0);
		const pending = client.detail(previous);
		client.observe({ generation: 4, gap: true });
		await client.submit(previous, { action: "deny" });
		late.resolve(detail(previous));
		await pending;
		await vi.waitFor(() => expect(client.snapshot().set?.generation).toBe(4));
		expect(client.snapshot().set?.trust_revision).toBeNull();
		expect(send.mock.calls.map(([method]) => method)).toEqual(["GET", "GET"]);
	});
	it("reconciles after disconnect without a replay and rejects a different attempt's receipt", async () => {
		const lost = Promise.withResolvers<unknown>();
		const { client, send, item } = connect([
			lost.promise,
			{ ...detail(ask), receipt },
			page,
		]);
		client.observe({ requests: page });
		const posting = client.submit(item(1), decision());
		client.disconnect();
		expect(send.mock.calls[0]?.[2].signal.aborted).toBe(true);
		expect(client.snapshot().outcome?.result).toBe("unconfirmed");
		client.observe({ snapshot: true });
		lost.resolve(receipt);
		await posting;
		await vi.waitFor(() => expect(client.snapshot().phase).toBe("current"));
		expect(client.snapshot().outcome?.result).toBe("unconfirmed");
		expect(send.mock.calls.map(([method]) => method)).toEqual([
			"POST",
			"GET",
			"GET",
		]);
	});
	it("revises text before consumption only without replacing images", async () => {
		const revision = {
			...ask,
			state: "answered",
			ask: { ...ask.ask, status: "answered", answered_at: 1000 },
			actions: [{ action: "ask_revise", proof: "none" }],
		};
		const { client, send, item } = connect([null, null, page]);
		for (const extra of [
			{ delivered: true },
			{ attachments: [{}] },
			{ draft_question_ids: ["format"] },
		]) {
			client.observe({
				requests: {
					...page,
					items: [gate, { ...revision, ask: { ...revision.ask, ...extra } }],
				},
			});
			await client.submit(item(1), {
				action: "ask_revise",
				answers: { format: ["Edit"] },
			});
		}
		expect(send).not.toHaveBeenCalled();
		client.observe({ requests: { ...page, items: [gate, revision] } });
		await client.submit(item(1), {
			action: "ask_revise",
			answers: { format: ["Edit"] },
		});
		expect(send.mock.calls[0]?.[2].body).toMatchObject({
			action: "ask_revise",
			input: { answers: { format: ["Edit"] } },
		});
	});
	it("uses the frozen payloads with no protected offer, including a timed-out dismissal", async () => {
		const { client, send, item } = connect([null, null, page]);
		client.observe({
			requests: { ...page, items: [gate, lapsed], asks_open: 0 },
		});
		await client.submit(item(1), { action: "ask_dismiss" });
		expect(send.mock.calls[0]?.[2].body).toEqual({
			action: "ask_dismiss",
			revision: "q6",
			binding: "b_lapsed1",
			attempt_id: expect.any(String),
			input: {},
		});
		expect(send.mock.calls.map(([verb]) => verb)).toEqual([
			"POST",
			"GET",
			"GET",
		]);
		expect(client.snapshot().outcome?.result).toBe("unconfirmed");
	});
	it("requires the live intersection, rejects protected and mixed rows, never infers eligibility from prose", async () => {
		const { client, send, item } = connect();
		for (const patch of [
			{ origin: "child" },
			{ detail_complete: false },
			{ actions: [] },
			{ reason: "future" },
			{ binding: undefined },
			{ actions: [{ action: "ask_respond", proof: "answer" }] },
			{ actions: [...ask.actions, { action: "ask_respond", proof: "none" }] },
			{ actions: [...ask.actions, { action: "other", proof: "future" }] },
			...[
				{ secret: true },
				{ persist: true },
				{ bridge: {} },
				{ human_required: true },
				{ site: {} },
				{ command: "pwd" },
			].map((q) => ({
				ask: { ...ask.ask, questions: [{ ...question, ...q }] },
			})),
			...[
				{ draft_question_ids: ["format"] },
				{ attachments: [{}] },
				{ browser_handoff: true },
			].map((p) => ({ ask: { ...ask.ask, ...p } })),
			{
				kind: "typed",
				ask: undefined,
				typed: { operation: "permission", descriptor: {} },
			},
			{ kind: "future", ask: undefined },
		]) {
			client.observe({
				requests: { ...page, items: [gate, { ...ask, ...patch }] },
			});
			expect(client.snapshot().set?.items).toHaveLength(2);
			await client.submit(item(1), decision());
		}
		for (const patch of [
			{ capabilities: ["read"] },
			{ availability: "legacy" },
			{ availability: "sleeping" },
			{ availability: "unavailable" },
			{ complete: false },
		]) {
			client.observe({ requests: { ...page, ...patch } });
			await client.submit(item(0), { action: "deny" });
		}
		expect(send).not.toHaveBeenCalled();
		const signed = {
			id: "r_gate2",
			kind: "approval",
			origin: "self",
			revision: "g8",
			binding: "b_gate2",
			state: "pending",
			detail_complete: true,
			actions: [
				{ action: "approve_once", proof: "approve" },
				{ action: "deny", proof: "none" },
			],
			gate: {
				request_id: "aaaabbbbccccdddd",
				kind: "approval",
				title: "bash",
				detail: "Show working directory",
				options: [],
				secret: false,
				question_index: 0,
				question_total: 1,
				recommended: null,
				persist: false,
				approval_mode: "",
				approval_provenance: "",
				approval_global_mode: "",
				taint_raised: false,
				bridge_latched: false,
				detail_review_required: true,
			},
			disclosure: {
				operation: "bash",
				target: "workspace",
				cwd: "/workspace",
				command: "pwd",
				scope: "once",
			},
		};
		const set = requestSetSchema.parse({
			...page,
			items: [signed],
			total: 1,
			capabilities: ["read", "approve_once", "deny"],
		});
		expect(set.items.map((i) => availableActions(set, i))).toEqual([["deny"]]);
	});
	it("preserves sparse updates, supersedes late reads and invalidates every old gesture on grant withdrawal", async () => {
		const read = Promise.withResolvers<unknown>();
		const { client, send, item, revoke } = connect([read.promise]);
		client.observe({ requests: page });
		const previous = item(1);
		client.observe({});
		expect(item(1)).toBe(previous);
		const busy = client.refresh();
		client.observe({
			requests: {
				...page,
				set_revision: "s31",
				items: [gate],
				total: 1,
				asks_open: 0,
			},
		});
		read.resolve(page);
		await busy;
		await client.submit(previous, decision());
		expect(client.snapshot().set?.items).toEqual([gate]);
		const shown = item(0);
		revoke();
		await client.submit(shown, { action: "deny" });
		expect(client.snapshot().set).toBeNull();
		expect(send.mock.calls.map(([verb]) => verb)).toEqual(["GET"]);
	});
	it("merges only coherent cursor pages; sparse partial absence cannot clear a sibling", async () => {
		const { client, send, item } = connect([
			{ ...page, items: [ask] },
			{ ...page, set_revision: "s31", items: [ask] },
		]);
		const first = {
			...page,
			complete: false,
			next_cursor: "c:1",
			items: [gate],
		};
		client.observe({ requests: first });
		await vi.waitFor(() => expect(client.snapshot().phase).toBe("current"));
		expect(item(1)).toEqual(ask);
		expect(send.mock.calls[0]?.[2].query).toEqual({ cursor: "c:1" });
		client.observe({ requests: first });
		await vi.waitFor(() => expect(client.snapshot().phase).toBe("stale"));
		expect(item(1)).toEqual(ask);
		await client.submit(item(0), { action: "deny" });
		expect(send.mock.calls).toHaveLength(2);
	});
	it("reconciles a lost ack only by the exact attempt and never sends a second POST", async () => {
		const detailReply = Promise.withResolvers<unknown>();
		const { client, item, send } = connect([
			new CloudError({ kind: "transport" }),
			detailReply.promise,
			{ ...page, total: 1, items: [gate], asks_open: 0 },
		]);
		client.observe({ requests: page });
		const operation = client.submit(item(1), decision());
		await client.submit(item(1), decision());
		await vi.waitFor(() => expect(send.mock.calls).toHaveLength(2));
		const attempt_id = client.snapshot().outcome?.attempt.attempt_id;
		expect(send.mock.calls[1]?.[2].query).toEqual({ attempt_id });
		detailReply.resolve({
			...detail(ask),
			receipt: { ...receipt, attempt_id },
		});
		await operation;
		expect(client.snapshot().outcome?.result).toEqual({
			...receipt,
			attempt_id,
		});
		expect(send.mock.calls.map(([verb]) => verb)).toEqual([
			"POST",
			"GET",
			"GET",
		]);
		expect(client.snapshot().set?.items).toEqual([gate]);
	});
	it("enforces exact current binding, complete map, question index and ordering", async () => {
		const { client, send, item } = connect([null, null, page]);
		const blocking = {
			...gate,
			kind: "blocking_ask",
			detail_complete: true,
			gate: { ...gate.gate, kind: "ask", question_index: 1, question_total: 2 },
			actions: [{ action: "ask_answer", proof: "none" }],
		};
		client.observe({ requests: { ...page, items: [blocking, ask] } });
		await client.submit(item(1), {
			action: "ask_respond",
			answers: { extra: [] },
		});
		await client.submit(item(1), {
			action: "ask_respond",
			answers: { format: ["Table", "List"] },
		});
		await client.submit(item(0), { action: "ask_answer", value: "" });
		const mixed = { ...decision(), images: [{ question_id: "format" }] };
		await client.submit(item(1), mixed);
		const remembered = {
			action: "ask_answer" as const,
			value: "ok",
			remember: true,
		};
		await client.submit(item(0), remembered);
		// The question has the very same title as a tool; its type is the discriminator.
		await client.submit(item(0), { action: "ask_answer", value: "  exact  " });
		expect(send.mock.calls[0]?.[2].body).toEqual({
			action: "ask_answer",
			binding: gate.binding,
			revision: gate.revision,
			input: { question_index: 1, value: "  exact  " },
			attempt_id: expect.any(String),
		});
	});
});
// Exercise actual React state, localised copy, gesture callbacks and decoder.
// Only the native host primitives and sheet presentation are test doubles.
type Control = {
	label?: string;
	testID?: string;
	accessibilityLabel?: string;
	accessibilityRole?: string;
	accessibilityState?: { checked?: boolean };
	disabled?: boolean;
	onPress?: () => void;
	onChangeText?: (value: string) => void;
	children?: ReactNode;
};
const mounted = new Set<Control>();
function NativeControl(props: Control) {
	useLayoutEffect(() => {
		mounted.add(props);
		return () => {
			mounted.delete(props);
		};
	});
	return props.children ?? null;
}
vi.mock("react-native", () => ({
	Platform: { OS: "ios" },
	View: ({ children }: { children: ReactNode }) => children,
	Text: (props: Control) => <NativeControl {...props} />,
	Pressable: (props: Control) => <NativeControl {...props} />,
	TextInput: (props: Control) => <NativeControl {...props} />,
}));
vi.mock("lucide-react-native", () => ({ Check: () => null }));
vi.mock("@/state/ui-store", () => ({ useUiStore: vi.fn() }));
vi.mock("@/lib/haptics", () => ({ haptic: vi.fn() }));
vi.mock("@/ui/components/sheet", () => ({
	Sheet: ({
		visible,
		children,
		pinned,
	}: {
		visible: boolean;
		children: ReactNode;
		pinned: ReactNode;
	}) =>
		visible ? (
			<>
				{pinned}
				{children}
			</>
		) : null,
}));
vi.mock("@/ui/components/button", () => ({
	Button: (props: Control) => <NativeControl {...props} />,
}));
vi.mock("@/ui/components/icon-button", () => ({ IconButton: () => null }));
vi.mock("@/ui/appearance", () => ({ useTokenColor: () => "ink" }));
vi.mock("@/ui/layout", () => ({ TOUCH_FLOOR: 44 }));
function control(name: string) {
	const match = [...mounted].find(
		(p) => p.testID === name || p.accessibilityLabel === name,
	);
	if (!match) throw new Error(`Missing ${name}`);
	return match;
}
function press(name: string) {
	const target = control(name);
	expect(target.disabled).not.toBe(true);
	expect(target.onPress).toBeTypeOf("function");
	act(() => target.onPress?.());
}
let cleanup: (() => void) | undefined;
afterEach(() => {
	cleanup?.();
	cleanup = undefined;
});
function mount(client: CloudRequests, requests: unknown = page) {
	const dom = installDomShim();
	const root = createRoot(dom.container as Element);
	cleanup = () => {
		act(() => root.unmount());
		dom.dispose();
	};
	if (requests !== null) client.observe({ requests });
	act(() => root.render(<CloudRequestSheet requests={client} />));
	press("cloud-requests");
}
describe("mounted requests", () => {
	it("explicitly chooses an option without default selection, verifies exact wire bytes and keeps a sibling", async () => {
		const res = Promise.withResolvers<unknown>();
		const { client, send } = connect([
			res.promise,
			{ ...page, items: [gate], total: 1, asks_open: 0 },
		]);
		mount(client);
		press("cloud-review-r_ask1");
		expect(control("cloud-submit").disabled).toBe(true);
		const choice = "Table. One row per item. Recommended";
		expect(control(choice).accessibilityRole).toBe("radio");
		expect(control(choice).accessibilityState?.checked).toBe(false);
		press(choice);
		expect(control(choice).accessibilityState?.checked).toBe(true);
		expect(send).not.toHaveBeenCalled();
		press("cloud-submit");
		const body = send.mock.calls[0]?.[2].body;
		expect(body).toEqual({
			...{
				binding: "b_ask1",
				revision: "q2",
				action: "ask_respond",
				input: { answers: { format: ["Table"] } },
				attempt_id: "30000000-0000-4000-8000-000000000001",
			},
			attempt_id: expect.stringMatching(UUID_V4),
		});
		expect(send.mock.calls[0]?.[1]).toBe(
			`/sessions/${sid}/requests/r_ask1/answer`,
		);
		await act(async () =>
			res.resolve({
				...receipt,
				attempt_id: client.snapshot().outcome?.attempt.attempt_id,
			}),
		);
		expect(control("cloud-request-result").children).toContain(
			"Delivery isn’t confirmed",
		);
		press("cloud-review-r_gate1");
		expect(control("cloud-deny").label).toBe("Deny this action");
		expect(send.mock.calls.map(([verb]) => verb)).toEqual(["POST", "GET"]);
	});
	it("drops a stale draft and cannot answer a superseded or disconnected review", () => {
		const { client, send } = connect();
		mount(client);
		press("cloud-review-r_ask1");
		act(() =>
			control("Your answer to: Which format?").onChangeText?.("plain reply"),
		);
		const old = control("cloud-submit");
		expect(old.disabled).toBe(false);
		act(() =>
			client.observe({
				requests: {
					...page,
					items: [gate, { ...ask, revision: "q3", binding: "other" }],
				},
			}),
		);
		act(() => old.onPress?.());
		press("cloud-review-r_ask1");
		expect(control("cloud-submit").disabled).toBe(true);
		act(() => client.disconnect());
		expect([...mounted].some((p) => p.testID === "cloud-submit")).toBe(false);
		expect(send).not.toHaveBeenCalled();
	});
	it("a secret or protected question never mounts a plaintext input or action", () => {
		const { client, send } = connect();
		mount(client, {
			...page,
			items: [
				gate,
				{
					...ask,
					ask: {
						...ask.ask,
						questions: [question, { ...question, id: "secret", secret: true }],
					},
				},
			],
		});
		press("cloud-review-r_ask1");
		expect(
			[...mounted].some(
				(p) =>
					p.onChangeText ||
					["cloud-submit", "cloud-decline", "cloud-dismiss"].includes(
						p.testID ?? "",
					),
			),
		).toBe(false);
		expect(send).not.toHaveBeenCalled();
	});
});
describe("owner adapter", () => {
	it("mounts from a real stream, ignores sparse and foreign updates, and denies only the bound sibling over the owner transport", async () => {
		const controller =
			Promise.withResolvers<ReadableStreamDefaultController<Uint8Array>>();
		const reads: string[] = [];
		const answered: unknown[] = [];
		const fetchImpl: typeof fetch = async (url, init) => {
			const path = new URL(String(url)).pathname;
			reads.push(path);
			if (path.endsWith("/stream"))
				return new Response(
					new ReadableStream({
						start(c) {
							controller.resolve(c);
						},
					}),
					{ headers: { "content-type": "text/event-stream" } },
				);
			if (path.endsWith("/history"))
				return Response.json({ result: { entries: [], has_more: false } });
			if (path.endsWith("/answer")) {
				const body = JSON.parse(String(init?.body));
				answered.push(body);
				expect(init).toMatchObject({
					credentials: "omit",
					redirect: "error",
					cache: "no-store",
					method: "POST",
				});
				return Response.json({
					id: gate.id,
					revision: "g5",
					state: "denied",
					status: "settled",
					action: "deny",
					attempt_id: body.attempt_id,
				});
			}
			if (path.endsWith("/requests"))
				return Response.json({
					...page,
					set_revision: "s31",
					items: [ask],
					pending_count: 0,
					total: 1,
				});
			return Response.json({
				result: { session_id: sid, status: "running", active_generation: 3 },
			});
		};
		const owner = createCloudClient({
			accessToken: async () => "fixture",
			ownsRequestGrant: () => true,
			fetchImpl,
		});
		const requests = new CloudRequests(sid, owner.requests, () => true);
		const projections: unknown[] = [];
		const stream = createCloudEndpoints(owner, { requests }).sessionStream(
			`cloud:${sid}`,
			{
				onFrame: (f) => {
					if (f.kind === "projection") projections.push(f.data);
				},
			},
		);
		try {
			stream.connection.start();
			const pipe = await controller.promise;
			function send(data: unknown) {
				pipe.enqueue(
					new TextEncoder().encode(`data: ${JSON.stringify(data)}\n\n`),
				);
			}
			const initial = {
				session_id: sid,
				epoch: "owner-1",
				version: 1,
				type: "snapshot",
				session: { session_id: sid, status: "running", active_generation: 3 },
			};
			send(initial);
			send({
				...initial,
				version: 2,
				type: "projection",
				projection: { streaming: false, asks: [ask.ask], pending: gate.gate },
				requests_v1: page,
			});
			send({
				session_id: sid,
				epoch: initial.epoch,
				version: 3,
				type: "turn_status",
				streaming: false,
				status: "idle",
			});
			send({
				...initial,
				version: 4,
				type: "projection",
				session_id: "foreign",
				requests_v1: { ...page, items: [] },
			});
			await vi.waitFor(() => expect(requests.snapshot().phase).toBe("current"));
			expect(requests.snapshot().set?.items).toHaveLength(2);
			expect(projections.at(-1)).toMatchObject({
				pending: null,
				pending_count: 1,
				asks_open: 1,
				streaming: false,
			});
			expect(JSON.stringify(projections)).not.toContain("Which format?");
			expect(JSON.stringify(projections)).not.toContain("b_gate1");
			expect(reads.filter((p) => p.includes("/requests"))).toEqual([]);
			mount(requests, null);
			press("cloud-review-r_gate1");
			await act(async () => {
				control("cloud-deny").onPress?.();
			});
			expect(answered).toEqual([
				{
					action: "deny",
					input: {},
					binding: "b_gate1",
					revision: "g4",
					attempt_id: expect.stringMatching(UUID_V4),
				},
			]);
			const base = `/v1/remote-compute/cloud/sessions/${sid}/requests`;
			expect(reads.filter((p) => p.includes("/requests"))).toEqual([
				`${base}/r_gate1/answer`,
				base,
			]);
			expect(control("cloud-request-result").children).toBe("Action denied");
			expect(requests.snapshot().set?.items).toEqual([ask]);
			expect(projections.at(-1)).toMatchObject({
				pending_count: 0,
				asks_open: 1,
			});
			expect(
				reads.some(
					(p) =>
						p.includes("/command") ||
						p.includes("/steer") ||
						p.includes("/challenge"),
				),
			).toBe(false);
		} finally {
			act(() => stream.stop());
		}
	});
	it("does not replay a 401 even when a token refresh would succeed", async () => {
		const accessToken = vi.fn(async () => "fixture");
		const fetchImpl = vi.fn(async () =>
			Response.json({ code: "login_required" }, { status: 401 }),
		);
		const owner = createCloudClient({
			accessToken,
			fetchImpl,
			ownsRequestGrant: () => true,
		});
		const client = new CloudRequests(sid, owner.requests, () => true);
		client.observe({ requests: page });
		const item = client.snapshot().set?.items[0];
		if (!item) throw new Error("No gate");
		await client.submit(item, { action: "deny" });
		expect(accessToken).toHaveBeenCalledTimes(1);
		expect(fetchImpl).toHaveBeenCalledTimes(1);
		expect(client.snapshot().set).toBeNull();
		client.observe({ requests: page });
		expect(client.snapshot().set).toBeNull();
	});
	it("a disconnect while retrieving an access token cancels before the HTTP boundary", async () => {
		const access = Promise.withResolvers<string>();
		const fetchImpl = vi.fn(async () => Response.json({}));
		const owner = createCloudClient({
			accessToken: () => access.promise,
			ownsRequestGrant: () => true,
			fetchImpl,
		});
		const client = new CloudRequests(sid, owner.requests, () => true);
		client.observe({ requests: page });
		const item = client.snapshot().set?.items[0];
		if (!item) throw new Error("No gate");
		const operation = client.submit(item, { action: "deny" });
		client.disconnect();
		access.resolve("fixture");
		await operation;
		expect(fetchImpl).not.toHaveBeenCalled();
	});
});
describe("live scope and sibling decisions", () => {
	it("accepts an ordinary Bridge-latched denial but no person-only gate or queue mirror", () => {
		const bridge = {
			...gate,
			gate: {
				...gate.gate,
				bridge_latched: true,
				bridge_notice: "Team Bridge",
				taint_raised: true,
			},
		};
		const protectedGate = {
			...gate,
			gate: { ...gate.gate, person_only: true },
		};
		const mirror = {
			...gate,
			kind: "blocking_ask",
			detail_complete: true,
			gate: { ...gate.gate, kind: "ask", request_id: "a-abcd.0" },
			actions: [{ action: "ask_answer", proof: "none" }],
		};
		for (const [i, entry] of [bridge, protectedGate, mirror].entries()) {
			const set = requestSetSchema.parse({ ...page, items: [entry], total: 1 });
			expect(set.items.map((row) => availableActions(set, row))).toEqual([
				i === 0 ? ["deny"] : [],
			]);
		}
	});
	it("aborts decisions superseded during owner token retrieval, even at the same revision", async () => {
		for (const withdrawal of [
			{ capabilities: ["read"] },
			{ items: [{ ...gate, actions: [] }, ask] },
			{
				items: [
					{ ...gate, actions: [{ action: "deny", proof: "approve" }] },
					ask,
				],
			},
		]) {
			const token = Promise.withResolvers<string>();
			const posts: string[] = [];
			const owner = createCloudClient({
				ownsRequestGrant: () => true,
				accessToken: () => token.promise,
				fetchImpl: async (url, init) => {
					if (init?.method === "POST") posts.push(String(url));
					return Response.json({ ...page, ...withdrawal });
				},
			});
			const client = new CloudRequests(sid, owner.requests, () => true);
			client.observe({ requests: page });
			const before = client.snapshot().set?.items[0];
			if (!before) throw new Error("No gate");
			const pending = client.submit(before, { action: "deny" });
			client.observe({ requests: { ...page, ...withdrawal } });
			token.resolve("fixture");
			await pending;
			expect(posts).toEqual([]);
		}
	});
	it("keeps an untouched sibling's unsent draft but never resubmits a settled revision after closing the receipt", async () => {
		const response = Promise.withResolvers<unknown>();
		const { client, item, send } = connect([response.promise, page]);
		mount(client);
		press("cloud-review-r_ask1");
		const field = "Your answer to: Which format?";
		act(() => control(field).onChangeText?.("Appendix"));
		press("cloud-review-r_gate1");
		press("cloud-deny");
		expect(control("cloud-submit").disabled).toBe(true);
		await act(async () =>
			response.resolve({
				id: gate.id,
				action: "deny",
				revision: "g5",
				state: "denied",
				status: "settled",
				attempt_id: client.snapshot().outcome?.attempt.attempt_id,
			}),
		);
		expect(control(field)).toMatchObject({ value: "Appendix" });
		expect(control("cloud-submit").disabled).toBe(false);
		act(() => client.dismissReceipt());
		await client.submit(item(0), { action: "deny" });
		expect(
			send.mock.calls.filter(([method]) => method === "POST"),
		).toHaveLength(1);
	});
	it.each([202, 504])(
		"retains an unresolved %s while a sibling settles and refreshes only exact attempts",
		async (status) => {
			const pending = Promise.withResolvers<unknown>();
			const sibling = Promise.withResolvers<unknown>();
			const { client, item, send } = connect([
				null,
				page,
				sibling.promise,
				null,
				page,
				null,
				page,
			]);
			send.mockImplementationOnce(async () => ({
				status,
				result: await pending.promise,
			}));
			client.observe({ requests: page });
			const initial = client.submit(item(1), decision());
			const attempt_id = client.snapshot().outcome?.attempt.attempt_id;
			if (status === 202) {
				const acceptance = { ...receipt, status: "accepted", attempt_id };

				pending.resolve(acceptance);
			} else pending.reject(new CloudError({ kind: "transport", status }));
			await initial;
			const denial = client.submit(item(0), { action: "deny" });
			sibling.resolve({
				id: gate.id,
				action: "deny",
				revision: "g5",
				state: "denied",
				status: "settled",
				attempt_id: client.snapshot().outcome?.attempt.attempt_id,
			});
			await denial;
			await client.refresh();
			expect(
				send.mock.calls.filter(
					([, path, options]) =>
						path.endsWith(ask.id) && options.query?.attempt_id === attempt_id,
				),
			).toHaveLength(3);
			expect(client.snapshot().unresolved?.attempt.attempt_id).toBe(attempt_id);
			if (status === 202) expect(client.canReview(item(1))).toBe(false);
		},
	);
	it("replaces pending delivery copy only on a matching delivered row", async () => {
		const answer = Promise.withResolvers<unknown>();
		const { client, item } = connect([answer.promise, page]);
		mount(client);
		await act(async () => {
			const posted = client.submit(item(1), decision());
			answer.resolve({
				...receipt,
				attempt_id: client.snapshot().outcome?.attempt.attempt_id,
			});
			await posted;
		});
		expect(control("cloud-request-result").children).toContain(
			"Delivery isn’t confirmed",
		);
		act(() =>
			client.observe({
				requests: {
					...page,
					items: [
						gate,
						{
							...ask,
							state: "answered",
							revision: receipt.revision,
							actions: [],
							ask: { ...ask.ask, status: "answered", delivered: true },
						},
					],
				},
			}),
		);
		expect(control("cloud-request-result").children).toContain(
			"Reply delivered",
		);
	});
	it("does not offer unsupported-device advice while loading an incomplete ask", async () => {
		const { client } = connect([detail(ask)]);
		mount(client, {
			...page,
			items: [gate, { ...ask, detail_complete: false }],
		});
		press("cloud-review-r_ask1");
		expect(
			[...mounted].some((row) =>
				String(row.children).includes("Check the device"),
			),
		).toBe(false);
		await act(async () => control("cloud-detail").onPress?.());
		expect(control("cloud-submit").disabled).toBe(true);
	});
});
it("retains a new legacy-only wait after an empty set; Stop retires the old binding and 401 retires the stream", async () => {
	const pipe =
		Promise.withResolvers<ReadableStreamDefaultController<Uint8Array>>();
	const empty = {
		...page,
		items: [],
		pending_count: 0,
		asks_open: 0,
		total: 0,
	};
	let current: unknown = empty;
	const posts: string[] = [];
	const owner = createCloudClient({
		ownsRequestGrant: () => true,
		accessToken: async () => "fixture",
		fetchImpl: async (url, init) => {
			const path = new URL(String(url)).pathname;
			if (init?.method === "POST") posts.push(path);
			if (path.endsWith("/stream"))
				return new Response(
					new ReadableStream({
						start(c) {
							pipe.resolve(c);
						},
					}),
					{ headers: { "content-type": "text/event-stream" } },
				);
			if (path.endsWith("/answer"))
				return Response.json({ code: "login_required" }, { status: 401 });
			if (path.endsWith("/requests")) return Response.json(current);
			if (path.endsWith("/history"))
				return Response.json({ result: { entries: [], has_more: false } });
			return Response.json({ result: { session_id: sid, status: "running" } });
		},
	});
	const requests = new CloudRequests(sid, owner.requests, () => true);
	const frames: unknown[] = [];
	const endpoints = createCloudEndpoints(owner, { requests });
	const stream = endpoints.sessionStream(sid, {
		onFrame(frame) {
			if (frame.kind === "projection") frames.push(frame.data);
		},
	});
	try {
		stream.connection.start();
		const active = await pipe.promise;
		let version = 0;
		async function send(type: string, body: Record<string, unknown>) {
			active.enqueue(
				new TextEncoder().encode(
					`data: ${JSON.stringify({ type, session_id: sid, epoch: "scope", version: ++version, ...body })}\n\n`,
				),
			);
			await new Promise<void>((resolve) => setImmediate(resolve));
		}
		for (const [type, data] of [
			["approval_request", {}],
			["projection", { projection: { pending: gate.gate, streaming: true } }],
		] as const) {
			await send("projection", { requests_v1: empty });
			await send(type, data);
			expect(frames.at(-1)).toMatchObject({
				pending_count: 1,
				streaming: false,
			});
		}
		current = page;
		await send("projection", { requests_v1: page });
		const before = requests.snapshot().set?.items[0];
		if (!before) throw new Error("No gate");
		await endpoints.command(sid, { op: "abort" });
		await send("projection", { requests_v1: page });
		await requests.submit(before, { action: "deny" });
		const old = requests.snapshot().set?.items[0];
		if (old) await requests.submit(old, { action: "deny" });
		expect(posts).toEqual([`/v1/remote-compute/cloud/sessions/${sid}/stop`]);
		await send("projection", {
			requests_v1: { ...page, items: [{ ...gate, binding: "next" }, ask] },
		});
		const fresh = requests.snapshot().set?.items[0];
		if (!fresh) throw new Error("No fresh gate");
		await requests.submit(fresh, { action: "deny" });
		expect(posts).toHaveLength(2);
		expect(stream.connection.isRunning).toBe(false);
		expect(requests.snapshot().set).toBeNull();
	} finally {
		stream.stop();
	}
});
