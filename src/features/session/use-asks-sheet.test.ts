import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type DomShim, installDomShim } from "@/testing/dom-shim";
import {
	ASK_OPEN_PRESS_WAIT_MS,
	ASK_OPEN_REQUEST_TTL_MS,
	peekAskOpenRequest,
	requestAskOpen,
	resetAskOpenRequest,
} from "./ask-open-request";
import type { AsksSheetControl } from "./use-asks-sheet";

const host = vi.hoisted(() => ({ focused: true }));

vi.mock("expo-router", () => ({ useIsFocused: () => host.focused }));
vi.mock("@/features/session/runtime", async () => {
	const { createStore } = await import("zustand/vanilla");
	return { sessions: createStore(() => ({})) };
});
vi.mock("@/state", () => {
	/* One object, so the store selector is stable across renders. */
	const entry = { projection: null };
	return { readEntry: () => entry };
});

const { useAsksSheet } = await import("./use-asks-sheet");

let shim: DomShim;
let root: ReturnType<typeof createRoot>;
let control: AsksSheetControl;

const Probe = ({
	sessionId,
	answerable,
}: {
	sessionId: string;
	answerable: boolean;
}) => {
	control = useAsksSheet({ sessionId, answerable });
	return null;
};
const draw = (answerable: boolean, sessionId = "s1") =>
	act(() => root.render(createElement(Probe, { sessionId, answerable })));

beforeEach(() => {
	shim = installDomShim();
	root = createRoot(shim.container as Element);
	host.focused = true;
	resetAskOpenRequest();
});
afterEach(() => {
	act(() => root.unmount());
	shim.dispose();
	vi.restoreAllMocks();
});

describe("useAsksSheet: the open request", () => {
	it("opens on the named ask once the screen is focused and answerable", () => {
		draw(true);
		act(() => requestAskOpen("s1", "a-3f07"));
		expect(control.visible).toBe(true);
		expect(control.initialOpenAsk).toBe("a-3f07");
		expect(peekAskOpenRequest()).toBeNull();
	});

	it("waits while the conversation is not answerable, then opens when it is", () => {
		draw(false);
		act(() => requestAskOpen("s1", "a-3f07"));
		expect(control.visible).toBe(false);
		expect(peekAskOpenRequest()).not.toBeNull();
		draw(true);
		expect(control.visible).toBe(true);
		expect(control.initialOpenAsk).toBe("a-3f07");
	});

	it("waits while the screen is not focused (a sub-screen is on top)", () => {
		host.focused = false;
		draw(true);
		act(() => requestAskOpen("s1", "a-3f07"));
		expect(control.visible).toBe(false);
		expect(peekAskOpenRequest()).not.toBeNull();
		host.focused = true;
		draw(true);
		expect(control.visible).toBe(true);
	});

	it("a held bar press opens the collapsed list (no ask pinned) when it goes live", () => {
		draw(false);
		act(() => requestAskOpen("s1", null, Date.now(), ASK_OPEN_PRESS_WAIT_MS));
		expect(control.visible).toBe(false);
		draw(true);
		expect(control.visible).toBe(true);
		expect(control.initialOpenAsk).toBeNull();
	});

	it("drops a held bar press that outlives its wait: nothing opens on its own later", () => {
		const now = vi.spyOn(Date, "now");
		now.mockReturnValue(1_000);
		draw(false);
		act(() => requestAskOpen("s1", null, 1_000, ASK_OPEN_PRESS_WAIT_MS));
		now.mockReturnValue(1_000 + ASK_OPEN_PRESS_WAIT_MS + 1);
		draw(true);
		expect(control.visible).toBe(false);
		expect(peekAskOpenRequest()).toBeNull();
	});

	it("a deep-link style request expires at its own 15 s, a bar press at 30 s", () => {
		const now = vi.spyOn(Date, "now");
		now.mockReturnValue(1_000);
		draw(false);
		act(() => requestAskOpen("s1", "a-3f07", 1_000));
		now.mockReturnValue(1_000 + ASK_OPEN_REQUEST_TTL_MS + 1);
		draw(true);
		expect(control.visible).toBe(false);
	});

	it("ignores a request for another conversation", () => {
		draw(true);
		act(() => requestAskOpen("s2", "a-9a2c"));
		expect(control.visible).toBe(false);
		expect(peekAskOpenRequest()).not.toBeNull();
	});
});
