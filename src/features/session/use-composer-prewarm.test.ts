import { createServer } from "node:http";
import { act, createElement, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sessionStartCapabilitySchema } from "@/contracts/schemas";
import {
	noteStartTargetSupport,
	startTargetSupport,
} from "@/features/home/start-targets";
import { StartupCoordinator } from "@/features/new-session/startup-coordinator";
import { RelayEndpoints, RelayHttpClient } from "@/relay";
import { installDomShim } from "@/testing/dom-shim";
import { coldComposer, useComposerPrewarm } from "./use-composer-prewarm";

let auth = { scope: "synthetic", revision: 1 };
const listeners = new Set<(state: string) => void>();
vi.mock("@/connection/startup-authorization", () => ({
	getStartupAuthorization: () => auth,
}));
vi.mock("react-native", () => ({
	AppState: {
		currentState: "active",
		addEventListener: (_: string, handler: (state: string) => void) => {
			listeners.add(handler);
			return { remove: () => listeners.delete(handler) };
		},
	},
}));

let dom: ReturnType<typeof installDomShim>;
let root: ReturnType<typeof createRoot>;
let paint: FrameRequestCallback | undefined;
const authHeaders = () => ({
	cookie: null,
	origin: null,
	credentials: "omit" as const,
});
const supported = {
	session_start: sessionStartCapabilitySchema.parse({ prewarm: true }),
};
beforeEach(() => {
	paint = undefined;
	dom = installDomShim();
	root = createRoot(dom.container as Element);
	vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
		paint = callback;
		return 1;
	});
	vi.stubGlobal("cancelAnimationFrame", () => {
		paint = undefined;
	});
});
afterEach(async () => {
	await act(async () => root.unmount());
	dom.dispose();
	vi.unstubAllGlobals();
	vi.useRealTimers();
	expect(listeners.size).toBe(0);
});

