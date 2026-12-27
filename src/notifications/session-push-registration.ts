/**
 * Session push registration: tells the ROUTED computer's daemon where this
 * phone's pushes go (`POST /api/push/register`, ADR 0006 §3.1).
 *
 * WHY THIS EXISTS. Session pushes (an agent turn finished, a conversation needs
 * attention) are emitted by the desktop daemon and forwarded to the cloud push
 * lane (local-operator `mobile/daemon.py` `_forward_registration`, S7). The
 * daemon can only push to devices in its registry, and the registry is created
 * by this call alone. Before this module the app registered its token with
 * Team Bridge's hub only (`team-bridge/push.ts`), so the daemon's registry
 * (`~/.local-operator/mobile-push-devices.json`) was never created and no
 * session push ever fired, even though the same phone received Team Bridge
 * pushes. `RelayEndpoints.registerDevice` was built and tested but left
 * uncalled until the cloud forward existed; it does now.
 *
 * WHAT IT SENDS, AND WHY THOSE FIELDS. Exactly the register contract's keys
 * (local-operator `mobile/push_devices.py` `_REGISTER_FIELDS`): `platform`,
 * `token`, `environment`, `app_version`, `install_id`. The daemon REFUSES an
 * unknown key (`422 unknown field(s)`), so nothing else may ride along — with
 * one gated exception: `preferences`, sent only to a daemon whose capabilities
 * advertise `push_preferences` (core PR C; `notification-preferences.ts`). `name`
 * is optional and omitted: the daemon treats an omitted name as "clear the
 * label", and this build has no label to own.
 *
 * SAME TOKEN, SAME IDENTITY AS TEAM BRIDGE. The token is the OS device token
 * (`getDevicePushTokenAsync`), the install id is the keystore install record
 * (`install-id.ts`), and the APNs environment follows the same `__DEV__` rule
 * `registerTeamBridgeDevice` uses (`pushEnvironment` below). Two registrations
 * that disagreed about any of these would address two different phones.
 *
 * NEVER PROMPTS. Permission is only read here; the prompt is an in-context
 * press — the first-run primer sheet or the Settings control (ADR 0006 §5, as
 * amended 2026-11-14). A phone that has not granted permission is not
 * registered, and either press re-triggers this once granted.
 *
 * IDEMPOTENT TWICE. The daemon upserts on `(install_id, platform)` and keeps
 * the `device_id`, so no number of POSTs can grow its registry. The client is
 * idempotent as well: an identical registration this computer already accepted
 * within `REFRESH_MS` is not re-sent on a mere foreground. That matters beyond
 * traffic — every register RE-MINTS the device key (and forwards to the cloud),
 * so re-POSTing on every foreground would rotate the key the sound prefetch
 * presents and hit the cloud for nothing. A forced attempt (cold start, route
 * change, reconnect, a Settings grant) always POSTs: that is the act that clears
 * an `expired` lapse after a fresh sign-in and records the presented cookie's
 * expiry, and nothing on the client can see either of those facts.
 *
 * NEVER LOGS THE TOKEN. Failures go to the device log (`console.warn` with a
 * `[push]` tag, the app's diagnostics channel — see `use-completion-ack.ts`)
 * with the outcome, HTTP status and typed refusal code only: never the token,
 * the device key, or a transport error's message (which may echo a URL or
 * header).
 */

import Constants from "expo-constants";
import {
	syncLocationHeadersAfterPushRegistration,
	withDeviceKeyMutationLock,
} from "@/location/identity-transport";
import {
	ensureInstallRecord,
	recordRegistration,
} from "@/notifications/install-id";
import {
	devicePushToken,
	loadNotifications,
	notificationsSupported,
} from "@/notifications/native";
import type {
	RegisterDeviceRequest,
	RegisterPushPreferences,
} from "@/relay/endpoints";
import { isRelayError, isRelayMissing } from "@/relay/errors";

import {
	type SessionPushOutcome,
	sessionPushRegistrationStore,
} from "./session-push-registration-state";

