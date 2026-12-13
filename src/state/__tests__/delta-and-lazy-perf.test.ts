import { describe, expect, it, vi } from "vitest";
import {
	parsePayload,
	type SessionListFrame,
	type SessionProjection,
	type SessionSummary,
	type TranscriptEntry,
} from "@/contracts";
import {
	type FoldableAction,
	foldCountSegments,
} from "@/features/session/fold-model";
import { HistoryWindow } from "@/features/session/history-window";
import { parseMarkdown } from "@/features/session/markdown";
import { hasToolDetails, toolRowSummary } from "@/features/session/projection";
import {
	lazyToolDetailsDeclared,
	listDeltaDeclared,
	projectionDeltaDeclared,
} from "@/features/session/steer-journal-order";
import { condensePlan } from "@/features/session/turn-condensing";
import { decodeFrame, SseFrameReader } from "@/relay/sse";
import { createListStore } from "@/state/list-store";
import { createProjectionStore } from "@/state/projection-store";
import {
	createWarmCache,
	jsonEscapedUtf8Bytes,
	memoryWarmStore,
	utf8Bytes,
} from "@/state/warm-cache";
import { loadFixture } from "@/testing/fixtures";
import { createRelay } from "../../../tools/mock-relay/relay.ts";

function makeEntry(
	id: string,
	overrides: Partial<TranscriptEntry> = {},
): TranscriptEntry {
	return {
		id,
		kind: "assistant",
		text: `message ${id}`,
		tool_call_id: "",
		tool_name: "",
		tool_state: "done",
		summary: "",
		intent: "",
		error: "",
		images: [],
		diff_added: 0,
		diff_removed: 0,
		elapsed_s: 0,
		final: true,
		text_complete: true,
		details: {},
		...overrides,
	};
}

function makeProjection(
	transcript: TranscriptEntry[],
	overrides: Partial<SessionProjection> = {},
): SessionProjection {
	return {
		session_id: "sess-1",
		version: 1,
		pid: 1001,
		kind: "chat",
		cwd: "/Users/dev/project",
		model_label: "Claude Sonnet 4.5",
		model_selector: "anthropic/claude-sonnet-4-5",
		effort: "medium",
		effort_ladder: ["low", "medium", "high"],
		conversation_name: "Test Session",
		streaming: false,
		activity: "",
		activity_started_s: null,
		stop_reason: "completed",
		cut_off: false,
		queued_count: 0,
		ended: false,
		degraded: false,
		todos: [],
		subagents: [],
		pending: null,
		pending_count: 0,
		usage: {},
		cumulative_parent_cost: null,
		child_costs: {},
		subagent_cost: null,
		subagent_cost_knowledge: null,
		cost_knowledge: "unknown",
		context_tokens: null,
		context_window: null,
		context_is_estimate: null,
		transcript,
		digest: "digest-v1",
		...overrides,
	};
}

function makeSummary(
	id: string,
	overrides: Partial<SessionSummary> = {},
): SessionSummary {
	return {
		session_id: id,
		section: "active",
		conversation_name: `Chat ${id}`,
		cwd: "/Users/dev/project",
		model_label: "Claude Sonnet 4.5",
		streaming: false,
		needs_attention: false,
		unseen: false,
		pinned: false,
		pending_kind: "",
		leaving: "",
		updating: "",
		subagents_running: null,
		subagents_queued: null,
		todos_open: 0,
		mtime: 1_700_000_000,
		completion_kind: "",
		...overrides,
	};
}

