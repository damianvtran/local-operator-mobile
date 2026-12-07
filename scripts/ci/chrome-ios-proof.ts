#!/usr/bin/env node
/**
 * Targeted NATIVE iOS proof for the 2026-11-04 chrome pass (decision record
 * `mobile-design-direction` §7): the composer's concentric geometry, the session
 * header, the above-composer chips and the conversations-first sidebar, on the
 * record's device classes, in Local Operator Dark and Light, with Liquid Glass
 * on iOS 26 and the solid fallback (iOS 18 where the runner has it, and Reduce
 * Transparency on iOS 26 everywhere).
 *
 *     node scripts/ci/chrome-ios-proof.ts   (hosted macOS only; see e2e.yml)
 *
 * WHY THIS EXISTS. The development host has no simulator (AGENTS.md "Build host
 * assumptions"), and the web export renders `expo-glass-effect`'s plain-View
 * fallback, so neither the glass material nor the real safe-area/corner
 * geometry of a device can be seen anywhere but here.
 *
 * CONSTRAINTS THAT SHAPE THE CODE — the same ones `projects-create-ios-proof.ts`
 * holds, and this file follows its patterns rather than inventing new ones:
 *  - It never builds. The workflow downloads the `ios-simulator` artifact the
 *    PR's own iOS run built, verified by digest; the token is used by that
 *    download step alone and this process runs with an allowlisted environment.
 *  - The relay is the mock (`createRelay`), reached through a unique `.local`
 *    Bonjour name because the app's ATS admits local networking, not 127/8.
 *    The password is a run-only random value, redacted from every log.
 *  - Every simulator is CREATED fresh and owned, every operation has a deadline
 *    in its own process group, and everything owned is reaped in `finally`.
 *  - Frames, hierarchy dumps (for the geometry numbers) and a receipt survive a
 *    failure. Assertions prove elements are present; the reviewer measures and
 *    views the PNGs.
 *
 * A pass is iOS SIMULATOR evidence. It says nothing about a physical device's
 * display corner (simulator screenshots are rectangular), Android, or glass
 * contrast over real content beyond what these frames show.
 */
import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createRelay } from "../../tools/mock-relay/relay.ts";
import {
	COMPOSER_CONNECTION_LANE,
	COMPOSER_PICKER_LANE,
	collectChromeFrames,
	DRAG_FLOWS,
	type DragVerdict,
	dragVerdict,
	type GestureGeometry,
	gestureFlowValues,
	gestureGeometry,
	KEYBOARD_READY_FLOW,
	keyboardRestored,
	pairVerdict,
	parseHierarchy,
	pngSize,
	renderFlow,
	selectLanes,
	sendAboveKeyboard,
	shortpullPair,
	shortpullVerdict,
} from "./chrome-ios-proof-contract.ts";
import {
	admittedSend,
	composerFrame,
	connectionMilestone,
	connectionTestFlow,
	heldStart,
	monitorPickerStart,
	observeConnection,
	PENDING_FILE,
	PENDING_TRIGGER,
	PICKER_ADHOC_ARTIFACT,
	PICKER_DRAFT,
	PICKER_QUERY,
	padPickerRoster,
	parsePickerTrace,
	pickerConnection,
	pickerControl,
	pickerRestoredList,
	pickerSurface,
	remainingPickerStart,
	requestPendingGeometry,
	requireConnectionArtifact,
	requirePickerArtifact,
	TRACE_ARG,
	TRACE_FILE,
} from "./composer-picker-proof-contract.ts";
import type { Provenance } from "./native-artifact-provenance.ts";
import {
	nativeConnectionPrerequisiteFailed,
	probeNativeRelay,
} from "./native-relay-preflight.ts";
import {
	APPEARANCE_CAP_SECONDS,
	appearanceArgs,
	appearanceTimingLine,
	type SimctlAppearance,
} from "./simctl-appearance.ts";

const env = process.env;
const need = (name: string): string => {
	const value = env[name];
	if (!value) throw new Error(`missing ${name}`);
	return value;
};
const RUNNER_TEMP = need("RUNNER_TEMP");
const ROOT = join(RUNNER_TEMP, "chrome-ios-proof");
const ZIP = need("PROOF_ARTIFACT_ZIP");
/* The BEFORE build (main's own `ios-simulator` artifact), optional: present,
 * the lanes marked `before` run the same flows on it first, so each changed
 * screen has a before/after pair from one runner and one simulator image. */
const BASE_ZIP = env.PROOF_BASE_ARTIFACT_ZIP ?? "";
const PASSWORD_FILE = need("PROOF_PASSWORD_FILE");
const BUDGET_SECONDS = 90 * 60;
const started = Date.now();

if (
	env.GITHUB_ACTIONS !== "true" ||
	env.RUNNER_OS !== "macOS" ||
	env.RUNNER_ENVIRONMENT !== "github-hosted" ||
	env.GITHUB_EVENT_NAME !== "workflow_dispatch" ||
	env.PROOF_MODE !== "chrome-ios-proof"
)
	throw new Error("this proof runs only on a hosted macOS manual dispatch");

const password = readFileSync(PASSWORD_FILE, "utf8").trim();
if (password.length < 24) throw new Error("run-only password file is empty");

// Allowlisted child environment: no GH_TOKEN/GITHUB_TOKEN, no inherited HOME.
const childEnv: NodeJS.ProcessEnv = {
	NODE_ENV: "production",
	PATH: env.PATH,
	DEVELOPER_DIR: env.DEVELOPER_DIR,
	JAVA_HOME: env.JAVA_HOME,
	LANG: env.LANG ?? "en_US.UTF-8",
	HOME: join(ROOT, "home"),
	TMPDIR: join(ROOT, "tmp"),
};
for (const dir of ["home", "tmp", "frames", "hierarchies", "commands", "flows"])
	mkdirSync(join(ROOT, dir), { recursive: true, mode: 0o700 });

type Record_ = {
	name: string;
	rc: number | null;
	elapsedMs: number;
	deadlineExceeded?: boolean;
	capSeconds: number;
};
const records: Record_[] = [];
const groups = new Set<ChildProcess>();
/* What chrome-ios-provenance validated: intended (the dispatch inputs) vs actual
 * (the build run's and artifact's GitHub metadata). Required, and re-checked
 * against this job's own inputs, so a receipt can never again carry only the
 * workflow head (`sourceSha`) while the installed build came from elsewhere —
 * run 42789156345's receipt said b67f4f54 and installed 91a3cbca's build 348. */
