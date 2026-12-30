import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

import {
	ANDROID_FORBIDDEN_PERMISSIONS,
	ANDROID_LOCAL_NETWORK_PERMISSION,
	ANDROID_OPTIONAL_CAMERA_FEATURES,
	checkAndroidBadging,
	checkAndroidManifest,
	checkIosInfoPlist,
	EXPO_NOTIFICATIONS_RECEIVER,
	IOS_EXCEPTION_DOMAINS,
	IOS_FORBIDDEN_KEYS,
	IOS_FORBIDDEN_LOCATION_KEYS,
	LAUNCHER_LABEL,
	summarize,
	TEAM_BRIDGE_RECEIVER,
} from "./native-config";

/**
 * The native-config gate.
 *
 * The two checkers are what the native workflows run against BUILT artefacts —
 * an `Info.plist` converted to JSON and a release merged `AndroidManifest.xml` —
 * so the tests drive the same field names and the same output text the failures
 * carry in CI. The subprocess cases exist because the CLI wiring is where this
 * kind of script fails silently: a guard that skips, a missing exit code, a
 * usage path that exits 0.
 *
 * `os.tmpdir()` and not a directory in the repository: these are throwaway
 * fixtures that must not show up in a reviewer's `git status`. The root is named
 * with this process's pid so two suites running side by side cannot share it.
 */

const ROOT = mkdtempSync(join(tmpdir(), `native-config-test-${process.pid}-`));
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

const SCRIPT = fileURLToPath(new URL("./native-config.ts", import.meta.url));

const writeFixture = (name: string, contents: string): string => {
	const path = join(ROOT, name);
	writeFileSync(path, contents);
	return path;
};

/** The valid plist, as the built product is expected to carry it. */
const validPlist = (): Record<string, unknown> => ({
	ITSAppUsesNonExemptEncryption: false,
	CFBundleIdentifier: "com.localoperator.mobile",
	// The short home-screen label (operator's decision, 2026-11-11) beside the
	// sanitised CFBundleName prebuild still derives from `name`.
	CFBundleDisplayName: "Operator",
	CFBundleName: "LocalOperator",
	UIBackgroundModes: ["remote-notification", "fetch"],
	NSCameraUsageDescription:
		"Take a photo to attach to your message. The photo is sent to your own computer and not saved to your library.",
	NSLocalNetworkUsageDescription:
		"Connect to the relay running on your own computer when it is on the same Wi-Fi network. The app reaches only the address you enter, and does not scan your network.",
	NSLocationWhenInUseUsageDescription:
		"Allow $(PRODUCT_NAME) to use your location to find nearby places and directions you ask for.",
	NSMotionUsageDescription:
		"Allow $(PRODUCT_NAME) to use your motion activity only to make a location you ask for more accurate; it never records your movement.",
	NSAppTransportSecurity: {
		NSAllowsArbitraryLoads: false,
		NSAllowsLocalNetworking: true,
		NSExceptionDomains: Object.fromEntries(
			IOS_EXCEPTION_DOMAINS.map((domain) => [
				domain,
				{ NSExceptionAllowsInsecureHTTPLoads: true },
			]),
		),
	},
});

const fields = (findings: { field: string }[]): string[] =>
	findings.map((finding) => finding.field);

/** The valid manifest, with the attribute order AGP writes varied below. */
const validManifest = (): string => `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android" xmlns:tools="http://schemas.android.com/tools">
  <uses-permission android:name="android.permission.ACCESS_LOCAL_NETWORK"/>
  <uses-permission android:name="android.permission.INTERNET"/>
  <uses-permission android:name="android.permission.RECORD_AUDIO"/>
  <uses-feature android:name="android.hardware.camera" android:required="false"/>
  <uses-feature android:required="false" android:name="android.hardware.camera.autofocus"/>
  <application android:name=".MainApplication" android:label="@string/app_name" android:usesCleartextTraffic="true" android:theme="@style/AppTheme">
    <activity android:name=".MainActivity" android:exported="true"/>
    <receiver android:name="dev.localoperator.teambridge.LoNotificationsService" android:enabled="true" android:exported="false">
      <intent-filter android:priority="-1">
        <action android:name="expo.modules.notifications.NOTIFICATION_EVENT"/>
      </intent-filter>
    </receiver>
  </application>
</manifest>
`;

