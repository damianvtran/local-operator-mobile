import { describe, expect, it } from "vitest";
import type { TranscriptEntry } from "@/contracts";
import { decodeInlineUi, isInlineReply } from "./inline-ui-parts";
import { LIVE_INLINE_UI, withInlineUi } from "./live-inline-ui";
import { reuseRows } from "./row-identity";

const bar = { type: "bar", title: "Readings", data: [["A", -2]] };
const row = {
	id: "answer",
	kind: "assistant",
	text: "Legacy!",
} as TranscriptEntry;
const message = (widgets: unknown, text = "A😀\r\nB") => ({
	version: 1,
	text,
	widgets,
});
const wire = (answer: unknown) => ({ version: 1, messages: { answer } });
const placement = (offset: number, payload: unknown = bar) => ({
	offset,
	payload,
});

it("uses exact UTF-16 offsets and retains provider order at identical offsets", () => {
	const [rich] = withInlineUi(
		wire(message([placement(0), placement(5), placement(5), placement(6)])),
		[row],
	);
	expect(rich?.text).toBe("Legacy!");
	expect(rich?.[LIVE_INLINE_UI]).toEqual([
		{ kind: "ui", value: bar },
		{ kind: "markdown", text: "A😀\r\n" },
		{ kind: "ui", value: bar },
		{ kind: "ui", value: bar },
		{ kind: "markdown", text: "B" },
		{ kind: "ui", value: bar },
	]);
});

it("accepts the Core projection after a lone CR without allowing a CRLF split", () => {
	// Core retains the original CR before the widget and inserts another CR
	// after it, so the splice cannot turn this boundary into a CRLF interior.
	const [rich] = withInlineUi(wire(message([placement(5)], "Hi😀\r\rBye")), [
		row,
	]);
	expect(rich?.[LIVE_INLINE_UI]).toEqual([
		{ kind: "markdown", text: "Hi😀\r" },
		{ kind: "ui", value: bar },
		{ kind: "markdown", text: "\rBye" },
	]);
});

it.each([
	undefined,
	{ version: 2, text: "", widgets: [placement(0)] },
	{ version: 1, widgets: [placement(0)] },
	message([]),
	message([placement(-1)]),
	message([placement(4)], "**bold text**\n\nAfter"), // inside Markdown emphasis
	message([placement(4)]), // between CR and LF
	message([placement(2)]), // inside the emoji's surrogate pair
	message([placement(8)]),
	message([placement(1.2)]),
	message([placement(5), placement(3)]),
	message([placement(0), placement(5, { type: "unknown" })]),
])(
	"leaves legacy prose untouched when one message envelope is invalid (%#)",
	(envelope) => {
		expect(withInlineUi(wire(envelope), [row])[0]).toBe(row);
	},
);

it("does not associate a widget with unknown, non-assistant or ambiguous row ids", () => {
	const overlay = wire(message([placement(0)]));
	const different = { ...row, id: "other-answer" };
	const user = { ...row, kind: "user" as const };
	const duplicate = { ...row, text: "Other answer with the same id" };
	const rows = [different, user, row, duplicate];
	expect(withInlineUi(overlay, rows)).toEqual(rows);
});

it("keeps an accepted overlay when a later frame omits or does not address the row", () => {
	const accepted = withInlineUi(wire(message([placement(0)])), [row]);
	const parts = accepted[0]?.[LIVE_INLINE_UI];
	expect(parts).toBeDefined();
	expect(withInlineUi(undefined, [row], accepted)[0]?.[LIVE_INLINE_UI]).toBe(
		parts,
	);
	expect(withInlineUi(null, [{ ...row }], accepted)[0]?.[LIVE_INLINE_UI]).toBe(
		parts,
	);
	// A valid envelope that addresses only another row is a partial sidecar,
	// not a removal signal for this unchanged row either.
	const partial = { version: 1, messages: { other: message([placement(0)]) } };
	expect(withInlineUi(partial, [row], accepted)[0]?.[LIVE_INLINE_UI]).toBe(
		parts,
	);
});

