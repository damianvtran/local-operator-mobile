import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * SOURCE CHECK on the call sites of the live-ask surfaces (PR 2d). The rules are
 * tested in `ask-live.test.ts`; what only a wire check can see is that the host
 * judges only while foregrounded, the screen draws what the rules say, and every
 * count surface reads the ONE live number.
 */
const read = (path: string) =>
	readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");

const HOST = read("ask-arrival-host.tsx");
const SCREEN = read("../../../app/(app)/session/[id].tsx");
const HOME = read("../home/home.tsx");
const RAIL = read("../sessions/conversations-pane.tsx");
const INBOX = read("../notifications/notifications.tsx");

describe("the arrival host's pill judging", () => {
	it("judges only while the app is in front, from the last successful read", () => {
		const judge = HOST.slice(HOST.indexOf("const judge = useCallback"));
		expect(judge.slice(0, 200)).toContain('AppState.currentState !== "active"');
		expect(judge).toContain(
			"const lastReadAt = askWatch.store.getState().readAt;",
		);
	});

	it("re-judges when a read lands, which is what clears the pill", () => {
		expect(HOST).toContain("askWatch.store.subscribe");
		expect(HOST).toContain("if (state.readAt === seen) return;");
	});

	it("keeps the stall refresh on the attempt clock (no refresh loop)", () => {
		expect(HOST).toContain(
			'if (verdict === "refresh-now") void askWatch.refresh();',
		);
	});
});

describe("the conversation screen", () => {
	it("draws the pill and refreshes the asks on a tap", () => {
		expect(SCREEN).toContain(
			"!isCloudRoute ? <AskConnectionPill onRefresh={refreshAsks} /> : null",
		);
		expect(SCREEN).toContain("void askWatch.refresh();");
	});

	it("keeps the bar through a reconnect: watcher fallback, marked may be out of date", () => {
		expect(SCREEN).toContain("asks={askBarAsks({");
		expect(SCREEN).toContain("projectionPresent: projection !== null");
		expect(SCREEN).toContain(
			"stale={askBarStale || askPillStale || askBarNoFrame}",
		);
		// a cold mount (no frame yet) goes through the same 6 s grace, never straight to the mark
		expect(SCREEN).toContain("useAskBarStale(runtime.projection === null)");
		expect(SCREEN).not.toContain("|| projection === null}");
	});
});

describe("one number on every count surface", () => {
	it("the home bell and the rail's Inbox row read the live badge", () => {
		expect(HOME).toContain("useLiveInboxBadge(inbox)");
		expect(RAIL).toContain("useLiveInboxBadge(inboxBlock)");
		expect(HOME).not.toContain("inboxBadgeCount(");
		expect(RAIL).not.toContain("inboxBadgeCount(");
	});

	it("the bell's accessible name says the count through the catalogue", () => {
		expect(HOME).toContain('t("mobile.chrome.destination.bell_count"');
		// zero is not a count: the name is the plain "Notifications"
		expect(HOME).toContain("inboxCount === null || inboxCount === 0");
		expect(HOME).not.toContain("unread`");
	});

	it("the inbox re-reads when the waiting asks change", () => {
		expect(INBOX).toContain("useReloadOnWaitingChange(reload);");
	});
});
