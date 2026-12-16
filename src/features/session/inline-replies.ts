import {
	createContext,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import type { View } from "react-native";
import { t } from "@/i18n";
import {
	type InlinePreferenceField as Field,
	type InlineReply,
	isInlineReply,
	type InlinePreferences as Preferences,
} from "./inline-ui-parts";
import { type DisplayTranscriptEntry, LIVE_INLINE_UI } from "./live-inline-ui";

// Registered only while an expanded card is mounted inside the virtual list.
export const ReplyAnchorContext = createContext<
	((key: string, node: View | null, title: string) => void) | null
>(null);

type TextField = Extract<Field, { kind: "text" }>;
type Values = ReadonlyMap<string, string | readonly string[]>;

/** Placements, not titles, identify cards. A refreshed copy of the same frame
 * keeps the reader's work; a revised question at the same offset never gets it. */
export const replyKey = (messageId: string, index: number, card: InlineReply) =>
	// Core sorts object keys on SSE but history can retain insertion order.
	// Canonicalize nested fields/items too, never the arrays (order is content).
	JSON.stringify([messageId, index, card], (_, value: unknown) => {
		if (!value || typeof value !== "object" || Array.isArray(value))
			return value;
		return Object.fromEntries(
			Object.keys(value)
				.sort()
				.map((key) => [key, (value as Record<string, unknown>)[key]]),
		);
	});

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
	| { kind: "restored" }
	| { kind: "prompt"; index: number; prompt: string }
);
type Draft = { text: string; path?: string };
type Progress = {
	values: Values;
	prompts: ReadonlyMap<number, Draft>;
	review?: Draft & { answers: string };
	literal?: Draft;
	origin?: { key: string; revision: object };
	fieldPath?: string;
	answered?: boolean;
};

type Book = {
	scope: string;
	initial: Progress;
	progress: ReadonlyMap<string, Progress>;
	stage?: Stage;
	collapsed?: ReadonlySet<string>;
	jump?: { key: string; id: string; nonce: number };
};

// Even a never-edited card needs a fresh revision on a new visit. An older
// command must not own an identical placement after an A → B → A switch.
const newBook = (scope: string): Book => ({
	scope,
	initial: { values: new Map(), prompts: new Map() },
	progress: new Map(),
});

export type ReplyEditor = {
	identity: Stage;
	/** Same open stage, but a later edit/choice no longer belongs to a pending send. */
	revision: object;
	title: string;
	placeholder?: string;
	draft: string;
	path?: string;
	edit: (text: string, path?: string) => void;
	review?: () => void;
	accepted: () => void;
};

function draftFor(
	stage: Stage,
	card: InlineReply | undefined,
	state: Progress,
): Draft {
	if (stage.kind === "restored") return state.literal ?? { text: "" };
	if (stage.kind === "prompt")
		return state.prompts.get(stage.index) ?? { text: stage.prompt };
	if (stage.kind === "field")
		return {
			text: String(answer(stage.field, state.values)),
			path: state.fieldPath,
		};
	const answers =
		card?.type === "preferences" ? formatAnswers(card, state.values) : "";
	const { review } = state;
	if (!review) return { text: answers, path: state.fieldPath };
	if (answers === review.answers) return review;
	// Only replace a still-verbatim generated block. Keep free writing (even a
	// complete rewrite) alongside updated answers, always deriving from the last
	// manual edit rather than accumulating a fresh block on every keystroke.
	const custom =
		review.answers &&
		(review.text === review.answers ||
			review.text.startsWith(`${review.answers}\n`))
			? review.text.slice(review.answers.length)
			: review.text;
	return {
		text:
			answers && custom && !custom.startsWith("\n")
				? `${answers}\n\n${custom}`
				: answers + custom,
		path: review.path ?? state.fieldPath,
	};
}

/** Own the edits above the virtualized rows. The same card can be reached
 * from the transcript or the dock; neither path dispatches a message. */
