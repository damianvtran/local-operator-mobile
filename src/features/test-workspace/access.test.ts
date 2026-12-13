import { randomBytes, randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { validateCustomBaseUrl } from "@/connection";
import { validateCustomBaseUrl as validateBase } from "@/connection/profile";
import { TEST_ORIGIN } from "@/connection/reserved-origin.android";
import { runTunnelTest } from "@/features/auth/tunnel-test";
import { createConnectionStore } from "@/state/connection-store";
import {
	conversation,
	message,
	SELF,
	status,
	TENANT,
} from "@/team-bridge/__tests__/fixtures";
import { DEFAULT_TIMEOUT_MS } from "@/team-bridge/client";
import {
	readTeamBridgeDraft,
	writeTeamBridgeDraft,
} from "@/team-bridge/thread-drafts";
import { canEnterWorkspace, createTestAccess } from "./access";

// Exercise Metro's Android module choice, including the normal profile path.
vi.mock(
	"@/connection/reserved-origin",
	() => import("@/connection/reserved-origin.android"),
);

const redirect = (location: string) =>
	new Response(null, { status: 303, headers: { location } });
const denied = () => new Response(null, { status: 401 });
const ok = (result: unknown) => Response.json({ result });
function fixture(jar = new Map<string, string>()) {
	const pair = `__Host-review-companion=${randomBytes(32).toString("hex")}`;
	const loginResponse = () =>
		new Response(null, {
			status: 303,
			headers: {
				location: "/",
				"set-cookie": `${pair}; Path=/; Max-Age=7200; HttpOnly; Secure; SameSite=Strict`,
			},
		});
	const signals = new Map<string, AbortSignal>();
	const mutations: string[] = [];
	const passwords = [randomUUID(), randomUUID()] as const;
	const token = randomUUID();
	const calls: string[] = [];
	const grant = () =>
		Response.json({
			access_token: token,
			token_type: "Bearer",
			expires_in: 7200,
			account_id: SELF,
			tenant_id: TENANT,
			account_label: "Synthetic",
		});
	const room = conversation();
	const routes: Record<string, () => Response | Promise<Response>> = {
		"/login": loginResponse,
		"/api/sessions/sample/command": () =>
			Response.json({ ok: true, detail: "accepted" }),
		[`/v1/messaging/conversations/${room.id}/read`]: () =>
			ok({
				conversation_id: room.id,
				last_read_seq: 1,
				unread_count: 0,
				muted: false,
			}),
		"/api/models": () => Response.json({ models: [] }),
		"/api/sessions": () =>
			Response.json({ sessions: [], degraded: [], capabilities: {} }),
		"/v1/review/login": grant,
		"/v1/messaging/status": () => ok(status()),
		"/v1/messaging/unread": () => ok({ total: 0 }),
		"/v1/messaging/directory": () => ok({ members: [] }),
		"/v1/messaging/conversations": () => ok({ conversations: [room] }),
		[`/v1/messaging/conversations/${room.id}/messages`]: () =>
			ok({ messages: [message(1, SELF, "2026-11-01T14:30:00Z")] }),
		"/logout": () => redirect("/login"),
		"/v1/review/logout": () => new Response(null, { status: 204 }),
	};
	const transport: typeof fetch = async (input, init = {}) => {
		const url = new URL(String(input));
		const path = url.pathname;
		calls.push(path);
		expect(url.origin).toBe(TEST_ORIGIN);
		const headers = new Headers(init?.headers);
		if (init.signal) signals.set(path, init.signal);
		if (init.method !== "GET" && !path.includes("login")) mutations.push(path);
		// A platform jar is process-wide and survives offline exit. Model the
		// write independently of assertions swallowed by best-effort cleanup.
		if (init.credentials !== "omit") jar.set(path, "jar accessed");
		expect(init.credentials).toBe("omit");
		if (path.startsWith("/v1/")) {
			expect(headers.has("cookie")).toBe(false);
			expect(init?.redirect).toBe("error");
			if (path === "/v1/review/login") {
				expect(init.method).toBe("POST");
				expect(headers.has("authorization")).toBe(false);
				expect(init.body === JSON.stringify({ password: passwords[1] })).toBe(
					true,
				);
			} else
				expect(headers.get("authorization") === `Bearer ${token}`).toBe(true);
			if (path === "/v1/review/logout") {
				expect(init.method).toBe("POST");
				expect(init.body).toBeUndefined();
			}
		} else {
			expect(headers.get("origin")).toBe(TEST_ORIGIN);
			expect(headers.has("authorization")).toBe(false);
			expect(headers.get("cookie") === (path === "/login" ? null : pair)).toBe(
				true,
			);
			expect(init?.redirect).toBe(
				path.startsWith("/api/") ? "error" : "manual",
			);
			if (path === "/login") {
				expect(init?.method).toBe("POST");
				expect(
					String(init?.body) ===
						new URLSearchParams({ password: passwords[0] }).toString(),
				).toBe(true);
			} else
				expect(init?.method).toBe(path.endsWith("/command") ? "POST" : "GET");
		}
		const route = routes[path];
		if (!route) throw new Error("Unexpected request");
		return route();
	};
	const ended = vi.fn();
	const access = createTestAccess(transport, ended);
	return {
		calls,
		signals,
		mutations,
		loginResponse,
		routes,
		access,
		ended,
		grant,
		room,
		async login() {
			await access.companion(passwords[0]);
			return access.team(passwords[1]);
		},
	};
}

afterEach(() => {
	vi.useRealTimers();
});

describe("Android test workspace", () => {
	it("requires a settled signed-out state, not just an empty route", () => {
		const signedOut = {
			coldStartSettled: true,
			restoredAccount: false,
			radientSignedIn: false,
			radientAccountId: null,
			savedTunnel: null,
			discovering: false,
			busy: false,
			signInState: { kind: "idle" as const },
		};
		const state = createConnectionStore().getState();
		expect(canEnterWorkspace(signedOut, state)).toBe(true);
		for (const change of [
			{ coldStartSettled: false },
			{ busy: true },
			{ discovering: true },
			{ restoredAccount: true },
			{ radientSignedIn: true },
			{ radientAccountId: "ordinary" },
			{ signInState: { kind: "waiting-for-browser" as const } },
		]) {
			expect(canEnterWorkspace({ ...signedOut, ...change }, state)).toBe(false);
		}
		expect(
			canEnterWorkspace(signedOut, { ...state, computerId: "ordinary" }),
		).toBe(false);
		expect(
			canEnterWorkspace(signedOut, {
				...state,
				route: {
					mode: "custom",
					baseUrl: "https://ordinary.example",
					allowInsecure: false,
				},
			}),
		).toBe(false);
	});
	it("refuses ordinary profiles before any test, save or credential dispatch", async () => {
		const fetchImpl = vi.fn();
		for (const url of [
			TEST_ORIGIN,
			`${TEST_ORIGIN.toUpperCase()}.:443/login`,
			`${TEST_ORIGIN}:9443`,
			new URL(TEST_ORIGIN).hostname,
		]) {
			// The unmodified Node proof validator accepts this host. Only
			// Android's public app boundary adds the narrower refusal.
			for (const options of [
				undefined,
				{ allowInsecure: true },
				{ allowInsecure: false },
			]) {
				expect(validateBase(url, options).ok).toBe(true);
				expect(validateCustomBaseUrl(url, options)).toEqual({
					ok: false,
					code: "reserved-host",
				});
			}
			const result = await runTunnelTest(
				{ url, password: randomUUID(), allowInsecure: false },
				{ fetchImpl },
			);
			expect(result.verdict).toEqual({
				kind: "invalid",
				code: "reserved-host",
			});
			expect(result.route).toBeNull();
		}
		expect(fetchImpl).not.toHaveBeenCalled();
		expect(validateCustomBaseUrl("https://ordinary.example").ok).toBe(true);
	});
	it("binds stock stores to the opaque viewer, with no worker/device/other tenant path", async () => {
		const f = fixture();
		const { bridge } = await f.login();
		const { actions, store, hub } = bridge;
		expect(store.getState()).toMatchObject({
			gate: "open",
			selfAccountId: SELF,
			selectedTenantId: TENANT,
		});
		await actions.loadOrganization(TENANT);
		expect(store.getState().orgs[TENANT]?.conversations[0]?.id).toBe(f.room.id);
		await actions.loadThread(TENANT, f.room.id);
		expect(Object.values(store.getState().threads)[0]?.messages).toHaveLength(
			1,
		);
		const before = f.calls.length;
		const other = { accountId: "other", label: "Other" };
		await expect(
			actions.setBlocked("wrong", TENANT, other, true),
		).rejects.toThrow();
		await expect(
			actions.setBlocked(SELF, "wrong", other, true),
		).rejects.toThrow();
		await actions.setBlocked(SELF, TENANT, other, true);
		expect(store.getState().blocked.get(TENANT)).toEqual([other]);
		await actions.setBlocked(SELF, TENANT, other, false);
		expect(store.getState().blocked.get(TENANT)).toEqual([]);
		await expect(hub.directory("other")).rejects.toThrow();
		await expect(hub.unregisterDevice(randomUUID(), 1)).rejects.toThrow();
		await expect(
			hub.registerDevice({
				platform: "android",
				generation: 1,
				installId: randomUUID(),
				token: randomUUID(),
			}),
		).rejects.toThrow();
		await expect(hub.turnOff(TENANT)).rejects.toThrow();
		expect(f.calls).toHaveLength(before);
		writeTeamBridgeDraft("ordinary", "untouched");
		await f.access.exit();
		expect(readTeamBridgeDraft("ordinary").text).toBe("untouched");
		writeTeamBridgeDraft("ordinary", "");
		expect(f.ended).toHaveBeenCalledWith(false);
		expect(f.calls.slice(-2).sort()).toEqual(["/logout", "/v1/review/logout"]);
		expect(bridge.isActive()).toBe(false);
	});
	it.each([
		"/login",
		"/api/models",
		"/api/sessions",
		"/v1/review/login",
		"/v1/messaging/status",
	])("fails closed on a refusal at %s", async (path) => {
		const f = fixture();
		f.routes[path] = denied;
		await expect(f.login()).rejects.toThrow();
		await f.access.exit();
		expect(f.ended).toHaveBeenCalledWith(true);
		expect(f.calls.filter((p) => p === path)).toHaveLength(1);
	});
	it.each(["https://other.example/", "//other.example/", "/login"])(
		"does not follow a login redirect to %s",
		async (location) => {
			const f = fixture();
			f.routes["/login"] = () => redirect(location);
			await expect(f.login()).rejects.toThrow();
			await f.access.exit();
			expect(f.calls).toEqual(["/login"]);
		},
	);
	it.each([
		status({ available: false }),
		status({ tenants: [] }),
		status({
			tenants: [{ tenant_id: TENANT, tenant_name: "Example", eligible: false }],
		}),
		status({
			tenants: [{ tenant_id: "other", tenant_name: "Example", eligible: true }],
		}),
	])("rejects a wrong or ineligible membership", async (invalid) => {
		const f = fixture();
		f.routes["/v1/messaging/status"] = () => ok(invalid);
		await expect(f.login()).rejects.toThrow();
		await f.access.exit();
		expect(f.calls).not.toContain("/v1/messaging/unread");
		expect(f.calls).toContain("/v1/review/logout");
	});
	it("keeps every leg out of the platform jar, even on offline exit and relaunch", async () => {
		const jar = new Map([["ordinary", randomUUID()]]);
		const before = new Map(jar);
		const first = fixture(jar);
		const { relay } = await first.login();
		first.routes["/logout"] = first.routes["/v1/review/logout"] = () => {
			throw new Error("offline");
		};
		await first.access.exit();
		expect(first.calls.slice(-2).sort()).toEqual([
			"/logout",
			"/v1/review/logout",
		]);
		await expect(relay.models()).rejects.toThrow();
		expect(jar).toEqual(before);
		const next = fixture(jar);
		expect(next.calls).toEqual([]);
		await expect(next.access.team(randomUUID())).rejects.toThrow();
		await next.login();
		await next.access.exit();
		expect(jar).toEqual(before);
	});
	it.each(["missing", "foreign", "combined", "domain", "insecure"])(
		"refuses a %s companion session before any API call",
		async (variant) => {
			const f = fixture();
			f.routes["/login"] = () => {
				const response = f.loginResponse();
				const name = "set-cookie";
				const header = response.headers.get(name) ?? "";
				if (variant === "missing") response.headers.delete(name);
				if (variant === "foreign")
					response.headers.set(
						name,
						header.replace("__Host-review-companion", "other"),
					);
				if (variant === "combined") response.headers.append(name, header);
				if (variant === "domain")
					response.headers.set(name, `${header}; Domain=example.com`);
				if (variant === "insecure")
					response.headers.set(name, header.replace("; Secure", ""));
				return response;
			};
			await expect(f.login()).rejects.toThrow();
			await f.access.exit();
			expect(f.calls).toEqual(["/login"]);
		},
	);
	it.each([200, 401])(
		"fences an open Ask, read cursor and local block through delayed status %i",
		async (code) => {
			const f = fixture();
			const { relay, bridge, canMutate } = await f.login();
			const answer = () =>
				relay.command("sample", {
					op: "ask_respond",
					ask_id: "q",
					answers: { a: ["one"] },
				});
			const cursor = () => bridge.hub.markRead(TENANT, f.room.id, { seq: 1 });
			const block = () =>
				bridge.actions.setBlocked(
					SELF,
					TENANT,
					{ accountId: "other", label: "Other" },
					true,
				);
			const blocked = async () => {
				expect(canMutate()).toBe(false);
				await expect(answer()).rejects.toThrow();
				await expect(cursor()).rejects.toThrow();
				await expect(block()).rejects.toThrow();
				expect(f.mutations).toEqual([]);
			};
			f.access.suspend();
			await blocked();
			const entered = Promise.withResolvers<void>();
			const response = Promise.withResolvers<Response>();
			f.routes["/v1/messaging/status"] = () => {
				entered.resolve();
				return response.promise;
			};
			const resume = f.access.foreground();
			await entered.promise;
			await blocked();
			response.resolve(code === 200 ? ok(status()) : denied());
			await resume;
			if (code === 200) {
				expect(canMutate()).toBe(true);
				await answer();
				await cursor();
				await block();
				expect(f.mutations).toHaveLength(2);
			} else {
				expect(f.ended).toHaveBeenCalledWith(true);
				expect(canMutate()).toBe(false);
				await expect(answer()).rejects.toThrow();
				expect(f.mutations).toEqual(["/v1/review/logout"]);
			}
			await f.access.exit();
		},
	);
	it("requires a new status after every suspend, even with an older check pending", async () => {
		const f = fixture();
		const { canMutate } = await f.login();
		const path = "/v1/messaging/status";
		const first = Promise.withResolvers<Response>();
		const second = Promise.withResolvers<Response>();
		const entered = Promise.withResolvers<void>();
		f.routes[path] = () => {
			entered.resolve();
			return first.promise;
		};
		const earlier = f.access.foreground();
		await entered.promise;
		const previous = f.signals.get(path);
		f.access.suspend();
		expect(previous?.aborted).toBe(true);
		f.routes[path] = () => second.promise;
		const latest = f.access.foreground();
		first.resolve(ok(status()));
		await earlier;
		expect(canMutate()).toBe(false);
		expect(f.calls.filter((p) => p === path)).toHaveLength(3);
		second.resolve(ok(status()));
		await latest;
		expect(canMutate()).toBe(true);
		await f.access.exit();
	});
	it.each(["admission", "foreground"])(
		"aborts a partial status body at the existing deadline on %s",
		async (stage) => {
			vi.useFakeTimers();
			const f = fixture();
			if (stage === "foreground") await f.login();
			const entered = Promise.withResolvers<void>();
			const path = "/v1/messaging/status";
			f.routes[path] = () => {
				entered.resolve();
				// The reader ignores abort: the gate must settle independently.
				return new Response(
					new ReadableStream({
						start(controller) {
							controller.enqueue(new TextEncoder().encode('{"result":'));
						},
					}),
				);
			};
			const check =
				stage === "admission"
					? f.login().catch(() => null)
					: f.access.foreground();
			await entered.promise;
			await vi.advanceTimersByTimeAsync(DEFAULT_TIMEOUT_MS - 1);
			expect(f.ended).not.toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(1);
			await check;
			expect(f.signals.get(path)?.aborted).toBe(true);
			expect(f.ended).toHaveBeenCalledWith(true);
			await f.access.exit();
			expect(f.calls).toContain("/logout");
			expect(f.calls).toContain("/v1/review/logout");
		},
	);
	it("cancels a refusal without waiting for an error page", async () => {
		const f = fixture();
		await f.login();
		const cancel = vi.fn();
		f.routes["/v1/messaging/status"] = () =>
			new Response(new ReadableStream({ cancel }), { status: 503 });
		await f.access.foreground();
		expect(cancel).toHaveBeenCalledOnce();
		expect(f.signals.get("/v1/messaging/status")?.aborted).toBe(true);
		expect(f.ended).toHaveBeenCalledWith(true);
		await f.access.exit();
	});
	it("retires on an unsolicited Bridge status refusal even outside foreground verification", async () => {
		const f = fixture();
		const { bridge, canMutate } = await f.login();
		f.routes["/v1/messaging/status"] = () =>
			new Response(null, { status: 403 });
		await bridge.actions.checkStatus();
		expect(f.ended).toHaveBeenCalledWith(true);
		expect(canMutate()).toBe(false);
		await f.access.exit();
	});
	it("does not refresh or replay a revoked bearer on foreground", async () => {
		const f = fixture();
		await f.login();
		f.calls.length = 0;
		f.routes["/v1/messaging/status"] = denied;
		await f.access.foreground();
		await f.access.exit();
		expect(f.ended).toHaveBeenCalledWith(true);
		expect(f.calls.filter((p) => p === "/v1/messaging/status")).toHaveLength(1);
		expect(f.calls).not.toContain("/v1/review/login");
	});
	it("ignores a late 401 and old expiry, and never restores drafts or authorizes a replacement automatically", async () => {
		vi.useFakeTimers();
		const first = fixture();
		const { bridge, relay } = await first.login();
		await bridge.actions.setBlocked(
			SELF,
			TENANT,
			{ accountId: "other", label: "Other" },
			true,
		);
		const entered = Promise.withResolvers<void>();
		const answer = Promise.withResolvers<Response>();
		first.routes["/api/sessions"] = () => {
			entered.resolve();
			return answer.promise;
		};
		const stale = relay.sessions().catch(() => null);
		await entered.promise;
		await first.access.exit();
		await vi.advanceTimersByTimeAsync(1000);
		const next = fixture();
		expect(next.calls).toEqual([]);
		await expect(next.access.team(randomUUID())).rejects.toThrow();
		expect(next.calls).toEqual([]);
		const current = await next.login();
		expect(current.bridge.store.getState().blocked.get(TENANT)).toEqual([]);
		answer.resolve(denied());
		expect(await stale).toBeNull();
		await vi.advanceTimersByTimeAsync(7_199_000);
		expect(next.access.active()).toBe(true);
		expect(next.ended).not.toHaveBeenCalled();
		await next.access.exit();
	});
	it("cannot reopen on a successful check that crosses expiry", async () => {
		vi.useFakeTimers();
		const f = fixture();
		const { canMutate } = await f.login();
		await vi.advanceTimersByTimeAsync(7_200_000 - 1);
		const entered = Promise.withResolvers<void>();
		const response = Promise.withResolvers<Response>();
		const path = "/v1/messaging/status";
		f.routes[path] = () => {
			entered.resolve();
			return response.promise;
		};
		const resume = f.access.foreground();
		await entered.promise;
		await vi.advanceTimersByTimeAsync(1);
		expect(f.signals.get(path)?.aborted).toBe(true);
		response.resolve(ok(status()));
		await resume;
		expect(canMutate()).toBe(false);
		expect(f.ended).toHaveBeenCalledExactlyOnceWith(true);
		await f.access.exit();
	});
	it("ends both scopes at the earlier deadline even without a foreground event", async () => {
		vi.useFakeTimers();
		const f = fixture();
		await f.login();
		await vi.advanceTimersByTimeAsync(7_200_000);
		expect(f.access.active()).toBe(false);
		expect(f.calls).toContain("/v1/review/logout");
		expect(f.calls).toContain("/logout");
	});
	it.each(["/login", "/v1/review/login"])(
		"retires a pending %s and never logs out its successor",
		async (path) => {
			const f = fixture();
			const entered = Promise.withResolvers<void>();
			const deferred = Promise.withResolvers<Response>();
			f.routes[path] = () => {
				entered.resolve();
				return deferred.promise;
			};
			const old = f.login().catch(() => null);
			await entered.promise;
			const retiring = f.access.exit();
			const next = fixture();
			const newer = next.login();
			deferred.resolve(path === "/login" ? f.loginResponse() : f.grant());
			await retiring;
			expect(await old).toBeNull();
			await newer;
			expect(f.calls).toContain("/logout");
			if (path !== "/login") expect(f.calls).toContain("/v1/review/logout");
			expect(next.access.active()).toBe(true);
			expect(next.ended).not.toHaveBeenCalled();
			await next.access.exit();
		},
	);
});
