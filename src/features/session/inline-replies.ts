import { useMemo, useState } from "react";
import {
	type InlinePreferenceField as Field,
	type InlineReply,
	isInlineReply,
	type InlinePreferences as Preferences,
} from "./inline-ui-parts";
import { type DisplayTranscriptEntry, LIVE_INLINE_UI } from "./live-inline-ui";

type TextField = Extract<Field, { kind: "text" }>;
type Values = ReadonlyMap<string, string | readonly string[]>;

/** Placements, not titles, identify cards. A refreshed copy of the same frame
 * keeps the reader's work; a revised question at the same offset never gets it. */
export const replyKey = (messageId: string, index: number, card: InlineReply) =>
	JSON.stringify([messageId, index, card]);

export function replyCards(entries: readonly DisplayTranscriptEntry[]) {
	const cards = new Map<string, { messageId: string; card: InlineReply }>();
	for (const entry of entries) {
		if (
			entry.kind !== "assistant" ||
			!entry.final ||
			entry.text_complete === false
		)
			continue;
		entry[LIVE_INLINE_UI]?.forEach((part, index) => {
			if (part.kind !== "ui" || !isInlineReply(part.value)) return;
			cards.set(replyKey(entry.id, index, part.value), {
				messageId: entry.id,
				card: part.value,
			});
		});
	}
	return cards;
}

export const answer = (field: Field, values: Values) =>
	values.get(field.id) ?? field.default ?? (field.kind === "multi" ? [] : "");

/** Same model-facing prose as desktop, never a command or an ask response. */
export function formatAnswers(card: Preferences, values: Values) {
	const lines: string[] = [];
	for (const field of card.fields) {
		const value = answer(field, values);
		const text =
			typeof value === "string"
				? value.trim()
				: value.map((v) => v.trim()).join(", ");
		if (text) lines.push(`- ${field.label}: ${text}`);
	}
	return lines.length ? `${card.title}:\n${lines.join("\n")}` : "";
}

// Only screen-local presentation state. Credentials, envelope storage and the
// ordinary (possibly provisional) draft remain entirely useComposer's concern.
type Stage = { key: string } & (
	| { kind: "field"; field: TextField }
	| { kind: "review" }
	| { kind: "prompt"; index: number; prompt: string }
);
type Draft = { text: string; path?: string };
type Progress = {
	values: Values;
	prompts: ReadonlyMap<number, Draft>;
	review?: Draft;
	fieldPath?: string;
	answered?: boolean;
};
const initial: Progress = { values: new Map(), prompts: new Map() };

type Book = {
	scope: string;
	progress: ReadonlyMap<string, Progress>;
	stage?: Stage;
	collapsed?: ReadonlySet<string>;
	jump?: { key: string; id: string; nonce: number };
};

export type ReplyEditor = {
	identity: object;
	title: string;
	placeholder?: string;
	draft: string;
	path?: string;
	edit: (text: string, path?: string) => void;
	review?: () => void;
	accepted: () => void;
};

function draftFor(stage: Stage, card: InlineReply, state: Progress): Draft {
	if (stage.kind === "prompt")
		return state.prompts.get(stage.index) ?? { text: stage.prompt };
	if (stage.kind === "field")
		return {
			text: String(answer(stage.field, state.values)),
			path: state.fieldPath,
		};
	return (
		state.review ?? {
			text:
				card.type === "preferences" ? formatAnswers(card, state.values) : "",
			path: state.fieldPath,
		}
	);
}

/** Own the edits above the virtualized rows. The same card can be reached
 * from the transcript or the dock; neither path dispatches a message. */
