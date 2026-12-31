/**
 * Native execution remains Maestro's job. This dependency-free guard catches a
 * narrower failure before a build: clearing credentials and then asserting a
 * connected screen without walking the public own-tunnel setup.
 *
 * Parse the block mapping/sequence/scalar subset these flows use, not commented
 * selector mentions. Unsupported YAML fails closed; Maestro and the YAML
 * validation gate remain authoritative for the full language and runtime.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { isKnownIdentifier } from "../src/ui/a11y.ts";
import {
	DRAG_FLOWS,
	type GestureGeometry,
	gestureFlowValues,
	KEYBOARD_READY_FLOW,
} from "./ci/chrome-ios-proof-contract.ts";

type Value = string | number | boolean | null | Value[] | Mapping;
type Mapping = { [key: string]: Value };
const root = fileURLToPath(new URL("../", import.meta.url));
const workspace = join(root, "e2e/maestro");
const helperPath = "helpers/connect-relay.yaml";
const connectedHelperError = /helpers require the public connection prelude/;

const mapping = (value: Value | undefined): Mapping => {
	assert(value !== null && typeof value === "object" && !Array.isArray(value));
	return value;
};

export function parseFlow(text: string): Value[] {
	return text.split(/^---\s*$/m).map((yamlDocument) => {
		const lines = yamlDocument.split("\n").flatMap((line) => {
			if (/^\s*(?:#.*)?$/.test(line)) return [];
			assert(!line.includes("\t"), "YAML indentation must use spaces");
			return [
				{ indent: line.length - line.trimStart().length, text: line.trim() },
			];
		});
		let cursor = 0;
		const scalar = (raw: string): Value => {
			if (raw.startsWith('"')) return JSON.parse(raw) as Value;
			if (raw.startsWith("'")) {
				// YAML escapes a single quote by doubling it. A closing quote must
				// end the scalar; trailing text is not another valid quoted segment.
				assert(
					/^'(?:[^']|'')*'$/.test(raw),
					"invalid single-quoted YAML scalar",
				);
				return raw.slice(1, -1).replaceAll("''", "'");
			}
			assert(
				!/[#[\]{}&*!|>]|:(?:\s|$)/.test(raw.replaceAll(/\$\{[^}]+\}/g, "")),
				`unsupported YAML scalar: ${raw}`,
			);
			if (raw === "true") return true;
			if (raw === "false") return false;
			if (/^\d+$/.test(raw)) return Number(raw);
			return raw;
		};
		const block = (indent: number): Value => {
			const sequence = lines[cursor]?.text.startsWith("- ") ?? false;
			const result: Mapping | Value[] = sequence ? [] : {};
			while (cursor < lines.length && lines[cursor]?.indent === indent) {
				const line = lines[cursor];
				assert(line);
				assert.equal(
					line.text.startsWith("- "),
					sequence,
					"mixed YAML collection",
				);
				cursor += 1;
				const raw = sequence ? line.text.slice(2) : line.text;
				const field = /^([A-Za-z_][\w-]*):(?:\s+(.*))?$/.exec(raw);
				let value: Value;
				if (field) {
					const key = field[1];
					assert(key);
					const next = lines[cursor];
					value =
						field[2] !== undefined
							? scalar(field[2])
							: next && next.indent > indent
								? block(next.indent)
								: null;
					if (Array.isArray(result)) result.push({ [key]: value });
					else {
						assert(!(key in result), `duplicate YAML key: ${key}`);
						result[key] = value;
					}
				} else {
					assert(Array.isArray(result), `unsupported YAML mapping: ${raw}`);
					result.push(scalar(raw));
				}
			}
			return result;
		};
		assert(lines.length > 0, "empty YAML document");
		const result = block(0);
		assert.equal(cursor, lines.length, "unsupported YAML indentation");
		return result;
	});
}

const read = (path: string) => parseFlow(readFileSync(path, "utf8"));
const commands = (documents: Value[]): Mapping[] => {
	assert.equal(
		documents.length,
		2,
		"flow needs a header and commands document",
	);
	assert.equal(mapping(documents[0]).appId, "${APP_ID}");
	assert(Array.isArray(documents[1]));
	return documents[1].map((command) =>
		typeof command === "string" ? { [command]: null } : mapping(command),
	);
};
const visible = (command: Mapping, id: string) =>
	command.extendedWaitUntil !== undefined &&
	mapping(mapping(command.extendedWaitUntil).visible).id === id;

const identifiers = (value: Value): string[] => {
	if (Array.isArray(value)) return value.flatMap(identifiers);
	if (value === null || typeof value !== "object") return [];
	return Object.entries(value).flatMap(([key, child]) =>
		key === "id" ? [String(child)] : identifiers(child),
	);
};

function checkSelectedFlows(config: Value[]) {
	assert.deepEqual(
		mapping(config[0]).flows,
		["flows/*.yaml"],
		"helpers must not be selected as standalone flows",
	);
	assert(!helperPath.startsWith("flows/"));
}

function checkHelper(steps: Mapping[]) {
	const action = (name: string, id: string) =>
		steps.findIndex(
			(step) => step[name] !== undefined && mapping(step[name]).id === id,
		);
	const welcome = steps.findIndex((step) => visible(step, "welcome-screen"));
	const enter = action("tapOn", "welcome-custom-url");
	const screen = steps.findIndex((step) => visible(step, "own-tunnel-screen"));
	const url = action("tapOn", "custom-url-field");
	const password = action("tapOn", "custom-password-field");
	const insecure = action("tapOn", "custom-insecure-opt-in");
	const probe = action("tapOn", "own-tunnel-test");
	const verdict = steps.findIndex(
		(step) =>
			step.extendedWaitUntil !== undefined &&
			mapping(mapping(step.extendedWaitUntil).visible).text === "Connected",
	);
	const connect = action("tapOn", "custom-connect");
	const home = steps.findIndex((step) => visible(step, "home-screen"));
	const order = [
		welcome,
		enter,
		screen,
		url,
		password,
		insecure,
		probe,
		verdict,
		connect,
		home,
	];
	assert(
		order.every(
			(index, i) => index >= 0 && (i === 0 || index > (order[i - 1] ?? -1)),
		),
		"helper must walk welcome, fields, HTTP opt-in, real probe verdict, connect, then home",
	);
	assert.equal(steps[url + 1]?.inputText, "${RELAY_URL}");
	assert.equal(steps[password + 1]?.inputText, "${RELAY_PASSWORD}");
	assert.equal(mapping(steps[connect]?.tapOn).enabled, true);
	for (const id of [
		"custom-url-field",
		"custom-password-field",
		"custom-insecure-opt-in",
		"own-tunnel-test",
		"custom-connect",
	]) {
		const tap = action("tapOn", id);
		assert(
			tap > 0 &&
				steps
					.slice(0, tap)
					.some(
						(step) =>
							step.scrollUntilVisible !== undefined &&
							mapping(mapping(step.scrollUntilVisible).element).id === id,
					),
			`guided screen must scroll to ${id}`,
		);
	}
	assert(
		steps.filter((step) => "hideKeyboard" in step).length >= 2,
		"keyboard must not obscure the next field or button",
	);
}

function checkPrerequisites(steps: Mapping[], connectedHelpers: string[] = []) {
	let connected = false;
	let helperCalls = 0;
	for (const step of steps) {
		if (
			step.launchApp !== undefined &&
			mapping(step.launchApp).clearState === true
		)
			connected = false;
		if (step.runFlow === `../${helperPath}`) {
			connected = true;
			helperCalls += 1;
		} else if (step.runFlow !== undefined) {
			// Scroll-only helpers may follow the real prelude, never stand in for it.
			assert(
				connected &&
					typeof step.runFlow === "string" &&
					connectedHelpers.includes(step.runFlow),
				"additional helpers require the public connection prelude and an explicit allowlist",
			);
		}
		if (
			identifiers(step).some((id) =>
				[
					"home-screen",
					"computers-screen",
					"settings-button",
					"settings-screen",
					"conversations-sidebar",
				].includes(id),
			)
		) {
			assert(
				connected,
				"connected assertions require the public connection prelude after clearState",
			);
		}
	}
	assert.equal(
		helperCalls,
		1,
		"each connected flow must invoke the shared prelude once",
	);
}

/**
 * Maestro text selectors are regexes. A literal `+6` is an invalid regex
 * (`PatternSyntaxException`) and never reaches the assertion; this keeps the
 * tag flow's text selectors honest where the YAML validator cannot.
 */
