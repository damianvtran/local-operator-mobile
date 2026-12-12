#!/usr/bin/env node
/**
 * Assert that the simulator .app carries an entitlement that gives it a
 * Keychain access group.
 *
 *     node scripts/ci/ios-simulator-entitlements.ts --app <path/to/App.app>
 *
 * WHY. With `CODE_SIGNING_ALLOWED=NO` the simulator build linked no
 * entitlements at all (run 47396304966: an ad-hoc linker signature and no
 * `__entitlements` section), so every Keychain write failed with -34018 and
 * "Save and connect" refused (theme proof runs 47406669101 and 47406687753,
 * chrome-ios 45940904256). Re-signing afterwards is not a way out: AMFI kills
 * an ad-hoc binary that claims `keychain-access-groups` or
 * `application-identifier` in its signature (rc 137, "restricted
 * entitlements"). For the simulator, Xcode instead links the entitlements into
 * the executable's `__TEXT,__entitlements` section at build time
 * (`-sectcreate __TEXT __entitlements …-Simulated.xcent`), so that section is
 * read beside the code signature's own blob.
 *
 * WHICH KEY. The app passes no `accessGroup` to expo-secure-store, so the
 * Keychain uses the app's default access group. Apple: "If you don't specify
 * any keychain access groups, then the app ID is the default" — the
 * `application-identifier` entitlement ("Sharing access to keychain items among
 * a collection of apps", read 2026-12-05). The app declares no
 * `keychain-access-groups`, and Xcode's simulated entitlements carry
 * `application-identifier` only (run 47499820981), so either key passes.
 *
 * EVERY SLICE. The Release simulator executable is universal (arm64 + x86_64,
 * run 47499820981) and `segedit` refuses a fat file, so each slice is thinned
 * and read; the section passes only when every slice carries the key, because
 * the simulator runs whichever slice matches the host.
 *
 * KEYS ONLY. The values name the team prefix and bundle identifier; neither is
 * a secret, but nothing downstream needs them, so they are never printed.
 *
 * Run directly by Node (type-stripping, no build step, no dependency). Needs
 * `plutil`, `codesign`, `lipo` and `segedit`, which macOS ships.
 */

import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

/** Entitlements that give the app a Keychain access group, so a write without
 * an explicit `accessGroup` succeeds instead of failing with -34018. */
export const KEYCHAIN_GROUP_ENTITLEMENTS = [
	"keychain-access-groups",
	"application-identifier",
] as const;

/** The `codesign -dv` lines that say how (and by whom) the app was signed. */
const IDENTITY_LINE = /^(Signature|TeamIdentifier)=/;
const WHITESPACE = /\s+/;

/** One slice's `__TEXT,__entitlements` keys; `null` when it has no section. */
export type SliceEntitlements = { arch: string; keys: string[] | null };

/** The keys of a plist that `plutil -convert json` produced, or `null` when it
 * is not a dictionary (an absent or empty source is not an entitlement set). */
export const entitlementKeys = (value: unknown): string[] | null =>
	typeof value === "object" && value !== null && !Array.isArray(value)
		? Object.keys(value).sort()
		: null;

const grantsGroup = (keys: string[] | null): boolean =>
	keys?.some((key) =>
		(KEYCHAIN_GROUP_ENTITLEMENTS as readonly string[]).includes(key),
	) ?? false;

const describeKeys = (keys: string[] | null): string =>
	keys === null ? "(none)" : keys.length === 0 ? "(empty)" : keys.join(", ");

/** Pass when the code signature grants an access group, or when every slice's
 * linked section does; the lines say what each source held so a failure names
 * where the entitlement was looked for. */
export const judgeEntitlements = (
	signature: string[] | null,
	slices: readonly SliceEntitlements[],
): { ok: boolean; lines: string[] } => {
	const lines = [
		`code signature: ${describeKeys(signature)}`,
		...slices.map(
			(slice) =>
				`__TEXT,__entitlements (${slice.arch}): ${describeKeys(slice.keys)}`,
		),
	];
	const ok =
		grantsGroup(signature) ||
		(slices.length > 0 && slices.every((slice) => grantsGroup(slice.keys)));
	return { ok, lines };
};

const arg = (name: string): string => {
	const i = process.argv.indexOf(`--${name}`);
	return i === -1 ? "" : (process.argv[i + 1] ?? "");
};

