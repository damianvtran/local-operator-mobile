import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * The home's photo-limit notice wiring (PR #537, multi-photo Photo Library).
 *
 * `home.tsx` renders no box in Node (the same limit `home-composer-invariant.test.ts`
 * works under), so these read the STRUCTURE of the two handlers that carry the
 * notice, the way that file does; the session composer's copies run for real in
 * `use-composer-echo.test.ts`. Each pattern names one line the notice depends on,
 * so deleting that line turns its test red.
 */
const HOME = readFileSync(new URL("./home.tsx", import.meta.url), "utf8");

const between = (from: string, to: string): string => {
	const start = HOME.indexOf(from);
	expect(start, from).toBeGreaterThan(-1);
	const end = HOME.indexOf(to, start);
	expect(end, to).toBeGreaterThan(start);
	return HOME.slice(start, end);
};

const attach = between(
	"const attach = useCallback(",
	"pasteImages = useCallback",
);

describe("the home's attach handler lands a library read", () => {
	it("hands the read a getter for the LATEST draft images, kept fresh by ref", () => {
		expect(HOME).toMatch(/imagesRef\.current = images;/);
		expect(attach).toMatch(
			/readImagesFrom\(\s*source,\s*\(\) => imagesRef\.current,\s*\)/,
		);
	});

	it("adds the photos AND shows the notice when a pick was trimmed", () => {
		expect(attach).toMatch(
			/if \(added\.length > 0\) \{\s*setImages\(\(current\) => \[\.\.\.current, \.\.\.added\]\);\s*if \(notice !== null\) setAttachNotice\(notice\);\s*\}/,
		);
	});

	it("shows only the notice when nothing was added", () => {
		expect(attach).toMatch(
			/\} else if \(notice !== null\) \{\s*setAttachNotice\(notice\);\s*\} else if \(source === "paste"\)/,
		);
	});
});

describe("the home's photo notice is its own line, not the error", () => {
	it("keeps the notice off composerError and hands it to the composer with a dismiss", () => {
		expect(attach).not.toMatch(/setComposerError\(notice\)/);
		expect(HOME).toMatch(
			/attachNotice=\{attachNotice\}\s*onDismissAttachNotice=\{\(\) => setAttachNotice\(null\)\}/,
		);
	});

	it("clears it on the next attach press and when a photo is removed", () => {
		expect(attach).toMatch(
			/setComposerError\(null\);\s*setAttachNotice\(null\);/,
		);
		expect(HOME).toMatch(
			/onRemoveImage=\{\(index\) => \{\s*setImages\(\(current\) => current\.filter\(\(_, at\) => at !== index\)\);\s*setAttachNotice\(null\);/,
		);
	});
});

describe("the home's send retires the photo notice", () => {
	const send = between(
		"const send = (onAccepted",
		"const voice = useHomeDictation",
	);

	it("clears it on admission, before the first-send keyboard hand-off returns", () => {
		expect(send).toMatch(
			/startup\.send\(\(\) => \{\s*onAccepted\?\.\(\);[\s\S]*?setComposerError\(null\);\s*setAttachNotice\(null\);\s*if \(!firstSend\) return;/,
		);
	});
});
