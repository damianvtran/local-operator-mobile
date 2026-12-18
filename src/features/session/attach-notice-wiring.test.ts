import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Every host that renders `<Composer>` from `useComposer()`'s result must forward
 * the photo-limit line (PR #537). The session route shipped without it, so a
 * refused library pick there was a silent no-op: the hook set `attachNotice` and
 * nothing painted it. Asserted over the source, as `slash-wiring.test.ts` does:
 * the route reaches `uniwind`, which the Node host cannot import.
 *
 * Home keeps its own state instead of the hook (`home-photo-notice.test.ts`);
 * `community/`, `sample/` and `test-workspace/` never call `useComposer`.
 */
const SOURCE = /\.tsx?$/;
const TEST_FILE = /\.test\./;
const WHITESPACE = /\s+/g;
const DIRS = /^.*\//;
const read = (path: string) =>
	readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");

const HOSTS: [name: string, path: string][] = [
	["the session route", "../../../app/(app)/session/[id].tsx"],
	["the subagent pane", "./components/subagent-pane.tsx"],
];

describe("hosts of useComposer forward the photo-limit line to <Composer>", () => {
	for (const [name, path] of HOSTS) {
		it(`${name} passes attachNotice and its dismiss`, () => {
			const source = read(path).replace(WHITESPACE, " ");
			expect(source).toContain("= useComposer(");
			expect(source).toContain("attachNotice={composer.attachNotice}");
			expect(source).toContain(
				"onDismissAttachNotice={composer.dismissAttachNotice}",
			);
		});
	}

	it("covers every non-test file that calls useComposer", () => {
		const root = fileURLToPath(new URL("../../../", import.meta.url));
		const found = ["app", "src"]
			.flatMap((dir) =>
				readdirSync(join(root, dir), { recursive: true, encoding: "utf8" }).map(
					(file) => join(dir, file),
				),
			)
			.filter((file) => SOURCE.test(file) && !TEST_FILE.test(file))
			.filter((file) =>
				readFileSync(join(root, file), "utf8").includes("= useComposer("),
			)
			.filter((file) => !file.endsWith("use-composer.ts"))
			.sort();
		const listed = HOSTS.map(([, path]) => path);
		expect(found.map((f) => f.replace(DIRS, ""))).toEqual(
			listed.map((f) => f.replace(DIRS, "")).sort(),
		);
	});
});
