import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import type { ExpoConfig } from "expo/config";

/**
 * App configuration.
 *
 * Native config is JSON-shaped on purpose — Expo evaluates this file in a plain
 * Node process, so it cannot import the app's TypeScript theme module. What it
 * CAN do is read the design kit's tokens directly, which is why this is
 * `app.config.ts` rather than `app.json`: the splash and adaptive-icon grounds
 * are the same `canvas` role the app renders on, and hardcoding a second copy of
 * that hex here is exactly the drift the token file exists to prevent.
 *
 * Resolution follows the contract documented in tokens.json `$meta.themeContract`:
 * every colour token is either `{ value }` (theme-invariant) or `{ light, dark }`,
 * and a reader resolves a theme with `value ?? token[theme]`.
 */
type Token = { value?: string; light?: string; dark?: string };

const tokens = JSON.parse(
	readFileSync(join(__dirname, "design/tokens/tokens.json"), "utf8"),
) as { color: Record<string, Record<string, Token>> };

/** Read a colour role by its dotted path, e.g. `surface.canvas`. */
const color = (path: string, theme: "light" | "dark"): string => {
	const parts = path.split(".");
	let node: unknown = tokens.color;
	for (const part of parts) {
		node = (node as Record<string, unknown>)[part];
	}
	const token = node as Token | undefined;
	const value = token?.value ?? token?.[theme];
	if (!value) {
		throw new Error(
			`app.config.ts: no colour token at color.${path} for the ${theme} theme`,
		);
	}
	return value;
};

// Android's ReactFontManager looks up a family, not the TTF's internal
// name. Only expo-font's XML form registers the family and its weights;
// plain paths only support exact asset basenames like JetBrainsMono-Regular.
// RN applies numeric weights on API 28+; on earlier Android it picks the
// family's nearest normal/bold style (ReactFontManager.TypefaceStyle).
const nativeFontFamilies = [
	{
		fontFamily: "Figtree",
		fontDefinitions: [
			{ path: "./design/fonts/Figtree-Regular.ttf", weight: 400 },
			{ path: "./design/fonts/Figtree-Medium.ttf", weight: 500 },
			{ path: "./design/fonts/Figtree-SemiBold.ttf", weight: 600 },
		],
	},
	{
		fontFamily: "JetBrains Mono",
		fontDefinitions: [
			{ path: "./design/fonts/JetBrainsMono-Regular.ttf", weight: 400 },
			{ path: "./design/fonts/JetBrainsMono-SemiBold.ttf", weight: 600 },
		],
	},
];

/**
 * The bundled notification sounds, as project-relative paths for the
 * expo-notifications plugin. Read from the export manifest (plain JSON, for
 * the same reason the tokens are read above) rather than listed by hand, so
 * the files the plugin copies are exactly the files the manifest pins.
 */
const notificationSoundFiles = (): string[] => {
	const manifest = JSON.parse(
		readFileSync(
			join(__dirname, "assets/notification-sounds/manifest.json"),
			"utf8",
		),
	) as { sounds: { file: string }[] };
	return manifest.sounds.map(
		(sound) => `./assets/notification-sounds/${sound.file}`,
	);
};