function checkTextSelectors(value: Value) {
	if (Array.isArray(value)) value.forEach(checkTextSelectors);
	else if (value !== null && typeof value === "object") {
		for (const [key, child] of Object.entries(value)) {
			if (key === "text") {
				assert.doesNotThrow(
					() => new RegExp(String(child)),
					`invalid text selector regex: ${child}`,
				);
			}
			checkTextSelectors(child);
		}
	}
}

function checkIdentifiers(value: Value) {
	if (Array.isArray(value)) value.forEach(checkIdentifiers);
	else if (value !== null && typeof value === "object") {
		for (const [key, child] of Object.entries(value)) {
			if (key === "id") {
				assert.equal(typeof child, "string");
				assert(isKnownIdentifier(String(child)), `unknown selector: ${child}`);
			}
			checkIdentifiers(child);
		}
	}
}

const settingsPath = join(workspace, "flows/07-settings-theme-scale.yaml");
const aboutWalk = "../helpers/settings-toward-about.yaml";
const appearanceWalk = "../helpers/settings-toward-appearance.yaml";
const aboutHeading = { id: "settings-section-about" };
const notificationsHeading = { text: "^(NOTIFICATIONS|Notifications)$" };
const landmarkError = /Settings landmark order/;
const statusLandmarkError = /Settings 200% status landmarks/;
const playStatusError = /wrong failure status/;
const playSelectionError = /wrong flow selection/;

const scrollTo = (
	element: Mapping,
	direction: "DOWN" | "UP",
	timeout = 15000,
): Mapping => ({ scrollUntilVisible: { element, direction, timeout } });

function checkSettingsWalk(steps: Mapping[], direction: "DOWN" | "UP") {
	// The measured lower route crosses compact controls and headings, not the
	// full Settings regions (which can span screens at 200%).
	const anchors: Mapping[] = [
		{ id: "settings-sidebar-order-active-first" },
		{ id: "settings-sidebar-show-ended" },
		notificationsHeading,
		{ text: "^(RADIENT GUARD|Radient Guard)$" },
		{ text: "^(DIAGNOSTICS|Diagnostics)$" },
		{ id: "settings-copy-diagnostics" },
	];
	if (direction === "UP") anchors.reverse().unshift(aboutHeading);
	assert.deepEqual(
		steps,
		anchors.map((anchor) => {
			// Only the reverse Notifications lookup needed headroom (job 150156559424).
			const slowLookup = direction === "UP" && anchor === notificationsHeading;
			return scrollTo(anchor, direction, slowLookup ? 20000 : undefined);
		}),
		"Settings landmark order and exact waypoint budgets",
	);
}

// Settings has a long saved-tunnel section above Appearance. Roots being ready
// says nothing about its controls being in the viewport. These ordered targets
// follow Settings/Segmented source order, not a requirement to scroll every id.
const settingsTargets = [
	["assertVisible", "settings-theme-group", "DOWN"],
	["assertVisible", "settings-theme-system", "DOWN"],
	["tapOn", "settings-theme-dark", "DOWN"],
	["assertVisible", "settings-section-about", "DOWN"],
	["assertVisible", "settings-privacy-policy", "DOWN"],
	["assertVisible", "settings-theme-dark", "UP"],
	["tapOn", "settings-theme-light", "DOWN"],
	["tapOn", "settings-theme-system", "UP"],
	["assertVisible", "settings-section-connection", "UP"],
	["tapOn", "settings-text-scale-200", "DOWN"],
	["assertVisible", "settings-section-about", "DOWN"],
	["assertVisible", "settings-privacy-policy", "DOWN"],
	["assertVisible", "settings-sign-out", "DOWN"],
	["assertVisible", "settings-text-scale-200", "UP"],
	["tapOn", "settings-text-scale-100", "UP"],
	["assertVisible", "settings-section-about", "DOWN"],
	["assertVisible", "settings-sign-out", "DOWN"],
	["assertVisible", "settings-section-diagnostics", "UP"],
] as const;

function checkSettingsTraversal(steps: Mapping[]) {
	const watched = new Set<string>(settingsTargets.map(([, id]) => id));
	let targetIndex = 0;
	let lastScroll: {
		id: Value | undefined;
		direction: Value | undefined;
		index: number;
	} | null = null;
	let mutation: { id: string; index: number; ready: boolean } | null = null;
	const captures: Value[] = [];
	for (const [index, step] of steps.entries()) {
		if (step.scrollUntilVisible !== undefined) {
			const scroll = mapping(step.scrollUntilVisible);
			lastScroll = {
				id: mapping(scroll.element).id,
				direction: scroll.direction,
				index,
			};
			assert.equal(
				scroll.timeout,
				15000,
				"Settings scroll budget must stay bounded",
			);
		}
		for (const kind of ["assertVisible", "tapOn"] as const) {
			if (step[kind] === undefined) continue;
			const id = String(mapping(step[kind]).id);
			if (!watched.has(id)) continue;
			const expected = settingsTargets[targetIndex];
			assert(expected, "unexpected Settings interaction");
			assert.deepEqual(
				[kind, id],
				expected.slice(0, 2),
				"preserve Settings traversal and assertions",
			);
			assert(
				lastScroll?.id === id,
				`Settings ${id} requires its own target scroll before ${kind}`,
			);
			assert.equal(
				lastScroll.direction,
				expected[2],
				`Settings ${id} scroll direction`,
			);
			if (
				id === aboutHeading.id ||
				(expected[2] === "UP" &&
					["settings-theme-dark", "settings-text-scale-200"].includes(id))
			) {
				assert.equal(
					steps[lastScroll.index - 1]?.runFlow,
					id === aboutHeading.id ? aboutWalk : appearanceWalk,
					"Settings target requires the shared landmark walk",
				);
			}
			lastScroll = null;
			targetIndex += 1;
			if (kind === "tapOn") mutation = { id, index, ready: false };
		}
		if (step.extendedWaitUntil !== undefined && mutation !== null) {
			const anchor = mapping(mapping(step.extendedWaitUntil).visible);
			if (anchor.id === mutation.id && anchor.selected === true) {
				if (mutation.id.startsWith("settings-text-scale-")) {
					// Expansion moves the selected 200 control DOWN; first find it
					// again, then 100 is earlier in the track and can be reached UP.
					// Contraction after 100 likewise invalidates the old scroll offset.
					assert(
						lastScroll?.id === mutation.id && lastScroll.index > mutation.index,
						`Settings ${mutation.id} needs post-scale remeasurement`,
					);
					assert.equal(
						lastScroll.direction,
						mutation.id.endsWith("200") ? "DOWN" : "UP",
						"post-scale scroll direction",
					);
				}
				mutation.ready = true;
			}
		}
		if (step.takeScreenshot !== undefined) {
			captures.push(step.takeScreenshot);
			if (mutation !== null) {
				assert(
					mutation.ready,
					`Settings screenshot must wait for selected ${mutation.id}`,
				);
				mutation = null;
			}
		}
	}
	assert.equal(
		targetIndex,
		settingsTargets.length,
		"all Settings interactions remain covered",
	);
	assert.deepEqual(captures, [
		"11-00-settings",
		"11-01-theme-control",
		"11-02-theme-dark",
		"11-02-theme-dark-about",
		"11-02-theme-dark-privacy",
		"11-03-theme-light",
		"11-04-theme-system",
		"11-05-connection-section",
		"11-06-text-200",
		"11-06-text-200-status",
		"11-06-text-200-about",
		"11-06-text-200-privacy",
		"11-06-text-200-sign-out",
		"11-07-text-100",
		"11-08-sign-out",
		"11-09-diagnostics",
	]);
	const connected = { text: "^Connected$" };
	const upper: Mapping[] = [
		{ id: "settings-theme-row" },
		{ text: "^(ACCOUNT ROUTING|Account routing)$" },
		{ id: "settings-tunnel-edit" },
	];
	const statusWalk = [
		...[...upper, connected].map((anchor) => scrollTo(anchor, "UP")),
		{ assertVisible: connected },
		{ takeScreenshot: "11-06-text-200-status" },
		...[
			...upper.toReversed(),
			{ id: "settings-text-scale-200", selected: true },
		].map((anchor) => scrollTo(anchor, "DOWN")),
		{ runFlow: aboutWalk },
	];
	const start =
		steps.findIndex((step) => step.takeScreenshot === "11-06-text-200") + 1;
	assert.deepEqual(
		steps.slice(start, start + statusWalk.length),
		statusWalk,
		"Settings 200% status landmarks",
	);
}

