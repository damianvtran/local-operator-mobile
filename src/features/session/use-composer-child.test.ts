import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PromptImage } from "@/contracts";
import { outbox } from "@/features/session/outbox";
import {
	clearPendingEchoes,
	type PendingEcho,
	usePendingEchoes,
} from "@/features/session/pending-echo";
import { resetTurnStopForTests } from "@/features/session/turn-stop";
import {
	type ComposerChild,
	type ComposerState,
	useComposer,
} from "@/features/session/use-composer";
import { type RelayEndpoints, RelayError } from "@/relay";
import { composerSlot } from "@/relay/retry-envelope";
import { type DomShim, installDomShim } from "@/testing/dom-shim";

/**
 * The composer hook addressing a CHILD (`docs/SUBAGENT_COMPOSER.md` §6, §8).
 *
 * The §8 risk is the one this file exists for: every per-session store must key
 * on the compound slot, or a child's draft or envelope silently lands under the
 * parent. The envelope store and the draft store are therefore recorders here,
 * keyed exactly as the hook keys them, and the wire is a hand client that keeps
 * the body of every command so the test reads `child_input`/`child_pause`/
 * `child_recall` off what was actually sent.
 */

const stores = vi.hoisted(() => ({
	/** Every `envelopeStoreFor` key asked for. */
	envelopeKeys: [] as string[],
	/** Every draft key read and written (`readDraft`/`writeDraft`). */
	draftReads: [] as string[],
	draftWrites: [] as Array<{ key: string; text: string }>,
}));

vi.mock("expo-crypto", async () => ({
	randomUUID: (await import("node:crypto")).randomUUID,
}));

vi.mock("@/features/session/envelope-store", async (importOriginal) => {
	const original =
		await importOriginal<typeof import("@/features/session/envelope-store")>();
	const relay = await import("@/relay");
	const byKey = new Map<
		string,
		InstanceType<typeof relay.RetryEnvelopeStore>
	>();
	return {
		...original,
		envelopeStoreFor: (sessionId: string) => {
			stores.envelopeKeys.push(sessionId);
			let store = byKey.get(sessionId);
			if (store === undefined) {
				store = new relay.RetryEnvelopeStore({
					store: relay.memoryEnvelopeStore(),
				});
				byKey.set(sessionId, store);
			}
			return store;
		},
	};
});

vi.mock("@/features/session/device-storage", () => ({
	readDraft: async (key: string) => {
		stores.draftReads.push(key);
		return "";
	},
	writeDraft: async (key: string, text: string) => {
		stores.draftWrites.push({ key, text });
	},
	clearDraft: async () => undefined,
}));

/* The hook reads the startup authorization's scope for its storage identity;
 * a fixed scope makes `writeDraft` reachable (it is skipped with none). */
vi.mock("@/connection/startup-authorization", () => {
	/* ONE object: the hook reads it through `useSyncExternalStore`, which
	 * re-renders for as long as the snapshot's identity keeps changing. */
	const authorization = { scope: "scope-1" };
	return {
		getStartupAuthorization: () => authorization,
		subscribeStartupAuthorization: () => () => undefined,
	};
});

const SID = "sess-child-1";
const JOB = "job-7";

type Sent = { sessionId: string; body: Record<string, unknown> };

/** A hand client: records every command and answers from `answer`. */
function handClient(
	answer: (body: Record<string, unknown>) => Record<string, unknown>,
) {
	const sent: Sent[] = [];
	const client = {
		command: async (sessionId: string, body: Record<string, unknown>) => {
			sent.push({ sessionId, body });
			const reply = answer(body);
			if (reply instanceof Error) throw reply;
			return { ok: true, detail: "ok", ...reply };
		},
	} as unknown as RelayEndpoints;
	return { client, sent };
}

let dom: DomShim | null = null;
let root: ReturnType<typeof createRoot> | null = null;
let composer: ComposerState | null = null;
let rows: PendingEcho[] = [];
const resumed: Array<{ jobId: string; from: string | null }> = [];