it("clears a retained overlay on an explicit null tombstone, a replacement envelope or changed row text", () => {
	const accepted = withInlineUi(wire(message([placement(0)])), [row]);
	expect(accepted[0]?.[LIVE_INLINE_UI]).toBeDefined();
	const tombstone = { version: 1, messages: { answer: null } };
	expect(
		withInlineUi(tombstone, [row], accepted)[0]?.[LIVE_INLINE_UI],
	).toBeUndefined();
	// A placement is an offset into the row's exact text.
	expect(
		withInlineUi(undefined, [{ ...row, text: "Changed prose" }], accepted)[0]?.[
			LIVE_INLINE_UI
		],
	).toBeUndefined();
	const replacement = { type: "bar", title: "Next", data: [["B", 1]] };
	expect(
		withInlineUi(
			wire(message([placement(0, replacement)], "")),
			[row],
			accepted,
		)[0]?.[LIVE_INLINE_UI],
	).toEqual([{ kind: "ui", value: replacement }]);
	// A present envelope we cannot decode supersedes the old overlay (fail closed).
	expect(
		withInlineUi({ version: 2, messages: {} }, [row], accepted)[0]?.[
			LIVE_INLINE_UI
		],
	).toBeUndefined();
});

it("updates an aligned or moved memoized row when only the typed presentation changes", () => {
	const rich = withInlineUi(wire(message([placement(0)])), [row])[0];
	if (!rich) throw new Error("Expected rich row");
	const user = { ...row, id: "prompt", kind: "user" as const };
	expect(reuseRows([rich, user], [row, user])[0]).toBe(row);
	expect(reuseRows([rich, user], [user, row])[1]).toBe(row);
});

describe("v1 reply overlays", () => {
	const item = { label: "Explain", prompt: "  Tell me why.\n" };
	const actions = { type: "actions", title: "Next", items: [item] };
	const text = { id: " notes ", label: "Notes", kind: "text" };
	const single = {
		id: "one",
		label: "Pick one",
		kind: "single",
		options: [" A ", "B"],
	};
	const multi = { ...single, id: "many", label: "Pick any", kind: "multi" };
	const preferences = (...fields: unknown[]) => ({
		type: "preferences",
		title: "Choose",
		fields,
	});
	const full = "😀".repeat(128);
	const short = "😀".repeat(32);

	it("preserves raw IDs, text, choices and defaults at the UTF-16 bounds", () => {
		const card = {
			...preferences(
				{ ...text, placeholder: "", default: full },
				{ ...single, default: " A " },
				{ ...multi, default: ["B", " A "] },
				{ ...multi, id: short, default: [] },
				{
					...multi,
					id: "more",
					options: Array.from({ length: 10 }, (_, i) => String(i)),
				},
				{ ...text, id: "備考", label: full },
			),
			submitLabel: short,
			description: full,
		};
		const choices = {
			...actions,
			title: full,
			items: [
				item,
				...Array(7).fill({ label: full, description: "", prompt: full }),
			],
		};
		for (const value of [choices, card]) {
			const ui = decodeInlineUi(value);
			expect(ui).toStrictEqual(value);
			expect(ui && isInlineReply(ui)).toBe(true);
		}
		const chart = decodeInlineUi(bar);
		expect(chart && isInlineReply(chart)).toBe(false);
	});

	it.each([
		"agents",
		"agent-hub",
		"schedules",
		"projects",
		"browser",
		"library",
		"notifications",
		"team-bridge",
		...[
			"general",
			"models",
			"integrations",
			"imports",
			"instructions",
			"notifications",
			"appearance",
			"voice",
			"shortcuts",
			"account",
			"privacy",
		].map((panel) => `settings:${panel}`),
	])("keeps %s as a desktop hint alongside a reply", (target) => {
		const value = { ...actions, items: [{ label: "Desktop", target }, item] };
		expect(decodeInlineUi(value)).toStrictEqual(value);
	});

	it.each([
		"__proto__",
		"constructor",
		"prototype",
		"toString",
		"toLocaleString",
		"valueOf",
		"hasOwnProperty",
		"isPrototypeOf",
		"propertyIsEnumerable",
		"__defineGetter__",
		"__defineSetter__",
		"__lookupGetter__",
		"__lookupSetter__",
	])("rejects padded prototype key %s", (id) => {
		expect(
			decodeInlineUi(preferences({ ...text, id: `\u0085 ${id}\t` })),
		).toBeNull();
	});

	it.each([
		{ ...actions, title: " " },
		{ ...actions, title: `${full}!` },
		{ ...actions, description: null },
		{ ...actions, command: "send" },
		{ ...actions, items: [] },
		{ ...actions, items: Array(9).fill(item) },
		...[
			null,
			{ label: "Only" },
			{ ...item, target: "agents" },
			{ ...item, url: "https://example.invalid" },
			{ ...item, label: "" },
			{ ...item, description: `${full}!` },
			{ ...item, prompt: "\n" },
			{ ...item, prompt: `${full}!` },
			...[
				"https://example.invalid",
				"settings:unknown",
				" agents ",
				"constructor",
				1,
			].map((target) => ({ label: "Desktop", target })),
		].map((bad) => ({ ...actions, items: [item, bad] })),
		{ ...preferences(text), submitLabel: " " },
		{ ...preferences(text), submitLabel: `${short}!` },
		{ ...preferences(text), description: `${full}!` },
		{ ...preferences(text), autoSubmit: true },
		preferences(),
		preferences(
			...Array.from({ length: 7 }, (_, i) => ({ ...text, id: String(i) })),
		),
		preferences(text, { ...single, id: "notes" }),
		preferences(null),
		preferences({ ...text, id: `${short}!` }),
		preferences({ ...text, id: " " }),
		preferences({ ...text, label: "" }),
		preferences({ ...text, kind: "password" }),
		preferences({ ...text, command: "send" }),
		preferences({ ...text, options: [] }),
		preferences({ ...text, default: [] }),
		preferences({ ...text, placeholder: `${full}!` }),
		preferences({ ...single, placeholder: "" }),
		preferences({ ...single, options: ["A"] }),
		preferences({
			...single,
			options: Array.from({ length: 11 }, (_, i) => String(i)),
		}),
		preferences({ ...single, options: ["A", " "] }),
		preferences({ ...single, options: ["A", " A "] }),
		preferences({ ...single, default: "A" }),
		preferences({ ...single, default: ["B"] }),
		preferences({ ...multi, default: "B" }),
		preferences({ ...multi, default: ["B", "B"] }),
		preferences({ ...multi, default: ["B", "A"] }),
	])(
		"rejects a malformed reply and falls back for its entire message (%#)",
		(bad) => {
			expect(decodeInlineUi(bad)).toBeNull();
			const overlay = wire(message([placement(0, actions), placement(5, bad)]));
			expect(withInlineUi(overlay, [row])[0]).toBe(row);
		},
	);
});

