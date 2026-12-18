import type { SupplementBeat, SupplementFile } from "./supplements";

const URI_SCHEME = /^[a-z][a-z\d+.-]*:/i;
const HOME_SLASH = /^\//;

type PathIdentity = {
	root: "absolute" | "home" | "relative";
	segments: string[];
};

// Only the Markdown destination is URI-encoded. Recorded file.path and cwd are
// raw host filesystem strings, so decoding them would change their identity.
const decodeDestination = (value: string): string | null => {
	try {
		return decodeURIComponent(value);
	} catch {
		return null;
	}
};

/** Lexical normalization only: the phone never asks the host OS to resolve a path. */
const pathIdentity = (value: string): PathIdentity | null => {
	// A scheme is a URL, not authority to read a host path. In particular, do
	// not turn file:, data:, or a relay credential-bearing URL into a fetch.
	if (
		value.length === 0 ||
		value.includes("\0") ||
		value.startsWith("//") ||
		URI_SCHEME.test(value)
	)
		return null;
	const root = value.startsWith("/")
		? "absolute"
		: value === "~" || value.startsWith("~/")
			? "home"
			: "relative";
	const rest =
		root === "absolute"
			? value.slice(1)
			: root === "home"
				? value.slice(1).replace(HOME_SLASH, "")
				: value;
	const segments: string[] = [];
	for (const segment of rest.split("/")) {
		if (segment === "" || segment === ".") continue;
		if (segment === "..") {
			const previous = segments[segments.length - 1];
			if (previous !== undefined && previous !== "..") segments.pop();
			else if (root === "relative") segments.push(segment);
			else return null;
			continue;
		}
		segments.push(segment);
	}
	return { root, segments };
};

const samePath = (a: PathIdentity, b: PathIdentity): boolean =>
	a.root === b.root &&
	a.segments.length === b.segments.length &&
	a.segments.every((segment, index) => segment === b.segments[index]);

const joinPath = (
	base: PathIdentity,
	relative: PathIdentity,
): PathIdentity | null => {
	if (relative.root !== "relative") return relative;
	const joined = pathIdentity(
		`${base.root === "absolute" ? "/" : base.root === "home" ? "~/" : ""}${[
			...base.segments,
			...relative.segments,
		].join("/")}`,
	);
	return joined;
};

const againstCwd = (
	value: string,
	cwd: string | undefined,
): PathIdentity | null => {
	const path = pathIdentity(value);
	if (path === null) return null;
	if (path.root !== "relative") return path;
	if (!cwd) return null;
	const base = pathIdentity(cwd);
	return base === null ? null : joinPath(base, path);
};

/**
 * Resolve only an exact recorded path in the assistant row's own anchor. No
 * basename fallback, home-directory guess, or arbitrary destination fetch exists
 * here; duplicate normalized identities are intentionally refused as ambiguous.
 */
export function resolveMarkdownImage(
	src: string,
	beat: SupplementBeat | undefined,
	cwd: string | undefined,
	anchor: string,
): SupplementFile | null {
	if (beat === undefined || beat.anchor !== anchor || !beat.job) return null;
	const decodedDestination = decodeDestination(src);
	if (decodedDestination === null) return null;
	const destination = pathIdentity(decodedDestination);
	if (destination === null) return null;
	const matches = beat.files.filter((file) => {
		if (file.kind.toLowerCase() !== "image") return false;
		const recorded = pathIdentity(file.path);
		if (recorded === null || recorded.root === "absolute") return false;
		if (recorded.root === "home" && destination.root === "home")
			return samePath(destination, recorded);
		const left = againstCwd(decodedDestination, cwd);
		const right = againstCwd(file.path, cwd);
		return left !== null && right !== null && samePath(left, right);
	});
	return matches.length === 1 ? (matches[0] ?? null) : null;
}

const RASTER_MIME = new Set([
	"image/png",
	"image/jpeg",
	"image/jpg",
	"image/gif",
	"image/webp",
	"image/heic",
	"image/heif",
	"image/avif",
	"image/bmp",
	"image/tiff",
]);

export const rasterMime = (value: string | null): string | null => {
	const mime = (value ?? "").split(";", 1)[0]?.trim().toLowerCase() ?? "";
	return RASTER_MIME.has(mime) ? mime : null;
};

/** Reject mislabeled/non-raster bytes before they reach the native image view. */
export const rasterBytes = (bytes: Uint8Array, mime: string): boolean => {
	const at = (index: number) => bytes[index] ?? 0;
	const ascii = (start: number, length: number) =>
		String.fromCharCode(...bytes.slice(start, start + length));
	switch (mime) {
		case "image/png":
			return (
				bytes.length >= 8 &&
				at(0) === 0x89 &&
				ascii(1, 3) === "PNG" &&
				at(4) === 0x0d &&
				at(5) === 0x0a &&
				at(6) === 0x1a &&
				at(7) === 0x0a
			);
		case "image/jpeg":
		case "image/jpg":
			return (
				bytes.length >= 3 && at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff
			);
		case "image/gif":
			return bytes.length >= 6 && ascii(0, 4) === "GIF8";
		case "image/webp":
			return (
				bytes.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 4) === "WEBP"
			);
		case "image/bmp":
			return bytes.length >= 2 && ascii(0, 2) === "BM";
		case "image/tiff":
			return (
				bytes.length >= 4 &&
				((ascii(0, 2) === "II" && at(2) === 42 && at(3) === 0) ||
					(ascii(0, 2) === "MM" && at(2) === 0 && at(3) === 42))
			);
		case "image/heic":
		case "image/heif":
		case "image/avif":
			return bytes.length >= 12 && ascii(4, 4) === "ftyp";
		default:
			return false;
	}
};
