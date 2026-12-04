/**
 * What became of a typed `/`, readable from a release build.
 *
 * **Why (#433).** On TestFlight 1765 a `/` typed into an empty field did not
 * open the sheet, and no lane here runs iOS. The opening check
 * (`useSlashPicker`) refuses silently by design — a refused open must leave the
 * composer unobstructed — so a release build gave nothing to tell which of its
 * conditions failed, and a `__DEV__` log never reaches TestFlight. Each picker
 * decision therefore lands in a bounded in-memory trail that Settings → Copy
 * diagnostics includes, as the attach handoff does (`attachHandoffDiagnostics`):
 * a refused open names the failing check, an accepted one records `opened`,
 * and the native Modal's `onShow` records `shown`. Refusals alone left an empty
 * trail ambiguous between "`edit` never armed" and "opened, but the sheet never
 * presented" (covered, closed at render, or a failed iOS presentation — review
 * round 2, M3); `opened` without `shown` names the second.
 *
 * **What it carries.** A timestamp, the session kind and a fixed word — never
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

/** One picker decision: a refusal, an accepted open, or its presentation. */
export type SlashPickerEntry = SlashRefusal | "opened" | "shown";

/** The newest decisions only: the report is "what happened just now", and a
 *  reader copies right after the failed `/`. Eight, not five: a successful
 *  open costs two entries, and two of them must not push out the refusal
 *  before them. */
const TRAIL_LIMIT = 8;
const trail: string[] = [];

/** The newest picker decisions as one line for Copy diagnostics, or `null`. */
export const slashPickerDiagnostics = (): string | null =>
	trail.length === 0 ? null : trail.join(", ");

/* Release builds keep the bounded trail; dev builds also log it. */
export const recordSlashPicker = (
	entry: SlashPickerEntry,
	kind: SlashSessionKind,
	at = Date.now(),
) => {
	trail.push(`${new Date(at).toISOString()} ${kind} ${entry}`);
	if (trail.length > TRAIL_LIMIT) trail.splice(0, trail.length - TRAIL_LIMIT);
	if (typeof __DEV__ !== "undefined" && __DEV__)
		console.info("[slash-picker]", kind, entry);
};
