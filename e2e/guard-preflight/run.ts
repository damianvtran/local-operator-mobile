import assert from "node:assert/strict";
import { parseArgs } from "node:util";
import { iosInputs, readIosMetadata, verifyCheckout } from "./provenance.ts";

async function main() {
	const { values } = parseArgs({
		options: {
			platform: { type: "string" },
			"harness-sha": { type: "string" },
			"native-source-sha": { type: "string" },
			"native-run-id": { type: "string" },
			"native-artifact-name": { type: "string" },
			"native-artifact-sha256": { type: "string" },
		},
	});
	const platform = values.platform;
	assert(
		platform === "ios" || platform === "android",
		"platform: name ios or android explicitly",
	);
	const harnessSha = values["harness-sha"];
	const sourceSha = values["native-source-sha"];
	assert(
		harnessSha && sourceSha,
		"harness and native source SHAs are both required",
	);
	const identity = verifyCheckout(harnessSha, sourceSha);
	const runId = values["native-run-id"];
	const artifactName = values["native-artifact-name"];
	const sha256 = values["native-artifact-sha256"];
	// Do not allow the Android posture (no built artifact) to look like an
	// accepted APK, or let the proof harness SHA stand in for the build ref.
	assert(
		platform === "ios" || !(runId || artifactName || sha256),
		"Android preflight accepts only a build ref, not APK metadata",
	);
	const native =
		platform === "ios"
			? await readIosMetadata(
					iosInputs({ runId, artifactName, sha256, sourceSha }),
				)
			: {
					status: "build_ref_only",
					checkout: {
						sha: identity.candidate.sha,
						tree: identity.candidate.tree,
					},
					artifact: null,
					requiredBuild:
						"self-contained release APK with assets/index.android.bundle",
				};
	// Load fixture code only after checking the pinned source paths and required
	// platform inputs. Nothing here executes, extracts, or installs an app.
	const { runSocketPreflight } = await import("./socket.ts");
	const socket = await runSocketPreflight();
	console.log(
		JSON.stringify(
			{
				proof: "synthetic_host_preflight_only",
				platform,
				...identity,
				native,
				socket,
			},
			null,
			2,
		),
	);
}

await main().catch((error: unknown) => {
	console.error(
		`Guard native preflight failed: ${error instanceof Error ? error.message : "unknown failure"}`,
	);
	process.exitCode = 1;
});