export {
	type SessionPushOutcome,
	type SessionPushRegistrationState,
	sessionPushRegistrationStore,
	sessionPushRouteKey,
} from "./session-push-registration-state";

/** The one endpoint this module needs; a narrow seam so tests can supply it. */
export type RegisterClient = {
	registerDevice: (request: RegisterDeviceRequest) => Promise<{
		device_id: string;
		device_key: string;
		computer_handle?: string;
	}>;
};

/**
 * How long an accepted registration counts as current for a NON-forced attempt
 * (a foreground). Long enough that a phone opened fifty times a day POSTs about
 * twice; short enough that the daemon's `last_seen_at` — which its bounded
 * registry prunes by — keeps moving for a phone that is used but never
 * restarted.
 */
export const REFRESH_MS = 12 * 60 * 60 * 1000;

/** The last registration each computer accepted, this app run. In memory on
 *  purpose: a cold start must POST (the daemon may have restarted, been
 *  re-paired, or marked the row expired while the app was gone), and the token
 *  never belongs in the keystore. */
const accepted = new Map<string, { fingerprint: string; at: number }>();

/**
 * Forget every accepted registration and the Settings state, as a cold start
 * does. Called on sign-out (the hook sees the route go away, PR #259 R1-6), so
 * a re-sign-in to the same computer neither shows the previous "registered"
 * sentence nor skips its registration; tests call it between cases.
 */
export const resetSessionPushRegistrationMemory = (): void => {
	accepted.clear();
	sessionPushRegistrationStore.setState({
		routeKey: null,
		status: "idle",
		code: null,
		registeredAt: null,
	});
};

/**
 * The APNs environment the daemon's cloud forward must use for this token.
 *
 * iOS: a development build (`__DEV__`: a Debug configuration, Metro bundle,
 * development signing) carries `aps-environment=development`, so its token is a
 * SANDBOX token; every archived build — internal, TestFlight, App Store — is
 * signed with `aps-environment=production` (the expo-notifications plugin
 * writes `development` and Xcode flips it in an archive, see
 * `docs/publishing/push-setup.md`). Sending the wrong one is APNs
 * `BadDeviceToken`/`BadEnvironmentKeyInToken`: a silent non-delivery. This is
 * the rule `registerTeamBridgeDevice` uses; the two must not diverge.
 *
 * Android: FCM has no sandbox, but the daemon REQUIRES the field to be one of
 * `sandbox`/`production`, so Android always says `production`.
 */
export const pushEnvironment = (
	platform: "ios" | "android",
	isDev: boolean,
): "sandbox" | "production" =>
	platform === "ios" && isDev ? "sandbox" : "production";

/** `__DEV__` is a Metro global; it is undefined in Node (tests, scripts), which
 *  must read as a release build rather than throw. */
const isDevBuild = (): boolean =>
	typeof __DEV__ !== "undefined" && __DEV__ === true;

/** The slice of the embedded app config `appVersionFrom` reads. */
type VersionConfig = {
	version?: string | null;
	ios?: { buildNumber?: string | null } | null;
	android?: { versionCode?: number | null } | null;
} | null;

/**
 * The `app_version` this phone reports to the daemon: `<version> (<build>)`.
 *
 * WHY THE BUILD NUMBER. Every internal build (TestFlight, internal Play track)
 * carries the placeholder version `0.0.0` by design — only a tagged ref gets a
 * real one (docs/ci.md, "Versioning") — so the version alone told the daemon's
 * device list nothing: TestFlight build 953 registered as `"0.0.0"` (operator's
 * `mobile-push-devices.json`, 2026-11-14). The build number is the value that
 * identifies the binary; CI exports it before `expo prebuild`, and app.config.ts
 * writes it as `ios.buildNumber` / `android.versionCode`, which is the config
 * `expo-constants` embeds. A local build has no build number and reports the
 * version alone, as before.
 *
 * The daemon requires a non-empty string and stores it as free text
 * (local-operator `mobile/push_devices.py`); an unreadable version must not cost
 * the registration, so it says `unknown` instead of omitting the field.
 */