describe("checkIosInfoPlist", () => {
	it.each([undefined, true, "false"])(
		"rejects a missing or non-boolean compliance flag: %s",
		(value) => {
			const plist = validPlist();
			plist.ITSAppUsesNonExemptEncryption = value;
			expect(checkIosInfoPlist(plist)).toEqual([
				expect.objectContaining({ field: "ITSAppUsesNonExemptEncryption" }),
			]);
		},
	);
	it("passes the configuration the app asks for", () => {
		expect(checkIosInfoPlist(validPlist())).toEqual([]);
	});

	it.each([undefined, "", "   "])(
		"requires the camera usage string the Camera row depends on: %j",
		(value) => {
			/* iOS terminates an app that opens the camera without this key, so a
			 * plugin option that drops it is a crash on first use, not a prompt. */
			const plist = validPlist();
			if (value === undefined) delete plist.NSCameraUsageDescription;
			else plist.NSCameraUsageDescription = value;
			expect(fields(checkIosInfoPlist(plist))).toEqual([
				"NSCameraUsageDescription",
			]);
		},
	);

	it("pins the label the operator chose, not the app name", () => {
		expect(LAUNCHER_LABEL).toBe("Operator");
	});

	// "Local Operator" is the previous value (build 836) and the one Expo would
	// copy from `name` if the infoPlist key were dropped — it must FAIL now.
	it.each([undefined, "Local Operator", "LocalOperator", "Operator ", ""])(
		"rejects a display name other than the home-screen label: %s",
		(value) => {
			const plist = validPlist();
			if (value === undefined) delete plist.CFBundleDisplayName;
			else plist.CFBundleDisplayName = value;
			expect(checkIosInfoPlist(plist)).toEqual([
				expect.objectContaining({ field: "CFBundleDisplayName" }),
			]);
		},
	);

	it.each([
		["absent", undefined],
		["empty", []],
		["another mode only", ["audio"]],
		["a string, not the array", "remote-notification"],
		["remote-notification without the measured fetch", ["remote-notification"]],
		["an extra mode from a plugin", ["remote-notification", "fetch", "audio"]],
	])(
		"requires UIBackgroundModes to be exactly the pinned set (%s)",
		(_label, value) => {
			const plist = validPlist();
			if (value === undefined) delete plist.UIBackgroundModes;
			else plist.UIBackgroundModes = value;
			expect(fields(checkIosInfoPlist(plist))).toContain("UIBackgroundModes");
		},
	);

	it("accepts the pinned set in either order", () => {
		const plist = validPlist();
		plist.UIBackgroundModes = ["fetch", "remote-notification"];
		expect(checkIosInfoPlist(plist)).toEqual([]);
	});

	it("names the missing usage description", () => {
		const plist = validPlist();
		delete plist.NSLocalNetworkUsageDescription;
		expect(fields(checkIosInfoPlist(plist))).toContain(
			"NSLocalNetworkUsageDescription",
		);
	});

	it("rejects an empty usage description, which would show an empty alert", () => {
		const plist = validPlist();
		plist.NSLocalNetworkUsageDescription = "   ";
		expect(fields(checkIosInfoPlist(plist))).toContain(
			"NSLocalNetworkUsageDescription",
		);
	});

	it("requires the local-networking boolean to be true, not merely present", () => {
		const plist = validPlist() as {
			NSAppTransportSecurity: { NSAllowsLocalNetworking: unknown };
		};
		plist.NSAppTransportSecurity.NSAllowsLocalNetworking = false;
		expect(fields(checkIosInfoPlist(plist))).toContain(
			"NSAppTransportSecurity.NSAllowsLocalNetworking",
		);
	});

	it("reports a wholly missing ATS dictionary once", () => {
		const plist = validPlist();
		delete plist.NSAppTransportSecurity;
		expect(fields(checkIosInfoPlist(plist))).toEqual([
			"NSAppTransportSecurity",
		]);
	});

	it("requires every literal-private exception domain, because the list is the trade", () => {
		const plist = validPlist() as {
			NSAppTransportSecurity: {
				NSExceptionDomains: Record<string, unknown>;
			};
		};
		delete plist.NSAppTransportSecurity.NSExceptionDomains["192.168.0.0/16"];
		expect(fields(checkIosInfoPlist(plist))).toEqual([
			'NSAppTransportSecurity.NSExceptionDomains["192.168.0.0/16"]',
		]);
	});

	it("requires each exception to allow insecure loads, or the entry does nothing for http", () => {
		const plist = validPlist() as {
			NSAppTransportSecurity: {
				NSExceptionDomains: Record<string, Record<string, unknown>>;
			};
		};
		plist.NSAppTransportSecurity.NSExceptionDomains["10.0.0.0/8"] = {};
		expect(fields(checkIosInfoPlist(plist))).toEqual([
			'NSAppTransportSecurity.NSExceptionDomains["10.0.0.0/8"].NSExceptionAllowsInsecureHTTPLoads',
		]);
	});

	it("rejects a non-dictionary, which is what a wrong file looks like", () => {
		expect(fields(checkIosInfoPlist("nope"))).toEqual(["Info.plist"]);
	});

	it("reports a photo-library usage string as over-declaration, naming it", () => {
		/* The picker-only design needs no library permission (checklist B10); a
		 * string here means a plugin default crept back in. */
		const plist = validPlist();
		plist[IOS_FORBIDDEN_KEYS[0]] =
			"Allow $(PRODUCT_NAME) to access your photos";
		expect(fields(checkIosInfoPlist(plist))).toEqual([IOS_FORBIDDEN_KEYS[0]]);
	});

	it("reports the add-only photo usage string too — over-declaration the same way", () => {
		/* The picker path never WRITES to the photo library, and the transitive
		 * vector (a merged Info key) does not distinguish read from add: an
		 * "add" string the app does not use is exactly the drift R2 names. */
		const plist = validPlist();
		plist.NSPhotoLibraryAddUsageDescription = "Add to your photos";
		expect(fields(checkIosInfoPlist(plist))).toEqual([
			"NSPhotoLibraryAddUsageDescription",
		]);
	});

	it("reports the over-declaration even when a required key is missing too", () => {
		/* The early returns must not hide it: both findings, one run. */
		const plist = validPlist();
		delete plist.NSLocalNetworkUsageDescription;
		plist[IOS_FORBIDDEN_KEYS[1]] = "Add to your photos";
		expect(fields(checkIosInfoPlist(plist))).toEqual([
			IOS_FORBIDDEN_KEYS[1],
			"NSLocalNetworkUsageDescription",
		]);
	});

	it.each([undefined, "", "   "])(
		"requires the motion usage string, whose absence Apple rejects at upload (ITMS-90683): %j",
		(value) => {
			/* expo-location still links CoreMotion even though the app calls no
			 * motion API; `motionUsagePermission: false` deletes the key and
			 * every upload 0.3.11–0.3.16 failed validation as a result. */
			const plist = validPlist();
			if (value === undefined) delete plist.NSMotionUsageDescription;
			else plist.NSMotionUsageDescription = value;
			expect(fields(checkIosInfoPlist(plist))).toEqual([
				"NSMotionUsageDescription",
			]);
		},
	);

	it.each([undefined, "", "   "])(
		"requires the When-In-Use location string the nearby-places request shows: %j",
		(value) => {
			const plist = validPlist();
			if (value === undefined) delete plist.NSLocationWhenInUseUsageDescription;
			else plist.NSLocationWhenInUseUsageDescription = value;
			expect(fields(checkIosInfoPlist(plist))).toEqual([
				"NSLocationWhenInUseUsageDescription",
			]);
		},
	);

	it.each(IOS_FORBIDDEN_LOCATION_KEYS)(
		"reports the Always location key %s as over-declaration — capture is foreground-only",
		(key) => {
			const plist = validPlist();
			plist[key] = "Allow $(PRODUCT_NAME) to access your location";
			expect(fields(checkIosInfoPlist(plist))).toEqual([key]);
		},
	);
});

