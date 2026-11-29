// Node-only tests: deliberately outside the default Vitest/merge suite.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	symlinkSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
	IOS_NAME,
	IOS_RUN,
	REPO,
	SOURCE_SHA,
	verifyIosMetadata,
} from "./provenance.ts";
import { verifiedFiles } from "./run.ts";
import { assertJournal, checkList, runSocketPreflight } from "./socket.ts";

const intended = {
	runId: IOS_RUN,
	artifactName: IOS_NAME,
	sha256: "a".repeat(64),
	sourceSha: SOURCE_SHA,
};
const run = {
	id: Number(IOS_RUN),
	path: ".github/workflows/ios.yml",
	event: "push",
	status: "completed",
	conclusion: "success",
	head_sha: SOURCE_SHA,
	head_branch: "main",
	repository: { full_name: REPO },
	head_repository: { full_name: REPO },
};
const metadataArtifact = {
	id: 15248987237,
	name: IOS_NAME,
	expired: false,
	expires_at: "2026-12-12T04:58:55Z",
	digest: `sha256:${intended.sha256}`,
	workflow_run: { id: Number(IOS_RUN), head_sha: SOURCE_SHA },
};
const listing = { total_count: 1, artifacts: [metadataArtifact] };
const now = Date.parse("2026-11-29T06:00:00Z");
const message = (pattern: string) => ({ message: new RegExp(pattern) });

function isolated(t: TestContext) {
	const dir = realpathSync(
		mkdtempSync(join(tmpdir(), "guard-preflight-test-")),
	);
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	// Neither the disposable Git fixture nor the CLI should inherit operator
	// credentials, Git settings, Node preload options or Local Operator config.
	const env = {
		PATH: process.env.PATH,
		HOME: dir,
		LOCAL_OPERATOR_CONFIG_DIR: join(dir, "config"),
		GIT_CONFIG_SYSTEM: "/dev/null",
		GIT_TERMINAL_PROMPT: "0",
	};
	const git = (cwd: string, ...args: string[]) =>
		execFileSync("git", args, { cwd, env, stdio: "pipe" });
	return { dir, env, git };
}

test("attestation compares raw bytes and closes fixture paths", (t) => {
	const { dir, git } = isolated(t);
	const corpus = join(dir, "corpus");
	const path = join(corpus, "body.json");
	const expected = '{"fixture": "one"}\n';
	mkdirSync(corpus);
	writeFileSync(path, expected);
	git(dir, "init", "--quiet", "--object-format=sha1");
	git(dir, "add", "--", "corpus");
	git(
		dir,
		"-c",
		"user.name=Guard fixture",
		"-c",
		"user.email=fixture@example.invalid",
		"commit",
		"--quiet",
		"-m",
		"Synthetic fixture",
	);
	const sha = git(dir, "rev-parse", "HEAD").toString("utf8").trim();
	const check = () => verifiedFiles(dir, sha, ["corpus"]);
	assert.deepEqual(
		check().get(pathToFileURL(path).href),
		Buffer.from(expected),
	);

	writeFileSync(path, '{"fixture": "two"}\n');
	assert.throws(check, message("checkout bytes do not match"));
	writeFileSync(path, expected);
	const extra = join(corpus, "extra.json");
	writeFileSync(extra, "{}\n");
	assert.throws(check, message("unexpected file in closed checkout tree"));
	unlinkSync(extra);

	const other = join(dir, "ordinary.json");
	writeFileSync(other, expected);
	unlinkSync(path);
	symlinkSync(other, path);
	assert.throws(check, message("checkout file type or path mismatch"));
});

test("dispatch refuses bad inputs without printing event data or a receipt", (t) => {
	const { dir, env, git } = isolated(t);
	const repo = fileURLToPath(new URL("../../", import.meta.url));
	const sha = git(repo, "rev-parse", "HEAD").toString("utf8").trim();
	const bootstrap = git(
		repo,
		"--no-replace-objects",
		"cat-file",
		"blob",
		`${sha}:e2e/guard-preflight/run.ts`,
	);
	const sentinel = "SYNTHETIC_GUARD_INPUT";
	const eventPath = join(dir, `${sentinel}.json`);
	const context = {
		...env,
		GITHUB_ACTIONS: "true",
		GITHUB_EVENT_NAME: "workflow_dispatch",
		GITHUB_WORKFLOW_REF: `${REPO}/.github/workflows/guard-native-preflight.yml@refs/heads/test/guard`,
		GITHUB_SHA: sha,
		GITHUB_WORKFLOW_SHA: sha,
	};
	const badEvents = [
		[undefined, "dispatch event file is required"],
		["", "dispatch event file is unreadable or invalid JSON"],
		[
			`{"inputs":"${sentinel}`,
			"dispatch event file is unreadable or invalid JSON",
		],
		[JSON.stringify({ note: sentinel }), "dispatch inputs must be an object"],
		[
			JSON.stringify({ inputs: { [sentinel]: sentinel } }),
			"unknown dispatch input field",
		],
		[
			JSON.stringify({
				inputs: { native_source_sha: SOURCE_SHA },
				note: sentinel,
			}),
			"platform: name ios or android explicitly",
		],
		[
			JSON.stringify({
				inputs: { platform: [sentinel], native_source_sha: SOURCE_SHA },
			}),
			"platform: name ios or android explicitly",
		],
		[
			JSON.stringify({
				inputs: {
					platform: "ios",
					native_source_sha: SOURCE_SHA,
					native_run_id: sentinel,
				},
			}),
			"native_run_id: expected the pinned iOS push run",
		],
		[
			JSON.stringify({
				inputs: {
					platform: "ios",
					native_source_sha: SOURCE_SHA,
					native_run_id: IOS_RUN,
					native_artifact_name: IOS_NAME,
					native_artifact_sha256: sentinel,
				},
			}),
			"native_artifact_sha256: expected 64 lowercase hex digits",
		],
	] as const;
	for (const [body, diagnostic] of badEvents) {
		if (body) writeFileSync(eventPath, body);
		const result = spawnSync(
			process.execPath,
			["--input-type=module-typescript", "-"],
			{
				cwd: repo,
				input: bootstrap,
				encoding: "utf8",
				env:
					body === undefined
						? context
						: { ...context, GITHUB_EVENT_PATH: eventPath },
			},
		);
		assert.equal(result.status, 1, diagnostic);
		assert.equal(result.stdout, "", diagnostic);
		assert.equal(
			result.stderr.trim(),
			`Guard native preflight failed: ${diagnostic}`,
		);
		assert(!result.stderr.includes(sentinel));
	}
});

