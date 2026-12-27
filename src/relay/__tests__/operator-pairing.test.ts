// biome-ignore-all lint/performance/useTopLevelRegex: assertion-only expressions are not hot paths.
import { describe, expect, it } from "vitest";
import { parsePayload, type SchemaName } from "../../contracts";
import {
	type CommandBody,
	RelayEndpoints,
	type RelayHttpClient,
	type RelayRequest,
} from "../index";

const CHALLENGE = "ab".repeat(32);
const DEVICE_ID = "0123456789abcdef0123456789abcdef";

function harness(answer: (request: RelayRequest) => unknown) {
	const requests: RelayRequest[] = [];
	const http = {
		async raw(request: RelayRequest) {
			requests.push(request);
			return {
				status: 200,
				headers: { headerNames: [] },
				text: JSON.stringify(answer(request)),
				redirectHidden: false,
			};
		},
		async json(schema: SchemaName, request: RelayRequest) {
			requests.push(request);
			return parsePayload(schema, { ok: true, detail: "ok" });
		},
	} as unknown as RelayHttpClient;
	return { requests, client: new RelayEndpoints(http) };
}

const challengeAnswer = {
	challenge: CHALLENGE,
	expires_s: 60,
	session_id: "session-1",
	action: "approve",
	request_id: "request-1",
};

describe("operator pairing relay routes", () => {
	it("binds the challenge response to the exact action, session and request", async () => {
		const { client, requests } = harness(() => challengeAnswer);
		await expect(
			client.operatorChallenge("session-1", {
				action: "approve",
				request_id: "request-1",
			}),
		).resolves.toMatchObject({ challenge: CHALLENGE });
		expect(requests[0]).toMatchObject({
			method: "POST",
			path: "/api/sessions/session-1/operator/challenge",
			body: { action: "approve", request_id: "request-1" },
		});

		const wrong = harness(() => ({ ...challengeAnswer, request_id: "other" }));
		await expect(
			wrong.client.operatorChallenge("session-1", {
				action: "approve",
				request_id: "request-1",
			}),
		).rejects.toThrow(/relay contract|challenge response/i);
	});

	it("reads availability and fresh pairing status without cache reuse", async () => {
		const { client, requests } = harness((request) =>
			request.path === "/api/pair/availability"
				? { available: true, reason: "ok" }
				: { paired: false, device_id: DEVICE_ID },
		);
		await expect(client.pairAvailability()).resolves.toEqual({
			available: true,
			reason: "ok",
		});
		await client.pairingStatus(DEVICE_ID);
		expect(requests[0]).toMatchObject({
			method: "GET",
			path: "/api/pair/availability",
			etag: false,
			coalesce: false,
			accept: [404],
		});
		expect(requests[1]).toMatchObject({
			method: "GET",
			path: `/api/pair/${DEVICE_ID}`,
			etag: false,
			coalesce: false,
		});
	});

	it("claims with commit only, files the reveal, and surfaces refusal extras", async () => {
		const { client, requests } = harness((request) => {
			if (request.path === "/api/pair/request" && request.method === "POST") {
				const body = request.body as Record<string, unknown>;
				if ("np" in body)
					return {
						approval_id: "appr_test",
						request_id: body.request_id,
						state: "requested",
						device: { device_id: DEVICE_ID },
					};
				return {
					nd: "nd",
					computer_id_pub: "point",
					expires_at: 60,
				};
			}
			return {};
		});
		await expect(
			client.pairRequestClaim({ spki: "public-point", commit: "commit" }),
		).resolves.toMatchObject({ nd: "nd", computer_id_pub: "point" });
		expect(requests[0]).toMatchObject({
			method: "POST",
			path: "/api/pair/request",
			body: { spki: "public-point", commit: "commit" },
		});
		expect(requests[0]?.body).not.toHaveProperty("np");
		expect(requests[0]?.body).not.toHaveProperty("privateKey");
		await expect(
			client.pairRequestFile({
				request_id: "req_0000000000000",
				spki: "public-point",
				commit: "commit",
				np: "nonce",
				name: "iPhone",
				platform: "ios",
			}),
		).resolves.toMatchObject({
			ok: true,
			record: { approval_id: "appr_test", request_id: "req_0000000000000" },
		});
	});

	it("classifies a 409 same-key refusal with its request id", async () => {
		const http = {
			async raw() {
				return {
					status: 409,
					headers: { headerNames: [] },
					text: JSON.stringify({
						error: "already pending",
						code: "pair_request_pending",
						same_key: true,
						request_id: "req_aaaaaaaaaaaaa",
					}),
					redirectHidden: false,
				};
			},
			async json(schema: SchemaName) {
				return parsePayload(schema, { ok: true, detail: "ok" });
			},
		} as unknown as RelayHttpClient;
		const client = new RelayEndpoints(http);
		await expect(
			client.pairRequestFile({
				request_id: "req_0000000000000",
				spki: "public-point",
				commit: "commit",
				np: "nonce",
				name: "iPhone",
				platform: "ios",
			}),
		).resolves.toEqual({
			ok: false,
			refusal: {
				status: 409,
				code: "pair_request_pending",
				sameKey: true,
				requestId: "req_aaaaaaaaaaaaa",
				message: "already pending",
			},
		});
	});

	it("maps a missing request to expired and reports withdraw outcomes", async () => {
		const missing = {
			async raw() {
				return {
					status: 404,
					headers: { headerNames: [] },
					text: "",
					redirectHidden: false,
				};
			},
			async json(schema: SchemaName) {
				return parsePayload(schema, { ok: true, detail: "ok" });
			},
		} as unknown as RelayHttpClient;
		const missingClient = new RelayEndpoints(missing);
		await expect(
			missingClient.pairRequestStatus("req_0000000000000"),
		).resolves.toEqual({ state: "expired", reason: "expired" });
		await expect(
			missingClient.pairWithdraw("req_0000000000000", "sig"),
		).resolves.toEqual({ ok: false, status: 404 });

		const conflicted = {
			async raw() {
				return {
					status: 409,
					headers: { headerNames: [] },
					text: JSON.stringify({ code: "approval_in_progress" }),
					redirectHidden: false,
				};
			},
			async json(schema: SchemaName) {
				return parsePayload(schema, { ok: true, detail: "ok" });
			},
		} as unknown as RelayHttpClient;
		await expect(
			new RelayEndpoints(conflicted).pairWithdraw("req_0000000000000", "sig"),
		).resolves.toEqual({
			ok: false,
			status: 409,
			code: "approval_in_progress",
		});
	});

	it("rejects a malformed challenge instead of asking hardware to sign it", async () => {
		const { client } = harness(() => ({
			...challengeAnswer,
			challenge: "short",
		}));
		await expect(
			client.operatorChallenge("session-1", {
				action: "approve",
				request_id: "request-1",
			}),
		).rejects.toThrow();
	});

	it("preserves all three proof fields through command schema validation", async () => {
		const { client, requests } = harness(() => ({}));
		const body: CommandBody & {
			operator_sig: string;
			operator_key_id: string;
			operator_cert: string;
		} = {
			op: "approval_answer",
			request_id: "request-1",
			approved: true,
			remember: false,
			operator_sig: "30aa",
			operator_key_id: "ab".repeat(16),
			operator_cert: "payload.signature",
		};
		await client.command("session-1", body);
		expect(requests[0]?.body).toMatchObject({
			op: "approval_answer",
			operator_sig: "30aa",
			operator_key_id: "ab".repeat(16),
			operator_cert: "payload.signature",
		});
	});

	it("accepts an unpaired status whose device_id is not 32 hex characters", async () => {
		// daemon.py's api_pair_status echoes any path segment when unpaired
		// (`{"paired": false, "device_id": "zzzzzzzz"}` — fixture pair-status-bad-id).
		const { client } = harness(() => ({
			paired: false,
			device_id: "zzzzzzzz",
		}));
		await expect(client.pairingStatus("zzzzzzzz")).resolves.toEqual({
			paired: false,
			device_id: "zzzzzzzz",
		});
	});
});

