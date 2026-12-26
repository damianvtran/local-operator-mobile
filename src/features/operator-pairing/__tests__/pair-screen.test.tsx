import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetLocaleSource, setLocaleSource } from "@/i18n";
import { type DomShim, installDomShim } from "@/testing/dom-shim";
import { CONTROL, SURFACE } from "@/ui/a11y";
import type { PairingScreenState } from "../use-operator-pairing";

/* Mounted OperatorPairScreen tests against the real component. Primitive and
 * UI-kit wrappers record the LATEST props of MOUNTED instances by React useId
 * (removed on unmount), so registries never hold stale renders or unmounted nodes. */

const h = vi.hoisted(() => ({
	texts: new Map<string, Record<string, unknown>>(),
	buttons: new Map<string, Record<string, unknown>>(),
	headings: new Map<string, Record<string, unknown>>(),
	screenTitles: new Map<string, string | undefined>(),
	screenRowTitleLines: new Map<string, number | undefined>(),
	liveMounts: 0,
	announce: vi.fn(),
	os: "android",
	router: { back: vi.fn(), replace: vi.fn(), canGoBack: vi.fn(() => true) },
	pairing: {} as Record<string, unknown>,
}));

vi.mock("react-native", async () => {
	const React = await import("react");
	type P = Record<string, unknown> & { children?: ReactNode; testID?: string };
	const Text = (props: P) => {
		const id = React.useId();
		h.texts.set(id, props);
		const isLive = props.testID === SURFACE.pairLive;
		React.useEffect(() => {
			if (isLive) h.liveMounts += 1;
			return () => {
				h.texts.delete(id);
			};
		}, [id, isLive]);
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
		useFocusEffect: (cb: () => (() => void) | void) =>
			React.useEffect(cb, [cb]),
	};
});

vi.mock("@/ui/direction", () => ({
	LTR_WRITING: { writingDirection: "ltr" },
}));

vi.mock("@/ui/components/screen", async () => {
	const React = await import("react");
	return {
		Screen: (props: {
			title?: string;
			rowTitleLines?: number;
			children?: ReactNode;
		}) => {
			const id = React.useId();
			h.screenTitles.set(id, props.title);
			h.screenRowTitleLines.set(id, props.rowTitleLines);
			React.useEffect(
				() => () => {
					h.screenTitles.delete(id);
					h.screenRowTitleLines.delete(id);
				},
				[id],
			);
			return props.children ?? null;
		},
	};
});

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

vi.mock("@/ui/components/heading", async () => {
	const React = await import("react");
	return {
		Heading: (props: {
			className: string;
			children?: ReactNode;
			testID?: string;
			level: number;
		}) => {
			const id = React.useId();
			h.headings.set(id, props as unknown as Record<string, unknown>);
			React.useEffect(() => () => void h.headings.delete(id), [id]);
			return createElement(
				"span",
				{ className: props.className },
				props.children ?? null,
			);
		},
	};
});

vi.mock("../use-operator-pairing", () => ({
	useOperatorPairing: () => h.pairing,
}));

const { default: OperatorPairScreen } = await import("../pair-screen");

let dom: DomShim | null = null;
let root: ReturnType<typeof createRoot> | null = null;

function resetPairing(state: PairingScreenState) {
	h.pairing = {
		state,
		cancelNote: null,
		checking: false,
		start: vi.fn(async () => {}),
		retry: vi.fn(async () => {}),
		continueSaved: vi.fn(async () => {}),
		cancel: vi.fn(async () => {}),
		cancelEarlier: vi.fn(async () => {}),
		checkStatus: vi.fn(async () => {}),
	};
}

async function renderScreen(origin?: "approval") {
	await act(async () => {
		root!.render(createElement(OperatorPairScreen, { origin }));
	});
}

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

function textList(): string[] {
	return [...h.texts.values()].map((p) => textOf(p.children));
}

function liveNodes() {
	return [...h.texts.values()].filter(
		(p) => p.accessibilityLiveRegion === "polite",
	);
}