describe("native inline UI catalog", () => {
	const title = "Readings";
	const labels = ["A"];
	const series = [{ label: "Count", values: [1] }];
	const base = { type: "series", title, labels, series };
	it.each([
		bar,
		...(["line", "histogram", "pie"] as const).map((type) => ({
			type,
			title,
			data: [["A", 1]],
		})),
		{ type: "scatter", title, xLabel: "X", yLabel: "Y", data: [[1, -2]] },
		{ type: "table", title, columns: labels, rows: [["α"]] },
		{ type: "spreadsheet", title, columns: labels, rows: [[null], [1]] },
		{
			type: "heatmap",
			title,
			columns: labels,
			rowLabels: labels,
			rows: [[null]],
		},
		...(["grouped", "stacked", "percent"] as const).map((mode) => ({
			...base,
			mode,
		})),
		{
			...base,
			mode: "dual",
			unit: "items",
			rightUnit: "Hz",
			series: [
				{ ...series[0], axis: "left" },
				{ label: "Rate", axis: "right", values: [2] },
			],
		},
	])("decodes valid $type $mode data", (payload) => {
		expect(decodeInlineUi(payload)).toMatchObject(payload);
	});

	it.each([
		{ ...bar, data: [["A", Infinity]] },
		{ ...bar, type: "pie" },
		{ ...base, mode: "percent", series: [{ label: "Zero", values: [0] }] },
	])("does not admit invalid numeric data (%#)", (payload) => {
		expect(decodeInlineUi(payload)).toBeNull();
	});
});

