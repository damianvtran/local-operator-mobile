/**
 * The session composer's `$skill` state: the per-session catalogue, the caret,
 * the one-shot selection after a pick, and the dismissal memory.
 *
 * It mirrors `team-bridge/mentions/use-mentions.ts` (PR #305), which solved the
 * same three problems on this platform:
 *
 *  - KEYBOARD STAYS UP. A pick writes the new text and hands the field a ONE-SHOT
 *    `selection`; nothing here ever blurs or focuses the input.
 *  - THE ONE-SHOT IS RELEASED on the next selection report, because a
 *    permanently controlled `selection` fights the IME's own cursor.
 *  - EVENT ORDER differs by platform (Android reports the text before the
 *    selection), so the caret is estimated from the edit (`editSkillDraft`).
 *
 * The catalogue is fetched ONCE per session, and only when the relay licenses
 * the `$` affordance for this conversation (`available`). ANY failure — a 404
 * `unknown_session`, a refusal, a dropped link — leaves the tray closed and says
 * nothing: the draft keeps working as plain prose, and a banner about a picker
 * the user never asked for would be worse than no picker (SKM-D5).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
	NativeSyntheticEvent,
	TextInputSelectionChangeEventData,
} from "react-native";
import type { SkillEntry, SlashCommand } from "@/contracts";
import type { RelayEndpoints } from "@/relay/endpoints";
import {
	dismissSkillDraft,
	editSkillDraft,
	initialSkillDraft,
	pickSkill,
	type SkillDraft,
	skillView,
	slashView,
	type TrayView,
} from "./skill-state";

/** Bounded per-client cache of per-session skill catalogues. Keyed on the
 *  `endpoints` object identity via `WeakMap` so route switches / client disposal
 *  discard prior computer catalogues automatically without cross-account leaks. */
const EMPTY_COMMANDS: readonly SlashCommand[] = [];

/**
 * The tray's one decision for a draft: a leading `/word` that names a held
 * command lists commands; anything else — including an unknown `/word` or a
 * path — falls through to the `$skill` list, so `/usr/bin notes $ux` still gets
 * its skill autocomplete. One caret, one list.
 */
const trayViewFor = (
	draft: SkillDraft,
	skills: readonly SkillEntry[],
	commands: readonly SlashCommand[],
	available: boolean,
): TrayView | null => {
	if (draft.text.startsWith("/")) {
		const slash = slashView(draft, commands, true);
		if (slash !== null) return slash;
	}
	return skillView(draft, skills, available);
};

const SKILLS_CACHE_MAX = 32;
const skillsCache = new WeakMap<object, Map<string, readonly SkillEntry[]>>();

function readCachedSkills(
	endpoints: object,
	sessionId: string,
): readonly SkillEntry[] | undefined {
	const bucket = skillsCache.get(endpoints);
	if (!bucket) return undefined;
	const hit = bucket.get(sessionId);
	if (hit !== undefined) {
		bucket.delete(sessionId);
		bucket.set(sessionId, hit);
	}
	return hit;
}

function writeCachedSkills(
	endpoints: object,
	sessionId: string,
	entries: readonly SkillEntry[],
): void {
	let bucket = skillsCache.get(endpoints);
	if (!bucket) {
		bucket = new Map();
		skillsCache.set(endpoints, bucket);
	}
	if (bucket.has(sessionId)) {
		bucket.delete(sessionId);
	} else if (bucket.size >= SKILLS_CACHE_MAX) {
		const oldest = bucket.keys().next().value;
		if (oldest !== undefined) bucket.delete(oldest);
	}
	bucket.set(sessionId, entries);
}

