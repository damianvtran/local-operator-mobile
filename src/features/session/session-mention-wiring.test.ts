import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Source wiring check for inline session mentions (mirroring `ask-chip-wiring.test.ts`).
 *
 * Ensures trusted prose surfaces (`transcript-row.tsx` AssistantMarkdown +
 * `session/[id].tsx`, and `notification-detail.tsx`) opt into session mention
 * chips, while untrusted/read-only surfaces (`library-detail.tsx`,
 * `bridge-card-body.tsx`, `tool-row.tsx`, `team-bridge/thread-screen.tsx`)
 * never enable `SessionChipDrawnContext`.
 */
const read = (path: string) =>
	readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");

const MARKDOWN = read("components/markdown.tsx");
const TRANSCRIPT_ROW = read("components/transcript-row.tsx");
const SESSION_SCREEN = read("../../../app/(app)/session/[id].tsx");
const NOTIFICATION_DETAIL = read("../notifications/notification-detail.tsx");
const LIBRARY_DETAIL = read("../library/library-detail.tsx");
const BRIDGE_CARD_BODY = read("components/bridge-card-body.tsx");
const TOOL_ROW = read("components/tool-row.tsx");
const TEAM_BRIDGE_THREAD = read("../team-bridge/thread-screen.tsx");

describe("inline session mention wiring", () => {
	it("intercepts session: links in markdown.tsx before safeMarkdownHref", () => {
		expect(MARKDOWN).toContain("isSessionScheme(span.href)");
		expect(MARKDOWN).toContain("parseSessionHref(span.href)");
		expect(MARKDOWN).toContain("<SessionMentionChip");
		expect(MARKDOWN).toContain("sessionChipsDrawn()");
		expect(MARKDOWN).toContain("useSessionChipHost()");
	});

	it("enables chips in trusted surfaces: session transcript assistant turns and notification detail", () => {
		expect(TRANSCRIPT_ROW).toContain(
			"<SessionChipDrawnContext.Provider value>",
		);
		expect(SESSION_SCREEN).toContain(
			"<SessionMentionHost currentSessionId={sessionId}>",
		);
		expect(NOTIFICATION_DETAIL).toContain("<SessionMentionHost>");
		expect(NOTIFICATION_DETAIL).toContain(
			"<SessionChipDrawnContext.Provider value>",
		);
	});

	it("keeps untrusted and read-only markdown surfaces opted out", () => {
		for (const source of [
			LIBRARY_DETAIL,
			BRIDGE_CARD_BODY,
			TOOL_ROW,
			TEAM_BRIDGE_THREAD,
		]) {
			expect(source).not.toContain("SessionChipDrawnContext");
			expect(source).not.toContain("SessionMentionHost");
		}
	});
});
