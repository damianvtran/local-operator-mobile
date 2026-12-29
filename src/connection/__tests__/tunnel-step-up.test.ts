/**
 * The tunnel mint's `401 stepup_required` and the step-up that answers it.
 *
 * The consequence each group guards: a `stepup_required` read as `oauth` is the
 * "Sign in again" loop (a re-sign-in reuses the console session and never asks
 * for a code); a background redial that ignores the recorded answer hammers
 * `/session/code` while the prompt is open; a double-submitted code burns one of
 * the ten attempts that revoke the whole sign-in.
 */

import { afterEach, describe, expect, it } from "vitest";
import {
	clearStepUpRequired,
	mintTunnelSession,
	STEPUP_NEGATIVE_CACHE_MS,
	submitTunnelStepUp,
	type TunnelSession,
	TunnelSessionError,
	TunnelSessionManager,
	TunnelStepUpError,
} from "@/connection";

const HOST = `${"a".repeat(32)}-lop.radienthq.com`;
const API = "https://api.example.test";
const STEPUP_BODY = {
	code: "stepup_required",
	error: "Confirm it's you to continue.",
	message: "Confirm it's you to continue.",
	max_age: 900,
	methods: ["totp", "recovery_code"],
};

let counter = 0;
function fakeCrypto() {
	return {
		randomBytes: (count: number) => {
			counter += 1;
			const out = new Uint8Array(count);
			for (let index = 0; index < count; index += 1)
				out[index] = (index * 31 + counter) % 256;
			return out;
		},
		sha256: async (input: Uint8Array) =>
			new Uint8Array(
				await crypto.subtle.digest("SHA-256", input as unknown as ArrayBuffer),
			),
	};
}

function json(
	body: unknown,
	status = 200,
	headers: Record<string, string> = {},
): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json", ...headers },
	});
}

type Call = { path: string; init: RequestInit | undefined };

function recording(
	handler: (path: string, init?: RequestInit) => Response | Promise<Response>,
) {
	const calls: Call[] = [];
	const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const path = new URL(String(input)).pathname;
		calls.push({ path, init });
		return handler(path, init);
	}) as typeof fetch;
	return { calls, fetchImpl };
}

const TOKENS = {
	access_token: "grant",
	refresh_token: "handle",
	expires_in: 300,
	refresh_expires_in: 30 * 86400,
};

afterEach(() => clearStepUpRequired());

describe("the mint's 401 stepup_required is its own failure", () => {
	it("classifies stepup_required as `stepup`, with only max_age and methods kept", async () => {
		const { fetchImpl } = recording(() => json(STEPUP_BODY, 401));
		const error = await mintTunnelSession(
			{ tunnelId: "tun_1", hostname: HOST, oauthAccessToken: "at" },
			{ fetchImpl, apiBase: API, crypto: fakeCrypto() },
		).catch((caught: unknown) => caught);
		expect(error).toBeInstanceOf(TunnelSessionError);
		expect(error).toMatchObject({
			failure: "stepup",
			status: 401,
			stepUp: { maxAgeSeconds: 900, methods: ["totp", "recovery_code"] },
		});
		/* The server's sentence is not carried as the message. */
		expect((error as Error).message).not.toContain("Confirm it's you");
	});

	it("reads the nested {error: {code}} shape too", async () => {
		const { fetchImpl } = recording(() =>
			json({ error: { code: "stepup_required" } }, 401),
		);
		await expect(
			mintTunnelSession(
				{ tunnelId: "tun_1", hostname: HOST, oauthAccessToken: "at" },
				{ fetchImpl, apiBase: API, crypto: fakeCrypto() },
			),
		).rejects.toMatchObject({
			failure: "stepup",
			stepUp: { maxAgeSeconds: null, methods: [] },
		});
	});

	it("keeps a plain 401 (no code, or another code) as `oauth`", async () => {
		for (const body of [{}, { code: "invalid_token" }, "not json"]) {
			clearStepUpRequired();
			const { fetchImpl } = recording(() =>
				typeof body === "string"
					? new Response(body, { status: 401 })
					: json(body, 401),
			);
			await expect(
				mintTunnelSession(
					{ tunnelId: "tun_1", hostname: HOST, oauthAccessToken: "at" },
					{ fetchImpl, apiBase: API, crypto: fakeCrypto() },
				),
			).rejects.toMatchObject({ failure: "oauth", status: 401 });
		}
	});
});