describe("capabilities live-opt-in stripping", () => {
	it("strips projection_delta, lazy_tool_details, and list_delta on cached/non-live list frames", () => {
		const list = createListStore();
		const frame: SessionListFrame = {
			sessions: [makeSummary("s1")],
			degraded: [],
			digest: "list-digest-1",
			capabilities: {
				image_uploads: {
					version: 1,
					available: true,
					chunk_bytes: 10 * 1024 * 1024,
				},
				steer_journal_order: { available: true },
				projection_delta: { available: true },
				lazy_tool_details: { available: true },
				list_delta: { available: true },
			},
		};
		// Warm-cached ("cache") frame leaves liveFrameAt null so live opt-ins stay off.
		list.getState().applyFrame(frame, 1000, 0, "cache");
		const cached = list.getState();
		expect(cached.liveFrameAt).toBeNull();
		expect(cached.lastDigest).toBe("list-digest-1");
		expect(projectionDeltaDeclared(cached)).toBe(false);
		expect(lazyToolDetailsDeclared(cached)).toBe(false);
		expect(listDeltaDeclared(cached)).toBe(false);

		// A flagless live frame (omitting capabilities) strips live opt-ins via withoutLiveOptIns().
		list
			.getState()
			.applyFrame(
				{ sessions: [makeSummary("s1")], degraded: [] },
				1500,
				0,
				"live",
			);
		const flagless = list.getState();
		expect(flagless.capabilities?.image_uploads).toBeUndefined();
		expect(flagless.capabilities?.projection_delta).toBeUndefined();
		expect(flagless.capabilities?.lazy_tool_details).toBeUndefined();
		expect(flagless.capabilities?.list_delta).toBeUndefined();
		expect(projectionDeltaDeclared(flagless)).toBe(false);
		expect(lazyToolDetailsDeclared(flagless)).toBe(false);
		expect(listDeltaDeclared(flagless)).toBe(false);

		// Live frame declaring the opt-ins activates all three.
		list.getState().applyFrame(frame, 2000, 0, "live");
		const live = list.getState();
		expect(live.liveFrameAt).toBe(2000);
		expect(projectionDeltaDeclared(live)).toBe(true);
		expect(lazyToolDetailsDeclared(live)).toBe(true);
		expect(listDeltaDeclared(live)).toBe(true);
	});
});

