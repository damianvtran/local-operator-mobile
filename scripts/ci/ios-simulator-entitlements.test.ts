import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

import {
	entitlementKeys,
	judgeEntitlements,
	REQUIRED_ENTITLEMENT,
} from "./ios-simulator-entitlements.ts";

/**
 * The simulator entitlement gate. The pure judgement runs everywhere; the
 * end-to-end case compiles two real Mach-O executables (one with a linked
 * `__TEXT,__entitlements` section, one without) and runs the CLI on each, so the
 * gate is shown to fail on exactly the shape run 47396304966 produced. That case
 * needs clang, codesign and segedit, so it runs on macOS only.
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
	it("passes when either source carries the Keychain entitlement", () => {
		expect(
			judgeEntitlements([
				{ name: "code signature", keys: null },
				{ name: "__TEXT,__entitlements", keys: [REQUIRED_ENTITLEMENT] },
			]).ok,
		).toBe(true);
		expect(
			judgeEntitlements([
				{ name: "code signature", keys: [REQUIRED_ENTITLEMENT] },
				{ name: "__TEXT,__entitlements", keys: null },
			]).ok,
		).toBe(true);
	});

	it("fails the run-47396304966 shape: no entitlements anywhere", () => {
		const verdict = judgeEntitlements([
			{ name: "code signature", keys: null },
			{ name: "__TEXT,__entitlements", keys: null },
		]);
		expect(verdict.ok).toBe(false);
		expect(verdict.lines).toEqual([
			"code signature: (none)",
			"__TEXT,__entitlements: (none)",
		]);
	});

	it("fails entitlements that lack the Keychain key, and names the keys only", () => {
		const verdict = judgeEntitlements([
			{ name: "code signature", keys: [] },
			{ name: "__TEXT,__entitlements", keys: ["aps-environment"] },
		]);
		expect(verdict.ok).toBe(false);
		expect(verdict.lines).toEqual([
			"code signature: (empty)",
			"__TEXT,__entitlements: aps-environment",
		]);
	});
});

const hasTool = (tool: string): boolean =>
	spawnSync("/usr/bin/which", [tool]).status === 0;
const macTools =
	process.platform === "darwin" &&
	["clang", "codesign", "segedit", "plutil"].every(hasTool);

describe.runIf(macTools)("the CLI on real Mach-O executables", () => {
	const root = mkdtempSync(join(tmpdir(), "sim-entitlements-test-"));
	afterAll(() => rmSync(root, { recursive: true, force: true }));

	const plist = (body: string) =>
		`<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>${body}</dict></plist>\n`;
	// Synthetic identifier; the gate must never print it.
	const VALUE = "SYNTHETIC.org.example.never-printed";

	const app = (name: string, linked: boolean): string => {
		const dir = join(root, `${name}.app`);
		mkdirSync(dir, { recursive: true });
		writeFileSync(
			join(dir, "Info.plist"),
			plist(`<key>CFBundleExecutable</key><string>${name}</string>`),
		);
		const source = join(root, `${name}.c`);
		writeFileSync(source, "int main(void) { return 0; }\n");
		const args = ["-o", join(dir, name), source];
		if (linked) {
			const entitlements = join(root, `${name}.xcent`);
			writeFileSync(
				entitlements,
				plist(
					`<key>application-identifier</key><string>${VALUE}</string><key>${REQUIRED_ENTITLEMENT}</key><array><string>${VALUE}</string></array>`,
				),
			);
			args.push(`-Wl,-sectcreate,__TEXT,__entitlements,${entitlements}`);
		}
		expect(spawnSync("clang", args).status).toBe(0);
		// Ad hoc, with no entitlements in the signature: the simulator shape.
		expect(spawnSync("codesign", ["-s", "-", "-f", dir]).status).toBe(0);
		return dir;
	};
	const run = (dir: string) =>
		spawnSync(process.execPath, [SCRIPT, "--app", dir], {
			encoding: "utf8",
			env: { ...process.env, GITHUB_STEP_SUMMARY: "" },
		});

	it("passes an app whose executable links the entitlements section", () => {
		const result = run(app("Linked", true));
		expect(result.status, result.stderr).toBe(0);
		expect(result.stdout).toContain("Signature=adhoc");
		expect(result.stdout).toContain(
			`__TEXT,__entitlements: application-identifier, ${REQUIRED_ENTITLEMENT}`,
		);
		expect(result.stdout + result.stderr).not.toContain(VALUE);
	});

	it("fails an ad-hoc app with no entitlements section (negative control)", () => {
		const result = run(app("Unlinked", false));
		expect(result.status).toBe(1);
		expect(result.stdout).toContain("__TEXT,__entitlements: (none)");
		expect(result.stderr).toContain(`carries no ${REQUIRED_ENTITLEMENT}`);
	});
});