const waitingPending = {
	version: 1 as const,
	requestId: "req_aaaaaaaaaaaaa",
	deviceId: "698bea63dc44a344663ff1429aea1084",
	approvalId: "appr_1",
	np: "js63R1QrLI3sByQEgbj0d38_g1Cj2vVCxHoDP_TThGQ",
	nd: "zwGNQ0FvfX5T-DpqaylXZQGSXwelFz9NT4-3zdAgSRw",
	computerPub:
		"BFY94YFdRexHIFm27sXgemWjr8I5DdPaaU-qLd81qH4l_E8CpL4zKH285hSVGt2B60axSMR2kv_0RcgL5E4c-y4",
	mode: "code" as const,
	expiresAt: 1_800_000_300,
};

beforeEach(() => {
	h.texts.clear();
	h.buttons.clear();
	h.headings.clear();
	h.screenTitles.clear();
	h.screenRowTitleLines.clear();
	h.liveMounts = 0;
	h.announce.mockReset();
	h.os = "android";
	h.router.back.mockReset();
	h.router.replace.mockReset();
	h.router.canGoBack.mockReset().mockReturnValue(true);
	dom = installDomShim();
	root = createRoot(dom.container as Element);
});

afterEach(async () => {
	await act(async () => root?.unmount());
	root = null;
	dom?.dispose();
	dom = null;
	resetLocaleSource();
	vi.useRealTimers();
});

describe("pair-screen D7 unavailable rendering", () => {
	it("renders unavailable copy and Try again without owning a screen-level poller", async () => {
		vi.useFakeTimers();
		resetPairing({ kind: "unavailable" });
		await act(async () => renderScreen());
		expect(textList().join(" ")).toContain("continue on its own");
		expect(h.buttons.get(CONTROL.pairRetry)?.label).toBe("Try again");
		const startMock = h.pairing.start as ReturnType<typeof vi.fn>;
		const retryMock = h.pairing.retry as ReturnType<typeof vi.fn>;
		expect(startMock).not.toHaveBeenCalled();
		expect(retryMock).not.toHaveBeenCalled();

		/* Auto-recheck lives in useOperatorPairing (tested against the real hook
		 * in pair-unavailable-mounted.test.tsx); the screen must NOT run a second
		 * timer that calls start() and unmounts unavailable into checking. */
		for (let step = 0; step < 150; step++) {
			await act(async () => {
				await vi.advanceTimersByTimeAsync(100);
			});
			expect(h.buttons.get(CONTROL.pairRetry)).toBeDefined();
		}
		expect(textList().join(" ")).toContain("continue on its own");
		expect(startMock).not.toHaveBeenCalled();
		expect(retryMock).not.toHaveBeenCalled();

		const retryButton = h.buttons.get(CONTROL.pairRetry);
		if (!retryButton || typeof retryButton.onPress !== "function")
			throw new Error("missing Try again onPress");
		await act(async () => (retryButton.onPress as () => void)());
		expect(startMock).toHaveBeenCalledTimes(1);
	});
});

describe("pair-screen D9 translated header title", () => {
	it("allows translated titles two lines while English stays on one", async () => {
		for (const [locale, expectedLines] of [
			["en", 1],
			["ru", 2],
			["fr", 2],
		] as const) {
			setLocaleSource(() => locale);
			resetPairing({ kind: "unavailable" });
			await act(async () => renderScreen());
			expect([...h.screenRowTitleLines.values()]).toEqual([expectedLines]);
			const mountedRoot = root;
			if (!mountedRoot || !dom) throw new Error("expected mounted root");
			await act(async () => mountedRoot.unmount());
			root = createRoot(dom.container as Element);
		}
	});
});

