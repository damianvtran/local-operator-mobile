import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { parsePayload, type TranscriptEntry } from "@/contracts";
import type { AssistantPart } from "@/features/session/inline-ui-parts";
import { LIVE_INLINE_UI } from "@/features/session/live-inline-ui";
import { transcriptRowTestID } from "@/features/session/projection";
import { reuseRows } from "@/features/session/row-identity";
import { fixtureBody } from "@/testing/fixture-relay";
import { SURFACE } from "@/ui/a11y";

/**
 * Operator report, iOS build 836: uneven gaps inside an expanded action group.
 * The live projection carries a blank assistant row per tool batch; painted as
 * prose (`px-4 py-1` around an empty Markdown) it opened a hole between two
 * tool rows. It must render a zero-size box that still carries the row's
 * testID and anchors — asserted on the RENDERED row (PR #234 R1-3), so a
 * refactor that keeps the behaviour keeps the test green.
 *
 * The Node host is the server renderer; the host primitives serialise
 * `className`/`testID` as `data-class`/`data-testid` (`live-glyph.test.tsx`'s
 * pattern), and the native-only modules the row reaches are stubbed.
 */
vi.mock("react-native", async (importOriginal) => {
	const actual = await importOriginal<typeof import("react-native")>();
	const { createElement } = await import("react");
	type HostProps = {
		children?: import("react").ReactNode;
		className?: string;
		testID?: string;
	};
	const host =
		(tag: string) =>
		({ children, className, testID }: HostProps) =>
			createElement(
				tag,
				{ "data-class": className, "data-testid": testID },
				children,
			);
	return {
		...actual,
		View: host("div"),
		Text: host("span"),
		Pressable: host("div"),
		ScrollView: host("div"),
	};
});

vi.mock("lucide-react-native", () => ({
	ChevronRight: () => null,
	Clock: () => null,
	GitFork: () => createElement("svg"),
}));
vi.mock("@/ui/appearance", () => ({
	useReducedMotion: () => false,
	useTheme: () => ({ active: { colors: { "user-bubble": "#ededed" } } }),
	useTokenColor: (role: string) => `token:${role}`,
}));

vi.mock("@/ui/text-scale-provider", () => ({
	useTextScale: () => ({ effectiveScale: 1 }),
}));

/* The prose arm's renderer pulls native modules the Node host cannot load; a
 * marker stands in so the test can tell the prose arm from the blank one. */
vi.mock("@/features/session/components/markdown", async () => {
	const { createElement } = await import("react");
	return {
		Markdown: ({
			text,
			assistantParts,
		}: {
			text: string;
			assistantParts?: readonly AssistantPart[];
		}) =>
			createElement(
				"p",
				{ "data-md": "" },
				text,
				assistantParts?.flatMap((part) =>
					part.kind === "ui" ? [part.value.title] : [],
				),
			),
	};
});

/* Arms this file never renders, whose imports reach `expo` (no `__DEV__` in
 * Node): stubbed so the row module loads; the blank and prose arms are real. */
vi.mock("@/features/session/components/imagegen-card", () => ({
	ImageGenCard: () => null,
}));
vi.mock("@/features/session/components/transcript-image", () => ({
	TranscriptImage: ({ testID }: { testID: string }) =>
		createElement("img", { "data-testid": testID }),
}));
vi.mock("@/features/session/components/tool-row", () => ({
	ToolRow: () => null,
}));
// Keep the row's real selection and text rendering; only the clamp's native
// SVG/measurement host is replaced, marking what the row puts inside it.
vi.mock("@/features/session/components/user-message-clamp", () => ({
	UserMessageClamp: ({
		children,
		lines,
	}: {
		children: (expand: () => void) => import("react").ReactNode;
		lines?: number;
	}) =>
		createElement(
			"div",
			{ "data-clamp": lines ?? "body" },
			children(() => {}),
		),
}));