export const appVersionFrom = (
	config: VersionConfig | undefined,
	platform: "ios" | "android",
): string => {
	const raw = config?.version;
	const version =
		typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : "unknown";
	const build =
		platform === "ios"
			? config?.ios?.buildNumber
			: config?.android?.versionCode;
	const buildText =
		typeof build === "number"
			? build > 0
				? String(build)
				: ""
			: typeof build === "string"
				? build.trim()
				: "";
	return buildText.length > 0 ? `${version} (${buildText})` : version;
};

/** The device log line. Only the outcome and the relay's typed facts: never
 *  the token, the device key or an error message. */
const logFailure = (
	outcome: SessionPushOutcome,
	error: unknown,
): { code: string | null } => {
	const status = isRelayError(error) ? (error.status ?? null) : null;
	const code = isRelayError(error) ? (error.code ?? null) : null;
	console.warn("[push] session push registration did not complete", {
		outcome,
		status,
		code,
	});
	return { code };
};

export type SessionPushAttempt = {
	/** The routed computer (`sessionPushRouteKey`). */
	routeKey: string;
	/** POST even when this computer already accepted this exact registration. */
	force: boolean;
	/** The caller's lease on the route: the keystore, permission and token
	 *  reads are async, and a route switch during them must neither start a POST
	 *  to the old computer nor overwrite the keystore's device key with a key
	 *  minted for a computer the app is no longer routed to. */
	isCurrent?: () => boolean;
	/** Called just before the POST goes out, so a UI can say "registering"
	 *  only when something is actually being sent. */
	onPosting?: () => void;
	/** The authenticated registration is the only source of this mapping. Called
	 * even when the optional handle is absent, which revokes an older mapping. */
	recordComputerHandle?: (handle: string | undefined) => Promise<void>;
	now?: () => number;
	/** The `preferences` to send, or `undefined` to omit the field. The caller
	 *  owns the capability gate (`notification-preferences.ts`): only a daemon
	 *  advertising `push_preferences` may receive it. A function so the stored
	 *  choice is read when the body is built, not when the attempt was queued. */
	preferences?: () => Promise<RegisterPushPreferences | undefined>;
};

export type SessionPushResult = {
	outcome: SessionPushOutcome;
	code: string | null;
	/** When this computer accepted the registration that is current now. */
	registeredAt: number | null;
};

/**
 * The tail of each computer's attempt queue (PR #259 R1-2).
 *
 * WHY MODULE-LEVEL. Every register re-mints the device key, and the keystore
 * holds the key of the LAST response it recorded. Two POSTs to one computer on
 * the wire at once — an effect instance retiring mid-POST while its successor
 * starts — can be processed by the daemon in either order across a tunnel, so
 * the daemon could keep key-1 while the keystore keeps key-2, and every
 * `X-Lop-Device-Key` the sound prefetch presents is then refused. Per-instance
 * single-flight cannot see the other instance, so the queue lives here, keyed
 * by computer: an attempt waits for the one before it to SETTLE, which makes
 * the daemon's processing order the app's recording order.
 */
const inflight = new Map<string, Promise<void>>();

/**
 * Register this phone with one computer. Never prompts, never throws.
 * Attempts for the same computer run one at a time, in call order.
 */
export function registerSessionPushDevice(
	client: RegisterClient,
	attempt: SessionPushAttempt,
): Promise<SessionPushResult> {
	const previous = inflight.get(attempt.routeKey) ?? Promise.resolve();
	const run = previous.then(() => attemptRegistration(client, attempt));
	const tail = run.then(
		() => undefined,
		() => undefined,
	);
	inflight.set(attempt.routeKey, tail);
	void tail.then(() => {
		if (inflight.get(attempt.routeKey) === tail)
			inflight.delete(attempt.routeKey);
	});
	return run;
}

