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

	it("claims with public material only and reads fresh status without cache reuse", async () => {
		const { client, requests } = harness((request) =>
			request.method === "POST"
				? { ok: true, device_id: DEVICE_ID }
				: { paired: false, device_id: DEVICE_ID },
		);
		await client.claimPairing({
			code: "code",
			spki: "public-point",
			name: "synthetic",
		});
		await client.pairingStatus(DEVICE_ID);
		expect(requests[0]).toMatchObject({
			method: "POST",
			path: "/api/pair",
			body: { code: "code", spki: "public-point", name: "synthetic" },
		});
		expect(requests[0]?.body).not.toHaveProperty("privateKey");
		expect(requests[1]).toMatchObject({
			method: "GET",
			path: `/api/pair/${DEVICE_ID}`,
			etag: false,
			coalesce: false,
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
});
