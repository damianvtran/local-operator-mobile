// Node --import shim for the real publication CLI. Only fetch is replaced;
// Git source pins, files, upload bytes, hashing and workflow outputs are real.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFileSync } from "node:fs";
import { join } from "node:path";

const log = (name: string) => join(process.env.RUNNER_TEMP ?? "", name);

const scenario = process.env.SCENARIO;
const gh = "/repos/damianvtran/local-operator-mobile/";
const app = "/androidpublisher/v3/applications/com.localoperator.mobile";
const sha = (text: string) =>
	`sha256:${createHash("sha256").update(text).digest("hex")}`;
const asset = (ext: string, bytes: string) => ({
	name: `local-operator-1.2.3.${ext}`,
	state: "uploaded",
	size: bytes.length,
	digest: sha(bytes),
});
const assets = [asset("ipa", "ipa")];
if (["manual", "retry", "conflict", "ready", "newer"].includes(scenario ?? ""))
	assets.push(asset("apk", scenario === "conflict" ? "other" : "apk"));
if (scenario === "retry") assets.push(asset("aab", "aab"));
const production = (state: string, ...codes: number[]) => ({
	track: "production",
	releaseLifecycleState: `RELEASE_LIFECYCLE_STATE_${state}`,
	activeArtifacts: codes.map((versionCode) => ({ versionCode })),
});
const edit = { id: "42" };
let committed = false;
let inspections = 0;
let inventories = 0;
globalThis.fetch = async (input, init) => {
	const req = new Request(input, init);
	const { pathname, search, hostname, searchParams } = new URL(req.url);
	const path = pathname + search;
	appendFileSync(log("requests"), `${req.method} ${path}\n`);
	const json = Response.json;
	assert.equal(req.redirect, "error");
	if (hostname === "api.github.com" || hostname === "uploads.github.com") {
		assert.equal(req.headers.get("Authorization"), "Bearer github-fixture");
		if (path === `${gh}actions/runs/123`)
			return json({
				path:
					scenario === "impostor"
						? ".github/workflows/other.yml"
						: ".github/workflows/release.yml",
				head_repository: { full_name: "damianvtran/local-operator-mobile" },
				head_branch: "v1.2.3",
				head_sha:
					scenario === "wrong-source" ? "a".repeat(40) : process.env.GITHUB_SHA,
				event: "push",
				status: "completed",
				conclusion: "failure",
			});
		if (path.startsWith(`${gh}actions/runs/123/jobs?`))
			return json({
				total_count: 2,
				jobs: [
					searchParams.get("page") === "1"
						? { name: "Full gate / CI Gate", conclusion: "success" }
						: {
								name: "GitHub Release, then the stores",
								conclusion: scenario === "failed" ? "skipped" : "success",
							},
				],
			});
		if (path === `${gh}releases/tags/v1.2.3`)
			return json({
				id: 9,
				tag_name: "v1.2.3",
				draft: scenario === "draft",
				prerelease: false,
				assets,
			});
		assert.equal(hostname, "uploads.github.com");
		assert.equal(pathname, `${gh}releases/9/assets`);
		const content = await req.text();
		const next = asset(content, content);
		assert.equal(searchParams.get("name"), next.name);
		assets.push(next);
		return json(next);
	}
	assert.equal(hostname, "androidpublisher.googleapis.com");
	assert.equal(req.headers.get("Authorization"), "Bearer play-fixture");
	if (path === `${app}/tracks/production/releases`) {
		inspections++;
		if (scenario === "denied")
			return new Response("sensitive error from API", { status: 403 });
		const releases = [production("PUBLISHED", 112, 210)];
		if (scenario === "manual" || (committed && scenario !== "stale"))
			releases.push(production("IN_REVIEW", 300, 112));
		if (scenario === "ready")
			releases.push(production("NOT_SENT_FOR_REVIEW", 300));
		if (scenario === "newer") releases.push(production("IN_REVIEW", 301, 300));
		if (scenario === "pending" || (scenario === "race" && inspections > 1))
			releases.push(production("IN_REVIEW", 250));
		return json({ releases });
	}
	assert(
		assets.length === 3,
		"release assets must be attached before opening an edit",
	);
	if (path === `${app}/edits`) return json(edit);
	if (path === `${app}/edits/42/tracks`) {
		inventories++;
		const draft =
			scenario === "beta-draft" ||
			(scenario === "late-draft" && inventories > 1);
		return json({
			tracks: [
				{
					track: "production",
					releases: [
						{
							status: "completed",
							versionCodes: committed ? ["112", "300"] : ["112", "210"],
						},
					],
				},
				{
					track: "beta",
					releases: [
						{ status: draft ? "draft" : "completed", versionCodes: ["157"] },
					],
				},
				{ track: "wear:internal" },
			],
		});
	}
	if (path === `${app}/tracks/wear%3Ainternal/releases`) return json({});
	if (path === `${app}/tracks/beta/releases`) {
		const unsent =
			scenario === "beta-unsent" ||
			(scenario === "late-unsent" && inventories > 1);
		return json({
			releases: [
				{
					...production(unsent ? "NOT_SENT_FOR_REVIEW" : "PUBLISHED", 157),
					track: "beta",
				},
			],
		});
	}
	if (path === `${app}/edits/42/tracks/production`) {
		if (req.method === "GET")
			return json({
				track: "production",
				releases: [
					{
						status: scenario === "staged" ? "inProgress" : "completed",
						versionCodes: ["112", "210"],
					},
				],
			});
		const body = await req.json();
		appendFileSync(log("track"), JSON.stringify(body));
		return json(body);
	}
	if (path === `${app}/edits/42/bundles`)
		return json({
			bundles: [{ versionCode: scenario === "duplicate" ? 300 : 210 }],
		});
	if (path === `/upload${app}/edits/42/bundles?uploadType=media`) {
		assert.equal(await req.text(), "aab");
		assert.equal(req.headers.get("content-type"), "application/octet-stream");
		return json({
			versionCode: 300,
			sha256: sha(scenario === "tampered" ? "other" : "aab").slice(7),
		});
	}
	if (path === `${app}/edits/42:validate`) return json(edit);
	if (
		path ===
		`${app}/edits/42:commit?changesInReviewBehavior=ERROR_IF_IN_REVIEW&changesNotSentForReview=false`
	) {
		committed = true;
		if (scenario === "lost") throw new Error("connection lost");
		return json(edit);
	}
	throw new Error(`Unexpected ${req.method} ${path}`);
};
