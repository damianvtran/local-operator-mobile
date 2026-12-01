import { Platform } from "react-native";

/**
 * The capture hook for the tablet's two-pane session (`docs/SUBAGENT_COMPOSER.md`
 * §6): `lo-subagent=<job id>` on a harness page's query string opens that child
 * beside the conversation on first paint, the way a tap would. A selected child
 * is screen STATE, not a route, so no URL can produce it otherwise — the same
 * reason `lo-scroll` and `lo-expand` exist (`scroll-hook.ts`,
 * `transcript-list.tsx`). Web only and read once; inert on a phone, where the
 * split never renders, and on every page that does not carry it.
 */
export function splitChildFromHook(): string | null {
	if (Platform.OS !== "web") return null;
	if (typeof location === "undefined") return null;
	return splitChildFromValue(
		new URLSearchParams(location.search).get("lo-subagent"),
	);
}

/** The job id a `lo-subagent` value names, or `null` for absent or blank. */
export function splitChildFromValue(value: string | null): string | null {
	if (value === null) return null;
	const trimmed = value.trim();
	return trimmed === "" ? null : trimmed;
}

/**
 * Where a tap on a subagent row goes (`docs/SUBAGENT_COMPOSER.md` §6): beside
 * the conversation when the layout has room for two panes, else the phone's
 * pushed route. The decision is `layout.split` ALONE — never the width or the
 * device kind re-derived here — so the roster, the transcript's hub chip and
 * the child page's own nested rows all fork the same way. Pure, so the fork has
 * a unit test (PR #417 agent review round 1, m3) rather than only the frames.
 */
export type OpenAgentTarget =
	| { kind: "split"; jobId: string }
	| { kind: "push"; href: string };

export function openAgentTarget(
	split: boolean,
	sessionId: string,
	jobId: string,
): OpenAgentTarget {
	return split
		? { kind: "split", jobId }
		: { kind: "push", href: `/session/${sessionId}/agent/${jobId}` };
}
