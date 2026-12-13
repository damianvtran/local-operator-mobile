import { z } from "zod";
import { createRelayClient } from "@/connection/client-factory";
import { TEST_ORIGIN } from "@/connection/reserved-origin.android";
import type { Connection } from "@/features/auth/connection-provider";
import { readWithDeadline } from "@/relay/platform-fetch";
import type { ConnectionSnapshot } from "@/state/connection-store";
import { createAvatarCache } from "@/team-bridge/avatars";
import type { BlockList, BlockStorage } from "@/team-bridge/blocks";
import { createHubClient, DEFAULT_TIMEOUT_MS } from "@/team-bridge/client";
import { eligibility } from "@/team-bridge/model";
import { createTeamBridgeStore } from "@/team-bridge/store";

/** A missing route alone does not imply signed out: OAuth discovery and a
 * cold restore both run before a computer has been selected. */
export function canEnterWorkspace(
	connection: Pick<
		Connection,
		| "coldStartSettled"
		| "restoredAccount"
		| "radientSignedIn"
		| "radientAccountId"
		| "savedTunnel"
		| "discovering"
		| "busy"
		| "signInState"
	>,
	state: ConnectionSnapshot,
) {
	return (
		connection.coldStartSettled &&
		!connection.restoredAccount &&
		!connection.radientSignedIn &&
		!connection.radientAccountId &&
		!connection.savedTunnel &&
		!connection.discovering &&
		!connection.busy &&
		connection.signInState.kind === "idle" &&
		state.phase === "signed-out" &&
		!state.route &&
		!state.computerId &&
		!state.accountLabel &&
		!state.tunnelId &&
		!state.discoveredComputers.length &&
		!state.computers.length
	);
}

// The dedicated server issues two independent two-hour sessions. Do not
// extend the earlier cookie deadline while the second password is entered.
const lifetimeSeconds = 7200;
const grantSchema = z.object({
	access_token: z.string().regex(/^\S+$/),
	token_type: z.literal("Bearer"),
	expires_in: z.literal(lifetimeSeconds),
	account_id: z.string().trim().min(1),
	tenant_id: z.string().trim().min(1),
	account_label: z.string().trim().min(1),
});
const unavailable = () => new Error("Test workspace unavailable");

// Only these stock operations belong to the hosted sandbox. In particular, no
// install id, device token, enrolment change or account photo crosses this seam.
const relayPath =
	/^\/api\/(?:models|asks|sessions(?:\/(?:start|events|resume|[^/]+\/(?:events|command|history|agents\/[^/]+)))?)$/;
const messagingPath =
	/^\/v1\/messaging\/(?:status|settings|directory|unread|conversations(?:\/[^/]+(?:\/(?:read|messages(?:\/[^/]+\/(?:replies|read|reactions\/[^/]+))?))?)?)$/;

function pinned(input: RequestInfo | URL) {
	if (typeof input !== "string" || !input.startsWith(`${TEST_ORIGIN}/`))
		throw unavailable();
	const url = new URL(input);
	if (url.origin !== TEST_ORIGIN || url.username || url.password || url.hash)
		throw unavailable();
	return url;
}

function requireRedirect(response: Response, path: string) {
	// Expo native manual mode exposes the first response without following it.
	// Never follow even a successful login; verify the cookie on the API instead.
	const location = response.headers.get("location");
	if (
		response.status !== 303 ||
		!location ||
		new URL(location, TEST_ORIGIN).href !== TEST_ORIGIN + path
	)
		throw unavailable();
}

// Expo Android forwards explicit request headers and exposes the manual 303's
// raw response headers even with CookieJar.NO_COOKIES. Accept only the one
// host-only session issued by reviewcompanion.server; never import a jar or
// replay attributes, a second cookie, or a cookie supplied by an API response.
const companionPair = /^__Host-review-companion=[a-f0-9]{64}$/;
function loginSession(response: Response) {
	requireRedirect(response, "/");
	const [pair, ...attributes] = (response.headers.get("set-cookie") ?? "")
		.split(";")
		.map((part) => part.trim());
	const expected = [
		"Path=/",
		`Max-Age=${lifetimeSeconds}`,
		"HttpOnly",
		"Secure",
		"SameSite=Strict",
	];
	if (
		!pair ||
		!companionPair.test(pair) ||
		attributes.length !== expected.length ||
		!expected.every((part) => attributes.includes(part))
	)
		throw unavailable();
	return pair;
}

