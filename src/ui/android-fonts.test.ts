import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { NATIVE_MONO_FAMILY } from "@/features/session/mono-face";
import { TYPE_STEPS } from "@/ui/tokens.gen";
import config from "../../app.config";

const css = readFileSync(new URL("./theme.css", import.meta.url), "utf8");
const android = /@variant android\s*\{([^}]+)}/.exec(css)?.[1] ?? "";
const plugin = config.plugins?.find(
	(entry) => Array.isArray(entry) && entry[0] === "expo-font",
);
const options = Array.isArray(plugin) ? plugin[1] : undefined;
const androidFonts = options?.android?.fonts ?? [];
const families = { sans: "Figtree", mono: "JetBrains Mono" };
const suffixes = { 400: "Regular", 500: "Medium", 600: "SemiBold" };

describe("the Android type ramp", () => {
	it("binds every utility to a single XML family with the right offline weight", () => {
		for (const [name, { face, weight }] of Object.entries(TYPE_STEPS)) {
			const family = families[face];
			const path = `./design/fonts/${family.replaceAll(" ", "")}-${suffixes[weight]}.ttf`;
			expect(css).toContain(
				`.text-${name} { font-family: var(--font-${face}); }`,
			);
			expect(android).toContain(`--font-${face}: '${family}';`);
			expect(androidFonts).toContainEqual({
				fontFamily: family,
				fontDefinitions: expect.arrayContaining([{ path, weight }]),
			});
			expect(options?.ios.fonts).toContain(path);
		}
	});

	it("keeps fallback stacks out of Android and the explicit mono asset available", () => {
		// A CSS list is a literal, unregistered family to ReactFontManager.
		expect(android).not.toContain(",");
		expect(css).toContain("--font-sans: 'Figtree', system-ui");
		expect(css).toContain("--font-mono: 'JetBrains Mono', ui-monospace");
		expect(androidFonts).toContain(`./design/fonts/${NATIVE_MONO_FAMILY}.ttf`);
	});
});
