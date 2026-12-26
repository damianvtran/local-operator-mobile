import { describe, expect, it, type Mock, vi } from "vitest";
import { parsePayload } from "@/contracts";
import { RelayError } from "@/relay/errors";
import {
	locationDedupKey,
	sendLocationCancel,
	submitLocationProvide,
} from "../location";

const FIX = {
	lat: 43.653225,
	lng: -79.383186,
	accuracyM: 12.3,
	recordedAtMs: 1798000000123,
	source: "ios_corelocation" as const,
	osReducedAccuracy: true,
};

const NONCE = "a1".repeat(32);
const PROOF_FIELDS = {
	operator_sig: "30440220aabb",
	operator_key_id: "0123456789abcdef0123456789abcdef",
	operator_cert: "cert.payload",
};

interface EpsMocks {
	command: Mock;
	operatorChallenge: Mock;
	locationProvideHttp: Mock;
	locationCancelHttp: Mock;
}

function eps(overrides: Record<string, unknown> = {}): EpsMocks {
	return {
		command: vi.fn(async (_sid: string, body: Record<string, unknown>) => {
			parsePayload("commandOp", body);
			return { ok: true, detail: "accepted" };
		}),
		operatorChallenge: vi.fn(async () => ({
			challenge: "f".repeat(64),
			expires_s: 120,
			session_id: "sess-1",
			action: "location",
			request_id: "req-1",
		})),
		locationProvideHttp: vi.fn(async () => undefined),
		locationCancelHttp: vi.fn(async () => undefined),
		...overrides,
	} as unknown as EpsMocks;
}

const authReady = vi.fn(async () => ({ ready: true, fingerprint: "fp" }));
const authUnpaired = vi.fn(async () => ({ ready: false, fingerprint: null }));
const signProof = vi.fn(async () => PROOF_FIELDS);
const deviceHeaders = {
	"X-Lop-Device": "11111111-2222-3333-4444-555555555555",
	"X-Lop-App-Capabilities": "location_sensor_v1",
};