vi.mock("@/ui/components/button", () => ({
	Button: ({ label }: { label: string }) =>
		createElement("button", { type: "button" }, label),
}));

import { TranscriptRow } from "./transcript-row";

const assistant = (id: string, text: string): TranscriptEntry => ({
	id,
	kind: "assistant",
	text,
	tool_call_id: "",
	tool_name: "",
	tool_state: "done",
	summary: "",
	intent: "",
	diff_added: 0,
	diff_removed: 0,
	elapsed_s: 0,
	error: "",
	details: {},
	images: [],
	final: true,
	text_complete: true,
});

const render = (entry: TranscriptEntry, streaming = false) =>
	renderToStaticMarkup(createElement(TranscriptRow, { entry, streaming }));

it("offers reporting only on finished answers in a reportable transcript, not standalone offline previews", () => {
	const entry = assistant("fixture-answer", "A synthetic reply");
	const reportable = (streaming: boolean) =>
		renderToStaticMarkup(
			createElement(TranscriptRow, { entry, streaming, reportable: true }),
		);
	expect(reportable(false)).toContain("Report response");
	expect(reportable(true)).not.toContain("Report response");
	expect(render(entry)).not.toContain("Report response");
});

const FORK_BEFORE_BUBBLE =
	/<svg><\/svg>.*Forked here.*bg-user-bubble.*>My prompt</;

describe("fork point", () => {
	const prompt = { ...assistant("fork", "My prompt"), kind: "user" } as const;
	const parse = (fork_point: unknown) =>
		parsePayload("sessionProjection", {
			...(fixtureBody("sse/sse-projection-live-idle.json") as object),
			transcript: [{ ...prompt, fork_point }],
		}).transcript[0] as TranscriptEntry;

	it.each([false, true])(
		"precedes the bubble once, including when condensed=%s",
		(condensed) => {
			const entry = parse(true);
			const markup = renderToStaticMarkup(
				createElement(TranscriptRow, { entry, condensed }),
			);
			expect(markup.match(/Forked here/g)).toHaveLength(1);
			expect(markup).toMatch(FORK_BEFORE_BUBBLE);
			expect(entry.text).toBe("My prompt");
		},
	);

	it("replaces a memoized prompt when only its marker changes", () => {
		const old = parse(undefined);
		const marked = parse(true);
		const next = reuseRows([old], [marked]);
		expect(next[0]).toBe(marked);
		expect(reuseRows(next, [parse(true)])).toBe(next);
	});

	it("requires an explicit boolean on a user row, never a steer or reply", () => {
		expect(render(prompt)).not.toContain("Forked here");
		expect(render(parse(false))).not.toContain("Forked here");
		for (const kind of ["steer", "assistant"] as const) {
			expect(render({ ...parse(true), kind })).not.toContain("Forked here");
		}
		expect(() => parse("true")).toThrow();
	});
});

