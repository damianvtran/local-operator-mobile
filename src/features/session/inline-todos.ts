import type { TodoItem, TodoPhase, TranscriptEntry } from "@/contracts";
import { IMPLICIT_PHASE as IMPLICIT } from "./projection";

// Keep replay semantics aligned with the relay web client’s lib/inline-todos.ts.
const MUTATIONS = new Set(["init", "add", "start", "done", "block", "drop"]);
type Args = Record<string, unknown>;
// Only core can disambiguate a producer-bound duplicate (TODO_BLOCK_REF).
const BLOCK_REF = /^\[(?:wake|monitor|ask):[A-Za-z0-9_-]+\](?:\s|$)/;
// Transcript order is local evidence, never a field written to the relay store.
type ProjectedItem = TodoItem & { resolvedAt?: number };
type ProjectedPhase = Omit<TodoPhase, "items"> & { items: ProjectedItem[] };

// The argument bag can itself be JSON. Relay also keeps array-valued fields
// as individually capped JSON strings. Never parse repr or localized output.
function decode(value: unknown): unknown {
	if (typeof value !== "string") return value;
	try {
		return JSON.parse(value);
	} catch {
		return null;
	}
}

function titles(value: unknown): string[] | null {
	const array = decode(value);
	// Core matches verbatim. An explicit [] is also distinct from a capped list.
	return Array.isArray(array) && array.every((text) => typeof text === "string")
		? array
		: null;
}

const pending = (text: string): TodoItem => ({
	text,
	status: "pending",
	reason: "",
});

/** Replay only complete, successful operations. A missing head or a capped
 * list is not evidence that a phase was empty or that the whole phase closed. */
function replay(
	previous: ProjectedPhase[] | null,
	op: string,
	args: Args,
	index: number,
): ProjectedPhase[] | null {
	const items = titles(args.items);
	if (op === "init") {
		const phases = decode(args.phases);
		if (!Array.isArray(phases) || !phases.length) {
			return items?.length && (args.phases == null || Array.isArray(phases))
				? [{ name: IMPLICIT, items: items.map(pending) }]
				: null;
		}
		const groups: TodoPhase[] = [];
		for (const group of phases) {
			const texts = titles(group?.items);
			if (typeof group?.phase !== "string" || !texts) return null;
			groups.push({ name: group.phase, items: texts.map(pending) });
		}
		return groups.some((group) => group.items.length) ? groups : null;
	}
	if (!previous) return null;
	const name = typeof args.phase === "string" ? args.phase : "";
	const named = previous.find((group) => group.name === (name || IMPLICIT));
	if (op === "add") {
		if (!items?.length) return null;
		const group = named ?? { name: name || IMPLICIT, items: [] };
		if (!named) previous.push(group);
		const open = new Set(
			group.items.filter((t) => t.status === "pending").map((t) => t.text),
		);
		for (const text of items) {
			if (!open.has(text)) group.items.push(pending(text));
			open.add(text);
		}
		return previous;
	}
	const all = previous.flatMap((group) => group.items);
	const matched = new Set<ProjectedItem>();
	if (op === "start") {
		if (
			!items?.length ||
			new Set(items).size !== items.length ||
			items.some((text) => !text.trim())
		)
			return null;
		const scope = name
			? previous
					.filter((group) => group.name === name)
					.flatMap((group) => group.items)
			: all;
		for (const text of items) {
			const matches = scope.filter(
				(t) => t.status === "pending" && t.text === text,
			);
			if (matches.length !== 1 || !matches[0]) return null;
			matched.add(matches[0]);
		}
		// A phase limits matching, not replacement: selection is session-wide.
		for (const item of all) {
			if (matched.has(item)) item.active = true;
			else delete item.active;
		}
		return previous;
	}
	const status =
		op === "drop" ? "dropped" : op === "block" ? "blocked" : "done";
	const reason =
		status === "blocked" && typeof args.reason === "string"
			? args.reason.trim()
			: "";
	if (status === "blocked" && !reason) return null;
	if (!items?.length) {
		if (!name || !named || (args.items != null && !items)) return null;
		for (const item of named.items) {
			if (item.status === "pending" || item.status === "blocked")
				matched.add(item);
		}
	} else {
		// Core matches a batch before applying it. Ambiguous scoped blockers
		// need private binding information that never belongs in a transcript.
		for (const text of items) {
			const matches = all.filter((t) => t.text === text);
			if (!matches[0] || (matches.length > 1 && BLOCK_REF.test(reason)))
				return null;
			matched.add(matches.find((t) => t.status !== status) ?? matches[0]);
		}
	}
	for (const item of matched) {
		// Retrying a successful close isn't a new completion.
		if (status === "blocked") delete item.resolvedAt;
		else if (item.status !== status) item.resolvedAt = index;
		item.status = status;
		delete item.active;
		item.reason = reason;
	}
	return previous;
}

export type TurnPlan = {
	owner: string;
	anchor: string;
	phases: ProjectedPhase[];
};

/** Only the most recent writer can use session.todos. When replay is possible
 * verify the ENTIRE ordered shape before preferring that snapshot: an init can
 * reach the store before its tool settles, even with some titles in common. */
function samePlan(a: TodoPhase[], b: TodoPhase[]) {
	return (
		a.length === b.length &&
		a.every(
			(phase, i) =>
				phase.name === b[i]?.name &&
				phase.items.length === b[i]?.items.length &&
				phase.items.every((item, j) => item.text === b[i]?.items[j]?.text),
		)
	);
}

