/**
 * Why a typed `/` did not open Commands, readable from a release build.
 *
 * **Why (#433).** On TestFlight 1765 a `/` typed into an empty field did not
 * open the sheet, and no lane here runs iOS. The opening check
 * (`useSlashPicker`) refuses silently by design — a refused open must leave the
 * composer unobstructed — so a release build gave nothing to tell which of its
 * conditions failed, and a `__DEV__` log never reaches TestFlight. Each refused
 * open therefore records the failing check in a bounded in-memory trail that
 * Settings → Copy diagnostics includes, as the attach handoff does
 * (`attachHandoffDiagnostics`).
 *
 * **What it carries.** A timestamp, the session kind and a check name — never
 * the draft, the command or a session id: the text leaves the app through the
 * clipboard. A plain module (no `react-native` import) so it is testable in
 * Node and the settings screen can read it without the hook.
 */

/** The conversation the refused `/` was typed in. `ended` is a local chat whose
 *  runtime exited (the header's Ended dot); `remote` is another device's. */
export type SlashSessionKind = "live" | "ended" | "remote";

/** The opening check that refused, in the order `useSlashPicker` reads them.
 *  The `app-state` reason carries the keystroke-time `AppState.currentState`,
 *  joined by a hyphen: Copy diagnostics redacts a `word:value` pair as a
 *  header value (`diagnostics-text.ts`). */
export type SlashRefusal =
	| "screen-unfocused"
	| "app-not-foreground"
	| "slash-not-allowed"
	| "draft-unread"
	| "navigation-unfocused"
	| `app-state-${string}`;

/** The newest refusals only: the report is "what happened just now", and a
 *  reader copies right after the failed `/`. */
const TRAIL_LIMIT = 5;
const trail: string[] = [];

/** The newest refused opens as one line for Copy diagnostics, or `null`. */
export const slashPickerDiagnostics = (): string | null =>
	trail.length === 0 ? null : trail.join(", ");

/* Release builds keep the bounded trail; dev builds also log it. */
export const recordSlashRefusal = (
	reason: SlashRefusal,
	kind: SlashSessionKind,
	at = Date.now(),
) => {
	trail.push(`${new Date(at).toISOString()} ${kind} ${reason}`);
	if (trail.length > TRAIL_LIMIT) trail.splice(0, trail.length - TRAIL_LIMIT);
	if (typeof __DEV__ !== "undefined" && __DEV__)
		console.info("[slash-picker] not opened:", kind, reason);
};
