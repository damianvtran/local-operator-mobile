import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const FILE = ".github/workflows/android-play-candidate.yml";
const WORKFLOW_REF = `damianvtran/local-operator-mobile/${FILE}@refs/heads/main`;
const workflow = readFileSync(join(ROOT, FILE), "utf8");
const JOB_SEPARATOR = /\n {2}[\w-]+:\n/;
const STEP_START = /\n(?= {6}- )/;
const RUN_END = /\n(?= {0,9}\S)/;
const AUTO_TRIGGER = /^ {2}(push|pull_request|workflow_call|schedule):/m;
const SOURCE_ACCESS = /environment:|secrets\./;
const STORE_ACCESS =
	/PLAY_SERVICE_ACCOUNT|APPLE_ASC|SUPPLY_|fastlane|gh (release|api)|vars\.RELEASE_PLATFORMS|continue-on-error:/i;
const ACTION = /^[ \t-]+uses: (\S+)$/gm;

const job = (id: string): string => {
	const body = workflow.split(`\n  ${id}:\n`)[1]?.split(JOB_SEPARATOR)[0];
	if (!body) throw new Error(`Missing ${id} job`);
	return body;
};

// Exercise the actual Actions shell blocks, not a second implementation of
// their checks. The synthetic Git remote is reachable only via a test-only
// Git URL rewrite, with no GitHub token or access to the host Git config.
function script(jobText: string, stepNeedle: string): string {
	const step = jobText
		.split(STEP_START)
		.find((part) => part.includes(stepNeedle));
	const run = step?.split("\n        run: |\n")[1]?.split(RUN_END)[0];
	if (!run) throw new Error(`Missing run block for ${stepNeedle}`);
	return run
		.split("\n")
		.map((line) => line.slice(10))
		.join("\n");
}

let home: string;
let remote: string;
let candidate: string;
let dispatch: string;
let newer: string;
let side: string;
let gitEnv: NodeJS.ProcessEnv;

function git(args: string[], cwd = remote): string {
	return execFileSync("git", args, {
		cwd,
		env: gitEnv,
		encoding: "utf8",
	}).trim();
}

beforeAll(() => {
	home = mkdtempSync(
		join(
			process.env.LOCAL_OPERATOR_SCRATCHPAD ??
				process.env.RUNNER_TEMP ??
				tmpdir(),
			"play-candidate-test-",
		),
	);
	remote = join(home, "remote");
	gitEnv = {
		PATH: process.env.PATH,
		HOME: home,
		GIT_CONFIG_GLOBAL: join(home, "test.gitconfig"),
		GIT_CONFIG_SYSTEM: "/dev/null",
		GIT_TERMINAL_PROMPT: "0",
		GIT_ASKPASS: "/bin/false",
		GIT_AUTHOR_NAME: "Candidate Fixture",
		GIT_AUTHOR_EMAIL: "candidate@example.invalid",
		GIT_COMMITTER_NAME: "Candidate Fixture",
		GIT_COMMITTER_EMAIL: "candidate@example.invalid",
	};
	git(["init", "--quiet", "--initial-branch=main", remote], home);
	git(["config", "uploadpack.allowFilter", "true"]);
	git([
		"config",
		"--global",
		`url.file://${remote}.insteadOf`,
		"https://github.com/damianvtran/local-operator-mobile.git",
	]);
	const commit = (message: string) => {
		git(["commit", "--quiet", "--allow-empty", "-m", message]);
		return git(["rev-parse", "HEAD"]);
	};
	candidate = commit("candidate");
	git(["tag", "-am", "annotated candidate", "v1.2.3"]);
	git(["tag", "v1.2.4"]);
	git(["branch", "v1.2.9"]);
	dispatch = commit("main at dispatch");
	newer = commit("main after dispatch");
	git(["tag", "v1.2.5"]);
	git(["switch", "--quiet", "-c", "side"]);
	side = commit("not on main");
	git(["tag", "v1.2.6"]);
});
afterAll(() => {
	if (home) rmSync(home, { recursive: true, force: true });
});

function runStep(run: string, env: NodeJS.ProcessEnv) {
	const temp = mkdtempSync(join(home, "step-"));
	const output = join(temp, "output");
	const githubEnv = join(temp, "env");
	const result = spawnSync("bash", ["-c", run], {
		cwd: ROOT,
		env: {
			...gitEnv,
			RUNNER_TEMP: temp,
			GITHUB_OUTPUT: output,
			GITHUB_ENV: githubEnv,
			...env,
		},
		encoding: "utf8",
	});
	if (result.error) throw result.error;
	return { ...result, output, githubEnv, temp };
}

const resolveCandidate = (overrides: NodeJS.ProcessEnv = {}) =>
	runStep(script(job("source"), "id: pin"), {
		GITHUB_EVENT_NAME: "workflow_dispatch",
		GITHUB_REF: "refs/heads/main",
		GITHUB_WORKFLOW_REF: WORKFLOW_REF,
		GITHUB_WORKFLOW_SHA: dispatch,
		GITHUB_SHA: dispatch,
		TAG: "v1.2.3",
		EXPECTED_SHA: candidate,
		...overrides,
	});