describe("reply context in a user bubble", () => {
	const projected = (kind: "user" | "steer" | "assistant", text: string) =>
		parsePayload("sessionProjection", {
			// Use the same wire row and kind consumed by both the live and history list.
			...(fixtureBody("sse/sse-projection-live-idle.json") as object),
			transcript: [{ ...assistant("reply", text), kind }],
		}).transcript[0] as TranscriptEntry;

	it.each(["user", "steer"] as const)(
		"renders stacked multiline excerpts outside the %s body clamp",
		(kind) => {
			const markup = render(
				projected(
					kind,
					" \n<reply-to>First line\nSecond line</reply-to>\n<reply-to>Another excerpt</reply-to>\nMy actual reply",
				),
			);
			expect(markup).not.toContain("&lt;reply-to&gt;");
			const [context, body] = markup.split('data-clamp="body"');
			expect(context?.match(/data-clamp="1"/g)).toHaveLength(2);
			expect(context).toContain("First line\nSecond line");
			expect(context).toContain("Another excerpt");
			expect(body).toContain(">My actual reply<");
			expect(body).not.toContain("First line");
		},
	);

	it("keeps quote-only, literal mid-body, malformed, and assistant text distinct", () => {
		const quoteOnly = render(
			projected("user", "<reply-to>Context only</reply-to>"),
		);
		expect(quoteOnly).toContain("Context only");
		expect(quoteOnly).toContain('data-clamp="1"');
		expect(quoteOnly).not.toContain('data-clamp="body"');
		const literal = render(projected("user", "Explain <reply-to>x</reply-to>"));
		expect(literal).toContain("Explain &lt;reply-to&gt;x&lt;/reply-to&gt;");
		const malformed = render(projected("user", "<reply-to>not closed"));
		expect(malformed).toContain("&lt;reply-to&gt;not closed");
		const trailing = render(
			projected("user", "<reply-to>Context</reply-to>\n<reply-to>not closed"),
		);
		expect(trailing.split('data-clamp="body"')[1]).toContain(
			"&lt;reply-to&gt;not closed",
		);
		const assistantText = render(
			projected("assistant", "<reply-to>Literal</reply-to>"),
		);
		expect(assistantText).toContain("&lt;reply-to&gt;Literal&lt;/reply-to&gt;");
	});

	it.each(["user", "steer"] as const)(
		"preserves the condensed %s image policy alongside a reply",
		(kind) => {
			const entry = {
				...projected(kind, "<reply-to>Context</reply-to>\nBody"),
				images: [{ index: 7, mime_type: "image/png" }],
			};
			const props = {
				entry,
				loadImage: async () => null,
			};
			const image = 'data-testid="transcript-image-reply-7"';
			expect(
				renderToStaticMarkup(createElement(TranscriptRow, props)),
			).toContain(image);
			const condensed = renderToStaticMarkup(
				createElement(TranscriptRow, { ...props, condensed: true }),
			);
			expect(condensed).toContain('data-clamp="body"');
			expect(condensed.includes(image)).toBe(kind === "steer");
		},
	);
});

describe("a blank assistant row paints nothing", () => {
	it("does not collapse a widget-only answer as an empty tool placeholder", () => {
		const entry = {
			...assistant("widget-only", ""),
			[LIVE_INLINE_UI]: [
				{
					kind: "ui",
					value: {
						type: "bar",
						title: "Daily readings",
						data: [["Monday", 17]],
					},
				},
			],
		} satisfies import("@/features/session/live-inline-ui").DisplayTranscriptEntry;
		expect(render(entry, true)).toContain("Daily readings");
	});
	it("keeps a file-only historical answer visible and wires its sparse Save control", () => {
		const entry = {
			...assistant("file-only", ""),
			files: [
				{
					index: 3,
					filename: "retained-report.pdf",
					mime_type: "application/pdf",
					bytes: 200,
				},
			],
		};
		const markup = renderToStaticMarkup(
			createElement(TranscriptRow, {
				entry,
				loadFile: async () => ({
					bytes: new Uint8Array(),
					mimeType: "application/pdf",
				}),
			}),
		);
		expect(markup).toContain("retained-report.pdf");
		expect(markup).toContain("transcript-file-file-only-3");
		expect(markup).toContain("Save");
	});
	it("renders a bare box carrying its testID, with no prose padding or body", () => {
		const entry = assistant("a1", "");
		const markup = render(entry);
		expect(markup).toBe(
			`<div data-testid="${transcriptRowTestID(entry)}"></div>`,
		);
		expect(markup).not.toContain("py-1");
		expect(markup).not.toContain("data-md");
	});

	it("still carries the streaming anchor", () => {
		const markup = render(assistant("a1", "  \n "), true);
		expect(markup).toContain(`data-testid="${SURFACE.transcriptStreaming}"`);
		expect(markup).not.toContain("py-1");
	});

	it("turns back into prose once text arrives (control)", () => {
		const markup = render(assistant("a1", "on it"));
		expect(markup).toContain("py-1");
		expect(markup).toContain("data-md");
	});
});
