import { readFileSync } from "node:fs";
import { act, createElement, type Ref } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TranscriptEntry } from "@/contracts";
import { CONVERSATION_SCROLL_TTL_MS } from "@/features/session/scroll-place";
import { TAIL_CLAMP_OFFSET_PT } from "@/features/session/windowing";
import { type DomShim, installDomShim } from "@/testing/dom-shim";
import { TranscriptList } from "./transcript-list";

/**
 * The five-minute scroll-memory policy at the real `TranscriptList` boundary,
 * not only in `scroll-place.ts`:
 *
 *  - within five minutes a remount restores the reader's non-tail offset;
 *  - at five minutes an old position (even one saved away from the tail) opens
 *    at the tail on mount AND on an in-place `sessionId` switch, and follows
 *    later growth;
 *  - a fresh non-tail position on that same in-place switch still restores
 *    (the negative control that proves the switch did not hard-code tail).
 *
 * The map is module-private (`accountScrollPlaces`), so entries are seeded and
 * aged ONLY through the public surface: real `onScroll` geometry writes them
 * with `Date.now()`, and a faked `Date` (only `Date`, leaving timers and microtasks
 * real for React `act`) moves wall-clock time forward between visits.
 */

const host = vi.hoisted(() => ({
	props: {} as Record<string, unknown>,
	scroll: vi.fn(),
}));

vi.mock("react-native-keyboard-controller", async () => {
	const { keyboardControllerModuleMock } = await import(
		"@/testing/native-gesture-mocks"
	);
	return keyboardControllerModuleMock();
});
vi.mock("react-native-gesture-handler", async () => {
	const { gestureHandlerModuleMock } = await import(
		"@/testing/native-gesture-mocks"
	);
	return gestureHandlerModuleMock();
});
vi.mock("@/ui/appearance", () => ({ useReducedMotion: () => true }));
vi.mock("react-native", async () => {
	const React = await import("react");
	const passthrough = ({ children }: { children?: React.ReactNode }) =>
		children ?? null;
	return {
		Platform: { OS: "web" },
		AccessibilityInfo: { announceForAccessibility: () => {} },
		View: passthrough,
		Text: passthrough,
		FlatList: React.forwardRef(
			(
				props: {
					ListFooterComponent?: React.ReactNode;
				},
				ref: Ref<unknown>,
			) => {
				React.useImperativeHandle(
					ref,
					() => ({
						scrollToOffset: host.scroll,
						getNativeScrollRef: () => null,
					}),
					[],
				);
				host.props = props as unknown as Record<string, unknown>;
				return React.createElement(
					"div",
					null,
					props.ListFooterComponent ?? null,
				);
			},
		),
	};
});
vi.mock("@/features/session/components/jump-to-latest-chip", () => ({
	JumpToLatestChip: () => null,
}));
vi.mock("@/features/session/components/transcript-edge-fades", () => ({
	TranscriptEdgeFades: () => null,
}));
vi.mock("@/features/session/components/todos-panel", () => ({
	InlineTodos: () => null,
}));
vi.mock("@/features/session/components/transcript-row", () => ({
	TranscriptRow: () => null,
}));
vi.mock("@/features/session/components/inline-ui-preview", async () => ({
	ChartDataResizeContext: (await import("react")).createContext(null),
}));
vi.mock("@/features/session/components/turn-bar", () => ({
	LiveTurnBar: () => null,
	TurnBar: () => null,
}));
vi.mock("@/features/session/components/quiet-group-bar", () => ({
	QuietGroupBar: () => null,
}));
vi.mock("@/features/session/components/fold-bar", () => ({
	FoldBar: () => null,
}));
vi.mock("@/features/session/components/supplement-block", () => ({
	SupplementBlock: () => null,
}));
vi.mock("@/ui/components/button", () => ({
	Button: () => null,
}));
vi.mock("@/features/session/components/older-history-edge", () => ({
	OlderHistoryEdge: () => null,
}));

interface ListHandlers {
	onContentSizeChange: (width: number, height: number) => void;
	onLayout: (event: { nativeEvent: { layout: { height: number } } }) => void;
	onScroll: (event: {
		nativeEvent: {
			contentOffset: { y: number };
			contentSize: { height: number };
			layoutMeasurement: { height: number };
		};
	}) => void;
}