/**
 * The emulator-runner `script:` of the `maestro-android` job, as the action sees it.
 *
 * The action runs ONE COMMAND PER LINE and drops `#` lines, so the guard reads the
 * block the same way instead of matching the raw YAML: a comment that merely mentions
 * `adb uninstall` must not satisfy it. Scoped to the "Run the flows" step because the
 * workflow has other `script:` keys that mean something else.
 */
function emulatorScriptLines(workflow: string): string[] {
	const step = workflow.split("      - name: Run the flows\n")[1];
	assert(step !== undefined, "the 'Run the flows' step must exist");
	const lines = step.split("\n");
	const start = lines.findIndex((line) => /^ {10}script: \|\s*$/.test(line));
	assert(start >= 0, "the emulator-runner step must carry a `script: |` block");
	const block: string[] = [];
	for (const line of lines.slice(start + 1)) {
		if (line.trim() !== "" && !line.startsWith(" ".repeat(12))) break;
		block.push(line.trim());
	}
	return block.filter((line) => line !== "" && !line.startsWith("#"));
}

/**
 * The AVD cache (`Linux-avd-<api>-<hash of e2e/maestro/**>`) outlives the job and is
 * SAVED with the app already installed, signed by that run's throwaway keystore. A later
 * run that hits the cache builds a NEW keystore, and `adb install -r` cannot replace a
 * package signed by a different key (`INSTALL_FAILED_UPDATE_INCOMPATIBLE`; nightly
 * 38506995844). So the install must be preceded, on the line immediately before, by an
 * uninstall of the SAME `$APP_ID` the flows launch. The uninstall may fail (a fresh AVD
 * has no app) but must say so rather than go to /dev/null, and the install itself must
 * stay a hard failure: a tolerated install would turn a signing mismatch into a flow
 * failure that reads like an app bug.
 */
export function checkEmulatorInstall(workflow: string) {
	const lines = emulatorScriptLines(workflow);
	// Any `adb … install` counts, whatever target flag it carries (`-s <serial>`,
	// `-e`, `-d`): an edit that adds one must not turn the count into zero and the
	// uninstall check into a check of nothing.
	const installs = lines.flatMap((line, index) =>
		/^adb\b.*\binstall\b/.test(line) ? [index] : [],
	);
	assert.equal(installs.length, 1, "exactly one `adb install` line");
	const at = installs[0] as number;
	const install = lines[at] as string;
	// Only `adb [-s <serial>] install -r <apk>` is allowed, which excludes -d/-g,
	// `|| true`, `;` and `&` in one assertion.
	const installShape = /^adb(?: -s (\S+))? install -r \S+\.apk$/.exec(install);
	assert(
		installShape !== null,
		"unexpected install shape: the install must stay a hard failure",
	);
	const before = lines[at - 1] ?? "";
	const uninstallShape =
		/^adb(?: -s (\S+))? uninstall "\$APP_ID" \|\| echo "[^"]+"$/.exec(before);
	assert(
		uninstallShape !== null,
		'`adb uninstall "$APP_ID" || echo "<visible message>"` must be the line before `adb install`',
	);
	// A serial is allowed because it pins a command to one device, but the pair must
	// agree: removing the app from one device and installing on another leaves the
	// cached signer in place and the failure intact.
	assert.equal(
		uninstallShape[1],
		installShape[1],
		"the uninstall and the install must target the same device",
	);
	assert(!before.includes("/dev/null"), "the uninstall must stay visible");
}

/**
 * The readiness gate must stay in front of the flows. Both nightly "flaked once"
 * runs since #86 failed the first flow on `device offline`
 * (`scripts/ci/await-emulator-ready.sh` carries the measurements), and the gate is
 * three separate lines that an innocent edit to the `script:` block can drop
 * without anything going red — the flake would simply come back and read as a pass:
 * before the uninstall/install (a transport that has not held still), after the
 * install (the warm-up, which needs the package to exist), and again before the
 * one re-run (a retry into the same dropped transport is not a retry).
 */
export function checkEmulatorGate(workflow: string) {
	const lines = emulatorScriptLines(workflow);
	const install = lines.findIndex((line) => /^adb\b.*\binstall\b/.test(line));
	assert(
		lines[0] === "sh scripts/ci/await-emulator-ready.sh",
		"the first script line must be the full readiness gate",
	);
	assert(install > 0, "the install line must exist");
	assert(
		lines[install + 1] ===
			'EMULATOR_STABLE_PROBES=1 sh scripts/ci/await-emulator-ready.sh "$APP_ID"',
		"the line after the install must warm the app through the gate",
	);
	const flows = lines.find((line) => line.includes("run_flows()"));
	assert(flows !== undefined, "the flows invocation must exist");
	assert(
		flows.includes(
			'run_flows "$@" || { [ "$ANDROID_PLAY_READINESS" != true ] && [ "$ANDROID_PLAY_SETTINGS" != true ] && [ "$ANDROID_PLAY_SAMPLE" != true ]',
		),
		"only the full flow set may retry",
	);
	assert(
		flows.endsWith(
			`sh scripts/ci/await-emulator-ready.sh && adb shell am force-stop "$APP_ID" && curl -fsS -X POST "$MOCK_RELAY_URL/__mock/reset" && run_flows "$@"; }`,
		),
		"the one re-run must be gated and must stop the app and reset the isolated mock before retrying",
	);
}

/**
 * The account-routing Android proof must carry EXACTLY ONE re-gated retry of its
 * flow — the sibling `maestro-android` job's documented practice (ADR 0004), copied
 * deliberately rather than dropped in the copy.
 *
 * WHY: Maestro 2.11.0's CLI has no retry option (`--retry` fails at argument
 * parsing), and the documented device-offline flake
 * (`DeviceServerDiedException: Device server died during 'deviceInfo'`) killed this
 * lane's FIRST flow step before any assertion (run 38922359159) — so it produced no
 * flow evidence. The sibling lane tolerates that flake with a retry; a copy without
 * one fails outright on the same flake. The retry must RE-GATE the emulator before
 * re-running (the sibling's own comment says why: the gate is what turns "device
 * offline" into a bounded, loud wait), and it must not invent a `--retry` flag.
 */
/**
 * The proof flow must not `assertVisible`/`tapOn` a TEXT target without scrolling it
 * into view first — unless it is an element the previous step already brought into
 * view on the same screen.
 *
 * WHY: at the lane's device size the settings form is taller than the viewport, and
 * `text:` targets sit below the fold. The neighbouring steps already scroll to their
 * target; one diverged, and a bare assertion then failed against CORRECT app
 * behaviour (run 38925920010, seq 37: `Assertion is false: "Not saved yet." is
 * visible`). Same shape as the continuation bug: the surrounding pattern was right
 * and a single step did not follow it, so the check is a test rather than a note.
 *
 * The allow-list holds the two cases that are genuinely in view by construction:
 * `settings-button` is on the home screen the flow just asserted, and the three
 * segmented choice targets share the ONE row that the flow scrolls to before
 * selecting. Anything else must carry its own preceding scroll.
 */
const IN_VIEW_AFTER_REACHING: ReadonlySet<string> = new Set([
	// The home screen was asserted immediately before this is tapped.
	"settings-button",
	// The segmented row itself, reached once by the flow before the first choice.
	"settings-account-routing-group:headroom",
]);

