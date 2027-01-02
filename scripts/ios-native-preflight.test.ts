import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

const JOB_BOUNDARY = /\n {2}[a-z][\w-]*:\n/;
const COMMENT_LINE = /^\s*#.*$/gm;
const JOB_GUARD = /^ {4}if: (.*)$/m;
const FOLDED_GUARD = /^ {4}if: >-\n((?: {6}.+\n)+)/m;
const MANUAL_DISPATCH = /^ {2}workflow_dispatch:$/m;
const SECRET_OR_UPLOAD = /secrets\.|environment:|fastlane|gh release/;
const UPLOAD_GUARD = /^ {8}if: >-\n((?: {10}.+\n)+)/m;
const SHARED_ACTION = "uses: ./.github/actions/ios-signed-ipa";
const EXPR_OPEN = /^\$\{\{\s*/;
const EXPR_CLOSE = /\s*\}\}$/;
const STATUS_FUNCTION = /\b(always|failure|cancelled|success)\s*\(/;
const ALWAYS_CLAUSE = /always\(\)\s*&&\s*/;
const CANCEL_AND_FAILURE_CLAUSES = /!cancelled\(\)\s*&&\s*!failure\(\)\s*&&\s*/;
const DISPATCH_ONLY_ON = /^on:\n {2}workflow_dispatch:\n/m;
const AUTO_TRIGGERS = /^ {2}(push|pull_request|schedule|workflow_run):/m;
const read = (path: string): string =>
	readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const workflow = (name: string): string =>
	read(`.github/workflows/${name}.yml`);

/** Source guards complement hosted execution. Comments must not masquerade as
 * executable steps, and guard mutations must fail without touching real secrets.
 */
function job(source: string, name: string): string {
	const body = source.split(`\n  ${name}:\n`)[1];
	if (!body) throw new Error(`missing job ${name}`);
	return (body.split(JOB_BOUNDARY)[0] ?? "").replace(COMMENT_LINE, "");
}
function guard(body: string): string {
	return (
		body.match(FOLDED_GUARD)?.[1]?.trim() ?? body.match(JOB_GUARD)?.[1] ?? ""
	);
}
const POD_INSTALL_CMD = /^\s*(?:run:\s*)?\(?cd ios && pod install\)?/m;
function installsPodsBeforeResolution(body: string): boolean {
	const prebuild = body.indexOf(
		"run: pnpm exec expo prebuild --platform ios --clean --no-install",
	);
	const pods = body.search(POD_INSTALL_CMD);
	const resolve = body.indexOf(
		"run: node scripts/ci/ios-project.ts --root ios",
	);
	return prebuild >= 0 && pods > prebuild && resolve > pods;
}
function authorized(
	expression: string,
	event: string,
	ref: string,
	exported = false,
	upload = false,
	variable = "",
): boolean {
	// This subset uses the same &&/||/== operands in JavaScript and Actions.
	// No API or real workflow dispatch is performed by this truth-table test.
	return (
		runInNewContext(
			expression,
			{
				github: { event_name: event, ref },
				inputs: { signed_export_only: exported, testflight_upload: upload },
				vars: { IOS_INTERNAL_UPLOAD: variable },
				needs: {
					changes: { outputs: { native: "true" } },
					credentials: { outputs: { all_present: "true" } },
				},
			},
			{ timeout: 100 },
		) === true
	);
}

interface TestflightGuardState {
	ancestorSkipped?: boolean;
	cancelled?: boolean;
	failure?: boolean;
	versionResult?: string;
	credentialsResult?: string;
	fastlaneResult?: string;
	publishResult?: string;
	testflightResult?: string;
	dryRun?: boolean;
	platforms?: string;
}

/** Evaluates release.yml's testflight job guard under GitHub Actions' status-
 * function rules: omitting `always()` applies an implicit transitive `success()`
 * that evaluates false whenever any ancestor job (such as a disabled platform)
 * was skipped.
 */
function testflightGuardRuns(
	expression: string,
	state: TestflightGuardState = {},
): boolean {
	const unwrapped = expression
		.trim()
		.replace(EXPR_OPEN, "")
		.replace(EXPR_CLOSE, "");
	const hasStatusCheck = STATUS_FUNCTION.test(unwrapped);
	const ancestorSkipped = state.ancestorSkipped ?? false;
	const cancelled = state.cancelled ?? false;
	const failure = state.failure ?? false;
	const implicitSuccess =
		!cancelled &&
		!failure &&
		!ancestorSkipped &&
		(state.versionResult ?? "success") === "success" &&
		(state.credentialsResult ?? "success") === "success" &&
		(state.fastlaneResult ?? "success") === "success" &&
		(state.publishResult ?? "success") === "success" &&
		(state.testflightResult ?? "success") === "success";
	if (!hasStatusCheck && !implicitSuccess) return false;
	return (
		runInNewContext(
			unwrapped,
			{
				always: () => true,
				cancelled: () => cancelled,
				failure: () => failure,
				success: () => implicitSuccess,
				contains: (haystack: string, needle: string) =>
					haystack.includes(needle),
				inputs: { dry_run: state.dryRun },
				needs: {
					version: { result: state.versionResult ?? "success" },
					credentials: {
						result: state.credentialsResult ?? "success",
						outputs: { platforms: state.platforms ?? "ios" },
					},
					fastlane: { result: state.fastlaneResult ?? "success" },
					publish: { result: state.publishResult ?? "success" },
					testflight: { result: state.testflightResult ?? "success" },
				},
			},
			{ timeout: 100 },
		) === true
	);
}

describe("hosted iOS native preflight boundaries", () => {
	it("executes all Fastfile paths from the actual fastlane lane cwd", () => {
		const result = spawnSync("ruby", ["scripts/ci/fastlane-path-test.rb"], {
			encoding: "utf8",
			timeout: 15_000,
		});
		expect(result.stdout).toContain("PASS negative control");
		expect(result.stdout).toContain("PASS Fastfile lanes from fastlane/");
		expect(result.status, result.stderr).toBe(0);
	});
	it("exercises profile/entitlement, certificate and failed-cleanup controls without Apple access", () => {
		const result = spawnSync("python3", ["scripts/ci/ios-signing-test.py"], {
			encoding: "utf8",
			timeout: 15_000,
			env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
		});
		expect(result.stderr).toContain("OK");
		expect(result.status).toBe(0);
	});
	it.each([
		["release", "ios"],
		["ios", "ios"],
		["ios", "internal"],
	])("%s/%s installs pods before reading its workspace", (file, name) => {
		const body = job(workflow(file), name);
		expect(installsPodsBeforeResolution(body)).toBe(true);
		expect(
			installsPodsBeforeResolution(
				body.replaceAll("cd ios && pod install", "echo omitted"),
			),
		).toBe(false);
	});
	it("both signed paths use one cleanup-protected manual-signing action", () => {
		for (const [file, name] of [
			["ios", "internal"],
			["release", "ios"],
		] as const) {
			const body = job(workflow(file), name);
			expect(body).toContain(SHARED_ACTION);
			expect(body).not.toContain("xcodebuild -exportArchive");
			expect(body).toContain("APPLE_DIST_CERT_P12_BASE64");
			expect(body).toContain("APPLE_DIST_CERT_PASSWORD");
		}
		const action = read(".github/actions/ios-signed-ipa/action.yml");
		expect(action).toContain("if: always()");
		expect(action).toContain("python3 scripts/ci/ios-signing.py cleanup");
		expect(action).not.toContain("-allowProvisioningUpdates");
		expect(action).not.toContain("CODE_SIGN_IDENTITY=");
		// Simulator-only debug/fast-bytecode flags must never leak into signed IPAs.
		expect(action).not.toContain("hermesc-sim");
		expect(action).not.toContain("GCC_OPTIMIZATION_LEVEL=0");
		expect(action).not.toContain("SWIFT_OPTIMIZATION_LEVEL=-Onone");
		const fastlane = read("fastlane/Fastfile");
		expect(fastlane).toContain("targets: [target.name]");
		expect(fastlane).toContain('build_configurations: ["Release"]');
		expect(fastlane).toContain("readonly: true");
		expect(fastlane).toContain("use_automatic_signing: false");
		for (const file of ["ios", "release"]) {
			const body = job(workflow(file), "credentials");
			expect(body).toContain(
				"APPLE_DIST_CERT_P12_BASE64,APPLE_DIST_CERT_PASSWORD",
			);
		}
	});
	it("default dispatch and forks remain unsigned and isolated", () => {
		const source = workflow("ios");
		expect(source).toMatch(MANUAL_DISPATCH);
		expect(source).toContain("permissions:\n  contents: read");
		const simulator = job(source, "ios");
		expect(simulator).toContain("CODE_SIGNING_ALLOWED=NO");
		expect(simulator).toContain("xcrun simctl launch");
		expect(simulator).not.toMatch(SECRET_OR_UPLOAD);
		for (const name of ["credentials", "internal"]) {
			const expression = guard(job(source, name));
			expect(
				authorized(expression, "workflow_dispatch", "refs/heads/main"),
			).toBe(false);
			expect(authorized(expression, "push", "refs/heads/main")).toBe(false);
			expect(
				authorized(
					expression,
					"pull_request",
					"refs/pull/1/merge",
					true,
					true,
					"true",
				),
			).toBe(false);
			expect(
				authorized(
					expression,
					"workflow_dispatch",
					"refs/heads/feature",
					true,
					true,
				),
			).toBe(false);
			expect(
				authorized(expression, "workflow_dispatch", "refs/heads/main", true),
			).toBe(true);
			expect(
				authorized(
					expression,
					"workflow_dispatch",
					"refs/heads/main",
					false,
					true,
				),
			).toBe(true);
			expect(
				authorized(expression, "push", "refs/heads/main", false, false, "true"),
			).toBe(true);
			const unsafe = expression.replace(
				"github.ref == 'refs/heads/main' && ",
				"",
			);
			expect(
				authorized(unsafe, "workflow_dispatch", "refs/heads/feature", true),
			).toBe(true);
		}
	});
	it("export-only takes precedence; upload requires its own opt-in", () => {
		const internal = job(workflow("ios"), "internal");
		const expression = internal.match(UPLOAD_GUARD)?.[1]?.trim() ?? "";
		expect(expression).not.toBe("");
		expect(
			authorized(
				expression,
				"workflow_dispatch",
				"refs/heads/main",
				true,
				true,
			),
		).toBe(false);
		expect(
			authorized(
				expression,
				"workflow_dispatch",
				"refs/heads/main",
				false,
				true,
			),
		).toBe(true);
		expect(authorized(expression, "workflow_dispatch", "refs/heads/main")).toBe(
			false,
		);
		expect(authorized(expression, "push", "refs/heads/main")).toBe(false);
		expect(
			authorized(expression, "push", "refs/heads/main", false, false, "true"),
		).toBe(true);
		expect(
			authorized(
				expression.replace("inputs.signed_export_only != true && ", ""),
				"workflow_dispatch",
				"refs/heads/main",
				true,
				true,
			),
		).toBe(true);
	});
	it("release dry-run excludes native builds and publishing (not prose)", () => {
		// Android now runs only after a real tag push, never from tag-context
		// code or from a release dispatch (including dry runs).
		const release = workflow("release");
		expect(release).not.toContain("\n  android:\n");
		expect(release).not.toContain("secrets.ANDROID_");
		expect(release).not.toContain("PLAY_SERVICE_ACCOUNT");
		const play = workflow("android-play-release");
		expect(guard(job(play, "inspect"))).toContain(
			"github.event.workflow_run.event == 'push'",
		);
		expect(play).toContain("workflows: [Release]");
		for (const name of ["gate", "ios", "publish", "testflight", "app-store"]) {
			expect(guard(job(workflow("release"), name))).toContain(
				"inputs.dry_run != true",
			);
		}
	});
	// fastlane 2.242.0 has no Linux uploader (Helper.itms_path is "" off macOS), so
	// v0.1.1's TestFlight step on ubuntu-latest died with ENOENT after the Release
	// existed (run 46097429989). These pin the shape of the fix so a tidy-up cannot
	// move the upload back to the Linux job.
	it("uploads to TestFlight from a macOS job that runs after the Release", () => {
		const release = workflow("release");
		const testflight = job(release, "testflight");
		const expression = guard(testflight);
		expect(testflight).toContain("runs-on: macos-26");
		expect(testflight).toMatch(/needs: \[[^\]]*\bpublish\b[^\]]*\]/);
		expect(expression).toContain("always()");
		expect(expression).toContain("!cancelled()");
		expect(expression).toContain("!failure()");
		expect(expression).toContain("needs.version.result == 'success'");
		expect(expression).toContain("needs.credentials.result == 'success'");
		expect(expression).toContain("needs.fastlane.result == 'success'");
		expect(expression).toContain("needs.publish.result == 'success'");
		expect(expression).toContain("inputs.dry_run != true");
		expect(expression).toContain("'ios'");
		expect(testflight).toContain("name: ios-ipa");
		expect(testflight).toContain("xcrun altool --upload-app");
		expect(testflight).toContain(
			"API_PRIVATE_KEYS_DIR: ${{ runner.temp }}/asc-keys",
		);
		expect(testflight).toContain('if [ "${#ipas[@]}" -ne 1 ]');
		// The key directory is removed even when the upload fails.
		expect(testflight).toMatch(
			/if: always\(\)\n\s+run: rm -rf "\$RUNNER_TEMP\/asc-keys"/,
		);
	});
	// Tag v0.1.2 (run 46929004767) with RELEASE_PLATFORMS=ios skipped `android`,
	// which caused GitHub Actions' implicit transitive `success()` to skip
	// `testflight` even after `publish` succeeded. Pin the guard's truth table so
	// a skipped platform never skips TestFlight while failures, cancellations,
	// dry runs and non-iOS releases still refuse to upload.
	it("runs TestFlight when android is skipped under RELEASE_PLATFORMS=ios, and refuses unsafe states", () => {
		const expression = guard(job(workflow("release"), "testflight"));
		// Tag push with RELEASE_PLATFORMS=ios: android is skipped, publish succeeded.
		expect(
			testflightGuardRuns(expression, {
				ancestorSkipped: true,
				platforms: "ios",
			}),
		).toBe(true);
		// Both platforms enabled on a dispatch with dry_run=false.
		expect(
			testflightGuardRuns(expression, {
				ancestorSkipped: false,
				dryRun: false,
				platforms: "ios,android",
			}),
		).toBe(true);
		// Android-only release does not upload to TestFlight.
		expect(
			testflightGuardRuns(expression, {
				ancestorSkipped: true,
				platforms: "android",
			}),
		).toBe(false);
		// Dry run, cancellation, or any upstream failure blocks upload.
		expect(testflightGuardRuns(expression, { dryRun: true })).toBe(false);
		expect(testflightGuardRuns(expression, { cancelled: true })).toBe(false);
		expect(testflightGuardRuns(expression, { failure: true })).toBe(false);
		// Every direct dependency must succeed (never skipped or failed).
		for (const key of [
			"versionResult",
			"credentialsResult",
			"fastlaneResult",
			"publishResult",
		] as const) {
			expect(testflightGuardRuns(expression, { [key]: "skipped" })).toBe(false);
			expect(testflightGuardRuns(expression, { [key]: "failure" })).toBe(false);
		}
		// Negative control: dropping the status-check functions restores GitHub's
		// implicit transitive success() and skips when android is skipped (v0.1.2).
		const withoutAlways = expression.replace(ALWAYS_CLAUSE, "");
		expect(withoutAlways).not.toBe(expression);
		expect(
			testflightGuardRuns(
				withoutAlways.replace(CANCEL_AND_FAILURE_CLAUSES, ""),
				{ ancestorSkipped: true, platforms: "ios" },
			),
		).toBe(false);
	});
	it("keeps the Linux publish job free of the TestFlight upload and Apple key", () => {
		const publish = job(workflow("release"), "publish");
		expect(publish).toContain("runs-on: ubuntu-latest");
		expect(publish).toContain("gh release create");
		expect(publish).not.toContain("ios testflight");
		expect(publish).not.toContain("APPLE_ASC");
		expect(publish).not.toContain("asc-api-key");
	});
	it("reports the testflight and app-store jobs' own results in the release summary", () => {
		const summary = job(workflow("release"), "summary");
		expect(summary).toContain(
			"TESTFLIGHT_OUTCOME: ${{ needs.testflight.result }}",
		);
		expect(summary).toContain(
			"APP_STORE_OUTCOME: ${{ needs.app-store.result }}",
		);
		expect(summary).toMatch(/needs: \[[^\]]*\btestflight\b[^\]]*\]/);
		expect(summary).toMatch(/needs: \[[^\]]*\bapp-store\b[^\]]*\]/);
	});
	it("validates hand-written App Store release notes in credentials before building", () => {
		const credentials = job(workflow("release"), "credentials");
		expect(credentials).toMatch(/needs: \[[^\]]*\bversion\b[^\]]*\]/);
		expect(credentials).toContain("fetch-depth: 0");
		expect(credentials).toContain(
			'node scripts/ci/app-store-notes.ts --check --tag "$TAG"',
		);
	});
	it("submits to App Store review from a Linux job after TestFlight with an explicit guard", () => {
		const release = workflow("release");
		const appStore = job(release, "app-store");
		const expression = guard(appStore);
		expect(appStore).toContain("runs-on: ubuntu-latest");
		expect(appStore).toContain("environment: release");
		expect(appStore).toContain("persist-credentials: false");
		expect(appStore).toMatch(/needs: \[[^\]]*\btestflight\b[^\]]*\]/);
		expect(appStore).toContain("--release-type AFTER_APPROVAL");
		expect(appStore).not.toContain("--cancel-active-review");
		expect(appStore).toMatch(
			/if: always\(\)\n\s+run: rm -f "\$RUNNER_TEMP\/asc-api-key\.p8"/,
		);
		expect(
			testflightGuardRuns(expression, {
				ancestorSkipped: true,
				platforms: "ios",
			}),
		).toBe(true);
		expect(
			testflightGuardRuns(expression, {
				ancestorSkipped: true,
				platforms: "android",
			}),
		).toBe(false);
		expect(testflightGuardRuns(expression, { dryRun: true })).toBe(false);
		expect(testflightGuardRuns(expression, { cancelled: true })).toBe(false);
		expect(testflightGuardRuns(expression, { failure: true })).toBe(false);
		for (const key of [
			"versionResult",
			"credentialsResult",
			"fastlaneResult",
			"publishResult",
			"testflightResult",
		] as const) {
			expect(testflightGuardRuns(expression, { [key]: "skipped" })).toBe(false);
			expect(testflightGuardRuns(expression, { [key]: "failure" })).toBe(false);
		}
		const withoutAlways = expression.replace(ALWAYS_CLAUSE, "");
		expect(withoutAlways).not.toBe(expression);
		expect(
			testflightGuardRuns(
				withoutAlways.replace(CANCEL_AND_FAILURE_CLAUSES, ""),
				{ ancestorSkipped: true, platforms: "ios" },
			),
		).toBe(false);
	});
	it("keeps app-store-submit dispatch-only, verify-only by default, and main-only", () => {
		const source = workflow("app-store-submit");
		expect(source).toMatch(DISPATCH_ONLY_ON);
		expect(source).not.toMatch(AUTO_TRIGGERS);
		expect(source).toMatch(/submit:\n(?: {8}.+\n)*? {8}default: false\n/);
		expect(source).toMatch(
			/cancel_active_review:\n(?: {8}.+\n)*? {8}default: false\n/,
		);
		expect(source).toContain("cancel-in-progress: false");
		const submitJob = job(source, "submit");
		expect(guard(submitJob)).toBe("github.ref == 'refs/heads/main'");
		expect(submitJob).toContain("environment: release");
		expect(submitJob).toContain("persist-credentials: false");
		expect(submitJob).toContain(
			'git show "refs/tags/$TAG:release/build-number.txt"',
		);
		expect(submitJob).toMatch(
			/if: always\(\)\n\s+run: rm -f "\$RUNNER_TEMP\/asc-api-key\.p8"/,
		);
	});
	it("declares OS-only encryption after dependency audit", () => {
		expect(read("app.config.ts")).toContain(
			"ITSAppUsesNonExemptEncryption: false",
		);
	});
	it("declares the iOS Time-Sensitive Notifications entitlement", async () => {
		const config = (await import("../app.config")).default;
		expect(
			config.ios?.entitlements?.[
				"com.apple.developer.usernotifications.time-sensitive"
			],
		).toBe(true);
	});
	it("names both recording paths in the microphone prompt, from one string", async () => {
		/* The usage string is the privacy statement iOS shows in its consent
		 * prompt. Neither recording stops at the reader's own computer: it sends a
		 * dictation clip on to the speech-to-text service it uses, and the Voice
		 * Lock phone sample on to Radient. The sentence is pinned verbatim so a
		 * reworded one is a reviewed change, and wording that says the audio is
		 * transcribed on the computer or goes no further cannot return unnoticed. */
		const config = (await import("../app.config")).default;
		const usage = config.ios?.infoPlist?.NSMicrophoneUsageDescription;
		expect(usage).toBe(
			"Record voice messages, which your computer sends to its speech service to transcribe. If you add this phone to Voice Lock, a short voice sample goes through your computer to Radient to update your stored voiceprint.",
		);
		/* expo-image-picker must be handed the SAME sentence: its plugin writes
		 * the plist key too, and a second wording would replace this one. */
		const picker = config.plugins?.find(
			(entry) => Array.isArray(entry) && entry[0] === "expo-image-picker",
		);
		const options = Array.isArray(picker) ? picker[1] : undefined;
		expect(options?.microphonePermission).toBe(usage);
	});
});
