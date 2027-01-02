// Run with Node 24 on the workflow's protected-main checkout, before installing
// any dependencies. All data from the tag run is treated as input, never code.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, openAsBlob } from "node:fs";
import { join } from "node:path";
import {
	inspectProduction,
	submitProduction,
} from "./android-play-production.ts";
import { validateAppStoreNotes } from "./app-store-notes.ts";

const repo = "damianvtran/local-operator-mobile";
const stable = /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
const digestPattern = /^sha256:[0-9a-f]{64}$/;
const positive = /^[1-9]\d*$/;
const shaPattern = /^[a-f0-9]{40}$/;
const git = (...args: string[]) =>
	execFileSync("git", args, { encoding: "utf8" });
function env(name: string) {
	const value = process.env[name];
	assert(value, `Missing ${name}.`);
	return value;
}
function report(line: string) {
	console.log(line);
	appendFileSync(env("GITHUB_STEP_SUMMARY"), `${line}\n\n`);
}

async function github<T>(path: string, upload?: Blob): Promise<T> {
	const method = upload ? "POST" : "GET";
	const host = upload ? "uploads" : "api";
	const response = await fetch(
		`https://${host}.github.com/repos/${repo}/${path}`,
		{
			method,
			redirect: "error",
			body: upload,
			headers: {
				Authorization: `Bearer ${env("GH_TOKEN")}`,
				"Content-Type": "application/octet-stream",
			},
		},
	);
	assert(
		response.ok,
		`GitHub ${method} ${path} failed: HTTP ${response.status}.`,
	);
	return (await response.json()) as T;
}

async function source() {
	const id = env("RELEASE_RUN_ID");
	const sha = env("GITHUB_SHA");
	const operation = env("PLAY_OPERATION");
	const event = env("GITHUB_EVENT_NAME");
	assert(
		env("GITHUB_REF") === "refs/heads/main" &&
			env("GITHUB_REF_PROTECTED") === "true" &&
			env("GITHUB_WORKFLOW_REF") ===
				`${repo}/.github/workflows/android-play-release.yml@refs/heads/main` &&
			env("GITHUB_WORKFLOW_SHA") === sha &&
			git("rev-parse", "HEAD").trim() === sha,
		"Expected protected main workflow and checkout.",
	);
	assert(
		positive.test(id) &&
			((event === "workflow_run" && operation === "automatic") ||
				(event === "workflow_dispatch" &&
					(operation === "verify" || operation === "retry"))),
		"Unexpected event, operation or Release run ID.",
	);
	const path = `actions/runs/${id}`;
	const run = await github<{
		path: string;
		event: string;
		status: string;
		head_repository: { full_name: string };
		head_branch: string;
		head_sha: string;
	}>(path);
	const { head_branch: tag, head_sha: commit } = run;
	assert(
		run.path === ".github/workflows/release.yml" &&
			run.event === "push" &&
			run.status === "completed" &&
			run.head_repository.full_name === repo &&
			stable.test(tag) &&
			shaPattern.test(commit),
		"Expected a completed Release tag push from this repository.",
	);
	assert(
		git("rev-parse", "--verify", `refs/tags/${tag}^{commit}`).trim() ===
			commit &&
			git("rev-list", "--first-parent", "HEAD").split("\n").includes(commit),
		"Release tag is not the original commit on main.",
	);
	// App Review can fail after publication. Conversely a dry run or a
	// similarly named workflow returning success is not proof of publication.
	type Job = { name: string; conclusion: string };
	const jobs: Job[] = [];
	for (let page = 1; ; page++) {
		const result = await github<{ total_count: number; jobs: Job[] }>(
			`${path}/jobs?filter=latest&per_page=100&page=${page}`,
		);
		jobs.push(...result.jobs);
		if (jobs.length === result.total_count) break;
		assert(
			result.jobs.length && jobs.length < result.total_count,
			"Incomplete Release job list.",
		);
	}
	for (const name of [
		"Full gate / CI Gate",
		"GitHub Release, then the stores",
	]) {
		const matching = jobs.filter((j) => j.name === name);
		assert(
			matching.length === 1 && matching[0]?.conclusion === "success",
			`Release prerequisite failed: ${name}.`,
		);
	}
	const version = tag.slice(1);
	const counter = git("show", `${commit}:release/build-number.txt`).trim();
	assert(
		positive.test(counter) && Number.isSafeInteger(Number(counter)),
		"Invalid release versionCode.",
	);
	const notes = validateAppStoreNotes(
		git("show", `${commit}:release/app-store-notes.md`),
		{ expectedVersion: version },
	);
	report(`## Android ${tag} (${counter}) · ${commit} · Release run ${id}`);
	return {
		tag,
		version,
		commit,
		code: Number(counter),
		// Play allows 500 characters per locale; never truncate a sentence.
		notes: notes.body.length <= 500 ? notes.body : notes.summary,
		operation,
	};
}

