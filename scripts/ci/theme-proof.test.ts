import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
	copyRedactedDebug,
	MAESTRO_DRIVER_STARTUP_TIMEOUT_MS,
	PROOF_THEMES,
	stampLines,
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

/** The connect helper's lines with comments dropped (the header is not a step). */
const connectSteps = (name: string) =>
	readFileSync(
		new URL(
			`../../e2e/maestro/${name}/connect-relay-ios.yaml`,
			import.meta.url,
		),
		"utf8",
	)
		.split("\n")
		.filter((line) => !line.startsWith("#"));

const SAVE = /Save/i;
/** A text selector for the primer's translated "Not now" label. */
const PRIMER_BY_TEXT = /^ {4}text: .*not now/im;
/** The decline tap's pattern after Maestro's inline case-flag reset. */
const CASE_SENSITIVE_TEXT = /text: "\(\?-i\)(.+)"$/;

const CUSTOM_CONNECT_TAP = [
	"- tapOn:",
	'    id: "custom-connect"',
	"    enabled: true",
];
const SHEET_WAIT = [
	"- extendedWaitUntil:",
	'    visible: "Save Password?"',
	"    timeout: 30000",
	"    optional: true",
];
/** Both decline taps bound Maestro's settle around the tap and never repeat it. */
const BOUNDED_TAP = [
	"    optional: true",
	"    waitToSettleTimeoutMs: 10000",
	"    retryTapIfNoChange: false",
];
const SHEET_DECLINE = ["- tapOn:", '    text: "(?-i)Not Now"', ...BOUNDED_TAP];
const PRIMER_WAIT = [
	"- extendedWaitUntil:",
	"    visible:",
	'      id: "notification-primer-not-now"',
	"    timeout: 30000",
	"    optional: true",
];
const PRIMER_DECLINE = [
	"- tapOn:",
	'    id: "notification-primer-not-now"',
	...BOUNDED_TAP,
];
const PRIMER_GONE = [
	"- extendedWaitUntil:",
	"    notVisible:",
	'      id: "notification-primer-not-now"',
	"    timeout: 15000",
	"    optional: true",
];
const HOME_WAIT = [
	"- extendedWaitUntil:",
	"    visible:",
	'      id: "home-screen"',
	"    timeout: 15000",
];

/** Top-level Maestro steps: each `- ` line opens one and indented lines belong
 *  to it; the first group is the preamble (`appId`, `---`), kept so the steps
 *  flatten back to the file's exact lines. */
const stepsOf = (lines: readonly string[]) =>
	lines.reduce<string[][]>(
		(acc, line) => {
			if (line.startsWith("- ")) acc.push([line]);
			else acc.at(-1)?.push(line);
			return acc;
		},
		[[]],
	);

const FIRST_RUN_DECLINES = [
	SHEET_WAIT,
	SHEET_DECLINE,
	PRIMER_WAIT,
	PRIMER_DECLINE,
	PRIMER_GONE,
].map((step) => step.join("\n"));

const withoutFirstRunDeclines = (lines: readonly string[]) =>
	stepsOf(lines)
		.filter((step) => !FIRST_RUN_DECLINES.includes(step.join("\n")))
		.flat();

/** Why the two first-run screens over Home would NOT be declined safely, or []
 *  when they are. Directly after the custom-connect tap: an optional wait for
 *  the iOS "Save Password?" sheet and an optional tap on its case-sensitive
 *  "Not Now"; then an optional wait for the app's notification primer and an
 *  optional tap on its Not-now button by id, then an optional wait for that
 *  button to go; then the unchanged home wait. Both taps carry the bounded
 *  settle and no retry (`BOUNDED_TAP`). No
 *  step taps "Save", names the primer's enable button, or finds the primer's
 *  button by text (its "Not now" label is translated copy). */
const firstRunDeclineViolations = (lines: readonly string[]) => {
	const steps = stepsOf(lines.filter((line) => line.trim() !== "")).map(
		(step) => step.join("\n"),
	);
	const connect = steps.indexOf(CUSTOM_CONNECT_TAP.join("\n"));
	const violations: string[] = [];
	if (connect < 0) return ["no custom-connect tap"];
	if (steps[connect + 1] !== SHEET_WAIT.join("\n"))
		violations.push("the optional sheet wait does not follow custom-connect");
	if (steps[connect + 2] !== SHEET_DECLINE.join("\n"))
		violations.push("the optional Not Now tap does not follow the sheet wait");
	if (steps[connect + 3] !== PRIMER_WAIT.join("\n"))
		violations.push("the optional primer wait does not follow the Not Now tap");
	if (steps[connect + 4] !== PRIMER_DECLINE.join("\n"))
		violations.push("the optional primer not-now tap does not follow its wait");
	if (steps[connect + 5] !== PRIMER_GONE.join("\n"))
		violations.push("the optional primer-gone wait does not follow its tap");
	if (steps[connect + 6] !== HOME_WAIT.join("\n"))
		violations.push("the home wait does not follow the primer-gone wait");
	if (steps.some((step) => step.startsWith("- tapOn:") && SAVE.test(step)))
		violations.push("a step taps Save");
	if (steps.some((step) => step.includes("notification-primer-enable")))
		violations.push("a step names the primer's enable button");
	if (
		steps.some(
			(step) => PRIMER_BY_TEXT.test(step) && !step.includes("(?-i)Not Now"),
		)
	)
		violations.push("a step finds the primer's Not now by text");
	return violations;
};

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
		const steps = connectSteps;
		// The first-run dismissals are pinned by their own tests below.
		const theme = withoutFirstRunDeclines(steps("theme-proof"));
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