export function checkProofFlowScrollsTextTargets(text: string) {
	const documents = parseFlow(text);
	assert.equal(
		documents.length,
		2,
		"a flow needs a header and a commands document",
	);
	const steps = documents[1];
	assert(Array.isArray(steps), "the commands document must be a sequence");
	let lastScroll: string | null = null;
	let screenShots = 0;
	for (const [index, raw] of steps.entries()) {
		const step = mapping(raw);
		if (step.scrollUntilVisible !== undefined) {
			const element = mapping(mapping(step.scrollUntilVisible).element);
			lastScroll = String(element.text ?? element.id ?? "");
			continue;
		}
		if (step.takeScreenshot !== undefined) {
			screenShots += 1;
			lastScroll = null;
			continue;
		}
		if (step.runFlow !== undefined) {
			lastScroll = null;
			continue;
		}
		for (const kind of ["assertVisible", "tapOn"] as const) {
			if (step[kind] === undefined) continue;
			const target = mapping(step[kind]);
			const text = target.text;
			if (typeof text !== "string") continue;
			const inView = IN_VIEW_AFTER_REACHING.has(text);
			assert.ok(
				inView || lastScroll === text,
				`step ${index}: ${kind} text ${JSON.stringify(text)} must be scrolled into view first (or be an element already in view)`,
			);
			if (lastScroll === text) lastScroll = null;
		}
	}
	assert.ok(
		screenShots >= 3,
		"the flow must still capture its rendered states",
	);
}

export function checkProofFlowRetry(workflow: string) {
	const lines = emulatorScriptLinesFor(
		"account-routing-android-proof",
		workflow,
	);
	const retries = lines.filter((line) => /run_flows \|\|/.test(line));
	assert.equal(retries.length, 1, "exactly one re-gated flow retry");
	const retry = retries[0] as string;
	assert.match(
		retry,
		/run_flows \|\| \{[^}]*await-emulator-ready\.sh && run_flows; \}$/,
		"the retry must re-gate the emulator before re-running the flow",
	);
	assert.match(
		retry,
		/::warning/,
		"a flaked run must be reported as a warning",
	);
	assert.doesNotMatch(
		workflow,
		/maestro[^\n]*--retry/,
		"Maestro 2.11.0 has no --retry flag; the retry is the script's own",
	);
}

/** The `script:` lines of the emulator step inside ONE named job. */
function emulatorScriptLinesFor(job: string, workflow: string): string[] {
	const jobsSection = workflow.split("\njobs:\n")[1];
	assert.ok(jobsSection, "workflow must declare jobs");
	// A job header is EXACTLY two spaces + name + colon at the line start; `\n  `
	// alone also matches the four-space body indent and would cut the body off at
	// its first nested line.
	const header = new RegExp(`\n  ${job}:\\n`);
	const at = jobsSection.search(header);
	assert.ok(at >= 0, `${job} must exist`);
	const rest = jobsSection.slice(at + 1);
	const others = [...rest.matchAll(/\n {2}[A-Za-z0-9_-]+:\s*\n/g)]
		.map((m) => m.index)
		.filter((index) => index > 0);
	const end = others.length > 0 ? Math.min(...others) : rest.length;
	const jobBody = rest.slice(0, end);
	const lines = jobBody.split("\n");
	const start = lines.findIndex((line) => /^ {10}script: \|\s*$/.test(line));
	assert.ok(start >= 0, `${job} must carry an emulator script: block`);
	const block: string[] = [];
	for (const line of lines.slice(start + 1)) {
		if (line.trim() !== "" && !line.startsWith(" ".repeat(12))) break;
		block.push(line.trim());
	}
	return block.filter((line) => line !== "" && !line.startsWith("#"));
}

/**
 * EVERY `android-emulator-runner` `script:` block in the workflow must keep each
 * command on ONE line.
 *
 * The action parses `script:` into one command per line and runs each through
 * `/usr/bin/sh -c`, so a `\` continuation splits a command and the FIRST line runs
 * alone — with a literal backslash where the continuation was. Measured: the
 * account-routing Android proof job (run 38916253711) put its `maestro test`
 * invocation across six lines and died in ~2s with
 * `Flow path does not exist: .../local-operator-mobile/\`.
 *
 * WHY THIS IS A TEST AND NOT ONLY A COMMENT: the rule is documented in the very
 * job the new one was copied from, and the copy still broke it. `emulatorScriptLines`
 * above is scoped to the "Run the flows" step, so it could not see the new block;
 * this check walks EVERY emulator step instead, which is what makes the class
 * closed rather than the one instance.
 */
export function checkEmulatorScriptContinuations(workflow: string) {
	const blocks: { name: string; lines: string[] }[] = [];
	const marks = [...workflow.matchAll(/^ {6}- (?:uses|name):[^\n]*\n/gm)];
	for (const mark of marks) {
		const start = mark.index as number;
		const next = marks.find((candidate) => (candidate.index as number) > start);
		const step = workflow.slice(
			start,
			next ? (next.index as number) : undefined,
		);
		if (!/android-emulator-runner/.test(step)) continue;
		const lines = step.split("\n");
		const at = lines.findIndex((line) => /^ {10}script: \|\s*$/.test(line));
		if (at < 0) continue;
		const label =
			step
				.split("\n")
				.find((line) => /^ {6}- name:/.test(line))
				?.trim() ??
			step.split("\n")[0]?.trim() ??
			"emulator step";
		const block: string[] = [];
		for (const line of lines.slice(at + 1)) {
			if (line.trim() !== "" && !line.startsWith(" ".repeat(12))) break;
			block.push(line);
		}
		blocks.push({ name: label, lines: block });
	}
	assert.ok(
		blocks.length > 0,
		"at least one emulator `script:` block must exist",
	);
	for (const { name, lines } of blocks)
		for (const [index, line] of lines.entries())
			assert.ok(
				!line.trimEnd().endsWith("\\"),
				`${name}: line ${index + 1} ends in a backslash — the action runs one command per line, so a continuation splits it`,
			);
}

