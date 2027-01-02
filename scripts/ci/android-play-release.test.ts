import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const file = (name: string) => fileURLToPath(new URL(name, import.meta.url));
const repo = "damianvtran/local-operator-mobile";
const home = mkdtempSync(
	join(
		process.env.LOCAL_OPERATOR_SCRATCHPAD ??
			process.env.RUNNER_TEMP ??
			tmpdir(),
		"play-release-",
	),
);
const remote = join(home, "origin");
const checkout = join(home, "checkout");
const summary = "You can now choose a background for your chats.";
const notes = `${summary}\n\n- Choose a photo or an animation.`;
const sensitive = /play-fixture|github-fixture|sensitive error/;
const base: NodeJS.ProcessEnv = {
	NODE_ENV: "test",
	PATH: process.env.PATH,
	HOME: home,
	GIT_CONFIG_SYSTEM: "/dev/null",
	GIT_TERMINAL_PROMPT: "0",
	GIT_ASKPASS: "/bin/false",
	GIT_AUTHOR_NAME: "Test",
	GIT_AUTHOR_EMAIL: "test@example.invalid",
	GIT_COMMITTER_NAME: "Test",
	GIT_COMMITTER_EMAIL: "test@example.invalid",
};
function git(...args: string[]) {
	return execFileSync("git", args, {
		cwd: remote,
		env: base,
		encoding: "utf8",
	}).trim();
}
let commit: string;
beforeAll(() => {
	mkdirSync(remote);
	git("init", "-q", "-b", "main");
	git(
		"config",
		"--global",
		`url.file://${remote}.insteadOf`,
		`https://github.com/${repo}.git`,
	);
	mkdirSync(join(remote, "release"));
	writeFileSync(join(remote, "release/build-number.txt"), "300\n");
	writeFileSync(
		join(remote, "release/app-store-notes.md"),
		`---\nversion: 1.2.3\n---\n\n${notes}\n`,
	);
	git("add", "release");
	git("commit", "-qm", "fixture");
	git("tag", "-am", "stable", "v1.2.3");
	commit = git("rev-parse", "HEAD");
	// The source is read-only throughout. Give each attempt fresh staging and log files.
	git("clone", "-q", "--no-local", remote, checkout);
});
afterAll(() => rmSync(home, { recursive: true, force: true }));

function run(
	scenario: string,
	phase = "publish",
	operation = "automatic",
	overrides: Partial<NodeJS.ProcessEnv> = {},
) {
	const cwd = mkdtempSync(join(home, "job-"));
	mkdirSync(join(cwd, "candidate"));
	for (const ext of ["aab", "apk"])
		writeFileSync(join(cwd, `candidate/app-release.${ext}`), ext);
	const sha = (text: string) => createHash("sha256").update(text).digest("hex");
	const result = spawnSync(
		process.execPath,
		[
			"--import",
			file("./fixtures/android-play-api.ts"),
			file("./android-play-release.ts"),
			phase,
		],
		{
			cwd: checkout,
			encoding: "utf8",
			env: {
				...base,
				PLAY_OPERATION: operation,
				RELEASE_RUN_ID: "123",
				SCENARIO: scenario,
				RUNNER_TEMP: cwd,
				GH_TOKEN: "github-fixture",
				PLAY_TOKEN: "play-fixture",
				GITHUB_SHA: commit,
				GITHUB_WORKFLOW_SHA: commit,
				GITHUB_REF: "refs/heads/main",
				GITHUB_REF_PROTECTED: "true",
				GITHUB_WORKFLOW_REF: `${repo}/.github/workflows/android-play-release.yml@refs/heads/main`,
				GITHUB_EVENT_NAME:
					operation === "automatic" ? "workflow_run" : "workflow_dispatch",
				GITHUB_STEP_SUMMARY: join(cwd, "summary"),
				GITHUB_OUTPUT: join(cwd, "output"),
				RELEASE_TAG: "v1.2.3",
				RELEASE_ID: "9",
				AAB_DIGEST: sha("aab"),
				APK_DIGEST: sha("apk"),
				...overrides,
			},
		},
	);
	const read = (name: string) =>
		existsSync(join(cwd, name)) ? readFileSync(join(cwd, name), "utf8") : "";
	const requests = read("requests");
	const writes = requests
		.split("\n")
		.filter((line) => line && !line.startsWith("GET "));
	expect(result.stdout + result.stderr + read("summary")).not.toMatch(
		sensitive,
	);
	return { ...result, read, requests, writes };
}

