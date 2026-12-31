import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createContext, Script } from "node:vm";
import { describe, expect, it } from "vitest";

const workflow = readFileSync(
	resolve(import.meta.dirname, "../../.github/workflows/e2e.yml"),
	"utf8",
);
const blocks = workflow
	.slice(workflow.indexOf("\njobs:\n"))
	.split(/^ {2}([\w-]+):\n/m);
const guards = new Map<string, string>();
const GUARD = /^ {4}if: (.+)$/m;
for (let i = 1; i < blocks.length; i += 2) {
	const name = blocks[i],
		block = blocks[i + 1];
	if (name && block) guards.set(name, GUARD.exec(block)?.[1] ?? "true");
}
// Same expression-evaluation convention as s15-proof.test.ts. Evaluate actual
// YAML job predicates, never a second implementation of the new selector.
// Reuse one VM context + compiled Script per unique predicate expression so
// ~640 predicate checks do not allocate 640 fresh V8 realms.
const compiledGuards = new Map<string, Script>();
const predicateContext = createContext({
	github: { event_name: "" },
	inputs: { proof_mode: "" },
	/* `web-audit-verdict` is `<web-audit's guard> && always()`: selection
	 *  is the question here, and `always()` never deselects a job. */
	always: () => true,
});
function selects(guard: string, event: string, mode: string) {
	let script = compiledGuards.get(guard);
	if (!script) {
		script = new Script(guard);
		compiledGuards.set(guard, script);
	}
	predicateContext.github = { event_name: event };
	predicateContext.inputs = { proof_mode: mode };
	return Boolean(script.runInContext(predicateContext, { timeout: 100 }));
}
const selected = (event: string, mode: string) =>
	[...guards]
		.filter(([, guard]) => selects(guard, event, mode))
		.map(([name]) => name);
const legacy = {
	harness: "true",
	"mock-relay-contract": "(inputs.proof_mode || 'full') == 'full'",
	"docs-commands":
		"(github.event_name == 'schedule' || github.event_name == 'workflow_dispatch') && (inputs.proof_mode || 'full') == 'full'",
	/* Narrowed DELIBERATELY on 2026-11-18 (CI capacity trim): the device legs run
	 * on schedule and dispatch only, like docs-commands/web-audit-core/maestro,
	 * because ~45-50 min legs on every push and PR crowded the account's shared
	 * job pool. The test below pins that push and pull_request no longer select it. */
	"web-audit":
		"(github.event_name == 'schedule' || github.event_name == 'workflow_dispatch') && (inputs.proof_mode || 'full') == 'full'",
	"s15-proof":
		"github.event_name == 'workflow_dispatch' && inputs.proof_mode == 's15-proof'",
	"web-audit-core":
		"(github.event_name == 'schedule' || github.event_name == 'workflow_dispatch') && (inputs.proof_mode || 'full') == 'full'",
	"maestro-android":
		"(github.event_name == 'schedule' || github.event_name == 'workflow_dispatch') && (inputs.proof_mode || 'full') == 'full'",
	"account-routing-android-proof":
		"github.event_name == 'workflow_dispatch' && inputs.proof_mode == 'account-routing-android-proof'",
	"account-routing-ios-proof":
		"github.event_name == 'workflow_dispatch' && inputs.proof_mode == 'account-routing-ios-proof'",
	"projects-create-ios-proof":
		"github.event_name == 'workflow_dispatch' && inputs.proof_mode == 'projects-create-ios-proof'",
	"theme-ios-proof":
		"github.event_name == 'workflow_dispatch' && inputs.proof_mode == 'theme-ios-proof'",
};
const validatorSection =
	workflow
		.split("- name: Validate proof selection")[1]
		?.split("- name: Detect the harness")[0] ?? "";
const validator = validatorSection
	.split("        run: |\n")[1]
	?.split("\n")
	.map((line) => line.slice(10))
	.join("\n");
function admits(event: string, mode: string, stage = "full") {
	if (!validator) throw new Error("Missing fail-closed workflow bootstrap");
	return (
		spawnSync("bash", ["-c", validator], {
			env: {
				PATH: process.env.PATH,
				GITHUB_EVENT_NAME: event,
				PROOF_MODE: mode || "full",
				PROOF_STAGE: stage || "full",
			},
			encoding: "utf8",
			timeout: 1000,
		}).status === 0
	);
}

