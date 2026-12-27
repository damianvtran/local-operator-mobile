import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TranscriptEntry } from "@/contracts";
import { t } from "@/i18n";
import { resetLocationIdentityWarmForTests } from "@/location/identity-transport";
import {
	clearSessionLocationPrompt,
	locationStore,
	publishSseLocationPrompt,
} from "@/location/location-store";
import { resetInstallRecordForTests } from "@/notifications/install-id";
import { type DomShim, installDomShim } from "@/testing/dom-shim";
import { CONTROL } from "@/ui/a11y";

const UUID_HEADER_RE = /^[0-9a-f]{8}-[0-9a-f-]{27}$/;

const host = vi.hoisted(() => ({
	texts: [] as string[],
	buttons: [] as Array<{
		testID?: string;
		label?: string;
		disabled?: boolean;
		loading?: boolean;
		onPress?: () => void;
	}>,
}));

vi.hoisted(() => {
	(globalThis as unknown as { __DEV__: boolean }).__DEV__ = true;
});

vi.mock("react-native", () => ({
	View: ({ children }: { children?: ReactNode }) => children ?? null,
	Text: ({ children }: { children?: ReactNode }) => {
		if (typeof children === "string") host.texts.push(children);
		return children ?? null;
	},
	Pressable: ({ children }: { children?: ReactNode }) => children ?? null,
	Linking: { openURL: async () => {} },
	Platform: { OS: "ios" },
}));
vi.mock("@/ui/components", () => ({
	Button: (props: {
		testID?: string;
		label?: string;
		disabled?: boolean;
		loading?: boolean;
		onPress?: () => void;
	}) => {
		host.buttons.push(props);
		return null;
	},
}));
vi.mock("@/ui/components/button", () => ({
	Button: (props: {
		testID?: string;
		label?: string;
		disabled?: boolean;
		loading?: boolean;
		onPress?: () => void;
	}) => {
		host.buttons.push(props);
		return null;
	},
}));
vi.mock("@/ui/appearance", () => ({
	useTheme: () => ({ isDark: false }),
	useTokenColor: () => "#000000",
}));
vi.mock("@/features/auth/connection-provider", () => ({
	useConnection: () => ({ relay: () => null }),
}));
vi.mock("./transcript-image", () => ({
	TranscriptImage: () => null,
}));
vi.mock("expo-crypto", () => ({
	randomUUID: () => globalThis.crypto.randomUUID(),
}));
vi.mock("expo-secure-store", () => ({
	getItemAsync: async () => null,
	setItemAsync: async () => undefined,
	deleteItemAsync: async () => undefined,
}));
vi.mock("expo-location", () => ({
	getCurrentPositionAsync: async () => ({
		coords: { latitude: 43.65, longitude: -79.38, accuracy: 10 },
	}),
}));
vi.mock("../../operator-pairing/storage", () => ({
	defaultPairingStorage: async () => ({ read: async () => null }),
}));

import "@/location/local-identity";
import { RelayEndpoints } from "@/relay/endpoints";
import { RelayHttpClient } from "@/relay/http";
import { PlacesCard } from "./places-card";

let dom: DomShim;
let root: ReturnType<typeof createRoot>;

const SID = "sess-cancel-card";

const MEMORY = new Map<string, string>();
const store = {
	async getItemAsync(k: string) {
		return MEMORY.get(k) ?? null;
	},
	async setItemAsync(k: string, v: string) {
		MEMORY.set(k, v);
	},
	async deleteItemAsync(k: string) {
		MEMORY.delete(k);
	},
};

beforeEach(() => {
	dom = installDomShim();
	root = createRoot(dom.container as unknown as HTMLElement);
	host.texts.length = 0;
	host.buttons.length = 0;
	MEMORY.clear();
	resetInstallRecordForTests(store);
	resetLocationIdentityWarmForTests();
});

afterEach(async () => {
	clearSessionLocationPrompt(SID);
	await act(async () => root.unmount());
	dom.dispose();
});

function pendingEntry(requestId: string): TranscriptEntry {
	return {
		id: "entry-cancel-1",
		kind: "tool",
		tool_name: "places",
		details: {
			kind: "places_card",
			state: "pending",
			request_id: requestId,
			phase: "capturing_gps",
			target_label: "this phone",
		},
	} as unknown as TranscriptEntry;
}

const flush = async (ms = 40) => {
	await act(async () => {
		await new Promise((r) => setTimeout(r, ms));
	});
};

const latestCancelBtn = () =>
	[...host.buttons]
		.reverse()
		.find((b) => b.testID === CONTROL.placesCancelPending);