function Host({
	client,
	initial,
	child,
	useEditor,
}: {
	client: RelayEndpoints | null;
	initial: string;
	child: ComposerChild | null;
	useEditor: boolean;
}) {
	const [draft, setDraft] = useState(initial);
	const [images, setImages] = useState<PromptImage[]>([]);
	composer = useComposer({
		sessionId: SID,
		child,
		source: {
			endpoints: client,
			baseUrl: null,
			fromOrigin: false,
			reason: "ok",
		},
		streaming: child?.live ?? false,
		ended: false,
		capabilities: null,
		...(useEditor ? { editor: { draft, images, setDraft, setImages } } : {}),
	});
	rows = usePendingEchoes(composerSlot(SID, child?.jobId ?? null), []);
	return null;
}

const childOf = (over: Partial<ComposerChild> = {}): ComposerChild => ({
	jobId: JOB,
	live: true,
	resumable: false,
	delivery: "steer",
	onResumed: (jobId, from) => resumed.push({ jobId, from }),
	...over,
});

const mount = async (
	client: RelayEndpoints | null,
	child: ComposerChild | null,
	initial = "",
	useEditor = true,
) => {
	await act(async () =>
		root?.render(createElement(Host, { client, initial, child, useEditor })),
	);
};

const settle = async () => {
	for (let i = 0; i < 6; i++)
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 5));
		});
};

const c = () => composer as ComposerState;

beforeEach(() => {
	stores.envelopeKeys.length = 0;
	stores.draftReads.length = 0;
	stores.draftWrites.length = 0;
	resumed.length = 0;
	clearPendingEchoes();
	// The Stop latch is module state keyed on the slot: a pause that LANDED in
	// an earlier test would otherwise make this test's Stop join it.
	resetTurnStopForTests();
	composer = null;
	rows = [];
	dom = installDomShim();
	root = createRoot(dom.container as Element);
});

afterEach(async () => {
	outbox.abandonAll();
	vi.restoreAllMocks();
	await act(async () => root?.unmount());
	root = null;
	dom?.dispose();
	dom = null;
	clearPendingEchoes();
});

