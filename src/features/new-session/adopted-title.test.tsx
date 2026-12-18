import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	type AdoptedTitleFrame,
	acceptAdoptedTitle,
	adoptedTitleFor,
	useReportAdoptedTitle,
} from "@/features/new-session/adopted-title";
import { installDomShim } from "@/testing/dom-shim";

const active = { scope: "route-a", sessionId: "session-a" };
const frame = (title: string, scope = "route-a", sessionId = "session-a") => ({
	scope,
	sessionId,
	title,
});

describe("adopted title frames", () => {
	it("accepts a late title and later renames without a remount", () => {
		const first = frame("Late title");
		expect(adoptedTitleFor(null, active)).toBe("");
		const accepted = acceptAdoptedTitle(null, first, active);
		expect(accepted).toBe(first);
		expect(adoptedTitleFor(accepted, active)).toBe("Late title");
		const renamed = frame("Renamed title");
		expect(acceptAdoptedTitle(accepted, renamed, active)).toBe(renamed);
		expect(adoptedTitleFor(renamed, active)).toBe("Renamed title");
	});

	it("rejects late frames and cleanups from another session or route", () => {
		const current = frame("Current");
		const otherSession = frame("Other", "route-a", "session-b");
		const otherRoute = frame("Old route", "route-old", "session-a");
		expect(acceptAdoptedTitle(current, otherSession, active)).toBe(current);
		expect(acceptAdoptedTitle(current, otherRoute, active)).toBe(current);
		expect(adoptedTitleFor(otherRoute, active)).toBe("");
		expect(
			adoptedTitleFor(current, { scope: "route-b", sessionId: "session-a" }),
		).toBe("");
	});

	it("keeps a blank or inactive title from replacing the computer chip", () => {
		expect(adoptedTitleFor(frame("  "), active)).toBe("");
		expect(adoptedTitleFor(null, { scope: "route-a", sessionId: null })).toBe(
			"",
		);
	});

	it("bails out for an unchanged frame", () => {
		const current: AdoptedTitleFrame = frame("Same");
		expect(acceptAdoptedTitle(current, frame("Same"), active)).toBe(current);
	});
});

function Reporter({
	sessionId,
	title,
	onTitle,
}: {
	sessionId: string;
	title: string;
	onTitle: (sessionId: string, title: string) => void;
}) {
	useReportAdoptedTitle(sessionId, title, onTitle);
	return null;
}

describe("startup title reporting", () => {
	let dom: ReturnType<typeof installDomShim>;
	let root: ReturnType<typeof createRoot>;
	beforeEach(() => {
		dom = installDomShim();
		root = createRoot(dom.container as Element);
	});
	afterEach(async () => {
		await act(async () => root.unmount());
		dom.dispose();
	});

	it("reports a title that arrives after mount and fences session cleanup", async () => {
		const onTitle = vi.fn();
		const render = (sessionId: string, title: string) =>
			act(async () =>
				root.render(createElement(Reporter, { sessionId, title, onTitle })),
			);
		await render("session-a", "");
		expect(onTitle).toHaveBeenLastCalledWith("session-a", "");
		await render("session-a", "Late title");
		expect(onTitle).toHaveBeenLastCalledWith("session-a", "Late title");
		await render("session-a", "Renamed title");
		expect(onTitle).toHaveBeenLastCalledWith("session-a", "Renamed title");
		await render("session-b", "");
		expect(onTitle).toHaveBeenCalledWith("session-a", "");
		expect(onTitle).toHaveBeenLastCalledWith("session-b", "");
	});
});
