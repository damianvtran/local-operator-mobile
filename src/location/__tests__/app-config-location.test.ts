import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const BG_MODES_RE = /UIBackgroundModes:\s*\["remote-notification"\]/;
const ALWAYS_KEY_RE = /NSLocationAlwaysUsageDescription\s*:/;
const ALWAYS_AND_WHEN_KEY_RE =
	/NSLocationAlwaysAndWhenInUseUsageDescription\s*:/;
const MOTION_FALSE_RE = /motionUsagePermission\s*:\s*false/;
const MOTION_STRING_RE = /motionUsagePermission\s*:\s*\n?\s*"([^"]*)"/;
const PLATFORM_JARGON_RE = /ITMS|Apple|\d{5}/;

/** The `expo-location` plugin options object in app.config.ts, up to the
 *  `],` that closes its plugin entry — bounded by structure, not a character
 *  count that a longer comment would silently truncate. */
const locationPluginBlock = (source: string): string => {
	const start = source.indexOf('"expo-location",');
	if (start < 0) throw new Error("expo-location plugin block not found");
	const end = source.indexOf("\n\t\t],", start);
	if (end < 0) throw new Error("expo-location plugin block is unterminated");
	return source.slice(start, end);
};

describe("app.config.ts foreground-only location plugin & permissions", () => {
	const src = readFileSync(join(ROOT, "app.config.ts"), "utf8");

	it("pins expo-location to the exact bundled SDK 57 native module version", () => {
		const pkg = JSON.parse(
			readFileSync(join(ROOT, "package.json"), "utf8"),
		) as { dependencies: Record<string, string> };
		const bundled = JSON.parse(
			readFileSync(
				join(ROOT, "node_modules", "expo", "bundledNativeModules.json"),
				"utf8",
			),
		) as Record<string, string>;
		expect(pkg.dependencies["expo-location"]).toBe(bundled["expo-location"]);
	});

	it("declares foreground-only plugin options and no background location flags", () => {
		const block = locationPluginBlock(src);
		expect(block).toContain("isIosBackgroundLocationEnabled: false");
		expect(block).toContain("isAndroidBackgroundLocationEnabled: false");
		expect(block).toContain("isAndroidForegroundServiceEnabled: false");
		expect(block).toContain("locationWhenInUsePermission:");
		expect(block).toContain("locationAlwaysPermission: false");
		expect(block).toContain("locationAlwaysAndWhenInUsePermission: false");
		expect(src).not.toContain("isIosBackgroundLocationEnabled: true");
		expect(src).not.toContain("isAndroidBackgroundLocationEnabled: true");
	});

	it("keeps a non-empty motion usage string, because `false` deletes the key Apple's upload validation demands", () => {
		// expo-location still links CoreMotion (CMMotionActivityManager), so a
		// built plist without NSMotionUsageDescription is rejected at upload
		// with ITMS-90683 (expo/expo#49319). `false` removes the key outright;
		// only a non-empty purpose string keeps it.
		const block = locationPluginBlock(src);
		const codeOnly = block
			.split("\n")
			.filter((line) => !line.trim().startsWith("//"))
			.join("\n");
		expect(codeOnly).not.toMatch(MOTION_FALSE_RE);
		const match = MOTION_STRING_RE.exec(codeOnly);
		expect(match, "motionUsagePermission string literal").not.toBeNull();
		const purpose = match?.[1] ?? "";
		expect(purpose.trim().length).toBeGreaterThan(0);
		expect(purpose).toContain("$(PRODUCT_NAME)");
		// User-facing copy only: no ticket numbers or platform jargon.
		expect(purpose).not.toMatch(PLATFORM_JARGON_RE);
		expect(codeOnly).toContain("isAndroidMotionActivityEnabled: false");
	});

	it("keeps UIBackgroundModes to remote-notification only and no Always keys", () => {
		expect(src).toMatch(BG_MODES_RE);
		// Ignore comment lines when checking absence of plist keys.
		const codeOnly = src
			.split("\n")
			.filter((line) => !line.trim().startsWith("//"))
			.join("\n");
		expect(codeOnly).not.toMatch(ALWAYS_KEY_RE);
		expect(codeOnly).not.toMatch(ALWAYS_AND_WHEN_KEY_RE);
	});

	it("lists coarse and fine Android permissions outside blockedPermissions", () => {
		const blockedIdx = src.indexOf("blockedPermissions: [");
		const permsIdx = src.indexOf("ACCESS_COARSE_LOCATION");
		expect(blockedIdx).toBeGreaterThan(0);
		expect(permsIdx).toBeGreaterThan(blockedIdx);
		// blockedPermissions array closes before ACCESS_COARSE_LOCATION entry.
		const blockedClose = src.indexOf("]", blockedIdx);
		expect(permsIdx).toBeGreaterThan(blockedClose);
		expect(src.slice(permsIdx, permsIdx + 200)).toContain(
			"ACCESS_FINE_LOCATION",
		);
	});
});
