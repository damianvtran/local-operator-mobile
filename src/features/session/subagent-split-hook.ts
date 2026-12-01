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
