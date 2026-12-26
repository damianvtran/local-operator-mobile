import { describe, expect, it, type Mock, vi } from "vitest";
import { parsePayload } from "@/contracts";
import { RelayError } from "@/relay/errors";
import { locationDigestHex } from "../crypto";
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
	it("M3: ready pairing goes straight to challenge -> sign -> ONE signed /command (no plain POST)", async () => {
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
		expect(e.operatorChallenge).toHaveBeenCalledTimes(1);
		expect(e.operatorChallenge).toHaveBeenCalledWith("sess-1", {
			action: "location",
			request_id: "req-1",
		});
		expect(signProof).toHaveBeenCalledTimes(1);
		const signArgs = (
			signProof.mock.calls as unknown as Array<
				[{ challenge: string; locationDigest: string }]
			>
		)[0]?.[0];
		if (!signArgs) throw new Error("signProof was not called");
		expect(signArgs.challenge).toBe("f".repeat(64));
		expect(signArgs.locationDigest).toBe(
			locationDigestHex({
				lat: FIX.lat,
				lng: FIX.lng,
				accuracyM: FIX.accuracyM,
				recordedAtMs: FIX.recordedAtMs,
				nonce: NONCE,
			}),
		);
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
			source: FIX.source,
			os_reduced_accuracy: true,
			operator_sig: PROOF_FIELDS.operator_sig,
			operator_key_id: PROOF_FIELDS.operator_key_id,
			operator_cert: PROOF_FIELDS.operator_cert,
		});
		expect("proof" in body).toBe(false);
		expect("challenge" in body).toBe(false);
		expect("location_digest" in body).toBe(false);
		expect("text" in body).toBe(false);
		expect("command_id" in body).toBe(false);
		expect(opts.headers).toEqual(deviceHeaders);
		expect(e.locationProvideHttp).not.toHaveBeenCalled();
	});

	it("refuses mismatched challenge binding before signing (never signs wrong session/request)", async () => {
		const e = eps({
			operatorChallenge: vi.fn(async () => ({
				challenge: "f".repeat(64),
				expires_s: 120,
				session_id: "sess-OTHER",
				action: "location",
				request_id: "req-1",
			})),
		});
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
		expect(signProof).not.toHaveBeenCalled();
		expect(e.command).not.toHaveBeenCalled();
	});

	it("M2: on 409 stale_fix over /command recaptures fresh fix with NEW challenge and NEW digest once", async () => {
		const freshFix = {
			...FIX,
			recordedAtMs: FIX.recordedAtMs + 30_000,
			lat: FIX.lat + 0.001,
		};
		const command = vi.fn(
			async (_sid: string, body: Record<string, unknown>) => {
				if (command.mock.calls.length === 1) {
					expect(body.recorded_at_ms).toBe(FIX.recordedAtMs);
					throw new RelayError("rejected", "stale_fix", {
						status: 409,
						code: "stale_fix",
						serverError: "stale_fix",
					});
				}
				expect(body.recorded_at_ms).toBe(freshFix.recordedAtMs);
				expect(body.lat).toBe(freshFix.lat);
				expect(body.operator_sig).toBe(
					locationDigestHex({
						lat: freshFix.lat,
						lng: freshFix.lng,
						accuracyM: freshFix.accuracyM,
						recordedAtMs: freshFix.recordedAtMs,
						nonce: NONCE,
					}).slice(0, 12),
				);
				return { ok: true, status: "accepted" };
			},
		);
		const challenges = ["f".repeat(64), "e".repeat(64)];
		let chIdx = 0;
		const operatorChallenge = vi.fn(async () => ({
			challenge: challenges[chIdx++] as string,
			expires_s: 120,
			session_id: "sess-1",
			action: "location",
			request_id: "req-1",
		}));
		const localSign = vi.fn(
			async (args: { challenge: string; locationDigest: string }) => ({
				...PROOF_FIELDS,
				operator_sig: args.locationDigest.slice(0, 12),
			}),
		);
		const e = eps({ command, operatorChallenge });
		const recaptureFix = vi.fn(async () => freshFix);
		await submitLocationProvide({
			endpoints: e,
			sessionId: "sess-1",
			requestId: "req-1",
			nonce: NONCE,
			fix: FIX,
			readAuthority: authReady,
			signProof: localSign,
			recaptureFix,
		});
		expect(recaptureFix).toHaveBeenCalledTimes(1);
		expect(operatorChallenge).toHaveBeenCalledTimes(2);
		expect(localSign).toHaveBeenCalledTimes(2);
		expect(command).toHaveBeenCalledTimes(2);
		const firstBody = command.mock.calls[0]?.[1] as Record<string, unknown>;
		const secondBody = command.mock.calls[1]?.[1] as Record<string, unknown>;
		expect(secondBody.operator_sig).not.toBe(firstBody.operator_sig);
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
		expect(command).toHaveBeenCalledTimes(1);
		expect(e.operatorChallenge).toHaveBeenCalledTimes(1);
		expect(signProof).toHaveBeenCalledTimes(1);
		expect(e.locationProvideHttp).not.toHaveBeenCalled();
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
		expect(e.operatorChallenge).toHaveBeenCalledTimes(1);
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

	it("S-5/M2: sendLocationCancel posts explicit headers + reason, parses ignored vs cancelled and tolerates closed", async () => {
		const locationCancelHttp: Mock = vi.fn(async () => ({
			ok: true,
			status: "cancelled",
		}));
		await expect(
			sendLocationCancel({
				endpoints: { locationCancelHttp } as never,
				sessionId: "sess-1",
				requestId: "req-1",
				reason: "fix_failed",
				deviceHeaders,
			}),
		).resolves.toEqual({ settled: true, status: "cancelled" });
		expect(locationCancelHttp).toHaveBeenCalledWith(
			{ session_id: "sess-1", request_id: "req-1", reason: "fix_failed" },
			{ headers: deviceHeaders },
		);

		const ignoredHttp: Mock = vi.fn(async () => ({
			ok: true,
			status: "ignored",
		}));
		await expect(
			sendLocationCancel({
				endpoints: { locationCancelHttp: ignoredHttp } as never,
				sessionId: "sess-1",
				requestId: "req-1",
			}),
		).resolves.toEqual({ settled: false, status: "ignored" });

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
		).resolves.toEqual({ settled: true, status: "already_closed" });
	});

	it("uses location:<request_id> dedup keys", () => {
		expect(locationDedupKey("abc")).toBe("location:abc");
		expect(locationDedupKey("abc")).not.toBe("abc");
	});
});