describe("operatorChallenge 'answer' and signed ask command (#583)", () => {
	it("requests an action=answer challenge with a >30 s wake timeout and validates the echoed binding", async () => {
		const { client, requests } = harness(() => ({
			challenge: CHALLENGE,
			expires_s: 30,
			session_id: "session-1",
			action: "answer",
			request_id: "a-1234",
		}));
		const answer = await client.operatorChallenge("session-1", {
			action: "answer",
			request_id: "a-1234",
		});
		expect(answer.action).toBe("answer");
		expect(requests[0]).toMatchObject({
			method: "POST",
			path: "/api/sessions/session-1/operator/challenge",
			body: { action: "answer", request_id: "a-1234" },
		});
		// docs/mobile.md step 3 documents a 30 s wake for a stopped session;
		// the transport default (20 s) would cut it off.
		const timeoutMs = requests[0]?.timeoutMs ?? 0;
		expect(timeoutMs).toBeGreaterThan(30_000);

		await client.operatorChallenge(
			"session-1",
			{ action: "answer", request_id: "a-1234" },
			{ timeoutMs: 60_000 },
		);
		expect(requests[1]?.timeoutMs).toBe(60_000);

		const wrong = harness(() => ({
			challenge: CHALLENGE,
			expires_s: 30,
			session_id: "session-1",
			action: "approve",
			request_id: "a-1234",
		}));
		await expect(
			wrong.client.operatorChallenge("session-1", {
				action: "answer",
				request_id: "a-1234",
			}),
		).rejects.toThrow(/relay contract/i);
	});

	it("client.command sends operator_sig/key_id/cert intact and returns typed answer_proof", async () => {
		const seenBodies: unknown[] = [];
		const http = {
			async json(schema: SchemaName, request: RelayRequest) {
				seenBodies.push(request.body);
				return parsePayload(schema, {
					ok: true,
					detail: "answered",
					answer_proof: { counted: true, surface: "phone", reason: "ok" },
				});
			},
		} as unknown as RelayHttpClient;
		const client = new RelayEndpoints(http);
		const body: CommandBody = {
			op: "ask_respond",
			ask_id: "a-1",
			answers: { q1: ["Approve"] },
			operator_sig: "3045022100" + "ab".repeat(32),
			operator_key_id: "cd".repeat(16),
			operator_cert: "cert.body.sig",
		};
		const ack = await client.command("session-1", body);
		expect(ack.answer_proof).toEqual({
			counted: true,
			surface: "phone",
			reason: "ok",
		});
		expect(seenBodies).toHaveLength(1);
		expect(seenBodies[0]).toMatchObject({
			op: "ask_respond",
			ask_id: "a-1",
			answers: { q1: ["Approve"] },
			operator_sig: body.op === "ask_respond" ? body.operator_sig : undefined,
		});
		const sent = seenBodies[0] as Record<string, unknown>;
		expect(sent.operator_sig).toBeDefined();
		expect(sent.operator_key_id).toBe("cd".repeat(16));
		expect(sent.operator_cert).toBe("cert.body.sig");
	});
});