const provenance = parseProvenance(env.PROOF_PROVENANCE ?? "");
function parseProvenance(raw: string): Provenance[] {
	if (!raw)
		throw new Error("missing PROOF_PROVENANCE from chrome-ios-provenance");
	const parsed = JSON.parse(raw) as Provenance[];
	const after = parsed.find((p) => p.role === "after");
	const before = parsed.find((p) => p.role === "before");
	if (
		!after ||
		after.intended.runId !== env.PROOF_NATIVE_RUN_ID ||
		after.intended.artifactName !== env.PROOF_NATIVE_ARTIFACT_NAME ||
		after.intended.sha256 !== env.PROOF_NATIVE_ARTIFACT_SHA256
	)
		throw new Error(
			"validated provenance does not describe this job's after artifact",
		);
	if (Boolean(before) !== Boolean(BASE_ZIP))
		throw new Error(
			"before artifact present without validated provenance (or vice versa)",
		);
	if (before && before.intended.sha256 !== env.PROOF_BASE_ARTIFACT_SHA256)
		throw new Error(
			"validated provenance does not describe this job's before artifact",
		);
	return parsed;
}
const receipt: Record<string, unknown> = {
	mode: "chrome-ios-proof",
	// The WORKFLOW head this proof ran on — not the build's source; that is
	// `provenance[].actual.compiled`.
	sourceSha: env.GITHUB_SHA,
	provenance,
	runId: env.GITHUB_RUN_ID,
	artifact: {
		runId: env.PROOF_NATIVE_RUN_ID,
		name: env.PROOF_NATIVE_ARTIFACT_NAME,
		expectedSha256: env.PROOF_NATIVE_ARTIFACT_SHA256,
	},
	scope:
		"native iOS SIMULATOR frames for the chrome pass; no physical device, not full E2E",
	lanes: [] as unknown[],
	steps: [] as string[],
};
const note = (line: string) => {
	(receipt.steps as string[]).push(line);
	console.log(line);
};
const redact = (text: string) =>
	text.replaceAll(password, "<run-only-redacted>");
const save = () => {
	writeFileSync(join(ROOT, "receipt.json"), JSON.stringify(receipt, null, 2));
	writeFileSync(join(ROOT, "commands.json"), JSON.stringify(records, null, 2));
};

function signalGroup(child: ChildProcess, signal: NodeJS.Signals) {
	if (!child.pid) return;
	try {
		process.kill(-child.pid, signal);
	} catch {
		/* group already gone */
	}
}
async function stop(child: ChildProcess) {
	signalGroup(child, "SIGTERM");
	await new Promise<void>((done) => {
		const t = setTimeout(done, 1500);
		child.once("close", () => {
			clearTimeout(t);
			done();
		});
	});
	signalGroup(child, "SIGKILL");
	groups.delete(child);
}

/** `lane/build` names a nested frame dir; logs and hierarchies are flat files. */
const flat = (name: string) => name.replaceAll("/", "--");

let sequence = 0;
type Launched = {
	child: ChildProcess;
	result: Promise<{ code: number | null; output: string; timedOut: boolean }>;
};
/** Spawn in its own process group under a kill timer; resolves on close. The
 *  one place a bounded child is created, so `run` and the sampler share it. */
function launch(command: string, args: string[], capSeconds: number): Launched {
	const child = spawn(command, args, {
		env: childEnv,
		detached: true,
		stdio: ["ignore", "pipe", "pipe"],
	});
	groups.add(child);
	let output = "";
	child.stdout?.on("data", (c: Buffer) => {
		output += c.toString("utf8");
	});
	child.stderr?.on("data", (c: Buffer) => {
		output += c.toString("utf8");
	});
	let timedOut = false;
	const timer = setTimeout(() => {
		timedOut = true;
		signalGroup(child, "SIGKILL");
	}, capSeconds * 1000);
	const result = new Promise<{
		code: number | null;
		output: string;
		timedOut: boolean;
	}>((resolve) => {
		child.once("close", (code) => {
			clearTimeout(timer);
			resolve({ code, output, timedOut });
		});
	});
	return { child, result };
}

/** One bounded operation in its own process group (see the module comment),
 *  started now; `done` settles with its output (or throws) once it has been
 *  reaped, logged and recorded. */
function begin(
	name: string,
	command: string,
	args: string[],
	capSeconds: number,
	cleanup = false,
): { child: ChildProcess; done: Promise<string> } {
	const remaining = BUDGET_SECONDS - (Date.now() - started) / 1000;
	if (!cleanup && remaining <= 0) throw new Error("overall budget exhausted");
	const cap = cleanup ? capSeconds : Math.min(capSeconds, remaining);
	const t0 = Date.now();
	const { child, result } = launch(command, args, cap);
	const log = join(ROOT, "commands", `${++sequence}-${flat(name)}.log`);
	const done = (async () => {
		const { code, output, timedOut } = await result;
		await stop(child);
		writeFileSync(log, redact(output));
		records.push({
			name,
			rc: code,
			elapsedMs: Date.now() - t0,
			...(timedOut ? { deadlineExceeded: true } : {}),
			capSeconds: cap,
		});
		save();
		if (timedOut) throw new Error(`deadline exceeded (${name}, cap=${cap}s)`);
		if (code !== 0)
			throw new Error(
				`${name} failed rc=${code}: ${redact(output).trim().split("\n").at(-1)?.slice(0, 300)}`,
			);
		return output;
	})();
	return { child, done };
}
const run = (
	name: string,
	command: string,
	args: string[],
	capSeconds: number,
	cleanup = false,
): Promise<string> => {
	try {
		return begin(name, command, args, capSeconds, cleanup).done;
	} catch (error) {
		return Promise.reject(error);
	}
};

/** Switch the simulator's appearance under its own measured cap (see
 *  simctl-appearance.ts), logging the duration even when the call fails or is
 *  killed — that log line is the distribution the cap is tuned from. */
async function setAppearance(
	step: string,
	udid: string,
	theme: SimctlAppearance,
): Promise<void> {
	const t0 = Date.now();
	try {
		await run(
			step,
			"xcrun",
			appearanceArgs(udid, theme),
			APPEARANCE_CAP_SECONDS,
		);
	} finally {
		note(appearanceTimingLine(step, Date.now() - t0));
	}
}

type Slot = {
	origin: string;
	scenario: string;
	sessionId: string;
	mock: ReturnType<typeof createRelay>;
	shutdown: () => Promise<void>;
	publisher: ChildProcess;
};

/** A mock relay on a unique `.local` name — `projects-create-ios-proof.ts`'s
 *  mechanism, for the same ATS reason (run 41554295782). */
