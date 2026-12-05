import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * The theme proof's frame inventory (decision record § 7, PR 2): the picker in
 * each mode, a search, the selected card, and home + session in each theme. A
 * green driver exit alone must not admit an incomplete set, so the runner
 * refuses one; the test beside this file keeps the flow and this list in step.
 */
export const PROOF_THEMES = [
	"localOperatorDark",
	"localOperatorLight",
	"dracula",
	"obsidian",
	"rosePine",
	"rosePineDawn",
	"highContrastLight",
	// Restored maps and the third light-palette safety-margin neighbor. The
	// other two (localOperatorLight/rosePineDawn) are already above.
	"catppuccinMocha",
	"tokyoNightStorm",
	"duskfox",
	"outrun",
	"everforestLight",
] as const;

export const THEME_FRAMES: readonly string[] = [
	"picker-mode-system",
	"picker-mode-light",
	"picker-mode-dark",
	"picker-search-rose",
	"picker-selected-dracula",
	...PROOF_THEMES.flatMap((theme) => [`home-${theme}`, `session-${theme}`]),
	"home-persisted-everforestLight",
	"picker-persisted-everforestLight",
];

/**
 * Maestro's iOS driver-startup wait, in milliseconds, handed to the runner's
 * child environment as `MAESTRO_DRIVER_STARTUP_TIMEOUT`. Maestro 2.11.0
 * (`LocalXCTestInstaller.kt`, `SERVER_LAUNCH_TIMEOUT_MS`) waits 120000 ms for
 * the XCUITest runner's /status after launching it, then throws
 * `IOSDriverTimeoutException` before any flow step. On hosted macOS that
 * default was exceeded three times, each a censored observation (>= 120 s,
 * true duration unknown): theme runs 47395101484 attempt 2 and 47402402695
 * (2026-12-04), and chrome-ios run 45940904256's dark lane (2026-11-27). No
 * successful start has a recorded duration, so the bound is the proofs' own
 * 3x-over-observation rule applied to the censored 120 s: 360 s. It stays
 * inside the account-routing proof's 420 s floor for a whole cold maestro call
 * (JVM + runner install + this wait) and the matrix walk's 2100 s cap.
 */
export const MAESTRO_DRIVER_STARTUP_TIMEOUT_MS = 360_000;

const PATH_SEPARATOR = /[\\/]/;
const AFTER_NEWLINE = /(?<=\n)/;

/**
 * Prefix each line that STARTS in `chunk` with the milliseconds since its
 * command started. Maestro's plain output carries no times, so without this
 * the log cannot say how long an optional wait ran before the next step (run
 * 47561398088's Save Password? wait WARNED and the next tap still found the
 * sheet). Only line starts are stamped, so a value split across two chunks
 * stays contiguous for the runner's redaction; `atLineStart` carries the
 * state across chunk boundaries. The arrival time is when the pipe delivered
 * the line, an upper bound on when Maestro printed it.
 */
export function stampLines(
	chunk: string,
	elapsedMs: number,
	atLineStart: boolean,
): { text: string; atLineStart: boolean } {
	let text = "";
	let start = atLineStart;
	for (const piece of chunk.split(AFTER_NEWLINE)) {
		if (piece === "") continue;
		text += `${start ? `[+${elapsedMs}ms] ` : ""}${piece}`;
		start = piece.endsWith("\n");
	}
	return { text, atLineStart: start };
}

export function collectThemeFrames(output: string, destination: string) {
	const found: string[] = [];
	const visit = (dir: string) => {
		for (const row of readdirSync(dir, { withFileTypes: true })) {
			const path = join(dir, row.name);
			// No link traversal: only Maestro-owned regular screenshots are collected.
			if (row.isDirectory()) visit(path);
			else if (
				row.isFile() &&
				row.name.endsWith(".png") &&
				relative(output, path).split(PATH_SEPARATOR).includes("takeScreenshot")
			) {
				assert(!found.includes(row.name), `duplicate screenshot ${row.name}`);
				mkdirSync(destination, { recursive: true });
				copyFileSync(path, join(destination, row.name));
				found.push(row.name);
			}
		}
	};
	visit(output);
	for (const name of THEME_FRAMES)
		assert(found.includes(`${name}.png`), `missing ${name}.png`);
	return found;
}