describe("ProjectionStore.applyDelta", () => {
	const owner = { revision: 1, tunnelId: "t1", sessionId: "sess-1" };

	it("applies append_text, upsert, and trim_head while preserving untouched row object references", () => {
		const store = createProjectionStore();
		const rows = [
			makeEntry("e0", { kind: "user", text: "pinned opener" }),
			makeEntry("e1", { kind: "assistant", text: "first reply" }),
			makeEntry("e2", { kind: "assistant", text: "Hello" }),
		];
		store.getState().beginStream("sess-1", owner);
		store.getState().applyFrame(
			"sess-1",
			makeProjection(rows, {
				version: 1,
				streaming: true,
				transcript_head_pinned: true,
			}),
			true,
			owner,
		);

		const beforeRows =
			store.getState().entries["sess-1"]?.projection?.transcript ?? [];
		expect(beforeRows).toHaveLength(3);

		// 1. append_text on tail row preserves exact object refs of rows 0 and 1.
		const res1 = store.getState().applyDelta(
			"sess-1",
			{
				session_id: "sess-1",
				base_version: 1,
				version: 2,
				digest: "digest-v2",
				meta: { streaming: false },
				transcript_ops: [
					{
						op: "append_text",
						id: "e2",
						delta: " world",
						final: true,
						text_complete: true,
					},
				],
			},
			owner,
		);
		expect(res1.applied).toBe(true);
		const after1 = res1.projection?.transcript ?? [];
		expect(after1).toHaveLength(3);
		expect(Object.is(beforeRows[0], after1[0])).toBe(true);
		expect(Object.is(beforeRows[1], after1[1])).toBe(true);
		expect(after1[2]?.text).toBe("Hello world");
		expect(res1.projection?.streaming).toBe(false);
		expect(res1.projection?.digest).toBe("digest-v2");

		// 2. trim_head with transcript_head_pinned=true keeps index 0 pinned and trims from index 1,
		//    plus upsert appends a new row.
		const newRow = makeEntry("e3", { kind: "user", text: "follow up" });
		const res2 = store.getState().applyDelta(
			"sess-1",
			{
				session_id: "sess-1",
				base_version: 2,
				version: 3,
				transcript_ops: [
					{ op: "trim_head", count: 1, keep_pinned_first: true },
					{ op: "upsert", row: newRow },
				],
			},
			owner,
		);
		expect(res2.applied).toBe(true);
		const after2 = res2.projection?.transcript ?? [];
		expect(after2.map((r) => r.id)).toEqual(["e0", "e2", "e3"]);
		expect(Object.is(after1[0], after2[0])).toBe(true);
		expect(Object.is(after1[2], after2[1])).toBe(true);
		expect(after2[2]).toEqual(newRow);

		// 3. Prototype-pollution keys in meta/remove_meta are ignored cleanly.
		const res3 = store.getState().applyDelta(
			"sess-1",
			{
				session_id: "sess-1",
				base_version: 3,
				version: 4,
				meta: JSON.parse(
					'{"__proto__":{"polluted":true},"constructor":{"bad":1},"prototype":{"bad":2},"activity":"safe"}',
				) as Record<string, unknown>,
				remove_meta: ["__proto__", "constructor", "prototype"],
			},
			owner,
		);
		expect(res3.applied).toBe(true);
		expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
		expect(res3.projection?.activity).toBe("safe");
		expect(res3.projection?.constructor).toBe(Object);
	});

	it("rejects base_version, session_id, owner, and missing-id mismatches atomically without advancing fence", () => {
		const store = createProjectionStore();
		store.getState().beginStream("sess-1", owner);
		store
			.getState()
			.applyFrame(
				"sess-1",
				makeProjection([makeEntry("e1")], { version: 5 }),
				true,
				owner,
			);

		// Wrong base_version
		expect(
			store.getState().applyDelta(
				"sess-1",
				{
					session_id: "sess-1",
					base_version: 4,
					version: 6,
					transcript_ops: [{ op: "append_text", id: "e1", delta: "x" }],
				},
				owner,
			).applied,
		).toBe(false);

		// Wrong owner
		expect(
			store.getState().applyDelta(
				"sess-1",
				{
					session_id: "sess-1",
					base_version: 5,
					version: 6,
					transcript_ops: [{ op: "append_text", id: "e1", delta: "x" }],
				},
				{ ...owner, tunnelId: "other-tunnel" },
			).applied,
		).toBe(false);

		// Unknown target row id -> rejected atomically, version stays 5
		expect(
			store.getState().applyDelta(
				"sess-1",
				{
					session_id: "sess-1",
					base_version: 5,
					version: 6,
					transcript_ops: [{ op: "append_text", id: "missing-id", delta: "x" }],
				},
				owner,
			).applied,
		).toBe(false);

		// Fence was NOT advanced by failed deltas: a valid delta from base_version 5 still succeeds!
		const valid = store.getState().applyDelta(
			"sess-1",
			{
				session_id: "sess-1",
				base_version: 5,
				version: 6,
				transcript_ops: [{ op: "append_text", id: "e1", delta: "!" }],
			},
			owner,
		);
		expect(valid.applied).toBe(true);
		expect(valid.projection?.version).toBe(6);
		expect(valid.projection?.transcript[0]?.text).toBe("message e1!");
	});
});

describe("ListStore.applyDelta and confirmUnchanged", () => {
	it("applies sessions_delta, preserves untouched references, and enforces base_digest fence", () => {
		const list = createListStore();
		const s1 = makeSummary("s1", { conversation_name: "Alpha" });
		const s2 = makeSummary("s2", { conversation_name: "Beta" });
		list.getState().applyFrame(
			{
				sessions: [s1, s2],
				degraded: [],
				digest: "d1",
				capabilities: { list_delta: { available: true } },
			},
			1000,
			0,
			"live",
		);
		const prevS1 = list.getState().sessions[0];

		// Confirm unchanged with matching digest succeeds; wrong digest fails.
		expect(list.getState().confirmUnchanged("wrong", 1500, 0)).toBe(false);
		expect(list.getState().confirmUnchanged("d1", 1500, 0)).toBe(true);
		expect(list.getState().liveFrameAt).toBe(1500);

		// Wrong base_digest rejects delta without mutating state.
		expect(
			list.getState().applyDelta(
				{
					base_digest: "stale",
					digest: "d2",
					upsert: [makeSummary("s3")],
					remove: [],
					order: ["s1", "s2", "s3"],
				},
				2000,
				0,
			),
		).toBe(false);
		expect(list.getState().lastDigest).toBe("d1");

		// Valid delta updates s2, removes nothing, adds s3, preserves s1 object ref.
		expect(
			list.getState().applyDelta(
				{
					base_digest: "d1",
					digest: "d2",
					upsert: [
						makeSummary("s2", { conversation_name: "Beta Updated" }),
						makeSummary("s3", { conversation_name: "Gamma" }),
					],
					remove: [],
					order: ["s3", "s1", "s2"],
				},
				2100,
				0,
			),
		).toBe(true);
		const next = list.getState();
		expect(next.lastDigest).toBe("d2");
		expect(next.sessions.map((s) => s.session_id)).toEqual(["s3", "s1", "s2"]);
		expect(Object.is(next.sessions[1], prevS1)).toBe(true);
		expect(next.sessions[2]?.conversation_name).toBe("Beta Updated");
	});
});

