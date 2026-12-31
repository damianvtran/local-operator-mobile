/** Public Cloud projection. Never feed these records into the relay command,
 * pairing, draft, or delivery queues: even an identical local id is unrelated. */
import { z } from "zod";
import {
	askOptionSchema,
	askQuestionSchema,
	pendingAskSchema,
	pendingRequestSchema,
} from "@/contracts/schemas";

// JSON.parse validates the grammar but drops all but the last duplicate.
// Walk only object boundaries and quoted tokens, decoding escaped key names
// before comparing. Never let a second "proof" or "secret" choose the UI.
const JSON_TOKENS = /"(?:[^"\\]|\\.)*"|[{}:]/g;
const UNPAIRED_SURROGATE = /[\uD800-\uDFFF]/u;
export function parseRequestJson(text: string): unknown {
	const parsed: unknown = JSON.parse(text);
	const keys: Set<string>[] = [];
	let last = "";
	for (const [token] of text.matchAll(JSON_TOKENS)) {
		if (token === "{") keys.push(new Set());
		else if (token === "}") keys.pop();
		else if (token === ":") {
			const seen = keys[keys.length - 1];
			if (!seen || seen.has(last))
				throw new Error("Invalid Cloud request object");
			seen.add(last);
		} else {
			last = JSON.parse(token);
			if (UNPAIRED_SURROGATE.test(last))
				throw new Error("Invalid Cloud request text");
		}
	}
	return parsed;
}

const opaque = z.string().min(1);
const count = z.int().nonnegative();
export const cloudSegment = opaque
	.regex(/^[A-Za-z0-9._~-]+$/)
	.refine((s) => s !== "." && s !== "..");
const offer = z.strictObject({ action: opaque, proof: opaque });
const identity = {
	schema: z.literal("requests_v1"),
	session_id: cloudSegment,
	generation: z.int().positive(),
	set_revision: opaque,
	trust_revision: opaque.nullable(),
	availability: z.enum(["live", "legacy", "sleeping", "unavailable"]),
};
const itemFields = {
	id: cloudSegment,
	kind: opaque,
	origin: opaque,
	revision: opaque,
	state: opaque,
	detail_complete: z.boolean(),
	actions: z.array(offer),
};
const knownItemSchema = z
	.strictObject({
		...itemFields,
		binding: opaque.optional(),
		reason: opaque.optional(),
		disclosure: z.record(z.string(), z.unknown()).optional(),
		gate: pendingRequestSchema.optional(),
		ask: pendingAskSchema.optional(),
		typed: z
			.strictObject({
				operation: opaque,
				descriptor: z.unknown().nonoptional(),
			})
			.optional(),
	})
	.refine((item) => {
		const { gate, ask, typed, kind } = item;
		if (Number(!!gate) + Number(!!ask) + Number(!!typed) > 1) return false;
		switch (kind) {
			case "ask":
				return !!ask && ask.status === item.state;
			case "blocking_ask":
				return gate?.kind === "ask";
			case "approval":
				return gate?.kind === "approval";
			case "typed":
				return !!typed;
			default:
				return true; // Unknown classes are visible, never actionable.
		}
	});
// Keep a stable, non-actionable row for unregistered variants without
// retaining their arbitrary descriptor or confusing them with a local gate.
const itemSchema = z.union([
	knownItemSchema,
	z
		.object({
			...itemFields,
			kind: opaque.refine(
				(kind) => !["approval", "ask", "blocking_ask", "typed"].includes(kind),
			),
			gate: z.never().optional(),
			ask: z.never().optional(),
			typed: z.never().optional(),
		})
		.transform(
			(item): z.infer<typeof knownItemSchema> => ({ ...item, actions: [] }),
		),
]);
export const requestSetSchema = z
	.strictObject({
		...identity,
		capabilities: z.array(opaque),
		complete: z.boolean(),
		next_cursor: opaque.optional(),
		total: count.nullable(),
		pending_count: count.nullable(),
		asks_open: count.nullable(),
		items: z.array(itemSchema),
	})
	.refine(
		(set) =>
			!(set.complete && set.next_cursor) &&
			new Set(set.items.map((i) => i.id)).size === set.items.length,
	);
export type RequestSet = z.infer<typeof requestSetSchema>;
export type RequestItem = RequestSet["items"][number];
export type RequestAction =
	| "deny"
	| "ask_answer"
	| "ask_respond"
	| "ask_revise"
	| "ask_decline"
	| "ask_dismiss";