const props = () =>
	host.props as unknown as ListHandlers & {
		initialScrollIndex?: number;
	};

const VIEWPORT = 300;
const CONTENT = 4000;
const TAIL_Y = CONTENT - VIEWPORT;
const AWAY_Y = 1200;
const T0 = 1_800_000_000_000;
const TAIL_PIN = { offset: TAIL_CLAMP_OFFSET_PT, animated: false };

const seed = JSON.parse(
	readFileSync(
		new URL("../../../../fixtures/relay/http/history-ok.json", import.meta.url),
		"utf8",
	),
).body.entries[0] as TranscriptEntry;

const rows = (prefix: string, count: number): TranscriptEntry[] =>
	Array.from({ length: count }, (_, i) => ({
		...seed,
		id: `${prefix}-${i}`,
		kind: "user",
		text: `message ${i}`,
	}));

let dom: DomShim | null = null;
let root: ReturnType<typeof createRoot> | null = null;
let serial = 0;

async function renderList(sessionId: string, entries: TranscriptEntry[]) {
	await act(async () =>
		root?.render(
			createElement(TranscriptList, {
				sessionId,
				entries,
				streamingRowId: null,
				hasOlder: false,
				testID: "scroll-ttl-transcript",
			}),
		),
	);
}

async function unmountList() {
	await act(async () => root?.render(null));
	host.scroll.mockClear();
}

async function scrollTo(offsetY: number, content = CONTENT) {
	await act(async () => {
		props().onScroll({
			nativeEvent: {
				contentOffset: { y: offsetY },
				contentSize: { height: content },
				layoutMeasurement: { height: VIEWPORT },
			},
		});
	});
}

async function sizeChange(content = CONTENT) {
	await act(async () => {
		props().onContentSizeChange(400, content);
	});
}

async function layout() {
	await act(async () => {
		props().onLayout({ nativeEvent: { layout: { height: VIEWPORT } } });
	});
}

/** Open a session and scroll away from its tail, leaving a real saved
 *  `{ offset: AWAY_Y, atTail: false, savedAt: Date.now() }` in the cache. */
async function seedAwayFromTail(sessionId: string, entries: TranscriptEntry[]) {
	await renderList(sessionId, entries);
	await layout();
	await sizeChange();
	await scrollTo(TAIL_Y);
	await scrollTo(AWAY_Y);
	await unmountList();
}

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(T0);
	serial += 1;
	host.scroll.mockClear();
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