type Asset = { name: string; state: string; digest: string; size: number };
type Release = {
	id: number;
	tag_name: string;
	draft: boolean;
	prerelease: boolean;
	assets: Asset[];
};
function find(release: Release, name: string) {
	const matches = release.assets.filter((a) => a.name === name);
	const [asset] = matches;
	assert(
		!matches.length ||
			(matches.length === 1 &&
				asset?.state === "uploaded" &&
				asset.size > 0 &&
				digestPattern.test(asset.digest)),
		`Incomplete or ambiguous release asset: ${name}.`,
	);
	return asset;
}
async function releaseFor(tag: string, expected?: number) {
	const release = await github<Release>(`releases/tags/${tag}`);
	assert(
		release.tag_name === tag &&
			release.draft === false &&
			release.prerelease === false &&
			Number.isSafeInteger(release.id) &&
			release.id > 0 &&
			(expected === undefined || release.id === expected) &&
			find(release, `local-operator-${tag.slice(1)}.ipa`),
		"Expected the same published stable GitHub Release with its IPA.",
	);
	return release;
}

async function candidate(version: string, ext: "apk" | "aab") {
	const file = await openAsBlob(
		join(env("RUNNER_TEMP"), "candidate", `app-release.${ext}`),
	);
	const hash = createHash("sha256");
	for await (const chunk of file.stream()) hash.update(chunk);
	const digest = hash.digest("hex");
	assert(
		file.size && digest === env(`${ext.toUpperCase()}_DIGEST`),
		`Candidate ${ext} SHA-256 mismatch.`,
	);
	return { file, digest, name: `local-operator-${version}.${ext}` };
}

async function main() {
	const phase = process.argv[2];
	assert(
		phase === "inspect" || phase === "publish",
		"Expected inspect or publish.",
	);
	const { tag, version, commit, code, notes, operation } = await source();
	const verify = operation === "verify";
	assert(!verify || phase === "inspect", "Verification never publishes.");
	const release = await releaseFor(tag);
	const state = await inspectProduction(code, report);
	if (state.active || verify) {
		assert(state.active, "No matching production submission.");
		// A manual release may deliberately have published only the APK. Do
		// not backfill, replace assets or open an edit for an active release.
		const apk = find(release, `local-operator-${version}.apk`);
		const aab = find(release, `local-operator-${version}.aab`);
		assert(
			apk,
			"Already submitted but public APK is missing. Inspect manually.",
		);
		report(
			`Already submitted. APK ${apk.digest}; AAB ${aab?.digest ?? "not attached"}. No writes.`,
		);
		return;
	}
	assert(
		commit === env("GITHUB_SHA") &&
			git("rev-parse", "refs/remotes/origin/main").trim() === commit,
		"New submissions require the tag at the protected main tip.",
	);
	if (phase === "inspect") {
		appendFileSync(env("GITHUB_OUTPUT"), `tag=${tag}\nrelease=${release.id}\n`);
		return;
	}
	assert(
		tag === env("RELEASE_TAG") && String(release.id) === env("RELEASE_ID"),
		"Release changed after inspection.",
	);
	const apk = await candidate(version, "apk");
	const aab = await candidate(version, "aab");
	const assets = [apk, aab];
	function missing(current: Release) {
		return assets.filter(({ name, digest, file }) => {
			const asset = find(current, name);
			assert(
				!asset ||
					(asset.digest === `sha256:${digest}` && asset.size === file.size),
				`Refusing to replace ${name}; retry the original failed jobs.`,
			);
			return !asset;
		});
	}
	// Resolve the live tag again after the build and just before commit. Never
	// move, replace or create a Release or ref, even during recovery.
	function checkRefs() {
		const ref = `refs/tags/${tag}`;
		const remote = git(
			"ls-remote",
			`https://github.com/${repo}.git`,
			"refs/heads/main",
			ref,
			`${ref}^{}`,
		);
		const refs = new Map(
			remote
				.trim()
				.split("\n")
				.map((line) => {
					const [sha, name] = line.split("\t");
					return [name, sha] as const;
				}),
		);
		assert(
			refs.get("refs/heads/main") === commit &&
				(refs.get(`${ref}^{}`) ?? refs.get(ref)) === commit,
			"Canonical tag or main moved; stopping.",
		);
	}
	async function recheck() {
		checkRefs();
		assert(
			!missing(await releaseFor(tag, release.id)).length,
			"Missing signed GitHub assets.",
		);
	}
	checkRefs();
	for (const { name, file } of missing(release)) {
		await github(`releases/${release.id}/assets?name=${name}`, file);
	}
	await recheck();
	for (const asset of assets)
		report(`Verified ${asset.name} sha256:${asset.digest}`);
	await submitProduction({
		code,
		version,
		notes,
		previous: state.codes,
		bundle: aab.file,
		digest: aab.digest,
		report,
		recheck,
	});
}

main().catch((error) => {
	const message =
		error instanceof Error ? error.message : "Unknown publication error.";
	// Suppress server response bodies and nested errors, including malformed JSON.
	const safe = error instanceof SyntaxError ? "Invalid API response." : message;
	console.error(`::error::${safe}`);
	appendFileSync(
		env("GITHUB_STEP_SUMMARY"),
		`Stopped: ${safe} Check production with verify before retrying.\n`,
	);
	process.exitCode = 1;
});
