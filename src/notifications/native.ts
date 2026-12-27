/**
 * The one module that touches `expo-notifications`.
 *
 * Same rule as `src/connection/storage.ts` for the keystore: the platform
 * contact lives in one place, behind async functions whose failure modes are
 * stated, and every other module (the Settings surface, the tap router) reads
 * this one. Two properties are load-bearing:
 *
 * - **The import is lazy and its absence is a value.** A binary built without
 *   the notifications module (the planned `foss` flavour, ADR 0006 §5; the web
 *   target today) must not crash at module load and must not pretend: `load()`
 *   answers `null` and every function below degrades to `unsupported` / no-op.
 *   This is the mechanical half of "never claim a capability the binary lacks".
 * - **A platform guard before every call, not just before the import.** The web
 *   build resolves the package (its JS imports fine) but the native calls
 *   reject; `Platform.OS` is checked first so the web target never reaches them.
 *
 * What this module deliberately does NOT do (all ADR 0006):
 * - **No `setNotificationHandler`.** Suppressing the OS banner while the app
 *   runs is S9's half, and suppressing it before the in-app surface exists
 *   would make a foreground arrival vanish with nothing in its place — the
 *   "notifications stop silently" failure the ADR names. Until S9, the
 *   platform default stands.
 * - **No register call.** The cloud forward is unbuilt (S7); a registration
 *   today would write a row no push can use. The route's client half lives in
 *   `relay/endpoints.ts` and is exercised by the e2e suite; the call site lands
 *   with S7 (manager decision, 2026-10-03: "DON'T register pre-cloud").
 */

import { Platform } from "react-native";
import type { ConversationPush } from "@/features/deep-links/pending";
import { type NoParamKey, t } from "@/i18n";
import {
	conversationPushFromResponse,
	foregroundConversationPushFromResponse,
	type LocationRequestNotification,
	locationRequestFromResponse,
} from "@/notifications/payload";
import type { PushAvailability } from "@/notifications/permission";
import { availabilityFromStatus } from "@/notifications/permission";
import { notePushToken } from "@/notifications/push-token-changes";
import {
	type BuiltinSoundId,
	baselineChannelSpecs,
	legacyChannelIds,
	type SoundChannelLabel,
	soundChannelSpecs,
} from "@/notifications/sound-catalog";

type NotificationsModule = typeof import("expo-notifications");

/** Whether this PLATFORM can receive push at all. The web target cannot — an
 *  alert needs an app installation and APNs/FCM; a browser tab is not one. */
export const notificationsSupported = (): boolean =>
	Platform.OS === "ios" || Platform.OS === "android";

let loaded: Promise<NotificationsModule | null> | null = null;

/** The module, or `null` when this binary does not carry it. Cached: a dynamic
 *  import resolves once, and a failure is a fact about the build, not a
 *  per-call condition. */
export async function loadNotifications(): Promise<NotificationsModule | null> {
	if (!notificationsSupported()) return null;
	if (loaded === null) {
		loaded = import("expo-notifications").catch(() => null);
	}
	return loaded;
}

/** The current permission state, in the app's vocabulary. Never throws: a read
 *  that fails is `unknown`, which renders its own honest sentence. */
export async function readAvailability(): Promise<PushAvailability> {
	const module = await loadNotifications();
	if (module === null) return "unsupported";
	try {
		const status = await module.getPermissionsAsync();
		return availabilityFromStatus(status.status);
	} catch {
		return "unknown";
	}
}

/**
 * Ask the OS for permission — the act behind the first-run primer's "Turn on
 * notifications" and the Settings control, never a mount effect (ADR 0006 §5:
 * the prompt is requested in context).
 *
 * On Android 13+ this is the call that raises `POST_NOTIFICATIONS`; on iOS it
 * is the standard authorization dialog. The answer is mapped through the same
 * table as `readAvailability`, so the surface renders one vocabulary.
 */