describe("core-audit-only dispatch isolation", () => {
	it("admits only explicit full-stage dispatch and selects only existing core plus bootstrap", () => {
		expect(workflow).toContain("          - core-audit-only\n");
		expect(admits("workflow_dispatch", "core-audit-only")).toBe(true);
		expect(selected("workflow_dispatch", "core-audit-only")).toEqual([
			"harness",
			"web-audit-core",
		]);
		for (const event of ["push", "pull_request", "schedule"])
			expect(admits(event, "core-audit-only")).toBe(false);
		for (const stage of ["preflight", "setup", "unknown"])
			expect(admits("workflow_dispatch", "core-audit-only", stage)).toBe(false);
		expect(admits("workflow_dispatch", "unknown")).toBe(false);
	});
	it("preserves every old job predicate's result for every existing mode and event", () => {
		/* Jobs added after this guard was written are excluded by name and asserted
		 *  on their own below: each fires only on its own manual mode. */
		const later = [
			"u08-geometry-proof",
			"chrome-ios-proof",
			/* The chrome proof's provenance gate: same guard as chrome-ios-proof. */
			"chrome-ios-provenance",
			"web-audit-verdict",
			/* Pre-build of the x86_64 Release APK shared across the parallel Maestro
			 * emulator shards: carries the exact same guard as maestro-android. */
			"maestro-android-build",
		];
		expect([...guards.keys()].filter((name) => !later.includes(name))).toEqual(
			Object.keys(legacy),
		);
		expect(guards.get("u08-geometry-proof")).toBeTruthy();
		/* The device legs' aggregate is selected exactly when the legs are. */
		expect(guards.get("web-audit-verdict")).toBe(
			`${legacy["web-audit"]} && always()`,
		);
		/* The shared Maestro APK pre-build selects identically to maestro-android. */
		expect(guards.get("maestro-android-build")).toBe(
			guards.get("maestro-android"),
		);
		for (const event of [
			"push",
			"pull_request",
			"schedule",
			"workflow_dispatch",
		])
			for (const mode of [
				"",
				"full",
				"s15-proof",
				"core-audit-only",
				"chrome-ios-proof",
			])
				for (const name of ["chrome-ios-proof", "chrome-ios-provenance"])
					expect(
						selects(guards.get(name) ?? "true", event, mode),
						`${event}/${mode}/${name}`,
					).toBe(event === "workflow_dispatch" && mode === "chrome-ios-proof");
		for (const event of [
			"push",
			"pull_request",
			"schedule",
			"workflow_dispatch",
		])
			for (const mode of [
				"",
				"full",
				"s15-proof",
				"account-routing-ios-proof",
				"account-routing-android-proof",
				"projects-create-ios-proof",
				"theme-ios-proof",
			]) {
				expect(
					selects(guards.get("u08-geometry-proof") ?? "true", event, mode),
				).toBe(false);
				for (const [name, old] of Object.entries(legacy))
					expect(
						selects(guards.get(name) ?? "false", event, mode),
						`${event}/${mode}/${name}`,
					).toBe(selects(old, event, mode));
			}
	});
	it("schedules only the cheap gates on push and pull_request, never the device legs", () => {
		for (const event of ["push", "pull_request"])
			for (const mode of ["", "full"])
				expect(selected(event, mode), `${event}/${mode}`).toEqual([
					"harness",
					"mock-relay-contract",
				]);
		// The device legs and their verdict still select together on the nightly and
		// on a full dispatch, so `proof_mode=full` is the on-demand path for frames.
		for (const event of ["schedule", "workflow_dispatch"])
			for (const name of ["web-audit", "web-audit-verdict"])
				expect(selected(event, "full"), `${event}/${name}`).toContain(name);
	});
	it("retains the existing proof stage admission rules and full/push defaults", () => {
		for (const event of [
			"push",
			"pull_request",
			"schedule",
			"workflow_dispatch",
		])
			expect(admits(event, "full")).toBe(true);
		for (const mode of [
			"s15-proof",
			"account-routing-ios-proof",
			"account-routing-android-proof",
			"projects-create-ios-proof",
			"chrome-ios-proof",
			"theme-ios-proof",
		]) {
			expect(admits("workflow_dispatch", mode)).toBe(true);
			expect(admits("push", mode)).toBe(false);
		}
		for (const stage of ["preflight", "setup"]) {
			expect(
				admits("workflow_dispatch", "account-routing-ios-proof", stage),
			).toBe(true);
			for (const mode of [
				"full",
				"s15-proof",
				"account-routing-android-proof",
				"projects-create-ios-proof",
				"theme-ios-proof",
			])
				expect(admits("workflow_dispatch", mode, stage)).toBe(false);
		}
	});
	it("has a discriminating pre-change isolation negative control", () => {
		const oldSelected = Object.entries(legacy)
			.filter(([, guard]) =>
				selects(guard, "workflow_dispatch", "core-audit-only"),
			)
			.map(([name]) => name);
		expect(oldSelected).toEqual(["harness"]);
		expect(selected("workflow_dispatch", "full")).toEqual([
			"harness",
			"mock-relay-contract",
			"docs-commands",
			"web-audit",
			"web-audit-verdict",
			"web-audit-core",
			"maestro-android-build",
			"maestro-android",
		]);
	});
});
