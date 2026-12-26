// biome-ignore-all lint/style/noNonNullAssertion: root is mounted in beforeEach before every render.
import { p256 } from "@noble/curves/nist.js";
import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "@/i18n";
import { type DomShim, installDomShim } from "@/testing/dom-shim";
import { CONTROL, SURFACE } from "@/ui/a11y";
import { base64UrlEncode, encodePoint, hexToBytes } from "../crypto";
import type { PairingEndpoints } from "../pair-flow";
import { UNAVAILABLE_POLL_MS } from "../pair-flow";

/* REAL `useOperatorPairing` + REAL `OperatorPairScreen` mounted together, with
 * real intervals/timers (fake clock) and a scripted relay at the network edge.
 * Unlike a hook-mock test, `start()` here really flips `state.kind` to `checking`
 * and unmounts `unavailable` JSX — so duplicate pollers, flashes, background
 * polling and live-region churn cannot hide behind a passive mock. */

const h = vi.hoisted(() => {
	const scalar = (() => {
		const b = new Uint8Array(32);
		b[31] = 2;
		return b;
	})();
	return {
		os: "ios",
		focused: true,
		texts: new Map<string, Record<string, unknown>>(),
		buttons: new Map<string, Record<string, unknown>>(),
		headings: new Map<string, Record<string, unknown>>(),
		announce: vi.fn(),
		router: { back: vi.fn(), replace: vi.fn(), canGoBack: vi.fn(() => true) },
		secure: new Map<string, string>(),
		key: { scalar },
		app: {
			currentState: "active",
			listeners: new Set<(state: string) => void>(),
			addEventListener(_type: "change", listener: (state: string) => void) {
				h.app.listeners.add(listener);
				return { remove: () => void h.app.listeners.delete(listener) };
			},
			set(state: string) {
				h.app.currentState = state;
				for (const listener of [...h.app.listeners]) listener(state);
			},
		},
		availabilityEnabled: false,
		availabilityLatencyMs: 400,
		availabilityCalls: 0,
		availabilityCallTimes: [] as number[],
		fileCalls: 0,
		relay: null as unknown,
	};
});

vi.mock("react-native", async () => {
	const React = await import("react");
	type P = Record<string, unknown> & { children?: ReactNode; testID?: string };
	const Text = (props: P) => {
		const id = React.useId();
		h.texts.set(id, props);
		React.useEffect(() => () => void h.texts.delete(id), [id]);
		return props.children ?? null;
	};
	const View = (props: P) => props.children ?? null;
	return {
		Text,
		View,
		ScrollView: View,
		Platform: {
			get OS() {
				return h.os;
			},
		},
		AppState: h.app,
		AccessibilityInfo: { announceForAccessibility: h.announce },
		BackHandler: { addEventListener: () => ({ remove() {} }) },
		useWindowDimensions: () => ({
			width: 390,
			height: 844,
			scale: 2,
			fontScale: 1,
		}),
	};
});

vi.mock("expo-router", async () => {
	const React = await import("react");
	return {
		useRouter: () => h.router,
		useIsFocused: () => h.focused,
		useFocusEffect: (cb: () => (() => void) | undefined) =>
			React.useEffect(cb, [cb]),
	};
});

vi.mock("@/features/auth/connection-provider", () => ({
	/* Stable `relay` identity like the real provider's memoized callback: an
	 * inline arrow would restart useOperatorPairing's mount hydration effect on
	 * every state render and loop on `hydrating` forever. */
	useConnection: () => ({ relay: relayRef }),
}));

const relayRef = () => h.relay;

vi.mock("@/connection/storage", async (importOriginal) => {
	const original =
		await importOriginal<typeof import("@/connection/storage")>();
	const adapter = {
		async getItemAsync(key: string) {
			return h.secure.get(key) ?? null;
		},
		async setItemAsync(key: string, value: string) {
			h.secure.set(key, value);
		},
		async deleteItemAsync(key: string) {
			h.secure.delete(key);
		},
	};
	return {
		...original,
		expoSecureStore: async () => adapter,
		thisDeviceOnlyAccessibility: async () => "afterFirstUnlock",
	};
});

