// Runs after the strict AAB signature check, with no signing material in scope.
import { execFileSync, spawnSync } from "node:child_process";
import {
	closeSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";

const PACKAGE = "com.localoperator.mobile";
const FCM_RESOURCES = [
	"google_app_id",
	"gcm_defaultSenderId",
	"google_api_key",
	"project_id",
];
const AAB = resolve("android/app/build/outputs/bundle/release/app-release.aab");
const APK = resolve("android/app/build/outputs/apk/release/app-release.apk");
const LIB_64 = /^[\w.+-]+\/lib\/(?:arm64-v8a|x86_64)\/[\w.+-]+\.so$/;
const ELF_LOAD = /^\s*LOAD\s/;
const ELF_ALIGNMENT = /\s(0x[\da-f]+)$/i;
const POSITIVE_INT = /^[1-9]\d*$/;
const FCM_DEFAULT = /^\t\(default\) - \[STR\] "[^"\s]+"$/m;
const SIGNER = /^Signer #\d+ certificate SHA-256 digest: ([0-9a-f]{64})$/gm;
const DEBUG_CERT = /CN=Android Debug/i;
const BUNDLE_16K = /"alignment"\s*:\s*"PAGE_ALIGNMENT_16K"/;

function require(condition: unknown, message: string): asserts condition {
	if (!condition) throw new Error(message);
}

function env(name: string): string {
	const value = process.env[name];
	require(value, `${name} is required.`);
	return value;
}

function run(command: string, args: string[]): string {
	return execFileSync(command, args, {
		encoding: "utf8",
		stdio: ["ignore", "pipe", "inherit"],
	}).trim();
}

function sdkTool(versions: string, relativePath: string): string {
	const tool = readdirSync(versions)
		.sort((a, b) => b.localeCompare(a, "en", { numeric: true }))
		.map((version) => join(versions, version, relativePath))
		.find(existsSync);
	require(tool, `No ${relativePath} found in ${versions}.`);
	return tool;
}

function bundletool(
	temp: string,
): (target: string, ...args: string[]) => string {
	// Reuse AGP's already-resolved bundletool and classpath, not a separate jar
	// download whose version could drift from the bundle writer.
	const init = join(temp, "play-bundletool.gradle");
	const cp = join(temp, "play-bundletool-classpath");
	writeFileSync(
		init,
		`gradle.rootProject { root ->
    root.tasks.register('writePlayBundletoolClasspath') {
        doLast {
            def output = new File(System.getenv('RUNNER_TEMP'), 'play-bundletool-classpath')
            output.text = root.buildscript.configurations.getByName('classpath').asPath
        }
    }
}
`,
	);
	execFileSync(
		"./gradlew",
		[
			"--no-daemon",
			"--no-configuration-cache",
			"-I",
			init,
			"writePlayBundletoolClasspath",
		],
		{
			cwd: "android",
			stdio: "inherit",
		},
	);
	const classpath = readFileSync(cp, "utf8").trim();
	require(classpath, "Gradle did not resolve the bundletool classpath.");
	return (target, ...args) => {
		const result = spawnSync(
			"java",
			[
				"-cp",
				classpath,
				"com.android.tools.build.bundletool.BundleToolMain",
				"dump",
				target,
				`--bundle=${AAB}`,
				...args,
			],
			{
				encoding: "utf8",
			},
		);
		// The resource dump contains Firebase identifiers and the API key. Never
		// include its stdout/stderr (or the config itself) in errors or artifacts.
		require(result.status ===
			0, `bundletool dump ${target} failed (${result.error?.name ?? result.status ?? result.signal}).`);
		return result.stdout.trim();
	};
}

function checkElfAlignment(temp: string, sdk: string): number {
	const readelf = sdkTool(
		join(sdk, "ndk"),
		"toolchains/llvm/prebuilt/linux-x86_64/bin/llvm-readelf",
	);
	const libraries = run("zipinfo", ["-1", AAB])
		.split("\n")
		.filter(
			(name) =>
				name.includes("/lib/arm64-v8a/") || name.includes("/lib/x86_64/"),
		)
		.filter((name) => name.endsWith(".so"));
	require(libraries.length >
		0, "No 64-bit native libraries found in the bundle.");
	const library = join(temp, "play-alignment.so");
	try {
		for (const name of libraries) {
			// unzip accepts patterns; demand a literal, and extract only to a
			// fixed scratch file, never to paths nominated by the archive.
			require(LIB_64.test(name), "Unexpected bundle library path.");
			const fd = openSync(library, "w");
			try {
				execFileSync("unzip", ["-p", AAB, name], {
					stdio: ["ignore", fd, "inherit"],
				});
			} finally {
				closeSync(fd);
			}
			const loads = run(readelf, ["-Wl", library])
				.split("\n")
				.filter((line) => ELF_LOAD.test(line));
			require(loads.length > 0 &&
				loads.every(
					(line) => Number(ELF_ALIGNMENT.exec(line)?.[1]) >= 0x4000,
				), `Bundle library has missing or sub-16 KB ELF LOAD alignment: ${name}`);
		}
	} finally {
		rmSync(library, { force: true });
	}
	return libraries.length;
}