/** A plist file's keys, via `plutil` (it reads XML and binary plists alike). */
const plistKeys = (file: string): string[] | null => {
	const json = execFileSync("plutil", ["-convert", "json", "-o", "-", file], {
		encoding: "utf8",
	});
	return entitlementKeys(JSON.parse(json));
};

const main = (): void => {
	const appArg = arg("app");
	if (!appArg) {
		console.error(
			"::error::usage: ios-simulator-entitlements.ts --app <App.app>",
		);
		process.exit(2);
	}
	const app = resolve(appArg);
	const executable = execFileSync(
		"plutil",
		[
			"-extract",
			"CFBundleExecutable",
			"raw",
			"-o",
			"-",
			join(app, "Info.plist"),
		],
		{ encoding: "utf8" },
	).trim();
	const binary = join(app, executable);
	const scratch = mkdtempSync(join(tmpdir(), "sim-entitlements-"));
	try {
		// The signature's own entitlements. An app signed without any prints
		// nothing and still exits 0, which is a `null` source, not an error.
		const signed = spawnSync(
			"codesign",
			["-d", "--entitlements", "-", "--xml", app],
			{ encoding: "buffer" },
		);
		if (signed.status !== 0) {
			console.error(
				`::error::codesign could not read ${app}: ${signed.stderr.toString().trim()}`,
			);
			process.exit(1);
		}
		let signatureKeys: string[] | null = null;
		if (signed.stdout.length > 0) {
			const file = join(scratch, "signature.plist");
			writeFileSync(file, signed.stdout);
			signatureKeys = plistKeys(file);
		}
		// The section Xcode links for the simulator, per slice. `segedit` exits
		// non-zero when the section does not exist, which is the defect this
		// gate exists for, so that is a `null` slice rather than a crash.
		const archs = execFileSync("lipo", ["-archs", binary], {
			encoding: "utf8",
		})
			.trim()
			.split(WHITESPACE)
			.filter(Boolean);
		const slices: SliceEntitlements[] = archs.map((arch) => {
			let thin = binary;
			if (archs.length > 1) {
				thin = join(scratch, `${arch}.bin`);
				execFileSync("lipo", [binary, "-thin", arch, "-output", thin]);
			}
			const section = join(scratch, `${arch}.plist`);
			const extracted = spawnSync(
				"segedit",
				[thin, "-extract", "__TEXT", "__entitlements", section],
				{ encoding: "utf8" },
			);
			return {
				arch,
				keys: extracted.status === 0 ? plistKeys(section) : null,
			};
		});
		const signature = spawnSync("codesign", ["-dv", app], { encoding: "utf8" });
		const identity = signature.stderr
			.split("\n")
			.filter((line) => IDENTITY_LINE.test(line));

		const { ok, lines } = judgeEntitlements(signatureKeys, slices);
		for (const line of [...identity, ...lines]) console.log(line);
		const summary = process.env.GITHUB_STEP_SUMMARY;
		if (summary) {
			appendFileSync(
				summary,
				[
					"",
					"| iOS simulator entitlements (keys only) | value |",
					"|---|---|",
					...identity.map((line) => `| ${line.replace("=", " | ")} |`),
					...lines.map((line) => `| ${line.replace(": ", " | ")} |`),
					`| Keychain access group (${KEYCHAIN_GROUP_ENTITLEMENTS.join(" or ")}) | ${ok ? "granted (asserted)" : "NOT granted"} |`,
					"",
				].join("\n"),
			);
		}
		if (!ok) {
			console.error(
				`::error::${app} grants no Keychain access group (${KEYCHAIN_GROUP_ENTITLEMENTS.join(" or ")}) in its code signature or in every slice's __TEXT,__entitlements section, so a Keychain write on the simulator fails with -34018`,
			);
			process.exit(1);
		}
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
};

/** Same guard and reasoning as `ios-launch-gate.ts`: imported by the unit
 * suite, so the CLI must not run on import, and a Node without
 * `import.meta.main` must fail by name rather than exit 0 having judged nothing. */
const isEntryPoint = (import.meta as ImportMeta & { main?: boolean }).main;
if (isEntryPoint === undefined) {
	console.error(
		'::error::this Node does not support `import.meta.main` (needs >= 24.2), so this gate would exit 0 without judging anything. The workflows pin `NODE_VERSION: "24"`.',
	);
	process.exit(1);
}
if (isEntryPoint) main();