// Tolerant reading is distinct from eligibility. Extra classification fields
// (notably a decision stamp, attachment, or a mirror) require a newer client.
const options = z
	.array(z.strictObject(askOptionSchema.shape))
	.refine(
		(values) =>
			values.every((v) => v.label.trim() !== "") &&
			new Set(values.map((v) => v.label)).size === values.length,
	);
const ordinaryGate = z.strictObject({
	...pendingRequestSchema.shape,
	options,
	approval_mode: z.string(),
	approval_provenance: z.string(),
	approval_global_mode: z.string(),
	taint_raised: z.boolean(),
	bridge_latched: z.boolean(),
	detail_review_required: z.boolean().optional(),
	// These are inherent gate policy, unlike an ordinary tool latched
	// by Team Bridge. Special/private gates have their own handlers.
	person_only: z.literal(false).optional(),
	plain_text_detail: z.literal(false).optional(),
	bridge_notice: z.string().optional(),
});
const ordinaryAsk = z.strictObject({
	...pendingAskSchema.shape,
	answers: z.never().optional(),
	draft_question_ids: z.tuple([]).optional(),
	browser_handoff: z.literal(false).optional(),
	attachments: z.tuple([]).optional(),
	human_required: z.literal(false).optional(),
	question_id: z.literal("").optional(),
	questions: z
		.array(
			z.strictObject({
				...askQuestionSchema.shape,
				options,
				header: z.string().optional(),
				human_required: z.literal(false).optional(),
				question_id: z.literal("").optional(),
				command: z.literal("").optional(),
				command_target: z.literal("").optional(),
				recommended_all: z.array(count).optional(),
			}),
		)
		.min(1),
});
const knownProofs = new Set([
	"none",
	"answer",
	"approve",
	"loosen",
	"decide",
	"location",
	"typed",
]);
export function availableActions(
	set: RequestSet,
	item: RequestItem,
): RequestAction[] {
	if (
		set.availability !== "live" ||
		!set.complete ||
		!set.capabilities.includes("read") ||
		!item.binding ||
		item.origin !== "self" ||
		item.id.startsWith("prv_") ||
		(!item.detail_complete && item.kind !== "approval") ||
		(item.reason &&
			![
				"detail_incomplete",
				"authority_unavailable",
				"requires_paired_device",
			].includes(item.reason)) ||
		item.actions.some((o) => !knownProofs.has(o.proof))
	)
		return [];
	// Never downgrade a signed offer, including a contradictory second entry.
	const offered = (action: RequestAction) =>
		set.capabilities.includes(action) &&
		item.actions.filter((o) => o.action === action).length === 1 &&
		item.actions.some((o) => o.action === action && o.proof === "none");
	const gate = item.gate;
	if (
		gate &&
		item.state === "pending" &&
		!gate.request_id.startsWith("prv_") &&
		// The queue owns a-<ask>.<index> mirrors. This namespace cannot
		// identify a blocking picker (asks/store.py:mirror_request_id).
		!gate.request_id.startsWith("a-") &&
		!gate.secret &&
		!gate.persist &&
		ordinaryGate.safeParse(gate).success &&
		gate.question_index >= 0 &&
		gate.question_index < gate.question_total &&
		(gate.recommended === null ||
			(gate.recommended >= 0 && gate.recommended < gate.options.length))
	) {
		if (
			item.kind === "approval" &&
			gate.options.length === 0 &&
			offered("deny")
		)
			return ["deny"];
		if (
			item.kind === "blocking_ask" &&
			!gate.bridge_latched &&
			!gate.person_only &&
			!gate.taint_raised &&
			offered("ask_answer")
		)
			return ["ask_answer"];
	}
	const ask = item.ask;
	if (
		item.kind !== "ask" ||
		!ask ||
		ask.ask_id.startsWith("prv_") ||
		(ask.session_id !== undefined && ask.session_id !== set.session_id) ||
		!ordinaryAsk.safeParse(ask).success ||
		ask.questions.some(
			(q) =>
				q.secret ||
				q.persist ||
				!q.question.trim() ||
				(q.recommended != null &&
					(q.recommended < 0 || q.recommended >= q.options.length)),
		) ||
		new Set(ask.questions.map((q) => q.id)).size !== ask.questions.length
	)
		return [];
	switch (ask.status) {
		case "open":
			return (["ask_respond", "ask_decline", "ask_dismiss"] as const).filter(
				offered,
			);
		case "timed_out":
			return offered("ask_dismiss") ? ["ask_dismiss"] : [];
		case "answered":
			return !ask.delivered && offered("ask_revise") ? ["ask_revise"] : [];
		default:
			return [];
	}
}