vi.mock("@/features/operator-pairing/hardware", async (importOriginal) => {
	const original =
		await importOriginal<
			typeof import("@/features/operator-pairing/hardware")
		>();
	const hwAdapter = {
		async getPublicKey(_keyId: string) {
			return { publicKey: p256.getPublicKey(h.key.scalar, true) };
		},
		async generateKey(_keyId: string) {
			return { publicKey: p256.getPublicKey(h.key.scalar, true) };
		},
		async sign(_keyId: string, data: Uint8Array) {
			return p256.sign(data, h.key.scalar, { format: "compact" });
		},
		async deleteKey(_keyId: string) {},
		async isHardwareBackedAvailable() {
			return true;
		},
	};
	return {
		...original,
		nativeHardwareKey: async () => hwAdapter,
	};
});

vi.mock("@/ui/direction", () => ({
	LTR_WRITING: { writingDirection: "ltr" },
}));

vi.mock("@/ui/components/screen", () => ({
	Screen: (props: { children?: ReactNode }) => props.children ?? null,
}));

vi.mock("@/ui/components/button", async () => {
	const React = await import("react");
	return {
		Button: (props: Record<string, unknown>) => {
			const key = String(props.testID);
			h.buttons.set(key, props);
			React.useEffect(() => () => void h.buttons.delete(key), [key]);
			return null;
		},
	};
});

vi.mock("@/ui/components/alert", () => ({
	Alert: (props: { children?: ReactNode }) => props.children ?? null,
}));

vi.mock("@/ui/components/back-button", () => ({
	BackButton: () => null,
}));

vi.mock("@/ui/components/heading", () => ({
	Heading: (props: { children?: ReactNode }) => props.children ?? null,
}));

const { default: OperatorPairScreen } = await import("../pair-screen");

const COMPUTER_POINT = encodePoint(
	p256.getPublicKey(hexToBytes(`${"0".repeat(63)}2`), false),
);
const DEVICE_ID = "698bea63dc44a344663ff1429aea1084";
const ND = base64UrlEncode(new Uint8Array(32).fill(9));

function buildEndpoints(): PairingEndpoints {
	return {
		async pairAvailability() {
			h.availabilityCalls += 1;
			h.availabilityCallTimes.push(Date.now());
			const latency = h.availabilityLatencyMs;
			if (latency > 0)
				await new Promise<void>((resolve) => setTimeout(resolve, latency));
			return {
				available: h.availabilityEnabled,
				reason: h.availabilityEnabled ? "ok" : "no_operator_authority",
			};
		},
		async pairRequestClaim() {
			return {
				nd: ND,
				computer_id_pub: COMPUTER_POINT,
				expires_at: Math.floor(Date.now() / 1000) + 300,
			};
		},
		async pairRequestFile(input) {
			h.fileCalls += 1;
			return {
				ok: true as const,
				record: {
					approval_id: "appr_1",
					request_id: input.request_id,
					state: "requested",
					expires_at: Math.floor(Date.now() / 1000) + 300,
					device: { device_id: DEVICE_ID },
					what: {
						pair_phone: {
							via: {
								route: "radient",
								account: "qa@example.invalid",
								attested: "edge-v1",
							},
							computer_id_pub: COMPUTER_POINT,
						},
					},
				},
			};
		},
		async pairRequestStatus(requestId) {
			return {
				state: "requested",
				reason: "waiting",
				mode: "confirm" as const,
				device_id: DEVICE_ID,
				request_id: requestId,
			};
		},
		async pairWithdraw() {
			return { ok: true as const, state: "withdrawn" };
		},
		async pairingStatus(deviceId) {
			return { paired: false, device_id: deviceId };
		},
	};
}

let dom: DomShim | null = null;
let root: ReturnType<typeof createRoot> | null = null;

function textOf(node: unknown): string {
	if (typeof node === "string" || typeof node === "number") return String(node);
	if (Array.isArray(node)) return node.map(textOf).join("");
	if (node && typeof node === "object") {
		if ("children" in node)
			return textOf((node as { children?: unknown }).children);
		if ("props" in node)
			return textOf((node as { props: { children?: unknown } }).props.children);
	}
	return "";
}

function statusTexts(): string[] {
	return [...h.texts.values()]
		.filter((p) => p.testID === SURFACE.pairStatus)
		.map((p) => textOf(p.children));
}

function isUnavailableMounted(): boolean {
	return statusTexts().includes(t("mobile.operator_pairing.unavailable_body"));
}

