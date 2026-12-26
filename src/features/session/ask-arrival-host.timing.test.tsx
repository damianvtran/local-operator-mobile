import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useStore } from "zustand";

import type { createListStore } from "@/state/list-store";
import { type DomShim, installDomShim } from "@/testing/dom-shim";

/**
 * The arrival host MOUNTED, with fake timers: how often it reads the asks and
 * what it publishes for the pill (spec §6). The rules are unit-tested elsewhere
 * (`ask-live.test.ts`, the vectors); this is the wiring that runs them on a clock.
 */
const probe = vi.hoisted(() => ({
	appState: "active",
	health: "live",
	reads: 0,
	failReads: false,
	lists: null as unknown,
	watch: null as unknown,
	liveness: null as unknown,
}));

vi.mock("expo-router", () => ({
	usePathname: () => "/",
	useRouter: () => ({ push: () => undefined, dismissTo: () => undefined }),
}));
vi.mock("react-native-safe-area-context", () => ({
	useSafeAreaInsets: () => ({ top: 0 }),
}));
vi.mock("react-native", () => ({
	Platform: { OS: "android" },
	AccessibilityInfo: {},
	AppState: {
		get currentState() {
			return probe.appState;
		},
		addEventListener: () => ({ remove: () => undefined }),
	},
}));
vi.mock("@/notifications/notification-preferences", () => ({
	loadNotificationPreferences: () => Promise.resolve(),
}));
vi.mock("@/features/session/components/ask-arrival-banner", () => ({
	AskArrivalBanner: () => null,
	bannerTitle: () => "",
}));
vi.mock("@/features/auth/connection-provider", async () => {
	const { createListStore: make } = await import("@/state/list-store");
	const { useStore: use } = await import("zustand");
	const listStore = make();
	probe.lists = listStore;
	return {
		listStore,
		useListState: (selector: (state: unknown) => unknown) =>
			use(listStore, selector as never),
		useConnection: () => ({ relay: () => null, streamHealth: probe.health }),
		useLocaleFrame: () => null,
	};
});
vi.mock("@/features/session/ask-watch-live", async () => {
	const { createAskWatch } = await import("@/features/session/ask-watch");
	const { createStore } = await import("zustand");
	const { PILL_HIDDEN } = await import("@/features/session/ask-live");
	const askWatch = createAskWatch({
		read: async () => {
			probe.reads += 1;
			if (probe.failReads) throw new Error("down");
			return [];
		},
		now: () => Date.now(),
		currentSessionId: () => null,
		sessionName: () => undefined,
		foreground: () => true,
		typing: () => false,
		hapticEnabled: () => false,
		haptic: () => undefined,
	});
	const askLiveness = createStore(() => PILL_HIDDEN);
	probe.watch = askWatch;
	probe.liveness = askLiveness;
	return {
		askWatch,
		askLiveness,
		askWatchBridge: { relay: () => null, currentSessionId: () => null },
	};
});

import { AskArrivalHost } from "@/features/session/ask-arrival-host";

const T0 = 1_800_000_000_000;
let shim: DomShim;
let root: ReturnType<typeof createRoot>;
const lists = () => probe.lists as ReturnType<typeof createListStore>;
const pill = () =>
	(probe.liveness as { getState: () => { kind: string } }).getState().kind;
void useStore;

const advance = (ms: number) =>
	act(async () => {
		await vi.advanceTimersByTimeAsync(ms);
	});
const mount = async () => {
	/* one live frame at T0: `live` is true, so the host's seed read happens on mount */
	act(() => {
		lists()
			.getState()
			.applyFrame({ sessions: [], degraded: false } as never, T0);
	});
	await act(async () => {
		root.render(createElement(AskArrivalHost));
	});
};

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(T0);
	shim = installDomShim();
	root = createRoot(shim.container as Element);
	probe.appState = "active";
	probe.health = "live";
	probe.reads = 0;
	probe.failReads = false;
	lists().getState().reset?.();
});
afterEach(() => {
	act(() => root.unmount());
	shim.dispose();
	vi.useRealTimers();
});

describe("the stall refresh, mounted", () => {
	it("reads once to seed, then at 30 s of silence and not on every 10 s tick", async () => {
		await mount();
		expect(probe.reads).toBe(1);
		await advance(29_000);
		expect(probe.reads).toBe(1);
		await advance(1_000);
		expect(probe.reads).toBe(2);
		await advance(20_000);
		expect(probe.reads).toBe(2);
	});

	it("under repeated failure it retries once per 30 s, never per tick", async () => {
		await mount();
		probe.failReads = true;
		await advance(30_000);
		await advance(29_000);
		expect(probe.reads).toBe(2);
		await advance(1_000);
		expect(probe.reads).toBe(3);
	});

	it("does not read, and says nothing, while the app is not in front", async () => {
		await mount();
		probe.appState = "background";
		await advance(120_000);
		expect(probe.reads).toBe(1);
		expect(pill()).toBe("none");
	});

	it("stops its clock when it unmounts", async () => {
		await mount();
		act(() => root.unmount());
		await advance(120_000);
		expect(probe.reads).toBe(1);
		root = createRoot(shim.container as Element);
	});
});

describe("the pill's reading, mounted", () => {
	it("a stalled stream is not live; a failed refresh leaves it up; a landed read clears it", async () => {
		await mount();
		probe.failReads = true;
		await advance(30_000);
		expect(pill()).toBe("not_live");
		await advance(10_000);
		expect(pill()).toBe("not_live");
		probe.failReads = false;
		await advance(20_000);
		expect(probe.reads).toBe(3);
		expect(pill()).toBe("none");
	});

	it("is hidden again when the host unmounts (no pill for a gone conversation)", async () => {
		probe.health = "offline";
		await mount();
		await advance(10_000);
		expect(pill()).toBe("not_live");
		act(() => root.unmount());
		expect(pill()).toBe("none");
		root = createRoot(shim.container as Element);
	});
});