function discard(response: Response) {
	// A refusal may never finish streaming. Never await its untrusted body.
	void response.body?.cancel().catch(() => undefined);
}

let owner: (() => void) | null = null;

// Supplementary device safety state belongs to this viewer + organization only.
// No SecureStore, shared block lists or sign-out cleanup in the hosted scope.
function isolatedBlocks(
	accountId: string,
	tenantId: string,
	assertWritable: () => void,
): BlockStorage {
	let people: BlockList = [];
	const read = (viewer: string, tenant: string) => {
		if (viewer !== accountId || tenant !== tenantId) throw unavailable();
		return people;
	};
	return {
		read: async (viewer, tenant) => read(viewer, tenant),
		async change(viewer, tenant, person, block) {
			assertWritable();
			const next = read(viewer, tenant).filter(
				(p) => p.accountId !== person.accountId,
			);
			if (block) next.push(person);
			people = next;
			return people;
		},
	};
}

/** One explicitly chosen workspace. No account accessor, router, profile,
 * persistence, push registration or production fallback is available here. */
export function createTestAccess(
	fetchImpl: typeof globalThis.fetch,
	ended: (failed: boolean) => void,
) {
	owner?.();
	let retired = false;
	let stage: "start" | "pending" | "bridge" | "open" = "start";
	let expires = Infinity;
	let expiry: ReturnType<typeof setTimeout> | undefined;
	let session: string | null = null;
	let token: string | null = null;
	let suspended = false;
	let revision = 0;
	const checks = new Set<AbortController>();
	let bridge: ReturnType<typeof connectBridge> | null = null;
	let pending: Promise<void> | undefined;
	let cleanup: Promise<void> | undefined;
	const active = () => !retired && Date.now() < expires;
	const assertCurrent = () => {
		if (!active()) {
			void exit(true);
			throw unavailable();
		}
	};

	// Native dialogs, delayed handlers and automatic read receipts share this
	// fence. The view mask alone cannot prevent a request leaving the device.
	const canMutate = () => active() && stage === "open" && !suspended;
	function assertWritable() {
		assertCurrent();
		if (!canMutate()) throw unavailable();
	}
	function suspend() {
		suspended = true;
		revision++;
		for (const check of checks) check.abort();
	}

	function expireBy(deadline: number) {
		expires = Math.min(deadline, expires);
		assertCurrent();
		clearTimeout(expiry);
		expiry = setTimeout(() => {
			void exit(true);
		}, expires - Date.now());
	}
	const relay = createRelayClient({
		route: { mode: "custom", baseUrl: TEST_ORIGIN, allowInsecure: false },
		assertCurrent,
		fetchImpl: async (input, init) => {
			const url = pinned(input);
			const headers = new Headers(init?.headers);
			const login = url.pathname === "/login";
			if (
				headers.has("authorization") ||
				headers.has("cookie") ||
				(login
					? init?.method !== "POST" ||
						stage !== "pending" ||
						!!session ||
						suspended
					: !relayPath.test(url.pathname) || !session)
			)
				throw unavailable();
			if (!login && init?.method !== "GET") assertWritable();
			headers.set("origin", TEST_ORIGIN);
			if (!login && session) headers.set("cookie", session);
			const response = await fetchImpl(input, {
				...init,
				headers,
				credentials: "omit",
				redirect: login ? "manual" : "error",
			});
			try {
				// A late success belongs only to this generation's logout.
				if (login) session = loginSession(response);
				else if (response.status === 401 || response.status === 403)
					void exit(true);
				else if (response.status >= 300 && response.status < 400)
					throw unavailable();
				assertCurrent();
				return response;
			} catch (error) {
				discard(response);
				throw error;
			}
		},
	});

	// Hub's usual timeout stops at headers. Buffer only this admission read
	// under the existing deadline, leaving parsing to the stock Hub client.
	// Cancelling Expo's stream alone need not cancel a blocked OkHttp call.
	async function readStatus(url: string, init: RequestInit) {
		const check = new AbortController();
		const abort = () => check.abort();
		checks.add(check);
		if (init.signal?.aborted) abort();
		else init.signal?.addEventListener("abort", abort, { once: true });
		try {
			const { body } = await readWithDeadline(
				fetchImpl,
				url,
				{ ...init, signal: check.signal },
				DEFAULT_TIMEOUT_MS,
				async (response) => {
					if (response.status !== 200 || !active() || check.signal.aborted) {
						discard(response);
						if (
							!check.signal.aborted &&
							(response.status === 401 || response.status === 403)
						)
							void exit(true);
						abort();
						throw unavailable();
					}
					return response.text();
				},
			);
			assertCurrent();
			if (check.signal.aborted) throw unavailable();
			return new Response(body);
		} finally {
			checks.delete(check);
			init.signal?.removeEventListener("abort", abort);
		}
	}

	function connectBridge(accountId: string, tenantId: string) {
		const accessToken = async () => (active() ? token : null);
		const client = createHubClient({
			baseUrl: TEST_ORIGIN,
			accessToken,
			refreshOnUnauthorized: false,
			fetchImpl: async (input, init) => {
				assertCurrent();
				const url = pinned(input);
				const headers = new Headers(init?.headers);
				const tenant =
					typeof init?.body === "string"
						? JSON.parse(init.body).tenant_id
						: url.searchParams.get("tenant_id");
				const accountRead =
					url.pathname === "/v1/messaging/status" ||
					url.pathname === "/v1/messaging/unread";
				if (
					!messagingPath.test(url.pathname) ||
					headers.has("cookie") ||
					!token ||
					headers.get("authorization") !== `Bearer ${token}` ||
					(!accountRead && tenant !== tenantId) ||
					(!url.pathname.startsWith("/v1/messaging/conversations") &&
						init?.method !== "GET")
				)
					throw unavailable();
				if (init?.method !== "GET") assertWritable();
				const options = {
					...init,
					credentials: "omit",
					redirect: "error",
				} as const;
				if (url.pathname === "/v1/messaging/status") {
					return readStatus(url.href, options);
				}
				const response = await fetchImpl(input, options);
				if (response.status === 401 || response.status === 403) void exit(true);
				if (!active() || (response.status >= 300 && response.status < 400)) {
					discard(response);
					throw unavailable();
				}
				return response;
			},
		});
		const hub = {
			...client,
			async status(signal?: AbortSignal) {
				const status = await client.status(signal);
				if (
					!status.available ||
					eligibility({ kind: "ok", status }) !== null ||
					status.tenants.length !== 1 ||
					status.tenants[0]?.tenant_id !== tenantId ||
					status.attachments?.enabled
				) {
					void exit(true);
					throw unavailable();
				}
				return status;
			},
		};
		let dismissed = false;
		const deps = {
			hub: () => hub,
			accessToken,
			isolatedViewer: { accountId, tenantId },
			blocks: isolatedBlocks(accountId, tenantId, assertWritable),
			dismissals: {
				has: async () => dismissed,
				set: async () => {
					assertWritable();
					dismissed = true;
				},
			},
		};
		return {
			...createTeamBridgeStore(deps),
			hub,
			avatars: createAvatarCache(),
		};
	}

	// A cancelled login can still return a grant. Wait for this generation
	// only, then detach the grant *before* attempting its best-effort revoke.
	async function logout() {
		if (!session) await pending?.catch(() => undefined);
		const pair = session;
		session = null;
		if (!pair) return;
		await readWithDeadline(
			fetchImpl,
			`${TEST_ORIGIN}/logout`,
			{
				method: "GET",
				headers: { origin: TEST_ORIGIN, cookie: pair },
				credentials: "omit",
				redirect: "manual",
			},
			DEFAULT_TIMEOUT_MS,
			async (response) => {
				discard(response);
				requireRedirect(response, "/login");
			},
		);
	}
	async function revoke() {
		if (!token) await pending?.catch(() => undefined);
		const grant = token;
		token = null;
		if (grant)
			await readWithDeadline(
				fetchImpl,
				`${TEST_ORIGIN}/v1/review/logout`,
				{
					method: "POST",
					headers: { authorization: `Bearer ${grant}` },
					credentials: "omit",
					redirect: "error",
				},
				DEFAULT_TIMEOUT_MS,
				async (response) => {
					discard(response);
					if (response.status !== 204) throw unavailable();
				},
			);
	}
	function exit(failed = false) {
		if (retired) return cleanup;
		retired = true;
		suspend();
		owner = null;
		clearTimeout(expiry);
		bridge?.actions.retire();
		bridge?.avatars.clear();
		// Local retirement is unconditional, even when the network has gone away.
		cleanup = Promise.allSettled([logout(), revoke()]).then(() => undefined);
		ended(failed);
		return cleanup;
	}
	owner = () => {
		void exit();
	};
	const verifyRelay = async () => {
		const [models, list] = await Promise.all([
			relay.models(),
			relay.sessions(),
		]);
		assertCurrent();
		return { models, list };
	};
	async function verify() {
		assertCurrent();
		if (!bridge) throw unavailable();
		const [data] = await Promise.all([
			verifyRelay(),
			// The store joins concurrent status reads. A resume must prove a
			// fresh status, not reuse an earlier, pre-background admission.
			stage === "open" ? bridge.hub.status() : bridge.actions.checkStatus(),
		]);
		const state = bridge.store.getState();
		if (
			state.gate !== "open" ||
			state.gateError ||
			!state.selfAccountId ||
			!state.selectedTenantId
		)
			throw unavailable();
		assertCurrent();
		void bridge.actions.refreshUnread();
		return { ...data, relay, bridge, canMutate };
	}
	return {
		exit,
		active,
		suspend,
		async companion(password: string) {
			assertCurrent();
			if (suspended || stage !== "start" || !password) throw unavailable();
			stage = "pending";
			try {
				const start = Date.now();
				pending = relay.login(password).then(({ signedIn }) => {
					if (!signedIn || !session) throw unavailable();
					expireBy(start + lifetimeSeconds * 1000);
				});
				await pending;
				await verifyRelay();
				stage = "bridge";
			} catch {
				void exit(true);
				throw unavailable();
			}
		},
		async team(password: string) {
			assertCurrent();
			if (suspended || stage !== "bridge" || !password) throw unavailable();
			stage = "pending";
			const start = Date.now();
			try {
				pending = readWithDeadline(
					fetchImpl,
					`${TEST_ORIGIN}/v1/review/login`,
					{
						method: "POST",
						credentials: "omit",
						redirect: "error",
						headers: { "content-type": "application/json" },
						body: JSON.stringify({ password }),
					},
					DEFAULT_TIMEOUT_MS,
					async (response) => {
						if (response.status !== 200) {
							discard(response);
							throw unavailable();
						}
						const parsed = grantSchema.safeParse(await response.json());
						if (!parsed.success) throw unavailable();
						return parsed.data;
					},
				).then(({ body }) => {
					token = body.access_token;
					expireBy(start + body.expires_in * 1000);
					bridge = connectBridge(body.account_id, body.tenant_id);
				});
				await pending;
				const data = await verify();
				stage = "open";
				return data;
			} catch {
				void exit(true);
				throw unavailable();
			}
		},
		async foreground() {
			suspend();
			const request = revision;
			try {
				assertCurrent();
				if (stage === "open") await verify();
				else if (stage === "bridge") await verifyRelay();
				else if (stage === "pending") throw unavailable();
				assertCurrent();
				if (request === revision) suspended = false;
			} catch {
				// A newer transition already cancelled this verification.
				if (request === revision) void exit(true);
			}
		},
	};
}

export type TestAccess = ReturnType<typeof createTestAccess>;
export type Workspace = Awaited<ReturnType<TestAccess["team"]>>;