it("preserves exact grid strings and fractions but rejects lossy numeric wire tokens", () => {
	const max = Number.MAX_SAFE_INTEGER;
	const incoming = JSON.parse("9007199254740993") as unknown;
	const table = { type: "table", title: "Exact", columns: ["N"] };
	expect(decodeInlineUi({ ...table, rows: [[incoming]] })).toBeNull();
	expect(
		decodeInlineUi({ ...table, rows: [["9007199254740993"], [max], [1.765]] }),
	).toMatchObject({ rows: [["9007199254740993"], [max], [1.765]] });
	for (const value of [incoming, -9007199254740992, 1e20]) {
		const payloads = [
			{ ...bar, data: [["A", value]] },
			{
				type: "scatter",
				title: "XY",
				xLabel: "X",
				yLabel: "Y",
				data: [[1, value]],
			},
			{
				type: "heatmap",
				title: "Heat",
				columns: ["A"],
				rowLabels: ["B"],
				rows: [[value]],
			},
			{
				type: "series",
				title: "Trend",
				mode: "grouped",
				labels: ["A"],
				series: [{ label: "B", values: [value] }],
			},
			{ ...table, type: "spreadsheet", rows: [[null], [value]] },
		];
		for (const payload of payloads) {
			expect(decodeInlineUi(payload)).toBeNull();
			expect(
				withInlineUi(wire(message([placement(0, payload)])), [row])[0],
			).toBe(row);
		}
	}
});

describe("image_grid inline UI payload", () => {
	const item = { src: "/tmp/before.png", label: "Before" };
	const grid = { type: "image_grid", title: "Screenshots", images: [item] };

	it("decodes and rebuilds clean payloads with default columns 2", () => {
		const decoded = decodeInlineUi({
			...grid,
			extra: "dropped",
			images: [{ src: "  /tmp/before.png ", label: "  Before  " }],
		});
		expect(decoded).toStrictEqual({
			type: "image_grid",
			title: "Screenshots",
			columns: 2,
			images: [{ src: "/tmp/before.png", label: "Before" }],
		});
		const noLabel = decodeInlineUi({
			type: "image_grid",
			title: "T",
			columns: 1,
			images: [{ src: "~/Pictures/é😀 shot.png" }],
		});
		expect(noLabel).toStrictEqual({
			type: "image_grid",
			title: "T",
			columns: 1,
			images: [{ src: "~/Pictures/é😀 shot.png" }],
		});
		if (noLabel?.type !== "image_grid") throw new Error("expected grid");
		expect("label" in (noLabel.images[0] ?? {})).toBe(false);
		for (const columns of [1, 2, 3, 4]) {
			expect(decodeInlineUi({ ...grid, columns })).toMatchObject({ columns });
		}
		const maxSized = decodeInlineUi({
			...grid,
			title: "x".repeat(256),
			images: Array.from({ length: 16 }, () => ({
				src: `/${"a".repeat(1022)}`,
				label: "y".repeat(128),
			})),
		});
		expect(maxSized?.type).toBe("image_grid");
	});

	it.each([
		{ ...grid, title: "" },
		{ ...grid, title: " \n " },
		{ ...grid, title: "x".repeat(257) },
		{ ...grid, columns: 0 },
		{ ...grid, columns: 5 },
		{ ...grid, columns: -1 },
		{ ...grid, columns: 2.5 },
		{ ...grid, columns: "2" },
		{ ...grid, columns: true },
		{ ...grid, columns: null },
		{ ...grid, columns: Number.NaN },
		{ ...grid, columns: Infinity },
		{ ...grid, images: [] },
		{ ...grid, images: Array.from({ length: 17 }, () => item) },
		{ ...grid, images: new Array(2) },
		{ ...grid, images: "nope" },
		{ ...grid, images: [null] },
		{ ...grid, images: ["/tmp/before.png"] },
		{ ...grid, images: [{ ...item, caption: "nope" }] },
		{ ...grid, images: [{ ...item, extra: 1 }] },
		{ ...grid, images: [{ label: "missing src" }] },
		...[
			"",
			"   ",
			"relative/a.png",
			"https://example.com/a.png",
			"file:///tmp/a.png",
			"//server/share/a.png",
			"../a.png",
			"/tmp/../a.png",
			"~/a/..",
			"/tmp/..",
			"/tmp/<b>.png",
			"/tmp/>.png",
			"/tmp/a\nb.png",
			"/tmp/a\rb.png",
			"/tmp/a\tb.png",
			"/tmp/a\u0000b.png",
			"/tmp/a\u007fb.png",
			"/tmp/a\u0085b.png",
			"/tmp/a\u200bb.png",
			"/tmp/a\u200fb.png",
			"/tmp/a\u202ab.png",
			"/tmp/a\u202eb.png",
			"/tmp/a\u2060b.png",
			"/tmp/a\u206fb.png",
			"/tmp/a\ufeffb.png",
			"/tmp/a.png\ufeff",
			"\ufeff/tmp/a.png",
			"/tmp/\ue000.png",
			"/tmp/\uf8ff.png",
			`/${"a".repeat(1024)}`,
		].map((src) => ({ ...grid, images: [{ src }] })),
		...[
			"",
			"   ",
			"z".repeat(129),
			"a\nb",
			"a\rb",
			"a\tb",
			"a\u0000b",
			"a\u007fb",
			"a\u009fb",
		].map((label) => ({ ...grid, images: [{ src: "/tmp/a.png", label }] })),
		{ ...grid, images: [{ src: "/tmp/a.png", label: 42 }] },
		{ ...grid, images: [{ src: "/tmp/a.png", label: null }] },
	])("rejects invalid image_grid payloads (%#)", (payload) => {
		expect(decodeInlineUi(payload)).toBeNull();
		expect(withInlineUi(wire(message([placement(0, payload)])), [row])[0]).toBe(
			row,
		);
	});
});