function verify(): void {
	const temp = env("RUNNER_TEMP");
	const sdk = process.env.ANDROID_HOME || env("ANDROID_SDK_ROOT");
	const buildTools = join(sdk, "build-tools");
	const dump = bundletool(temp);
	const attribute = (xpath: string) => dump("manifest", `--xpath=${xpath}`);
	const version = env("LOCAL_OPERATOR_MOBILE_VERSION");
	const code = env("LOCAL_OPERATOR_MOBILE_VERSION_CODE");
	const target = attribute("/manifest/uses-sdk/@android:targetSdkVersion");
	require(attribute("/manifest/@package") ===
		PACKAGE, `AAB must use package ${PACKAGE}.`);
	require(attribute("/manifest/@android:versionName") ===
		version, "AAB versionName differs from the derived Expo version.");
	require(POSITIVE_INT.test(code) &&
		attribute("/manifest/@android:versionCode") ===
			code, "AAB versionCode differs from the derived build number.");
	require(POSITIVE_INT.test(target) &&
		Number(target) >= 36, "AAB targetSdkVersion must be at least 36.");

	for (const name of FCM_RESOURCES) {
		const resource = dump("resources", `--resource=string/${name}`, "--values");
		// The Google Services plugin produces these app-owned default strings
		// from the selected Android Firebase client; a name alone can be empty.
		const app = resource
			.split("\n\n")
			.find((block) => block.startsWith(`Package '${PACKAGE}':\n`));
		require(app &&
			FCM_DEFAULT.test(
				app,
			), `AAB is missing a populated Firebase string/${name} for ${PACKAGE}.`);
	}

	const cert = readFileSync(join(temp, "play-upload.sha256"), "utf8").trim();
	const apkCerts = run(sdkTool(buildTools, "apksigner"), [
		"verify",
		"--print-certs",
		APK,
	]);
	const signers = [...apkCerts.matchAll(SIGNER)];
	require(signers.length === 1 &&
		signers[0]?.[1] === cert &&
		!DEBUG_CERT.test(
			apkCerts,
		), "APK must be signed only by the non-debug upload certificate used for the AAB.");

	// QA sideloads the APK, so its manifest must agree with the AAB's too.
	const badges = run(sdkTool(buildTools, "aapt2"), [
		"dump",
		"badging",
		APK,
	]).split("\n");
	require(badges[0]?.startsWith(
		`package: name='${PACKAGE}' versionCode='${code}' versionName='${version}'`,
	) &&
		badges.includes(
			`targetSdkVersion:'${target}'`,
		), "APK manifest does not match the AAB.");

	require(BUNDLE_16K.test(
		dump("config"),
	), "BundleConfig does not request 16 KB alignment for Play-generated APKs.");
	run(sdkTool(buildTools, "zipalign"), ["-c", "-P", "16", "4", APK]);
	const nativeCount = checkElfAlignment(temp, sdk);

	// Stage exactly these files, after every verification step has passed.
	const stage = join(temp, "android-play-candidate");
	mkdirSync(stage);
	copyFileSync(AAB, join(stage, "app-release.aab"));
	copyFileSync(APK, join(stage, "app-release.apk"));
	const summary = `## Android Play candidate (build only)

- Source: \`${env("TAG")}\` at \`${env("SOURCE_SHA")}\`, verified on dispatched main \`${env("GITHUB_SHA")}\`
- AAB and APK manifests agree: \`${PACKAGE}\`, Expo version \`${version}\`, versionCode \`${code}\`, target SDK \`${target}\`
- Strict AAB JAR signature and APK signature verified against upload certificate SHA-256: \`${cert}\`
- FCM: all four required default strings present in the AAB (${FCM_RESOURCES.join(", ")}); values withheld
- 16 KB: bundle requests 16 KB alignment; release APK passes zipalign; ${nativeCount} 64-bit AAB libraries pass the ELF LOAD check
- No GitHub Release or store upload performed. Play-generated APKs and runtime still need QA.

\`\`\`text
${execFileSync("sha256sum", ["app-release.aab", "app-release.apk"], { cwd: stage, encoding: "utf8" }).trim()}
\`\`\`
`;
	writeFileSync(join(stage, "verification.md"), summary);
	writeFileSync(env("GITHUB_STEP_SUMMARY"), summary, { flag: "a" });
	console.log(summary);
}

try {
	verify();
} catch (error) {
	console.error(
		`::error::${error instanceof Error ? error.message : String(error)}`,
	);
	process.exitCode = 1;
}