describe("TranscriptList five-minute scroll TTL", () => {
	it("(a) restores a fresh non-tail offset on remount right up to the TTL edge", async () => {
		const id = `ttl-fresh-${serial}`;
		const entries = rows(id, 40);
		await seedAwayFromTail(id, entries);

		vi.setSystemTime(T0 + CONVERSATION_SCROLL_TTL_MS - 1);
		host.scroll.mockClear();
		await renderList(id, entries);

		// Headed elsewhere: the tail index is withheld so the reader never sees a jump.
		expect(props().initialScrollIndex).toBeUndefined();
		await layout();
		await sizeChange();
		// Only the restore, never a tail clamp.
		expect(host.scroll.mock.calls).toEqual([
			[{ offset: AWAY_Y, animated: false }],
		]);
	});

	it("restores a fresh at-tail entry through the tail pin rather than a number", async () => {
		const id = `ttl-fresh-tail-${serial}`;
		const entries = rows(id, 40);
		await renderList(id, entries);
		await layout();
		await sizeChange();
		await scrollTo(TAIL_Y);
		await unmountList();

		vi.setSystemTime(T0 + CONVERSATION_SCROLL_TTL_MS - 1);
		await renderList(id, entries);
		expect(typeof props().initialScrollIndex).toBe("number");
		await layout();
		await sizeChange();
		expect(host.scroll).toHaveBeenCalledWith(TAIL_PIN);
		expect(host.scroll).not.toHaveBeenCalledWith({
			offset: TAIL_Y,
			animated: false,
		});
	});

	it("(b) opens an expired position at the tail on mount and keeps following growth", async () => {
		const id = `ttl-expired-${serial}`;
		const entries = rows(id, 40);
		await seedAwayFromTail(id, entries);

		// Exactly five minutes elapsed: expired.
		vi.setSystemTime(T0 + CONVERSATION_SCROLL_TTL_MS);
		await renderList(id, entries);
		// Same initialScrollIndex branch as a session never visited.
		expect(typeof props().initialScrollIndex).toBe("number");

		await layout();
		await sizeChange();
		expect(host.scroll.mock.calls.length).toBeGreaterThan(0);
		for (const [arg] of host.scroll.mock.calls) {
			expect(arg).toEqual(TAIL_PIN);
		}

		// Later content growth keeps the reader pinned to the end.
		host.scroll.mockClear();
		await sizeChange(CONTENT + 500);
		expect(host.scroll).toHaveBeenCalledWith(TAIL_PIN);

		// And once the reader scrolls up after reopening, growth leaves them alone.
		await scrollTo(CONTENT + 500 - VIEWPORT, CONTENT + 500);
		await scrollTo(AWAY_Y, CONTENT + 500);
		host.scroll.mockClear();
		await sizeChange(CONTENT + 900);
		expect(host.scroll).not.toHaveBeenCalled();
	});

	it("(c) initializes elsewhere=false for an expired atTail:false entry on mount and in-place switch, while a fresh non-tail entry still restores on switch", async () => {
		const expiredId = `ttl-switch-expired-${serial}`;
		const freshId = `ttl-switch-fresh-${serial}`;
		const sourceId = `ttl-switch-source-${serial}`;
		const expiredEntries = rows(expiredId, 40);
		const sourceEntries = rows(sourceId, 40);

		// Seed the target session away from its tail at T0, then let it expire.
		await seedAwayFromTail(expiredId, expiredEntries);
		vi.setSystemTime(T0 + CONVERSATION_SCROLL_TTL_MS);

		// Mount-time half: `openElsewhereAtMount` and the initial `atTail` ref must
		// already be on the tail branch BEFORE any onContentSizeChange restore runs
		// (the mount layout effect's pinTail proves both at once).
		await renderList(expiredId, expiredEntries);
		expect(typeof props().initialScrollIndex).toBe("number");
		expect(host.scroll.mock.calls.length).toBeGreaterThan(0);
		for (const [arg] of host.scroll.mock.calls) {
			expect(arg).toEqual(TAIL_PIN);
		}
		await unmountList();

		// In-place switch from a session the reader has scrolled away from
		// (`openElsewhere === true`, `atTail.current === false`) to the expired one.
		await renderList(sourceId, sourceEntries);
		await layout();
		await sizeChange();
		await scrollTo(TAIL_Y);
		await scrollTo(500);
		host.scroll.mockClear();

		await renderList(expiredId, expiredEntries);
		await sizeChange();
		expect(host.scroll.mock.calls.length).toBeGreaterThan(0);
		for (const [arg] of host.scroll.mock.calls) {
			expect(arg).toEqual(TAIL_PIN);
		}
		// Follows further growth after the switch too.
		host.scroll.mockClear();
		await sizeChange(CONTENT + 600);
		expect(host.scroll).toHaveBeenCalledWith(TAIL_PIN);

		// Negative control: a FRESH non-tail entry seeded NOW switches elsewhere on
		// the very same mounted list and restores its offset.
		const freshEntries = rows(freshId, 45);
		const freshAt = T0 + CONVERSATION_SCROLL_TTL_MS + 60_000;
		vi.setSystemTime(freshAt - 60_000);
		await renderList(freshId, freshEntries);
		await layout();
		await sizeChange();
		await scrollTo(TAIL_Y);
		await scrollTo(800);
		vi.setSystemTime(freshAt);
		host.scroll.mockClear();

		await renderList(sourceId, sourceEntries);
		await sizeChange();
		host.scroll.mockClear();
		await renderList(freshId, freshEntries);
		await sizeChange();
		expect(host.scroll).toHaveBeenCalledWith({
			offset: 800,
			animated: false,
		});
	});
});