function liveSnapshot(replayed: ProjectedPhase[] | null, wire: TodoPhase[]) {
	if (!replayed) return wire;
	if (!samePlan(replayed, wire)) return replayed;
	// A matching store owns live status and focus. Carry over only proven
	// completions, by position (titles can repeat), without mutating the store.
	return wire.map((phase, i) => ({
		...phase,
		items: phase.items.map((item, j) => {
			const row = replayed[i]?.items[j];
			return row?.resolvedAt !== undefined && row.status === item.status
				? { ...item, resolvedAt: row.resolvedAt }
				: item;
		}),
	}));
}

export function projectTurnTodos(
	entries: readonly TranscriptEntry[],
	wire: TodoPhase[],
	gapIndex = -1,
	hasHistoryStart = false,
) {
	type Writer = {
		owner: string;
		anchor: string;
		phases: ProjectedPhase[] | null;
	};
	let owner: string | null = null;
	let lastUser: string | null = null;
	// [] is a known empty store (core accepts add before init); null is unknown.
	let phases: ProjectedPhase[] | null = hasHistoryStart ? [] : null;
	let current: Writer | undefined;
	let latest: Writer | undefined;
	const writers: Writer[] = [];
	for (const [index, entry] of entries.entries()) {
		// Reconnect holes break both ownership and replay. No stale opener
		// above the gap may inherit the new session snapshot.
		if (index === gapIndex) {
			owner = null;
			current = undefined;
			latest = undefined;
			phases = null;
		}
		if (entry.kind === "user" || entry.kind === "steer") {
			lastUser = entry.id;
			owner = entry.kind === "user" ? lastUser : null;
			// The store can advance before the next receipt. Only a successful
			// mutation in this turn can claim it, not even a same-shaped old plan.
			current = undefined;
			latest = undefined;
			continue;
		}
		if (
			("terminal" in entry && entry.terminal === true) ||
			entry.invocation_start
		) {
			owner = null;
			current = undefined;
			if (entry.invocation_start) latest = undefined;
		}
		if (entry.kind !== "tool") continue;
		if (current) current.anchor = entry.id;
		if (entry.tool_name !== "todo" || entry.details?.user_run) continue;
		const args = (
			"__fault" in entry.details && entry.details.__fault
				? null
				: decode(entry.details.args)
		) as Args | null;
		const op = args?.op;
		if (op === "view") continue;
		if (!args || typeof op !== "string" || !MUTATIONS.has(op)) {
			// A stripped successful call could be an init. In particular, a later
			// add can no longer claim to have started from an empty store.
			if (entry.tool_state === "done" && !entry.error) {
				phases = null;
				if (current) current.phases = null;
			}
			continue;
		}
		if (entry.tool_state !== "done" || entry.error) {
			// Failed partial batches can have changed a subset. Only the store
			// can describe it; do not turn an error into a new writer.
			if (
				(entry.tool_state === "failed" || entry.error) &&
				["block", "done", "drop"].includes(op)
			) {
				phases = null;
				if (current) current.phases = null;
			}
			continue;
		}
		if (!owner) {
			latest = undefined;
			phases = null;
			continue;
		}
		if (!current && phases && op !== "init") {
			// Copy at the turn boundary only, never per receipt or on the wire.
			phases = phases.map((group) => ({
				...group,
				items: group.items.map((item) => ({ ...item })),
			}));
		}
		phases = replay(phases, op, args, index);
		if (!current) {
			current = { owner, anchor: entry.id, phases };
			writers.push(current);
		} else current.phases = phases;
		latest = current;
	}
	const plans: TurnPlan[] = [];
	for (const writer of writers) {
		const snapshot =
			writer === latest && wire.length && gapIndex !== entries.length
				? liveSnapshot(writer.phases, wire)
				: writer.phases;
		if (snapshot?.some((group) => group.items.length))
			plans.push({ ...writer, phases: snapshot });
	}
	return { plans, owner, lastUser };
}

const PREVIEW_ROWS = 6;

export function todoPreview(phases: ProjectedPhase[], live: boolean) {
	const all = phases.flatMap((group) => group.items);
	const open = all.filter((t) => t.status === "pending");
	const focus = new Set(open.filter((t) => t.active === true));
	if (live && !focus.size && open[0]) focus.add(open[0]);
	// Cap only the collapsed selection, never the wheels in the expanded list.
	// Reserve a blocker slot even when parallel work fills the preview.
	const blockers = all.filter((t) => t.status === "blocked");
	const keep = new Set(
		[...focus].slice(0, PREVIEW_ROWS - (blockers.length ? 1 : 0)),
	);
	const closed = all
		.filter((t) => t.status === "done" || t.status === "dropped")
		.reverse();
	// Same-operation ties and snapshots without a full chronology fall back
	// to reverse plan order. The panel still renders selected rows in place.
	if (closed.every((item) => item.resolvedAt !== undefined))
		closed.sort((a, b) => (b.resolvedAt ?? 0) - (a.resolvedAt ?? 0));
	for (const item of [...blockers, ...closed.slice(0, 2), ...open, ...closed]) {
		if (keep.size >= PREVIEW_ROWS) break;
		keep.add(item);
	}
	return {
		focus,
		keep,
		hidden: all.length - keep.size,
		closed: closed.length,
		total: all.length,
	};
}
