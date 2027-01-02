// Android Publisher v3: releases.list is genuinely GET-only. Opening an edit
// just to inspect the track can invalidate another edit by the same publisher.
import assert from "node:assert/strict";

const host = "https://androidpublisher.googleapis.com";
const app = "/androidpublisher/v3/applications/com.localoperator.mobile";
const production = "/tracks/production";
const editId = /^[\w-]+$/;
const lifecycle = /^RELEASE_LIFECYCLE_STATE_[A-Z_]+$/;
const published = "RELEASE_LIFECYCLE_STATE_PUBLISHED";
const submitted = new Set([
	published,
	"RELEASE_LIFECYCLE_STATE_IN_REVIEW",
	"RELEASE_LIFECYCLE_STATE_QUEUED",
	"RELEASE_LIFECYCLE_STATE_APPROVED_NOT_PUBLISHED",
]);

type ReleaseSummary = {
	track: string;
	releaseLifecycleState: string;
	activeArtifacts: { versionCode: number }[];
};
type Track = {
	track: string;
	releases: {
		status: string;
		versionCodes: string[];
		releaseNotes?: { language: string; text: string }[];
	}[];
};

type Report = (line: string) => void;

async function request<T>(
	path: string,
	method = "GET",
	body?: object,
): Promise<T> {
	const token = process.env.PLAY_TOKEN;
	assert(token, "Missing Play access token.");
	const media = body instanceof Blob;
	const response = await fetch(
		`${host}${media ? "/upload" : ""}${app}${path}`,
		{
			method,
			redirect: "error",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": media ? "application/octet-stream" : "application/json",
			},
			body: media ? body : JSON.stringify(body),
		},
	);
	// Never log API bodies, request headers or fetch error causes.
	assert(
		response.ok,
		`Play ${method} ${path} failed: HTTP ${response.status}.`,
	);
	return (await response.json()) as T;
}

function valid(code: number) {
	return Number.isSafeInteger(code) && code > 0;
}

// A matching manual submission is success, not permission to edit it. Only
// one unambiguous older production release is eligible for replacement.
export async function inspectProduction(code: number, report: Report) {
	const { releases } = await request<{ releases: ReleaseSummary[] }>(
		`${production}/releases`,
	);
	assert(
		Array.isArray(releases) && releases.length,
		"No production releases; check Play Console.",
	);
	const current = releases.map(
		({ track, releaseLifecycleState: state, activeArtifacts }) => {
			assert(
				track === "production" &&
					Array.isArray(activeArtifacts) &&
					activeArtifacts.length,
				"Missing production artifacts.",
			);
			const codes = activeArtifacts
				.map((a) => a.versionCode)
				.sort((a, b) => b - a);
			assert(
				codes.every(valid) && new Set(codes).size === codes.length,
				"Ambiguous production version codes.",
			);
			assert(
				typeof state === "string" && lifecycle.test(state),
				"Missing Play lifecycle state.",
			);
			report(`Production: ${state}, versionCodes ${codes.join(", ")}`);
			return { codes, state };
		},
	);
	assert(
		current.every((r) => r.codes.every((c) => c <= code)),
		"Newer production release exists; no rollback.",
	);
	const matches = current.filter((r) => r.codes[0] === code);
	const [match] = matches;
	if (match) {
		assert(
			matches.length === 1 && submitted.has(match.state),
			"Matching release not submitted or ambiguous; check Play Console.",
		);
		return { active: true, codes: match.codes };
	}
	const [previous] = current;
	assert(
		current.length === 1 && previous?.state === published,
		"Conflicting production changes; do not supersede. Retry after they clear.",
	);
	return { active: false, codes: previous.codes };
}

function checkTrack(track: Track, expected: number[], notes?: string) {
	const [release] = track.releases;
	assert(
		track.track === "production" &&
			track.releases.length === 1 &&
			release?.status === "completed",
		"Expected one full production rollout, not a staged, draft or halted release.",
	);
	const codes = release.versionCodes;
	assert(
		codes.length === expected.length &&
			expected.every((c) => codes.includes(String(c))),
		"Production version codes changed.",
	);
	if (notes)
		assert(
			release.releaseNotes?.some(
				(n) => n.language === "en-US" && n.text === notes,
			),
			"Play did not preserve the release notes.",
		);
}