describe("the theme proof's first-run dismissals", () => {
	const theme = connectSteps("theme-proof");

	it("declines the optional system sheet, then the optional primer, between custom-connect and the home wait", () => {
		expect(firstRunDeclineViolations(theme)).toEqual([]);
		// The tap's pattern, as Maestro evaluates it with the case flag cleared:
		// the system sheet's "Not Now" only, never the app primer's "Not now" or "Save".
		const pattern =
			(SHEET_DECLINE[1] ?? "").match(CASE_SENSITIVE_TEXT)?.[1] ?? "";
		const exact = new RegExp(`^(?:${pattern})$`);
		expect(exact.test("Not Now")).toBe(true);
		expect(exact.test("Not now")).toBe(false);
		expect(exact.test("Save")).toBe(false);
	});

	it("rejects a walk that saves the password, enables notifications, finds the primer by text, requires a tap or waits for home first", () => {
		const replace = (from: string, to: string) =>
			theme.map((line) => (line === from ? to : line));
		expect(
			firstRunDeclineViolations(
				replace('    text: "(?-i)Not Now"', '    text: "Save"'),
			),
		).toEqual([
			"the optional Not Now tap does not follow the sheet wait",
			"a step taps Save",
		]);
		expect(
			firstRunDeclineViolations(
				replace(
					'    id: "notification-primer-not-now"',
					'    id: "notification-primer-enable"',
				),
			),
		).toEqual([
			"the optional primer not-now tap does not follow its wait",
			"a step names the primer's enable button",
		]);
		const byText = stepsOf(theme).flatMap((step) =>
			step.join("\n") === PRIMER_DECLINE.join("\n")
				? ["- tapOn:", '    text: "Not now"', "    optional: true"]
				: step,
		);
		expect(firstRunDeclineViolations(byText)).toEqual([
			"the optional primer not-now tap does not follow its wait",
			"a step finds the primer's Not now by text",
		]);
		const without = (target: readonly string[], line: string) =>
			stepsOf(theme).flatMap((step) =>
				step.join("\n") === target.join("\n")
					? step.filter((l) => l !== line)
					: step,
			);
		const primerRequired = without(PRIMER_DECLINE, "    optional: true");
		expect(firstRunDeclineViolations(primerRequired)).toEqual([
			"the optional primer not-now tap does not follow its wait",
		]);
		const required = without(SHEET_DECLINE, "    optional: true");
		expect(firstRunDeclineViolations(required)).toEqual([
			"the optional Not Now tap does not follow the sheet wait",
		]);
		const homeFirst = stepsOf(theme.filter((line) => line.trim() !== ""));
		const at = homeFirst.findIndex(
			(step) => step.join("\n") === HOME_WAIT.join("\n"),
		);
		homeFirst.splice(at - 5, 0, ...homeFirst.splice(at, 1));
		expect(firstRunDeclineViolations(homeFirst.flat())).toEqual([
			"the optional sheet wait does not follow custom-connect",
			"the optional Not Now tap does not follow the sheet wait",
			"the optional primer wait does not follow the Not Now tap",
			"the optional primer not-now tap does not follow its wait",
			"the optional primer-gone wait does not follow its tap",
			"the home wait does not follow the primer-gone wait",
		]);
		// The bounded settle: an unbounded tap, or one Maestro may repeat, fails.
		expect(
			firstRunDeclineViolations(
				without(PRIMER_DECLINE, "    waitToSettleTimeoutMs: 10000"),
			),
		).toEqual(["the optional primer not-now tap does not follow its wait"]);
		expect(
			firstRunDeclineViolations(
				without(SHEET_DECLINE, "    waitToSettleTimeoutMs: 10000"),
			),
		).toEqual(["the optional Not Now tap does not follow the sheet wait"]);
		expect(
			firstRunDeclineViolations(
				replace(
					"    retryTapIfNoChange: false",
					"    retryTapIfNoChange: true",
				),
			),
		).toEqual([
			"the optional Not Now tap does not follow the sheet wait",
			"the optional primer not-now tap does not follow its wait",
		]);
		expect(
			firstRunDeclineViolations(without(PRIMER_GONE, "    optional: true")),
		).toEqual(["the optional primer-gone wait does not follow its tap"]);
		// The sibling proofs never had the step: the check is not vacuous.
		expect(
			firstRunDeclineViolations(connectSteps("projects-create-proof")),
		).not.toEqual([]);
	});
});