describe("lazy_tool_details 100% visual parity", () => {
	it("produces identical toolRowSummary, hasToolDetails, foldCountSegments, and condensePlan for full vs lazy-stripped rows", () => {
		const fullTools: TranscriptEntry[] = [
			makeEntry("t-bash", {
				kind: "tool",
				tool_name: "bash",
				summary: "pytest -q tests/mobile",
				intent: "Run mobile tests",
				details: {
					args: {
						command: "pytest -q tests/mobile",
						cwd: "/repo",
						extra: "x".repeat(400),
					},
					output: "12 passed\n".repeat(100),
				},
			}),
			makeEntry("t-edit", {
				kind: "tool",
				tool_name: "edit",
				summary: "src/app.ts",
				intent: "Update handler",
				diff_added: 12,
				diff_removed: 4,
				details: {
					args: {
						path: "src/app.ts",
						old_string: "a".repeat(300),
						new_string: "b".repeat(300),
					},
					diff: "+hello\n-world\n".repeat(40),
				},
			}),
			makeEntry("t-read-small", {
				kind: "tool",
				tool_name: "read",
				summary: "",
				details: {
					args: { path: "README.md" },
					output: "# Hello\n".repeat(50),
				},
			}),
			makeEntry("t-todo", {
				kind: "tool",
				tool_name: "todo",
				summary: "todo",
				details: {
					args: { op: "update", items: [{ id: "1", done: true }] },
					output: "updated",
				},
			}),
			makeEntry("t-jobs", {
				kind: "tool",
				tool_name: "jobs",
				summary: "jobs",
				details: {
					args: { op: "status", job_id: "j-1" },
					output: "done",
				},
			}),
			makeEntry("t-user-run", {
				kind: "tool",
				tool_name: "user_run",
				summary: "git status",
				details: {
					args: { command: "git status" },
					output: "clean",
				},
			}),
			makeEntry("t-delivery", {
				kind: "tool",
				tool_name: "delivery",
				summary: "Delivered report",
				details: {
					args: { channel: "bridge" },
					output: "report body",
				},
			}),
			makeEntry("t-bridge", {
				kind: "tool",
				tool_name: "bridge_row",
				summary: "Bridge message",
				details: {
					args: { channel_id: "ch-1" },
					output: "hello",
				},
			}),
		];

		// Apply Spec §2.3 stripping rules (preserving details.args for small args, special tools, or bare summary):
		const lazyTools: TranscriptEntry[] = fullTools.map((entry) => {
			const isSpecial =
				entry.tool_name === "user_run" ||
				entry.tool_name === "delivery" ||
				entry.tool_name === "bridge_row" ||
				entry.tool_name === "todo" ||
				entry.tool_name === "jobs";
			const rawArgs = entry.details?.args;
			const argsStr = rawArgs !== undefined ? JSON.stringify(rawArgs) : "";
			const summaryTrimmed = entry.summary.trim();
			const keepArgs =
				rawArgs !== undefined &&
				(isSpecial ||
					argsStr.length <= 256 ||
					summaryTrimmed.length === 0 ||
					summaryTrimmed.toLowerCase() === entry.tool_name.toLowerCase());
			return {
				...entry,
				details: keepArgs ? { args: rawArgs } : {},
				details_lazy: true,
			};
		});

		for (let i = 0; i < fullTools.length; i += 1) {
			const full = fullTools[i];
			const lazy = lazyTools[i];
			if (!full || !lazy) continue;
			expect(toolRowSummary(lazy)).toBe(toolRowSummary(full));
			expect(hasToolDetails(lazy)).toBe(hasToolDetails(full));
			expect(hasToolDetails(lazy)).toBe(true);
		}

		const toActions = (rows: TranscriptEntry[]): FoldableAction[] =>
			rows.map((r) => {
				const args = r.details?.args as Record<string, unknown> | undefined;
				return {
					canonicalId: r.id,
					name: r.tool_name,
					displayName: r.tool_name,
					summary: toolRowSummary(r),
					intent: r.intent || null,
					op: typeof args?.op === "string" ? args.op : "",
					failed: r.tool_state === "failed",
					running: false,
					executing: false,
					elapsed: null,
					durationS: 0,
				};
			});
		expect(foldCountSegments(toActions(lazyTools))).toEqual(
			foldCountSegments(toActions(fullTools)),
		);

		const transcriptFull = [
			makeEntry("u1", { kind: "user", text: "Run checks" }),
			...fullTools,
			makeEntry("a1", { kind: "assistant", text: "All done." }),
		];
		const transcriptLazy = [
			makeEntry("u1", { kind: "user", text: "Run checks" }),
			...lazyTools,
			makeEntry("a1", { kind: "assistant", text: "All done." }),
		];
		const planFull = condensePlan({
			entries: transcriptFull,
			expanded: new Set(),
			latch: new Map(),
			live: false,
		});
		const planLazy = condensePlan({
			entries: transcriptLazy,
			expanded: new Set(),
			latch: new Map(),
			live: false,
		});
		expect(
			planLazy.bars.map((b) => ({
				key: b.key,
				barId: b.barId,
				facts: b.facts,
				hiddenIds: b.hiddenIds,
			})),
		).toEqual(
			planFull.bars.map((b) => ({
				key: b.key,
				barId: b.barId,
				facts: b.facts,
				hiddenIds: b.hiddenIds,
			})),
		);
	});
});

