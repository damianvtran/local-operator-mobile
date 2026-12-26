import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PendingAsk } from "@/contracts";
import { type DomShim, installDomShim } from "@/testing/dom-shim";

/* The real watcher module, with only its platform edges stubbed. */
vi.mock("react-native", () => ({
	AppState: { currentState: "active" },
	Keyboard: { isVisible: () => false },
}));
vi.mock("@/lib/haptics", () => ({ haptic: () => undefined }));
vi.mock("@/notifications/notification-preferences", () => ({
	notificationPreferencesStore: {
		getState: () => ({ preferences: { askHaptic: false } }),
	},
}));
vi.mock("@/features/auth/connection-provider", () => ({
	listStore: { getState: () => ({ sessionsById: new Map() }) },
	useListState: () => 0,
	useLocaleFrame: () => null,
}));

import {
	askWatch,
	askWatchBridge,
	useWatchedSessionAsks,
} from "@/features/session/ask-watch-live";

const ask = (
	id: string,
	sessionId: string,
	question = "ship it?",
): PendingAsk =>
	({
		ask_id: id,
		session_id: sessionId,
		status: "open",
		created_at: 1,
		expires_at: 2,
		questions: [{ id: "q1", question }],
	}) as unknown as PendingAsk;

let shim: DomShim;
let root: ReturnType<typeof createRoot>;
let renders = 0;
let seen: ReadonlyArray<PendingAsk> | null = null;
const Probe = ({ id }: { id: string }) => {
	renders += 1;
	seen = useWatchedSessionAsks(id);
	return null;
};
const read = (rows: PendingAsk[]) =>
	act(async () => {
		askWatchBridge.relay = (() => ({
			asks: async () => ({ asks: rows }),
		})) as never;
		await askWatch.refresh();
	});

beforeEach(() => {
	shim = installDomShim();
	root = createRoot(shim.container as Element);
	askWatch.reset();
	renders = 0;
	seen = null;
});
afterEach(() => {
	act(() => root.unmount());
	shim.dispose();
});

describe("this conversation's watched asks", () => {
	it("is null before the first read, then only this conversation's rows", async () => {
		act(() => root.render(createElement(Probe, { id: "s-71c4" })));
		expect(seen).toBeNull();
		await read([ask("a-3f07", "s-71c4"), ask("a-9a2c", "s-52d1")]);
		expect(seen?.map((row) => row.ask_id)).toEqual(["a-3f07"]);
	});

	it("does not re-render the screen for a read that changes nothing it draws", async () => {
		act(() => root.render(createElement(Probe, { id: "s-71c4" })));
		await read([ask("a-3f07", "s-71c4")]);
		const settled = renders;
		await read([ask("a-3f07", "s-71c4")]);
		await read([ask("a-3f07", "s-71c4"), ask("a-9a2c", "s-52d1")]);
		expect(renders).toBe(settled);
	});

	it("does re-render when an ask here arrives or its question changes", async () => {
		act(() => root.render(createElement(Probe, { id: "s-71c4" })));
		await read([ask("a-3f07", "s-71c4")]);
		const settled = renders;
		await read([ask("a-3f07", "s-71c4"), ask("a-5e11", "s-71c4")]);
		expect(renders).toBeGreaterThan(settled);
		expect(seen).toHaveLength(2);
	});
});