async function startRelay(scenario: string, trial?: string): Promise<Slot> {
	const nonce = randomBytes(6).toString("hex");
	const name = `ccp-${scenario.replace(/[^a-z]/g, "")}-${nonce}`.slice(0, 40);
	const host = `${name}.local`;
	const relay = createRelay({ scenario, password, quiet: true });
	if (trial) note(`relay ${trial}: ${JSON.stringify(padPickerRoster(relay))}`);
	// The historical run omitted the request ledger, so "Connected" followed
	// by an empty saved route could not be separated into auth vs transport.
	// The mock records only cookie presence, never its value.
	relay.state.journalAll = true;
	const handle = await relay.listen();
	const origin = `http://${host}:${handle.port}`;
	relay.state.allowedOrigins = [...(relay.state.allowedOrigins ?? []), origin];
	const publisher = spawn(
		"/usr/bin/dns-sd",
		[
			"-P",
			name,
			"_http._tcp",
			"local.",
			String(handle.port),
			host,
			"127.0.0.1",
		],
		{ env: childEnv, detached: true, stdio: ["ignore", "pipe", "pipe"] },
	);
	groups.add(publisher);
	// The scenario's own session id, read from the world rather than repeated
	// here, so a fixture change cannot leave the flow tapping a row that is gone.
	const sessionId = Object.keys(relay.state.world.projections ?? {})[0] ?? "";
	const slot: Slot = {
		origin,
		scenario,
		sessionId,
		mock: relay,
		publisher,
		shutdown: async () => {
			await relay.shutdown();
			// Connection-only publishes its smaller allowlisted ingress receipt.
			if (trial === COMPOSER_CONNECTION_LANE.id) return;
			writeFileSync(
				join(ROOT, `relay-${trial ?? scenario}-requests.json`),
				JSON.stringify(
					relay.state.recorded.map(
						({ method, path, status, cookie, origin, note }) => ({
							method,
							path,
							status,
							cookie,
							origin,
							note,
						}),
					),
					null,
					2,
				),
			);
		},
	};
	// Register ownership before DNS and auth can fail.
	relays.push(slot);
	let resolved = false;
	for (let i = 0; i < 30 && !resolved; i++) {
		try {
			const rows = await Promise.race([
				lookup(host, { all: true }),
				new Promise<never>((_, reject) =>
					setTimeout(() => reject(new Error("dns deadline")), 2000),
				),
			]);
			if (
				rows.length > 0 &&
				rows.every((r) => r.address === "127.0.0.1" || r.address === "::1")
			)
				resolved = true;
		} catch {
			await new Promise((r) => setTimeout(r, 250));
		}
	}
	if (!resolved) throw new Error(`owned ${host} did not resolve to loopback`);
	const unauth = await fetch(`${origin}/api/sessions`, {
		signal: AbortSignal.timeout(5000),
	});
	await unauth.arrayBuffer();
	if (unauth.status !== 401) throw new Error("relay auth boundary failed");
	const preflight = await probeNativeRelay(origin, password, sessionId);
	note(
		`relay ${trial ?? scenario} HOST preflight: ${JSON.stringify(preflight)}; native handoff not yet proven`,
	);
	return slot;
}

/** Verify a zip's digest, then extract it with the shared archive-safety
 *  helper (no links, no traversal). Refuses before any native work. */
async function extract(
	zip: string,
	expected: string | undefined,
	into: string,
): Promise<{ app: string; bundleId: string }> {
	const digest = (
		await run(`zip-digest-${into}`, "shasum", ["-a", "256", zip], 60)
	).split(" ")[0];
	if (!expected || digest !== expected)
		throw new Error(
			`${into}: artifact digest differs from the expected digest`,
		);
	const dest = join(ROOT, into);
	if (existsSync(dest)) throw new Error("extraction root must be new");
	return JSON.parse(
		await run(
			`safe-extract-${into}`,
			"python3",
			["scripts/ci/account-routing-artifact.py", "extract", zip, dest],
			180,
		),
	) as { app: string; bundleId: string };
}

const owned: string[] = [];
const laneFailures: string[] = [];
const relays: Slot[] = [];
let failure: string | undefined;
/** Set when PROOF_LANES narrowed the run; leads every verdict (see below). */
let narrowedTo: string | undefined;
const lead = (verdict: string) =>
	narrowedTo ? `NARROWED to ${narrowedTo}: ${verdict}` : verdict;

type Listing = {
	runtimes: { identifier: string; version: string; isAvailable: boolean }[];
	devicetypes: { identifier: string; name: string }[];
};

/** The newest available iOS runtime whose major version is `major`. */
function runtimeFor(listing: Listing, major: number): string | null {
	const rows = listing.runtimes
		.filter(
			(r) =>
				r.isAvailable &&
				r.identifier.includes(".iOS-") &&
				Number(r.version.split(".")[0]) === major,
		)
		.sort((a, b) =>
			b.version.localeCompare(a.version, undefined, { numeric: true }),
		);
	return rows[0]?.identifier ?? null;
}

async function shot(udid: string, lane: string, name: string, cap = 60) {
	await run(
		`shot-${lane}-${name}`,
		"xcrun",
		[
			"simctl",
			"io",
			udid,
			"screenshot",
			join(ROOT, "frames", lane, `${name}.png`),
		],
		cap,
	);
}

async function hierarchy(udid: string, lane: string, name: string) {
	const tree = await run(
		`hierarchy-${lane}-${name}`,
		"maestro",
		["--device", udid, "hierarchy"],
		120,
	);
	writeFileSync(
		join(ROOT, "hierarchies", `${flat(lane)}-${name}.json`),
		redact(tree),
	);
	return tree;
}

type DragSample = { n: number; elapsedMs: number; path: string };

/** Screenshots at ~`sampleMs` while `maestro` runs, until it closes. Each is a
 *  short child of its own and is reaped without `stop`'s 1.5 s wait, which would
 *  otherwise be the floor of the sampling interval. A failed or late screenshot
 *  is skipped, never retried: the verdict treats too few samples as
 *  inconclusive, so a thin run cannot read as a pass. */
async function sampleWhile(
	flowRun: { done: Promise<string> },
	udid: string,
	lane: string,
	file: string,
	sampleMs: number,
): Promise<DragSample[]> {
	const dir = join(ROOT, "frames", lane, "drag");
	mkdirSync(dir, { recursive: true });
	const stem = file.replace(".yaml", "");
	let finished = false;
	const settled = flowRun.done.then(
		() => null,
		(error: unknown) => error,
	);
	void settled.then(() => {
		finished = true;
	});
	const samples: DragSample[] = [];
	const t0 = Date.now();
	while (!finished) {
		const tick = Date.now();
		const path = join(
			dir,
			`${stem}-${String(samples.length).padStart(3, "0")}.png`,
		);
		const shot_ = launch(
			"xcrun",
			["simctl", "io", udid, "screenshot", path],
			20,
		);
		const { code, timedOut } = await shot_.result;
		signalGroup(shot_.child, "SIGKILL");
		groups.delete(shot_.child);
		if (code === 0 && !timedOut && existsSync(path))
			samples.push({
				n: samples.length,
				elapsedMs: tick - t0,
				path: join(
					"frames",
					lane,
					"drag",
					`${stem}-${String(samples.length).padStart(3, "0")}.png`,
				),
			});
		const wait = sampleMs - (Date.now() - tick);
		if (wait > 0 && !finished)
			await new Promise((resolve) => setTimeout(resolve, wait));
	}
	const error = await settled;
	if (error) throw error;
	return samples;
}