export function useInlineReplies(
	scope: string,
	entries: readonly DisplayTranscriptEntry[],
	blocked: boolean,
) {
	const cards = useMemo(() => replyCards(entries), [entries]);
	const [book, setBook] = useState<Book>({ scope, progress: new Map() });
	// Reset synchronously: never lend one frame's draft to a replacement route,
	// or reopen over an Ask just because it was answered elsewhere.
	if (book.scope !== scope) setBook({ scope, progress: new Map() });
	else if (book.stage && (blocked || !cards.has(book.stage.key)))
		setBook({ ...book, stage: undefined });
	const stage = book.scope === scope && !blocked ? book.stage : undefined;
	const active = stage && cards.get(stage.key);
	const progress = (key: string) => book.progress.get(key) ?? initial;
	const pending = [...cards].filter(
		([key, { card }]) =>
			!progress(key).answered &&
			(card.type === "preferences" ||
				card.items.some((item) => item.prompt !== undefined)),
	);
	const update = (
		key: string,
		change: (prior: Progress) => Progress,
		accepted = false,
	) => {
		setBook((current) => {
			if (current.scope !== scope) return current;
			const previous = current.progress.get(key) ?? initial;
			// An in-flight acknowledgement does not own subsequent edits, even
			// when the reader has retyped exactly the submitted text.
			if (accepted && previous !== progress(key)) return current;
			return {
				...current,
				progress: new Map(current.progress).set(key, change(previous)),
				stage: accepted && current.stage === stage ? undefined : current.stage,
			};
		});
	};
	const open = (next?: Stage) => {
		if (next && (blocked || !cards.has(next.key))) return;
		setBook((current) =>
			current.scope === scope ? { ...current, stage: next } : current,
		);
	};
	const toggle = (key: string) => {
		setBook((current) => {
			if (current.scope !== scope) return current;
			const collapsed = new Set(current.collapsed);
			if (!collapsed.delete(key)) collapsed.add(key);
			return {
				...current,
				collapsed,
				stage: current.stage?.key === key ? undefined : current.stage,
			};
		});
	};
	const jump = (key: string) => {
		const id = cards.get(key)?.messageId;
		if (!id) return;
		// Negative nonces distinguish these from Find's positive reveal requests.
		setBook((current) => {
			if (current.scope !== scope) return current;
			const collapsed = new Set(current.collapsed);
			collapsed.delete(key);
			return {
				...current,
				collapsed,
				jump: { key, id, nonce: (current.jump?.nonce ?? 0) - 1 },
			};
		});
	};
	const step = (by: 1 | -1) => {
		const at = pending.findIndex(([key]) => key === book.jump?.key);
		const next =
			pending[
				at < 0
					? pending.length - 1
					: (at + by + pending.length) % pending.length
			];
		if (next) jump(next[0]);
	};
	const editorFor = (target: Stage, card: InlineReply): ReplyEditor => {
		const key = target.key;
		const draft = draftFor(target, card, progress(key));
		return {
			identity: target,
			title: target.kind === "field" ? target.field.label : card.title,
			placeholder:
				target.kind === "field" ? target.field.placeholder : undefined,
			draft: draft.text,
			path: draft.path,
			edit: (text, path) =>
				update(key, (prior) => {
					const next = {
						text,
						path: text.trim() ? (path ?? draft.path) : undefined,
					};
					if (target.kind === "prompt")
						return {
							...prior,
							prompts: new Map(prior.prompts).set(target.index, next),
						};
					if (target.kind === "field")
						return {
							...prior,
							values: new Map(prior.values).set(target.field.id, text),
							fieldPath: next.path,
							review: undefined,
						};
					return { ...prior, review: next };
				}),
			review:
				target.kind === "field"
					? () => open({ key, kind: "review" })
					: undefined,
			accepted: () =>
				update(key, (prior) => ({ ...prior, answered: true }), true),
		};
	};
	return {
		cards,
		collapsed: book.collapsed,
		toggle,
		blocked,
		progress,
		open,
		step,
		jump,
		editor: stage && active ? editorFor(stage, active.card) : null,
		activeKey: stage?.key,
		reveal: book.jump && cards.has(book.jump.key) ? book.jump : null,
		count: pending.length,
		choose: (key: string, field: Field, option: string) =>
			update(key, (prior) => {
				const selected = answer(field, prior.values);
				const value =
					typeof selected === "string"
						? option
						: selected.includes(option)
							? selected.filter((item) => item !== option)
							: [...selected, option];
				return {
					...prior,
					values: new Map(prior.values).set(field.id, value),
					review: undefined,
					answered: false,
				};
			}),
	};
}
export type InlineReplies = ReturnType<typeof useInlineReplies>;