describe("parseMarkdown bounded 128-entry LRU cache", () => {
	it("reuses exact cached Block[] refs for settled strings, evicts LRU past 128, and bypasses callbacks / >64 KB", () => {
		const msg =
			"## Heading\n\n- item one\n- item two\n\n```ts\nconst x = 1;\n```";
		const first = parseMarkdown(msg);
		const second = parseMarkdown(msg);
		expect(Object.is(first, second)).toBe(true);

		// Callback paths bypass cache and still run callbacks.
		const starts: number[] = [];
		const withCb = parseMarkdown(msg, undefined, (offset) =>
			starts.push(offset),
		);
		expect(Object.is(first, withCb)).toBe(false);
		expect(starts.length).toBeGreaterThan(0);

		// > 64 KB bypasses cache.
		const huge = `${"word ".repeat(14_000)}\n`;
		expect(huge.length).toBeGreaterThan(64_000);
		expect(Object.is(parseMarkdown(huge), parseMarkdown(huge))).toBe(false);

		// LRU eviction past 128: hot entry refreshed before overflow survives; cold entry evicts.
		const hot = "unique-hot-entry-0";
		const cold = "unique-cold-entry-1";
		const hotRef = parseMarkdown(hot);
		const coldRef = parseMarkdown(cold);
		for (let i = 0; i < 126; i += 1) {
			parseMarkdown(`unique-filler-entry-${i}`);
		}
		// Touch hot so cold becomes oldest.
		expect(Object.is(parseMarkdown(hot), hotRef)).toBe(true);
		parseMarkdown("unique-evictor-entry-129");
		expect(Object.is(parseMarkdown(hot), hotRef)).toBe(true);
		expect(Object.is(parseMarkdown(cold), coldRef)).toBe(false);
	});
});

