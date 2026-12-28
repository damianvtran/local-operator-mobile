import type { TranscriptEntry } from "@/contracts";
import { type AssistantPart, decodeInlineUi } from "./inline-ui-parts";

// Keep presentation metadata on the exact winning row, never at a bare id in
// a separate cache. Live replaces stale pages for shared rows and a late page
// cannot attach a widget to a live row that won the existing revision fence.
// A symbol also cannot be supplied as a key in a loose JSON transcript row.
export const LIVE_INLINE_UI = Symbol("live inline UI");
export type DisplayTranscriptEntry = TranscriptEntry & {
	[LIVE_INLINE_UI]?: readonly AssistantPart[];
};

// Match the relay's sidecar ceiling (session/runtime/inline_ui_egress.py).
// This cheap client check bounds decoding; it does not budget the legacy prose.
const SIDECAR_BUDGET = 48 * 1024;
const MIN_PLACEMENT_SIZE = '{"offset":0,"payload":{}}'.length;

function record(value: unknown): Record<string, unknown> | undefined {
	return value !== null && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;
}

function decodeMessage(value: unknown): readonly AssistantPart[] | undefined {
	const envelope = record(value);
	if (envelope?.version !== 1) return undefined;
	const { text, widgets } = envelope;
	if (
		typeof text !== "string" ||
		text.length > SIDECAR_BUDGET ||
		!Array.isArray(widgets) ||
		widgets.length === 0 ||
		widgets.length * MIN_PLACEMENT_SIZE > SIDECAR_BUDGET
	)
		return undefined;

	const parts: AssistantPart[] = [];
	let cursor = 0;
	let remaining = SIDECAR_BUDGET - text.length;
	for (const widget of widgets) {
		const placement = record(widget);
		const offset = placement?.offset;
		if (
			typeof offset !== "number" ||
			!Number.isInteger(offset) ||
			offset < cursor ||
			offset > text.length
		)
			return undefined;
		// Core places standalone blocks at the start of a Markdown line or
		// at EOF. Measure in UTF-16 code units into the envelope's exact text;
		// neither half of a CRLF nor the middle of a surrogate pair is a
		// line boundary. Cutting a line would change how Markdown parses it.
		if (offset !== 0 && offset !== text.length) {
			const before = text.charCodeAt(offset - 1);
			const after = text.charCodeAt(offset);
			if (before !== 10 && (before !== 13 || after === 10)) return undefined;
		}
		// A placement with `span` replaces its fallback Markdown (`F`) inside
		// `text`, so cursor advances past `end = offset + span`. Anything else
		// (negative, mid-line end, past EOF) fails closed to row.text, which still
		// carries `F` verbatim — the reader never loses the labels or links.
		const rawSpan = placement?.span;
		let span = 0;
		if (rawSpan !== undefined) {
			if (
				typeof rawSpan !== "number" ||
				!Number.isInteger(rawSpan) ||
				rawSpan < 0
			)
				return undefined;
			span = rawSpan;
			const end = offset + span;
			if (end > text.length) return undefined;
			if (end !== text.length) {
				const next = text[end];
				if (next !== "\n" && next !== "\r") return undefined;
			}
		}
		const payload = decodeInlineUi(placement?.payload);
		if (!payload) return undefined;
		remaining -= JSON.stringify({ offset, span, payload }).length;
		if (remaining < 0) return undefined;
		if (offset > cursor)
			parts.push({ kind: "markdown", text: text.slice(cursor, offset) });
		parts.push({ kind: "ui", value: payload });
		cursor = offset + span;
	}
	if (cursor < text.length)
		parts.push({ kind: "markdown", text: text.slice(cursor) });
	return parts;
}

/** Previously accepted parts by row id, for rows whose wire text is still the
 * same. A placement is a UTF-16 offset into that exact text, so any text edit
 * invalidates it; unchanged rows keep their last accepted overlay when a
 * frame or delta carries no new sidecar for them. */
type RetainedOverlay = {
	text: string;
	parts: readonly AssistantPart[];
};

function retainedOverlays(
	previous: readonly DisplayTranscriptEntry[] | undefined,
): Map<string, RetainedOverlay[]> | undefined {
	if (previous === undefined || previous.length === 0) return undefined;
	let index: Map<string, RetainedOverlay[]> | undefined;
	for (const row of previous) {
		const parts = row[LIVE_INLINE_UI];
		if (row.kind !== "assistant" || parts === undefined) continue;
		index ??= new Map();
		const retained = { text: row.text, parts };
		const bucket = index.get(row.id);
		if (bucket === undefined) index.set(row.id, [retained]);
		else bucket.push(retained);
	}
	return index;
}

function retainedParts(
	index: Map<string, RetainedOverlay[]> | undefined,
	row: TranscriptEntry,
): readonly AssistantPart[] | undefined {
	if (index === undefined) return undefined;
	const bucket = index.get(row.id);
	if (bucket === undefined) return undefined;
	const text = row.text;
	return bucket.find((entry) => entry.text === text)?.parts;
}

export function withInlineUi(
	wire: unknown,
	rows: TranscriptEntry[],
	previous?: readonly DisplayTranscriptEntry[],
): DisplayTranscriptEntry[] {
	// A repaint frame for a durable session may omit the whole `inline_ui` key
	// (and a projection_delta may `remove_meta: ["inline_ui"]`): absence is not
	// a removal signal. The wire's removals are an explicit per-row tombstone
	// (`messages[id] === null`) or a replacement envelope, and a presence we
	// cannot decode (another version, malformed messages) supersedes the old
	// overlay rather than leaving it behind.
	const omitted = wire === undefined || wire === null;
	let messages: Record<string, unknown> | undefined;
	if (!omitted) {
		const overlay = record(wire);
		if (overlay?.version !== 1) return rows;
		messages = record(overlay.messages);
		if (messages === undefined) return rows;
	}
	// Legacy sessions never had an overlay to retain: keep the old identity and
	// skip the ambiguity pass on every frame.
	if (omitted && (previous === undefined || previous.length === 0)) return rows;

	// The map addresses rows by id alone. If the wire repeats an assistant id,
	// there is no way to tell which occurrence this optional data belongs to.
	const seen = new Set<string>();
	const ambiguous = new Set<string>();
	for (const { id, kind } of rows) {
		if (kind !== "assistant") continue;
		if (seen.has(id)) ambiguous.add(id);
		seen.add(id);
	}
	// Built only when some row needs retention: a complete replacement envelope
	// never pays for the index on the frame hot path.
	let retained: Map<string, RetainedOverlay[]> | undefined;
	let indexed = false;
	const retainedFor = (row: TranscriptEntry) => {
		if (!indexed) {
			indexed = true;
			retained = retainedOverlays(previous);
		}
		return retainedParts(retained, row);
	};
	return rows.map((row) => {
		if (row.kind !== "assistant" || ambiguous.has(row.id)) return row;
		if (messages !== undefined && Object.hasOwn(messages, row.id)) {
			// An explicit null tombstone clears the row's overlay for good.
			if (messages[row.id] === null) return row;
			const parts = decodeMessage(messages[row.id]);
			return parts ? { ...row, [LIVE_INLINE_UI]: parts } : row;
		}
		const parts = retainedFor(row);
		return parts ? { ...row, [LIVE_INLINE_UI]: parts } : row;
	});
}