// Reject extensions here rather than discarding them: in particular a mixed
// text + image gesture must not silently become a text-only answer.
const decisionSchema = z.discriminatedUnion("action", [
	z.strictObject({ action: z.enum(["deny", "ask_decline"]) }),
	z.strictObject({
		action: z.literal("ask_dismiss"),
		reason: z.enum(["moot", "answered_in_chat"]).optional(),
	}),
	z.strictObject({ action: z.literal("ask_answer"), value: z.string() }),
	z.strictObject({
		action: z.enum(["ask_respond", "ask_revise"]),
		answers: z.record(z.string(), z.array(z.string())),
	}),
]);
export type CloudDecision = z.infer<typeof decisionSchema>;

/** Build from the reviewed row, not from a renderer-provided wire envelope. */
export function answerBody(
	set: RequestSet,
	item: RequestItem,
	decision: CloudDecision,
	attempt_id: string,
) {
	if (
		!decisionSchema.safeParse(decision).success ||
		!set.items.includes(item) ||
		!item.binding ||
		!availableActions(set, item).includes(decision.action)
	)
		return null;
	const { action } = decision;
	const common = {
		binding: item.binding,
		revision: item.revision,
		action,
		attempt_id,
	};
	switch (decision.action) {
		case "deny":
		case "ask_decline":
			return { ...common, input: {} };
		case "ask_dismiss": {
			const reason = decision.reason;
			if (item.state === "timed_out" && reason === undefined)
				return { ...common, input: {} };
			return item.state === "open" &&
				(reason === "moot" || reason === "answered_in_chat")
				? { ...common, input: { reason } }
				: null;
		}
		case "ask_answer": {
			const { gate } = item;
			const { value } = decision;
			if (
				!gate ||
				!value.trim() ||
				UNPAIRED_SURROGATE.test(value) ||
				(gate.options.length && !gate.options.some((o) => o.label === value))
			)
				return null;
			return {
				...common,
				input: { question_index: gate.question_index, value },
			};
		}
		case "ask_respond":
		case "ask_revise": {
			const { answers } = decision;
			if (
				!item.ask ||
				Object.keys(answers).length !== item.ask.questions.length ||
				!item.ask.questions.every((q) => {
					const selected = answers[q.id];
					return (
						Object.hasOwn(answers, q.id) &&
						Array.isArray(selected) &&
						(q.multi || selected.length <= 1) &&
						selected.every(
							(v) =>
								typeof v === "string" &&
								v.trim() !== "" &&
								!UNPAIRED_SURROGATE.test(v),
						) &&
						new Set(selected).size === selected.length
					);
				})
			)
				return null;
			return {
				...common,
				input: {
					answers: Object.fromEntries(
						item.ask.questions.map((q) => [q.id, [...(answers[q.id] ?? [])]]),
					),
				},
			};
		}
	}
}
const receiptSchema = z.strictObject({
	id: cloudSegment,
	attempt_id: z.uuidv4(),
	action: opaque,
	status: z.enum(["accepted", "settled"]),
	revision: opaque,
	state: opaque,
	delivered: z.boolean().optional(),
	answer_proof: z
		.strictObject({
			counted: z.literal(false),
			surface: z.literal("remote"),
			reason: opaque,
		})
		.optional(),
});
export type RequestReceipt = z.infer<typeof receiptSchema>;
export type Attempt = {
	id: string;
	action: RequestAction;
	attempt_id: string;
	revision: string;
};
const resultingStates: Record<RequestAction, readonly string[]> = {
	deny: ["denied"],
	ask_answer: ["answered"],
	ask_respond: ["answered"],
	ask_revise: ["answered"],
	ask_decline: ["declined"],
	ask_dismiss: ["dismissed"],
};
export function confirmedReceipt(
	value: unknown,
	attempt: Attempt,
	status?: number,
): RequestReceipt | null {
	const parsed = receiptSchema.safeParse(value);
	if (!parsed.success) return null;
	const r = parsed.data;
	if (
		r.id !== attempt.id ||
		r.attempt_id !== attempt.attempt_id ||
		r.action !== attempt.action ||
		(status !== undefined && status !== (r.status === "settled" ? 200 : 202))
	)
		return null;
	if (
		r.status === "settled" &&
		(r.revision === attempt.revision ||
			!resultingStates[attempt.action].includes(r.state))
	)
		return null;
	const queued = ["ask_respond", "ask_decline", "ask_revise"].includes(
		r.action,
	);
	if (
		queued
			? !r.answer_proof || r.delivered === undefined
			: r.answer_proof || r.delivered !== undefined
	)
		return null;
	return r;
}

