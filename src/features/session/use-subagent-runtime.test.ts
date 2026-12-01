import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ChildStatus, ModelEntry, SubagentRow } from "@/contracts";
import type { RelayEndpoints } from "@/relay";
import { RelayError } from "@/relay/errors";
import { type DomShim, installDomShim } from "@/testing/dom-shim";
import {
	type SubagentRuntime,
	useSubagentRuntime,
} from "./use-subagent-runtime";

/**
 * The live half of a child's page (`docs/SUBAGENT_COMPOSER.md` §6): the row is
 * read off the PARENT's SSE frame the page already holds — no second stream —
 * `child_status` is read on open and on a status flip, and the sheets' changes
 * go out as `child_set_model` on the parent's route.
 */

const rowOf = (over: Partial<SubagentRow> = {}): SubagentRow => ({
	job_id: "job-7",
	label: "qa",
	agent: "qa-tester",
	status: "running",
	progress: "",
	elapsed_s: 3,
	model_label: "anthropic/claude-opus-5",
	result_text: "",
	error_text: "",
	parent_job_id: null,
	session_id: null,
	prompt: "",
	launch_message_id: "m1",
	effort: "med",
	ancestors: [],
	ancestor_ids: [],
	child_ids: [],
	peer_ids: [],
	transcript: [],
	todos: [],
	activity: "",
	...over,
});

type Call = { kind: "status" | "command"; body?: Record<string, unknown> };

function handEndpoints(
	status: () => Promise<ChildStatus>,
	command: (body: Record<string, unknown>) => Promise<Record<string, unknown>>,
) {
	const calls: Call[] = [];
	const endpoints = {
		childStatus: async (_sessionId: string, _jobId: string) => {
			calls.push({ kind: "status" });
			return status();
		},
		command: async (_sessionId: string, body: Record<string, unknown>) => {
			calls.push({ kind: "command", body });
			return { ok: true, detail: "ok", ...(await command(body)) };
		},
	} as unknown as RelayEndpoints;
	return { endpoints, calls };
}

let dom: DomShim | null = null;
let root: ReturnType<typeof createRoot> | null = null;
let latest: SubagentRuntime | null = null;

function Host({
	endpoints,
	subagents,
	enabled,
	models,
}: {
	endpoints: RelayEndpoints | null;
	subagents: SubagentRow[];
	enabled: boolean;
	models: ModelEntry[];
}) {
	latest = useSubagentRuntime(
		"sess-1",
		"job-7",
		{
			projection: { subagents } as never,
			source: { endpoints, baseUrl: null, fromOrigin: false, reason: "ok" },
			models,
		},
		enabled,
	);
	return null;
}

const mount = async (props: Parameters<typeof Host>[0]) => {
	await act(async () => root?.render(createElement(Host, props)));
};
const settle = async () => {
	for (let i = 0; i < 4; i++)
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 5));
		});
};
const r = () => latest as SubagentRuntime;

beforeEach(() => {
	latest = null;
	dom = installDomShim();
	root = createRoot(dom.container as Element);
});
afterEach(async () => {
	vi.restoreAllMocks();
	await act(async () => root?.unmount());
	root = null;
	dom?.dispose();
	dom = null;
});