describe("WarmCache debounce/flush and jsonEscapedUtf8Bytes exactness", () => {
	it("coalesces rapid scheduleSaveSession calls into 1 write and flushes immediately on flush()", async () => {
		vi.useFakeTimers();
		try {
			const store = memoryWarmStore();
			const setSpy = vi.spyOn(store, "set");
			const cache = createWarmCache(store, { debounceMs: 500 });
			const scope = { accountId: "a1", routeKey: "r1" };
			const baseFrame = parsePayload(
				"sessionProjection",
				loadFixture<{ data: unknown }>("sse/sse-projection-live-idle.json")
					.data,
			);

			const baseEntry = baseFrame.transcript[0];
			expect(baseEntry).toBeDefined();
			if (!baseEntry) return;
			for (let i = 1; i <= 5; i += 1) {
				cache.scheduleSaveSession(scope, "s1", {
					...baseFrame,
					version: i,
					transcript: [{ ...baseEntry, id: `e${i}` }],
				});
			}
			// Nothing written yet while debounce is pending.
			expect(setSpy).not.toHaveBeenCalled();

			// Explicit flush (e.g. AppState background) writes only the latest frame immediately.
			await cache.flush();
			const loaded = await cache.loadSession(scope, "s1");
			expect(loaded?.projection.transcript[0]?.id).toBe("e5");
			// 1 session write + 1 index write = 2 total store.set calls (not 10!).
			expect(setSpy).toHaveBeenCalledTimes(2);
		} finally {
			vi.useRealTimers();
		}
	});

	it("jsonEscapedUtf8Bytes matches utf8Bytes(JSON.stringify(text)) byte-for-byte", () => {
		const samples = [
			"plain ascii",
			'quotes "and" \\backslashes\\ and\n\t\r\b\f controls \u0000 \u001f',
			"multibyte café 日本語 🚀🔥",
			`lone surrogates \ud800 and \udfff end`,
		];
		for (const sample of samples) {
			expect(jsonEscapedUtf8Bytes(sample)).toBe(
				utf8Bytes(JSON.stringify(sample)),
			);
		}
	});
});

describe("HistoryWindow.seedFromProjection", () => {
	it("bootstraps read=ok, cursor, and hasMore from a live SSE seed without calling fetchPage", () => {
		const fetchPage = vi.fn(async () => ({ entries: [], has_more: false }));
		const changed = vi.fn();
		const win = new HistoryWindow(fetchPage, changed);

		win.seedFromProjection(
			makeProjection([makeEntry("r1"), makeEntry("r2")], {
				transcript_has_older: true,
			}),
		);
		expect(fetchPage).not.toHaveBeenCalled();
		expect(win.read).toBe("ok");
		expect(win.cursor).toBe("r1");
		expect(win.hasMore).toBe(true);
		expect(win.olderState).toBe("more");
		expect(win.visibleRows.map((r) => r.id)).toEqual(["r1", "r2"]);
	});

	it("treats omitted sparse transcript_has_older as exhausted (hasMore=false, olderState=end)", () => {
		const fetchPage = vi.fn(async () => ({ entries: [], has_more: false }));
		const changed = vi.fn();
		const win = new HistoryWindow(fetchPage, changed);

		win.seedFromProjection(makeProjection([makeEntry("r1"), makeEntry("r2")]));
		expect(fetchPage).not.toHaveBeenCalled();
		expect(win.read).toBe("ok");
		expect(win.hasMore).toBe(false);
		expect(win.olderState).toBe("end");
	});
});

