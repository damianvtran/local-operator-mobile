import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { createFastPathOAuth } from "../../../tools/mock-relay/oauth-fast-path";
import {
	clearStepUpRequired,
	type TunnelSession,
	TunnelSessionManager,
} from "../tunnel-session";
import { submitTunnelStepUp } from "../tunnel-step-up";

// Real HTTP through the hosted-proof server's `session=stepup` mode: the code
// endpoint answers the live `401 stepup_required` until `/v1/auth/mfa/step-up`
// accepts a code, and the receipt counts every request each side made.
const HOST = `${"0".repeat(32)}-lop.radienthq.com`;

async function signIn(origin: string): Promise<string> {
	const verifier = "v".repeat(43);
	const authorize = new URL(`${origin}/authorize`);
	authorize.search = new URLSearchParams({
		redirect_uri: "http://127.0.0.1:54549/callback",
		state: "fixture-state",
		code_challenge: createHash("sha256").update(verifier).digest("base64url"),
		code_challenge_method: "S256",
	}).toString();
	const redirect = await fetch(authorize, { redirect: "manual" });
	const callback = new URL(redirect.headers.get("location") ?? "");
	const oauth = await fetch(`${origin}/token`, {
		method: "POST",
		body: JSON.stringify({
			code: callback.searchParams.get("code"),
			code_verifier: verifier,
			redirect_uri: "http://127.0.0.1:54549/callback",
			grant_type: "authorization_code",
		}),
	}).then((r) => r.json());
	return oauth.access_token as string;
}

afterEach(() => clearStepUpRequired());

