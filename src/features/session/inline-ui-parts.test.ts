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
