import { execFileSync, spawnSync } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	matchesUploadCertificate,
	verifyApkSigner,
} from "./android-play-apk-signer.ts";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const FILE = ".github/workflows/android-play-candidate.yml";
const WORKFLOW_REF = `damianvtran/local-operator-mobile/${FILE}@refs/heads/main`;
const workflow = readFileSync(join(ROOT, FILE), "utf8");
const JOB_SEPARATOR = /\n {2}[\w-]+:\n/;
const STEP_START = /\n(?= {6}- )/;
const RUN_END = /\n(?= {0,9}\S)/;
const AUTO_TRIGGER = /^ {2}(push|pull_request|workflow_run|schedule):/m;
const SOURCE_ACCESS = /environment:|secrets\./;
const STORE_ACCESS =
	/PLAY_SERVICE_ACCOUNT|APPLE_ASC|SUPPLY_|fastlane|gh (release|api)|vars\.RELEASE_PLATFORMS|continue-on-error:/i;
const ACTION = /^[ \t-]+uses: (\S+)(?: # .*)?$/gm;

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
let older: string;
let newer: string;
let side: string;
let gitEnv: NodeJS.ProcessEnv;
type EnvOverrides = Partial<NodeJS.ProcessEnv>;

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
		NODE_ENV: "test",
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
	older = commit("older main release");
	git(["tag", "v1.2.2"]);
	git(["switch", "--quiet", "-c", "side"]);
	side = commit("merged PR side commit");
	git(["tag", "v1.2.6"]);
	git(["switch", "--quiet", "main"]);
	git(["merge", "--quiet", "--no-ff", "-m", "protected main tip", "side"]);
	candidate = git(["rev-parse", "HEAD"]);
	git(["tag", "-am", "annotated candidate", "v1.2.3"]);
	git(["tag", "v1.2.4"]);
	git(["branch", "v1.2.9"]);
	git(["switch", "--quiet", "-c", "future"]);
	newer = commit("main after dispatch");
	git(["tag", "v1.2.5"]);
	git(["switch", "--quiet", "main"]);
});
afterAll(() => {
	if (home) rmSync(home, { recursive: true, force: true });
});