describe("checkAndroidManifest", () => {
	it("passes the declarations the app asks for", () => {
		expect(checkAndroidManifest(validManifest())).toEqual([]);
	});

	it("reports a manifest without the Team Bridge receiver (ADR 0010 S2)", () => {
		const manifest = validManifest().replace(
			"dev.localoperator.teambridge.LoNotificationsService",
			"some.other.Receiver",
		);
		expect(fields(checkAndroidManifest(manifest))).toEqual([
			`receiver[${TEAM_BRIDGE_RECEIVER}]`,
		]);
	});

	it("reports Expo's own receiver surviving the merge, which could win dispatch", () => {
		const manifest = validManifest().replace(
			"  </application>",
			`    <receiver android:name="${EXPO_NOTIFICATIONS_RECEIVER}" android:exported="false"/>\n  </application>`,
		);
		expect(fields(checkAndroidManifest(manifest))).toEqual([
			`receiver[${EXPO_NOTIFICATIONS_RECEIVER}]`,
		]);
	});

	it("is not satisfied by a commented-out receiver", () => {
		const manifest = validManifest()
			.replace("<receiver android:name", "<!-- <receiver android:name")
			.replace("</receiver>", "</receiver> -->");
		expect(fields(checkAndroidManifest(manifest))).toEqual([
			`receiver[${TEAM_BRIDGE_RECEIVER}]`,
		]);
	});

	it("tolerates attribute order and whitespace variations AGP may write", () => {
		const manifest = validManifest().replace(
			'android:usesCleartextTraffic="true"',
			'  android:usesCleartextTraffic = "true" ',
		);
		expect(checkAndroidManifest(manifest)).toEqual([]);
	});

	it("reports a manifest without cleartext permission, naming the attribute", () => {
		const manifest = validManifest().replace(
			' android:usesCleartextTraffic="true"',
			"",
		);
		expect(fields(checkAndroidManifest(manifest))).toEqual([
			"application@android:usesCleartextTraffic",
		]);
	});

	it('rejects cleartextTraffic="false", which reads as permitted but is not', () => {
		const manifest = validManifest().replace(
			'android:usesCleartextTraffic="true"',
			'android:usesCleartextTraffic="false"',
		);
		expect(fields(checkAndroidManifest(manifest))).toEqual([
			"application@android:usesCleartextTraffic",
		]);
	});

	it("reports the local-network permission when it is missing", () => {
		const manifest = validManifest().replace(
			'  <uses-permission android:name="android.permission.ACCESS_LOCAL_NETWORK"/>\n',
			"",
		);
		expect(fields(checkAndroidManifest(manifest))).toEqual([
			`uses-permission[${ANDROID_LOCAL_NETWORK_PERMISSION}]`,
		]);
	});

	it("does not let a commented-out permission satisfy the check", () => {
		const manifest = validManifest().replace(
			'  <uses-permission android:name="android.permission.ACCESS_LOCAL_NETWORK"/>',
			'  <!-- <uses-permission android:name="android.permission.ACCESS_LOCAL_NETWORK"/> -->',
		);
		expect(fields(checkAndroidManifest(manifest))).toEqual([
			`uses-permission[${ANDROID_LOCAL_NETWORK_PERMISSION}]`,
		]);
	});

	it("does not let the platform-gated <uses-permission-sdk-23 …> satisfy the check", () => {
		// The tag-name boundary: a word boundary also matches before the hyphen, so
		// a fixture whose ONLY local-network element is the sdk-23 form used to
		// exit 0 while the release manifest carried no plain declaration at all.
		const manifest = validManifest().replace(
			'  <uses-permission android:name="android.permission.ACCESS_LOCAL_NETWORK"/>',
			'  <uses-permission-sdk-23 android:name="android.permission.ACCESS_LOCAL_NETWORK"/>',
		);
		expect(fields(checkAndroidManifest(manifest))).toEqual([
			`uses-permission[${ANDROID_LOCAL_NETWORK_PERMISSION}]`,
		]);
	});

	it("reports a manifest that is not the shape expected", () => {
		expect(fields(checkAndroidManifest("<manifest/>"))).toEqual([
			"AndroidManifest.xml",
			`uses-permission[${ANDROID_LOCAL_NETWORK_PERMISSION}]`,
			`receiver[${TEAM_BRIDGE_RECEIVER}]`,
			...ANDROID_OPTIONAL_CAMERA_FEATURES.map(
				(feature) => `uses-feature[${feature}]@android:required`,
			),
		]);
	});

	it.each([
		"uses-permission",
		"uses-permission-sdk-23",
		"uses-permission-sdk-m",
	])("rejects direct CAMERA access via %s even with a max SDK", (tag) => {
		const manifest = validManifest().replace(
			"</manifest>",
			`<${tag} android:maxSdkVersion="36" android:name='android.permission.CAMERA'/></manifest>`,
		);
		expect(fields(checkAndroidManifest(manifest))).toEqual([
			"uses-permission[android.permission.CAMERA]",
		]);
	});

	/* PR #278 round 1, R1: CAMERA implies a required back camera on Google
	 * Play unless both implied features are declared optional. */
	it.each(ANDROID_OPTIONAL_CAMERA_FEATURES)(
		'requires %s declared android:required="false"',
		(feature) => {
			const line = validManifest()
				.split("\n")
				.find((item) => item.includes(`"${feature}"`));
			if (line === undefined) throw new Error("fixture lacks the feature");
			const missing = validManifest().replace(`${line}\n`, "");
			const requiredTrue = validManifest().replace(
				line,
				line.replace('android:required="false"', 'android:required="true"'),
			);
			const defaulted = validManifest().replace(
				line,
				line.replace(' android:required="false"', ""),
			);
			const field = `uses-feature[${feature}]@android:required`;
			for (const manifest of [missing, requiredTrue, defaulted]) {
				expect(fields(checkAndroidManifest(manifest))).toEqual([field]);
			}
		},
	);

	it("accepts the optional camera features in single quotes", () => {
		const manifest = validManifest().replace(
			'<uses-feature android:name="android.hardware.camera" android:required="false"/>',
			"<uses-feature android:name='android.hardware.camera' android:required='false'/>",
		);
		expect(checkAndroidManifest(manifest)).toEqual([]);
	});

	it("reports a library-manifest media permission the merge brought in", () => {
		/* What expo-image-picker's own manifest would contribute without the
		 * blockedPermissions list, in addition to CAMERA. */
		const manifest = validManifest().replace(
			'  <uses-permission android:name="android.permission.INTERNET"/>',
			'  <uses-permission android:name="android.permission.INTERNET"/>\n  <uses-permission android:name="android.permission.READ_EXTERNAL_STORAGE"/>\n  <uses-permission android:name="android.permission.READ_MEDIA_IMAGES"/>',
		);
		expect(fields(checkAndroidManifest(manifest))).toEqual([
			"uses-permission[android.permission.READ_EXTERNAL_STORAGE]",
			"uses-permission[android.permission.READ_MEDIA_IMAGES]",
		]);
	});

	it("reports a platform-gated permission too — it still declares on old platforms", () => {
		const permutation = ANDROID_FORBIDDEN_PERMISSIONS[2] ?? "";
		const manifest = validManifest().replace(
			'  <uses-permission android:name="android.permission.INTERNET"/>',
			`  <uses-permission android:name="android.permission.INTERNET"/>\n  <uses-permission-sdk-23 android:name="${permutation}"/>`,
		);
		expect(fields(checkAndroidManifest(manifest))).toEqual([
			`uses-permission[${permutation}]`,
		]);
	});

	it("reports the adjacent media/storage spellings a plugin bump could contribute", () => {
		/* Agent review round 1, R2: the names a transitively-merged library
		 * manifest could declare while the five original entries stay absent.
		 * Drift-protection — QA round 1 found none of them live in the built
		 * artefacts — and this keeps that true. */
		for (const permission of [
			"android.permission.READ_MEDIA_VISUAL_USER_SELECTED",
			"android.permission.ACCESS_MEDIA_LOCATION",
			"android.permission.MANAGE_EXTERNAL_STORAGE",
			"android.permission.READ_MEDIA_AUDIO",
		]) {
			const manifest = validManifest().replace(
				'  <uses-permission android:name="android.permission.INTERNET"/>',
				`  <uses-permission android:name="android.permission.INTERNET"/>\n  <uses-permission android:name="${permission}"/>`,
			);
			expect(fields(checkAndroidManifest(manifest))).toEqual([
				`uses-permission[${permission}]`,
			]);
		}
	});

	it("catches a single-quoted declaration — quote style cannot slip an absence check", () => {
		const manifest = validManifest().replace(
			'  <uses-permission android:name="android.permission.INTERNET"/>',
			"  <uses-permission android:name='android.permission.INTERNET'/>\n  <uses-permission android:name='android.permission.READ_MEDIA_IMAGES'/>",
		);
		expect(fields(checkAndroidManifest(manifest))).toEqual([
			"uses-permission[android.permission.READ_MEDIA_IMAGES]",
		]);
	});

	it("does not flag the microphone, which the STT feature declares", () => {
		/* The forbidden list is media-and-camera only; RECORD_AUDIO is in the
		 * valid manifest above precisely so this direction is asserted. */
		expect(checkAndroidManifest(validManifest())).toEqual([]);
	});
});