function isTryAgainMounted(): boolean {
	const btn = h.buttons.get(CONTROL.pairRetry);
	return btn !== undefined && btn.label === t("mobile.operator_pairing.retry");
}

function liveText(): string {
	const node = [...h.texts.values()].find((p) => p.testID === SURFACE.pairLive);
	return node === undefined ? "" : textOf(node.children);
}

function sasVisible(): boolean {
	return [...h.texts.values()].some((p) => p.testID === SURFACE.pairSas);
}

async function advance(ms: number, onSample?: () => void, step = 100) {
	for (let elapsed = 0; elapsed < ms; elapsed += step) {
		const dt = Math.min(step, ms - elapsed);
		await act(async () => {
			await vi.advanceTimersByTimeAsync(dt);
		});
		onSample?.();
	}
}

async function renderScreen() {
	await act(async () => {
		root!.render(createElement(OperatorPairScreen, { origin: "approval" }));
	});
}

function debugTree(): string {
	return JSON.stringify({
		statusTexts: statusTexts(),
		live: liveText(),
		texts: [...h.texts.values()].map((p) => textOf(p.children)),
		buttons: [...h.buttons.values()].map((p) => p.label),
		calls: h.availabilityCalls,
	});
}

async function mountIntoUnavailable() {
	await renderScreen();
	await advance(1500, undefined, 50);
	expect(isUnavailableMounted(), debugTree()).toBe(true);
	expect(isTryAgainMounted(), debugTree()).toBe(true);
}

beforeEach(async () => {
	vi.useFakeTimers({
		toFake: [
			"setTimeout",
			"clearTimeout",
			"setInterval",
			"clearInterval",
			"Date",
		],
	});
	/* Resolve the memoized SecureStore promise while modules settle; the adapter
	 * reads the live `h.secure` Map so clearing the Map resets persisted state. */
	const { defaultPairingStorage, defaultPendingPairStorage } = await import(
		"@/features/operator-pairing/storage"
	);
	await Promise.all([defaultPairingStorage(), defaultPendingPairStorage()]);
	h.secure.clear();
	h.texts.clear();
	h.buttons.clear();
	h.headings.clear();
	h.announce.mockReset();
	h.os = "ios";
	h.focused = true;
	h.app.currentState = "active";
	h.app.listeners.clear();
	h.availabilityEnabled = false;
	h.availabilityLatencyMs = 400;
	h.availabilityCalls = 0;
	h.availabilityCallTimes = [];
	h.fileCalls = 0;
	h.relay = buildEndpoints();
	dom = installDomShim();
	root = createRoot(dom.container as Element);
});

afterEach(async () => {
	await act(async () => root?.unmount());
	root = null;
	dom?.dispose();
	dom = null;
	vi.useRealTimers();
});