/**
 * The Android FCM client config (`google-services.json`), or `undefined`.
 *
 * WHY IT IS OPTIONAL. Team Bridge push on Android reaches the phone through FCM,
 * and `getDevicePushTokenAsync` can only mint an FCM token in a build that
 * carries this file (Expo prebuild copies it into `android/app/` and applies the
 * Google Services Gradle plugin only when `android.googleServicesFile` is set).
 * Every build that exists today — the debug APK, the PR CI jobs, the web
 * export, a contributor's `expo start` — has no such file, and must keep
 * building: without it the token read throws, `registerTeamBridgeDevice`
 * answers `failed`, and the app stays push-disabled but otherwise whole.
 *
 * WHY IT IS NOT COMMITTED. Google does not treat the Firebase client config as
 * a secret (it ships inside every APK), but `.gitignore` keeps it out of this
 * public repository, and that decision stands: the project is FCM-only (the
 * operator's 2026-10-29 decision — no Analytics, Crashlytics or any other
 * Firebase product), and the file names a project that is the operator's to
 * publish or not. CI materialises it from the `GOOGLE_SERVICES_JSON_BASE64`
 * secret (`scripts/ci/google-services.ts`) and points this variable at it.
 *
 * Resolution, in order:
 *  1. `GOOGLE_SERVICES_JSON_PATH` set → that file, which MUST exist. An explicit
 *     path to nothing is a broken CI step, and silently building a
 *     push-disabled release from it is the failure this refuses.
 *  2. `./google-services.json` at the project root (a local release build) →
 *     that file.
 *  3. Otherwise `undefined`: no FCM, every other behaviour unchanged.
 *
 * Exported (and given its inputs) so the three branches are testable without
 * touching the real filesystem (`scripts/google-services-config.test.ts`).
 */
export function resolveGoogleServicesFile(
	env: Record<string, string | undefined>,
	exists: (path: string) => boolean,
	root: string,
): string | undefined {
	const explicit = env.GOOGLE_SERVICES_JSON_PATH?.trim();
	if (explicit) {
		const absolute = isAbsolute(explicit) ? explicit : join(root, explicit);
		if (!exists(absolute)) {
			throw new Error(
				`app.config.ts: GOOGLE_SERVICES_JSON_PATH names ${explicit}, which does not exist`,
			);
		}
		return explicit;
	}
	return exists(join(root, "google-services.json"))
		? "./google-services.json"
		: undefined;
}

const googleServicesFile = resolveGoogleServicesFile(
	process.env,
	existsSync,
	__dirname,
);

// A placeholder reverse-DNS identity. Store submission needs a package name
// registered to the publisher, which is an account decision rather than a code
// one (docs/publishing/checklist.md item B2) — changing it later is a store-side
// operation, and nothing in the app depends on the value.
const BUNDLE_ID = "com.localoperator.mobile";

/* The microphone usage string, named once because TWO consumers declare it: the
 * `ios.infoPlist` block below, and the image-picker plugin's
 * `microphonePermission` option. Passing the SAME sentence to both keeps the
 * plugin a no-op for the microphone: its own default ("Allow $(PRODUCT_NAME) to
 * access your microphone") would replace this sentence, and `false` — the way to
 * keep the plugin from writing anything — would delete the key from the plist
 * AND block `RECORD_AUDIO` on Android, which the STT feature needs. */
const MICROPHONE_USAGE =
	"Record voice messages, which your computer sends to its speech service to transcribe. If you add this phone to Voice Lock, a short voice sample goes through your computer to Radient to update your stored voiceprint.";

/* The camera usage string — the sentence iOS shows in its consent prompt the
 * first time the reader presses Camera in the composer's add-image sheet (never
 * at launch: `prepareCamera` in `src/features/session/attach.ts` asks at the
 * moment of use). Declared through the image-picker plugin's `cameraPermission`
 * option, which writes `NSCameraUsageDescription`. Android blocks the direct
 * permission independently; its camera UI belongs to another app.
 * `scripts/ci/native-config.ts` requires the key on the built plist, because a
 * missing string is a crash on first use rather than a prompt.
 *
 * English only, like the microphone string: no `locales` entry or
 * InfoPlist.strings exists in this app (see `LAUNCHER_LABEL`), and adding the
 * first one is its own change across every usage string at once. The sentence
 * says what is true: the photo goes to the reader's own computer with the
 * message, and the app does not save it to their library. */
const CAMERA_USAGE =
	"Take a photo to attach to your message. The photo is sent to your own computer and not saved to your library.";