async function runFlow(
	udid: string,
	lane: string,
	bundle: string,
	relay: Slot,
	file: string,
	cap: number,
	sampleMs?: number,
	render?: Record<string, number>,
	extra?: Record<string, string>,
	generated?: string,
): Promise<DragSample[]> {
	const flowLog = join(
		ROOT,
		"commands",
		`${sequence + 1}-${flat(`maestro-${lane}-${file}`)}.log`,
	);
	try {
		/* A gesture template is rendered into the run root with its integer
		 *  percentages (Maestro cannot interpolate them: see
		 *  `gestureGeometry`), and THAT file is run, so the artifact holds the
		 *  exact numbers the finger used. The ready flow runs twice per build,
		 *  so the file and output directory carry the command sequence. */
		let flowPath = `e2e/maestro/chrome-proof/${file}`;
		let outputName = file;
		if (render || generated !== undefined) {
			outputName = `${sequence + 1}-${file}`;
			flowPath = join(ROOT, "flows", flat(lane), outputName);
			mkdirSync(join(ROOT, "flows", flat(lane)), { recursive: true });
			writeFileSync(
				flowPath,
				generated ??
					renderFlow(
						readFileSync(`e2e/maestro/chrome-proof/${file}`, "utf8"),
						render ?? {},
					),
			);
		}
		const name = `maestro-${lane}-${file}`;
		const args = [
			"--device",
			udid,
			"test",
			"-e",
			`APP_ID=${bundle}`,
			"-e",
			`RELAY_URL=${relay.origin}`,
			"-e",
			`RELAY_PASSWORD=${password}`,
			"-e",
			`SESSION_ID=${relay.sessionId}`,
			...Object.entries(extra ?? {}).flatMap(([k, v]) => ["-e", `${k}=${v}`]),
			"--test-output-dir",
			join(ROOT, "maestro", lane, outputName),
			flowPath,
		];
		if (sampleMs === undefined) {
			await run(name, "maestro", args, cap);
			return [];
		}
		return await sampleWhile(
			begin(name, "maestro", args, cap),
			udid,
			lane,
			file,
			sampleMs,
		);
	} catch (error) {
		try {
			await shot(udid, lane, `failure-${file.replace(".yaml", "")}`);
			if (lane !== COMPOSER_CONNECTION_LANE.id)
				await hierarchy(udid, lane, `failure-${file.replace(".yaml", "")}`);
		} catch {
			/* best effort; never masks the real error */
		}
		if (
			existsSync(flowLog) &&
			nativeConnectionPrerequisiteFailed(readFileSync(flowLog, "utf8"))
		)
			throw new Error(
				`native connection prerequisite failed: ${String(error)}`,
			);
		throw error;
	}
}

const flow = async (
	udid: string,
	lane: string,
	bundle: string,
	relay: Slot,
	file: string,
	cap: number,
	render?: Record<string, number>,
): Promise<void> => {
	await runFlow(udid, lane, bundle, relay, file, cap, undefined, render);
};

/** `flow`, plus screenshots every ~`sampleMs` while Maestro runs: the finger-
 *  driven keyboard flows are judged on frames taken DURING the gesture. */
const flowSampled = (
	udid: string,
	lane: string,
	bundle: string,
	relay: Slot,
	file: string,
	cap: number,
	render?: Record<string, number>,
	sampleMs = 150,
): Promise<DragSample[]> =>
	runFlow(udid, lane, bundle, relay, file, cap, sampleMs, render);

/** One build's verdict from the PNGs its receipt lists. A file that cannot be
 *  read is inconclusive, like any other missing evidence. */
function verdictOf(
	rule: "follow" | "recovery",
	tag: "before" | "after",
	samples: DragSample[],
): DragVerdict {
	try {
		const pngs = samples.map((s) => readFileSync(join(ROOT, s.path)));
		return rule === "recovery"
			? shortpullVerdict(pngs)
			: dragVerdict(tag, pngs);
	} catch (error) {
		return {
			status: "inconclusive",
			reason: `unreadable sample: ${String(error)}`,
		};
	}
}

const SIMULATOR_UDID = /^[0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12}$/i;
const SIMULATOR_ALREADY_ABSENT = /Unable to find device|Invalid device/i;
const SIMULATOR_ALREADY_SHUT_DOWN = /current state: Shutdown/i;

async function createChromeSimulator(
	label: string,
	deviceType: string,
	runtime: string,
) {
	const created = (
		await run(
			`create-${label}`,
			"xcrun",
			[
				"simctl",
				"create",
				`CCP-${label}-${randomBytes(4).toString("hex")}`,
				deviceType,
				runtime,
			],
			120,
		)
	).trim();
	if (!SIMULATOR_UDID.test(created)) throw new Error("unexpected UDID");
	owned.push(created);
	return created;
}

async function bootChromeSimulator(
	udid: string,
	label: string,
	theme: SimctlAppearance,
) {
	/* The SOFTWARE keyboard is the subject of session-keyboard.yaml, and a
	 *  simulator may default to the connected hardware keyboard, which shows
	 *  none. This device's preference is set before boot; the GLOBAL one only
	 *  on CI (PR #216 review n1): it is a persistent host-wide Simulator
	 *  setting, and on a developer's Mac it would silently turn off their
	 *  hardware keyboard for every simulator. `sendAboveKeyboard` still FAILS
	 *  when no keyboard is in the hierarchy, so a preference that did not take
	 *  is reported, never passed. */
	if (env.CI === "true")
		await run(
			`soft-keyboard-${label}`,
			"defaults",
			[
				"write",
				"com.apple.iphonesimulator",
				"ConnectHardwareKeyboard",
				"-bool",
				"false",
			],
			30,
		);
	await run(
		`soft-keyboard-device-${label}`,
		"defaults",
		[
			"write",
			"com.apple.iphonesimulator",
			"DevicePreferences",
			"-dict-add",
			udid,
			"<dict><key>ConnectHardwareKeyboard</key><false/></dict>",
		],
		30,
	);
	await run(`boot-${label}`, "xcrun", ["simctl", "boot", udid], 180);
	await run(
		`ready-${label}`,
		"xcrun",
		["simctl", "bootstatus", udid, "-b"],
		600,
	);
	await setAppearance(`appearance-${label}`, udid, theme);
}

async function reapChromeSimulator(udid: string) {
	assert(
		owned.includes(udid),
		"refusing to clean up a simulator not owned by this proof",
	);
	const failures: string[] = [];
	for (const action of ["shutdown", "delete"] as const) {
		const name = `${action}-owned-simulator`;
		try {
			await run(name, "xcrun", ["simctl", action, udid], 120, true);
		} catch (error) {
			const detail = String(error);
			if (
				!(
					SIMULATOR_ALREADY_ABSENT.test(detail) ||
					(action === "shutdown" && SIMULATOR_ALREADY_SHUT_DOWN.test(detail))
				)
			)
				failures.push(`${name}:${udid}`);
		}
	}
	if (!failures.length) owned.splice(owned.indexOf(udid), 1);
	return failures;
}

async function reapChromeRelay(relay: Slot) {
	assert(
		relays.includes(relay),
		"refusing to clean up a relay not owned by this proof",
	);
	try {
		await relay.shutdown();
		assert(
			!relay.mock.handler.listening,
			"proof relay remained listening after shutdown",
		);
	} finally {
		await stop(relay.publisher);
	}
	relays.splice(relays.indexOf(relay), 1);
}

/** App uninstall does not erase simulator Keychain. Each trial owns a fresh
 * simulator and relay, and retires both before the next connection. */