describe("Android Play production", () => {
	it("accepts a published tag even if the later Apple review failed", () => {
		const r = run("clean", "inspect");
		expect(r.status, r.stderr).toBe(0);
		expect(r.read("output")).toBe("tag=v1.2.3\nrelease=9\n");
		expect(r.writes).toEqual([]);
	});
	it.each(["clean", "retry"])(
		"publishes exact signed files once, preserving legacy artifacts: %s",
		(scenario) => {
			const r = run(
				scenario,
				"publish",
				scenario === "retry" ? "retry" : "automatic",
			);
			expect(r.status, r.stderr).toBe(0);
			expect(
				r.writes.filter((s) => s.includes("/releases/9/assets")),
			).toHaveLength(scenario === "retry" ? 0 : 2);
			expect(JSON.parse(r.read("track"))).toEqual({
				track: "production",
				releases: [
					{
						name: "1.2.3",
						versionCodes: ["300", "112"],
						status: "completed",
						releaseNotes: [{ language: "en-US", text: notes }],
					},
				],
			});
			expect(r.writes.filter((s) => s.includes(":commit"))).toHaveLength(1);
			expect(r.read("summary")).toContain("Confirmed production submission");
		},
	);
	it.each(["automatic", "verify", "retry"])(
		"recognizes an active manual submission, GET only (%s)",
		(operation) => {
			const r = run("manual", "inspect", operation);
			expect(r.status, r.stderr).toBe(0);
			expect(r.read("summary")).toContain("AAB not attached");
			expect(r.read("output")).toBe("");
			expect(r.writes).toEqual([]);
		},
	);
	it.each(["clean", "pending", "ready", "newer", "denied"])(
		"verification never opens edits even on failure: %s",
		(scenario) => {
			const r = run(scenario, "inspect", "verify");
			expect(r.status).toBe(1);
			expect(r.writes).toEqual([]);
		},
	);
	it.each([
		"wrong-source",
		"impostor",
		"failed",
		"draft",
		"pending",
		"conflict",
		"ready",
		"newer",
		"denied",
	])("refuses unsafe publication before any write: %s", (scenario) => {
		const r = run(scenario);
		expect(r.status).toBe(1);
		expect(r.writes).toEqual([]);
	});
	it.each([
		{ GITHUB_REF: "refs/tags/v1.2.3" },
		{ GITHUB_REF_PROTECTED: "false" },
		{ GITHUB_WORKFLOW_REF: "other" },
		{ RELEASE_RUN_ID: "123/.." },
		{ RELEASE_ID: "8" },
		{ APK_DIGEST: "changed" },
		{ AAB_DIGEST: "changed" },
	])("fails closed for context, identity or byte drift: %j", (override) => {
		const r = run("clean", "publish", "retry", override);
		expect(r.status).toBe(1);
		expect(r.writes).toEqual([]);
	});
	it.each(["duplicate", "staged", "tampered", "race"])(
		"does not commit a conflicting edit: %s",
		(scenario) => {
			const r = run(scenario);
			expect(r.status).toBe(1);
			expect(r.requests).toContain("/edits/42/tracks/production");
			expect(r.requests).not.toContain(":commit");
			if (scenario === "duplicate" || scenario === "staged")
				expect(r.requests).not.toContain("uploadType=media");
		},
	);
	it.each(["beta-draft", "beta-unsent", "late-draft", "late-unsent"])(
		"blocks app-wide pending changes on a lower-code beta: %s",
		(scenario) => {
			const r = run(scenario);
			expect(r.status).toBe(1);
			expect(r.stderr).toContain("non-production");
			expect(r.requests).not.toContain(":commit");
			const late = scenario.startsWith("late-");
			expect(r.requests.split("/edits/42/tracks\n").length - 1).toBe(
				late ? 2 : 1,
			);
			expect(r.requests.includes("uploadType=media")).toBe(late);
			if (scenario.endsWith("unsent"))
				expect(r.requests).toContain("/tracks/beta/releases");
		},
	);
	it.each(["lost", "stale"])(
		"never replays an ambiguous commit: %s",
		(scenario) => {
			const r = run(scenario);
			expect(r.status).toBe(1);
			expect(r.writes.filter((s) => s.includes(":commit"))).toHaveLength(1);
			expect(r.read("summary")).not.toContain(
				"Confirmed production submission",
			);
		},
	);
});