const fullDetailSchema = z.strictObject({
	...identity,
	item: itemSchema,
	receipt: z.unknown().optional(),
});
// After a lost ACK the owner may no longer have a full row. Never let
// this exception relax list, stream, or plain detail/form validation.
const terminalDetailSchema = z
	.strictObject({
		...identity,
		item: z.strictObject({
			...itemFields,
			origin: z.literal("self"),
			detail_complete: z.literal(false),
			actions: z.tuple([]),
		}),
		receipt: receiptSchema,
	})
	.refine(
		({ item, receipt }) =>
			receipt.status === "settled" &&
			item.id === receipt.id &&
			item.revision === receipt.revision &&
			item.state === receipt.state &&
			Object.hasOwn(resultingStates, receipt.action) &&
			resultingStates[receipt.action as RequestAction].includes(item.state),
	);
export const requestDetailSchema = z.union([
	fullDetailSchema,
	terminalDetailSchema,
]);

/** The transport accepts no arbitrary path or op from an answer form. Its
 * request mode is bare JSON with no replay, including after a 401. */
export function cloudRequestApi(
	request: (
		method: string,
		path: string,
		options: {
			cloudRequest: true;
			currentOffer?: () => boolean;
			signal: AbortSignal;
			query?: Record<string, string | undefined>;
			body?: unknown;
		},
	) => Promise<{ result: unknown; status: number }>,
) {
	const path = (sid: string, id?: string) => {
		if (
			!cloudSegment.safeParse(sid).success ||
			(id !== undefined && !cloudSegment.safeParse(id).success)
		)
			throw new Error("Invalid Cloud request path");
		return `/sessions/${sid}/requests${id === undefined ? "" : `/${id}`}`;
	};
	return {
		async list(sid: string, signal: AbortSignal, cursor?: string) {
			const res = await request("GET", path(sid), {
				cloudRequest: true,
				signal,
				query: { cursor },
			});
			const page = requestSetSchema.safeParse(res.result);
			return res.status === 200 && page.success && page.data.session_id === sid
				? page.data
				: null;
		},
		async detail(
			sid: string,
			id: string,
			signal: AbortSignal,
			attempt_id?: string,
		) {
			const res = await request("GET", path(sid, id), {
				cloudRequest: true,
				signal,
				query: { attempt_id },
			});
			const detail = (
				attempt_id ? requestDetailSchema : fullDetailSchema
			).safeParse(res.result);
			if (
				res.status !== 200 ||
				!detail.success ||
				detail.data.session_id !== sid ||
				detail.data.item.id !== id
			)
				return null;
			const { item, receipt } = detail.data;
			if (attempt_id && receipt !== undefined) {
				// All first-slice actions are owner-only and uniquely determine their
				// class. A full current row can be newer than the matching receipt.
				const ack = receiptSchema.safeParse(receipt).data;
				if (
					!ack ||
					ack.attempt_id !== attempt_id ||
					ack.id !== id ||
					item.origin !== "self"
				)
					return null;
				const kind =
					ack.action === "deny"
						? "approval"
						: ack.action === "ask_answer"
							? "blocking_ask"
							: "ask";
				if (item.kind !== kind) return null;
			}
			return detail.data;
		},
		async answer(
			set: RequestSet,
			item: RequestItem,
			decision: CloudDecision,
			attempt_id: string,
			signal: AbortSignal,
			currentOffer: () => boolean,
		) {
			const body = answerBody(set, item, decision, attempt_id);
			if (!body || !z.uuidv4().safeParse(attempt_id).success)
				throw new Error("Invalid Cloud request decision");
			const res = await request(
				"POST",
				`${path(set.session_id, item.id)}/answer`,
				{ cloudRequest: true, signal, body, currentOffer },
			);
			return confirmedReceipt(
				res.result,
				{
					id: item.id,
					attempt_id,
					action: decision.action,
					revision: item.revision,
				},
				res.status,
			);
		},
	};
}
export type CloudRequestApi = ReturnType<typeof cloudRequestApi>;