describe("mock-relay opt-in protocol wire proof (?have=, ?delta=1, ?tail=, ?details=lazy, /entries/{id}/details)", () => {
	it("serves unchanged, tail, lazy details, entry details endpoint, and projection_delta over loopback HTTP", async () => {
		const relay = createRelay({ scenario: "streaming", quiet: true });
		const listener = await relay.listen();
		const base = `http://127.0.0.1:${listener.port}`;
		try {
			const login = await fetch(`${base}/login`, {
				method: "POST",
				redirect: "manual",
				headers: {
					"content-type": "application/x-www-form-urlencoded",
					origin: base,
				},
				body: "password=mock-relay-password",
			});
			expect(login.status).toBe(303);
			const cookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";

			// Helper to read first SSE frame from an endpoint
			const readFirstFrames = async (path: string, count = 1) => {
				const ac = new AbortController();
				const res = await fetch(`${base}${path}`, {
					headers: { cookie, accept: "text/event-stream" },
					signal: ac.signal,
				});
				expect(res.status).toBe(200);
				if (!res.body) throw new Error("missing SSE body");
				const reader = res.body.getReader();
				const sse = new SseFrameReader();
				const frames: ReturnType<typeof decodeFrame>[] = [];
				try {
					while (frames.length < count) {
						const { value, done } = await reader.read();
						if (done) break;
						for (const raw of sse.push(value)) {
							const dec = decodeFrame(raw);
							if (dec.kind !== "ignorable") frames.push(dec);
							if (frames.length >= count) break;
						}
					}
				} finally {
					ac.abort();
					await reader.cancel().catch(() => {});
				}
				return frames;
			};

			// 1. List SSE with ?have= returns digest, then ?have=<digest> returns event: unchanged.
			const [listSeed] = await readFirstFrames("/api/sessions/events?have=");
			expect(listSeed?.kind).toBe("sessions");
			const listDigest =
				listSeed?.kind === "sessions" ? listSeed.data.digest : undefined;
			expect(typeof listDigest).toBe("string");

			const [listUnchanged] = await readFirstFrames(
				`/api/sessions/events?have=${encodeURIComponent(listDigest ?? "")}`,
			);
			expect(listUnchanged).toEqual({
				kind: "unchanged",
				data: { digest: listDigest },
			});

			const sid =
				listSeed?.kind === "sessions"
					? (listSeed.data.sessions[0]?.session_id ?? "")
					: "";
			expect(sid.length).toBeGreaterThan(0);

			// 2. Session SSE with ?delta=1&tail=40&details=lazy emits seed + projection_delta!
			const [projSeed, projDelta] = await readFirstFrames(
				`/api/sessions/${sid}/events?have=&delta=1&tail=40&details=lazy`,
				2,
			);
			expect(projSeed?.kind).toBe("projection");
			expect(projDelta?.kind).toBe("projection_delta");
			if (
				projSeed?.kind === "projection" &&
				projDelta?.kind === "projection_delta"
			) {
				const store = createProjectionStore();
				store.getState().beginStream(sid);
				store.getState().applyFrame(sid, projSeed.data, true);
				const applied = store.getState().applyDelta(sid, projDelta.data);
				expect(applied.applied).toBe(true);

				// 3. Reconnecting with ?have=<seedDigest> returns event: unchanged
				const [projUnchanged] = await readFirstFrames(
					`/api/sessions/${sid}/events?have=${encodeURIComponent(projSeed.data.digest ?? "")}&delta=1&tail=40&details=lazy`,
				);
				expect(projUnchanged?.kind).toBe("unchanged");

				// 4. Entry details route returns 200 for existing entry, 404 for unknown, 405 for POST
				const firstEntry = projSeed.data.transcript[0];
				if (firstEntry) {
					const detailRes = await fetch(
						`${base}/api/sessions/${sid}/entries/${encodeURIComponent(firstEntry.id)}/details`,
						{ headers: { cookie } },
					);
					expect(detailRes.status).toBe(200);
					const detailBody = (await detailRes.json()) as {
						entry_id: string;
						details: Record<string, unknown>;
					};
					expect(detailBody.entry_id).toBe(firstEntry.id);
					expect(typeof detailBody.details).toBe("object");
				}

				// 5. ?tail=1 truncates, sets transcript_has_older=true, and deletes transcript_head_pinned
				if (projSeed.data.transcript.length > 1) {
					const [tailed] = await readFirstFrames(
						`/api/sessions/${sid}/events?have=&tail=1`,
					);
					expect(tailed?.kind).toBe("projection");
					if (tailed?.kind === "projection") {
						expect(tailed.data.transcript).toHaveLength(1);
						expect(tailed.data.transcript_has_older).toBe(true);
						expect(tailed.data.transcript_head_pinned).toBeUndefined();
					}
				}
				const missingRes = await fetch(
					`${base}/api/sessions/${sid}/entries/nonexistent-id/details`,
					{ headers: { cookie } },
				);
				expect(missingRes.status).toBe(404);
				const wrongMethod = await fetch(
					`${base}/api/sessions/${sid}/entries/nonexistent-id/details`,
					{ method: "POST", headers: { cookie, origin: base } },
				);
				expect(wrongMethod.status).toBe(405);
			}
		} finally {
			await relay.shutdown();
		}
	});
});
