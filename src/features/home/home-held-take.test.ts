import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * The home's held transcription take (Retry on the failed-transcription line).
 *
 * `home.tsx` renders no box in Node, so these read its STRUCTURE the way
 * `home-photo-notice.test.ts` does; the shared hook and the home's dictation
 * run for real in `use-composer-dictation.test.ts`. Each pattern names one line
 * the take's release depends on.
 */
const HOME = readFileSync(new URL("./home.tsx", import.meta.url), "utf8");

describe("the home releases the take its failure line held", () => {
	it("an accepted send drops the take beside the line it clears", () => {
		// The span is the accepted-send callback only (`startup.send(` up to the
		// first `setComposerError(null)`): the dismiss handler also pairs the two
		// calls, so an unanchored pattern would pass with this one deleted.
		const accepted = HOME.match(
			/startup\.send\(\(\) => \{(?:(?!setComposerError\(null\);)[\s\S])*setComposerError\(null\);/,
		);
		expect(accepted).not.toBeNull();
		expect(accepted?.[0]).toMatch(/voice\.releaseTake\(\);/);
	});

	it("watches the error it shows, so attach and paste cannot leave an invisible hold", () => {
		expect(HOME).toMatch(/useReleaseOrphanedTake\(voice, composerError\);/);
	});
});
