import { describe, expect, it, vi } from "vitest";
import {
	durableStartLicence,
	noteDurableStart,
} from "@/features/home/start-targets";
import { OUTBOX_POLICY } from "@/features/session/outbox";
import { RelayEndpoints, START_ATTEMPT_TIMEOUT_MS } from "../endpoints";
import { relayErrorFromResponse } from "../errors";
import type { RelayHttpClient } from "../http";

/** `POST /api/sessions/start`'s transport contract: the per-attempt deadline and
 *  the typed refusals a keyed start can draw (docs/design/mobile-start-receipts.md). */
describe("startSession deadline", () => {
	it("carries the send outbox's attempt deadline, not the transport's 20 s default", async () => {
		const json = vi.fn(async () => ({ ok: true, pid: 1, session_id: "s" }));
		const client = new RelayEndpoints({ json } as unknown as RelayHttpClient);
		await client.startSession({ cwd: "/x", create_request_id: "k" });
		expect(json).toHaveBeenCalledWith(
			"startSession",
			expect.objectContaining({
				method: "POST",
				path: "/api/sessions/start",
				body: { cwd: "/x", create_request_id: "k" },
				timeoutMs: OUTBOX_POLICY.attemptTimeoutMs,
			}),
		);
		// The two literals must not drift: the relay may hold a start for up to
		// 30 s and the send path's 60 s was sized for exactly that.
		expect(START_ATTEMPT_TIMEOUT_MS).toBe(OUTBOX_POLICY.attemptTimeoutMs);
		expect(START_ATTEMPT_TIMEOUT_MS).toBeGreaterThan(20_000);
	});
});

describe("keyed start refusals", () => {
	it("keeps the session a create_indeterminate refusal names", () => {
		const error = relayErrorFromResponse({
			status: 409,
			header: () => null,
			text: JSON.stringify({
				error: "create_indeterminate",
				code: "create_indeterminate",
				session_id: "abc123def456",
			}),
		});
		expect(error.code).toBe("create_indeterminate");
		expect(error.sessionId).toBe("abc123def456");
	});

	it("leaves sessionId undefined when the body names none", () => {
		const error = relayErrorFromResponse({
			status: 503,
			header: () => null,
			text: JSON.stringify({
				error: "create_capacity",
				code: "create_capacity",
			}),
		});
		expect(error.code).toBe("create_capacity");
		expect(error.sessionId).toBeUndefined();
	});
});

describe("durableStartLicence", () => {
	const frame = (durable: boolean | undefined) => ({
		capabilities:
			durable === undefined
				? {}
				: { session_start: { durable_idempotency: durable } },
	});

	it("reads the live register first and never asks the relay", async () => {
		const client = { sessions: vi.fn() };
		noteDurableStart(client, frame(true).capabilities as never);
		expect(await durableStartLicence(client as never)).toBe(true);
		expect(client.sessions).not.toHaveBeenCalled();
	});

	it("with no live frame, reads the list once and remembers the answer", async () => {
		const client = { sessions: vi.fn(async () => frame(true)) };
		expect(await durableStartLicence(client as never)).toBe(true);
		expect(await durableStartLicence(client as never)).toBe(true);
		expect(client.sessions).toHaveBeenCalledTimes(1);
	});

	it("an older relay (no session_start) is unlicensed", async () => {
		const client = { sessions: vi.fn(async () => frame(undefined)) };
		expect(await durableStartLicence(client as never)).toBe(false);
	});

	it("a failed or hung read is unlicensed, never a guess of yes", async () => {
		const failing = {
			sessions: vi.fn(async () => Promise.reject(new Error("x"))),
		};
		expect(await durableStartLicence(failing as never)).toBe(false);
		const hung = {
			sessions: vi.fn(
				({ signal }: { signal?: AbortSignal }) =>
					new Promise((_, reject) =>
						signal?.addEventListener("abort", () =>
							reject(new Error("aborted")),
						),
					),
			),
		};
		expect(await durableStartLicence(hung as never, 5)).toBe(false);
	});

	it("forgets a withdrawn reading", async () => {
		const client = { sessions: vi.fn(async () => frame(false)) };
		noteDurableStart(client, frame(true).capabilities as never);
		noteDurableStart(client, null);
		expect(await durableStartLicence(client as never)).toBe(false);
		expect(client.sessions).toHaveBeenCalledTimes(1);
	});
});