export const maestroChecks: [string, () => void][] = [
	[
		"the Android proof scrolls every below-the-fold text target into view",
		() => {
			const flowPath = join(
				workspace,
				"account-routing-proof/connect-android.yaml",
			);
			const text = readFileSync(flowPath, "utf8");
			checkProofFlowScrollsTextTargets(text);
			// Discriminating: dropping the scroll the saved round-trip needs must fail,
			// so the check cannot pass by finding no text targets at all.
			const withoutScroll = text.replace(
				`- scrollUntilVisible:\n    element:\n      text: "Not saved yet."\n    direction: DOWN\n    timeout: 15000\n`,
				"",
			);
			assert.notEqual(
				withoutScroll,
				text,
				"the probe must actually change the flow",
			);
			assert.throws(
				() => checkProofFlowScrollsTextTargets(withoutScroll),
				/must be scrolled into view first/,
			);
		},
	],
	[
		"the Android proof carries exactly one re-gated flow retry (ADR 0004)",
		() => {
			const workflow = readFileSync(
				join(root, ".github/workflows/e2e.yml"),
				"utf8",
			);
			checkProofFlowRetry(workflow);
			// Discriminating: dropping the retry must fail, so the check cannot pass
			// by finding nothing to inspect.
			const withoutRetry = workflow
				.split("\n")
				.filter((line) => !/run_flows \|\|/.test(line))
				.join("\n");
			assert.throws(
				() => checkProofFlowRetry(withoutRetry),
				/exactly one re-gated flow retry/,
			);
		},
	],
	[
		"every emulator script block keeps each command on one line",
		() => {
			// `readFileSync`, not `read`: `read` is the Maestro FLOW parser, and the
			// workflow is not a flow (it would reject `${{ … }}` scalars).
			const workflow = readFileSync(
				join(root, ".github/workflows/e2e.yml"),
				"utf8",
			);
			checkEmulatorScriptContinuations(workflow);
			// Discriminating: a block with a continuation must be rejected, so the
			// check cannot pass by reading nothing.
			assert.throws(
				() =>
					checkEmulatorScriptContinuations(
						workflow.replace(
							"            adb install -r android/app/build/outputs/apk/release/app-release.apk",
							"            adb install -r android/app/build/outputs/apk/release/app-release.apk \\",
						),
					),
				/ends in a backslash/,
			);
		},
	],
	[
		"Settings scrolls to each target and remeasures appearance changes before captures",
		() => {
			const documents = read(settingsPath);
			checkSettingsTraversal(commands(documents));
			documents.forEach(checkIdentifiers);
			documents.forEach(checkTextSelectors);
		},
	],
	[
		"Settings traversal rejects omitted scrolls, backwards returns and stale scale geometry",
		() => {
			const steps = commands(read(settingsPath));
			checkSettingsTraversal(steps);
			const mutateScroll = (id: string, remove: boolean, postScale = false) => {
				const changed = structuredClone(steps);
				const at = changed.findIndex(
					(step) =>
						step.scrollUntilVisible !== undefined &&
						mapping(mapping(step.scrollUntilVisible).element).id === id &&
						(!postScale ||
							mapping(mapping(step.scrollUntilVisible).element).selected ===
								true),
				);
				assert(at >= 0, `missing negative-control scroll for ${id}`);
				if (remove) changed.splice(at, 1);
				else {
					const scroll = mapping(changed[at]?.scrollUntilVisible);
					scroll.direction = scroll.direction === "UP" ? "DOWN" : "UP";
				}
				return changed;
			};
			assert.throws(
				() =>
					checkSettingsTraversal(mutateScroll("settings-theme-group", true)),
				/requires its own target scroll/,
			);
			for (const id of [
				"settings-section-connection",
				"settings-text-scale-100",
				"settings-section-about",
				"settings-section-diagnostics",
			]) {
				assert.throws(
					() => checkSettingsTraversal(mutateScroll(id, true)),
					/requires its own target scroll/,
				);
				assert.throws(
					() => checkSettingsTraversal(mutateScroll(id, false)),
					/scroll direction/,
				);
			}
			for (const id of ["settings-text-scale-200", "settings-text-scale-100"]) {
				assert.throws(
					() => checkSettingsTraversal(mutateScroll(id, true, true)),
					/post-scale remeasurement/,
				);
				assert.throws(
					() => checkSettingsTraversal(mutateScroll(id, false, true)),
					/post-scale scroll direction/,
				);
			}
			const noSelectedWait = steps.filter(
				(step) =>
					step.extendedWaitUntil === undefined ||
					mapping(mapping(step.extendedWaitUntil).visible).id !==
						"settings-text-scale-200",
			);
			assert.throws(
				() => checkSettingsTraversal(noSelectedWait),
				/screenshot must wait for selected/,
			);
			assert.throws(
				() =>
					checkSettingsTraversal(mutateScroll("settings-tunnel-edit", true)),
				statusLandmarkError,
			);
		},
	],
	[
		"both Settings walks pin the waypoints and the sole wider reverse Notifications budget",
		() => {
			for (const [path, direction, diagnostics, notifications] of [
				[aboutWalk, "DOWN", 4, 2],
				[appearanceWalk, "UP", 2, 4],
			] as const) {
				const steps = commands(read(resolve(dirname(settingsPath), path)));
				checkSettingsWalk(steps, direction);
				for (const index of [diagnostics, notifications]) {
					assert.throws(
						() => checkSettingsWalk(steps.toSpliced(index, 1), direction),
						landmarkError,
					);
					const scroll = mapping(steps[index]?.scrollUntilVisible);
					const timeout = scroll.timeout === 20000 ? 20001 : 20000;
					assert.throws(
						() =>
							checkSettingsWalk(
								steps.with(index, {
									scrollUntilVisible: { ...scroll, timeout },
								}),
								direction,
							),
						landmarkError,
					);
				}
			}
		},
	],
	[
		"privacy requires the real Custom Tab close and the original native link and route",
		() => {
			const dir = join(workspace, "play-readiness");
			const steps = commands(read(join(dir, "privacy-policy.yaml")));
			const browser = commands(read(join(dir, "policy-in-browser.yaml")));
			assert.deepEqual(browser.at(-1), {
				extendedWaitUntil: {
					visible: String.raw`How Radient handles your personal information\.`,
					timeout: 15000,
				},
			});
			const about = steps.findIndex(
				(step) =>
					step.scrollUntilVisible &&
					mapping(mapping(step.scrollUntilVisible).element).id ===
						aboutHeading.id,
			);
			assert.equal(
				steps[about - 1]?.runFlow,
				aboutWalk,
				"privacy must use the shared Settings walk",
			);
			for (const [route, after, fakeClose] of [
				["welcome", "play-welcome-returned", { back: null }],
				["settings", "play-settings-returned-link", { launchApp: {} }],
			] as const) {
				const capture = `play-privacy-${route}`;
				const at = steps.findIndex((step) => step.takeScreenshot === capture);
				assert(at >= 2);
				const link = { id: `${route}-privacy-policy` };
				const message = `${route} needs an actual Custom Tab close and native return`;
				const check = (flow: Mapping[]) =>
					assert.deepEqual(
						flow.slice(at - 2, at + 5),
						[
							{ tapOn: link },
							{ runFlow: "policy-in-browser.yaml" },
							{ takeScreenshot: capture },
							{ tapOn: { text: "^Close tab$" } },
							{ extendedWaitUntil: { visible: link, timeout: 15000 } },
							{ assertVisible: { id: `${route}-screen` } },
							{ takeScreenshot: after },
						],
						message,
					);
				check(steps);
				assert.throws(
					() => check(steps.toSpliced(at + 1, 1, fakeClose)),
					new RegExp(message),
				);
			}
		},
	],
	[
		"scalar subset rejects malformed YAML and preserves escaped quoted values",
		() => {
			for (const invalid of [
				"label: 'ok' trailing 'text'",
				"label: value: nested",
				"label: value:",
				"label: 'missing closing quote",
				'label: "ok" trailing "text"',
			])
				assert.throws(() => parseFlow(invalid));
			assert.deepEqual(parseFlow("label: 'it''s ok'"), [{ label: "it's ok" }]);
			assert.deepEqual(parseFlow('label: "a \\"quote\\""'), [
				{ label: 'a "quote"' },
			]);
			assert.deepEqual(parseFlow("label: 'https://example.invalid:443'"), [
				{ label: "https://example.invalid:443" },
			]);
		},
	],
	[
		"F3 waits for the idle relay's populated sidebar rather than an empty state",
		() => {
			const steps = commands(
				read(join(workspace, "flows/03-session-list.yaml")),
			);
			assert(steps.some((step) => visible(step, "session-row-${SESSION_ID}")));
			assert(
				steps.some(
					(step) =>
						step.assertNotVisible !== undefined &&
						mapping(step.assertNotVisible).id === "sessions-empty",
				),
			);
			assert(
				!steps.some(
					(step) =>
						step.assertVisible !== undefined &&
						mapping(step.assertVisible).id === "sessions-empty",
				),
			);
		},
	],
	[
		"connected flows 02–10 establish a route after clearing credentials",
		() => {
			const names = readdirSync(join(workspace, "flows")).filter((name) =>
				/^(?:0[2-9]|10).*\.yaml$/.test(name),
			);
			assert.equal(
				names.length,
				9,
				"all nine connected flows must remain covered",
			);
			for (const name of names) {
				const path = join(workspace, "flows", name);
				const steps = commands(read(path));
				assert.equal(mapping(steps[0]?.launchApp).clearState, true);
				checkPrerequisites(
					steps,
					path === settingsPath ? [aboutWalk, appearanceWalk] : [],
				);
				assert.equal(
					resolve(dirname(path), String(steps[1]?.runFlow)),
					join(workspace, helperPath),
				);
			}
		},
	],
	[
		"the tag flow keeps the shipped interactions and selector contract",
		() => {
			const path = join(workspace, "tags/session-tags.yaml");
			const documents = read(path);
			documents.forEach(checkIdentifiers);
			documents.forEach(checkTextSelectors);
			const steps = commands(documents);
			assert.equal(mapping(steps[0]?.launchApp).clearState, true);
			checkPrerequisites(steps);
			assert.equal(
				resolve(dirname(path), String(steps[1]?.runFlow)),
				join(workspace, helperPath),
			);
			// The flow must still drive the list line, the sheet route, select/
			// unselect, the relay cap refusal and both halves of Remove all.
			for (const id of [
				"session-tags-line-${TAG_SESSION_ID}",
				"session-tags-action",
				"session-tags-sheet",
				"session-tags-option-${TAG_CAP_EIGHT}",
				"session-tags-option-${TAG_CAP_NINE}",
				"session-tags-refusal",
				"session-tags-remove-all",
				"session-tags-remove-all-dialog",
			]) {
				assert(
					steps.some(
						(step) =>
							step.assertVisible !== undefined &&
							mapping(step.assertVisible).id === id,
					),
					`tag flow must assert ${id}`,
				);
			}
			const refusalAt = steps.findIndex(
				(step) =>
					step.assertVisible !== undefined &&
					mapping(step.assertVisible).id === "session-tags-refusal",
			);
			assert(refusalAt >= 0, "tag flow must assert the refusal marker");
			assert(
				steps.some(
					(step) =>
						step.assertVisible !== undefined &&
						mapping(step.assertVisible).text ===
							"That didn't save\\. At most 8 distinct tags are allowed",
				),
				"tag flow must assert the rendered refusal sentence",
			);
			const revertedAt = steps.findIndex(
				(step, index) =>
					index > refusalAt &&
					step.assertVisible !== undefined &&
					mapping(step.assertVisible).id ===
						"session-tags-option-${TAG_CAP_NINE}" &&
					mapping(step.assertVisible).checked === false,
			);
			assert(
				revertedAt > refusalAt,
				"tag flow must assert the 422 revert on the optimistic ninth option",
			);
			assert(
				steps.some(
					(step) =>
						step.assertVisible !== undefined &&
						mapping(step.assertVisible).text === "\\+6",
				),
				"tag flow must assert the escaped +6 remainder cue",
			);
		},
	],
	[
		"shared helper is not a standalone workspace flow",
		() => checkSelectedFlows(read(join(workspace, "config.yaml"))),
	],
	[
		"shared helper probes the real relay before saving and connecting",
		() => checkHelper(commands(read(join(workspace, helperPath)))),
	],
	[
		"helper selectors obey the same a11y contract as standalone flows",
		() => read(join(workspace, helperPath)).forEach(checkIdentifiers),
	],
	[
		"F3 checks the saved route, rendered status, and authenticated conversation after restart",
		() => {
			const steps = commands(
				read(join(workspace, "flows/02-tunnel-pick.yaml")),
			);
			assert(steps.some((step) => "stopApp" in step));
			const restart = steps.findIndex(
				(step) =>
					step.launchApp !== undefined &&
					mapping(step.launchApp).clearState === false,
			);
			assert(restart > 1);
			const restored = steps.slice(restart + 1);
			assert(restored.some((step) => visible(step, "home-screen")));
			assert(
				restored.some(
					(step) => step.assertVisible === "Connected directly to ${RELAY_URL}",
				),
			);
			for (const text of ["^Connected$", "Hello from the mock provider!"]) {
				assert(
					restored.some(
						(step) =>
							step.extendedWaitUntil !== undefined &&
							mapping(mapping(step.extendedWaitUntil).visible).text === text,
					),
				);
			}
			assert(
				restored.some((step) => visible(step, "session-row-${SESSION_ID}")),
			);
			assert(!steps.flatMap(identifiers).includes("computers-screen"));
		},
	],
	[
		"negative controls reject missing prerequisites, standalone helpers, and unknown ids",
		() => {
			assert.throws(
				() =>
					checkPrerequisites([
						{ launchApp: { clearState: true } },
						{ assertVisible: { id: "home-screen" } },
					]),
				/require the public connection prelude/,
			);
			assert.throws(
				() =>
					checkPrerequisites(
						[{ launchApp: { clearState: true } }, { runFlow: aboutWalk }],
						[aboutWalk],
					),
				connectedHelperError,
			);
			assert.throws(
				() => checkSelectedFlows([{ flows: ["**/*.yaml"] }]),
				/standalone/,
			);
			assert.throws(
				() => checkIdentifiers({ id: "not-a-real-control" }),
				/unknown selector/,
			);
			assert.throws(
				() => parseFlow("flows: [inline, yaml]"),
				/unsupported YAML scalar/,
			);
		},
	],
	[
		"the emulator uninstalls the app before the hard-failing install, so a cached AVD cannot block it",
		() => {
			const workflow = readFileSync(
				join(root, ".github/workflows/e2e.yml"),
				"utf8",
			);
			checkEmulatorInstall(workflow);
		},
	],
	[
		"the emulator readiness gate precedes the install, follows it as a warm-up, and gates the one re-run",
		() => {
			const workflow = readFileSync(
				join(root, ".github/workflows/e2e.yml"),
				"utf8",
			);
			checkEmulatorGate(workflow);
			// Negative controls: each removal must be named, not tolerated.
			const gateLine = "            sh scripts/ci/await-emulator-ready.sh\n";
			const warmLine =
				'            EMULATOR_STABLE_PROBES=1 sh scripts/ci/await-emulator-ready.sh "$APP_ID"\n';
			assert(workflow.includes(gateLine) && workflow.includes(warmLine));
			assert.throws(
				() => checkEmulatorGate(workflow.replace(gateLine, "")),
				/first script line/,
			);
			assert.throws(
				() => checkEmulatorGate(workflow.replace(warmLine, "")),
				/warm the app/,
			);
			for (const guard of [
				"sh scripts/ci/await-emulator-ready.sh && ",
				'adb shell am force-stop "$APP_ID" && ',
				'curl -fsS -X POST "$MOCK_RELAY_URL/__mock/reset" && ',
			]) {
				assert(workflow.includes(guard));
				assert.throws(
					() => checkEmulatorGate(workflow.replace(guard, "")),
					/re-run must be gated/,
				);
			}
		},
	],
	[
		"Android Play modes run their exact flow sets once while full keeps its retry and captures",
		() => {
			const workflow = readFileSync(
				join(root, ".github/workflows/e2e.yml"),
				"utf8",
			);
			const settings = "e2e/maestro/flows/07-settings-theme-scale.yaml";
			const targets = {
				settings: [settings],
				sample: ["e2e/maestro/play-readiness/offline-sample.yaml"],
				readiness: [
					"e2e/maestro/flows/02-tunnel-pick.yaml",
					settings,
					"e2e/maestro/flows/11-notification-return.yaml",
					"e2e/maestro/play-readiness/privacy-policy.yaml",
				],
				full: ["--config", "e2e/maestro/config.yaml", "e2e/maestro"],
			};
			// The emulator action shells out per line and stops on the first failure.
			// Exercise those exact lines with no external commands on PATH.
			const stubs = `
sh() { :; }
adb() { if [ "$2" = wm ]; then printf '%s\n' "$*"; fi; }
cat() { if [ "$ANDROID_PLAY_SAMPLE" = true ]; then echo "unexpected credential read" >&2; fi; printf synthetic-password; }
curl() { echo reset; }
bash() { printf '%s\\n' "$1"; }
maestro() {
  if [ "$ANDROID_PLAY_SAMPLE" = true ]; then
    [ "$1 $2 $3 $4 $5" = "test -e APP_ID=$APP_ID --test-output-dir $RUNNER_TEMP/maestro-screenshots" ] || return 1
  fi
  while [ "$#" -gt 0 ] && [ "$1" != --test-output-dir ]; do shift; done
  shift 2 || return 1
  printf maestro; printf ' <%s>' "$@"; printf '\\n'
  rc=$MAESTRO_RC; MAESTRO_RC=0; return "$rc"
}
`;
			const check = (
				source: string,
				mode: keyof typeof targets,
				firstFails: boolean,
			) => {
				const trace: string[] = [];
				let status = 0;
				for (const line of emulatorScriptLines(source)) {
					const result = spawnSync("/bin/sh", ["-c", stubs + line], {
						encoding: "utf8",
						env: {
							NODE_ENV: "test",
							PATH: "/dev/null",
							ANDROID_PLAY_SETTINGS: String(mode === "settings"),
							ANDROID_PLAY_SAMPLE: String(mode === "sample"),
							ANDROID_PLAY_READINESS: String(mode === "readiness"),
							MAESTRO_RC: firstFails ? "23" : "0",
							APP_ID: "com.example.probe",
							RELAY_URL_FOR_DEVICE: "http://10.0.2.2:9999",
							MOCK_RELAY_URL: "http://127.0.0.1:9999",
							RUNNER_TEMP: "/runner-temp",
						},
					});
					assert.ifError(result.error);
					assert.notEqual(result.status, null);
					assert.equal(result.stderr, "");
					trace.push(...result.stdout.trimEnd().split("\n").filter(Boolean));
					if (result.status) {
						status = result.status;
						break;
					}
				}
				const full = mode === "full";
				assert.equal(
					status === 0,
					!firstFails || full,
					`${mode}: wrong failure status`,
				);
				const call = `maestro ${targets[mode].map((arg) => `<${arg}>`).join(" ")}`;
				assert.deepEqual(
					trace.map((row) => (row.startsWith("::warning ") ? "retry" : row)),
					[
						...(mode === "sample"
							? [
									"shell wm size 640x1280",
									"shell wm density 320",
									"shell wm size",
									"shell wm density",
								]
							: []),
						call,
						...(full && firstFails ? ["retry", "reset", call] : []),
						...(full
							? [
									"scripts/ci/run-maestro-tags.sh",
									"scripts/ci/rail-android-capture.sh",
								]
							: []),
					],
					`${mode}: wrong flow selection or follow-up`,
				);
			};
			for (const mode of ["settings", "readiness", "sample", "full"] as const)
				for (const firstFails of [false, true])
					check(workflow, mode, firstFails);
			const flowLine = emulatorScriptLines(workflow).find((line) =>
				line.includes("run_flows()"),
			);
			assert(flowLine);
			const extra = workflow.replace(
				`then set -- ${settings};`,
				`then set -- ${settings} ${targets.readiness[0]};`,
			);
			const swallowed = workflow.replace(flowLine, `${flowLine} || true`);
			assert.notEqual(extra, workflow);
			assert.throws(() => check(extra, "settings", false), playSelectionError);
			assert.throws(() => check(swallowed, "settings", true), playStatusError);
			assert.throws(() => check(swallowed, "sample", true), playStatusError);
			assert.throws(
				() =>
					check(
						workflow.replace(
							"then maestro test -e APP_ID=",
							"then maestro test -e RELAY_URL=unexpected -e APP_ID=",
						),
						"sample",
						false,
					),
				playStatusError,
			);
		},
	],
	[
		"full-mode Maestro shards partition every flow file once each and isolate tags + rail",
		() => {
			const workflow = readFileSync(
				join(root, ".github/workflows/e2e.yml"),
				"utf8",
			);
			const stubs = `
sh() { :; }
adb() { :; }
cat() { printf synthetic-password; }
curl() { echo reset; }
bash() { printf '%s\\n' "$1"; }
maestro() {
  while [ "$#" -gt 0 ] && [ "$1" != --test-output-dir ]; do shift; done
  shift 2 || return 1
  printf maestro; printf ' <%s>' "$@"; printf '\\n'
  rc=$MAESTRO_RC; MAESTRO_RC=0; return "$rc"
}
`;
			const runShard = (shard: string, firstFails: boolean) => {
				const trace: string[] = [];
				let status = 0;
				for (const line of emulatorScriptLines(workflow)) {
					const result = spawnSync("/bin/sh", ["-c", stubs + line], {
						encoding: "utf8",
						env: {
							NODE_ENV: "test",
							PATH: "/dev/null",
							MAESTRO_SHARD: shard,
							ANDROID_PLAY_SETTINGS: "false",
							ANDROID_PLAY_SAMPLE: "false",
							ANDROID_PLAY_READINESS: "false",
							MAESTRO_RC: firstFails ? "23" : "0",
							APP_ID: "com.example.probe",
							RELAY_URL_FOR_DEVICE: "http://10.0.2.2:9999",
							MOCK_RELAY_URL: "http://127.0.0.1:9999",
							RUNNER_TEMP: "/runner-temp",
						},
					});
					assert.ifError(result.error);
					assert.equal(result.stderr, "");
					trace.push(...result.stdout.trimEnd().split("\n").filter(Boolean));
					if (result.status) {
						status = result.status;
						break;
					}
				}
				return {
					status,
					trace: trace.map((row) =>
						row.startsWith("::warning ") ? "retry" : row,
					),
				};
			};
			const flowsA = runShard("flows-a", false);
			const flowsB = runShard("flows-b", false);
			const tagsRail = runShard("tags-rail", false);
			assert.equal(flowsA.status, 0);
			assert.equal(flowsB.status, 0);
			assert.equal(tagsRail.status, 0);
			assert.equal(flowsA.trace.length, 1);
			assert.equal(flowsB.trace.length, 1);
			assert.deepEqual(tagsRail.trace, [
				"scripts/ci/run-maestro-tags.sh",
				"scripts/ci/rail-android-capture.sh",
			]);
			const extractFlows = (line: string) =>
				[...line.matchAll(/<([^>]+)>/g)].map((m) => m[1] ?? "");
			const shardFlows = [
				...extractFlows(flowsA.trace[0] ?? ""),
				...extractFlows(flowsB.trace[0] ?? ""),
			];
			const diskFlows = readdirSync(join(workspace, "flows"))
				.filter((f) => f.endsWith(".yaml"))
				.sort()
				.map((f) => `e2e/maestro/flows/${f}`);
			assert.deepEqual(
				[...shardFlows].sort(),
				diskFlows,
				"flows-a and flows-b must partition every flow in e2e/maestro/flows exactly once",
			);
			assert.equal(
				new Set(shardFlows).size,
				shardFlows.length,
				"no flow may be duplicated across shards",
			);
			// Verify retry still fires on flake for flow shards.
			const retryA = runShard("flows-a", true);
			assert.equal(retryA.status, 0);
			assert.deepEqual(retryA.trace, [
				flowsA.trace[0],
				"retry",
				"reset",
				flowsA.trace[0],
			]);
		},
	],
	[
		"emulator install guard rejects uninstall after install, another id, silenced or tolerated forms",
		() => {
			const workflow = readFileSync(
				join(root, ".github/workflows/e2e.yml"),
				"utf8",
			);
			const install =
				"            adb install -r android/app/build/outputs/apk/release/app-release.apk\n";
			const uninstall =
				'            adb uninstall "$APP_ID" || echo "no earlier $APP_ID on this AVD to remove"\n';
			assert(
				workflow.includes(uninstall + install),
				"the repaired pair exists",
			);
			const swap = (replacement: string) =>
				workflow.replace(uninstall + install, replacement);
			const variants: [string, string, RegExp][] = [
				["no uninstall", install, /must be the line before/],
				[
					"uninstall after install",
					install + uninstall,
					/must be the line before/,
				],
				[
					"another id",
					uninstall.replace("$APP_ID", "com.radient.localoperator.mobile") +
						install,
					/must be the line before/,
				],
				[
					"silenced",
					uninstall.replace("|| echo", ">/dev/null 2>&1 || echo") + install,
					/must be the line before/,
				],
				[
					"comment only",
					"            # " + uninstall.trim() + "\n" + install,
					/must be the line before/,
				],
				[
					"tolerated install",
					uninstall + install.replace(/\n$/, " || true\n"),
					/hard failure|unexpected install shape/,
				],
				[
					"downgrade flag",
					uninstall + install.replace("-r ", "-r -d "),
					/hard failure|unexpected install shape/,
				],
			];
			for (const [name, replacement, expected] of variants)
				assert.throws(
					() => checkEmulatorInstall(swap(replacement)),
					expected,
					name,
				);
		},
	],
	[
		"emulator install guard accepts one consistent -s <serial> and rejects every unguarded install",
		() => {
			const workflow = readFileSync(
				join(root, ".github/workflows/e2e.yml"),
				"utf8",
			);
			const pad = "            ";
			const apk = "android/app/build/outputs/apk/release/app-release.apk";
			const msg = '"no earlier $APP_ID on this AVD to remove"';
			const install = (target = "") => `${pad}adb ${target}install -r ${apk}\n`;
			const uninstall = (target = "", id = '"$APP_ID"') =>
				`${pad}adb ${target}uninstall ${id} || echo ${msg}\n`;
			const current = uninstall() + install();
			assert(workflow.includes(current), "the repaired pair exists");
			const swap = (replacement: string) =>
				workflow.replace(current, replacement);
			// A serial pins both commands to one device, so it is allowed — but only the
			// SAME serial on both lines: uninstalling on one device and installing on
			// another would leave the cached signer in place and the failure intact.
			checkEmulatorInstall(
				swap(uninstall("-s emulator-5554 ") + install("-s emulator-5554 ")),
			);
			const variants: [string, string, RegExp][] = [
				[
					"serial on install only",
					uninstall() + install("-s emulator-5554 "),
					/same device/,
				],
				[
					"serial on uninstall only",
					uninstall("-s emulator-5554 ") + install(),
					/same device/,
				],
				[
					"different serials",
					uninstall("-s emulator-5554 ") + install("-s emulator-5556 "),
					/same device/,
				],
				[
					"serial uninstall of another id",
					uninstall("-s emulator-5554 ", "com.radient.localoperator.mobile") +
						install("-s emulator-5554 "),
					/must be the line before/,
				],
				[
					"serial install with no uninstall",
					install("-s emulator-5554 "),
					/must be the line before/,
				],
				[
					"serial install tolerated",
					uninstall("-s emulator-5554 ") +
						install("-s emulator-5554 ").replace(/\n$/, " || true\n"),
					/hard failure/,
				],
				[
					"a second, unguarded -s install beside the guarded pair",
					current + install("-s emulator-5554 "),
					/exactly one `adb install`/,
				],
				[
					"a second, unguarded -e install beside the guarded pair",
					current + install("-e "),
					/exactly one `adb install`/,
				],
			];
			for (const [name, replacement, expected] of variants)
				assert.throws(
					() => checkEmulatorInstall(swap(replacement)),
					expected,
					name,
				);
		},
	],
	[
		"the keyboard-drag flow continues a live session and walks cancel, dismiss, raise",
		() => {
			const documents = read(
				join(workspace, "keyboard-drag/keyboard-drag.yaml"),
			);
			const steps = commands(documents);
			// A continuation, like rail-paint/fling.yaml: a relaunch would destroy
			// the open session and the keyboard the drag needs.
			assert(
				steps.every((step) => step.launchApp === undefined),
				"the drag flow must not relaunch the app",
			);
			documents.forEach(checkIdentifiers);
			const swipes = steps.flatMap((step) =>
				step.swipe === undefined ? [] : [mapping(step.swipe)],
			);
			assert.equal(swipes.length, 2, "one cancel drag and one dismiss drag");
			for (const swipe of swipes) {
				// 130 ms is the rail's fling; a per-frame measurement needs a drag
				// slow enough to be recorded at 60 fps.
				assert(
					Number(swipe.duration) >= 1000,
					"a keyboard drag must be slow enough to measure frame by frame",
				);
				assert.equal(swipe.start, "50%, 35%", "from the transcript");
			}
			// Down into the keyboard: the cancel stops short of the bottom edge,
			// the dismiss goes past it.
			const ends = swipes.map((swipe) =>
				Number.parseInt(String(swipe.end).split(",")[1] ?? "", 10),
			);
			assert(
				(ends[0] ?? 0) < (ends[1] ?? 0),
				"the cancel drag must end above the dismiss drag",
			);
			assert.deepEqual(
				steps.flatMap((step) =>
					step.takeScreenshot === undefined ? [] : [step.takeScreenshot],
				),
				[
					"kd-01-keyboard-up",
					"kd-02-after-cancel",
					"kd-03-after-dismiss",
					"kd-04-keyboard-up-again",
				],
			);
			// Discriminating: a relaunch added to the flow must fail the check.
			assert.throws(
				() =>
					assert(
						[...steps, { launchApp: null }].every(
							(step) => step.launchApp === undefined,
						),
						"the drag flow must not relaunch the app",
					),
				/must not relaunch/,
			);
		},
	],
	[
		"the chrome-proof gesture flows are templates: every swipe percentage is a documented placeholder or the fixed 96 % end, and nothing else interpolates",
		() => {
			/* Maestro 2.11 `.toInt()`s a relative swipe's coordinates when it READS
			 * the flow, so the hierarchy-derived percentages cannot be `${...}`
			 * variables: the chrome-ios-proof driver renders these `__NAME__`
			 * placeholders into the run root (`renderFlow`) and runs the result.
			 * Run as is, a template fails loudly in Maestro, and the driver's
			 * render fails on any placeholder left over. This check pins what the
			 * placeholders may be, so a new one is a deliberate edit here and in
			 * `gestureFlowValues`, not a silent exemption. */
			const geometry: GestureGeometry = {
				screenWidth: 402,
				screenHeight: 874,
				composerTop: 250,
				composerSource: "composer-shell-ring",
				keyboardTop: 538,
				dragStartPct: 24,
				prepareEndPct: 57,
				shortpullEndPct: 34,
				marginPt: 40,
			};
			const swipeCoordinate = /^50%, (?:(\d{1,3})|__([A-Z_]+)__)%$/;
			for (const file of [
				KEYBOARD_READY_FLOW,
				...DRAG_FLOWS.map((flow) => flow.file),
			]) {
				const path = join(workspace, "chrome-proof", file);
				const documents = read(path);
				const steps = commands(documents);
				documents.forEach(checkIdentifiers);
				assert(
					steps.every((step) => step.launchApp === undefined),
					`${file} must not relaunch the app`,
				);
				const used = new Set<string>();
				const visit = (value: Value): void => {
					if (Array.isArray(value)) {
						value.forEach(visit);
						return;
					}
					if (value === null || typeof value !== "object") return;
					for (const [key, child] of Object.entries(value)) {
						if (key === "start" || key === "end") {
							const match = swipeCoordinate.exec(String(child));
							assert(match, `${file}: unsupported swipe ${key}: ${child}`);
							if (match[2]) used.add(match[2]);
							else assert.equal(match[1], "96", `${file}: fixed end`);
						} else visit(child);
					}
				};
				documents.forEach(visit);
				assert(used.size > 0, `${file} must start from a placeholder`);
				assert.deepEqual(
					[...used].sort(),
					Object.keys(gestureFlowValues(file, geometry)).sort(),
					`${file}: placeholders the driver does not supply`,
				);
				assert(
					!/\$\{(?!APP_ID\})/.test(readFileSync(path, "utf8")),
					`${file}: only APP_ID may be interpolated by Maestro`,
				);
			}
			// Discriminating: a placeholder the driver does not supply must fail.
			assert.throws(
				() => gestureFlowValues("session-keyboard-unknown.yaml", geometry),
				/no gesture placeholders/,
			);
		},
	],
];