async function composerPickerTrials(
	deviceType: string,
	runtime: string,
	build: { app: string; bundleId: string },
	laneReceipt: Record<string, unknown>,
) {
	const results: Record<string, unknown>[] = [];
	laneReceipt.trials = results;
	laneReceipt.immediateReopen = {
		status: "unexercised",
		reason:
			"Maestro 2.11.0 iOS waits for screen settling between gestures even with a zero tap timeout; no validated unsettled gesture path",
	};
	const failures: string[] = [];
	for (const trial of ["close", "backdrop"] as const) {
		const dir = `${COMPOSER_PICKER_LANE.id}/${trial}`;
		const draft = `${PICKER_DRAFT} ${trial}`;
		const result: Record<string, unknown> = { trial };
		const issues: string[] = [];
		results.push(result);
		result.issues = issues;
		mkdirSync(join(ROOT, "frames", dir), { recursive: true });
		let tracePath: string | undefined;
		let udid: string | undefined;
		let connectionPassed = false;
		const cleanupFailures: string[] = [];
		const relayOffset = relays.length;
		try {
			const device = await createChromeSimulator(
				`composer-picker-${trial}`,
				deviceType,
				runtime,
			);
			udid = device;
			result.udid = device;
			await bootChromeSimulator(
				device,
				`composer-picker-${trial}`,
				COMPOSER_PICKER_LANE.theme,
			);
			const relay = await startRelay("start-targets", trial);
			const control = await pickerControl(relay.origin, password);
			const sim = (name: string, args: string[], cap: number) =>
				run(`${name}-${trial}`, "xcrun", ["simctl", ...args], cap);
			await sim("install", ["install", device, build.app], 180);
			await sim("launch", ["launch", device, build.bundleId, TRACE_ARG], 120);
			const container = (
				await sim(
					"container",
					["get_app_container", device, build.bundleId, "data"],
					120,
				)
			).trim();
			assert(
				container.startsWith("/"),
				"simctl did not return an app data container",
			);
			tracePath = join(container, TRACE_FILE);
			const native = () =>
				parsePickerTrace(readFileSync(join(container, TRACE_FILE), "utf8"));
			const play = (
				stage: string,
				cap = 300,
				render?: Record<string, number>,
			) =>
				runFlow(
					device,
					dir,
					build.bundleId,
					relay,
					`composer-picker-${stage}.yaml`,
					cap,
					undefined,
					render,
					{ COMPOSER_DRAFT: draft, COMPOSER_QUERY: PICKER_QUERY },
				);
			const capture = async (name: string) => {
				await shot(device, dir, name);
				return parseHierarchy(await hierarchy(device, dir, name));
			};

			const afterHostSetup = relay.mock.state.recorded.length;
			await play("connect", 600);
			result.nativeAdmission = pickerConnection(
				relay.mock.state.recorded,
				afterHostSetup,
				false,
			);
			// A new process, not an in-memory Continue-without-saving route, must
			// reach Home and read the same unique relay before any draft or picker input.
			await sim(
				"terminate-for-restore",
				["terminate", device, build.bundleId],
				120,
			);
			const afterTerminate = relay.mock.state.recorded.length;
			await sim(
				"launch-for-restore",
				["launch", device, build.bundleId, TRACE_ARG],
				120,
			);
			await play("restore", 600);
			result.persistence = pickerRestoredList(
				relay.mock.state.recorded,
				afterTerminate,
			);
			connectionPassed = true;
			await play("baseline", 600);
			const baseline = composerFrame(await capture("baseline"));
			result.baseline = baseline;
			const baselineNative = native().at(-1)?.geometry;
			result.baselineNative = baselineNative;
			assert(
				baseline.keyboardTop === null &&
					baselineNative?.guide === 0 &&
					baselineNative.safeBottom !== undefined,
				"baseline did not establish keyboard-down geometry",
			);
			const baselineSeq = native().length;
			result.baselineSequence = baselineSeq;
			await play("search");
			// The app fetches its roster only after the picker opens. Keep the
			// checkpoint before native login so the host's preflight can't count.
			result.connection = {
				origin: relay.origin,
				...pickerConnection(relay.mock.state.recorded, afterHostSetup),
			};
			const search = await capture("search-keyboard");
			const searchNative = native().at(-1)?.geometry;
			const surface = pickerSurface(
				search,
				pngSize(readFileSync(join(ROOT, "frames", dir, "search-keyboard.png"))),
				searchNative?.safeTop,
			);
			result.searchNative = searchNative;
			result.search = surface;
			if (searchNative?.guide === undefined || searchNative.guide <= 0)
				issues.push("visible search keyboard had no settled guide overlap");
			const searchSeq = native().length;
			result.searchSequence = searchSeq;

			if (trial === "backdrop") {
				assert(
					surface.scrimY !== null,
					"no measured tappable area outside the identity sheet (backdrop not exercised)",
				);
				await play(trial, 300, { SCRIM_Y: surface.scrimY });
			} else await play(trial);
			const settled = composerFrame(await capture("before-send"));
			result.beforeSend = settled;
			const beforeSendNative = native().at(-1)?.geometry;
			result.beforeSendNative = beforeSendNative;
			// AX coordinates are integer points. Compare the same draft and
			// device, not a hardcoded bottom inset or a threshold for visibility.
			if (
				settled.keyboardTop !== null ||
				beforeSendNative?.guide !== 0 ||
				beforeSendNative.safeBottom !== baselineNative.safeBottom ||
				Math.abs(settled.dock.bottom - baseline.dock.bottom) > 1
			)
				issues.push("dismissal did not restore the keyboard-down dock");
			result.beforeSendSequence = native().length;
			const monitor = monitorPickerStart(relay.mock.handler);
			let pending:
				| Awaited<ReturnType<typeof requestPendingGeometry>>["geometry"]
				| undefined;
			let held: ReturnType<typeof heldStart>;
			try {
				await control.arm();
				await play("send");
				const ingress = monitor.start();
				const budget = AbortSignal.timeout(remainingPickerStart(ingress));
				held = heldStart(await control.snapshot(budget));
				result.held = held;
				let evidence: Record<string, unknown> | undefined;
				try {
					const ack = await requestPendingGeometry(
						join(container, PENDING_TRIGGER),
						join(container, PENDING_FILE),
						randomUUID(),
						budget,
					);
					// The PNG is a later held frame, not the exact display-link frame.
					const screenshotStarted = performance.now();
					await shot(
						device,
						dir,
						"pending",
						remainingPickerStart(ingress) / 1000,
					);
					const screenshotEnded = performance.now();
					remainingPickerStart(ingress, screenshotEnded);
					evidence = {
						geometry: ack.geometry,
						hostMsFromIngress: {
							requested: ack.requestedAt - ingress,
							acknowledged: ack.acknowledgedAt - ingress,
							screenshotStarted: screenshotStarted - ingress,
							screenshotEnded: screenshotEnded - ingress,
						},
					};
					pending = ack.geometry;
				} catch (error) {
					issues.push(`pending capture inconclusive: ${String(error)}`);
				} finally {
					// No stale geometry is accepted if the app abandoned the held start.
					remainingPickerStart(ingress);
					const stillHeld = heldStart(await control.snapshot(budget));
					assert(
						stillHeld.sessionId === held.sessionId,
						"pending start identity changed during capture",
					);
					assert.equal(monitor.start(), ingress);
					remainingPickerStart(ingress);
					await control.release(budget);
				}
				result.pending = evidence ?? { status: "inconclusive" };
			} finally {
				monitor.stop();
			}
			await play("adopted");
			await shot(device, dir, "adopted");
			const tree = parseHierarchy(await hierarchy(device, dir, "adopted"));
			const admitted = admittedSend(
				await control.snapshot(),
				held.sessionId,
				draft,
			);
			result.admitted = admitted;
			const projection =
				relay.mock.state.world.projections?.[admitted.sessionId];
			assert(
				projection?.transcript?.filter((row) => row.id === admitted.commandId)
					.length === 1,
				"mock did not project exactly one row for the admitted command",
			);
			assert(
				relay.mock.state.recorded.filter(
					(r) =>
						r.method === "POST" &&
						r.path === `/api/sessions/${admitted.sessionId}/command`,
				).length === 1,
				"expected exactly one wire command POST, including duplicates",
			);
			const adopted = composerFrame(
				tree,
				`transcript-row-${admitted.commandId}`,
				draft,
			);
			result.adopted = adopted;
			if (
				adopted.keyboardTop !== null ||
				Math.abs(adopted.dock.bottom - baseline.dock.bottom) > 1 ||
				adopted.tailGap === null ||
				adopted.tailGap < 0 ||
				(pending &&
					(pending.tailGap < 0 ||
						Math.abs(pending.dock.bottom - baseline.dock.bottom) > 1))
			)
				issues.push(
					"pending/adopted tail or dock did not clear the keyboard-down composer",
				);
			// PendingEchoRow has a status caption that the projected user row
			// omits. Report both edges, not a same-height invariant or claim
			// that two settled frames rule out an intervening transient.
			if (pending && adopted.tail)
				result.adoptionTailDelta = {
					top: adopted.tail.top - pending.tail.top,
					bottom: adopted.tail.bottom - pending.tail.bottom,
				};
		} catch (error) {
			issues.push(redact(String(error)));
			result.pending ??= { status: "inconclusive" };
		} finally {
			if (tracePath && existsSync(tracePath)) {
				try {
					const rows = parsePickerTrace(readFileSync(tracePath, "utf8"));
					const baseline = Number(result.baselineSequence ?? 0);
					const selected = rows.filter((r) => r.sequence >= baseline);
					writeFileSync(
						join(ROOT, `composer-picker-${trial}-trace.json`),
						JSON.stringify(selected, null, 2),
					);
				} catch (error) {
					issues.push(`native trace unusable: ${String(error)}`);
				}
			} else issues.push("native simulator trace not produced");
			// Keep failed reaps in the global ownership lists for a final attempt;
			// don't start a second trial beside a simulator or relay that survived.
			if (udid) cleanupFailures.push(...(await reapChromeSimulator(udid)));
			for (const slot of relays.slice(relayOffset)) {
				try {
					await reapChromeRelay(slot);
				} catch {
					cleanupFailures.push("relay-shutdown");
				}
			}
			result.cleanupFailures = cleanupFailures;
			save();
		}
		if (cleanupFailures.length)
			throw new Error(
				`composer-picker/${trial} cleanup incomplete: ${cleanupFailures.join(", ")}`,
			);
		note(
			`composer-picker/${trial}: ${issues.length ? issues.join("; ") : "CAPTURED"}`,
		);
		if (issues.length) failures.push(trial);
		if (!connectionPassed) {
			laneReceipt.blockedAt = "native login / persistent Home checkpoint";
			break; // Do not pay for a second fresh simulator after a setup failure.
		}
	}
	assert(
		failures.length === 0,
		`composer-picker failed or inconclusive: ${failures.join(", ")}; see trial receipts`,
	);
}

