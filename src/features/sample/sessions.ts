import type {
	ModelEntry,
	PendingRequest,
	SubagentRow,
	TodoPhase,
	TranscriptEntry,
} from "@/contracts";
import { t } from "@/i18n";

/** The sample is a client of the display contracts, not of either transport.
 * No addresses, account identifiers, stores, attachments or executable actions
 * cross this boundary. Even the clocks and IDs belong to this one workspace. */
const model = (name: string): ModelEntry => ({
	name,
	selector: `sample/${name}`,
	model_id: name,
	provider: "sample",
});
export const models = [model("Orion"), model("Lyra")] as const;
export type RunSettings = {
	model: ModelEntry;
	effort: "low" | "medium" | "high";
};
export type SampleSession = {
	id: string;
	title: string;
	settings: RunSettings;
	draft: string;
	entries: TranscriptEntry[];
	pending: PendingRequest | null;
	agents: SubagentRow[];
	todos: TodoPhase[];
	ended: boolean;
	pinned: boolean;
	read: boolean;
	dismissed: boolean;
	/** Only catalogue text can be streamed as assistant markdown. */
	response: string | null;
};

function entry(
	id: string,
	kind: TranscriptEntry["kind"],
	text: string,
): TranscriptEntry {
	return {
		id,
		kind,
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
		final: true,
		text_complete: true,
	};
}

function agent(id: string, label: string, result: string): SubagentRow {
	return {
		job_id: id,
		label,
		agent: id,
		status: "completed",
		progress: "",
		elapsed_s: 18,
		model_label: "Lyra",
		result_text: result,
		error_text: "",
		parent_job_id: null,
		session_id: null,
		prompt: label,
		launch_message_id: id,
		effort: "medium",
		ancestors: [],
		ancestor_ids: [],
		child_ids: [],
		peer_ids: [],
		transcript: [entry(`${id}-result`, "assistant", result)],
		todos: [],
		activity: "",
	};
}

function request(kind: PendingRequest["kind"]): PendingRequest {
	const ask = kind === "ask";
	return {
		request_id: `sample-${kind}`,
		kind,
		title: ask ? t("mobile.sample.ask") : t("mobile.sample.approval"),
		detail: ask ? "" : "field-guide.pdf",
		options: ask
			? [
					{ label: t("mobile.sample.north") },
					{ label: t("mobile.sample.south") },
				]
			: [],
		secret: false,
		question_index: 0,
		question_total: 1,
		recommended: null,
		persist: false,
	};
}

export function blankSession(id: string, settings: RunSettings): SampleSession {
	return {
		id,
		settings,
		title: t("mobile.chrome.new_chat"),
		draft: "",
		entries: [],
		pending: null,
		agents: [],
		todos: [],
		ended: false,
		pinned: false,
		read: false,
		dismissed: false,
		response: null,
	};
}

export function sampleSessions(settings: RunSettings): SampleSession[] {
	const prompt = t("mobile.sample.prompt");
	const map = t("mobile.sample.check");
	const kit = t("mobile.sample.kit");
	const print = t("mobile.sample.print");
	const checklist = t("mobile.sample.kit_result");
	const result = t("mobile.sample.map_result");
	const agents = [agent("Vega", map, result), agent("Rigel", kit, checklist)];
	return [
		{
			...blankSession("guide", settings),
			title: t("mobile.sample.guide"),
			entries: [
				entry("guide-prompt", "user", prompt),
				{
					...entry("guide-read", "tool", ""),
					tool_name: "read",
					tool_call_id: "sample-notes",
					summary: "observations.md",
					details: { output: result },
					elapsed_s: 0.4,
				},
			],
			agents,
			todos: [
				{
					name: "",
					items: [
						{ text: kit, status: "done", reason: "" },
						{ text: map, status: "done", reason: "" },
						{ text: print, status: "pending", reason: "" },
					],
				},
			],
			response: t("mobile.sample.stream"),
		},
		{
			...blankSession("print", settings),
			title: print,
			entries: [entry("print-prompt", "user", print)],
			pending: request("approval"),
		},
		{
			...blankSession("map", settings),
			title: map,
			entries: [
				entry("map-prompt", "user", map),
				entry("map-result", "assistant", result),
			],
			pending: request("ask"),
		},
		{
			...blankSession("kit", settings),
			title: kit,
			ended: true,
			entries: [
				entry("kit-prompt", "user", kit),
				entry("kit-result", "assistant", checklist),
			],
		},
	];
}

function append(
	session: SampleSession,
	kind: TranscriptEntry["kind"],
	text: string,
): SampleSession {
	return {
		...session,
		entries: [
			...session.entries,
			entry(`${session.id}-${session.entries.length}`, kind, text),
		],
	};
}

/** A late tick from a stopped (or steered) response must not complete the next
 * one, even though both can have identical text. The transcript is append-only. */
export function finish(
	session: SampleSession,
	length: number,
	stopped = false,
): SampleSession {
	if (!session.response || length !== session.entries.length) return session;
	return append(
		{ ...session, response: null },
		"assistant",
		stopped ? t("mobile.sample.stopped") : session.response,
	);
}

export function send(session: SampleSession): SampleSession {
	if (!session.draft.trim() || session.pending || session.ended) return session;
	const prev = finish(session, session.entries.length);
	return append(
		{
			...prev,
			title: prev.entries.length ? prev.title : session.draft.trim(),
			draft: "",
			response: t("mobile.sample.reply"),
		},
		"user",
		session.draft,
	);
}

export function decide(
	session: SampleSession,
	answer: string | boolean,
): SampleSession {
	const { pending } = session;
	if (
		!pending ||
		(pending.kind === "approval") !== (typeof answer === "boolean")
	)
		return session;
	if (
		typeof answer === "string" &&
		!pending.options.some((o) => o.label === answer)
	)
		return session;
	const receipt =
		typeof answer === "string"
			? t("mobile.sample.answer", { choice: answer })
			: answer
				? t("mobile.sample.approved")
				: t("mobile.sample.denied");
	return append(
		append({ ...session, pending: null }, "assistant", pending.title),
		"assistant",
		receipt,
	);
}

export function matchingSessions(
	sessions: SampleSession[],
	query: string,
): SampleSession[] {
	const word = query.trim().toLowerCase();
	return sessions
		.filter((s) =>
			[s.title, ...s.entries.map((e) => e.text)].some((text) =>
				text.toLowerCase().includes(word),
			),
		)
		.sort((a, b) => Number(b.pinned) - Number(a.pinned));
}