describe("pair-screen D1 ready state", () => {
	it("shows heading hierarchy, next-step copy and a primary Back to the request CTA that pops", async () => {
		resetPairing({
			kind: "ready",
			deviceId: "698bea63dc44a344663ff1429aea1084",
			deadline: 1_800_000_300_000,
		});
		await renderScreen("approval");

		expect([...h.screenTitles.values()].at(-1)).toBe("This phone is paired");
		expect(h.headings.size).toBe(1);
		const heading = [...h.headings.values()][0];
		expect(String(heading?.className)).toContain("text-heading");
		expect(textOf(heading)).toContain("Ready to approve requests");
		expect(textList().join(" ")).toContain("Nothing has been approved yet");

		const done = h.buttons.get(CONTROL.pairDone);
		expect(done).toBeDefined();
		expect(done?.variant).toBe("primary");
		expect(done?.label).toBe("Back to the request");
		expect(h.buttons.get(CONTROL.pairCheckStatus)).toBeUndefined();

		if (!done || typeof done.onPress !== "function")
			throw new Error("missing Done onPress");
		await act(async () => (done.onPress as () => void)());
		expect(h.router.back).toHaveBeenCalledTimes(1);
	});

	it("labels the exit Done without origin approval", async () => {
		resetPairing({
			kind: "ready",
			deviceId: "698bea63dc44a344663ff1429aea1084",
			deadline: 1_800_000_300_000,
		});
		await renderScreen();
		const done = h.buttons.get(CONTROL.pairDone);
		expect(done?.label).toBe("Done");
		expect(textList().join(" ")).not.toContain("Nothing has been approved yet");
	});
});

describe("pair-screen D2 authority-not-ready remedies by reason", () => {
	const base = {
		kind: "authority-not-ready" as const,
		deviceId: "698bea63dc44a344663ff1429aea1084",
		deadline: 1_800_000_300_000,
	};

	it("offers Pair again plus Check status for expired and scope reasons", async () => {
		for (const reason of ["expired", "scope"] as const) {
			resetPairing({ ...base, reason });
			await renderScreen("approval");
			const pairAgain = h.buttons.get(CONTROL.pairStart);
			expect(pairAgain?.label).toBe("Pair again");
			expect(h.buttons.get(CONTROL.pairCheckStatus)).toBeDefined();
			if (!pairAgain || typeof pairAgain.onPress !== "function")
				throw new Error("missing Pair again onPress");
			await act(async () => (pairAgain.onPress as () => void)());
			expect(h.pairing.start).toHaveBeenCalled();
			await renderScreen("approval"); // resetPairing replaces start spy; re-assert below via fresh spy
		}
	});

	it("for authority reason names Settings → Phone access and offers Check status without Pair again", async () => {
		resetPairing({ ...base, reason: "authority" });
		await renderScreen("approval");
		expect(h.buttons.get(CONTROL.pairStart)).toBeUndefined();
		expect(h.buttons.get(CONTROL.pairCheckStatus)).toBeDefined();
		expect(textList().join(" ")).toContain(
			"Local Operator → Settings → Phone access",
		);
	});

	it("for not-yet-valid reason names clock check and offers Check status without Pair again", async () => {
		resetPairing({ ...base, reason: "not-yet-valid" });
		await renderScreen("approval");
		expect(h.buttons.get(CONTROL.pairStart)).toBeUndefined();
		expect(h.buttons.get(CONTROL.pairCheckStatus)).toBeDefined();
		expect(textList().join(" ")).toContain("clock");
	});
});