describe("Android Play candidate source gate", () => {
	it.each(["v1.2.3", "v1.2.4"])(
		"pins %s to its commit (no working tree)",
		(TAG) => {
			const run = resolveCandidate({ TAG });
			expect(run.status, run.stderr).toBe(0);
			expect(readFileSync(run.output, "utf8")).toBe(`sha=${candidate}\n`);
			expect(
				existsSync(join(run.temp, "candidate-source.git", "objects")),
			).toBe(true);
			expect(existsSync(join(run.temp, "candidate-source.git", ".git"))).toBe(
				false,
			);
		},
	);

	it.each([
		{ GITHUB_EVENT_NAME: "push" },
		{ GITHUB_REF: "refs/heads/Main" },
		{ GITHUB_REF: "refs/heads/side" },
		{ GITHUB_REF: "refs/tags/v1.2.3" },
		{ GITHUB_WORKFLOW_REF: WORKFLOW_REF.replace("/main", "/side") },
		{ GITHUB_WORKFLOW_SHA: "0".repeat(40) },
		{ TAG: "v01.2.3" },
		{ TAG: "v1.2.3-rc.1" },
		{ TAG: "refs/tags/v1.2.3" },
		{ TAG: "v1.2.3\nsha=bad" },
		{ EXPECTED_SHA: "abcdef" },
		{ EXPECTED_SHA: "A".repeat(40) },
	])("rejects invalid context/input before fetching: %j", (overrides) => {
		const run = resolveCandidate(overrides);
		expect(run.status).toBe(1);
		expect(existsSync(run.output)).toBe(false);
		expect(existsSync(join(run.temp, "candidate-source.git"))).toBe(false);
	});

	it("rejects a branch name even if it looks like a valid release tag", () => {
		const run = resolveCandidate({ TAG: "v1.2.9" });
		expect(run.stderr).toContain("couldn't find remote ref refs/tags/v1.2.9");
		expect(run.status).not.toBe(0);
		expect(existsSync(run.output)).toBe(false);
	});

	it("rejects an annotated tag's object SHA, even though it names the right tag", () => {
		const run = resolveCandidate({
			EXPECTED_SHA: git(["rev-parse", "refs/tags/v1.2.3"]),
		});
		expect(run.status).toBe(1);
		expect(run.stdout).toContain("does not match expected_sha");
		expect(existsSync(run.output)).toBe(false);
	});

	it("rejects tags on a side branch or added to main after dispatch", () => {
		for (const [TAG, EXPECTED_SHA] of [
			["v1.2.5", newer],
			["v1.2.6", side],
		]) {
			const run = resolveCandidate({ TAG, EXPECTED_SHA });
			expect(run.status).toBe(1);
			expect(run.stdout).toContain("not on dispatched main");
			expect(existsSync(run.output)).toBe(false);
		}
	});
});

const credentialNames = [
	"ANDROID_KEYSTORE_BASE64",
	"ANDROID_KEYSTORE_PASSWORD",
	"ANDROID_KEY_ALIAS",
	"ANDROID_KEY_PASSWORD",
	"GOOGLE_SERVICES_JSON_BASE64",
];
const fixtureConfig = (pkg: string) =>
	Buffer.from(
		JSON.stringify({
			project_info: {
				project_number: "31415926",
				project_id: "fixture-project",
			},
			client: [
				{
					client_info: {
						mobilesdk_app_id: "1:31415926:android:123abc",
						android_client_info: { package_name: pkg },
					},
					api_key: [{ current_key: "synthetic-not-a-key" }],
				},
			],
		}),
	).toString("base64");
function checkCredentials(overrides: NodeJS.ProcessEnv) {
	return runStep(script(job("build"), "Require signing and FCM config"), {
		...Object.fromEntries(
			credentialNames.map((name) => [name, "synthetic-never-logged"]),
		),
		GOOGLE_SERVICES_JSON_BASE64: fixtureConfig("com.localoperator.mobile"),
		...overrides,
	});
}

describe("Android Play candidate build boundary", () => {
	it("allows signing + app FCM config without any Play service account", () => {
		const run = checkCredentials({});
		expect(run.status, run.stderr).toBe(0);
		expect(readFileSync(run.githubEnv, "utf8")).toBe(
			`GOOGLE_SERVICES_JSON_PATH=${join(run.temp, "google-services.json")}\n`,
		);
		expect(run.stdout).not.toContain("synthetic-never-logged");
	});

	it.each(credentialNames)(
		"fails before materializing FCM if %s is blank",
		(name) => {
			const run = checkCredentials({ [name]: " " });
			expect(run.status).toBe(1);
			expect(run.stderr).toContain(name);
			expect(existsSync(run.githubEnv)).toBe(false);
		},
	);

	it("rejects FCM config registered for another package", () => {
		const run = checkCredentials({
			GOOGLE_SERVICES_JSON_BASE64: fixtureConfig("com.example.other"),
		});
		expect(run.status).toBe(1);
		expect(run.stderr).toContain("no client for com.localoperator.mobile");
		expect(existsSync(run.githubEnv)).toBe(false);
	});

	it("keeps credentials and the only artifact upload behind the main-only gate", () => {
		const build = job("build");
		expect(workflow).toContain("\non:\n  workflow_dispatch:\n");
		expect(workflow).not.toMatch(AUTO_TRIGGER);
		expect(workflow).toContain("\npermissions:\n  contents: read\n");
		expect(job("source")).not.toMatch(SOURCE_ACCESS);
		expect(build).toContain("\n    environment: release\n");
		expect(build).toContain("needs: source");
		expect(build).toContain("github.ref == 'refs/heads/main'");
		expect(build).toContain("needs.source.result == 'success'");
		expect(build).toContain(`ref: \${{ needs.source.outputs.sha }}`);
		expect(build).toContain("persist-credentials: false");
		expect(build).not.toMatch(STORE_ACCESS);
		expect([...workflow.matchAll(ACTION)].map((match) => match[1])).toEqual([
			"actions/checkout@v7",
			"actions/setup-node@v7",
			"pnpm/action-setup@v6",
			"actions/setup-java@v6",
			"actions/upload-artifact@v7",
		]);
	});
});