describe("mock relay: tunnel mint behind a two-step confirmation", () => {
	it("prompts once, does not redial while pending, confirms, then mints on the one retry", async () => {
		const server = await createFastPathOAuth();
		try {
			await fetch(`${server.origin}/control?mode=success&session=stepup`);
			const access = await signIn(server.origin);
			const manager = new TunnelSessionManager({
				oauthAccessToken: async () => access,
				apiBase: server.origin,
			});
			const input = { tunnelId: "fixture-tunnel", hostname: HOST };

			/* Initial sign-in mint: a distinct `stepup`, never `oauth`. */
			await expect(manager.mint(input)).rejects.toMatchObject({
				failure: "stepup",
				status: 401,
				stepUp: { maxAgeSeconds: 900, methods: ["totp", "recovery_code"] },
			});
			/* Two concurrent background redials while the prompt is pending:
			 *  both answered from the recorded refusal, no request. */
			await Promise.all([
				expect(manager.mint(input)).rejects.toMatchObject({
					failure: "stepup",
				}),
				expect(manager.mint(input)).rejects.toMatchObject({
					failure: "stepup",
				}),
			]);
			let receipt = await fetch(`${server.origin}/receipt`).then((r) =>
				r.json(),
			);
			expect(receipt).toMatchObject({ session_code: 1, stepup_required: 1 });

			/* A wrong code: re-prompt with the server's remaining attempts. */
			await expect(
				submitTunnelStepUp(
					{
						hostname: HOST,
						oauthAccessToken: access,
						secret: { code: "000000" },
					},
					{ apiBase: server.origin },
				),
			).rejects.toMatchObject({ failure: "invalid-code", attemptsLeft: 9 });
			/* Still pending: a redial still makes no request. */
			await expect(manager.mint(input)).rejects.toMatchObject({
				failure: "stepup",
			});

			/* The right code, then the ONE retry mints through both PKCE steps. */
			await expect(
				submitTunnelStepUp(
					{
						hostname: HOST,
						oauthAccessToken: access,
						secret: { code: "123456" },
					},
					{ apiBase: server.origin },
				),
			).resolves.toEqual({
				method: "totp",
				stepupFreshUntil: "2026-12-28T12:15:00Z",
				recoveryCodesLeft: 8,
			});
			const session = await manager.mint(input);
			expect(session.hostname).toBe(HOST);
			receipt = await fetch(`${server.origin}/receipt`).then((r) => r.json());
			expect(receipt).toMatchObject({
				session_code: 2,
				session_token: 1,
				session_pkce_verified: 1,
				stepup_required: 1,
				stepup_attempts: 2,
				stepup_ok: 1,
			});
		} finally {
			await server.close();
		}
	});

	it("the day-25 re-mint meets the same `stepup`, not a sign-in; a recovery code clears it", async () => {
		const server = await createFastPathOAuth();
		try {
			await fetch(`${server.origin}/control?mode=success&session=stepup`);
			const access = await signIn(server.origin);
			const now = Date.now();
			const day = 24 * 60 * 60 * 1000;
			const old: TunnelSession = {
				grant: "old-grant",
				grantExpiresAt: now + 200_000,
				refreshHandle: "old-handle",
				refreshExpiresAt: now + 4 * day,
				hostname: HOST,
				tunnelId: "fixture-tunnel",
				mintedAt: now - 26 * day,
			};
			const manager = new TunnelSessionManager({
				oauthAccessToken: async () => access,
				apiBase: server.origin,
				initial: old,
			});
			await expect(manager.usableSession()).rejects.toMatchObject({
				failure: "stepup",
			});
			await submitTunnelStepUp(
				{
					hostname: HOST,
					oauthAccessToken: access,
					secret: { recoveryCode: "ABCD-EFGH" },
				},
				{ apiBase: server.origin },
			);
			const fresh = await manager.usableSession();
			expect(fresh.mintedAt).toBeGreaterThanOrEqual(now);
			const receipt = await fetch(`${server.origin}/receipt`).then((r) =>
				r.json(),
			);
			expect(receipt).toMatchObject({
				session_code: 2,
				stepup_required: 1,
				stepup_ok: 1,
				session_pkce_verified: 1,
			});
		} finally {
			await server.close();
		}
	});

	it("case D: a pre-step-up answer landing after the confirmation does not re-arm the record", async () => {
		const server = await createFastPathOAuth();
		try {
			await fetch(
				`${server.origin}/control?mode=success&session=stepup&holdCode=true`,
			);
			const access = await signIn(server.origin);
			const manager = new TunnelSessionManager({
				oauthAccessToken: async () => access,
				apiBase: server.origin,
			});
			const input = { tunnelId: "fixture-tunnel", hostname: HOST };
			/* The mint reaches the server before the confirmation and is held. */
			const late = manager.mint(input);
			const arrived = async () =>
				(await fetch(`${server.origin}/receipt`).then((r) => r.json()))
					.stepup_required === 1;
			for (let tick = 0; tick < 100 && !(await arrived()); tick += 1)
				await new Promise((resolve) => setTimeout(resolve, 10));
			await submitTunnelStepUp(
				{
					hostname: HOST,
					oauthAccessToken: access,
					secret: { code: "123456" },
				},
				{ apiBase: server.origin },
			);
			await fetch(`${server.origin}/release-code`);
			await expect(late).rejects.toMatchObject({ failure: "stepup" });
			/* The retry reaches the server and mints: no local refusal. */
			const session = await manager.mint(input);
			expect(session.hostname).toBe(HOST);
			const receipt = await fetch(`${server.origin}/receipt`).then((r) =>
				r.json(),
			);
			expect(receipt).toMatchObject({
				session_code: 2,
				stepup_required: 1,
				stepup_ok: 1,
				session_pkce_verified: 1,
			});
		} finally {
			await server.close();
		}
	});

	it("case E: another sign-in's token is not refused from this sign-in's record", async () => {
		const server = await createFastPathOAuth();
		try {
			await fetch(`${server.origin}/control?mode=success&session=stepup`);
			const access = await signIn(server.origin);
			const input = { tunnelId: "fixture-tunnel", hostname: HOST };
			const managerFor = (token: string) =>
				new TunnelSessionManager({
					oauthAccessToken: async () => token,
					apiBase: server.origin,
				});
			await expect(managerFor(access).mint(input)).rejects.toMatchObject({
				failure: "stepup",
			});
			await expect(managerFor(access).mint(input)).rejects.toMatchObject({
				failure: "stepup",
			});
			/* A different token goes to the server (this fixture accepts one
			 *  bearer, so its answer is the plain 401), instead of the record. */
			await expect(
				managerFor("another-sign-in").mint(input),
			).rejects.toMatchObject({ failure: "oauth", status: 401 });
			const receipt = await fetch(`${server.origin}/receipt`).then((r) =>
				r.json(),
			);
			expect(receipt).toMatchObject({ session_code: 1, stepup_required: 1 });
		} finally {
			await server.close();
		}
	});
});