it.each([
	["typing", false],
	["attachment", false],
	["typing", true],
	["attachment", true],
] as const)(
	"Home %s overlaps a held standby with real HTTP Start (late recovery: %s)",
	async (kind, recover) => {
		const calls: { path: string; method?: string; body: unknown }[] = [];
		const arrivals: number[] = [];
		const hinted = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const server = createServer(async (request, response) => {
			let data = "";
			for await (const chunk of request) data += chunk;
			const path = request.url ?? "";
			arrivals.push(performance.now());
			calls.push({ path, method: request.method, body: JSON.parse(data) });
			if (path === "/api/sessions/warm") {
				hinted.resolve();
				await release.promise;
			}
			response.writeHead(200, { "Content-Type": "application/json" });
			response.end(
				JSON.stringify(
					path === "/api/sessions/start"
						? { ok: true, pid: 123, session_id: "abcdef012345" }
						: { ok: true },
				),
			);
		});
		await new Promise<void>((resolve) =>
			server.listen(0, "127.0.0.1", resolve),
		);
		try {
			const address = server.address();
			if (!address || typeof address === "string")
				throw new Error("missing port");
			const resolveAuth = vi.fn(authHeaders);
			const loopback = new RelayHttpClient({
				baseUrl: `http://127.0.0.1:${address.port}`,
				auth: resolveAuth,
				fetchImpl: (...args) => fetch(...args),
			});
			const client = new RelayEndpoints(loopback, undefined, loopback);
			noteStartTargetSupport(client, startTargetSupport(supported));
			const send = vi.fn(async () => {});
			const owner = new StartupCoordinator("synthetic", {
				store: { load: async () => null, save: async () => {} },
				uuid: () => "00000000-0000-4000-8000-000000000001",
				isCurrent: () => true,
				start: (selection) => client.startSession(selection),
				send,
			});
			const selection = {
				cwd: "/synthetic",
				model_id: "fixture",
				agent: "fixture-agent",
			};
			await owner.configure(selection);
			function Home() {
				const { draft, phase } = useSyncExternalStore(
					owner.subscribe,
					owner.snapshot,
				);
				useComposerPrewarm({
					client,
					capabilities: supported,
					eligible: phase === "draft",
					editor: owner,
					draftEdited: owner.hasDraftEdits(),
					draft: draft.text,
					imageCount: draft.images.length,
					voicePhase: "idle",
				});
				return null;
			}
			await act(async () => root.render(createElement(Home)));
			expect(paint).toBeUndefined();
			// Optional recovery may complete after the very same editor mounted.
			// Restore the other content type so a real edit must still earn the hint.
			if (recover)
				await act(async () => {
					expect(
						await owner.restoreDraft(
							{
								text: kind === "attachment" ? "restored" : "",
								images:
									kind === "typing"
										? [{ mime_type: "image/png", data_b64: "Yg==" }]
										: [],
							},
							() => {},
						),
					).toBe(true);
				});
			expect(owner.hasDraftEdits()).toBe(false);
			expect(paint).toBeUndefined();
			expect(resolveAuth).not.toHaveBeenCalled();
			const images =
				kind === "attachment"
					? [{ mime_type: "image/png", data_b64: "YQ==" }]
					: owner.snapshot().draft.images;
			const text = kind === "typing" ? "予定 📝" : owner.snapshot().draft.text;
			const edit = performance.now();
			await act(async () => owner.edit(text, images));
			expect(owner.hasDraftEdits()).toBe(true);
			expect(paint).toBeDefined();
			paint?.(0);
			expect(resolveAuth).not.toHaveBeenCalled();
			await hinted.promise;
			expect(calls).toEqual([
				{ method: "POST", path: "/api/sessions/warm", body: {} },
			]);
			expect(owner.snapshot().sessionId).toBeNull();
			// Release subsequent frames too: photo admission has its own paint fence.
			vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
				setTimeout(() => callback(performance.now()), 0),
			);
			const tap = performance.now();
			await act(async () => {
				await owner.enqueue();
				await owner.settled();
			});
			expect(calls[1]).toEqual({
				method: "POST",
				path: "/api/sessions/start",
				body: selection,
			});
			expect(send).toHaveBeenCalledOnce();
			expect(owner.snapshot().sessionId).toBe("abcdef012345");
			const [hint, start] = arrivals;
			if (hint === undefined || start === undefined)
				throw new Error("missing request");
			console.log(
				`${kind}: edit → hint ${(hint - edit).toFixed(1)} ms; Send → Start ${(start - tap).toFixed(1)} ms with hint response held`,
			);
		} finally {
			release.resolve();
			server.closeAllConnections();
			await new Promise<void>((resolve) => server.close(() => resolve()));
		}
	},
);

function Host(props: Parameters<typeof useComposerPrewarm>[0]) {
	useComposerPrewarm(props);
	return null;
}
const render = (
	client: RelayEndpoints,
	composing: boolean | string,
	eligible = true,
	prewarm?: boolean,
) =>
	act(async () =>
		root.render(
			createElement(Host, {
				client,
				eligible,
				editor: client,
				draftEdited: true,
				draft:
					typeof composing === "string" ? composing : composing ? "input" : "",
				imageCount: 0,
				voicePhase: "idle",
				capabilities: { session_start: { prewarm } },
			}),
		),
	);
const fixture = (status = 200) => {
	const post = vi.fn(async () =>
		Response.json({ ok: status === 200 }, { status }),
	);
	const http = new RelayHttpClient({
		baseUrl: "https://relay.invalid",
		auth: authHeaders,
		fetchImpl: post,
	});
	const client = new RelayEndpoints(http, undefined, http);
	noteStartTargetSupport(client, startTargetSupport(supported));
	return { client, post };
};