describe("useSubagentRuntime", () => {
	it("reads the child's row off the parent's frame and asks `child_status` once on open", async () => {
		const { endpoints, calls } = handEndpoints(
			async () => ({
				job_id: "job-7",
				live: true,
				effort_choices: ["low", "high"],
				model: { provider: "anthropic", model_id: "claude-opus-5" },
			}),
			async () => ({}),
		);
		await mount({ endpoints, subagents: [rowOf()], enabled: true, models: [] });
		await settle();
		expect(r().row?.job_id).toBe("job-7");
		expect(r().state.live).toBe(true);
		expect(r().effortRungs).toEqual(["low", "high"]);
		expect(r().modelSelector).toBe("anthropic/claude-opus-5");
		expect(calls.filter((call) => call.kind === "status")).toHaveLength(1);
	});

	it("does nothing on a relay without the capability: no status read, no rungs", async () => {
		const { endpoints, calls } = handEndpoints(
			async () => ({ job_id: "job-7" }),
			async () => ({}),
		);
		await mount({
			endpoints,
			subagents: [rowOf()],
			enabled: false,
			models: [],
		});
		await settle();
		expect(calls).toHaveLength(0);
		expect(r().status).toBeNull();
		// The row still names the state: the read-only page needs it.
		expect(r().state.note).toBe("live");
	});

	it("moves the refetch key when `transcript_seq` moves, and re-reads status only on a status flip", async () => {
		const { endpoints, calls } = handEndpoints(
			async () => ({ job_id: "job-7", live: true }),
			async () => ({}),
		);
		const props = { endpoints, enabled: true, models: [] };
		await mount({ ...props, subagents: [rowOf({ transcript_seq: 1 })] });
		await settle();
		const first = r().refreshKey;
		await mount({ ...props, subagents: [rowOf({ transcript_seq: 2 })] });
		await settle();
		expect(r().refreshKey).not.toBe(first);
		// A cursor move alone is not a status flip: still one read.
		expect(calls.filter((call) => call.kind === "status")).toHaveLength(1);
		await mount({
			...props,
			subagents: [rowOf({ transcript_seq: 2, status: "completed" })],
		});
		await settle();
		expect(calls.filter((call) => call.kind === "status")).toHaveLength(2);
	});

	it("an `unknown op` answer degrades to the row's words, never an error", async () => {
		const { endpoints } = handEndpoints(
			async () => {
				throw new RelayError("rejected", "unknown op", {
					status: 422,
					serverError: "unknown op",
					envelope: "clear",
					retry: "never",
				});
			},
			async () => ({}),
		);
		await mount({ endpoints, subagents: [rowOf()], enabled: true, models: [] });
		await settle();
		expect(r().status).toBeNull();
		expect(r().settingsError).toBeNull();
		expect(r().state.live).toBe(true);
		expect(r().effortRungs).toEqual([]);
	});

	it("setModel/setEffort send `child_set_model` with the pair or the rung, then re-read status", async () => {
		const { endpoints, calls } = handEndpoints(
			async () => ({ job_id: "job-7", effort: "high" }),
			async () => ({ model_label: "x", effort: "high" }),
		);
		await mount({ endpoints, subagents: [rowOf()], enabled: true, models: [] });
		await settle();
		await act(async () => {
			await r().setModel({
				provider: "openai",
				model_id: "o5",
				selector: "openai/o5",
			} as ModelEntry);
		});
		await act(async () => {
			await r().setEffort("high");
		});
		await settle();
		const commands = calls
			.filter((call) => call.kind === "command")
			.map((call) => call.body);
		expect(commands).toEqual([
			{
				op: "child_set_model",
				job_id: "job-7",
				provider: "openai",
				model_id: "o5",
			},
			{ op: "child_set_model", job_id: "job-7", effort: "high" },
		]);
		// One read on open, one after each ack.
		expect(calls.filter((call) => call.kind === "status")).toHaveLength(3);
		expect(r().busy).toBe(false);
		expect(r().settingsError).toBeNull();
	});

	it("a refused change is a sentence on the sheet, cleared by the next attempt", async () => {
		let refuse = true;
		const { endpoints } = handEndpoints(
			async () => ({ job_id: "job-7" }),
			async () => {
				if (refuse)
					throw new RelayError("rejected", "unknown model", {
						status: 422,
						serverError: "unknown model",
						envelope: "clear",
						retry: "never",
					});
				return {};
			},
		);
		await mount({ endpoints, subagents: [rowOf()], enabled: true, models: [] });
		await settle();
		await act(async () => {
			await r().setEffort("max");
		});
		expect(r().settingsError).not.toBeNull();
		refuse = false;
		await act(async () => {
			await r().setEffort("high");
		});
		expect(r().settingsError).toBeNull();
	});
});