/* Shaped like the real `aapt2 dump badging` output: the label lines sit among
 * the package, sdk and activity lines, and the version step reads only line 1. */
const badging = (labels: string[]): string =>
	[
		"package: name='com.localoperator.mobile' versionCode='1' versionName='0.0.0'",
		"minSdkVersion:'24'",
		...labels,
		"launchable-activity: name='com.localoperator.mobile.MainActivity'  label='' icon=''",
	].join("\n");

describe("checkAndroidBadging", () => {
	it("accepts the short launcher label", () => {
		expect(
			checkAndroidBadging(badging(["application-label:'Operator'"])),
		).toEqual([]);
	});

	it("rejects the previous label, the full app name that truncates", () => {
		expect(
			checkAndroidBadging(badging(["application-label:'Local Operator'"])),
		).toEqual([
			expect.objectContaining({
				field: "application-label",
				problem: expect.stringContaining('found "Local Operator"'),
			}),
		]);
	});

	it("rejects a badging with no label line, e.g. only its first line", () => {
		expect(checkAndroidBadging(badging([]))).toEqual([
			expect.objectContaining({
				field: "application-label",
				problem: expect.stringContaining("missing"),
			}),
		]);
	});

	it("rejects a locale override that differs, naming the locale", () => {
		expect(
			checkAndroidBadging(
				badging([
					"application-label:'Operator'",
					"application-label-fr:'Opérateur local'",
					"application-label-de:'Operator'",
				]),
			),
		).toEqual([expect.objectContaining({ field: "application-label-fr" })]);
	});
});

