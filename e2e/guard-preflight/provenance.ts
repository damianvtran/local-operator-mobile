import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
	type ArtifactMeta,
	checkIntended,
	type Intended,
	type RunMeta,
	verifyArtifact,
} from "../../scripts/ci/native-artifact-provenance.ts";

export const REPO = "damianvtran/local-operator-mobile";
export const SOURCE_SHA = "09f56c892b605bfb872b172f991a6f0fd3115ac4";
const SOURCE_TREE = "1079840987e0397ed2686c6d22399c333408ec1d";
export const IOS_RUN = "46107433964";
export const IOS_NAME = "ios-simulator";
const IOS_ID = 15248987237;
const FIXTURE_TREES = {
	"tools/mock-relay": "17262f90245521c113e6de061b04fcc0da4fe5f8",
	"fixtures/relay": "aa3c5eb616726ce1b217cc14b02fd0e8709b55ba",
};
// Runtime imports outside the two fixture trees. A new harness head may add
// checks, but it must not serve different fixture bytes than the candidate.
const FIXTURE_PATHS = [
	...Object.keys(FIXTURE_TREES),
	"tools/lib/args.ts",
	"tools/lib/json.ts",
	"tools/lib/relay.ts",
	"src/i18n/locale.ts",
];
const HARNESS_PATHS = [
	"e2e/guard-preflight",
	".github/workflows/guard-native-preflight.yml",
	"scripts/ci/native-artifact-provenance.ts",
];
const root = fileURLToPath(new URL("../../", import.meta.url));
const git = (...args: string[]) =>
	execFileSync("git", args, {
		cwd: root,
		encoding: "utf8",
		stdio: "pipe",
	}).trim();

export function verifyCheckout(harnessSha: string, sourceSha: string) {
	assert(
		sourceSha === SOURCE_SHA,
		"source SHA: expected the pinned Guard candidate",
	);
	assert(
		harnessSha === git("rev-parse", "HEAD"),
		"harness SHA: does not identify the checked-out HEAD",
	);
	assert(
		git("rev-parse", "--verify", `${sourceSha}^{tree}`) === SOURCE_TREE,
		"source tree: pinned candidate unavailable or mismatched",
	);
	for (const [path, tree] of Object.entries(FIXTURE_TREES)) {
		assert(
			git("rev-parse", `${sourceSha}:${path}`) === tree,
			`candidate fixture tree mismatch: ${path}`,
		);
	}
	for (const path of FIXTURE_PATHS) {
		assert(
			git("rev-parse", `HEAD:${path}`) ===
				git("rev-parse", `${sourceSha}:${path}`),
			`checkout fixture mismatch: ${path}`,
		);
	}
	// Otherwise the SHA would attest the index, not the files Node is about to
	// read. Include ignored extras since fixture loading walks the corpus.
	const changed = git(
		"status",
		"--porcelain",
		"--untracked-files=all",
		"--ignored=matching",
		"--",
		...FIXTURE_PATHS,
		...HARNESS_PATHS,
	);
	assert(
		!changed,
		"dirty fixture or harness paths; run from a committed checkout",
	);

	let workflow = null;
	if (process.env.GITHUB_ACTIONS === "true") {
		const {
			GITHUB_SHA,
			GITHUB_WORKFLOW_SHA,
			GITHUB_WORKFLOW_REF,
			GITHUB_EVENT_NAME,
		} = process.env;
		assert(
			GITHUB_EVENT_NAME === "workflow_dispatch" &&
				GITHUB_WORKFLOW_REF?.startsWith(
					`${REPO}/.github/workflows/guard-native-preflight.yml@refs/heads/`,
				),
			"workflow provenance: expected an explicit Guard dispatch on a branch",
		);
		assert(
			GITHUB_SHA === harnessSha && GITHUB_WORKFLOW_SHA === harnessSha,
			"workflow provenance: workflow and harness SHA must match",
		);
		workflow = { ref: GITHUB_WORKFLOW_REF, sha: GITHUB_WORKFLOW_SHA };
	}
	return {
		harness: { sha: harnessSha, workflow },
		candidate: {
			sha: sourceSha,
			tree: SOURCE_TREE,
			fixtureTrees: FIXTURE_TREES,
		},
	};
}

export function iosInputs(inputs: Partial<Intended>): Intended {
	const intended = checkIntended("after", inputs);
	assert(
		intended.runId === IOS_RUN && intended.artifactName === IOS_NAME,
		"iOS artifact: expected the pinned simulator push run and artifact name",
	);
	return intended;
}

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
	const expiresAt = listing.artifacts.find(
		({ id }) => id === IOS_ID,
	)?.expires_at;
	assert(
		expiresAt && Date.parse(expiresAt) > now,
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
