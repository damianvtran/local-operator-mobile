/**
 * Slash commands: the trigger, the catalogue check, and the argument hint.
 *
 * 1. **The trigger is a leading `/` on a single line.** `slashQuery` returns
 *    `null` for anything else. A `/` in the middle of a sentence is prose, and
 *    a multi-line draft is never a command.
 * 2. **A leading `/word` is a command only when the held catalogue names it**
 *    (or an alias). Everything else — a lone `/language`, a path, a headline — is
 *    ordinary prose and sends as a prompt. Before the catalogue loads, nothing is
 *    recognised and the draft is never held back on a guess.
 * 3. **Filtering the tray is a case-insensitive prefix** of the name or alias,
 *    matching `$skill`; the sheet's ranked subsequence search is gone with the
 *    Commands sheet.
 *
 * No React, no React Native.
 */

import type { SlashCommand } from "@/contracts";

/**
 * The token after a leading `/`, lower-cased, or `null` when the draft is not a
 * slash draft.
 *
 * Only the first word is the filter: `/rename my session` filters on `rename`
 * and the rest is the argument, which is why the space is a boundary rather than
 * part of the query.
 */
export const slashQuery = (text: string): string | null => {
	if (!text.startsWith("/")) return null;
	if (text.includes("\n")) return null;
	const space = text.indexOf(" ");
	return (space === -1 ? text.slice(1) : text.slice(1, space)).toLowerCase();
};

/**
 * The visible argument hint, or `null`.
 *
 * `…` for a command that requires one, echoing the web client: it is the one
 * mark that tells the reader a tap on this row still leaves the command waiting
 * for text. An OPTIONAL argument gets no mark — most of the catalogue takes one,
 * so marking them all is noise.
 */
export const argumentHint = (command: SlashCommand): string | null =>
	command.arguments === "required" ? "…" : null;

/**
 * Parse a draft into the routed op's two fields, or `null` when this is not a
 * slash draft at all (no catalogue check here — see `parseKnownSlashDraft`).
 *
 * The caller must ALSO check for attachments before routing here: a `/foo` caption
 * with an image is a prompt with a slash in it, not a command (the web client's
 * rule), and that decision needs the images, which are not part of the text.
 */
export const parseSlashDraft = (
	text: string,
): { command: string; args: string } | null => {
	const query = slashQuery(text);
	if (query === null) return null;
	const space = text.indexOf(" ");
	return {
		command: query,
		args: space === -1 ? "" : text.slice(space + 1),
	};
};

/**
 * Whether the catalogue the phone HOLDS names this command (by name or alias).
 *
 * A leading `/word` is a command only when the relay's own list says it is:
 * anything else — `/language` against a catalogue that lacks it, a path, a
 * headline — is ordinary prose and must send as a prompt. Before the catalogue
 * loads nothing is known, and "plain text" is the safe answer (a draft is never
 * held back on a guess).
 */
export const isKnownCommand = (
	query: string,
	commands: readonly SlashCommand[],
): boolean => {
	const needle = query.toLowerCase();
	return commands.some(
		(command) =>
			command.name.toLowerCase() === needle ||
			command.aliases.some((alias) => alias.toLowerCase() === needle),
	);
};

/** `parseSlashDraft`, but only when the held catalogue knows the command. */
export const parseKnownSlashDraft = (
	text: string,
	commands: readonly SlashCommand[],
): { command: string; args: string } | null => {
	const parsed = parseSlashDraft(text);
	if (parsed === null || !isKnownCommand(parsed.command, commands)) return null;
	return parsed;
};