export function useInlineReplies(
	scope: string,
	entries: readonly DisplayTranscriptEntry[],
	blocked: boolean,
) {
	const cards = useMemo(() => replyCards(entries), [entries]);
	const [book, setBook] = useState(() => newBook(scope));
	const { initial } = book;
	// Reset synchronously: never lend one frame's draft to a replacement route,
	// or reopen over an Ask just because it was answered elsewhere.
	if (book.scope !== scope) setBook(newBook(scope));
	else if (
		book.stage &&
		(blocked || (book.stage.kind !== "restored" && !cards.has(book.stage.key)))
	)
		setBook({ ...book, stage: undefined });
	const stage = book.scope === scope && !blocked ? book.stage : undefined;
	const active = stage && cards.get(stage.key);
	const progress = (key: string) => book.progress.get(key) ?? initial;
	const pendingKeys = new Set<string>();
	for (const [key, { card }] of cards) {
		if (
			!progress(key).answered &&
			(card.type === "preferences" ||
				card.items.some((item) => item.prompt !== undefined))
		)
			pendingKeys.add(key);
	}
	// The literal replaces its unchanged card in the dock, not the other way
	// around: after dismissal or an Ask the recovered bytes must still reopen.
	for (const [key, state] of book.progress) {
		if (!state.literal || state.answered) continue;
		const { origin } = state;
		if (origin && progress(origin.key) === origin.revision)
			pendingKeys.delete(origin.key);
		pendingKeys.add(key);
	}
	const pending = [...pendingKeys];
	const restorableScope = useRef<Progress | null>(null);
	useLayoutEffect(() => {
		restorableScope.current = blocked ? null : initial;
		return () => {
			restorableScope.current = null;
		};
	}, [initial, blocked]);
	const restore = (
		commandId: string,
		text: string,
		path?: string,
		attempt?: ReplyEditor,
	) => {
		if (restorableScope.current !== initial || !commandId || !text.trim())
			return false;
		// The prefix cannot overlap a serialized [messageId, index, card]. Only
		// local command identity can restore; never match generated text to a row.
		setBook((current) => {
			if (current.initial !== initial) return current;
			let key = `literal:${commandId}`;
			let origin: Progress["origin"];
			if (attempt) {
				const { identity, revision } = attempt;
				if ((current.progress.get(identity.key) ?? initial) === revision) {
					// A second failed send from a literal already has a dock entry.
					if (identity.kind === "restored") key = identity.key;
					else if (cards.has(identity.key))
						origin = { key: identity.key, revision };
				}
			}
			const restored = current.progress.get(key) ?? {
				...initial,
				literal: { text, path },
				origin,
			};
			return {
				...current,
				jump: undefined,
				stage: { key, kind: "restored" },
				progress: new Map(current.progress).set(key, restored),
			};
		});
		return true;
	};
	const update = (
		key: string,
		change: (prior: Progress) => Progress,
		accepted = false,
	) => {
		setBook((current) => {
			if (current.initial !== initial) return current;
			const previous = current.progress.get(key) ?? initial;
			// An in-flight acknowledgement does not own subsequent edits, even
			// when the reader has retyped exactly the submitted text.
			if (accepted && previous !== progress(key)) return current;
			const next = change(previous);
			if (next === previous) return current;
			const updated = new Map(current.progress).set(key, next);
			// The card may also have been edited while its literal was parked.
			const { origin } = previous;
			if (accepted && origin) {
				const source = current.progress.get(origin.key) ?? initial;
				if (source === origin.revision)
					updated.set(origin.key, { ...source, answered: true });
			}
			return {
				...current,
				progress: updated,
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
		if (blocked || (!id && !progress(key).literal)) return;
		// Negative nonces distinguish these from Find's positive reveal requests.
		setBook((current) => {
			if (current.scope !== scope) return current;
			const collapsed = new Set(current.collapsed);
			collapsed.delete(key);
			return {
				...current,
				collapsed,
				stage: id ? current.stage : { key, kind: "restored" },
				jump: { key, id: id ?? "", nonce: (current.jump?.nonce ?? 0) - 1 },
			};
		});
	};
	const step = (by: 1 | -1) => {
		const at = book.jump ? pending.indexOf(book.jump.key) : -1;
		const next =
			pending[
				at < 0
					? pending.length - 1
					: (at + by + pending.length) % pending.length
			];
		if (next) jump(next);
	};
	const editorFor = (target: Stage, card?: InlineReply): ReplyEditor => {
		const key = target.key;
		const draft = draftFor(target, card, progress(key));
		return {
			identity: target,
			revision: progress(key),
			title:
				target.kind === "field"
					? target.field.label
					: (card?.title ?? t("mobile.inline_reply.edit_text")),
			placeholder:
				target.kind === "field" ? target.field.placeholder : undefined,
			draft: draft.text,
			path: draft.path,
			edit: (text, path) =>
				update(key, (prior) => {
					const current = draftFor(target, card, prior);
					const next = {
						text,
						path: text.trim() ? (path ?? current.path) : undefined,
					};
					if (text === current.text && next.path === current.path) return prior;
					if (target.kind === "restored")
						return { ...prior, literal: next, answered: false };
					if (target.kind === "prompt")
						return {
							...prior,
							prompts: new Map(prior.prompts).set(target.index, next),
							answered: false,
						};
					if (target.kind === "field")
						return {
							...prior,
							values: new Map(prior.values).set(target.field.id, text),
							fieldPath: next.path,
							answered: false,
						};
					const answers =
						card?.type === "preferences"
							? formatAnswers(card, prior.values)
							: "";
					return { ...prior, review: { ...next, answers }, answered: false };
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
		restore,
		step,
		jump,
		editor:
			stage && (active || stage.kind === "restored")
				? editorFor(stage, active?.card)
				: null,
		activeKey: active ? stage?.key : undefined,
		reveal:
			!blocked && book.jump && cards.has(book.jump.key) ? book.jump : null,
		count: pending.length,
		choose: (key: string, field: Field, option: string) =>
			update(key, (prior) => {
				const selected = answer(field, prior.values);
				if (selected === option) return prior;
				const value =
					typeof selected === "string"
						? option
						: selected.includes(option)
							? selected.filter((item) => item !== option)
							: [...selected, option];
				return {
					...prior,
					values: new Map(prior.values).set(field.id, value),
					answered: false,
				};
			}),
	};
}
export type InlineReplies = ReturnType<typeof useInlineReplies>;
