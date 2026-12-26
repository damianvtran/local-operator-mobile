import { afterEach, describe, expect, it, vi } from "vitest";

import {
	CONVERSATION_SCROLL_TTL_MS,
	freshScrollPlace,
	type ScrollPlace,
	shouldOpenElsewhere,
} from "@/features/session/scroll-place";

const T0 = 1_800_000_000_000;
const place = (over: Partial<ScrollPlace> = {}): ScrollPlace => ({
	offset: 1200,
	atTail: false,
	savedAt: T0,
	...over,
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("CONVERSATION_SCROLL_TTL_MS", () => {
	it("is five minutes", () => {
		expect(CONVERSATION_SCROLL_TTL_MS).toBe(300_000);
	});
});

describe("freshScrollPlace", () => {
	it("returns the same entry inside the TTL with offset and atTail preserved", () => {
		const entry = place();
		const fresh = freshScrollPlace(
			entry,
			T0 + CONVERSATION_SCROLL_TTL_MS - 1000,
		);
		expect(fresh).toBe(entry);
		expect(fresh?.offset).toBe(1200);
		expect(fresh?.atTail).toBe(false);
	});

	it("treats exactly five minutes elapsed as expired (strict <)", () => {
		const entry = place();
		expect(freshScrollPlace(entry, T0 + CONVERSATION_SCROLL_TTL_MS - 1)).toBe(
			entry,
		);
		expect(
			freshScrollPlace(entry, T0 + CONVERSATION_SCROLL_TTL_MS),
		).toBeUndefined();
		expect(
			freshScrollPlace(entry, T0 + CONVERSATION_SCROLL_TTL_MS + 1),
		).toBeUndefined();
	});

	it("returns undefined for a missing entry", () => {
		expect(freshScrollPlace(undefined, T0)).toBeUndefined();
	});

	it("returns undefined for non-finite savedAt values", () => {
		for (const savedAt of [
			Number.NaN,
			Number.POSITIVE_INFINITY,
			Number.NEGATIVE_INFINITY,
		]) {
			expect(freshScrollPlace(place({ savedAt }), T0)).toBeUndefined();
			expect(
				freshScrollPlace(
					place({ savedAt }),
					T0 + CONVERSATION_SCROLL_TTL_MS + 1,
				),
			).toBeUndefined();
		}
	});

	it("defaults `now` to Date.now()", () => {
		const now = vi.spyOn(Date, "now").mockReturnValue(T0 + 60_000);
		const entry = place();
		expect(freshScrollPlace(entry)).toBe(entry);
		now.mockReturnValue(T0 + CONVERSATION_SCROLL_TTL_MS);
		expect(freshScrollPlace(entry)).toBeUndefined();
	});

	it("never mutates the entry, fresh or expired", () => {
		const frozen = Object.freeze(place());
		const before = { ...frozen };
		expect(freshScrollPlace(frozen, T0 + 10_000)).toBe(frozen);
		expect(
			freshScrollPlace(frozen, T0 + CONVERSATION_SCROLL_TTL_MS),
		).toBeUndefined();
		expect(frozen).toEqual(before);
		expect(Object.isFrozen(frozen)).toBe(true);
	});
});

describe("shouldOpenElsewhere", () => {
	it("opens a fresh non-tail position elsewhere and a fresh tail position at the tail", () => {
		const elsewhere = freshScrollPlace(
			place({ atTail: false }),
			T0 + CONVERSATION_SCROLL_TTL_MS - 1,
		);
		const tail = freshScrollPlace(
			place({ atTail: true }),
			T0 + CONVERSATION_SCROLL_TTL_MS - 1,
		);
		expect(shouldOpenElsewhere(null, elsewhere)).toBe(true);
		expect(shouldOpenElsewhere(null, tail)).toBe(false);
	});

	it("sends expired and absent entries to the tail branch", () => {
		const expiredElsewhere = freshScrollPlace(
			place({ atTail: false }),
			T0 + CONVERSATION_SCROLL_TTL_MS,
		);
		const expiredTail = freshScrollPlace(
			place({ atTail: true }),
			T0 + CONVERSATION_SCROLL_TTL_MS,
		);
		expect(expiredElsewhere).toBeUndefined();
		expect(shouldOpenElsewhere(null, expiredElsewhere)).toBe(false);
		expect(shouldOpenElsewhere(null, expiredTail)).toBe(false);
		expect(shouldOpenElsewhere(null, undefined)).toBe(false);
	});

	it("keeps the capture hook's anchor ahead of every saved or expired state", () => {
		const freshElsewhere = place({ atTail: false, savedAt: T0 });
		const freshTail = place({ atTail: true, savedAt: T0 });
		const expired = freshScrollPlace(
			place({ atTail: false }),
			T0 + CONVERSATION_SCROLL_TTL_MS,
		);
		for (const anchor of ["top", "away"] as const) {
			expect(shouldOpenElsewhere(anchor, freshElsewhere)).toBe(true);
			expect(shouldOpenElsewhere(anchor, freshTail)).toBe(true);
			expect(shouldOpenElsewhere(anchor, expired)).toBe(true);
			expect(shouldOpenElsewhere(anchor, undefined)).toBe(true);
		}
	});
});
