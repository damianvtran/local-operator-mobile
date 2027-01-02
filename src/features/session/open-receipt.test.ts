import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	beginSessionOpenReceipt,
	clearSessionOpenClick,
	endSessionOpenReceipt,
	markSessionOpenReceiptParsed,
	NATIVE_RECEIPT_SURFACE,
	newStreamId,
	noteSessionOpenClick,
	noteTranscriptRowsCommitted,
	type OpenReceiptStamps,
	receiptSurfaceAccepted,
	resetOpenReceiptForTests,
	takeSessionOpenClick,
} from "./open-receipt";

const SESSION = "abcdef123456";
const STREAM_ID_RE = /^[0-9a-f]{32}$/;

/** A controllable requestAnimationFrame: each call queues its callback, and
 *  `flushFrames()` runs the callbacks queued so far (one animation frame). */
function installFrames() {
	const queue: FrameRequestCallback[] = [];
	const raf = vi.fn((cb: FrameRequestCallback) => {
		queue.push(cb);
		return queue.length;
	});
	vi.stubGlobal("requestAnimationFrame", raf);
	return {
		raf,
		flushFrames() {
			for (const cb of queue.splice(0)) cb(0);
		},
	};
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(1_000_000);
	resetOpenReceiptForTests();
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
	resetOpenReceiptForTests();
});