describe("the theme proof's command-log timestamps", () => {
	it("stamps each line where it starts, across chunk boundaries", () => {
		const chunks: [string, number][] = [
			[
				'  Assert that (Optional) "Save Password?" is visible... WARNED\n  Tap',
				30_412,
			],
			[' on (Optional) "(?-i)Not Now"... COMPLETED\n', 33_005],
			["\n  Assert that id: home-screen is visible... FAILED\n", 48_900],
		];
		let atLineStart = true;
		let log = "";
		for (const [chunk, ms] of chunks) {
			const next = stampLines(chunk, ms, atLineStart);
			log += next.text;
			atLineStart = next.atLineStart;
		}
		expect(log.split("\n")).toEqual([
			'[+30412ms]   Assert that (Optional) "Save Password?" is visible... WARNED',
			'[+30412ms]   Tap on (Optional) "(?-i)Not Now"... COMPLETED',
			"[+48900ms] ",
			"[+48900ms]   Assert that id: home-screen is visible... FAILED",
			"",
		]);
		// Removing the stamps gives back the raw output byte for byte.
		expect(log.replaceAll(/\[\+\d+ms\] /g, "")).toBe(
			chunks.map(([chunk]) => chunk).join(""),
		);
	});

	it("never splits a value that arrives across two chunks (redaction stays whole)", () => {
		const secret = "pw-0123456789";
		const first = stampLines(`Input text ${secret.slice(0, 5)}`, 10, true);
		const second = stampLines(`${secret.slice(5)}... COMPLETED\n`, 20, false);
		const log = first.text + second.text;
		expect(log).toContain(secret);
		expect(log.replaceAll(secret, "<run-only-redacted>")).toBe(
			"[+10ms] Input text <run-only-redacted>... COMPLETED\n",
		);
	});
});

const DEBUG_COPY_CALL =
	/copyRedactedDebug\(\s*join\(ROOT, "maestro", label\),\s*join\(ROOT, "maestro-debug", label\),\s*redact,\s*\)/;
const RAW_MAESTRO_DIR = /theme-proof\/maestro\//;

describe("the theme proof's redacted Maestro debug output", () => {
	// The runner's own redaction: the run-only password becomes a marker.
	const secret = "0123456789abcdef0123456789abcdef0123456789abcdef";
	const redact = (text: string) =>
		text.replaceAll(secret, "<run-only-redacted>");
	const filesUnder = (dir: string): string[] =>
		readdirSync(dir, { withFileTypes: true }).flatMap((row) =>
			row.isDirectory()
				? filesUnder(join(dir, row.name))
				: [join(dir, row.name)],
		);

	it("copies text files through the redaction and never a binary file", () => {
		const root = mkdtempSync(join(tmpdir(), "theme-debug-"));
		try {
			const source = join(root, "maestro", "matrix");
			const run = join(source, "2026-12-05_200832");
			mkdirSync(run, { recursive: true });
			// A planted secret in every shape Maestro writes it: the log line,
			// the command JSON and a step screenshot's bytes.
			writeFileSync(
				join(run, "maestro.log"),
				`Input text ${secret}\nTap on id: notification-primer-not-now\n`,
			);
			writeFileSync(
				join(run, "commands-(theme-matrix).json"),
				JSON.stringify([{ inputText: { text: secret } }]),
			);
			writeFileSync(
				join(run, "screenshot-❌-1.png"),
				Buffer.from(`\x89PNG${secret}`, "latin1"),
			);
			const destination = join(root, "maestro-debug", "matrix");
			const result = copyRedactedDebug(source, destination, redact);
			expect(result).toEqual({
				copied: [
					join("2026-12-05_200832", "commands-(theme-matrix).json"),
					join("2026-12-05_200832", "maestro.log"),
				],
				skipped: 1,
			});
			const written = filesUnder(destination);
			expect(written).toHaveLength(2);
			for (const file of written) {
				const text = readFileSync(file, "utf8");
				expect(text).not.toContain(secret);
				expect(text).toContain("<run-only-redacted>");
			}
			expect(
				existsSync(
					join(destination, "2026-12-05_200832", "screenshot-❌-1.png"),
				),
			).toBe(false);
			// Negative control: an identity "redaction" leaks the planted secret,
			// so the assertions above are able to fail.
			const leaky = join(root, "leaky");
			copyRedactedDebug(source, leaky, (text) => text);
			expect(
				filesUnder(leaky).some((file) =>
					readFileSync(file, "utf8").includes(secret),
				),
			).toBe(true);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	it("is wired to the runner's redaction and uploads only the redacted copy", () => {
		const runner = readFileSync(
			new URL("./theme-ios-proof.ts", import.meta.url),
			"utf8",
		);
		expect(runner).toMatch(DEBUG_COPY_CALL);
		const workflow = readFileSync(
			new URL("../../.github/workflows/e2e.yml", import.meta.url),
			"utf8",
		);
		const start = workflow.indexOf("name: theme-ios-");
		const upload = workflow.slice(
			start,
			workflow.indexOf("retention-days", start),
		);
		expect(upload).toContain("/theme-proof/maestro-debug/**");
		// The raw Maestro directory holds the substituted password: never uploaded.
		expect(upload).not.toMatch(RAW_MAESTRO_DIR);
	});
});