test("iOS provenance rejects stale source, wrong digest and merge-ref metadata", () => {
	assert.deepEqual(verifyIosMetadata(intended, run, listing, now).compiled, {
		kind: "head",
		sha: SOURCE_SHA,
	});
	assert.throws(
		() =>
			verifyIosMetadata(
				intended,
				{ ...run, head_sha: "0".repeat(40) },
				listing,
				now,
			),
		message("STALE OR UNRELATED BUILD"),
	);
	assert.throws(
		() =>
			verifyIosMetadata(
				{ ...intended, sha256: "b".repeat(64) },
				run,
				listing,
				now,
			),
		message("artifact digest .* differs"),
	);
	assert.throws(
		() =>
			verifyIosMetadata(
				intended,
				{ ...run, event: "pull_request" },
				listing,
				now,
			),
		message("expected a main push"),
	);
});

test("iOS provenance fails closed on missing, partial and expired metadata", () => {
	assert.throws(
		() =>
			verifyIosMetadata(
				intended,
				run,
				{ total_count: 2, artifacts: listing.artifacts },
				now,
			),
		message("incomplete listing"),
	);
	assert.throws(
		() =>
			verifyIosMetadata(intended, run, { total_count: 0, artifacts: [] }, now),
		message("exactly one live artifact"),
	);
	assert.throws(
		() =>
			verifyIosMetadata(
				intended,
				run,
				listing,
				Date.parse(metadataArtifact.expires_at),
			),
		message("expiry .* past"),
	);
	assert.throws(
		() =>
			verifyIosMetadata(intended, { ...run, run_attempt: -1 }, listing, now),
		message("invalid run attempt"),
	);
});

test("sessions observation distinguishes malformed shape from absent capability", () => {
	const old = {
		sessions: [{ session_id: "fixture" }],
		degraded: [],
		capabilities: {},
	};
	assert.equal(checkList(old, false, "idle"), 1);
	assert.throws(
		() => checkList({ ...old, sessions: null }, false, "idle"),
		message("seed missing or malformed"),
	);
	assert.throws(
		() =>
			checkList({ ...old, capabilities: {}, sessions: [] }, true, "mounted"),
		message("unexpected Guard capability"),
	);
	assert.throws(
		() =>
			checkList(
				{ ...old, capabilities: { features: { guard: 0 } } },
				false,
				"idle",
			),
		message("unexpected Guard capability"),
	);
});

test("actual socket rows, refusals, teardown, and missing-journal controls", async () => {
	const result = await runSocketPreflight();
	assert.deepEqual(
		result.rows.map(({ label }) => label),
		[
			"team-share-revoke",
			"team-decline",
			"team-refusals",
			"guard-non-team-owner",
			"guard-non-team-admin",
			"guard-non-team-member",
			"no-capability",
			"driver-404-control",
		],
	);
	assert(
		result.rows.every(
			(row) => !row.cleanup.listening && row.cleanup.connections === 0,
		),
	);
	const noGuard = result.rows.find(({ label }) => label === "no-capability");
	const driver = result.rows.find(
		({ label }) => label === "driver-404-control",
	);
	assert(noGuard && driver);
	assert.equal(noGuard.sse.guard, "absent");
	assert.deepEqual(driver.guard, []);
	assert.equal(driver.full.at(-1)?.status, 404);
	assert.equal(driver.full.at(-1)?.path, "/api/guard");
	assert.equal(result.negativeControl.rejected, true);
	assert.throws(
		() => assertJournal("missing", undefined, driver.full),
		message("full journal missing"),
	);
	assert.throws(
		() => assertJournal("truncated", noGuard.full, driver.full),
		message("full journal row count"),
	);
	const changed = driver.full.map((row) =>
		row.path === "/api/guard" ? { ...row, status: 200 } : row,
	);
	assert.throws(
		() => assertJournal("wrong status", changed, driver.full),
		message("full journal row \\d+ mismatch"),
	);
});
