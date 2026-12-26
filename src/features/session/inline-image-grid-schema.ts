// Shared `lop-ui` `image_grid` v1 contract: the phone validates defensively even
// though core's relay sidecar already validated, and rebuilds a clean object so
// unknown item keys or untrimmed strings never reach rendering or cache keys.
export type InlineImageGridItem = { src: string; label?: string };
export type InlineImageGrid = {
	type: "image_grid";
	title: string;
	columns: number;
	images: InlineImageGridItem[];
};

const MAX_TITLE_LENGTH = 256;
const MAX_SRC_LENGTH = 1024;
const MAX_LABEL_LENGTH = 128;
const MAX_IMAGES = 16;

const isControl = (code: number): boolean =>
	code < 0x20 || (code >= 0x7f && code <= 0x9f);

const hasLabelControl = (text: string): boolean => {
	for (let i = 0; i < text.length; i++) {
		if (isControl(text.charCodeAt(i))) return true;
	}
	return false;
};

const hasSrcForbiddenChar = (text: string): boolean => {
	for (let i = 0; i < text.length; i++) {
		const code = text.charCodeAt(i);
		if (
			isControl(code) ||
			(code >= 0xe000 && code <= 0xf8ff) ||
			text[i] === "<" ||
			text[i] === ">" ||
			(code >= 0x200b && code <= 0x200f) ||
			(code >= 0x202a && code <= 0x202e) ||
			(code >= 0x2060 && code <= 0x206f) ||
			code === 0xfeff
		)
			return true;
	}
	return false;
};

const isNonblank = (value: unknown, max: number): value is string =>
	typeof value === "string" && value.length <= max && value.trim().length > 0;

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

function decodeItem(value: unknown): InlineImageGridItem | null {
	if (!onlyKeys(value, ["src", "label"])) return null;
	// Python's category(ch).startswith("C") rejects U+FEFF even where JS trim()
	// would strip a leading/trailing BOM before we inspect characters, and BMP
	// private-use Co (U+E000..U+F8FF) likewise must never reach a path lookup.
	if (typeof value.src !== "string" || value.src.includes("\uFEFF"))
		return null;
	const s = value.src.trim();
	if (s.length === 0 || s.length > MAX_SRC_LENGTH) return null;
	const rooted =
		(s.startsWith("/") && !s.startsWith("//")) || s.startsWith("~/");
	if (!rooted || s.split("/").includes("..") || hasSrcForbiddenChar(s))
		return null;

	let label: string | undefined;
	if ("label" in value) {
		if (typeof value.label !== "string") return null;
		const t = value.label.trim();
		if (t.length === 0 || t.length > MAX_LABEL_LENGTH || hasLabelControl(t))
			return null;
		label = t;
	}
	return { src: s, ...(label !== undefined ? { label } : {}) };
}

export function decodeImageGrid(
	record: Record<string, unknown>,
): InlineImageGrid | null {
	if (
		record.type !== "image_grid" ||
		!isNonblank(record.title, MAX_TITLE_LENGTH)
	)
		return null;
	const rawColumns = record.columns;
	const columns = rawColumns === undefined ? 2 : rawColumns;
	if (
		typeof columns !== "number" ||
		!Number.isInteger(columns) ||
		columns < 1 ||
		columns > 4
	)
		return null;
	const { images } = record;
	if (!Array.isArray(images) || images.length < 1 || images.length > MAX_IMAGES)
		return null;
	// Array.from visits holes in sparse arrays so a hole cannot skip decodeItem.
	const decoded = Array.from(images, (entry) => decodeItem(entry));
	if (!decoded.every((item): item is InlineImageGridItem => item !== null))
		return null;
	return { type: "image_grid", title: record.title, columns, images: decoded };
}

export const imageGridBasename = (src: string): string =>
	src.split("/").pop() || src;