describe("sidecar span replacement semantics", () => {
	const grid = (title: string, src: string) => ({
		type: "image_grid",
		title,
		columns: 2,
		images: [{ src, label: `${title} label` }],
	});
	const fallback = (title: string, src: string) =>
		`**${title}**\n\n![${title} label](<${src}>)`;

	it("replaces exact fallback Markdown range with one ui part and keeps surrounding prose", () => {
		const payload = grid("Before/after", "/tmp/a b.png");
		const F = fallback("Before/after", "/tmp/a b.png");
		const text = `Intro prose\r\n\n${F}\n\nTrailing prose`;
		const offset = "Intro prose\r\n\n".length;
		const [rich] = withInlineUi(
			wire(message([{ offset, span: F.length, payload }], text)),
			[row],
		);
		expect(rich?.text).toBe("Legacy!");
		const parts = rich?.[LIVE_INLINE_UI] ?? [];
		expect(parts).toEqual([
			{ kind: "markdown", text: "Intro prose\r\n\n" },
			{
				kind: "ui",
				value: {
					type: "image_grid",
					title: "Before/after",
					columns: 2,
					images: [{ src: "/tmp/a b.png", label: "Before/after label" }],
				},
			},
			{ kind: "markdown", text: "\n\nTrailing prose" },
		]);
		expect(
			parts.some((p) => p.kind === "markdown" && p.text.includes("![")),
		).toBe(false);
	});

	it("replaces consecutive spanned placements without overlap or duplicated fallback", () => {
		const g1 = grid("One", "/tmp/1.png");
		const g2 = grid("Two", "/tmp/2.png");
		const F1 = fallback("One", "/tmp/1.png");
		const F2 = fallback("Two", "/tmp/2.png");
		const text = `${F1}\n\n${F2}`;
		const [rich] = withInlineUi(
			wire(
				message(
					[
						{ offset: 0, span: F1.length, payload: g1 },
						{
							offset: F1.length + 2,
							span: F2.length,
							payload: g2,
						},
					],
					text,
				),
			),
			[row],
		);
		const parts = rich?.[LIVE_INLINE_UI] ?? [];
		expect(parts.map((p) => p.kind)).toEqual(["ui", "markdown", "ui"]);
		expect(parts[1]).toEqual({ kind: "markdown", text: "\n\n" });
	});

	it("handles span ending at EOF, span 0 and omitted span without eating adjacent text", () => {
		const payload = grid("Tail", "/tmp/tail.png");
		const F = fallback("Tail", "/tmp/tail.png");
		const text = `Lead\n${F}`;
		const [atEof] = withInlineUi(
			wire(message([{ offset: 5, span: F.length, payload }], text)),
			[row],
		);
		expect(atEof?.[LIVE_INLINE_UI]).toHaveLength(2);
		expect(atEof?.[LIVE_INLINE_UI]?.[0]).toEqual({
			kind: "markdown",
			text: "Lead\n",
		});

		const omitted = withInlineUi(wire(message([placement(0)], "\nhello")), [
			row,
		])[0];
		// Explicit span:0 obeys the end line-boundary rule too (here text[0] is \n).
		const explicitZero = withInlineUi(
			wire(message([{ ...placement(0), span: 0 }], "\nhello")),
			[row],
		)[0];
		expect(explicitZero?.[LIVE_INLINE_UI]).toEqual(omitted?.[LIVE_INLINE_UI]);
		// span:0 whose end falls mid-line is refused to fallback text.
		expect(
			withInlineUi(wire(message([{ ...placement(0), span: 0 }])), [row])[0],
		).toBe(row);
	});

	it("rejects overlapping placements where the next offset falls inside a prior span", () => {
		const g = grid("A", "/tmp/a.png");
		const text = "aaa\nbbb\nccc";
		// end 7 is the second newline (a line boundary), while offset 4 is also
		// a line boundary and lies strictly inside [0, 7).
		const [rich] = withInlineUi(
			wire(
				message(
					[
						{ offset: 0, span: 7, payload: g },
						{ offset: 4, span: 3, payload: g },
					],
					text,
				),
			),
			[row],
		);
		expect(rich).toBe(row);
		// The non-overlapping neighbour boundaries succeed.
		const [ok] = withInlineUi(
			wire(
				message(
					[
						{ offset: 0, span: 3, payload: g },
						{ offset: 4, span: 3, payload: g },
					],
					text,
				),
			),
			[row],
		);
		expect(ok?.[LIVE_INLINE_UI]).toEqual([
			{ kind: "ui", value: expect.objectContaining({ type: "image_grid" }) },
			{ kind: "markdown", text: "\n" },
			{ kind: "ui", value: expect.objectContaining({ type: "image_grid" }) },
			{ kind: "markdown", text: "\nccc" },
		]);
	});

	it.each([-1, 1.5, "3", true, null, Number.NaN, Number.POSITIVE_INFINITY])(
		"rejects invalid span value %s cleanly to fallback text",
		(span) => {
			const envelope = message(
				[{ offset: 0, span, payload: bar }],
				"Line one\nLine two\n",
			);
			expect(withInlineUi(wire(envelope), [row])[0]).toBe(row);
		},
	);

	it("rejects mid-line span end and span past text.length", () => {
		expect(
			withInlineUi(
				wire(message([{ offset: 0, span: 2, payload: bar }], "abcd\nef")),
				[row],
			)[0],
		).toBe(row);
		expect(
			withInlineUi(
				wire(message([{ offset: 0, span: 999, payload: bar }], "abcd\n")),
				[row],
			)[0],
		).toBe(row);
	});

	it("accounts for span placements in the sidecar byte budget", () => {
		// Leave only ~120 bytes of sidecar budget for widgets; a grid placement
		// serialized with its span exceeds that even though text fits budget.
		const filler = "x\n".repeat(24_520);
		const envelope = message(
			[{ offset: 0, span: 1, payload: { ...bar, title: "t".repeat(100) } }],
			filler,
		);
		expect(withInlineUi(wire(envelope), [row])[0]).toBe(row);
		const small = withInlineUi(
			wire(message([{ offset: 0, span: 1, payload: bar }], "x\nshort")),
			[row],
		)[0];
		expect(small?.[LIVE_INLINE_UI]).toEqual([
			{ kind: "ui", value: bar },
			{ kind: "markdown", text: "\nshort" },
		]);
	});
});