export async function requestPermission(): Promise<PushAvailability> {
	const module = await loadNotifications();
	if (module === null) return "unsupported";
	try {
		const status = await module.requestPermissionsAsync();
		return availabilityFromStatus(status.status);
	} catch {
		return "unknown";
	}
}

/** The localised name of one sound channel. Read at call time (not at module
 *  load) so the reader's current language is the one the channel is created
 *  with — see `src/i18n/runtime.ts` on why copy is never frozen at import. */
const soundChannelName = (label: SoundChannelLabel): string => {
	if (label.kind === "system") return t("mobile.notifications.channel.system");
	if (label.kind === "silent") return t("mobile.notifications.channel.silent");
	return t(BUILTIN_CHANNEL_NAME_KEYS[label.id]);
};

/* A table rather than a template-built key, so `tsc` checks every key exists
 * and `check-strings` can see each one. */
const BUILTIN_CHANNEL_NAME_KEYS = {
	"soft-pulse": "mobile.notifications.channel.soft_pulse",
	"two-note-chime": "mobile.notifications.channel.two_note_chime",
	"felt-marimba": "mobile.notifications.channel.felt_marimba",
	"hum-swell": "mobile.notifications.channel.hum_swell",
	"task-complete": "mobile.notifications.channel.task_complete",
	"signal-handshake": "mobile.notifications.channel.signal_handshake",
	"tape-warble": "mobile.notifications.channel.tape_warble",
	"bubble-chord": "mobile.notifications.channel.bubble_chord",
	"airy-whistle": "mobile.notifications.channel.airy_whistle",
	"bubble-pulse": "mobile.notifications.channel.bubble_pulse",
} as const satisfies Record<BuiltinSoundId, NoParamKey>;

/**
 * Creates the Android sound channels at app start for BOTH urgency tiers:
 *   - twelve `alert.<v>` channels at `AndroidImportance.HIGH` (heads-up +
 *     sound) for high-urgency Needs-you pushes (approvals, questions, urgent
 *     notices, errors);
 *   - twelve `update.<v>` channels at `AndroidImportance.DEFAULT` (shade-only
 *     + sound, no heads-up) for baseline Unread completions and digests.
 *
 * FCM requires `channel_id` to name a channel the app has ALREADY created or
 * the message falls back to a default channel (ADR 0006 §5, quoted from
 * Firebase's docs) — so this runs at app start, not at delivery time, and the
 * native remap (`SessionChannels.kt`) routes wire `sound.<v>` to `alert.<v>` or
 * `update.<v>` based on payload urgency.
 *
 * Re-running is safe and cheap: Android keeps an existing channel's sound and
 * importance (the user owns those once the channel exists) and only updates
 * its name and description, which is what lets a language change rename the
 * channels on the next start.
 *
 * Each channel is created independently, so one failure (a sound file missing
 * from a build that did not run the plugin) does not take the rest with it.
 * Then the channels earlier versions created are deleted (`legacyChannelIds`):
 * the pre-sound `"default"` one and each legacy `sound.<v>` once its
 * `alert.<v>` replacement exists. Deleting comes second so the native remap
 * always finds a target before its source goes.
 */
