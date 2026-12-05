import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
	MAESTRO_DRIVER_STARTUP_TIMEOUT_MS,
	PROOF_THEMES,
	THEME_FRAMES,
} from "./theme-proof-contract.ts";

/** The flow and the runner's inventory are two files; this keeps them one list.
 *  A capture the flow takes but the inventory omits would ship unchecked, and
 *  one the inventory names but the flow never takes would fail every run. */
describe("the theme proof's frame inventory", () => {
	const flow = readFileSync(
		new URL("../../e2e/maestro/theme-proof/theme-matrix.yaml", import.meta.url),
		"utf8",
	);
	const shots = [...flow.matchAll(/^- takeScreenshot: (\S+)$/gm)].map(
		(m) => m[1],
	);

	it("covers the restored four and all three changed light-palette neighbors", () => {
		expect(PROOF_THEMES).toHaveLength(12);
		for (const theme of [
			"catppuccinMocha",
			"tokyoNightStorm",
			"duskfox",
			"outrun",
			"localOperatorLight",
			"rosePineDawn",
			"everforestLight",
		])
			expect(PROOF_THEMES).toContain(theme);
	});

	it("cold-relaunches without clearing storage and reads selection before any card tap", () => {
		const restart = flow.slice(flow.indexOf("- stopApp"));
		expect(restart).toContain("clearState: false");
		expect(restart).not.toContain("clearState: true");
		expect(restart).toContain(
			'id: "theme-card-everforestLight"\n      selected: true',
		);
		expect(restart).toContain(
			'id: "theme-picker-mode-light"\n      selected: true',
		);
		expect(restart).not.toMatch(/- tapOn:\s+id: "theme-(card|picker-mode)-/);
		expect(THEME_FRAMES).toContain("home-persisted-everforestLight");
		expect(THEME_FRAMES).toContain("picker-persisted-everforestLight");
	});

	it("captures exactly the frames the runner requires, in order", () => {
		expect(shots).toEqual(THEME_FRAMES);
	});

	it("applies every proof theme through its own picker card", () => {
		for (const theme of PROOF_THEMES) {
			expect(flow).toContain(`id: "theme-card-${theme}"\n      selected: true`);
		}
	});
});

/* The runner executes on import (env-gated, spawns simctl), so its child
 * environment is held to the contract by source. Whitespace inside the object
 * literal is the formatter's; the key list is what is pinned. */
const CHILD_ENV = /const childEnv: NodeJS\.ProcessEnv = \{([\s\S]*?)\n\};/;
const CHILD_ENV_KEY = /^\t([A-Z_]+):/gm;
const INHERITED_OR_TOKEN = /\.\.\.|GH_TOKEN|GITHUB_TOKEN|env\.MAESTRO/;

describe("the theme proof's harness waits", () => {
	const runner = readFileSync(
		new URL("./theme-ios-proof.ts", import.meta.url),
		"utf8",
	);
	const childEnv = CHILD_ENV.exec(runner)?.[1] ?? "";
	// Maestro 2.11.0's own default (LocalXCTestInstaller.SERVER_LAUNCH_TIMEOUT_MS),
	// which three hosted iOS runs exceeded before any flow step.
	const MAESTRO_DEFAULT_DRIVER_STARTUP_MS = 120_000;

	it("bounds the iOS driver start at 3x the censored default, inside the cold-call floor", () => {
		expect(MAESTRO_DRIVER_STARTUP_TIMEOUT_MS).toBe(360_000);
		expect(MAESTRO_DRIVER_STARTUP_TIMEOUT_MS).toBeGreaterThanOrEqual(
			3 * MAESTRO_DEFAULT_DRIVER_STARTUP_MS,
		);
		// account-routing-proof-contract.ts floors a whole cold maestro call at 420 s.
		expect(MAESTRO_DRIVER_STARTUP_TIMEOUT_MS).toBeLessThan(420_000);
	});

	it("allowlists the driver timeout as a constant in the token-free child env", () => {
		expect(childEnv).toContain(
			"MAESTRO_DRIVER_STARTUP_TIMEOUT: String(MAESTRO_DRIVER_STARTUP_TIMEOUT_MS),",
		);
		expect(childEnv).not.toMatch(INHERITED_OR_TOKEN);
		expect([...childEnv.matchAll(CHILD_ENV_KEY)].map((m) => m[1])).toEqual([
			"NODE_ENV",
			"PATH",
			"DEVELOPER_DIR",
			"JAVA_HOME",
			"LANG",
			"HOME",
			"TMPDIR",
			"MAESTRO_DRIVER_STARTUP_TIMEOUT",
		]);
	});

	it("waits 45 s for the real Connected verdict and changes nothing else in the walk", () => {
		const steps = (name: string) =>
			readFileSync(
				new URL(
					`../../e2e/maestro/${name}/connect-relay-ios.yaml`,
					import.meta.url,
				),
				"utf8",
			)
				.split("\n")
				.filter((line) => !line.startsWith("#"));
		const theme = steps("theme-proof");
		const connected = theme.indexOf('      text: "Connected"');
		expect(theme.slice(connected, connected + 8)).toEqual([
			'      text: "Connected"',
			"    direction: DOWN",
			"    timeout: 45000",
			"- extendedWaitUntil:",
			"    visible:",
			'      text: "Connected"',
			"    timeout: 45000",
			"- scrollUntilVisible:",
		]);
		// Every other step, id and assertion is the sibling proof's, byte for byte.
		const restored = theme.map((line, i) =>
			i === connected + 2 || i === connected + 6 ? "    timeout: 15000" : line,
		);
		expect(restored).toEqual(steps("projects-create-proof"));
	});
});