describe("unavailable auto-recheck (real useOperatorPairing + real OperatorPairScreen, D7)", () => {
	it("stays rock-solid in unavailable for 15s: no checking flashes, no speech churn, one 5s poll cadence, stops on unmount", async () => {
		await mountIntoUnavailable();
		const baselineLive = liveText();
		expect(baselineLive).toBe(t("mobile.operator_pairing.unavailable_body"));
		const baselineCalls = h.availabilityCalls;
		expect(baselineCalls).toBe(1); // initial hydration probe only
		const baselineAnnounceCount = h.announce.mock.calls.length;
		const firstWindowCallIndex = h.availabilityCallTimes.length;

		let missingTryAgain = 0;
		let missingBody = 0;
		let checkingSamples = 0;
		let liveChanges = 0;
		let prevLive = baselineLive;
		await advance(15_000, () => {
			if (!isTryAgainMounted()) missingTryAgain += 1;
			if (!isUnavailableMounted()) missingBody += 1;
			if (statusTexts().includes(t("mobile.operator_pairing.checking")))
				checkingSamples += 1;
			if (liveText() !== prevLive) {
				liveChanges += 1;
				prevLive = liveText();
			}
		});

		expect(missingTryAgain).toBe(0);
		expect(missingBody).toBe(0);
		expect(checkingSamples).toBe(0);
		expect(liveChanges).toBe(0);
		expect(liveText()).toBe(baselineLive);
		expect(h.announce.mock.calls.length).toBe(baselineAnnounceCount);

		/* Single hook poller: exactly one pairAvailability call at each 5s tick
		 * (3 ticks in 15s), never doubled by a screen-level timer. */
		const windowTimes = h.availabilityCallTimes.slice(firstWindowCallIndex);
		expect(windowTimes).toHaveLength(3);
		expect(h.availabilityCalls - baselineCalls).toBe(3);
		expect(windowTimes[1]! - windowTimes[0]!).toBe(UNAVAILABLE_POLL_MS);
		expect(windowTimes[2]! - windowTimes[1]!).toBe(UNAVAILABLE_POLL_MS);

		// Unmount cleans up the interval completely.
		await act(async () => root!.unmount());
		const callsAtUnmount = h.availabilityCalls;
		await advance(6500);
		expect(h.availabilityCalls).toBe(callsAtUnmount);
	});

	it("polls 0 times and never flips checking during 12s in AppState background, then resumes on active", async () => {
		await mountIntoUnavailable();
		await act(async () => {
			h.app.set("background");
		});
		const callsAtBackground = h.availabilityCalls;

		let backgroundChecks = 0;
		await advance(12_000, () => {
			if (h.availabilityCalls !== callsAtBackground) backgroundChecks += 1;
			expect(isUnavailableMounted()).toBe(true);
			expect(isTryAgainMounted()).toBe(true);
		});
		expect(backgroundChecks).toBe(0);
		expect(h.availabilityCalls).toBe(callsAtBackground);

		// Route unfocused while foregrounded also suppresses polling.
		h.focused = false;
		await renderScreen();
		await advance(6000);
		expect(h.availabilityCalls).toBe(callsAtBackground);
		h.focused = true;
		await renderScreen();

		// Returning to active resumes the 5s cadence cleanly.
		await act(async () => {
			h.app.set("active");
		});
		const callsOnResume = h.availabilityCalls;
		await advance(4800);
		expect(h.availabilityCalls).toBe(callsOnResume);
		await advance(500);
		expect(h.availabilityCalls).toBe(callsOnResume + 1);
		expect(isUnavailableMounted()).toBe(true);
		expect(isTryAgainMounted()).toBe(true);
	});

	it("auto-recovers once phone approvals turn on, without flashing or returning to unavailable", async () => {
		await mountIntoUnavailable();
		const steadyLive = liveText();
		const callsAtStart = h.availabilityCalls;

		// 6s before the toggle flips: exactly one 5s read-only poll, zero flashes.
		let preMissing = 0;
		await advance(6000, () => {
			if (!isTryAgainMounted() || !isUnavailableMounted()) preMissing += 1;
		});
		expect(preMissing).toBe(0);
		expect(h.availabilityCalls - callsAtStart).toBe(1);
		expect(liveText()).toBe(steadyLive);

		// Computer enables Phone approvals mid-cycle (between 5s ticks).
		h.availabilityEnabled = true;
		const tEnable = Date.now();

		let leftAt: number | null = null;
		let reenteredAfterLeave = 0;
		let checkingBeforeLeave = 0;
		let liveChangedBeforeLeave = 0;
		await advance(12_000, () => {
			const nowUnavailable = isUnavailableMounted();
			if (leftAt === null) {
				if (!nowUnavailable) leftAt = Date.now();
				else {
					if (!isTryAgainMounted()) checkingBeforeLeave += 1;
					if (statusTexts().includes(t("mobile.operator_pairing.checking")))
						checkingBeforeLeave += 1;
					if (liveText() !== steadyLive) liveChangedBeforeLeave += 1;
				}
			} else if (nowUnavailable) {
				reenteredAfterLeave += 1;
			}
		});

		expect(leftAt).not.toBeNull();
		/* Left unavailable on the FIRST poll after enabling, within one poll
		 * interval, with no checking flash and no live-region flip beforehand. */
		expect(leftAt! - tEnable).toBeLessThanOrEqual(UNAVAILABLE_POLL_MS);
		expect(checkingBeforeLeave).toBe(0);
		expect(liveChangedBeforeLeave).toBe(0);
		expect(reenteredAfterLeave).toBe(0);
		// Real flow advanced all the way through claim/file into waiting SAS.
		expect(h.fileCalls).toBe(1);
		expect(sasVisible()).toBe(true);

		// Unavailable poller is gone once advanced: no more availability calls.
		const callsAfterAdvance = h.availabilityCalls;
		await advance(12_000);
		expect(h.availabilityCalls).toBe(callsAfterAdvance);
		expect(sasVisible()).toBe(true);
	});
});