describe("a recorded stepup_required stands in for the next mint (negative cache)", () => {
	it("answers later mints of the same host without a request, for 60 s", async () => {
		let now = 1_000_000;
		const { calls, fetchImpl } = recording(() => json(STEPUP_BODY, 401));
		const deps = {
			fetchImpl,
			apiBase: API,
			crypto: fakeCrypto(),
			now: () => now,
		};
		const input = { tunnelId: "tun_1", hostname: HOST, oauthAccessToken: "at" };
		await expect(mintTunnelSession(input, deps)).rejects.toMatchObject({
			failure: "stepup",
		});
		await expect(
			mintTunnelSession({ ...input, hostname: HOST.toUpperCase() }, deps),
		).rejects.toMatchObject({ failure: "stepup" });
		now += STEPUP_NEGATIVE_CACHE_MS - 1;
		await expect(mintTunnelSession(input, deps)).rejects.toMatchObject({
			failure: "stepup",
		});
		expect(calls).toHaveLength(1);
		now += 1;
		await expect(mintTunnelSession(input, deps)).rejects.toMatchObject({
			failure: "stepup",
		});
		expect(calls).toHaveLength(2);
	});

	it("is per host: another computer still mints", async () => {
		const { calls, fetchImpl } = recording((path) =>
			path.endsWith("/session/code")
				? calls.length === 1
					? json(STEPUP_BODY, 401)
					: json({ msg: "ok", result: { code: "c" } })
				: json(TOKENS),
		);
		const deps = { fetchImpl, apiBase: API, crypto: fakeCrypto() };
		await expect(
			mintTunnelSession(
				{ tunnelId: "tun_1", hostname: HOST, oauthAccessToken: "at" },
				deps,
			),
		).rejects.toMatchObject({ failure: "stepup" });
		const other = `${"b".repeat(32)}-lop.radienthq.com`;
		await expect(
			mintTunnelSession(
				{ tunnelId: "tun_2", hostname: other, oauthAccessToken: "at" },
				deps,
			),
		).resolves.toMatchObject({ hostname: other, grant: "grant" });
	});

	it("is shared by every manager and by the day-25 re-mint", async () => {
		const now = 10 * 86_400_000;
		const { calls, fetchImpl } = recording(() => json(STEPUP_BODY, 401));
		const aged: TunnelSession = {
			grant: "old",
			grantExpiresAt: now + 200_000,
			refreshHandle: "h",
			refreshExpiresAt: now + 5 * 86_400_000,
			hostname: HOST,
			tunnelId: "tun_1",
			mintedAt: now - 26 * 86_400_000,
		};
		const make = () =>
			new TunnelSessionManager({
				oauthAccessToken: async () => "at",
				initial: aged,
				fetchImpl,
				apiBase: API,
				crypto: fakeCrypto(),
				now: () => now,
			});
		await expect(make().usableSession()).rejects.toMatchObject({
			failure: "stepup",
		});
		/* A route switch's new manager, a foreground warm-up: no new request. */
		await expect(make().usableSession()).rejects.toMatchObject({
			failure: "stepup",
		});
		await expect(
			make().mint({ tunnelId: "tun_1", hostname: HOST }),
		).rejects.toMatchObject({ failure: "stepup" });
		expect(calls.map((call) => call.path)).toEqual([
			"/v1/tunnels/session/code",
		]);
	});

	it("re-mints after the 30-day handle expired surface `stepup`, not `oauth`", async () => {
		const now = 40 * 86_400_000;
		const { fetchImpl } = recording(() => json(STEPUP_BODY, 401));
		const manager = new TunnelSessionManager({
			oauthAccessToken: async () => "at",
			initial: {
				grant: "old",
				grantExpiresAt: now - 1,
				refreshHandle: "h",
				refreshExpiresAt: now - 1,
				hostname: HOST,
				tunnelId: "tun_1",
				mintedAt: now - 31 * 86_400_000,
			},
			fetchImpl,
			apiBase: API,
			crypto: fakeCrypto(),
			now: () => now,
		});
		await expect(manager.usableSession()).rejects.toMatchObject({
			failure: "stepup",
		});
	});

	it("single-flights concurrent mints on one manager", async () => {
		let release: () => void = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const { calls, fetchImpl } = recording(async () => {
			await gate;
			return json(STEPUP_BODY, 401);
		});
		const manager = new TunnelSessionManager({
			oauthAccessToken: async () => "at",
			fetchImpl,
			apiBase: API,
			crypto: fakeCrypto(),
		});
		const first = manager.mint({ tunnelId: "tun_1", hostname: HOST });
		const second = manager.mint({ tunnelId: "tun_1", hostname: HOST });
		release();
		await expect(first).rejects.toMatchObject({ failure: "stepup" });
		await expect(second).rejects.toMatchObject({ failure: "stepup" });
		expect(calls).toHaveLength(1);
	});

	it("is per sign-in: a different OAuth token asks again (review R-MINOR-2)", async () => {
		const { calls, fetchImpl } = recording(() => json(STEPUP_BODY, 401));
		const deps = { fetchImpl, apiBase: API, crypto: fakeCrypto() };
		const input = { tunnelId: "tun_1", hostname: HOST, oauthAccessToken: "a" };
		await expect(mintTunnelSession(input, deps)).rejects.toMatchObject({
			failure: "stepup",
		});
		await expect(mintTunnelSession(input, deps)).rejects.toMatchObject({
			failure: "stepup",
		});
		expect(calls).toHaveLength(1);
		await expect(
			mintTunnelSession({ ...input, oauthAccessToken: "b" }, deps),
		).rejects.toMatchObject({ failure: "stepup" });
		expect(calls).toHaveLength(2);
		/* A revoke drops every record: the same token asks again. */
		clearStepUpRequired();
		await expect(mintTunnelSession(input, deps)).rejects.toMatchObject({
			failure: "stepup",
		});
		expect(calls).toHaveLength(3);
	});

	it("a pre-confirmation answer landing after a clear does not re-arm the record (review R-MINOR-1)", async () => {
		for (const clear of [
			() => clearStepUpRequired(HOST),
			() => clearStepUpRequired(),
		]) {
			clearStepUpRequired();
			let release: () => void = () => {};
			const gate = new Promise<void>((resolve) => {
				release = resolve;
			});
			let held = true;
			const { calls, fetchImpl } = recording(async (path) => {
				if (!path.endsWith("/session/code")) return json(TOKENS);
				if (held) {
					held = false;
					await gate;
					return json(STEPUP_BODY, 401);
				}
				return json({ msg: "ok", result: { code: "c" } });
			});
			const deps = { fetchImpl, apiBase: API, crypto: fakeCrypto() };
			const input = {
				tunnelId: "tun_1",
				hostname: HOST,
				oauthAccessToken: "at",
			};
			const late = mintTunnelSession(input, deps);
			await new Promise((resolve) => setTimeout(resolve, 0));
			clear();
			release();
			await expect(late).rejects.toMatchObject({ failure: "stepup" });
			await expect(mintTunnelSession(input, deps)).resolves.toMatchObject({
				grant: "grant",
			});
			expect(
				calls.filter((call) => call.path.endsWith("/session/code")),
			).toHaveLength(2);
		}
	});

	it("a proactive day-25 re-mint keeps serving and asks without blocking; an expired handle still blocks (review R-MINOR-3)", async () => {
		const now = 10 * 86_400_000;
		const { calls, fetchImpl } = recording(() => json(STEPUP_BODY, 401));
		const aged: TunnelSession = {
			grant: "old",
			grantExpiresAt: now + 200_000,
			refreshHandle: "h",
			refreshExpiresAt: now + 5 * 86_400_000,
			hostname: HOST,
			tunnelId: "tun_1",
			mintedAt: now - 26 * 86_400_000,
		};
		const asked: TunnelSessionError[] = [];
		const manager = new TunnelSessionManager({
			oauthAccessToken: async () => "at",
			initial: aged,
			fetchImpl,
			apiBase: API,
			crypto: fakeCrypto(),
			now: () => now,
			onStepUpRequired: (error) => asked.push(error),
		});
		await expect(manager.usableSession()).resolves.toBe(aged);
		await expect(manager.usableSession()).resolves.toBe(aged);
		expect(asked).toHaveLength(2);
		expect(asked[0]).toMatchObject({ failure: "stepup" });
		expect(calls).toHaveLength(1);
		const expired = new TunnelSessionManager({
			oauthAccessToken: async () => "at",
			initial: { ...aged, refreshExpiresAt: now - 1 },
			fetchImpl,
			apiBase: API,
			crypto: fakeCrypto(),
			now: () => now,
			onStepUpRequired: (error) => asked.push(error),
		});
		await expect(expired.usableSession()).rejects.toMatchObject({
			failure: "stepup",
		});
	});
});

