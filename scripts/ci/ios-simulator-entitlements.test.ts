import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

import {
	entitlementKeys,
	judgeEntitlements,
	KEYCHAIN_GROUP_ENTITLEMENTS,
} from "./ios-simulator-entitlements.ts";

/**
 * The simulator entitlement gate. The pure judgement runs everywhere; the
 * end-to-end cases compile real Mach-O executables (thin and universal, with
 * and without a linked `__TEXT,__entitlements` section) and run the CLI on each,
 * so the gate is shown to fail on exactly the shape run 47396304966 produced and
 * to read the universal binary run 47499820981 produced. Those cases need clang,
 * codesign, lipo and segedit, so they run on macOS only.
 */

const SCRIPT = fileURLToPath(
	new URL("./ios-simulator-entitlements.ts", import.meta.url),
);

describe("entitlementKeys", () => {
	it("returns the sorted keys of a dictionary and null for anything else", () => {
		expect(
			entitlementKeys({ "keychain-access-groups": [], "aps-environment": "x" }),
		).toEqual(["aps-environment", "keychain-access-groups"]);
		expect(entitlementKeys({})).toEqual([]);
		expect(entitlementKeys(null)).toBeNull();
		expect(entitlementKeys(["keychain-access-groups"])).toBeNull();
		expect(entitlementKeys("keychain-access-groups")).toBeNull();
	});
});

describe("judgeEntitlements", () => {
	it("accepts either key that gives the app a Keychain access group", () => {
		expect(KEYCHAIN_GROUP_ENTITLEMENTS).toEqual([
			"keychain-access-groups",
			"application-identifier",
		]);
		for (const key of KEYCHAIN_GROUP_ENTITLEMENTS) {
			expect(judgeEntitlements([key], []).ok).toBe(true);
			expect(
				judgeEntitlements(null, [
					{ arch: "arm64", keys: [key] },
					{ arch: "x86_64", keys: ["aps-environment", key] },
				]).ok,
			).toBe(true);
		}
	});

	it("passes Xcode's simulated entitlements (run 47499820981)", () => {
		const simulated = ["application-identifier", "aps-environment"];
		const verdict = judgeEntitlements(
			[],
			[
				{ arch: "x86_64", keys: simulated },
				{ arch: "arm64", keys: simulated },
			],
		);
		expect(verdict.ok).toBe(true);
		expect(verdict.lines).toEqual([
			"code signature: (empty)",
			"__TEXT,__entitlements (x86_64): application-identifier, aps-environment",
			"__TEXT,__entitlements (arm64): application-identifier, aps-environment",
		]);
	});

	it("fails the run-47396304966 shape: no entitlements anywhere", () => {
		const verdict = judgeEntitlements(null, [{ arch: "arm64", keys: null }]);
		expect(verdict.ok).toBe(false);
		expect(verdict.lines).toEqual([
			"code signature: (none)",
			"__TEXT,__entitlements (arm64): (none)",
		]);
	});

	it("fails when one slice lacks the section, or no slice was read", () => {
		expect(
			judgeEntitlements(null, [
				{ arch: "arm64", keys: ["application-identifier"] },
				{ arch: "x86_64", keys: null },
			]).ok,
		).toBe(false);
		expect(judgeEntitlements(null, []).ok).toBe(false);
	});

	it("fails entitlements that grant no access group", () => {
		expect(
			judgeEntitlements([], [{ arch: "arm64", keys: ["aps-environment"] }]).ok,
		).toBe(false);
	});
});

const hasTool = (tool: string): boolean =>
	spawnSync("/usr/bin/which", [tool]).status === 0;
const macTools =
	process.platform === "darwin" &&
	["clang", "codesign", "lipo", "segedit", "plutil"].every(hasTool);

describe.runIf(macTools)("the CLI on real Mach-O executables", () => {
	const root = mkdtempSync(join(tmpdir(), "sim-entitlements-test-"));
	afterAll(() => rmSync(root, { recursive: true, force: true }));

	const plist = (body: string) =>
		`<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>${body}</dict></plist>\n`;
	// Synthetic identifier; the gate must never print it.
	const VALUE = "SYNTHETIC.org.example.never-printed";
	const source = join(root, "main.c");
	writeFileSync(source, "int main(void) { return 0; }\n");
	const entitlements = join(root, "Simulated.xcent");
	writeFileSync(
		entitlements,
		plist(
			`<key>application-identifier</key><string>${VALUE}</string><key>aps-environment</key><string>development</string>`,
		),
	);

	/** One thin slice, linked with the section or not. */
	const slice = (arch: string, linked: boolean): string => {
		const out = join(root, `${arch}-${linked ? "linked" : "bare"}`);
		const args = ["-arch", arch, "-o", out, source];
		if (linked)
			args.push(`-Wl,-sectcreate,__TEXT,__entitlements,${entitlements}`);
		const result = spawnSync("clang", args, { encoding: "utf8" });
		expect(result.status, result.stderr).toBe(0);
		return out;
	};
	/** An ad-hoc signed .app (no entitlements in the signature: the simulator
	 * shape) whose executable is the given slices, made universal when > 1. */
	const app = (name: string, slices: string[]): string => {
		const dir = join(root, `${name}.app`);
		mkdirSync(dir, { recursive: true });
		writeFileSync(
			join(dir, "Info.plist"),
			plist(`<key>CFBundleExecutable</key><string>${name}</string>`),
		);
		const executable = join(dir, name);
		const lipo =
			slices.length === 1
				? spawnSync("cp", [slices[0] ?? "", executable])
				: spawnSync("lipo", ["-create", ...slices, "-output", executable]);
		expect(lipo.status).toBe(0);
		expect(spawnSync("codesign", ["-s", "-", "-f", dir]).status).toBe(0);
		return dir;
	};
	const run = (dir: string) =>
		spawnSync(process.execPath, [SCRIPT, "--app", dir], {
			encoding: "utf8",
			env: { ...process.env, GITHUB_STEP_SUMMARY: "" },
		});

	it("passes a universal app whose every slice links the section", () => {
		const result = run(
			app("Universal", [slice("arm64", true), slice("x86_64", true)]),
		);
		expect(result.status, result.stderr).toBe(0);
		expect(result.stdout).toContain("Signature=adhoc");
		for (const arch of ["arm64", "x86_64"])
			expect(result.stdout).toContain(
				`__TEXT,__entitlements (${arch}): application-identifier, aps-environment`,
			);
		expect(result.stdout + result.stderr).not.toContain(VALUE);
	});

	it("passes a thin app that links the section", () => {
		const result = run(app("Thin", [slice("arm64", true)]));
		expect(result.status, result.stderr).toBe(0);
	});

	it("fails an ad-hoc app with no entitlements section (negative control)", () => {
		const result = run(
			app("Unlinked", [slice("arm64", false), slice("x86_64", false)]),
		);
		expect(result.status).toBe(1);
		expect(result.stdout).toContain("__TEXT,__entitlements (arm64): (none)");
		expect(result.stderr).toContain("grants no Keychain access group");
	});

	it("fails a universal app where one slice lacks the section", () => {
		const result = run(
			app("Mixed", [slice("arm64", true), slice("x86_64", false)]),
		);
		expect(result.status).toBe(1);
		expect(result.stdout).toContain("__TEXT,__entitlements (x86_64): (none)");
	});
});
