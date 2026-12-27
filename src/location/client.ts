/**
 * The ONE module that touches `expo-location` (mirrors `src/stt/recorder.ts`'s
 * boundary for `expo-audio`).
 *
 * Two invariants keep OTA updates safe on older native binaries:
 * - **Lazy, cached import whose absence is a value.** `import("expo-location")`
 *   evaluates `ExpoLocation` (`requireNativeModule`), which throws when the
 *   installed binary predates `expo-location`. We catch that and answer `null`,
 *   so an OTA JS bundle never crashes and never advertises `location_sensor_v1`.
 * - **Fresh OS permission read per capture, never cached.** iOS Settings changes
 *   (`When In Use` revoked, or Precise Location toggled) must take effect on the
 *   very next capture without restarting the app. Only module availability and
 *   the `isAvailable()` boolean are cached per process.
 *
 * Coordinates are returned to the caller and NEVER logged here.
 */

import { Linking, Platform } from "react-native";
import type {
	ForegroundPermissionSnapshot,
	LocationFix,
	LocationPrecision,
	LocationSensorAdapter,
} from "./types";

interface PermissionLike {
	status: string;
	granted?: boolean;
	canAskAgain?: boolean;
	ios?: { accuracy?: string };
	android?: { accuracy?: string };
}

interface PositionLike {
	coords: {
		latitude: number;
		longitude: number;
		accuracy: number | null;
	};
	timestamp: number;
}

export interface LocationModuleLike {
	LocationAccuracy: { Low: number; Balanced: number; High: number };
	getForegroundPermissionsAsync: () => Promise<PermissionLike>;
	requestForegroundPermissionsAsync: () => Promise<PermissionLike>;
	getCurrentPositionAsync: (options: {
		accuracy: number;
		mayShowUserSettingsDialog: boolean;
	}) => Promise<PositionLike>;
	getLastKnownPositionAsync: (options: {
		maxAge: number;
	}) => Promise<PositionLike | null>;
}

/** Why a fresh capture failed — enum-like tokens, never raw native messages
 *  (CoreLocation error descriptions can embed coordinates). */
export class LocationCaptureError extends Error {
	override readonly name = "LocationCaptureError";
	readonly reason: "timeout" | "fix_failed" | "unavailable";
	constructor(reason: "timeout" | "fix_failed" | "unavailable") {
		super(`location capture failed: ${reason}`);
		this.reason = reason;
	}
}

function toPermissionSnapshot(
	res: PermissionLike | null | undefined,
): ForegroundPermissionSnapshot | null {
	if (!res || typeof res.status !== "string") return null;
	const canAskAgain = res.canAskAgain !== false;
	const granted = res.status === "granted" || res.granted === true;
	const osReducedAccuracy =
		res.ios?.accuracy === "reduced" ||
		res.android?.accuracy === "coarse" ||
		res.android?.accuracy === "none";
	return {
		granted,
		status: res.status,
		canAskAgain,
		osReducedAccuracy,
	};
}

async function defaultLoadModule(): Promise<LocationModuleLike | null> {
	if (Platform.OS === "web") return null;
	try {
		const mod: LocationModuleLike = await import("expo-location");
		if (typeof mod.getCurrentPositionAsync !== "function") return null;
		return mod;
	} catch {
		return null;
	}
}

