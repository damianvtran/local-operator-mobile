import assert from "node:assert/strict";
import {
	type ArtifactMeta,
	type Intended,
	type RunMeta,
	verifyArtifact,
} from "../../scripts/ci/native-artifact-provenance.ts";

export const REPO = "damianvtran/local-operator-mobile";
export const SOURCE_SHA = "09f56c892b605bfb872b172f991a6f0fd3115ac4";
export const IOS_RUN = "46107433964";
export const IOS_NAME = "ios-simulator";
const IOS_ID = 15248987237;
const GITHUB_EXPIRY = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

type Listing = {
	total_count?: number;
	artifacts?: (ArtifactMeta & { expires_at?: string })[];
};

export function verifyIosMetadata(
	intended: Intended,
	run: RunMeta,
	listing: Listing,
	now = Date.now(),
) {
	// Don't allow incomplete metadata (e.g. a paginated list) to claim uniqueness.
	assert(
		Array.isArray(listing.artifacts) &&
			listing.total_count === listing.artifacts.length,
		"iOS artifact: incomplete listing",
	);
	const checked = verifyArtifact({
		role: "after",
		repository: REPO,
		intended,
		run,
		artifacts: listing,
	});
	assert(
		checked.actual.event === "push" &&
			checked.actual.headBranch === "main" &&
			checked.actual.compiled.kind === "head",
		"iOS artifact: expected a main push, not a PR merge ref",
	);
	assert(
		checked.actual.artifactId === IOS_ID,
		"iOS artifact: unexpected artifact ID for the pinned run",
	);
	// No remote error text is printed by the driver. Fields that survive in a
	// successful receipt also need a fixed shape, not arbitrary upstream text.
	const { runAttempt } = checked.actual;
	assert(
		runAttempt === null || (Number.isSafeInteger(runAttempt) && runAttempt > 0),
		"iOS artifact: invalid run attempt",
	);
	const expiresAt = listing.artifacts.find(
		({ id }) => id === IOS_ID,
	)?.expires_at;
	assert(
		typeof expiresAt === "string" &&
			GITHUB_EXPIRY.test(expiresAt) &&
			Date.parse(expiresAt) > now,
		"iOS artifact: expiry missing, invalid, or past",
	);
	return { status: "metadata_only", ...checked.actual, expiresAt } as const;
}

// This repo and run are public. Use only anonymous metadata GETs from the
// canonical host; no ZIP, GH_TOKEN, gh config, or fallback to another build.
export async function readIosMetadata(intended: Intended) {
	const url = `https://api.github.com/repos/${REPO}/actions/runs/${IOS_RUN}`;
	const read = async (resource: string) => {
		const response = await fetch(`${url}${resource}`, {
			redirect: "error",
			headers: { accept: "application/vnd.github+json" },
		});
		assert(
			response.ok,
			`iOS public metadata ${resource || "run"}: HTTP ${response.status}`,
		);
		return response.json();
	};
	const [run, listing] = await Promise.all([
		read(""),
		read("/artifacts?per_page=100"),
	]);
	return verifyIosMetadata(intended, run, listing);
}