function runStep(run: string, env: EnvOverrides, cwd = ROOT) {
	const temp = mkdtempSync(join(home, "step-"));
	const output = join(temp, "output");
	const githubEnv = join(temp, "env");
	const result = spawnSync("bash", ["-c", run], {
		cwd,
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

const resolveCandidate = (overrides: EnvOverrides = {}) =>
	runStep(script(job("source"), "id: pin"), {
		GITHUB_EVENT_NAME: "workflow_dispatch",
		GITHUB_REF: "refs/heads/main",
		GITHUB_REF_PROTECTED: "true",
		GITHUB_WORKFLOW_REF: WORKFLOW_REF,
		GITHUB_WORKFLOW_SHA: candidate,
		GITHUB_SHA: candidate,
		TAG: "v1.2.3",
		EXPECTED_SHA: candidate,
		...overrides,
	});

describe("Android Play candidate source gate", () => {
	it.each(["workflow_run", "workflow_dispatch"])(
		"accepts the protected release caller on %s only at the main tip",
		(GITHUB_EVENT_NAME) => {
			const caller = {
				GITHUB_EVENT_NAME,
				GITHUB_WORKFLOW_REF: WORKFLOW_REF.replace(
					"candidate.yml",
					"release.yml",
				),
			};
			expect(resolveCandidate(caller).status).toBe(0);
			expect(
				resolveCandidate({ ...caller, TAG: "v1.2.2", EXPECTED_SHA: older })
					.status,
			).toBe(1);
			expect(
				resolveCandidate({ ...caller, GITHUB_REF_PROTECTED: "false" }).status,
			).toBe(1);
			expect(
				resolveCandidate({
					...caller,
					GITHUB_WORKFLOW_REF: WORKFLOW_REF.replace(
						"candidate.yml",
						"other.yml",
					),
				}).status,
			).toBe(1);
		},
	);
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
		{ GITHUB_REF_PROTECTED: "false" },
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

	it("rejects a valid but mismatched commit SHA for a tag", () => {
		const run = resolveCandidate({ EXPECTED_SHA: older });
		expect(run.status).toBe(1);
		expect(run.stdout).toContain("does not match expected_sha");
		expect(existsSync(run.output)).toBe(false);
	});

	it("rejects a tag/SHA pair on older main, a merged PR side commit or a later commit", () => {
		for (const [TAG, EXPECTED_SHA] of [
			["v1.2.2", older],
			["v1.2.6", side],
			["v1.2.5", newer],
		]) {
			const run = resolveCandidate({ TAG, EXPECTED_SHA });
			expect(run.status).toBe(1);
			expect(run.stdout).toContain("must equal the dispatched main SHA");
			expect(existsSync(run.output)).toBe(false);
		}
	});

	it("rejects a once-valid dispatch if main advanced before fetching", () => {
		const run = resolveCandidate({
			TAG: "v1.2.2",
			EXPECTED_SHA: older,
			GITHUB_SHA: older,
			GITHUB_WORKFLOW_SHA: older,
		});
		expect(run.status).toBe(1);
		expect(run.stdout).toContain("no longer the canonical main tip");
		expect(existsSync(run.output)).toBe(false);
	});
});

function detachedCheckout(): string {
	const checkout = mkdtempSync(join(home, "checkout-"));
	git(["clone", "--quiet", "--no-local", remote, checkout], home);
	git(["checkout", "--quiet", "--detach", candidate], checkout);
	return checkout;
}

const confirmCheckout = (cwd: string, overrides: EnvOverrides = {}) =>
	runStep(
		script(job("build"), "Confirm the checked-out source and tag"),
		{
			GITHUB_SHA: candidate,
			GITHUB_WORKFLOW_SHA: candidate,
			EXPECTED_SHA: candidate,
			SOURCE_SHA: candidate,
			TAG: "v1.2.3",
			...overrides,
		},
		cwd,
	);

describe("Android Play candidate checkout gate", () => {
	it("re-proves the pin on the detached checkout", () => {
		const run = confirmCheckout(detachedCheckout());
		expect(run.status, run.stderr).toBe(0);
	});

	it.each(["EXPECTED_SHA", "SOURCE_SHA", "GITHUB_SHA", "GITHUB_WORKFLOW_SHA"])(
		"rejects a different %s before any build step runs",
		(name) => {
			const run = confirmCheckout(detachedCheckout(), { [name]: older });
			expect(run.status).toBe(1);
			expect(run.stdout).toContain("Checkout pin must equal expected_sha");
		},
	);

	it.each([
		["HEAD", "Checkout HEAD does not match"],
		["refs/tags/v1.2.3", "Checkout tag does not match"],
		["refs/remotes/origin/main", "no longer the canonical main tip"],
	])("rejects a changed %s after pinning", (ref, message) => {
		const checkout = detachedCheckout();
		git(
			["update-ref", ref, ref === "refs/remotes/origin/main" ? newer : older],
			checkout,
		);
		const run = confirmCheckout(checkout);
		expect(run.status).toBe(1);
		expect(run.stdout).toContain(message);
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
function checkCredentials(overrides: EnvOverrides) {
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

	it("forwards only the required signing and FCM names to the reusable candidate", () => {
		const caller = readFileSync(
			join(ROOT, ".github/workflows/android-play-release.yml"),
			"utf8",
		);
		const call = caller.split("\n  candidate:\n")[1]?.split(JOB_SEPARATOR)[0];
		expect(call).toContain(
			"uses: ./.github/workflows/android-play-candidate.yml",
		);
		expect(call).not.toContain("secrets: inherit");
		expect(call?.split("    secrets:\n")[1]?.split("    with:")[0]).toBe(
			credentialNames
				.map((name) => `      ${name}: \${{ secrets.${name} }}\n`)
				.join(""),
		);
		expect(
			workflow
				.split("  workflow_call:\n")[1]
				?.split("    secrets:\n")[1]
				?.split("    outputs:")[0],
		).toBe(
			credentialNames
				.map((name) => `      ${name}:\n        required: true\n`)
				.join(""),
		);
	});

	it("keeps credentials and the only artifact upload behind the main-only gate", () => {
		const build = job("build");
		expect(workflow).toContain("\non:\n  workflow_dispatch:\n");
		expect(workflow).not.toMatch(AUTO_TRIGGER);
		expect(workflow).toContain("\n  workflow_call:\n");
		expect(workflow).toContain("\npermissions:\n  contents: read\n");
		expect(job("source")).not.toMatch(SOURCE_ACCESS);
		expect(build).toContain("\n    environment: android-play-release\n");
		expect(build).not.toContain("\n    environment: release\n");
		expect(
			build.indexOf("Confirm the checked-out source and tag"),
		).toBeLessThan(build.indexOf("secrets."));
		expect(build).toContain("needs: source");
		expect(build).toContain("github.ref == 'refs/heads/main'");
		expect(build).toContain("github.ref_protected");
		expect(build).toContain("needs.source.result == 'success'");
		expect(build).toContain(`ref: \${{ needs.source.outputs.sha }}`);
		expect(build).toContain("persist-credentials: false");
		expect(build).not.toMatch(STORE_ACCESS);
		expect([...workflow.matchAll(ACTION)].map((match) => match[1])).toEqual([
			"actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
			"actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce",
			"pnpm/action-setup@73e46992e05b19abd31f2f3c20e0e7370d762115",
			"actions/setup-java@d1374f8ac74474200d16ef8ecee22c7ae7a51880",
			"./.github/actions/upload-android-release",
		]);
	});
});

// Match the signing job's JDK on GitHub Linux runners, even when their default
// Java changes. Node-only contributors can still run the non-signing tests.
const hostedLinux =
	process.env.GITHUB_ACTIONS === "true" && process.platform === "linux";
const hostedJdk = hostedLinux && process.env.JAVA_HOME_17_X64;
const signingPath = hostedJdk
	? `${join(hostedJdk, "bin")}${delimiter}${process.env.PATH ?? ""}`
	: process.env.PATH;
const jdk = spawnSync("javac", ["-version"], {
	env: { PATH: signingPath, NODE_ENV: "test" },
	encoding: "utf8",
});
const hasJdk =
	jdk.status === 0 && Number(/^javac (\d+)/.exec(jdk.stdout)?.[1]) >= 17;

describe.skipIf(!hasJdk && !hostedLinux)("Android Play signing", () => {
	const password = "synthetic-signing-fixture";
	let fixtures: string;

	function tool(command: string, args: string[]) {
		execFileSync(command, args, {
			cwd: fixtures,
			env: { ...gitEnv, PATH: signingPath, FIXTURE_PASSWORD: password },
			stdio: ["ignore", "pipe", "pipe"],
		});
	}

	beforeAll(() => {
		if (!hasJdk)
			throw new Error("AAB signing fixtures require JDK 17 or later");
		fixtures = mkdtempSync(join(home, "signing-"));
		mkdirSync(join(fixtures, "payload/base/manifest"), { recursive: true });
		writeFileSync(join(fixtures, "payload/BundleConfig.pb"), "fixture config");
		writeFileSync(
			join(fixtures, "payload/base/manifest/AndroidManifest.xml"),
			"fixture manifest",
		);
		tool("jar", [
			"--create",
			"--file",
			"unsigned.aab",
			"--no-manifest",
			"-C",
			"payload",
			".",
		]);
		writeFileSync(join(fixtures, "malformed.aab"), "not a ZIP archive");
		for (const [key, start] of [
			["upload", null],
			["other", null],
			["expired", "-2y"],
			["future", "+2y"],
		] as const) {
			const store = [
				"-keystore",
				`${key}.p12`,
				"-storetype",
				"PKCS12",
				"-storepass:env",
				"FIXTURE_PASSWORD",
			];
			tool("keytool", [
				"-genkeypair",
				...store,
				"-alias",
				key,
				"-dname",
				`CN=${key} fixture`,
				"-keyalg",
				"EC",
				"-groupname",
				"secp256r1",
				"-validity",
				"30",
				...(start ? ["-startdate", start] : []),
			]);
			tool("jarsigner", [
				...store,
				"-signedjar",
				`${key}.aab`,
				"unsigned.aab",
				key,
			]);
			if (key === "upload") {
				tool("keytool", [
					"-exportcert",
					...store,
					"-alias",
					key,
					"-file",
					"upload.der",
				]);
			}
		}
		for (const [archive, entry] of [
			["partial.aab", "unsigned-extra.xml"],
			["tampered.aab", "BundleConfig.pb"],
		] as const) {
			copyFileSync(join(fixtures, "upload.aab"), join(fixtures, archive));
			writeFileSync(join(fixtures, entry), "added after signing");
			tool("jar", ["--update", "--file", archive, entry]);
		}
	});

	function uploadLeaf() {
		const der = readFileSync(join(fixtures, "upload.der"));
		return {
			der,
			sha: createHash("sha256").update(der).digest("hex"),
			pem: new X509Certificate(der).toString(),
		};
	}

	// These labels are from pre-37 and Build Tools 37 verify output. The
	// certificate is the actual ephemeral leaf exported for the AAB above.
	it.each(["Signer #1", "V2 Signer:", "V3.0 Signer:"])(
		"checks the APK leaf independently of the %s label",
		(label) => {
			const { sha, pem } = uploadLeaf();
			const output = `Verifies\nNumber of signers: 1\n${label} certificate SHA-256 digest: ${sha}\n${pem}`;
			expect(matchesUploadCertificate(output, sha)).toBe(true);
		},
	);

	it("rejects ambiguous, malformed and digest-only APK signer reports", () => {
		const { sha, pem, der } = uploadLeaf();
		const count = "Number of signers: 1\n";
		const extra = Buffer.concat([der, der]).toString("base64");
		for (const output of [
			pem,
			`Number of signers: 2\n${pem}`,
			`${count}${count}${pem}`,
			`${count}${pem}${pem}`,
			`${count}${pem}-----BEGIN CERTIFICATE-----`,
			`${count}Signer #1 certificate SHA-256 digest: ${sha}`,
			`${count}-----BEGIN CERTIFICATE-----\n${extra}\n-----END CERTIFICATE-----`,
			`${count}-----BEGIN CERTIFICATE-----\nZm9v\n-----END CERTIFICATE-----`,
			`${count}${pem.replace("\n", "\n!")}`,
			`${count}V2 Signer: certificate DN: CN=Android Debug\n${pem}`,
		]) {
			expect(matchesUploadCertificate(output, sha)).toBe(false);
		}
		expect(matchesUploadCertificate(count + pem, "0".repeat(64))).toBe(false);
	});

	it("rejects a debug leaf even without the printed DN", () => {
		const store = [
			"-keystore",
			"other.p12",
			"-storepass:env",
			"FIXTURE_PASSWORD",
			"-alias",
			"other",
		];
		tool("keytool", [
			"-certreq",
			...store,
			"-dname",
			"CN=Android Debug",
			"-file",
			"debug.csr",
		]);
		tool("keytool", [
			"-gencert",
			...store,
			"-infile",
			"debug.csr",
			"-outfile",
			"debug.der",
		]);
		const der = readFileSync(join(fixtures, "debug.der"));
		const cert = new X509Certificate(der);
		expect(cert.subject).toBe("CN=Android Debug");
		const sha = createHash("sha256").update(der).digest("hex");
		expect(matchesUploadCertificate(`Number of signers: 1\n${cert}`, sha)).toBe(
			false,
		);
	});

	// Use the runner's installed tools, never fetch an SDK in the test suite.
	// The parser cases above still run on JDK-only contributor machines.
	const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
	const tools = join(sdk ?? "", "build-tools", "37.0.0");
	const platform = join(sdk ?? "", "platforms", "android-36", "android.jar");
	const apksigner = join(tools, "apksigner");
	describe.skipIf(!sdk || !existsSync(apksigner) || !existsSync(platform))(
		"Build Tools 37 APK verification",
		() => {
			const signer = (key: string) => [
				"--ks",
				`${key}.p12`,
				"--ks-pass",
				"env:FIXTURE_PASSWORD",
			];
			beforeAll(() => {
				writeFileSync(
					join(fixtures, "AndroidManifest.xml"),
					'<manifest package="com.example.fixture"><application/></manifest>',
				);
				tool(join(tools, "aapt2"), [
					"link",
					"-I",
					platform,
					"--manifest",
					"AndroidManifest.xml",
					"--min-sdk-version",
					"24",
					"--target-sdk-version",
					"36",
					"-o",
					"unsigned.apk",
				]);
			});

			function sign(name: string, ...args: string[]): string {
				const apk = join(fixtures, `${name}.apk`);
				tool(apksigner, ["sign", ...args, "--out", apk, "unsigned.apk"]);
				return apk;
			}

			it.each(["v2", "v2+v3"])("accepts the exact upload leaf (%s)", (name) => {
				const apk = sign(
					name,
					...signer("upload"),
					"--v3-signing-enabled",
					String(name === "v2+v3"),
				);
				verifyApkSigner(apksigner, apk, uploadLeaf().sha);
			});

			it.each([
				["different", signer("other")],
				[
					"multiple",
					[
						...signer("upload"),
						"--v3-signing-enabled",
						"false",
						"--next-signer",
						...signer("other"),
					],
				],
			] as const)("rejects %s APK signers", (name, keys) => {
				const apk = sign(name, ...keys);
				expect(() => verifyApkSigner(apksigner, apk, uploadLeaf().sha)).toThrow(
					"APK must be signed only",
				);
			});

			it("rejects an unsigned APK at apksigner", () => {
				expect(() =>
					verifyApkSigner(
						apksigner,
						join(fixtures, "unsigned.apk"),
						uploadLeaf().sha,
					),
				).toThrow("Command failed");
			});
		},
	);

	const wrongSigner = "not signed by the expected upload certificate";
	it.each([
		["upload", "upload", 0, "jar verified"],
		["malformed", "upload", 1, "ZipException"],
		["unsigned", "upload", 1, wrongSigner],
		["partial", "upload", 16, "unsigned entries"],
		["other", "upload", 1, wrongSigner],
		["tampered", "upload", 1, "digest error for BundleConfig.pb"],
		["expired", "expired", 1, "CertificateExpiredException"],
		["future", "future", 1, "CertificateNotYetValidException"],
	] as const)(
		"checks %s with %s certificate (exit %i)",
		(archive, signer, status, message) => {
			const checkout = mkdtempSync(join(home, "signing-checkout-"));
			const android = join(checkout, "android");
			const keystore = join(checkout, "play-upload.keystore");
			mkdirSync(android);
			symlinkSync(join(ROOT, "scripts"), join(checkout, "scripts"), "dir");
			// Only Gradle's output boundary is substituted. Run the actual workflow
			// block with real X.509 export, signed archives, and both JDK verifiers.
			writeFileSync(
				join(android, "gradlew"),
				`#!/bin/bash
set -eu
mkdir -p app/build/outputs/bundle/release
cp "$FIXTURE_AAB" app/build/outputs/bundle/release/app-release.aab
`,
				{ mode: 0o700 },
			);
			const run = runStep(
				script(job("build"), "Build the candidate with the Play upload key"),
				{
					PATH: signingPath,
					ANDROID_KEYSTORE_BASE64: readFileSync(
						join(fixtures, `${signer}.p12`),
						"base64",
					),
					LO_RELEASE_STORE_FILE: keystore,
					LO_RELEASE_STORE_PASSWORD: password,
					LO_RELEASE_KEY_ALIAS: signer,
					LO_RELEASE_KEY_PASSWORD: password,
					FIXTURE_AAB: join(fixtures, `${archive}.aab`),
				},
				android,
			);
			const log = run.stdout + run.stderr;
			expect(run.status, log).toBe(status);
			expect(log).toContain(message);
			expect(log).not.toContain(password);
			expect(existsSync(keystore)).toBe(false);
			expect(existsSync(join(run.temp, "play-upload.der"))).toBe(false);
			expect(existsSync(join(run.temp, "play-upload-trust.p12"))).toBe(false);
			const evidence = join(run.temp, "play-upload.sha256");
			if (status === 0) {
				const { sha } = uploadLeaf();
				expect(readFileSync(evidence, "utf8")).toBe(`${sha}\n`);
			} else {
				expect(existsSync(evidence)).toBe(false);
			}
		},
	);
});