describe("submitLocationProvide P6 transport discipline", () => {
	it("plain location_provide on ready pairing sends top-level fields with no proof on happy path", async () => {
		const e = eps();
		const res = await submitLocationProvide({
			endpoints: e,
			sessionId: "sess-1",
			requestId: "req-1",
			nonce: NONCE,
			fix: FIX,
			deviceHeaders,
			readAuthority: authReady,
			signProof,
		});
		expect(res).toEqual({ ok: true, detail: "accepted" });
		expect(e.command).toHaveBeenCalledTimes(1);
		const [sid, body, opts] = e.command.mock.calls[0] as [
			string,
			Record<string, unknown>,
			{ headers: Record<string, string> },
		];
		expect(sid).toBe("sess-1");
		expect(body).toMatchObject({
			op: "location_provide",
			request_id: "req-1",
			nonce: NONCE,
			lat: FIX.lat,
			lng: FIX.lng,
			accuracy_m: FIX.accuracyM,
			recorded_at_ms: FIX.recordedAtMs,
			source: "ios_corelocation",
			os_reduced_accuracy: true,
		});
		expect("operator_sig" in body).toBe(false);
		expect("proof" in body).toBe(false);
		// Never a chat message: no prompt text or command_id, never prompt/steer op.
		expect(body.op).not.toBe("prompt");
		expect(body.op).not.toBe("steer");
		expect("text" in body).toBe(false);
		expect("command_id" in body).toBe(false);
		expect(opts.headers).toEqual(deviceHeaders);
		expect(e.operatorChallenge).not.toHaveBeenCalled();
		expect(signProof).not.toHaveBeenCalled();
	});

	it("on operator_authority_required fetches challenge once, signs once, retries ONCE with top-level proof", async () => {
		let calls = 0;
		const command = vi.fn(
			async (_sid: string, body: Record<string, unknown>) => {
				calls += 1;
				if (calls === 1) {
					throw new RelayError("rejected", "only the operator can", {
						status: 422,
						code: "operator_authority_required",
					});
				}
				expect(body.operator_sig).toBe(PROOF_FIELDS.operator_sig);
				expect(body.operator_key_id).toBe(PROOF_FIELDS.operator_key_id);
				expect(body.operator_cert).toBe(PROOF_FIELDS.operator_cert);
				expect("proof" in body).toBe(false);
				expect("challenge" in body).toBe(false);
				// Exact P6 §15.2 + top-level proof wire keys — no location_digest on wire.
				expect(Object.keys(body).sort()).toEqual(
					[
						"accuracy_m",
						"lat",
						"lng",
						"nonce",
						"operator_cert",
						"operator_key_id",
						"operator_sig",
						"os_reduced_accuracy",
						"recorded_at_ms",
						"request_id",
						"source",
						"op",
					].sort(),
				);
				return { ok: true, detail: "accepted" };
			},
		);
		const e = eps({ command });
		await submitLocationProvide({
			endpoints: e,
			sessionId: "sess-1",
			requestId: "req-1",
			nonce: NONCE,
			fix: FIX,
			readAuthority: authReady,
			signProof,
		});
		expect(command).toHaveBeenCalledTimes(2);
		expect(e.operatorChallenge).toHaveBeenCalledTimes(1);
		expect(e.operatorChallenge).toHaveBeenCalledWith("sess-1", {
			action: "location",
			request_id: "req-1",
		});
		expect(signProof).toHaveBeenCalledTimes(1);
		expect(e.locationProvideHttp).not.toHaveBeenCalled();
	});

	it("NEVER loops when retry is refused again with operator_authority_required", async () => {
		const command = vi.fn(async () => {
			throw new RelayError("rejected", "only the operator can", {
				status: 422,
				code: "operator_authority_required",
			});
		});
		const e = eps({ command });
		await expect(
			submitLocationProvide({
				endpoints: e,
				sessionId: "sess-1",
				requestId: "req-1",
				nonce: NONCE,
				fix: FIX,
				readAuthority: authReady,
				signProof,
			}),
		).rejects.toBeInstanceOf(RelayError);
		expect(command).toHaveBeenCalledTimes(2);
		expect(e.operatorChallenge).toHaveBeenCalledTimes(1);
	});

	it("zero auto-retry on ambiguous network failure", async () => {
		const command = vi.fn(async () => {
			throw new RelayError("ambiguous-delivery", "timed out", { status: 504 });
		});
		const e = eps({ command });
		await expect(
			submitLocationProvide({
				endpoints: e,
				sessionId: "sess-1",
				requestId: "req-1",
				nonce: NONCE,
				fix: FIX,
				readAuthority: authReady,
				signProof,
			}),
		).rejects.toThrow();
		expect(command).toHaveBeenCalledTimes(1);
		expect(e.operatorChallenge).not.toHaveBeenCalled();
		expect(e.locationProvideHttp).not.toHaveBeenCalled();
	});

	it("falls back to POST /api/location-provide when phone has no ready pairing", async () => {
		const e = eps();
		await submitLocationProvide({
			endpoints: e,
			sessionId: "sess-1",
			requestId: "req-1",
			nonce: NONCE,
			fix: FIX,
			deviceHeaders,
			readAuthority: authUnpaired,
			signProof,
		});
		expect(e.command).not.toHaveBeenCalled();
		expect(e.locationProvideHttp).toHaveBeenCalledTimes(1);
		const [body, opts] = e.locationProvideHttp.mock.calls[0] as [
			Record<string, unknown>,
			{ headers: Record<string, string> },
		];
		expect("op" in body).toBe(false);
		expect(body).toMatchObject({
			session_id: "sess-1",
			request_id: "req-1",
			nonce: NONCE,
			lat: FIX.lat,
		});
		expect(opts.headers).toEqual(deviceHeaders);
	});

	it("falls back to /api/location-provide on operator_authority_unconfigured", async () => {
		const command = vi.fn(async () => {
			throw new RelayError("rejected", "unconfigured", {
				status: 422,
				code: "operator_authority_unconfigured",
			});
		});
		const e = eps({ command });
		await submitLocationProvide({
			endpoints: e,
			sessionId: "sess-1",
			requestId: "req-1",
			nonce: NONCE,
			fix: FIX,
			readAuthority: authReady,
			signProof,
		});
		expect(command).toHaveBeenCalledTimes(1);
		expect(e.locationProvideHttp).toHaveBeenCalledTimes(1);
	});

	it("on 409 stale_fix recaptures fresh GPS once and retries once", async () => {
		const freshFix = { ...FIX, recordedAtMs: FIX.recordedAtMs + 30_000 };
		let httpCalls = 0;
		const locationProvideHttp = vi.fn(async (..._args: unknown[]) => {
			httpCalls += 1;
			if (httpCalls === 1) {
				throw new RelayError("rejected", "stale_fix", {
					status: 409,
					serverError: "stale_fix",
				});
			}
			return undefined;
		});
		const e = eps({ locationProvideHttp });
		const recaptureFix = vi.fn(async () => freshFix);
		await submitLocationProvide({
			endpoints: e,
			sessionId: "sess-1",
			requestId: "req-1",
			nonce: NONCE,
			fix: FIX,
			readAuthority: authUnpaired,
			recaptureFix,
		});
		expect(recaptureFix).toHaveBeenCalledTimes(1);
		expect(locationProvideHttp).toHaveBeenCalledTimes(2);
		expect(locationProvideHttp.mock.calls[1]?.[0]).toMatchObject({
			recorded_at_ms: freshFix.recordedAtMs,
		});
	});

	it("sendLocationCancel posts to /api/location-cancel without coords or op and tolerates closed", async () => {
		const locationCancelHttp: Mock = vi.fn(async () => undefined);
		await sendLocationCancel({
			endpoints: { locationCancelHttp } as never,
			sessionId: "sess-1",
			requestId: "req-1",
		});
		expect(locationCancelHttp).toHaveBeenCalledWith(
			{ session_id: "sess-1", request_id: "req-1" },
			{},
		);

		const closedHttp: Mock = vi.fn(async () => {
			throw new RelayError("rejected", "unknown_or_closed_request", {
				status: 404,
				serverError: "unknown_or_closed_request",
			});
		});
		await expect(
			sendLocationCancel({
				endpoints: { locationCancelHttp: closedHttp } as never,
				sessionId: "sess-1",
				requestId: "req-1",
			}),
		).resolves.toBeUndefined();
	});

	it("uses location:<request_id> dedup keys", () => {
		expect(locationDedupKey("abc")).toBe("location:abc");
		expect(locationDedupKey("abc")).not.toBe("abc");
	});
});