describe("timeline inline UI", () => {
	const event = (overrides: Record<string, unknown> = {}) => ({
		date: "1833",
		label: "Factory Act + inspectors",
		description: "First effective factory inspectors appointed",
		...overrides,
	});
	const base = (overrides: Record<string, unknown> = {}) => ({
		type: "timeline",
		title: "Industrial Revolution to Workers' Rights",
		events: [event()],
		...overrides,
	});

	it("normalizes trims, omits blank description and highlight, and emits exact key order", () => {
		const decoded = decodeInlineUi(
			base({
				title: "  Milestones \n",
				events: [
					event({
						date: " 1802 ",
						label: " First Factory Act ",
						description: "  Limited child labour hours  ",
					}),
					event({
						date: " 1819 ",
						label: " Cotton Mills Act ",
						description: "   \t\n ",
					}),
					{
						date: "1833",
						label: "No description key",
					},
				],
				highlight: ["  First Factory Act  ", " Cotton Mills Act "],
			}),
		);
		expect(decoded).toEqual({
			type: "timeline",
			title: "Milestones",
			events: [
				{
					date: "1802",
					label: "First Factory Act",
					description: "Limited child labour hours",
				},
				{ date: "1819", label: "Cotton Mills Act" },
				{ date: "1833", label: "No description key" },
			],
			highlight: ["First Factory Act", "Cotton Mills Act"],
		});
		if (decoded?.type !== "timeline") throw new Error("expected");
		expect(Object.keys(decoded)).toEqual([
			"type",
			"title",
			"events",
			"highlight",
		]);
		expect(Object.keys(decoded.events[0] ?? {})).toEqual([
			"date",
			"label",
			"description",
		]);
		expect(Object.keys(decoded.events[1] ?? {})).toEqual(["date", "label"]);

		const noOptional = decodeInlineUi(base());
		expect(noOptional).toEqual({
			type: "timeline",
			title: "Industrial Revolution to Workers' Rights",
			events: [
				{
					date: "1833",
					label: "Factory Act + inspectors",
					description: "First effective factory inspectors appointed",
				},
			],
		});
		expect(noOptional && "highlight" in noOptional).toBe(false);
	});

	it("accepts the max sizes and UTF-16 boundaries", () => {
		const emoji32 = "😀".repeat(32); // 64 UTF-16 code units
		const emoji33 = "😀".repeat(33); // 66 UTF-16 code units
		expect(emoji32.length).toBe(64);
		expect(emoji33.length).toBe(66);
		expect(
			decodeInlineUi(
				base({
					title: "t".repeat(256),
					events: Array.from({ length: 32 }, () =>
						event({
							date: emoji32,
							label: "l".repeat(64),
							description: "d".repeat(256),
						}),
					),
					highlight: Array.from(
						{ length: 8 },
						(_, i) => `${i}${"h".repeat(62)}`,
					),
				}),
			),
		).not.toBeNull();
		// Trimmed highlight length (not raw) governs the 64-unit cap.
		const padded63 = `   ${"x".repeat(63)}   `;
		const padded = decodeInlineUi(base({ highlight: [padded63] }));
		expect(padded).toMatchObject({ highlight: ["x".repeat(63)] });
		// Untrimmed date/label at 65 raw units fails even if trimmed fits.
		expect(
			decodeInlineUi(base({ events: [event({ date: ` ${"a".repeat(64)}` })] })),
		).toBeNull();
	});

	it.each([
		["non-object", null],
		["array root", []],
		["extra top key", base({ extra: 1 })],
		["blank title", base({ title: "   " })],
		["title 257 units", base({ title: "t".repeat(257) })],
		["title non-string", base({ title: 42 })],
		["events not array", base({ events: "1833" })],
		["0 events", base({ events: [] })],
		["33 events", base({ events: Array.from({ length: 33 }, () => event()) })],
		["event null", base({ events: [null] })],
		["event array", base({ events: [["1833", "Act"]] })],
		["extra event key", base({ events: [event({ note: "x" })] })],
		["blank date", base({ events: [event({ date: " \n " })] })],
		["date 65 units", base({ events: [event({ date: "d".repeat(65) })] })],
		[
			"33-emoji date (66 units)",
			base({ events: [event({ date: "😀".repeat(33) })] }),
		],
		["blank label", base({ events: [event({ label: "" })] })],
		["label 65 units", base({ events: [event({ label: "l".repeat(65) })] })],
		[
			"description 257 units",
			base({ events: [event({ description: "d".repeat(257) })] }),
		],
		[
			"description non-string",
			base({ events: [event({ description: 1802 })] }),
		],
		[
			"description explicit undefined key",
			base({ events: [event({ description: undefined })] }),
		],
		["highlight empty array", base({ highlight: [] })],
		[
			"highlight 9 items",
			base({ highlight: Array.from({ length: 9 }, (_, i) => `e${i}`) }),
		],
		["highlight not array", base({ highlight: "Factory Act + inspectors" })],
		["highlight non-string entry", base({ highlight: [42] })],
		["highlight whitespace-only entry", base({ highlight: ["   "] })],
		[
			"highlight trimmed 65 units",
			base({ highlight: [`  ${"h".repeat(65)}  `] }),
		],
		["highlight explicit undefined key", base({ highlight: undefined })],
	])("rejects invalid timeline (%s)", (_label, value) => {
		expect(decodeInlineUi(value)).toBeNull();
	});

	it("replaces a span-carrying timeline fallback F with exact UTF-16 slicing and preserves prose", () => {
		const rawPayload = base({
			title: "  Workers' Rights ",
			events: [
				{
					date: " 1833 ",
					label: " Factory inspectors ",
					description: " Appointed ",
				},
			],
			highlight: [" Factory inspectors "],
		});
		const normalized = {
			type: "timeline",
			title: "Workers' Rights",
			events: [
				{
					date: "1833",
					label: "Factory inspectors",
					description: "Appointed",
				},
			],
			highlight: ["Factory inspectors"],
		};
		const fallbackF =
			"**Workers' Rights**\n\n- 1833 — **Factory inspectors** — Appointed";
		const padded = `\n\n${fallbackF}\n\n`;
		// Non-BMP prefix (2 UTF-16 units per emoji) exercises UTF-16 offset math.
		const before = "Intro 😀 prose\n";
		// Core `_parts` yields separator "\n" after padded F, so text[end] is a newline.
		const separator = "\n";
		const after = "Trailing **markdown** 😀 with [link](https://example.com)\n";
		const text = `${before}${padded}${separator}${after}`;
		const offset = before.length;
		const span = padded.length;
		const answerRow: TranscriptEntry = {
			...row,
			id: "answer",
			text: text,
		};
		const envelope = {
			version: 1,
			text,
			widgets: [{ offset, span, payload: rawPayload }],
		};
		const [rich] = withInlineUi(wire(envelope), [answerRow]);
		expect(rich).not.toBe(answerRow);
		expect(rich?.text).toBe(text); // row.text stays untouched
		expect(rich?.[LIVE_INLINE_UI]).toEqual([
			{ kind: "markdown", text: before },
			{ kind: "ui", value: normalized },
			{ kind: "markdown", text: `${separator}${after}` },
		]);
		// Envelope text round-trips to exact prose with F dropped only in parts.
		const parts = rich?.[LIVE_INLINE_UI] ?? [];
		const proseOnly = parts
			.filter((p) => p.kind === "markdown")
			.map((p) => (p.kind === "markdown" ? p.text : ""))
			.join("");
		expect(proseOnly).toBe(`${before}${separator}${after}`);
		expect(proseOnly).not.toContain("Factory inspectors");

		// EOF placement (no trailing prose) works when span reaches text.length.
		const eofText = `${before}${padded}`;
		const [atEof] = withInlineUi(
			wire({
				version: 1,
				text: eofText,
				widgets: [{ offset, span, payload: normalized }],
			}),
			[answerRow],
		);
		expect(atEof?.[LIVE_INLINE_UI]).toEqual([
			{ kind: "markdown", text: before },
			{ kind: "ui", value: normalized },
		]);
	});

	it.each([
		["extra top key", base({ extra: true })],
		["0 events", base({ events: [] })],
		["highlight []", base({ highlight: [] })],
		["highlight 65 trimmed", base({ highlight: ["h".repeat(65)] })],
		[
			"blank description key wrong type",
			base({ events: [event({ description: null })] }),
		],
		["unknown type", { type: "timeline_v2", title: "T", events: [event()] }],
	])(
		"fails closed to untouched legacy row.text for corrupt timeline payload (%s)",
		(_label, payload) => {
			const F = "**Title**\n\n- 1833 — Event";
			const padded = `\n\n${F}\n\n`;
			// Valid span line boundaries so ONLY the corrupt payload triggers fallback.
			const text = `Before 😀\n${padded}\nAfter\n`;
			const answerRow: TranscriptEntry = { ...row, text };
			const [result] = withInlineUi(
				wire({
					version: 1,
					text,
					widgets: [
						{ offset: "Before 😀\n".length, span: padded.length, payload },
					],
				}),
				[answerRow],
			);
			expect(result).toBe(answerRow);
			expect(result?.[LIVE_INLINE_UI]).toBeUndefined();
			expect(result?.text).toBe(text);
			expect(result?.text).toContain(F);
		},
	);
});
