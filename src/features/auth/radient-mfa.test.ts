import { createServer } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	discoverComputers,
	mintTunnelSession,
	OAUTH_ACCESS_DENIED_MESSAGE,
	RadientAuthError,
	radientMfaCopy,
	refreshRadientTokens,
	signInWithRadient,
	TunnelSessionError,
} from "@/connection";
import { resetLocaleSource, setLocaleSource, t } from "@/i18n";
import { createHubClient } from "@/team-bridge/client";
import { carryOutRestore } from "./radient-restore";
import { beginRadientSignIn, type SignInState } from "./radient-sign-in";
import {
	homeNamedRefusal,
	refusalFromError,
	tunnelSessionRelayError,
} from "./refusal";

vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));

afterEach(() => {
	resetLocaleSource();
});

describe("Radient Org MFA mobile copy and flow (RFC S4c)", () => {
	it("surfaces exact RFC §8.4 mobile copy for both MFA subtypes and _generic fallbacks", () => {
		expect(
			radientMfaCopy({
				subtype: "mfa_enrollment_required",
				orgName: "Acme Corp",
			}),
		).toEqual({
			title: "Set up two-step verification",
			body: "Acme Corp requires two-step verification. Sign in to Radient to set up an authenticator app and reconnect.",
		});

		expect(
			radientMfaCopy({
				subtype: "mfa_enrollment_required",
				orgName: null,
			}),
		).toEqual({
			title: "Set up two-step verification",
			body: "Your organization requires two-step verification. Sign in to Radient to set up an authenticator app and reconnect.",
		});

		expect(
			radientMfaCopy({
				subtype: "mfa_reauth_required",
				orgName: "Acme Corp",
			}),
		).toEqual({
			title: "Sign in with two-step verification",
			body: "Acme Corp requires a sign-in verified with two-step verification. Sign in again with your authenticator code to reconnect.",
		});

		expect(
			radientMfaCopy({
				subtype: "mfa_reauth_required",
				orgName: null,
			}),
		).toEqual({
			title: "Sign in with two-step verification",
			body: "Your organization requires a sign-in verified with two-step verification. Sign in again with your authenticator code to reconnect.",
		});

		expect(t("mobile.signin.panel.browser_cancelled")).toBe(
			OAUTH_ACCESS_DENIED_MESSAGE,
		);
	});

	it("renders localized MFA copy when the active locale changes", () => {
		setLocaleSource(() => "fr");
		const frCopy = radientMfaCopy({
			subtype: "mfa_enrollment_required",
			orgName: "Acme Corp",
		});
		expect(frCopy.title).not.toBe("Set up two-step verification");
		expect(frCopy.body).toContain("Acme Corp");
		expect(frCopy.body).toContain("Radient");
	});

	it("classifies ?error=access_denied as a browser cancellation rather than a failure", async () => {
		const states: SignInState[] = [];
		const result = await beginRadientSignIn({
			onState: (state) => states.push(state),
			browser: {
				returnsCallback: true,
				open: async (authorizeUrl) => {
					const state = new URL(authorizeUrl).searchParams.get("state") ?? "";
					return `http://127.0.0.1:54549/callback?error=access_denied&state=${state}`;
				},
				dismiss: async () => undefined,
			},
		});

		expect(result).toEqual({
			ok: false,
			state: { kind: "cancelled", reason: "access_denied" },
			retryable: true,
		});
		expect(states.at(-1)).toEqual({
			kind: "cancelled",
			reason: "access_denied",
		});
	});

	it("keeps sheet dismissal as an ordinary cancellation without access_denied reason", async () => {
		const result = await beginRadientSignIn({
			browser: {
				returnsCallback: true,
				open: async () => null,
				dismiss: async () => undefined,
			},
		});
		expect(result).toEqual({
			ok: false,
			state: { kind: "cancelled" },
			retryable: true,
		});
	});

	it("propagates MFA subtype and sanitized org_name through cold-start restore", async () => {
		let cleared = false;
		const outcome = await carryOutRestore({
			readOauth: async () => ({
				access: "expired-at",
				refresh: "rt-1",
				expires_at: Date.now() - 60_000,
				scope: "openid profile email offline_access",
				token_type: "Bearer",
				account_label: "member@example.com",
			}),
			writeOauth: async () => undefined,
			clearOauth: async () => {
				cleared = true;
			},
			refresh: async () => {
				throw new RadientAuthError("invalid_grant", "MFA required", 401, {
					mfaSubtype: "mfa_enrollment_required",
					orgName: "Acme Corp",
				});
			},
			discover: async () => {
				throw new Error("discover must not run after invalid_grant");
			},
		});

		expect(cleared).toBe(true);
		expect(outcome.restored).toBe(false);
		expect(outcome.refusal).toEqual({
			surface: "sign-in",
			message: "Your Radient session expired.",
			mfa: { subtype: "mfa_enrollment_required", orgName: "Acme Corp" },
		});
	});

	it("maps MFA sign-in refusals (store metadata and 403 tunnel mint) into RefusalSurface copy and Home named refusal", () => {
		const fromStore = refusalFromError({
			error: null,
			surface: "sign-in",
			detail: "Your Radient session expired.",
			retryAfterMs: null,
			subject: "Radient",
			mfaRequirement: {
				subtype: "mfa_enrollment_required",
				orgName: "Acme Corp",
			},
		});
		expect(fromStore?.kind).toBe("sign-in");
		expect(fromStore?.remedy).toBeNull();
		expect(fromStore?.copy).toMatchObject({
			cause: "mfa-enrollment-required",
			title: "Set up two-step verification",
			body: "Acme Corp requires two-step verification. Sign in to Radient to set up an authenticator app and reconnect.",
			actions: [{ id: "sign-in", label: "Sign in with Radient" }],
		});
		expect(homeNamedRefusal("auth", fromStore)).toBe(fromStore);

		const tunnelError = tunnelSessionRelayError(
			new TunnelSessionError(
				"oauth",
				"two-step verification required",
				403,
				undefined,
				{ subtype: "mfa_reauth_required", orgName: null },
			),
		);
		const fromTunnel = refusalFromError({
			error: tunnelError,
			surface: tunnelError.surface,
			detail: tunnelError.detail ?? null,
			retryAfterMs: null,
			subject: "Studio Mac",
		});
		expect(fromTunnel?.kind).toBe("sign-in");
		expect(fromTunnel?.detail).toBeNull();
		expect(fromTunnel?.remedy).toBeNull();
		expect(fromTunnel?.copy).toMatchObject({
			cause: "mfa-reauth-required",
			title: "Sign in with two-step verification",
			body: "Your organization requires a sign-in verified with two-step verification. Sign in again with your authenticator code to reconnect.",
			actions: [{ id: "sign-in", label: "Sign in with Radient" }],
		});
		expect(homeNamedRefusal("auth", fromTunnel)).toBe(fromTunnel);

		/* Ordinary sign-in expiry without MFA keeps the default copy (copy: null). */
		const plain = refusalFromError({
			error: null,
			surface: "sign-in",
			detail: "Your Radient session expired.",
			retryAfterMs: null,
			subject: "Studio Mac",
		});
		expect(plain?.kind).toBe("sign-in");
		expect(plain?.copy).toBeNull();
		expect(homeNamedRefusal("auth", plain)).toBeNull();
	});

	it("exercises real HTTP endpoints end-to-end for 401 MFA refresh, 403 org_mfa_*, and ?error=access_denied", async () => {
		const server = createServer((req, res) => {
			const url = new URL(req.url ?? "/", "http://127.0.0.1");
			if (url.pathname === "/authorize") {
				const redirectUri = url.searchParams.get("redirect_uri") ?? "";
				const state = url.searchParams.get("state") ?? "";
				res.writeHead(302, {
					location: `${redirectUri}?error=access_denied&state=${encodeURIComponent(state)}`,
				});
				res.end();
				return;
			}
			if (url.pathname === "/v1/auth/oauth/token") {
				res.writeHead(401, {
					"content-type": "application/json",
					"cache-control": "no-store",
				});
				res.end(
					JSON.stringify({
						error: "invalid_grant",
						error_subtype: "mfa_enrollment_required",
						error_description: "Organization requires two-step verification",
						org_name: "\u001b[31mNorthwind\u202E Co",
					}),
				);
				return;
			}
			if (url.pathname === "/v1/tunnels") {
				res.writeHead(403, { "content-type": "application/json" });
				res.end(
					JSON.stringify({
						code: "org_mfa_reauth_required",
						details: { tenant_id: "tnt_1", org_name: "Northwind Co" },
					}),
				);
				return;
			}
			if (url.pathname === "/v1/tunnels/session/code") {
				res.writeHead(403, { "content-type": "application/json" });
				res.end(
					JSON.stringify({
						code: "org_mfa_enrollment_required",
						details: { tenant_id: "tnt_1", org_name: "Northwind Co" },
					}),
				);
				return;
			}
			if (url.pathname === "/v1/messaging/conversations") {
				res.writeHead(403, { "content-type": "application/json" });
				res.end(
					JSON.stringify({
						error: "Two-step verification required",
						code: "org_mfa_reauth_required",
						details: { tenant_id: "tnt_1", org_name: "Northwind Co" },
					}),
				);
				return;
			}
			res.writeHead(404);
			res.end();
		});

		await new Promise<void>((resolve) =>
			server.listen(0, "127.0.0.1", resolve),
		);
		const addr = server.address();
		if (!addr || typeof addr === "string") throw new Error("missing port");
		const origin = `http://127.0.0.1:${addr.port}`;

		try {
			/* 1. Real HTTP 401 invalid_grant + mfa_enrollment_required + ANSI/BiDi org_name */
			await expect(
				refreshRadientTokens(
					{
						access: "old-at",
						refresh: "old-rt",
						expires_at: 0,
						scope: "openid profile email offline_access",
						token_type: "Bearer",
						account_label: null,
					},
					{ tokenUrl: `${origin}/v1/auth/oauth/token` },
				),
			).rejects.toMatchObject({
				failure: "invalid_grant",
				status: 401,
				mfaSubtype: "mfa_enrollment_required",
				orgName: "Northwind Co",
			});

			/* 2. Real HTTP 403 org_mfa_reauth_required on /v1/tunnels */
			const discovery = await discoverComputers({
				accessToken: () => "at",
				baseUrl: origin,
			});
			expect(discovery).toEqual({
				kind: "unauthorized",
				mfa: { subtype: "mfa_reauth_required", orgName: "Northwind Co" },
				preserveGrant: true,
			});

			/* 3. Real HTTP 403 org_mfa_enrollment_required on /v1/tunnels/session/code */
			await expect(
				mintTunnelSession(
					{
						tunnelId: "tun_1",
						hostname: `${"a".repeat(32)}-lop.radienthq.com`,
						oauthAccessToken: "at",
					},
					{ apiBase: origin },
				),
			).rejects.toMatchObject({
				failure: "oauth",
				status: 403,
				mfa: { subtype: "mfa_enrollment_required", orgName: "Northwind Co" },
			});

			/* 4. Real HTTP 403 org_mfa_reauth_required on Team Bridge /v1/messaging/conversations */
			const hub = createHubClient({
				accessToken: async () => "at",
				baseUrl: origin,
			});
			await expect(hub.listConversations("tnt_1")).rejects.toMatchObject({
				kind: "refused",
				status: 403,
				code: "org_mfa_reauth_required",
				mfa: { subtype: "mfa_reauth_required", orgName: "Northwind Co" },
				message:
					"Northwind Co requires a sign-in verified with two-step verification. Sign in again with your authenticator code to reconnect.",
			});

			/* 5. Real HTTP 302 ?error=access_denied through beginRadientSignIn */
			const cancelResult = await beginRadientSignIn({
				browser: {
					returnsCallback: true,
					prepareRedirect: async () => "http://127.0.0.1:54549/callback",
					open: async (url) =>
						(await fetch(url, { redirect: "manual" })).headers.get("location"),
					dismiss: async () => undefined,
				},
				signIn: (deps) =>
					signInWithRadient({
						...deps,
						authorizeUrl: `${origin}/authorize`,
						tokenUrl: `${origin}/v1/auth/oauth/token`,
					}),
			});
			expect(cancelResult).toEqual({
				ok: false,
				state: { kind: "cancelled", reason: "access_denied" },
				retryable: true,
			});
		} finally {
			server.closeAllConnections();
			await new Promise<void>((resolve) => server.close(() => resolve()));
		}
	});
});