/** One setup and one native Test tap. If the boundary is red, retain the
 * frame and ingress and stop: no retries, draft, picker or Send. */
async function composerConnectionProof(
	deviceType: string,
	runtime: string,
	build: { app: string; bundleId: string },
	result: Record<string, unknown>,
) {
	const lane = COMPOSER_CONNECTION_LANE.id;
	mkdirSync(join(ROOT, "frames", lane), { recursive: true });
	const udid = await createChromeSimulator(lane, deviceType, runtime);
	result.udid = udid;
	await bootChromeSimulator(udid, lane, COMPOSER_CONNECTION_LANE.theme);
	const relay = await startRelay("start-targets", lane);
	const wire = observeConnection(relay.mock.handler);
	const play = (file: string, generated?: string) =>
		runFlow(
			udid,
			lane,
			build.bundleId,
			relay,
			file,
			600,
			undefined,
			undefined,
			undefined,
			generated,
		);
	try {
		await run(
			"install-connection",
			"xcrun",
			["simctl", "install", udid, build.app],
			180,
		);
		const app = (action: "launch" | "terminate") =>
			run(
				`${action}-connection`,
				"xcrun",
				["simctl", action, udid, build.bundleId],
				120,
			);
		await app("launch");
		const template = readFileSync(
			"e2e/maestro/chrome-proof/connect-relay-ios.yaml",
			"utf8",
		);
		let uiConnected = false;
		let milestone: ReturnType<typeof connectionMilestone>;
		const nativeStart = relay.mock.state.recorded.length;
		result.stage = "native Test";
		try {
			// Welcome is the first assertion (driver/app readiness). Don't
			// infer that a completed tap delivered an onPress, or scroll to hunt
			// for success: Test and its adjacent verdict share the same region.
			await play("composer-connection-test.yaml", connectionTestFlow(template));
			uiConnected = true;
		} finally {
			const testRequests = wire.requests.map((row) => ({ ...row }));
			milestone = connectionMilestone(uiConnected, testRequests);
			result.test = {
				milestone,
				uiConnected,
				requests: testRequests,
			};
		}
		assert(
			milestone === "test-connected",
			"Test verdict lacks relay wire admission",
		);
		result.nativeAdmission = pickerConnection(
			relay.mock.state.recorded,
			nativeStart,
			false,
		);
		await shot(udid, lane, "test-connected");
		result.stage = "Save and connect";
		await play("composer-connection-save.yaml");
		await shot(udid, lane, "saved-home");
		result.stage = "cold restore";
		await app("terminate");
		const afterTerminate = relay.mock.state.recorded.length;
		await app("launch");
		await play("composer-connection-restore.yaml");
		result.persistence = pickerRestoredList(
			relay.mock.state.recorded,
			afterTerminate,
		);
		await shot(udid, lane, "restored-home");
		result.verdict = "persistent Home verified; no picker or Send";
	} finally {
		wire.stop();
		result.requests = wire.requests;
		result.unexpectedPickerOrSendIngress = wire.unexpected();
		assert(
			wire.unexpected() === 0,
			"connection-only run unexpectedly reached picker or Send",
		);
	}
}