/* THE HOME-SCREEN LABEL, deliberately shorter than the app's name.
 *
 * The operator's decision (2026-11-11): the label under the icon reads
 * "Operator". "Local Operator" is 14 characters, wider than an iOS icon cell,
 * and SpringBoard squeezes the whitespace out of a label before truncating it,
 * so even a correct `CFBundleDisplayName: "Local Operator"` rendered as
 * "LocalOpera…" on a phone (build 836). A label that fits is the only fix —
 * there is no plist key that wraps or shrinks it.
 *
 * ONLY THE LAUNCHER LABEL CHANGES. `name` below stays "Local Operator": it is
 * the in-app name, the Xcode target / `PRODUCT_NAME` prebuild derives, and the
 * name App Store Connect and the Play listing carry (those are set in the
 * stores, docs/publishing/apple-app-store.md). Two consumers read this value —
 * `ios.infoPlist.CFBundleDisplayName` and the Android launcher-label plugin —
 * and `scripts/ci/native-config.ts` asserts it on both built artefacts, with
 * its own copy of the string on purpose (a gate must not import what it
 * checks). No `locales` entry or InfoPlist.strings exists to override it per
 * language; adding one must carry the same label. */
const LAUNCHER_LABEL = "Operator";

/* DERIVED, NOT REMEMBERED (ADR 0004, "Versioning").
 *
 * Every build path in `.github/workflows` runs `scripts/ci/version.ts --write`
 * before `expo prebuild`, and that script exports these two values into the job:
 * the git tag supplies the human-facing version, and the build number is the
 * repository-global sequence `docs/ci.md` documents (an internal build claims the
 * last release's counter plus the commits since; a release claims the counter
 * itself) — never `github.run_number`, which is per workflow. Nothing else may set
 * them, or two builds of the same commit could claim the same version.
 *
 * UNSET IS THE LOCAL CASE, and it is deliberately the previous behaviour: a
 * contributor's `expo start` or local `expo prebuild` sees no variables, so the
 * version stays the placeholder and the platforms supply their own build number.
 * That is why this reads the environment rather than a generated file — a
 * generated file would have to exist for local development too, and would then be
 * a committed number that two branches can disagree about.
 *
 * The values are strings on the way in and typed on the way out: `ios.buildNumber`
 * is a string and `android.versionCode` is an integer, and neither is set at all
 * when there is no build number, so an unset variable is genuinely absent from
 * the generated project instead of present and empty.
 */
const version = process.env.LOCAL_OPERATOR_MOBILE_VERSION ?? "0.0.0";
const buildNumber = Number(
	process.env.LOCAL_OPERATOR_MOBILE_VERSION_CODE ?? "0",
);
if (!Number.isInteger(buildNumber) || buildNumber < 0) {
	// A non-numeric build number would reach `expo prebuild` and be written into
	// the native projects, where the stores reject it at upload — a failure that
	// costs a whole release cycle to discover. Fail here instead, where the value
	// entered.
	throw new Error(
		`LOCAL_OPERATOR_MOBILE_VERSION_CODE must be a non-negative integer, got ${process.env.LOCAL_OPERATOR_MOBILE_VERSION_CODE}`,
	);
}

