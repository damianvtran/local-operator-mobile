// Core's v1 schema (session/inline_ui_text.py). A target names a Desktop
// destination for display only: it is never a native route, URL or command.
const ACTION_TARGETS = [
	"agents",
	"agent-hub",
	"schedules",
	"projects",
	"browser",
	"library",
	"notifications",
	"team-bridge",
	"settings:general",
	"settings:models",
	"settings:integrations",
	"settings:imports",
	"settings:instructions",
	"settings:notifications",
	"settings:appearance",
	"settings:voice",
	"settings:shortcuts",
	"settings:account",
	"settings:privacy",
] as const;
export type InlineActionTarget = (typeof ACTION_TARGETS)[number];
export type InlineActionItem = { label: string; description?: string } & (
	| { prompt: string; target?: never }
	| { target: InlineActionTarget; prompt?: never }
);
export type InlineActions = {
	type: "actions";
	title: string;
	description?: string;
	items: InlineActionItem[];
};
export type InlinePreferenceField = { id: string; label: string } & (
	| { kind: "text"; placeholder?: string; default?: string }
	| { kind: "single"; options: string[]; default?: string }
	| { kind: "multi"; options: string[]; default?: string[] }
);
export type InlinePreferences = {
	type: "preferences";
	title: string;
	description?: string;
	submitLabel?: string;
	fields: InlinePreferenceField[];
};
export type InlineReply = InlineActions | InlinePreferences;

// Keep Core's full list, independent of which legacy accessors the JS engine
// implements. Whitespace variants must not bypass this or uniqueness checks.
const RESERVED_IDS = new Set([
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
]);

// Core's str.strip also recognizes the four separators and NEL. Normalize
// only for comparison; defaults, IDs and composer text must stay verbatim.
const isSpace = (char: string) =>
	char.trim() === "" || "\u001c\u001d\u001e\u001f\u0085".includes(char);
function normalized(text: string): string {
	let start = 0;
	let end = text.length;
	while (start < end && isSpace(text.charAt(start))) start++;
	while (end > start && isSpace(text.charAt(end - 1))) end--;
	return text.slice(start, end);
}

// JS lengths already count UTF-16 units.
const isText = (value: unknown): value is string =>
	typeof value === "string" && value.length <= 256;
const isLabel = (value: unknown): value is string =>
	isText(value) && normalized(value).length > 0;
const isShortLabel = (value: unknown): value is string =>
	isLabel(value) && value.length <= 64;

function onlyKeys(
	value: unknown,
	keys: readonly string[],
): value is Record<string, unknown> {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const prototype = Object.getPrototypeOf(value);
	return (
		(prototype === Object.prototype || prototype === null) &&
		Object.keys(value).every((key) => keys.includes(key))
	);
}

function isList<T>(
	value: unknown,
	min: number,
	max: number,
	isEntry: (entry: unknown) => entry is T,
): value is T[] {
	return (
		Array.isArray(value) &&
		value.length >= min &&
		value.length <= max &&
		Array.from(value).every(isEntry)
	);
}

function isItem(value: unknown): value is InlineActionItem {
	if (
		!onlyKeys(value, ["label", "description", "target", "prompt"]) ||
		!isLabel(value.label) ||
		("description" in value && !isText(value.description))
	)
		return false;
	if ("target" in value) {
		return (
			!("prompt" in value) &&
			ACTION_TARGETS.some((target) => target === value.target)
		);
	}
	return isLabel(value.prompt);
}

function isField(value: unknown): value is InlinePreferenceField {
	if (
		!onlyKeys(value, [
			"id",
			"label",
			"kind",
			"default",
			"placeholder",
			"options",
		]) ||
		!isShortLabel(value.id) ||
		RESERVED_IDS.has(normalized(value.id)) ||
		!isLabel(value.label)
	)
		return false;
	if (value.kind === "text") {
		return (
			!("options" in value) &&
			(!("placeholder" in value) || isText(value.placeholder)) &&
			(!("default" in value) || isText(value.default))
		);
	}
	const { options, default: initial } = value;
	if (
		(value.kind !== "single" && value.kind !== "multi") ||
		"placeholder" in value ||
		!isList(options, 2, 10, isLabel) ||
		new Set(options.map(normalized)).size !== options.length
	)
		return false;
	if (!("default" in value)) return true;
	const isOption = (option: unknown): option is string =>
		typeof option === "string" && options.includes(option);
	if (value.kind === "single") return isOption(initial);
	return (
		isList(initial, 0, options.length, isOption) &&
		new Set(initial).size === initial.length
	);
}

export function isInlineReplyPayload(
	value: Record<string, unknown>,
): value is InlineReply {
	const { type, title, description, items, fields, submitLabel } = value;
	if (!isLabel(title) || ("description" in value && !isText(description)))
		return false;
	if (type === "actions") {
		return (
			onlyKeys(value, ["type", "title", "description", "items"]) &&
			isList(items, 1, 8, isItem)
		);
	}
	return (
		type === "preferences" &&
		onlyKeys(value, [
			"type",
			"title",
			"description",
			"submitLabel",
			"fields",
		]) &&
		(!("submitLabel" in value) || isShortLabel(submitLabel)) &&
		isList(fields, 1, 6, isField) &&
		new Set(fields.map((field) => normalized(field.id))).size === fields.length
	);
}