describe("pair-screen D3 live regions and announcements", () => {
	it("keeps one persistent polite live region with per-second countdown outside it", async () => {
		h.os = "android";
		const until = Date.now() + 45_000;
		resetPairing({ kind: "rate-limited", until });
		await renderScreen();
		expect(liveNodes()).toHaveLength(1);
		expect(liveNodes()[0]?.testID).toBe(SURFACE.pairLive);
		const visual = [...h.texts.values()].find(
			(p) => p.testID === SURFACE.pairStatus,
		);
		expect(visual?.accessibilityLiveRegion).toBe("none");
		expect(textOf(visual)).toContain("0:45");

		// Countdown in live region is NOT updated every second; visual one ticks.
		const liveBefore = textOf(liveNodes()[0]);
		const mountsBefore = h.liveMounts;
		vi.useFakeTimers();
		await act(async () => {
			await vi.advanceTimersByTimeAsync(3000);
		});
		expect(h.liveMounts).toBe(mountsBefore);
		expect(liveNodes()).toHaveLength(1);
		expect(textOf(liveNodes()[0])).toBe(liveBefore);
	});

	it("announces at most once per minute bucket and once on unlock on iOS without remounting live node", async () => {
		vi.useFakeTimers();
		h.os = "ios";
		const until = Date.now() + 150_000; // remaining 150s -> minuteBucket 3, m:ss 2:30
		resetPairing({ kind: "rate-limited", until });
		await renderScreen();

		expect(liveNodes()).toHaveLength(1);
		const liveTextAtStart = textOf(liveNodes()[0]);
		expect(liveTextAtStart).toContain("2:30");
		expect(h.announce).toHaveBeenCalledTimes(1);
		expect(h.announce).toHaveBeenLastCalledWith(liveTextAtStart);

		// 20s of per-second ticks stays in minuteBucket 3 (remaining 130s).
		await act(async () => {
			await vi.advanceTimersByTimeAsync(20_000);
		});
		expect(textList().join(" ")).toContain("2:10"); // visual ticked to 2:10
		expect(textOf(liveNodes()[0])).toBe(liveTextAtStart); // spoken held
		expect(h.announce).toHaveBeenCalledTimes(1);

		// Cross into minuteBucket 2 at remaining <= 120s:
		await act(async () => {
			await vi.advanceTimersByTimeAsync(10_000);
		});
		expect(h.announce).toHaveBeenCalledTimes(2);
		expect(h.announce).toHaveBeenLastCalledWith(textOf(liveNodes()[0]));

		// Cross to unlock (remaining <= 0 -> minuteBucket 0): once more.
		await act(async () => {
			await vi.advanceTimersByTimeAsync(120_000);
		});
		expect(h.announce).toHaveBeenLastCalledWith("You can try again now.");
		const callsAfterUnlock = h.announce.mock.calls.length;

		// Cancel feedback overrides and is announced on iOS; live node never remounted.
		h.pairing.cancelNote = "Couldn’t cancel the request. Try again.";
		await renderScreen();
		expect(liveNodes()).toHaveLength(1);
		expect(textOf(liveNodes()[0])).toBe(
			"Couldn’t cancel the request. Try again.",
		);
		expect(h.announce).toHaveBeenLastCalledWith(
			"Couldn’t cancel the request. Try again.",
		);
		expect(h.liveMounts).toBe(1);

		resetPairing({
			kind: "waiting",
			pending: waitingPending,
			sas: "482913",
			reason: "waiting",
			since: Date.now(),
		});
		await renderScreen();
		expect(liveNodes()).toHaveLength(1);
		expect(h.liveMounts).toBe(1);
		expect(callsAfterUnlock).toBeGreaterThan(0);

		const sasNode = [...h.texts.values()].find(
			(p) => p.testID === SURFACE.pairSas,
		);
		expect(
			String((sasNode?.style as { fontFamily?: string })?.fontFamily),
		).toContain("JetBrains");
	});

	it("routes cancelNote through the live region on Android without a second polite node", async () => {
		h.os = "android";
		resetPairing({ kind: "unavailable" });
		await renderScreen();
		expect(liveNodes()).toHaveLength(1);

		h.pairing.cancelNote = "Couldn’t cancel the request. Try again.";
		await renderScreen();
		expect(liveNodes()).toHaveLength(1);
		expect(textOf(liveNodes()[0])).toBe(
			"Couldn’t cancel the request. Try again.",
		);
		expect(textList().join(" ")).toContain("continue on its own");
		expect(h.announce).not.toHaveBeenCalled();
	});

	it("renders error code line with inline mono font family (D6)", async () => {
		resetPairing({
			kind: "error",
			error: { key: "mobile.operator_pairing.error_refused" },
			code: "pair_filing_rate_limited",
		});
		await renderScreen();
		const codeLine = [...h.texts.values()].find((p) =>
			textOf(p).includes("pair_filing_rate_limited"),
		);
		expect(
			String((codeLine?.style as { fontFamily?: string })?.fontFamily),
		).toContain("JetBrains");
	});
});