export function useSkills(input: {
	sessionId: string;
	/** `null` while there is no relay to ask. */
	endpoints: Pick<RelayEndpoints, "skills"> | null;
	/** The relay advertises `capabilities.skill_invocation` AND this is a LOCAL
	 *  conversation. Off, the tray never opens and nothing is fetched. */
	available: boolean;
	/** The composer's draft, as the screen holds it. */
	text: string;
	setText: (next: string) => void;
	/** The relay's slash-command catalogue (`runtime.commands`, already gated by
	 *  the control policy). A leading `/word` lists these in the same tray as
	 *  `$skill`; picking one writes `/name ` inline, like a `$` pick. */
	commands?: readonly SlashCommand[];
}) {
	const { sessionId, endpoints, available, text, setText } = input;
	const commands = input.commands ?? EMPTY_COMMANDS;
	const [skills, setSkills] = useState<readonly SkillEntry[]>(() =>
		available && endpoints !== null
			? (readCachedSkills(endpoints, sessionId) ?? [])
			: [],
	);
	/** Session id for which the reader has interacted with the composer (focus
	 *  or `$` input). Keeping the initial fetch lazy avoids firing `/api/skills`
	 *  on every read-only conversation open. */
	const [requestedFor, setRequestedFor] = useState<string | null>(null);
	const sessionIdRef = useRef(sessionId);
	sessionIdRef.current = sessionId;

	useEffect(() => {
		if (!available || endpoints === null) {
			setSkills([]);
			return;
		}
		const cached = readCachedSkills(endpoints, sessionId);
		if (cached !== undefined) {
			setSkills(cached);
			return;
		}
		/* Cleared BEFORE the fetch, so a reused instance (the same screen
		 * repointed at another session) never shows the previous session's rows. */
		setSkills([]);
		if (requestedFor !== sessionId) return;
		const controller = new AbortController();
		let cancelled = false;
		endpoints
			.skills(sessionId, { signal: controller.signal })
			.then((answer) => {
				if (cancelled || controller.signal.aborted) return;
				writeCachedSkills(endpoints, sessionId, answer.skills);
				setSkills(answer.skills);
			})
			.catch(() => {
				if (!cancelled && !controller.signal.aborted) setSkills([]);
			});
		return () => {
			cancelled = true;
			controller.abort();
		};
	}, [available, endpoints, sessionId, requestedFor]);

	const draft = useRef<SkillDraft>(initialSkillDraft(text));
	const [, rerender] = useState(0);
	const [selection, setSelection] = useState<number | null>(null);
	const focused = useRef(false);
	/* True from a row's press-in to its release. On the web build a row press
	 * moves focus, and the blur that follows must not close the tray before the
	 * press lands (native presses never blur the field). */
	const holding = useRef(false);
	/* The text changed under us — a restore, a dictation append, the clear after
	 * a send: nothing is armed and no caret is known until the user acts again. */
	if (draft.current.text !== text) {
		draft.current = initialSkillDraft(text);
		setSelection(null);
	}

	const onChangeText = useCallback(
		(next: string) => {
			if (next.includes("$")) setRequestedFor(sessionIdRef.current);
			draft.current = editSkillDraft(draft.current, next);
			setText(next);
			rerender((n) => n + 1);
		},
		[setText],
	);

	const onSelectionChange = useCallback(
		(event: NativeSyntheticEvent<TextInputSelectionChangeEventData>) => {
			const { start, end } = event.nativeEvent.selection;
			// The platform reported where the caret is: release the one-shot.
			setSelection(null);
			// A range is a selection, not a token being typed: closed.
			const caret = start === end ? end : null;
			if (caret === draft.current.caret) return;
			draft.current = {
				...draft.current,
				caret,
				armed: draft.current.armed || focused.current,
			};
			rerender((n) => n + 1);
		},
		[],
	);

	const onFocus = useCallback(() => {
		focused.current = true;
		setRequestedFor(sessionIdRef.current);
		// A tap into the field is an explicit gesture: it re-arms a dismissed tray.
		draft.current = { ...draft.current, armed: true, dismissed: null };
		rerender((n) => n + 1);
	}, []);

	const onBlur = useCallback(() => {
		focused.current = false;
		if (holding.current) return;
		draft.current = dismissSkillDraft(draft.current);
		rerender((n) => n + 1);
	}, []);

	/* Recomputed every render rather than memoised: the handlers mutate the ref
	 * and re-render, and a stale memo would show the previous caret's rows. A
	 * leading `/` picks the command list when it names one; otherwise the `$skill`
	 * list still gets its turn (`/usr/bin notes $ux` is prose with a skill token
	 * in it), so no sigil swallows the other's autocomplete. */
	const live: TrayView | null = trayViewFor(
		draft.current,
		skills,
		commands,
		available,
	);

	const pick = useCallback(
		(name: string) => {
			holding.current = false;
			const current: TrayView | null = trayViewFor(
				draft.current,
				skills,
				commands,
				available,
			);
			if (current === null) return;
			const result = pickSkill(draft.current, current, name);
			draft.current = {
				text: result.text,
				caret: result.caret,
				armed: result.armed,
				dismissed: null,
			};
			setSelection(result.selection);
			setText(result.text);
			rerender((n) => n + 1);
		},
		[available, setText, skills, commands],
	);

	const selectionProp = useMemo(
		() =>
			selection === null ? undefined : { start: selection, end: selection },
		[selection],
	);

	return {
		/** Which catalogue the open tray shows (`null` when closed). */
		kind: live?.kind ?? null,
		/** The tray's rows; empty means closed. */
		rows: live?.rows ?? [],
		pick,
		onChangeText,
		onSelectionChange,
		/** Pass to the field: a one-shot caret placement, else undefined. */
		selection: selectionProp,
		onFocus,
		onBlur,
		hold: () => {
			holding.current = true;
		},
		release: () => {
			holding.current = false;
		},
	};
}