export function createLocationSensorAdapter(
	loadModule: () => Promise<LocationModuleLike | null> = defaultLoadModule,
): LocationSensorAdapter {
	let modulePromise: Promise<LocationModuleLike | null> | null = null;
	let availablePromise: Promise<boolean> | null = null;

	const getModule = (): Promise<LocationModuleLike | null> => {
		if (modulePromise === null) {
			modulePromise = Promise.resolve()
				.then(() => loadModule())
				.catch(() => null);
		}
		return modulePromise;
	};

	const withTimeout = async <T>(
		work: Promise<T>,
		timeoutMs: number,
	): Promise<T> => {
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			return await Promise.race([
				work,
				new Promise<never>((_, reject) => {
					timer = setTimeout(() => {
						reject(new LocationCaptureError("timeout"));
					}, timeoutMs);
				}),
			]);
		} finally {
			if (timer !== undefined) clearTimeout(timer);
		}
	};

	return {
		isAvailable(): Promise<boolean> {
			if (availablePromise === null) {
				availablePromise = getModule()
					.then((mod) => mod !== null)
					.catch(() => false);
			}
			return availablePromise;
		},

		async checkForegroundPermission() {
			const mod = await getModule();
			if (mod === null) return null;
			try {
				return toPermissionSnapshot(await mod.getForegroundPermissionsAsync());
			} catch {
				return null;
			}
		},

		async requestForegroundPermission() {
			const mod = await getModule();
			if (mod === null) return null;
			try {
				return toPermissionSnapshot(
					await mod.requestForegroundPermissionsAsync(),
				);
			} catch {
				return null;
			}
		},

		async captureOnce(
			precision: LocationPrecision,
			timeoutMs: number,
			options?: { minRecordedAtMs?: number },
		): Promise<LocationFix> {
			const mod = await getModule();
			if (mod === null) throw new LocationCaptureError("unavailable");
			const minRecordedAtMs = options?.minRecordedAtMs ?? 0;
			const deadlineAt = Date.now() + Math.max(20, timeoutMs);
			const accuracy =
				precision === "coarse"
					? mod.LocationAccuracy.Low
					: precision === "precise"
						? mod.LocationAccuracy.High
						: mod.LocationAccuracy.Balanced;
			const source =
				Platform.OS === "ios" ? "ios_corelocation" : "android_fused";
			const toFix = (
				pos: PositionLike,
				osReducedAccuracy: boolean,
			): LocationFix => {
				const { latitude, longitude, accuracy: acc } = pos.coords;
				if (
					!Number.isFinite(latitude) ||
					!Number.isFinite(longitude) ||
					typeof acc !== "number" ||
					!Number.isFinite(acc) ||
					acc <= 0
				)
					throw new LocationCaptureError("fix_failed");
				return {
					lat: latitude,
					lng: longitude,
					accuracyM: acc,
					recordedAtMs: Math.trunc(pos.timestamp || Date.now()),
					source,
					osReducedAccuracy,
				};
			};

			// Reduced-accuracy status is advisory and comes from the last fresh
			// permission read; read it again cheaply (no dialog) so a user toggling
			// Precise Location mid-flow is still reported honestly.
			let reduced = false;
			try {
				const perm = toPermissionSnapshot(
					await mod.getForegroundPermissionsAsync(),
				);
				reduced = perm?.osReducedAccuracy === true;
			} catch {
				reduced = false;
			}

			try {
				const pos = await withTimeout(
					mod.getCurrentPositionAsync({
						accuracy,
						// Never prompt to turn on system location services or Precise
						// Location from a tool capture: fail honestly to `location_cancel`.
						mayShowUserSettingsDialog: false,
					}),
					Math.max(20, deadlineAt - Date.now()),
				);
				const fresh = toFix(pos, reduced);
				// A cached position returned by getCurrentPositionAsync before the prompt
				// was created is guaranteed to fail broker freshness (rm >= created_at_ms).
				if (fresh.recordedAtMs >= minRecordedAtMs) return fresh;
			} catch {
				/* fall through to bounded last-known fallback */
			}
			// Bounded last-known fallback inside the SAME deadline budget (never outside
			// `withTimeout`), carrying its REAL timestamp and filtered against
			// `minRecordedAtMs` so a pre-prompt cached fix is never submitted. Never
			// fabricate a fresh timestamp on old bytes.
			try {
				const last = await withTimeout(
					mod.getLastKnownPositionAsync({ maxAge: 45_000 }),
					Math.max(50, deadlineAt - Date.now()),
				);
				if (last !== null && last.timestamp >= minRecordedAtMs) {
					return toFix(last, reduced);
				}
			} catch {
				/* fall through to typed failure */
			}
			throw new LocationCaptureError("fix_failed");
		},

		async openSystemSettings(): Promise<void> {
			await Linking.openSettings();
		},
	};
}

/** Process-wide default adapter used by production hooks. */
export const defaultLocationSensorAdapter: LocationSensorAdapter =
	createLocationSensorAdapter();
