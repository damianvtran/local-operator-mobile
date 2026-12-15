import { useCallback, useMemo, useRef, useState } from "react";
import type { TodoPhase, TranscriptEntry } from "@/contracts";
import { projectTurnTodos } from "@/features/session/inline-todos";
import { reuseMap, sameValue } from "@/features/session/row-identity";
import type { BarView, GroupView } from "@/features/session/turn-condensing";

export type InlinePlan = {
	owner: string;
	phases: TodoPhase[];
	live: boolean;
	running: boolean;
	open: boolean;
	reduceMotion: boolean;
	toggle: () => void;
	markResize: () => void;
};

/** The list owns disclosure state: virtualisation can unmount a bar, open work
 * can expose its member rows, and a new segment can take over mid-stream. None
 * of these should restart the wheel, open the audit log or lose a reader's tap. */
export function useInlineTodos({
	sessionId,
	entries,
	todos,
	gapIndex,
	hasHistoryStart,
	bars,
	groups,
	live,
	blocked,
	markResize,
	reduceMotion,
}: {
	sessionId: string;
	entries: readonly TranscriptEntry[];
	todos?: TodoPhase[];
	gapIndex: number;
	hasHistoryStart: boolean;
	bars: readonly BarView[];
	groups: readonly GroupView[];
	live: boolean;
	blocked: boolean;
	markResize: () => void;
	reduceMotion: boolean;
}) {
	const { plans, owner, lastUser } = useMemo(
		() =>
			projectTurnTodos(
				todos ? entries : [],
				todos ?? [],
				gapIndex,
				hasHistoryStart,
			),
		[entries, todos, gapIndex, hasHistoryStart],
	);
	const [expanded, setExpanded] = useState(() => ({
		sessionId,
		lastUser,
		keys: new Set<string>(),
	}));
	if (expanded.sessionId !== sessionId || expanded.lastUser !== lastUser) {
		setExpanded({ sessionId, lastUser, keys: new Set() });
	}
	const toggle = useCallback(
		(key: string) =>
			setExpanded((current) => {
				const keys = new Set(current.keys);
				if (keys.has(key)) keys.delete(key);
				else keys.add(key);
				return { ...current, keys };
			}),
		[],
	);
	// The relay reissues the entire transcript window on each token. As with
	// reuseRows, compare content inside this session before reusing a reference.
	const previous = useRef<{
		sessionId: string;
		receipts: ReadonlyMap<string, InlinePlan>;
		current?: InlinePlan;
	}>({ sessionId, receipts: new Map() });
	return useMemo(() => {
		const held =
			previous.current.sessionId === sessionId ? previous.current : undefined;
		const receipts = new Map<string, InlinePlan>();
		let current: InlinePlan | undefined;
		const hosts = new Map<string, string>();
		if (plans.length) {
			for (const bar of bars)
				for (const id of bar.hiddenIds) hosts.set(id, bar.barId);
			for (const group of groups)
				for (const id of group.hiddenIds)
					if (group.itemIds[0]) hosts.set(id, group.itemIds[0]);
		}
		for (const plan of plans) {
			const active = live && owner === plan.owner;
			const key = `${active ? "live" : "closed"}:${plan.owner}`;
			const host = hosts.get(plan.anchor) ?? plan.anchor;
			const old = active ? held?.current : held?.receipts.get(host);
			const value = {
				owner: plan.owner,
				phases: plan.phases,
				live: active,
				running: active && !blocked,
				open: expanded.keys.has(key),
				markResize,
				reduceMotion,
				toggle: old?.owner === plan.owner ? old.toggle : () => toggle(key),
			};
			const next = old && sameValue(old, value) ? old : value;
			if (active) current = next;
			else receipts.set(host, next);
		}
		previous.current = {
			sessionId,
			current,
			receipts: reuseMap(held?.receipts, receipts),
		};
		return previous.current;
	}, [
		sessionId,
		plans,
		bars,
		groups,
		live,
		owner,
		blocked,
		expanded,
		markResize,
		reduceMotion,
		toggle,
	]);
}