async function attemptRegistration(
	client: RegisterClient,
	attempt: SessionPushAttempt,
): Promise<SessionPushResult> {
	const isCurrent = attempt.isCurrent ?? (() => true);
	const now = attempt.now ?? Date.now;
	const result = (
		outcome: SessionPushOutcome,
		code: string | null = null,
	): SessionPushResult => ({ outcome, code, registeredAt: null });
	if (!notificationsSupported()) return result("unsupported");
	const module = await loadNotifications();
	if (module === null) return result("unsupported");
	let granted = false;
	try {
		granted = (await module.getPermissionsAsync()).status === "granted";
	} catch (error) {
		logFailure("failed", error);
		return result("failed");
	}
	// A revoked grant must not keep reading as registered on the next foreground.
	if (!granted) {
		accepted.delete(attempt.routeKey);
		return result("permission");
	}
	const device = await devicePushToken();
	if (device === null || device.token.length === 0) {
		logFailure("no-token", null);
		return result("no-token");
	}
	try {
		const install = await ensureInstallRecord();
		const preferences = await attempt.preferences?.();
		if (!isCurrent()) return result("stale");
		const request: RegisterDeviceRequest = {
			platform: device.platform,
			token: device.token,
			environment: pushEnvironment(device.platform, isDevBuild()),
			app_version: appVersionFrom(Constants.expoConfig, device.platform),
			install_id: install.install_id,
			// Absent unless the daemon advertised `push_preferences`: an older
			// one refuses the unknown field and the whole registration fails.
			...(preferences !== undefined ? { preferences } : {}),
		};
		// In memory only and never logged: it holds the token, because a rotated
		// token is exactly the change that must re-POST.
		const fingerprint = JSON.stringify(request);
		const previous = accepted.get(attempt.routeKey);
		if (
			!attempt.force &&
			previous !== undefined &&
			previous.fingerprint === fingerprint &&
			now() - previous.at < REFRESH_MS
		) {
			return { outcome: "registered", code: null, registeredAt: previous.at };
		}
		// Serialize ONLY the register POST + `device_key` keystore persist with
		// custody enroll (`withDeviceKeyMutationLock`): both mint/rotate the SAME
		// LOP row's single `device_key`, so overlapping calls must never leave the
		// keystore holding an older rotated-out key. OS permission reads and token
		// fetch stay OUTSIDE this lock so a dialog never blocks custody enrollment.
		return await withDeviceKeyMutationLock(async () => {
			if (!isCurrent()) return result("stale");
			attempt.onPosting?.();
			const response = await client.registerDevice(request);
			// The daemon has the row either way; only the keystore write is fenced,
			// because the record holds ONE device key and it must be the key of the
			// computer the app is routed to (`use-custom-sound-prefetch` presents it).
			// The daemon now holds a key the keystore does not, so this computer's
			// acceptance is forgotten: the next attempt for it must POST, not skip.
			if (!isCurrent()) {
				accepted.delete(attempt.routeKey);
				return result("stale");
			}
			await attempt.recordComputerHandle?.(response.computer_handle);
			if (!isCurrent()) return result("stale");
			await recordRegistration(response.device_id, response.device_key);
			// Publish the rotated pair into location snapshot immediately (pair->pair
			// never reconnects SSE) and clear any stale custody refusal cache.
			await syncLocationHeadersAfterPushRegistration();
			const at = now();
			accepted.set(attempt.routeKey, { fingerprint, at });
			return { outcome: "registered", code: null, registeredAt: at };
		});
	} catch (error) {
		accepted.delete(attempt.routeKey);
		if (isRelayMissing(error)) {
			logFailure("relay-missing", error);
			return result("relay-missing");
		}
		const code = isRelayError(error) ? (error.code ?? null) : null;
		const outcome: SessionPushOutcome =
			code === "device_revoked" || code === "device_unpaired"
				? "refused"
				: "failed";
		logFailure(outcome, error);
		return result(outcome, code);
	}
}
