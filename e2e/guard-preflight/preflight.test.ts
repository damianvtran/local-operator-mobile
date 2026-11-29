// Node-only tests: deliberately outside the default Vitest/merge suite.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
	IOS_NAME,
	IOS_RUN,
	iosInputs,
	REPO,
	SOURCE_SHA,
	verifyIosMetadata,
} from "./provenance.ts";
import { assertJournal, checkList, runSocketPreflight } from "./socket.ts";

const intended = iosInputs({
	runId: IOS_RUN,
	artifactName: IOS_NAME,
	sha256: "a".repeat(64),
	sourceSha: SOURCE_SHA,
});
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