describe("R2-2 PlacesCard Cancel in-flight, warm pair headers and transient retry", () => {
	it("never clears optimistically, waits for slow warm, sends pair headers and clears on confirmation", async () => {
		const rid = "req-card-cancel-1";
		const calls: Array<{
			path: string;
			headers: Headers;
			body: Record<string, unknown>;
		}> = [];
		let releaseKeystore: () => void = () => {};
		let keystorePaused = false;
		const gate = new Promise<void>((resolve) => {
			releaseKeystore = resolve;
		});
		const slowStore = {
			async getItemAsync(k: string) {
				if (!keystorePaused) {
					keystorePaused = true;
					await gate;
				}
				return MEMORY.get(k) ?? null;
			},
			setItemAsync: store.setItemAsync,
			deleteItemAsync: store.deleteItemAsync,
		};
		resetInstallRecordForTests(slowStore);

		const fetchImpl = async (
			input: unknown,
			init?: { method?: string; headers?: HeadersInit; body?: BodyInit | null },
		): Promise<Response> => {
			const urlStr =
				typeof input === "string"
					? input
					: input instanceof URL
						? input.href
						: (input as Request).url;
			const path = new URL(urlStr).pathname;
			const body = init?.body
				? (JSON.parse(String(init.body)) as Record<string, unknown>)
				: {};
			calls.push({ path, headers: new Headers(init?.headers), body });
			if (path === "/api/sessions") {
				return new Response(
					JSON.stringify({
						sessions: [],
						capabilities: {
							location_sensor: {
								available: true,
								custody_enroll_endpoint: "/api/location-device/enroll",
							},
						},
					}),
					{ status: 200, headers: { "content-type": "application/json" } },
				);
			}
			if (path === "/api/location-device/enroll") {
				return new Response(
					JSON.stringify({
						ok: true,
						device_id: "card-row",
						install_id: body.install_id,
						device_key: "card-dk-1",
					}),
					{ status: 200, headers: { "content-type": "application/json" } },
				);
			}
			if (path === "/api/location-cancel") {
				return new Response(JSON.stringify({ ok: true, status: "cancelled" }), {
					status: 200,
					headers: { "content-type": "application/json" },
				});
			}
			return new Response("{}", { status: 200 });
		};

		const http = new RelayHttpClient({
			baseUrl: "https://tunnel.example.invalid",
			auth: async () => ({
				cookie: "session=placeholder",
				origin: "https://tunnel.example.invalid",
				credentials: "omit",
			}),
			fetchImpl: fetchImpl as unknown as ConstructorParameters<
				typeof RelayHttpClient
			>[0]["fetchImpl"],
		});
		const ep = new RelayEndpoints(http);

		// Publish live prompt into location store so non-optimistic clear is observable.
		publishSseLocationPrompt(SID, {
			version: 1,
			request_id: rid,
			nonce: "a".repeat(64),
			session_id: SID,
			kind: "fix",
			target_device_id: null,
			target_surface: "mobile",
			precision: "balanced",
			created_at: Math.floor(Date.now() / 1000),
			expires_at: Math.floor(Date.now() / 1000) + 120,
		});

		await act(async () =>
			root.render(
				<PlacesCard entry={pendingEntry(rid)} sessionId={SID} endpoints={ep} />,
			),
		);
		// Flush constructor-triggered initial warm so only Cancel's own work is measured after gate.
		await flush(30);
		calls.length = 0;

		act(() => latestCancelBtn()?.onPress?.());
		await flush(40);

		// While warm is still blocked on keystore gate: Cancel button shows loading/disabled,
		// local prompt is STILL present (never optimistic!), cancel POST not sent yet.
		const inflightBtn = latestCancelBtn();
		expect(inflightBtn?.disabled).toBe(true);
		expect(inflightBtn?.loading).toBe(true);
		expect(locationStore.getState().prompts[SID]).toBeTruthy();
		expect(calls.some((c) => c.path === "/api/location-cancel")).toBe(false);

		// Unblock keystore → warm completes (custody pair already cached from ctor warm OR minted now)
		await act(async () => {
			releaseKeystore();
			await gate;
		});
		await flush(80);

		const cancelCalls = calls.filter((c) => c.path === "/api/location-cancel");
		expect(cancelCalls.length).toBe(1);
		const c0 = cancelCalls[0];
		if (!c0) throw new Error("expected location-cancel call");
		expect(c0.headers.get("x-lop-device")).toBeTruthy();
		expect(c0.headers.get("x-lop-device-key")).toBe("card-dk-1");
		expect(c0.headers.get("x-lop-operator-device-id")).toBeNull();
		expect(c0.body.reason).toBe("cancelled");
		expect(c0.body.request_id).toBe(rid);
		expect(locationStore.getState().prompts[SID] ?? null).toBeNull();
	});

	it("cold-start cancel WITHOUT prior warm enrolls custody and sends verified pair", async () => {
		const rid = "req-card-cancel-cold";
		const enrollBodies: Array<Record<string, unknown>> = [];
		const cancelCalls: Array<{
			headers: Headers;
			body: Record<string, unknown>;
		}> = [];
		const fetchImpl = async (
			input: unknown,
			init?: { headers?: HeadersInit; body?: BodyInit | null },
		): Promise<Response> => {
			const urlStr =
				typeof input === "string"
					? input
					: input instanceof URL
						? input.href
						: (input as Request).url;
			const path = new URL(urlStr).pathname;
			const body = init?.body
				? (JSON.parse(String(init.body)) as Record<string, unknown>)
				: {};
			if (path === "/api/sessions") {
				return new Response(
					JSON.stringify({
						sessions: [],
						capabilities: {
							location_sensor: {
								available: true,
								custody_enroll_endpoint: "/api/location-device/enroll",
							},
						},
					}),
					{ status: 200 },
				);
			}
			if (path === "/api/location-device/enroll") {
				enrollBodies.push(body);
				return new Response(
					JSON.stringify({
						ok: true,
						device_id: "cold-row",
						install_id: body.install_id,
						device_key: "cold-dk-9",
					}),
					{ status: 200 },
				);
			}
			if (path === "/api/location-cancel") {
				cancelCalls.push({ headers: new Headers(init?.headers), body });
				return new Response(JSON.stringify({ ok: true, status: "cancelled" }), {
					status: 200,
				});
			}
			return new Response("{}", { status: 200 });
		};
		const http = new RelayHttpClient({
			baseUrl: "https://tunnel.example.invalid",
			auth: async () => ({
				cookie: "session=placeholder",
				origin: "https://tunnel.example.invalid",
				credentials: "omit",
			}),
			fetchImpl: fetchImpl as unknown as ConstructorParameters<
				typeof RelayHttpClient
			>[0]["fetchImpl"],
		});
		const ep = new RelayEndpoints(http);
		await act(async () =>
			root.render(
				<PlacesCard entry={pendingEntry(rid)} sessionId={SID} endpoints={ep} />,
			),
		);
		// Cancel immediately (does not matter whether ctor warm already ran: Cancel awaits same warm!)
		act(() => latestCancelBtn()?.onPress?.());
		await flush(80);
		expect(cancelCalls.length).toBe(1);
		expect(cancelCalls[0]?.headers.get("x-lop-device")).toMatch(UUID_HEADER_RE);
		expect(cancelCalls[0]?.headers.get("x-lop-device-key")).toBe("cold-dk-9");
		expect(enrollBodies.length).toBeLessThanOrEqual(1);
	});

	it("transient cancel failure keeps prompt open, shows cancel_failed and keeps Cancel working for retry", async () => {
		const rid = "req-card-cancel-2";
		publishSseLocationPrompt(SID, {
			version: 1,
			request_id: rid,
			nonce: "b".repeat(64),
			session_id: SID,
			kind: "fix",
			target_device_id: null,
			target_surface: "mobile",
			precision: "balanced",
			created_at: Math.floor(Date.now() / 1000),
			expires_at: Math.floor(Date.now() / 1000) + 120,
		});
		let attempt = 0;
		const fetchImpl = async (
			input: unknown,
			_init?: { body?: BodyInit | null },
		): Promise<Response> => {
			const urlStr =
				typeof input === "string"
					? input
					: input instanceof URL
						? input.href
						: (input as Request).url;
			const path = new URL(urlStr).pathname;
			if (path === "/api/sessions") {
				return new Response(
					JSON.stringify({ sessions: [], capabilities: {} }),
					{
						status: 200,
						headers: { "content-type": "application/json" },
					},
				);
			}
			if (path === "/api/location-cancel") {
				attempt += 1;
				if (attempt === 1) {
					return new Response(JSON.stringify({ error: "location_timeout" }), {
						status: 503,
						headers: { "content-type": "application/json" },
					});
				}
				return new Response(JSON.stringify({ ok: true, status: "cancelled" }), {
					status: 200,
					headers: { "content-type": "application/json" },
				});
			}
			return new Response("{}", { status: 200 });
		};
		const http = new RelayHttpClient({
			baseUrl: "https://tunnel.example.invalid",
			auth: async () => ({
				cookie: "session=placeholder",
				origin: "https://tunnel.example.invalid",
				credentials: "omit",
			}),
			fetchImpl: fetchImpl as unknown as ConstructorParameters<
				typeof RelayHttpClient
			>[0]["fetchImpl"],
		});
		const ep = new RelayEndpoints(http);

		await act(async () =>
			root.render(
				<PlacesCard entry={pendingEntry(rid)} sessionId={SID} endpoints={ep} />,
			),
		);
		act(() => latestCancelBtn()?.onPress?.());
		await flush(100);

		expect(attempt).toBe(1);
		expect(locationStore.getState().prompts[SID]).toBeTruthy();
		expect(host.texts).toContain(t("mobile.places.cancel_failed"));
		const afterFail = latestCancelBtn();
		expect(afterFail).toBeDefined();
		expect(afterFail?.disabled).not.toBe(true);
		expect(afterFail?.loading).not.toBe(true);

		act(() => afterFail?.onPress?.());
		await flush(100);
		expect(attempt).toBe(2);
		expect(locationStore.getState().prompts[SID] ?? null).toBeNull();
	});
});