export async function ensureAndroidSoundChannels(): Promise<void> {
	if (Platform.OS !== "android") return;
	const module = await loadNotifications();
	if (module === null) return;
	const urgentDescription = t(
		"mobile.notifications.channel.needs_you_description",
	);
	const baselineDescription = t("mobile.notifications.channel.description");
	const created = new Set<string>();
	for (const spec of soundChannelSpecs()) {
		try {
			const soundName = soundChannelName(spec.label);
			await module.setNotificationChannelAsync(spec.id, {
				name: t("mobile.notifications.channel.needs_you_name", {
					sound: soundName,
				}),
				description: urgentDescription,
				importance: module.AndroidImportance.HIGH,
				// An absent `sound` key is the system default sound; `null` is
				// silence; a file name plays that `res/raw` resource. The key is
				// only set when the spec sets it, so `alert.default` stays default.
				...(spec.sound === undefined ? {} : { sound: spec.sound }),
			});
			created.add(spec.id);
		} catch {
			/* A channel that cannot be created is not a state the reader can act
			 * on; a push naming it falls back to the platform default, which is
			 * the documented FCM behaviour for an unknown channel_id. */
		}
	}
	for (const spec of baselineChannelSpecs()) {
		try {
			await module.setNotificationChannelAsync(spec.id, {
				name: soundChannelName(spec.label),
				description: baselineDescription,
				importance: module.AndroidImportance.DEFAULT,
				...(spec.sound === undefined ? {} : { sound: spec.sound }),
			});
			created.add(spec.id);
		} catch {
			/* If `update.<v>` fails to create, `SessionChannels.kt` falls back
			 * to `alert.<v>` so the push still plays its configured sound. */
		}
	}
	for (const id of legacyChannelIds(created)) {
		try {
			await module.deleteNotificationChannelAsync(id);
		} catch {
			/* Absent already, or the platform refused: either way nothing posts to it. */
		}
	}
}

/** This device's APNs/FCM token, for the register contract. `null` when the
 *  platform, the module or the token read fails — a caller must not register a
 *  device it cannot address anyway. */
export async function devicePushToken(): Promise<{
	token: string;
	platform: "ios" | "android";
} | null> {
	const module = await loadNotifications();
	if (module === null) return null;
	if (Platform.OS !== "ios" && Platform.OS !== "android") return null;
	try {
		const token = await module.getDevicePushTokenAsync();
		// The read also fires every token listener; mark this value as seen so
		// that echo is not mistaken for a rotation (`push-token-changes.ts`).
		notePushToken(token.data);
		const platform = token.type === "ios" ? "ios" : "android";
		return { token: token.data, platform };
	} catch {
		return null;
	}
}

/** Foreground receipts only: visible iOS completion pushes without
 * content-available do NOT wake a suspended app. Reuse tap envelope parsing. */
export async function subscribeConversationPushesReceived(
	onPush: (push: ConversationPush) => void,
): Promise<() => void> {
	const module = await loadNotifications();
	if (module === null) return () => {};
	try {
		const subscription = module.addNotificationReceivedListener(
			(notification) => {
				const push = foregroundConversationPushFromResponse({ notification });
				if (push) onPush(push);
			},
		);
		return () => subscription.remove();
	} catch {
		return () => {};
	}
}

/**
 * Routes a notification tap to the reader's conversation.
 *
 * Both arrival paths, because a tap out of a cold start and a tap into a warm
 * app are different callbacks (`getLastNotificationResponseAsync` versus
 * `addNotificationResponseReceivedListener`) and a routing that handled only
 * one would look correct in the warm case and lose the cold one — the exact
 * case a push exists for. A response whose payload cannot be parsed is dropped
 * silently IN THIS LAYER and faithfully in the next: `noteConversationPush` is
 * only called with a real handle, and the resolver keeps its own rules about
 * what a destination can do. Returns the teardown. */
export async function subscribeNotificationTaps(
	onPush: (push: ConversationPush) => void,
	onLocationRequest?: (request: LocationRequestNotification) => void,
): Promise<() => void> {
	const module = await loadNotifications();
	if (module === null) return () => {};
	const deliver = (response: unknown): void => {
		// `location_request` alerts deep-link to their session screen only — never
		// run GPS from a notification response or background task.
		if (onLocationRequest) {
			const loc = locationRequestFromResponse(response);
			if (loc !== null) {
				onLocationRequest(loc);
				return;
			}
		}
		const push = conversationPushFromResponse(response);
		if (push !== null) onPush(push);
	};
	try {
		const cold = await module.getLastNotificationResponseAsync();
		if (cold !== null && cold !== undefined) deliver(cold);
	} catch {
		/* No last response is a normal cold start. */
	}
	try {
		const subscription = module.addNotificationResponseReceivedListener(
			(response) => deliver(response),
		);
		return () => subscription.remove();
	} catch {
		return () => {};
	}
}
