import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const BG_MODES_RE = /UIBackgroundModes:\s*\["remote-notification"\]/;
const ALWAYS_KEY_RE = /NSLocationAlwaysUsageDescription\s*:/;
const ALWAYS_AND_WHEN_KEY_RE =
	/NSLocationAlwaysAndWhenInUseUsageDescription\s*:/;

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
		const blockStart = src.indexOf('"expo-location",');
		expect(blockStart).toBeGreaterThan(0);
		const block = src.slice(blockStart, blockStart + 1400);
		expect(block).toContain("isIosBackgroundLocationEnabled: false");
		expect(block).toContain("isAndroidBackgroundLocationEnabled: false");
		expect(block).toContain("isAndroidForegroundServiceEnabled: false");
		expect(block).toContain("locationWhenInUsePermission:");
		expect(block).toContain("locationAlwaysPermission: false");
		expect(block).toContain("locationAlwaysAndWhenInUsePermission: false");
		expect(src).not.toContain("isIosBackgroundLocationEnabled: true");
		expect(src).not.toContain("isAndroidBackgroundLocationEnabled: true");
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