try {
	const selection = selectLanes(env.PROOF_LANES);
	const pickerOnly = selection.lanes[0]?.id === COMPOSER_PICKER_LANE.id;
	const connectionOnly = selection.lanes[0]?.id === COMPOSER_CONNECTION_LANE.id;
	const diagnostic = connectionOnly || pickerOnly;
	const picker = diagnostic
		? (connectionOnly ? requireConnectionArtifact : requirePickerArtifact)(
				provenance,
				env.GITHUB_SHA ?? "",
				env.GITHUB_REF ?? "",
			)
		: null;
	assert(
		picker || env.PROOF_NATIVE_ARTIFACT_NAME !== PICKER_ADHOC_ARTIFACT,
		"ad-hoc artifact requires an explicit composer diagnostic",
	);
	const head = await extract(ZIP, env.PROOF_NATIVE_ARTIFACT_SHA256, "app");
	if (picker) {
		// The ZIP digest authenticates the transport. Verify the *actual* app's
		// ad-hoc signature and compare its bytes to the archived producer receipt.
		receipt.pickerAppIdentity = JSON.parse(
			await run(
				"verify-picker-app-identity",
				"python3",
				[
					"scripts/ci/composer-picker-app.py",
					"--verify-identity",
					head.app,
					join(ROOT, "app", "launch", "composer-picker-app-identity.json"),
					picker.intended.sourceSha,
					picker.actual.runId,
					String(picker.actual.runAttempt),
				],
				120,
			),
		);
	}
	const base = BASE_ZIP
		? await extract(BASE_ZIP, env.PROOF_BASE_ARTIFACT_SHA256, "base-app")
		: null;
	receipt.installed = { head, base };
	note(`extracted head=${head.app} base=${base?.app ?? "none"}`);

	const listing = JSON.parse(
		await run(
			"simulator-listing",
			"xcrun",
			["simctl", "list", "runtimes", "devicetypes", "--json"],
			120,
		),
	) as Listing;
	const runtime26_5 = "com.apple.CoreSimulator.SimRuntime.iOS-26-5";
	const ios26 = picker
		? listing.runtimes.some(
				(r) => r.identifier === runtime26_5 && r.isAvailable,
			)
			? runtime26_5
			: null
		: runtimeFor(listing, 26);
	const ios18 = runtimeFor(listing, 18);
	receipt.runtimes = { ios26, ios18 };
	if (!ios26)
		throw new Error(
			picker
				? "composer-picker needs iOS 26.5"
				: "no iOS 26 runtime on this runner",
		);
	note(
		`runtimes: ios26=${ios26} ios18=${ios18 ?? "ABSENT (fallback lane skipped)"}`,
	);

	// Two relays for the whole run: a working session with tasks/agents and a
	// queued message (the record's "streaming" state), and the idle world whose
	// home + sidebar are the empty/populated states.
	const working = diagnostic ? null : await startRelay("subagent-running");
	const idle = diagnostic ? null : await startRelay("idle");

	/* PROOF_LANES can only REDUCE coverage: a narrowed run is a gesture proof for
	 * the named lanes, never the full chrome proof, so it says so first in its
	 * verdict (`lead`), and `collectChromeFrames` below still asserts every lane
	 * that ran produced its required frames. */
	receipt.lanesRequested = selection.requested;
	receipt.narrowed = selection.narrowed;
	if (selection.narrowed) {
		narrowedTo = selection.lanes.map((l) => l.id).join(",");
		note(`NARROWED to ${narrowedTo}: not the full chrome proof`);
	}
	const dragSummary: string[] = [];
	for (const lane of selection.lanes) {
		const runtime = lane.os === 26 ? ios26 : ios18;
		const deviceType = listing.devicetypes.find(
			(d) => d.name === lane.device,
		)?.identifier;
		const laneReceipt: Record<string, unknown> = { ...lane, runtime };
		(receipt.lanes as unknown[]).push(laneReceipt);
		if (!runtime || !deviceType) {
			if (diagnostic)
				throw new Error(`${lane.id} needs ${lane.device} on iOS ${lane.os}`);
			laneReceipt.verdict = `SKIPPED: ${!runtime ? `no iOS ${lane.os} runtime` : `no device type "${lane.device}"`}`;
			note(`${lane.id}: ${laneReceipt.verdict as string}`);
			save();
			continue;
		}
		if (connectionOnly) {
			await composerConnectionProof(deviceType, runtime, head, laneReceipt);
			continue;
		}
		if (pickerOnly) {
			await composerPickerTrials(deviceType, runtime, head, laneReceipt);
			laneReceipt.verdict =
				"CAPTURED (diagnostic; immediate reopen unexercised)";
			continue;
		}
		const udid = await createChromeSimulator(lane.id, deviceType, runtime);
		laneReceipt.udid = udid;
		await bootChromeSimulator(udid, lane.id, lane.theme);
		if (lane.reduceTransparency) {
			/* Reduce Transparency through the simulator's accessibility domain. The
			 *  app reads it via AccessibilityInfo at mount, so it is set BEFORE the
			 *  install/launch. If the defaults key is not honoured on this runtime
			 *  the frame will still show glass — the receipt records the attempt and
			 *  the reviewer judges the pixels, never this step's exit code. */
			await run(
				`reduce-transparency-${lane.id}`,
				"xcrun",
				[
					"simctl",
					"spawn",
					udid,
					"defaults",
					"write",
					"com.apple.Accessibility",
					"EnhancedBackgroundContrastEnabled",
					"-bool",
					"true",
				],
				60,
			);
		}
		assert(working && idle, "chrome relay setup missing");
		const builds = [
			...(lane.before && base ? [{ tag: "before", ...base }] : []),
			{ tag: "after", ...head },
		];
		/* The finger-driven keyboard flows need the baseline: without main's own
		 *  measurement the composer following means nothing (see
		 *  chrome-ios-proof-contract.ts), so a lane with no `before` build never
		 *  runs them. */
		const withDrag = builds.some((b) => b.tag === "before");
		const dragSamples: Record<string, Record<string, DragSample[]>> = {};
		const keyboardAfterPull: Record<string, { ok: boolean; reason: string }> =
			{};
		/** Build tag -> why no gesture was sent (geometry unreadable or unsafe). */
		const gestureBlocked: Record<string, string> = {};
		try {
			for (const build of builds) {
				const dir = `${lane.id}/${build.tag}`;
				mkdirSync(join(ROOT, "frames", dir), { recursive: true });
				await run(
					`install-${lane.id}-${build.tag}`,
					"xcrun",
					["simctl", "install", udid, build.app],
					180,
				);
				// Session first, then the home and the sidebar on the idle relay. The
				// frame and the hierarchy are taken here, outside the flow, so a frame
				// is never Maestro's own screenshot of a transition.
				for (const [file, relay, frame, cap] of [
					["session.yaml", working, "session", 900],
					["session-keyboard.yaml", working, "session-keyboard", 300],
					["home.yaml", idle, "home", 600],
					["sidebar.yaml", idle, "sidebar", 300],
				] as const) {
					await flow(udid, dir, build.bundleId, relay, file, cap);
					await shot(udid, dir, frame);
					const tree = await hierarchy(udid, dir, frame);
					/* TestFlight 753: the AFTER build must keep Send above the
					 *  keyboard with a long draft typed. Checked here, right after
					 *  session-keyboard.yaml and before the idle relay's flows. */
					if (frame === "session-keyboard" && build.tag === "after") {
						const verdict = sendAboveKeyboard(parseHierarchy(tree));
						laneReceipt.sendAboveKeyboard = verdict;
						note(`${lane.id}: send above keyboard: ${verdict.reason}`);
						if (!verdict.ok)
							throw new Error(`send above keyboard: ${verdict.reason}`);
					}
					/* WHERE THE FINGER STARTS comes from THIS build's hierarchy and
					 *  screenshot, never a constant: the long draft makes the
					 *  composer card ~260 pt tall, so a fixed 45 % start is inside
					 *  it. Unreadable geometry means no gesture is sent and the run
					 *  is INCONCLUSIVE with the reason (`gestureBlocked`). */
					let geometry: GestureGeometry | null = null;
					if (frame === "session-keyboard" && withDrag) {
						let planned: ReturnType<typeof gestureGeometry>;
						try {
							planned = gestureGeometry(
								parseHierarchy(tree),
								pngSize(
									readFileSync(join(ROOT, "frames", dir, `${frame}.png`)),
								),
							);
						} catch (error) {
							planned = {
								ok: false,
								reason: `gesture geometry unreadable: ${String(error)}`,
							};
						}
						const recorded = (laneReceipt.gestureGeometry ?? {}) as Record<
							string,
							unknown
						>;
						laneReceipt.gestureGeometry = recorded;
						recorded[build.tag] = planned;
						note(
							`${lane.id}: ${build.tag}: gesture geometry: ${
								planned.ok
									? `composer top ${planned.geometry.composerTop} pt (${planned.geometry.composerSource}), keyboard top ${planned.geometry.keyboardTop} pt, display ${planned.geometry.screenWidth}x${planned.geometry.screenHeight} pt; start ${planned.geometry.dragStartPct} % (${planned.geometry.marginPt.toFixed(1)} pt above the composer), prepare end ${planned.geometry.prepareEndPct} %, short pull end ${planned.geometry.shortpullEndPct} %`
									: `INCONCLUSIVE: ${planned.reason}`
							}`,
						);
						if (planned.ok) geometry = planned.geometry;
						else gestureBlocked[build.tag] = planned.reason;
					}
					if (geometry)
						for (const { file: dragFile, cap: dragCap, rule } of DRAG_FLOWS) {
							const perBuild = dragSamples[dragFile] ?? {};
							/* Prepare in its OWN, unsampled invocation: the samples
							 *  below are taken over the whole of the measured flow, so
							 *  prepare motion in it could fake engagement. */
							await flow(
								udid,
								dir,
								build.bundleId,
								working,
								KEYBOARD_READY_FLOW,
								dragCap,
								gestureFlowValues(KEYBOARD_READY_FLOW, geometry),
							);
							perBuild[build.tag] = await flowSampled(
								udid,
								dir,
								build.bundleId,
								working,
								dragFile,
								dragCap,
								gestureFlowValues(dragFile, geometry),
							);
							dragSamples[dragFile] = perBuild;
							/* A short pull that dismissed the keyboard is not a short
							 *  pull, and its frames say nothing about recovery: read
							 *  the hierarchy right after the flow. */
							if (rule === "recovery") {
								const restored = keyboardRestored(
									parseHierarchy(
										await hierarchy(udid, dir, `shortpull-${build.tag}`),
									),
								);
								keyboardAfterPull[build.tag] = restored;
								note(
									`${lane.id}: ${build.tag}: keyboard after short pull: ${restored.reason}`,
								);
							}
						}
				}
				await run(
					`uninstall-${lane.id}-${build.tag}`,
					"xcrun",
					["simctl", "uninstall", udid, build.bundleId],
					120,
				);
			}
			laneReceipt.frames = collectChromeFrames(join(ROOT, "frames", lane.id));
			laneReceipt.verdict = withDrag
				? "CAPTURED"
				: "CAPTURED (keyboard drag: not run, no baseline build)";
			const dragFailed: string[] = [];
			if (withDrag) {
				const drag: Record<string, unknown> = {};
				for (const { file: dragFile, rule } of DRAG_FLOWS) {
					const perBuild = dragSamples[dragFile] ?? {};
					const verdictFor = (tag: "before" | "after"): DragVerdict => {
						const blocked = gestureBlocked[tag];
						return blocked
							? {
									status: "inconclusive",
									reason: `no gesture was sent: ${blocked}`,
								}
							: verdictOf(rule, tag, perBuild[tag] ?? []);
					};
					const before = verdictFor("before");
					const after = verdictFor("after");
					const pair =
						rule === "recovery"
							? shortpullPair(before, after)
							: pairVerdict(before, after);
					drag[dragFile] = {
						samples: perBuild,
						before,
						after,
						verdict: pair,
						...(rule === "recovery" ? { keyboardAfterPull } : {}),
					};
					note(`${lane.id}: ${dragFile}: ${pair.status}: ${pair.reason}`);
					dragSummary.push(`${lane.id}/${dragFile}=${pair.status}`);
					if (pair.status === "fail") dragFailed.push(dragFile);
					if (rule === "recovery")
						for (const tag of ["before", "after"] as const) {
							// No gesture, no keyboard to restore: already inconclusive.
							if (gestureBlocked[tag]) continue;
							const restored = keyboardAfterPull[tag];
							if (!restored?.ok) {
								dragFailed.push(
									`${dragFile} (${tag}: ${restored?.reason ?? "no hierarchy taken after the short pull"})`,
								);
							}
						}
				}
				laneReceipt.drag = drag;
			} else {
				// A reader must not mistake a CAPTURED lane for a drag result.
				laneReceipt.drag = "not run (no baseline build)";
				dragSummary.push(`${lane.id}/drag=not run (no baseline build)`);
			}
			if (dragFailed.length > 0)
				throw new Error(`keyboard drag FAIL: ${dragFailed.join(",")}`);
		} catch (error) {
			// A failed initial session flow is failed connection/setup, NOT a
			// geometry finding. Stop before fanning the same broken prerequisite
			// out to every phone (Q163-2); finally still reaps owned resources.
			if (String(error).includes("native connection prerequisite failed"))
				throw error;
			/* One lane's failure must not cost the others their frames: the record
			 *  asks for a device matrix, and a flaky SE boot is not evidence about
			 *  the Pro Max. The run still FAILS overall (see below). */
			laneReceipt.verdict = `FAIL: ${String(error).slice(0, 300)}`;
			laneFailures.push(lane.id);
		}
		note(`${lane.id}: ${laneReceipt.verdict as string}`);
		await run(
			`shutdown-${lane.id}`,
			"xcrun",
			["simctl", "shutdown", udid],
			120,
			true,
		).catch(() => undefined);
		save();
	}
	if (laneFailures.length > 0)
		throw new Error(`lanes failed: ${laneFailures.join(",")}`);
	receipt.verdict = lead(
		connectionOnly
			? "CAPTURED (connection only; composer untested)"
			: pickerOnly
				? "CAPTURED (composer-picker diagnostic only, not a fix or a native-causality verdict)"
				: `CAPTURED (presence assertions only; geometry is measured from the hierarchies and the PNGs)${dragSummary.length ? `; keyboard drag: ${dragSummary.join(", ")}` : ""}`,
	);
} catch (error) {
	failure = error instanceof Error ? error.message : String(error);
	receipt.verdict = lead(`FAIL: ${failure}`);
	note(`FAIL ${failure}`);
} finally {
	const failures: string[] = [];
	for (const relay of [...relays]) {
		try {
			await reapChromeRelay(relay);
		} catch {
			failures.push("relay-shutdown");
		}
	}
	for (const udid of [...owned])
		failures.push(...(await reapChromeSimulator(udid)));
	for (const child of [...groups]) await stop(child);
	receipt.cleanup = {
		failures,
		allOwnedResourcesReaped: failures.length === 0,
	};
	receipt.completedAt = new Date().toISOString();
	save();
	if (failures.length) failure ??= `cleanup incomplete: ${failures.join(",")}`;
}
process.exit(failure ? 1 : 0);