const config: ExpoConfig = {
	name: "Local Operator",
	slug: "local-operator-mobile",
	version,
	// `scheme` is what makes `localoperator://s/<sessionId>` deep links resolve
	// (docs/ux/flows.md § 11); expo-router derives its linking config from it.
	scheme: "localoperator",
	orientation: "portrait",
	userInterfaceStyle: "automatic",
	// No `newArchEnabled`: the new architecture is the only architecture in SDK 57,
	// and the flag was removed from the config type rather than left as a no-op.
	icon: "./design/app-icon/ios/icon-light-1024.png",
	assetBundlePatterns: ["**/*"],
	ios: {
		bundleIdentifier: BUNDLE_ID,
		supportsTablet: true,
		// `CFBundleVersion`. Omitted when there is no build number, so a local
		// prebuild keeps whatever the template generates.
		...(buildNumber > 0 ? { buildNumber: String(buildNumber) } : {}),
		// The Apple team automatic signing resolves against. Omitted when unset, so a
		// contributor without a team id still prebuilds and Xcode falls back to the
		// local default. CI sets `APPLE_TEAM_ID` from the repository secret and
		// `ios.yml` reads this field back out of the resolved config and fails when
		// the two disagree — the WIRING is the part that was missing (review M4: the
		// variable sat in a step's environment with no reader anywhere, which is the
		// same defect class as the version wiring).
		...(process.env.APPLE_TEAM_ID
			? { appleTeamId: process.env.APPLE_TEAM_ID }
			: {}),
		// iOS 26 renders icons through Liquid Glass; the three appearances are
		// authored assets (brand-kit § 6.4). The tinted variant is greyscale by
		// definition — a coloured one is wrong, not merely worse.
		icon: {
			light: "./design/app-icon/ios/icon-light-1024.png",
			dark: "./design/app-icon/ios/icon-dark-1024.png",
			tinted: "./design/app-icon/ios/icon-tinted-1024.png",
		},
		// The microphone CAPABILITY DECLARATION. Two features record through it, and
		// the usage string names both. The app uploads either recording only to the
		// reader's own computer, and neither stops there. A dictation clip goes on to
		// the speech-to-text service that computer uses, which is Radient when it is
		// signed in to Radient and otherwise ElevenLabs or OpenAI under the reader's
		// own key (mobile-stt design §1). The optional Voice Lock phone sample goes
		// on to Radient, which keeps only an encrypted voiceprint. The store privacy
		// answers declare audio data for both (docs/publishing/apple-app-store.md
		// § 4.1, google-play.md § 5.1). The string is the prompt iOS shows the first
		// time the reader presses the mic or starts a Voice Lock sample — never at
		// first launch.
		infoPlist: {
			// The label under the home-screen icon — see `LAUNCHER_LABEL`. Set here
			// rather than left to Expo's `withDisplayName`, which would copy `name`
			// ("Local Operator") and truncate; the store name is unaffected.
			CFBundleDisplayName: LAUNCHER_LABEL,
			// Export compliance (§5 in docs/publishing/apple-app-store.md): native
			// TLS, Keychain and expo-crypto use Apple's OS cryptography. The lockfile's
			// node-forge belongs to Expo CLI tooling, not the shipped app. Reassess if
			// a dependency brings its own crypto rather than silently inheriting this.
			ITSAppUsesNonExemptEncryption: false,
			NSMicrophoneUsageDescription: MICROPHONE_USAGE,
			// The silent-wake capability (ADR 0006 §1.5, §5). The cloud's attention
			// push is `content-available: 1` with `apns-push-type: background` and no
			// alert; without `remote-notification` here iOS never runs app code for it,
			// so a conversation acknowledged on the desktop leaves the icon badge and
			// its delivered banners stale until the next launch. The handler is
			// `src/notifications/background-task.ts`. Declared HERE rather than via
			// the expo-notifications plugin's `enableBackgroundRemoteNotifications`
			// so the one Info.plist list names every mode the app claims; a plugin
			// that contributes another mode is merged into this array by prebuild,
			// and `scripts/ci/native-config.ts` pins the exact built set
			// (`IOS_BACKGROUND_MODES`), so a new mode is a deliberate change.
			// Measured with `expo config --type introspect`: the built list is
			// ["remote-notification", "fetch"] — expo-task-manager's auto-applied
			// prebuild plugin (`withTaskManager.js`) appends `fetch` unconditionally.
			// Nothing here schedules a background fetch; the extra mode is that
			// dependency's, not a capability this app relies on.
			// Android needs no mode: a data-only FCM message reaches
			// `onMessageReceived`, which runs the registered task. The clear happens
			// only WARM (backgrounded, not killed): a killed app runs the task
			// headless with no React root, so no signed-in scope exists and the task
			// returns NoData; the next open corrects the badge as before.
			UIBackgroundModes: ["remote-notification"],
			// The local-network ACCESS declaration (ADR 0002 §5). iOS shows this
			// string in its one-time "allow this app on your network" alert, which
			// appears the first time the app reaches a local address — for this app,
			// the relay on the reader's own computer at a same-Wi-Fi address such as
			// http://192.168.1.50:4098 — never at launch. TN3179 is explicit that an
			// app which accesses the local network adds the key, and that a direct
			// TCP connection is a triggering operation. The permission is per-app and
			// recorded, so a reader sees this alert at most once; when the app fails
			// instead, the connection copy names the Settings path (tunnel-verdict).
			NSLocalNetworkUsageDescription:
				"Connect to the relay running on your own computer when it is on the same Wi-Fi network. The app reaches only the address you enter, and does not scan your network.",
			// ATS for the same case, configured to be SAFE UNDER BOTH READINGS of
			// Apple's own page, because that page carries two that disagree (quoted
			// and kept in ADR 0002 §5): one says iOS 17+ "no longer allows
			// connections to IP addresses by default" and directs you to add "IP
			// addresses … in the NSExceptionDomains dictionary"; the other says the
			// local networking exception enables "IP addresses that they would
			// otherwise restrict". So this ships BOTH mechanisms: the boolean, and
			// one CIDR exception for each literal private range the app's own URL
			// validation accepts (connection/profile.ts). NSAllowsArbitraryLoads is
			// false and the exception entries touch no TLS requirement.
			//
			// The trade, stated rather than discovered: the CIDR entries are the
			// whole list — an address outside them still depends on the boolean
			// being read the lenient way, and Android's equivalent flag is app-wide,
			// so a public http:// host stays refused on iOS where Android would
			// allow it. That asymmetry is recorded in ADR 0002 §5, and the device
			// procedure that settles which mechanism the OS honours is §7 S10.
			NSAppTransportSecurity: {
				NSAllowsArbitraryLoads: false,
				NSAllowsLocalNetworking: true,
				NSExceptionDomains: {
					"10.0.0.0/8": { NSExceptionAllowsInsecureHTTPLoads: true },
					"100.64.0.0/10": { NSExceptionAllowsInsecureHTTPLoads: true },
					"169.254.0.0/16": { NSExceptionAllowsInsecureHTTPLoads: true },
					"172.16.0.0/12": { NSExceptionAllowsInsecureHTTPLoads: true },
					"192.168.0.0/16": { NSExceptionAllowsInsecureHTTPLoads: true },
				},
			},
		},
		// Enables iOS Time-Sensitive Notifications so `needs_you` pushes (open
		// asks, urgent notices, failed turns) carrying APNs
		// `interruption-level: "time-sensitive"` can break through Focus and
		// Scheduled Summary. Paired with the "Time-Sensitive Notifications"
		// capability on App ID `com.localoperator.mobile` and the manually
		// regenerated `Local Operator iOS App Store` distribution profile, and
		// fail-closed verified on both the profile and exported IPA in
		// `scripts/ci/ios-signing.py`.
		entitlements: {
			"com.apple.developer.usernotifications.time-sensitive": true,
		},
	},
	android: {
		package: BUNDLE_ID,
		// The value both stores compare for monotonicity. Omitted when there is no
		// build number, for the same reason as `ios.buildNumber`.
		...(buildNumber > 0 ? { versionCode: buildNumber } : {}),
		// `adjustResize` is Expo's default, stated here because the composer's
		// keyboard math depends on it (`src/features/session/keyboard-frame.ts`).
		// The app is edge-to-edge (enforced from Android 15 / RN 0.81), and an
		// edge-to-edge window is NOT shrunk by the IME even under adjustResize: the
		// keyboard is an inset, `useWindowDimensions()` keeps the full height and
		// the keyboard event's overlap is the keyboard's height — the iOS contract,
		// which the composer's lift and the screen's ceiling both read. "pan" would
		// instead slide the whole window up under the header, and should the window
		// ever resize, the overlap reads 0 against an already-shortened window, so
		// the ceiling stays right either way.
		// `react-native-keyboard-controller` (the composer's per-frame lift) also
		// requires `adjustResize`: it reads the IME's inset animation and sets the
		// same mode itself. It ships no config plugin, so nothing else is declared.
		softwareKeyboardLayoutMode: "resize",
		// FCM for Team Bridge push; absent unless a config file exists (see
		// `resolveGoogleServicesFile` for why absence is the safe default).
		...(googleServicesFile ? { googleServicesFile } : {}),
		// The permissions that may NEVER reach the manifest, whatever a dependency's
		// library manifest declares. `expo-image-picker` ships
		// READ_EXTERNAL_STORAGE / WRITE_EXTERNAL_STORAGE for camera-roll flows this
		// app does not use. The media-library pair is the Google Play-documented
		// "approved core use case" permission this app deliberately does not need:
		// system photo pickers (iOS 14+ `PHPickerViewController`, Android 13+
		// Photo Picker) grant per-item access without any
		// library permission. Blocked here, asserted absent from the built release
		// manifest by `scripts/ci/native-config.ts` — moving any of these back in is
		// a deliberate change with a policy review, not a silent dependency bump.
		// Delegate stills to the system camera via ACTION_IMAGE_CAPTURE. Declaring
		// CAMERA would require a grant even for that intent; Android can kill our
		// backgrounded process when a one-time grant expires mid-capture.
		blockedPermissions: [
			"android.permission.CAMERA",
			"android.permission.READ_EXTERNAL_STORAGE",
			"android.permission.WRITE_EXTERNAL_STORAGE",
			"android.permission.READ_MEDIA_IMAGES",
			"android.permission.READ_MEDIA_VIDEO",
		],
		// The Android half of the same declaration. Expo's plugin adds it from the
		// recorder's own manifest anyway; declared here so the capability is visible in
		// this file rather than implied by a dependency.
		//
		// ACCESS_LOCAL_NETWORK is the local-network permission the Android 17
		// enforcement (targetSdk 37) requires before an app may connect to a device
		// on the reader's network. It is DECLARED now and deliberately not yet
		// requested: while the app targets API 36 the platform grants it implicitly
		// to legacy apps, and Google's guidance is explicit — "Don't request
		// ACCESS_LOCAL_NETWORK at runtime prior to targeting SDK 37" — so the
		// runtime request lands in the same change as the targetSdk bump, where it
		// means something. The cleartext half of the Android configuration (what
		// makes http:// to a private address possible at all) is
		// `plugins/with-android-local-network.js`, because no app.config field
		// writes it.
		//
		// POST_NOTIFICATIONS is Android 13+'s runtime notification permission, the
		// one `requestPermissionsAsync` raises from the first-run primer and
		// Settings. expo-notifications' library manifest already declares it and
		// the manifest merger carries it; declared here for the same visibility
		// reason as RECORD_AUDIO (Android 12 and below grant it at install).
		permissions: [
			"RECORD_AUDIO",
			"ACCESS_LOCAL_NETWORK",
			"POST_NOTIFICATIONS",
			// Foreground one-shot fixes only, after Layer-1 consent. Declared here
			// (as well as by expo-location's plugin) so the manifest surface is
			// reviewable in one place; neither may enter `blockedPermissions`.
			"ACCESS_COARSE_LOCATION",
			"ACCESS_FINE_LOCATION",
		],
		adaptiveIcon: {
			foregroundImage:
				"./design/app-icon/android/ic_launcher_foreground-432.png",
			backgroundImage:
				"./design/app-icon/android/ic_launcher_background-432.png",
			monochromeImage:
				"./design/app-icon/android/ic_launcher_monochrome-432.png",
		},
	},
	web: {
		bundler: "metro",
		// A single-page output, not static pre-rendering: the app is a live client
		// of a relay on the user's own computer, and the session routes are
		// per-session dynamic segments with no build-time set of ids to enumerate.
		// "static" would require inventing generateStaticParams for routes that
		// have no honest static form. The harness serves this SPA with a
		// fallback-to-index so a deep link still boots the right screen.
		output: "single",
	},
	plugins: [
		"expo-router",
		"expo-secure-store",
		"expo-web-browser",
		[
			"expo-splash-screen",
			{
				// The splash ground is `canvas` — the same paper the app then renders
				// on, so the launch does not flash a different colour.
				image: "./design/app-icon/splash/splash-light.png",
				imageDark: "./design/app-icon/splash/splash-dark.png",
				backgroundColor: color("surface.canvas", "light"),
				dark: { backgroundColor: color("surface.canvas", "dark") },
				resizeMode: "contain",
			},
		],
		[
			"expo-font",
			{
				// The kit's faces, embedded in the native binary rather than fetched at
				// runtime: a client of a relay on the user's own computer can be launched
				// with no network at all, and a font that has to be downloaded is a
				// screen in the platform's face on first run.
				//
				// One file per WEIGHT, not the variable file, because React Native selects
				// a face by family + weight rather than by a variation axis, and the
				// upstream Figtree variable file additionally names its family
				// "Figtree Light" (its typographic family is `Figtree`, its family record is
				// not), which is a family a style asking for `Figtree` never matches.
				// Embed just the weights the type ramp uses. The web target uses
				// the woff2 files instead — see
				// `design/fonts/README.md`.
				ios: {
					fonts: nativeFontFamilies.flatMap(({ fontDefinitions }) =>
						fontDefinitions.map(({ path }) => path),
					),
				},
				android: {
					fonts: [
						...nativeFontFamilies,
						// Markdown and diagrams also request the exact asset basename
						// (NATIVE_MONO_FAMILY), independently of the theme family.
						"./design/fonts/JetBrainsMono-Regular.ttf",
					],
				},
			},
		],
		"expo-image",
		[
			"expo-image-picker",
			{
				// CONFIGURED TO DECLARE ONLY WHAT IS USED. The library picker is
				// `PHPickerViewController` on iOS 14+ and the Android Photo Picker:
				// both grant picker-only access without any photo-library permission,
				// so `photosPermission: false` keeps `NSPhotoLibraryUsageDescription`
				// OUT of the built plist (the plugin's default would add an "access
				// your photos" string the app does not need) and the Android storage
				// permissions are blocked in the `android.blockedPermissions` list
				// above. That half is unchanged.
				//
				// Keep the iOS consent prompt. Android blocks CAMERA separately above;
				// the pinned expo-image-picker patch delegates still capture to the
				// system camera app without requesting direct access.
				//
				// `microphonePermission` receives the SAME sentence as `ios.infoPlist`
				// — see `MICROPHONE_USAGE` for why neither the default nor `false` is
				// acceptable there.
				photosPermission: false,
				cameraPermission: CAMERA_USAGE,
				microphonePermission: MICROPHONE_USAGE,
			},
		],
		[
			"expo-notifications",
			{
				// The Android status-bar small icon: monochrome and alpha-only
				// (brand-kit § 6.6), so it reads on every shade. The accent is the
				// static build colour for the icon and app name in the shade;
				// per-event colours belong to the notification classes the cloud
				// payload names (S7) and are not fixed here.
				icon: "./design/app-icon/android/ic_notification.png",
				color: color("accent.accent", "light"),
				// The ten built-in notification sounds, so a push can play the
				// sound the reader chose on the computer (ADR 0006 §3.2,
				// `data.sound`). The plugin copies them into the iOS bundle and
				// Android `res/raw`; the Android channels that play them are
				// created at app start (`src/notifications/native.ts`). The list
				// is read from the export manifest, which is tied to the core's
				// catalog by sha256 (`scripts/sounds/export-mobile.ts`), so a
				// sound added there cannot be half-registered here.
				sounds: notificationSoundFiles(),
				// `enableBackgroundRemoteNotifications` stays OFF: the silent
				// attention wake's `remote-notification` mode is declared once, in
				// `ios.infoPlist.UIBackgroundModes` above, beside its handler.
			},
		],
		[
			"expo-location",
			{
				// When-In-Use ONLY. Capture runs one-shot while the app is foreground
				// (`AppState.currentState === 'active'`) after Layer-1 consent; the app
				// never tracks location in the background, so `location` must never
				// enter `UIBackgroundModes` and no Always-purpose string may ship
				// (`false` makes `createPermissionsPlugin` omit the key outright).
				locationWhenInUsePermission:
					"Allow $(PRODUCT_NAME) to use your location to find nearby places and directions you ask for.",
				locationAlwaysPermission: false,
				locationAlwaysAndWhenInUsePermission: false,
				// Motion activity: the app never calls a motion API (location is only
				// one-shot foreground nearby-places), but the string must stay NON-EMPTY.
				// `false` deletes NSMotionUsageDescription from the built Info.plist,
				// while expo-location's iOS sources still link CoreMotion
				// (CMMotionActivityManager), so Apple's upload validation rejects the
				// binary with ITMS-90683 ("Missing purpose string in Info.plist …
				// NSMotionUsageDescription") — every upload 0.3.11–0.3.16 failed this
				// way (expo/expo#49319; `ios.infoPlist` cannot override the delete).
				// The sentence is what the system alert would show if the key were
				// ever requested: nearby places only, no movement recording.
				motionUsagePermission:
					"Allow $(PRODUCT_NAME) to use your motion activity only to make a location you ask for more accurate; it never records your movement.",
				isIosBackgroundLocationEnabled: false,
				isAndroidBackgroundLocationEnabled: false,
				isAndroidForegroundServiceEnabled: false,
				isAndroidMotionActivityEnabled: false,
			},
		],
		// RELEASE SIGNING, and the only thing that makes `bundleRelease` produce a
		// signed AAB. Without it the generated project keeps Expo's template release
		// `signingConfig`, which points at the DEBUG keystore, so a "release" build
		// is debug-signed and Play rejects it. The plugin reads the keystore and its
		// passwords from the environment at build time (docs/ci.md, "Secrets") and
		// leaves the debug build untouched, so a contributor with no signing material
		// can still build and test.
		"./plugins/with-android-release-signing.js",
		// The cleartext half of the local-network configuration: `http://` to the
		// reader's own computer on the same Wi-Fi. Without it the API-36 target
		// refuses cleartext by default and the app's own insecure-connection switch
		// would promise something the platform refuses. Its comment has the why of
		// the shape (app-wide; a user-typed host cannot be narrowed at build time).
		"./plugins/with-android-local-network.js",
		// Keep camera and autofocus explicitly optional on Google Play: the
		// composer also works on devices without a system camera.
		"./plugins/with-android-optional-camera.js",
		// The Android half of `LAUNCHER_LABEL`: Expo has no Android label separate
		// from `name`, so this plugin rewrites the `app_name` string the template's
		// `<application android:label>` points at. Its comment has the ordering why.
		["./plugins/with-android-launcher-label.js", { label: LAUNCHER_LABEL }],
		// ADR 0010 S2: swap Expo's notification receiver for
		// `modules/lop-team-bridge-push`'s subclass, which draws Team Bridge
		// pushes as conversations with the sender's face, groups them, hides the
		// sender on a private lock screen, shows the foreground banner Expo drops,
		// and routes session pushes to the HIGH `alert.*` channels.
		"./plugins/with-android-team-bridge-push.js",
	],
	experiments: {
		typedRoutes: true,
	},
};

export default config;