if (import.meta.main) {
	for (const [name, run] of maestroChecks) test(name, run);
}

/** Maestro owns takeScreenshot's output directory. Keep names portable: a
 * sibling frames path passed in a variable failed run41607150142 before the
 * sheet opened. Check parsed commands, including nested helper flows. */
export function checkScreenshotNames(value: Value): void {
	if (Array.isArray(value)) {
		for (const item of value) checkScreenshotNames(item);
		return;
	}
	if (value === null || typeof value !== "object") return;
	for (const [key, item] of Object.entries(value)) {
		if (key === "takeScreenshot") {
			assert(
				typeof item === "string" &&
					item.length > 0 &&
					!item.includes("/") &&
					!item.includes("$") &&
					!item.includes("{") &&
					!item.startsWith("~"),
				"takeScreenshot requires a bare literal name",
			);
		} else checkScreenshotNames(item);
	}
}
test("screenshot names reject the sibling-path failure before native dispatch", () => {
	for (const bad of [
		"/frames/projects-list",
		"${SHOT_DIR}/projects-list",
		"a/b",
		"$NAME",
		"{name}",
		"~/projects-list",
	])
		assert.throws(
			() => checkScreenshotNames([{ takeScreenshot: bad }]),
			/bare literal/,
		);
	checkScreenshotNames([{ takeScreenshot: "projects-list" }]);
	const visit = (dir: string) => {
		for (const row of readdirSync(dir, { withFileTypes: true })) {
			const path = join(dir, row.name);
			if (row.isDirectory()) visit(path);
			else if (row.name.endsWith(".yaml"))
				checkScreenshotNames(parseFlow(readFileSync(path, "utf8")));
		}
	};
	visit(workspace);
});

test("project-create flows declare the complete frozen inventory including English", () => {
	const names = (file: string): string[] => {
		const result: string[] = [];
		const visit = (value: Value): void => {
			if (Array.isArray(value)) {
				value.forEach(visit);
				return;
			}
			if (!value || typeof value !== "object") return;
			for (const [key, item] of Object.entries(value)) {
				if (key === "takeScreenshot") result.push(String(item));
				else if (key === "runFlow" && typeof item === "string")
					result.push(...names(item));
				else visit(item);
			}
		};
		visit(
			parseFlow(
				readFileSync(join(workspace, "projects-create-proof", file), "utf8"),
			),
		);
		return result;
	};
	for (const file of ["urdu-sheet.yaml", "english-control.yaml"]) {
		const actual = names(file);
		const expected =
			file === "urdu-sheet.yaml"
				? [
						"projects-list",
						"sheet-first",
						"sheet-settled",
						"sheet-archived",
						"sheet-lower",
					]
				: ["projects-list", "sheet-settled"];
		assert.deepEqual(actual, expected);
		assert.throws(() => assert.deepEqual(actual.slice(1), expected));
	}
});