describe("useComposer addressing a child", () => {
	it("keys the envelope store and the draft on the compound slot, never the parent's id (§8)", async () => {
		const { client } = handClient(() => ({}));
		await mount(client, childOf(), "", false);
		await settle();
		const slot = composerSlot(SID, JOB);
		expect(stores.envelopeKeys).toContain(slot);
		expect(stores.envelopeKeys).not.toContain(SID);
		expect(stores.draftReads).toContain(slot);
		expect(stores.draftReads).not.toContain(SID);
		await act(async () => c().setDraft("hello child"));
		await settle();
		expect(stores.draftWrites.map((write) => write.key)).toEqual([slot]);
	});

	it("the parent's composer keeps its bare id as the key (no behaviour change)", async () => {
		const { client } = handClient(() => ({}));
		await mount(client, null, "", false);
		await settle();
		expect(stores.envelopeKeys).toContain(SID);
		expect(stores.draftReads).toContain(SID);
	});

	it("sends a live child's message as `child_input` on the parent's route, as a steer, without resume", async () => {
		const { client, sent } = handClient(() => ({
			job_id: JOB,
			outcome: "injected",
		}));
		await mount(client, childOf(), "focus on retries");
		await settle();
		await act(async () => c().send());
		await settle();
		expect(sent).toHaveLength(1);
		expect(sent[0]?.sessionId).toBe(SID);
		expect(sent[0]?.body).toMatchObject({
			op: "child_input",
			job_id: JOB,
			text: "focus on retries",
			delivery: "steer",
		});
		expect(sent[0]?.body).not.toHaveProperty("resume");
		// The echo row was painted under the child's slot and accepted as a steer.
		expect(rows).toHaveLength(1);
		expect(rows[0]?.op).toBe("steer");
		expect(c().draft).toBe("");
		expect(resumed).toEqual([]);
	});

	it("a settled child's send carries `resume: true` and the re-key callback fires on `resumed`", async () => {
		const { client, sent } = handClient(() => ({
			job_id: `${JOB}-r1`,
			outcome: "resumed",
			resumed_from: JOB,
		}));
		await mount(
			client,
			childOf({ live: false, resumable: true, resumeModel: "openai/o5" }),
			"carry on",
		);
		await settle();
		await act(async () => c().send());
		await settle();
		expect(sent[0]?.body).toMatchObject({
			op: "child_input",
			job_id: JOB,
			resume: true,
			model: "openai/o5",
		});
		expect(resumed).toEqual([{ jobId: `${JOB}-r1`, from: JOB }]);
	});

	it("never sets `resume` from an unknown snapshot (§8: a stale frame must not relaunch)", async () => {
		const { client, sent } = handClient(() => ({}));
		await mount(client, childOf({ live: false, resumable: false }), "x");
		await settle();
		await act(async () => c().send());
		await settle();
		expect(sent[0]?.body).not.toHaveProperty("resume");
	});

	it("a `409 child_not_live` is stated on the error line and the draft is kept", async () => {
		const { client } = handClient(
			() =>
				new RelayError("rejected", "that subagent is not running", {
					status: 409,
					serverError: "that subagent is not running",
					code: "child_not_live",
					envelope: "clear",
					retry: "never",
				}) as unknown as Record<string, unknown>,
		);
		await mount(client, childOf(), "late press");
		await settle();
		await act(async () => c().send());
		await settle();
		expect(c().error).not.toBeNull();
		expect(c().draft).toBe("late press");
	});

	it("Stop is `child_pause`, recall is `child_recall`, both with the child's id on the parent's route", async () => {
		const { client, sent } = handClient(() => ({}));
		await mount(client, childOf(), "");
		await settle();
		await act(async () => {
			await c().stop();
		});
		await act(async () => {
			await c().recall("11111111-1111-4111-8111-111111111111");
		});
		expect(sent.map((call) => call.body)).toEqual([
			{ op: "child_pause", job_id: JOB },
			{
				op: "child_recall",
				job_id: JOB,
				command_id: "11111111-1111-4111-8111-111111111111",
			},
		]);
		expect(sent.every((call) => call.sessionId === SID)).toBe(true);
	});

	it("a `resumed` receipt withdraws the retired slot's echo instead of accepting it (round 1, m2)", async () => {
		const { client } = handClient(() => ({
			job_id: `${JOB}-r1`,
			outcome: "resumed",
			resumed_from: JOB,
		}));
		await mount(client, childOf({ live: false, resumable: true }), "again");
		await settle();
		await act(async () => c().send());
		await settle();
		/* The relaunched child's first row is `subagent-launch:<new>`, never this
		 * command id, so an accepted echo here would never resolve. */
		expect(rows).toEqual([]);
		expect(resumed).toHaveLength(1);
	});

	it("a `resume: true` the relay answered `injected` (the child was live after all) is an ordinary send: no re-key, echo accepted", async () => {
		const { client } = handClient(() => ({
			job_id: JOB,
			outcome: "injected",
		}));
		await mount(client, childOf({ live: false, resumable: true }), "again");
		await settle();
		await act(async () => c().send());
		await settle();
		expect(resumed).toEqual([]);
		expect(rows.map((row) => row.accepted)).toEqual([true]);
	});

	it('Stop reads the REAL pause receipt — `outcome: "paused"` is the pause that happened, not an error (round 1, B1)', async () => {
		const { client } = handClient(() => ({
			detail: "paused",
			job_id: JOB,
			outcome: "paused",
		}));
		await mount(client, childOf(), "");
		await settle();
		let reached = false;
		await act(async () => {
			reached = await c().stop();
		});
		expect(reached).toBe(true);
		expect(c().error).toBeNull();
	});

	it('Stop whose receipt says `outcome: "failed"` is painted as a stop failure (the detail still says paused)', async () => {
		const { client } = handClient(() => ({
			detail: "paused",
			job_id: JOB,
			outcome: "failed",
		}));
		await mount(client, childOf(), "");
		await settle();
		let reached = true;
		await act(async () => {
			reached = await c().stop();
		});
		expect(reached).toBe(false);
		expect(c().error).not.toBeNull();
	});

	it("a typed slash is the child's text, never the parent's slash route", async () => {
		const { client, sent } = handClient(() => ({ job_id: JOB }));
		await mount(client, childOf(), "/model anthropic/x");
		await settle();
		await act(async () => c().send());
		await settle();
		expect(sent).toHaveLength(1);
		expect(sent[0]?.body).toMatchObject({
			op: "child_input",
			text: "/model anthropic/x",
		});
	});
});