describe("summarize", () => {
	it("names the concrete things checked, not a generic pass", () => {
		expect(summarize("ios")).toContain("NSAllowsLocalNetworking");
		expect(summarize("ios")).toContain('CFBundleDisplayName="Operator"');
		expect(summarize("ios")).toContain("NSMotionUsageDescription");
		expect(summarize("ios")).toContain("NSLocationWhenInUseUsageDescription");
		expect(summarize("android-badging")).toContain(
			'application-label="Operator"',
		);
		expect(summarize("android")).toContain(
			'android:usesCleartextTraffic="true"',
		);
		expect(summarize("android")).toContain(
			'android.hardware.camera and android.hardware.camera.autofocus declared required="false"',
		);
	});
});

it("selects the patched Android picker source instead of Expo's precompiled AAR", () => {
	// Exercise the same resolver the Gradle settings plugin reads. The npm
	// package ships both Kotlin and an unpatched local Maven publication.
	const root = fileURLToPath(new URL("../../", import.meta.url));
	const resolved = JSON.parse(
		execFileSync(
			process.execPath,
			[
				join(root, "node_modules/expo/bin/autolinking"),
				"resolve",
				"--platform",
				"android",
				"--json",
			],
			{ cwd: root, encoding: "utf8" },
		),
	);
	const picker = resolved.modules.find(
		(module: { packageName: string }) =>
			module.packageName === "expo-image-picker",
	);
	expect(picker.packageVersion).toBe("57.0.20");
	const [project] = picker.projects;
	expect(resolved.configuration.buildFromSource).toContain(project.name);
	const source = readFileSync(
		join(
			project.sourceDir,
			"src/main/java/expo/modules/imagepicker/ImagePickerModule.kt",
		),
		"utf8",
	);
	const launch = source.slice(
		source.indexOf('AsyncFunction("launchCameraAsync")'),
		source.indexOf('AsyncFunction("launchImageLibraryAsync")'),
	);
	expect(launch).toContain("ensureTargetActivityIsAvailable(options)");
	expect(
		launch,
	).toContain(`val delegatedStill = options.mediaTypes.singleOrNull() == JSMediaTypes.IMAGES &&
        context.packageManager.getPackageInfo(context.packageName, PackageManager.GET_PERMISSIONS)
          .requestedPermissions?.contains(Manifest.permission.CAMERA) != true
      if (!delegatedStill) {
        ensureCameraPermissionsAreGranted()
      }`);
	expect(launch.split("ensureCameraPermissionsAreGranted()")).toHaveLength(2);
});

