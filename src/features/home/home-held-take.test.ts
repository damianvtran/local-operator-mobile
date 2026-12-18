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
		expect(HOME).toMatch(
			/voice\.releaseTake\(\);[\s\S]*?setComposerError\(null\);/,
		);
	});

	it("watches the error it shows, so attach and paste cannot leave an invisible hold", () => {
		expect(HOME).toMatch(/useReleaseOrphanedTake\(voice, composerError\);/);
	});
});
