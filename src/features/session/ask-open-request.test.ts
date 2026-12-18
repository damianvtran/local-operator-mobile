import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import {
	ASK_OPEN_REQUEST_TTL_MS,
	peekAskOpenRequest,
	requestAskOpen,
	resetAskOpenRequest,
	takeAskOpenRequest,
} from "./ask-open-request";

const WAIT_MS = /DEEP_LINK_WAIT_MS = ([\d_]+);/;

describe("the ask-open request", () => {
	beforeEach(resetAskOpenRequest);

	it("is held as long as a deep-link destination is", () => {
		// Read from source: the resolver pulls in react-native, which Node cannot load.
		const resolver = readFileSync(
			"src/features/deep-links/use-deep-link-resolution.ts",
			"utf8",
		);
		const wait = WAIT_MS.exec(resolver)?.[1];
		expect(Number(wait?.replaceAll("_", ""))).toBe(ASK_OPEN_REQUEST_TTL_MS);
	});

	it("is consumed once, by the conversation it names", () => {
		requestAskOpen("s1", "a-3f07", 1_000);
		expect(takeAskOpenRequest("s2", 1_001)).toBeNull();
		expect(peekAskOpenRequest()).not.toBeNull();
		expect(takeAskOpenRequest("s1", 1_002)).toBe("a-3f07");
		expect(takeAskOpenRequest("s1", 1_003)).toBeNull();
	});

	it("expires, so a navigation that never landed opens nothing later", () => {
		requestAskOpen("s1", "a-3f07", 1_000);
		expect(
			takeAskOpenRequest("s1", 1_000 + ASK_OPEN_REQUEST_TTL_MS + 1),
		).toBeNull();
		expect(peekAskOpenRequest()).toBeNull();
	});

	it("a newer request replaces an older one", () => {
		requestAskOpen("s1", "a-3f07", 1_000);
		requestAskOpen("s1", "a-9a2c", 1_001);
		expect(takeAskOpenRequest("s1", 1_002)).toBe("a-9a2c");
	});
});