describe("CLI", () => {
	const run = (
		args: string[],
	): { status: number; stdout: string; stderr: string } => {
		try {
			const stdout = execFileSync(process.execPath, [SCRIPT, ...args], {
				encoding: "utf8",
			});
			return { status: 0, stdout, stderr: "" };
		} catch (error) {
			const failed = error as {
				status?: number;
				stdout?: string;
				stderr?: string;
			};
			return {
				status: failed.status ?? -1,
				stdout: failed.stdout ?? "",
				stderr: failed.stderr ?? "",
			};
		}
	};

	it("exits 0 on a built plist and on a merged manifest", () => {
		const plist = writeFixture("Info.json", JSON.stringify(validPlist()));
		expect(run(["ios", plist]).status).toBe(0);
		const manifest = writeFixture("AndroidManifest.xml", validManifest());
		expect(run(["android", manifest]).status).toBe(0);
		const apk = writeFixture(
			"badging.txt",
			badging(["application-label:'Operator'"]),
		);
		expect(run(["android-badging", apk]).status).toBe(0);
	});

	it("exits 1 on an APK still labelled with the full app name", () => {
		const apk = writeFixture(
			"badging-old.txt",
			badging(["application-label:'Local Operator'"]),
		);
		const result = run(["android-badging", apk]);
		expect(result.status).toBe(1);
		expect(result.stderr).toContain("application-label");
	});

	it("exits 1 and names the field when an artefact has lost a declaration", () => {
		const plist = validPlist();
		delete plist.NSAppTransportSecurity;
		const path = writeFixture("Info-incomplete.json", JSON.stringify(plist));
		const result = run(["ios", path]);
		expect(result.status).toBe(1);
		expect(result.stderr).toContain("NSAppTransportSecurity");
	});

	it("exits 2 on usage, so a miswired step is never a pass", () => {
		expect(run(["nonsense"]).status).toBe(2);
		expect(run([]).status).toBe(2);
	});

	it("exits 1 when the file does not exist", () => {
		expect(run(["ios", join(ROOT, "does-not-exist.json")]).status).toBe(1);
	});
});