describe("native open receipt stamping", () => {
	it("mints 32 lowercase hex stream ids, fresh per call", () => {
		const first = newStreamId();
		const second = newStreamId();
		expect(first).toMatch(STREAM_ID_RE);
		expect(second).toMatch(STREAM_ID_RE);
		expect(first).not.toBe(second);
	});

	it("consumes a fresh gesture click once and drops stale or cleared stamps", () => {
		noteSessionOpenClick(1000);
		expect(takeSessionOpenClick(1012)).toBe(1000);
		expect(takeSessionOpenClick(1013)).toBeNull();
		noteSessionOpenClick(2000);
		expect(takeSessionOpenClick(2000 + 5001)).toBeNull();
		noteSessionOpenClick(3000);
		clearSessionOpenClick();
		expect(takeSessionOpenClick(3001)).toBeNull();
		expect(takeSessionOpenClick(4000)).toBeNull();
	});

	it("gates on the relay capability naming the native surface", () => {
		expect(receiptSurfaceAccepted(null)).toBe(false);
		expect(receiptSurfaceAccepted(undefined)).toBe(false);
		expect(receiptSurfaceAccepted({})).toBe(false);
		expect(receiptSurfaceAccepted({ interaction_receipt: {} })).toBe(false);
		expect(
			receiptSurfaceAccepted({ interaction_receipt: { available: false } }),
		).toBe(false);
		// Version 1 relays advertised no surface allowlist: native is not accepted.
		expect(
			receiptSurfaceAccepted({
				interaction_receipt: { available: true, version: 1 },
			}),
		).toBe(false);
		expect(
			receiptSurfaceAccepted({
				interaction_receipt: { available: true, surfaces: ["relay-web"] },
			}),
		).toBe(false);
		expect(
			receiptSurfaceAccepted({
				interaction_receipt: {
					available: true,
					version: 2,
					surfaces: ["relay-web", NATIVE_RECEIPT_SURFACE],
				},
			}),
		).toBe(true);
	});

	it("stamps click from the row gesture and routed from the route mount", () => {
		const deliver = vi.fn();
		noteSessionOpenClick(999_000);
		vi.setSystemTime(1_000_000);
		const attempt = beginSessionOpenReceipt(SESSION, deliver, Date.now());
		expect(attempt.sessionId).toBe(SESSION);
		expect(attempt.clickMs).toBe(999_000);
		expect(attempt.routedMs).toBe(1_000_000);
		expect(attempt.streamId).toMatch(STREAM_ID_RE);
		endSessionOpenReceipt(attempt);

		// A stale gesture (older than the 5 s window) is dropped, not attributed.
		noteSessionOpenClick(900_000);
		const stale = beginSessionOpenReceipt(SESSION, deliver, Date.now());
		expect(stale.clickMs).toBe(1_000_000);
		endSessionOpenReceipt(stale);

		// No gesture (deep link, notification tap): the mount is the start.
		vi.setSystemTime(2_000_000);
		const deepLink = beginSessionOpenReceipt(SESSION, deliver, Date.now());
		expect(deepLink.clickMs).toBe(2_000_000);
		expect(deepLink.routedMs).toBe(2_000_000);
	});

	it("delivers once, after the transcript commit and the following frame", () => {
		const frames = installFrames();
		const deliver = vi.fn<(stamps: OpenReceiptStamps) => void>();
		noteSessionOpenClick(999_000);
		const attempt = beginSessionOpenReceipt(SESSION, deliver, 1_000_000);

		// A transcript commit before the parsed snapshot (cached rows) is ignored.
		noteTranscriptRowsCommitted(SESSION);
		expect(frames.raf).not.toHaveBeenCalled();

		vi.setSystemTime(1_000_050);
		markSessionOpenReceiptParsed(SESSION);
		expect(attempt.parsedMs).toBe(1_000_050);

		vi.setSystemTime(1_000_070);
		noteTranscriptRowsCommitted(SESSION);
		expect(frames.raf).toHaveBeenCalledTimes(1);
		// The commit is not yet a painted frame: nothing is delivered yet.
		expect(deliver).not.toHaveBeenCalled();
		// A second commit while the frame is pending schedules nothing more.
		noteTranscriptRowsCommitted(SESSION);

		vi.setSystemTime(1_000_086);
		frames.flushFrames();
		expect(deliver).toHaveBeenCalledTimes(1);
		expect(deliver).toHaveBeenCalledWith({
			streamId: attempt.streamId,
			sessionId: SESSION,
			clickMs: 999_000,
			routedMs: 1_000_000,
			parsedMs: 1_000_050,
			paintedMs: 1_000_086,
		});

		// One delivery per open: later frames or commits never post again.
		markSessionOpenReceiptParsed(SESSION);
		noteTranscriptRowsCommitted(SESSION);
		frames.flushFrames();
		expect(deliver).toHaveBeenCalledTimes(1);
	});

	it("clamps stamps monotonic so a clock step cannot invert the totals", () => {
		const frames = installFrames();
		const deliver = vi.fn<(stamps: OpenReceiptStamps) => void>();
		const attempt = beginSessionOpenReceipt(SESSION, deliver, 1_000_000);
		// Parsed reported with an earlier time than routed, painted earlier than parsed.
		markSessionOpenReceiptParsed(SESSION, 999_000);
		expect(attempt.parsedMs).toBe(1_000_000);
		vi.setSystemTime(900_000);
		noteTranscriptRowsCommitted(SESSION);
		frames.flushFrames();
		const stamps = deliver.mock.calls[0]?.[0];
		expect(stamps?.parsedMs).toBe(1_000_000);
		expect(stamps?.paintedMs).toBe(1_000_000);
	});

	it("drops an open that unmounts or is superseded before it paints", () => {
		const frames = installFrames();
		const firstDeliver = vi.fn();
		const first = beginSessionOpenReceipt(SESSION, firstDeliver, 1_000_000);
		markSessionOpenReceiptParsed(SESSION, 1_000_010);
		noteTranscriptRowsCommitted(SESSION); // frame queued for the first open
		// The reader switches away before the frame runs.
		endSessionOpenReceipt(first);
		frames.flushFrames();
		expect(firstDeliver).not.toHaveBeenCalled();

		// A new open supersedes the old one: the old session's stamps are ignored.
		const secondDeliver = vi.fn<(stamps: OpenReceiptStamps) => void>();
		const old = beginSessionOpenReceipt(
			"aaaabbbbcccc",
			secondDeliver,
			1_000_020,
		);
		const fresh = beginSessionOpenReceipt(SESSION, secondDeliver, 1_000_030);
		markSessionOpenReceiptParsed("aaaabbbbcccc", 1_000_040);
		expect(old.parsedMs).toBeNull();
		markSessionOpenReceiptParsed(SESSION, 1_000_050);
		noteTranscriptRowsCommitted("aaaabbbbcccc");
		frames.flushFrames();
		expect(secondDeliver).not.toHaveBeenCalled();
		noteTranscriptRowsCommitted(SESSION);
		frames.flushFrames();
		expect(secondDeliver).toHaveBeenCalledTimes(1);
		expect(secondDeliver.mock.calls[0]?.[0].streamId).toBe(fresh.streamId);
	});

	it("swallows a throwing delivery and never retries it", () => {
		const frames = installFrames();
		const deliver = vi.fn(() => {
			throw new Error("offline");
		});
		beginSessionOpenReceipt(SESSION, deliver, 1_000_000);
		markSessionOpenReceiptParsed(SESSION, 1_000_010);
		noteTranscriptRowsCommitted(SESSION);
		expect(() => frames.flushFrames()).not.toThrow();
		expect(deliver).toHaveBeenCalledTimes(1);
		noteTranscriptRowsCommitted(SESSION);
		frames.flushFrames();
		expect(deliver).toHaveBeenCalledTimes(1);
	});

	it("falls back to a macrotask when requestAnimationFrame is unavailable", () => {
		vi.stubGlobal("requestAnimationFrame", undefined);
		const deliver = vi.fn();
		beginSessionOpenReceipt(SESSION, deliver, 1_000_000);
		markSessionOpenReceiptParsed(SESSION, 1_000_010);
		noteTranscriptRowsCommitted(SESSION);
		expect(deliver).not.toHaveBeenCalled();
		vi.advanceTimersByTime(0);
		expect(deliver).toHaveBeenCalledTimes(1);
	});
});