it("does not warm any live owner even with an earlier ended projection", () => {
	for (const live_state of ["idle", "attached", "busy", "wedged"] as const)
		expect(coldComposer(true, { live_state })).toBe(false);
	expect(coldComposer(true, { live_state: "", running: true })).toBe(false);
	expect(coldComposer(false, { live_state: "" })).toBe(false);
	expect(coldComposer(true, { live_state: "" })).toBe(true);
});

it("waits for a real nonblank edit, even after restoration and late opt-in", async () => {
	const { client } = fixture();
	await render(client, "saved draft", true, true);
	expect(paint).toBeUndefined();
	await render(client, "  \n", true, true);
	expect(paint).toBeUndefined();
	await render(client, "未", true, false);
	await render(client, "未", true, true);
	expect(paint).toBeUndefined();
	await render(client, "未来", true, true);
	expect(paint).toBeDefined();
});

it("fast Send withdraws a hint still awaiting authentication", async () => {
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	const pending = Promise.withResolvers<ReturnType<typeof authHeaders>>();
	const post = vi.fn(async () =>
		Response.json({ ok: true, pid: 123, session_id: "abcdef012345" }),
	);
	const baseUrl = "https://relay.invalid";
	const normal = new RelayHttpClient({
		baseUrl,
		auth: authHeaders,
		fetchImpl: post,
	});
	const delayed = vi.fn(() => pending.promise);
	const passive = new RelayHttpClient({
		baseUrl,
		auth: delayed,
		fetchImpl: post,
	});
	const client = new RelayEndpoints(normal, undefined, passive);
	noteStartTargetSupport(client, startTargetSupport(supported));
	await render(client, false, true, true);
	await render(client, true, true, true);
	paint?.(0);
	await vi.advanceTimersByTimeAsync(1);
	expect(delayed).toHaveBeenCalledOnce();
	await render(client, false, false, true);
	await expect(client.startSession({})).resolves.toMatchObject({
		session_id: "abcdef012345",
	});
	pending.resolve(authHeaders());
	await vi.runAllTimersAsync();
	expect(post).toHaveBeenCalledOnce();
});

it.each([undefined, false, true])(
	"requires explicit support (%s) and a visible cold visit",
	async (flag) => {
		const { client } = fixture();
		await render(client, false, false, flag);
		await render(client, true, false, flag);
		expect(paint).toBeUndefined();
		await render(client, false, true, flag);
		await render(client, true, true, flag);
		expect(!!paint).toBe(flag === true);
	},
);

it.each(["blur", "background", "device", "account", "clear", "capability"])(
	"withdraws scheduled work on %s",
	async (reason) => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
		const { client, post } = fixture();
		const other = fixture();
		await render(client, false, true, true);
		await render(client, true, true, true);
		expect(paint).toBeDefined();
		paint?.(0);
		if (reason === "background")
			for (const listener of listeners) listener("background");
		if (reason === "account")
			auth = { scope: "other", revision: auth.revision + 1 };
		if (reason === "capability") noteStartTargetSupport(client, null);
		if (reason === "device") await render(other.client, true, true, true);
		if (reason === "blur") await render(client, true, false, true);
		if (reason === "clear") await render(client, false, true, true);
		paint?.(1);
		await vi.runAllTimersAsync();
		expect(post).not.toHaveBeenCalled();
		expect(other.post).not.toHaveBeenCalled();
	},
);

it.each([200, 404, 405, 503])(
	"coalesces bursts without refreshing or retrying after %i",
	async (status) => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
		const { client, post } = fixture(status);
		const burst = async () => {
			await render(client, false, true, true);
			for (let i = 1; i <= 12; i++)
				await render(client, "a".repeat(i), true, true);
			paint?.(0);
			await vi.advanceTimersByTimeAsync(1);
		};
		await burst();
		await burst();
		await vi.advanceTimersByTimeAsync(90_000);
		expect(post).toHaveBeenCalledOnce();
		await burst();
		expect(post).toHaveBeenCalledTimes(
			status === 404 || status === 405 ? 1 : 2,
		);
	},
);