describe("submitTunnelStepUp", () => {
	const submit = (
		handler: (path: string, init?: RequestInit) => Response,
		secret: { code: string } | { recoveryCode: string } = { code: "123456" },
	) => {
		const recorder = recording(handler);
		const result = submitTunnelStepUp(
			{ hostname: HOST, oauthAccessToken: "oauth-at", secret },
			{ fetchImpl: recorder.fetchImpl, apiBase: API },
		);
		return { ...recorder, result };
	};

	it("posts exactly one code with the same OAuth bearer, then the mint goes to the network again", async () => {
		/* Record a stepup_required first, so success has an entry to clear. */
		const before = recording(() => json(STEPUP_BODY, 401));
		await expect(
			mintTunnelSession(
				{ tunnelId: "tun_1", hostname: HOST, oauthAccessToken: "oauth-at" },
				{ fetchImpl: before.fetchImpl, apiBase: API, crypto: fakeCrypto() },
			),
		).rejects.toMatchObject({ failure: "stepup" });

		const { calls, result } = submit(() =>
			json({
				method: "totp",
				stepup_fresh_until: "2026-12-28T12:15:00Z",
				recovery_codes_left: 8,
			}),
		);
		await expect(result).resolves.toEqual({
			method: "totp",
			stepupFreshUntil: "2026-12-28T12:15:00Z",
			recoveryCodesLeft: 8,
		});
		expect(calls[0]?.path).toBe("/v1/auth/mfa/step-up");
		expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
			code: "123456",
		});
		expect(
			(calls[0]?.init?.headers as Record<string, string> | undefined)
				?.authorization,
		).toBe("Bearer oauth-at");

		const after = recording((path) =>
			path.endsWith("/session/code")
				? json({ msg: "ok", result: { code: "c" } })
				: json(TOKENS),
		);
		await expect(
			mintTunnelSession(
				{ tunnelId: "tun_1", hostname: HOST, oauthAccessToken: "oauth-at" },
				{ fetchImpl: after.fetchImpl, apiBase: API, crypto: fakeCrypto() },
			),
		).resolves.toMatchObject({ grant: "grant" });
		expect(after.calls.map((call) => call.path)).toEqual([
			"/v1/tunnels/session/code",
			"/v1/tunnels/session/token",
		]);
	});

	it("accepts the {msg, result} envelope and sends a recovery code as recovery_code", async () => {
		const { calls, result } = submit(
			() =>
				json({
					msg: "ok",
					result: { method: "recovery_code", recovery_codes_left: 3 },
				}),
			{ recoveryCode: "  abcd-efgh  " },
		);
		await expect(result).resolves.toEqual({
			method: "recovery_code",
			stepupFreshUntil: null,
			recoveryCodesLeft: 3,
		});
		expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
			recovery_code: "abcd-efgh",
		});
	});

	it("401 invalid_code carries attempts_left; code_replayed is marked", async () => {
		await expect(
			submit(() => json({ code: "invalid_code", attempts_left: 7 }, 401))
				.result,
		).rejects.toMatchObject({
			failure: "invalid-code",
			attemptsLeft: 7,
			replayed: false,
		});
		await expect(
			submit(() => json({ code: "code_replayed" }, 401)).result,
		).rejects.toMatchObject({ failure: "invalid-code", replayed: true });
		const bare = await submit(() =>
			json({ code: "invalid_code" }, 401),
		).result.catch((caught: unknown) => caught);
		expect(bare).toBeInstanceOf(TunnelStepUpError);
		expect((bare as TunnelStepUpError).attemptsLeft).toBeUndefined();
	});

	it("429 and mfa_locked are `locked`, with Retry-After or the body's retry_after", async () => {
		await expect(
			submit(() => json({}, 429, { "retry-after": "120" })).result,
		).rejects.toMatchObject({ failure: "locked", retryAfterMs: 120_000 });
		await expect(
			submit(() => json({ code: "mfa_locked", retry_after: 300 }, 403)).result,
		).rejects.toMatchObject({ failure: "locked", retryAfterMs: 300_000 });
		const unbounded = await submit(() =>
			json({ code: "mfa_locked", retry_after: 999_999 }, 423),
		).result.catch((caught: unknown) => caught);
		expect(unbounded).toMatchObject({ failure: "locked" });
		expect((unbounded as TunnelStepUpError).retryAfterMs).toBeUndefined();
	});

	it("403 reauth_required is `reauth`; other refusals are classified, never echoed", async () => {
		await expect(
			submit(() => json({ code: "reauth_required" }, 403)).result,
		).rejects.toMatchObject({ failure: "reauth", status: 403 });
		await expect(
			submit(() => json({ error: "boom" }, 503)).result,
		).rejects.toMatchObject({ failure: "unavailable", status: 503 });
		const other = await submit(() =>
			json({ error: "secret server words" }, 400),
		).result.catch((caught: unknown) => caught);
		expect(other).toMatchObject({ failure: "rejected", status: 400 });
		expect((other as Error).message).not.toContain("secret server words");
	});

	it("no answer is `network`, and the recorded stepup_required stays", async () => {
		const before = recording(() => json(STEPUP_BODY, 401));
		await expect(
			mintTunnelSession(
				{ tunnelId: "tun_1", hostname: HOST, oauthAccessToken: "at" },
				{ fetchImpl: before.fetchImpl, apiBase: API, crypto: fakeCrypto() },
			),
		).rejects.toMatchObject({ failure: "stepup" });
		const failing = (async () => {
			throw new TypeError("Network request failed");
		}) as typeof fetch;
		await expect(
			submitTunnelStepUp(
				{ hostname: HOST, oauthAccessToken: "at", secret: { code: "123456" } },
				{ fetchImpl: failing, apiBase: API },
			),
		).rejects.toMatchObject({ failure: "network" });
		/* Still cached: the mint is answered locally, no request. */
		await expect(
			mintTunnelSession(
				{ tunnelId: "tun_1", hostname: HOST, oauthAccessToken: "at" },
				{ fetchImpl: failing, apiBase: API, crypto: fakeCrypto() },
			),
		).rejects.toMatchObject({ failure: "stepup" });
	});

	it("single-flights concurrent submissions for one host (a double tap is one attempt)", async () => {
		let release: () => void = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const { calls, fetchImpl } = recording(async () => {
			await gate;
			return json({ method: "totp" });
		});
		const args = {
			hostname: HOST,
			oauthAccessToken: "at",
			secret: { code: "123456" },
		};
		const first = submitTunnelStepUp(args, { fetchImpl, apiBase: API });
		const second = submitTunnelStepUp(args, { fetchImpl, apiBase: API });
		release();
		await Promise.all([first, second]);
		expect(calls).toHaveLength(1);
		/* Settled flights do not linger: the next submission is a new request. */
		await submitTunnelStepUp(args, { fetchImpl, apiBase: API });
		expect(calls).toHaveLength(2);
	});
});