// A commit sends app-wide pending changes for review. ERROR_IF_IN_REVIEW
// protects an existing review, not unsent changes. An edit can show a draft
// directly or a completed rollout whose lifecycle still says NOT_SENT.
async function checkOtherTracks(edit: string) {
	const { tracks } = await request<{ tracks: Track[] }>(`${edit}/tracks`);
	assert(
		Array.isArray(tracks) &&
			tracks.some((t) => t.track === "production") &&
			new Set(tracks.map((t) => t.track)).size === tracks.length,
		"Missing or ambiguous Play track inventory.",
	);
	const others = tracks.filter((t) => t.track !== "production");
	for (const { track, releases = [] } of others) {
		assert(
			typeof track === "string" &&
				track.length &&
				track !== "." &&
				track !== ".." &&
				Array.isArray(releases) &&
				releases.every((r) => r.status === "completed"),
			"Conflicting non-production draft, staged or halted release; check Play Console.",
		);
	}
	await Promise.all(
		others.map(async ({ track, releases = [] }) => {
			const result = await request<{ releases?: ReleaseSummary[] }>(
				`/tracks/${encodeURIComponent(track)}/releases`,
			);
			// Google's API omits repeated fields for a track with no releases.
			const summaries = result.releases ?? [];
			assert(
				Array.isArray(summaries) &&
					(summaries.length || !releases.length) &&
					summaries.every(
						(r) => r.track === track && r.releaseLifecycleState === published,
					),
				"Unsettled non-production release; check Play Console before submitting changes.",
			);
		}),
	);
}

export async function submitProduction(options: {
	code: number;
	version: string;
	notes: string;
	previous: number[];
	bundle: Blob;
	digest: string;
	report: Report;
	recheck: () => Promise<void>;
}) {
	const { code, version, notes, previous, bundle, digest, report, recheck } =
		options;
	const { id } = await request<{ id: string }>("/edits", "POST", {});
	assert(typeof id === "string" && editId.test(id), "Invalid Play edit ID.");
	const edit = `/edits/${id}`;
	const track = edit + production;
	checkTrack(await request<Track>(track), previous);
	await checkOtherTracks(edit);
	// A previously committed upload (even to another track) or an ambiguous
	// response is not a reason to promote, re-upload or replace that bundle.
	const { bundles } = await request<{ bundles: { versionCode: number }[] }>(
		`${edit}/bundles`,
	);
	assert(
		Array.isArray(bundles) &&
			bundles.length &&
			bundles.every((b) => valid(b.versionCode) && b.versionCode < code),
		"Missing bundle history or versionCode already used; check Play Console.",
	);
	const uploaded = await request<{ versionCode: number; sha256: string }>(
		`${edit}/bundles?uploadType=media`,
		"POST",
		bundle,
	);
	assert(
		uploaded.versionCode === code && uploaded.sha256 === digest,
		"Play upload versionCode or SHA-256 mismatch.",
	);

	// The highest code is the incumbent; lower codes are retained downloads
	// for devices it cannot serve. Omitting those would silently drop coverage.
	const codes = [code, ...previous.slice(1)];
	const release = {
		name: version,
		status: "completed",
		versionCodes: codes.map(String),
		releaseNotes: [{ language: "en-US", text: notes }],
	};
	checkTrack(
		await request<Track>(track, "PUT", {
			track: "production",
			releases: [release],
		}),
		codes,
		notes,
	);
	const validation = await request<{ id: string }>(`${edit}:validate`, "POST");
	assert(validation.id === id, "Unexpected validated edit.");
	await recheck();
	await checkOtherTracks(edit);
	const latest = await inspectProduction(code, report);
	assert(
		!latest.active && latest.codes.join() === previous.join(),
		"Production changed during upload; not committing.",
	);
	// The API default CANCEL_IN_REVIEW_AND_SUBMIT can cancel somebody else's
	// review. Never retry a commit, fall back to a draft, or delete on error:
	// uncommitted edits expire; a lost response may already mean success.
	report(
		`Validated full rollout (${codes.join(", ")}). Committing once; on failure verify before retrying.`,
	);
	const result = await request<{ id: string }>(
		`${edit}:commit?changesInReviewBehavior=ERROR_IF_IN_REVIEW&changesNotSentForReview=false`,
		"POST",
	);
	assert(result.id === id, "Unconfirmed commit; verify before retrying.");
	const after = await inspectProduction(code, report);
	assert(
		after.active && after.codes.join() === codes.join(),
		"Could not confirm the submitted release; verify before retrying.",
	);
	report(
		`Confirmed production submission for ${version} (${code}). Review and availability are controlled by Google.`,
	);
}
