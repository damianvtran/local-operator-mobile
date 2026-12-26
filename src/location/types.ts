/** Pure types shared by the native sensor boundary, capture controller and UI.
 *  Kept free of `react-native` and `expo-*` imports so Node/vitest can test every
 *  permission and capture branch without a native runtime. */

export type LocationPrecision = "coarse" | "balanced" | "precise";

export interface ForegroundPermissionSnapshot {
	granted: boolean;
	/** Raw OS/Expo status string (`granted`, `denied`, `undetermined`, …). */
	status: string;
	/** `false` on iOS once the user has denied after the system prompt. */
	canAskAgain: boolean;
	/** iOS 14+ Precise Location off (`accuracy === "reduced"`) or Android coarse grant. */
	osReducedAccuracy: boolean;
}

export interface LocationFix {
	lat: number;
	lng: number;
	accuracyM: number;
	recordedAtMs: number;
	source: "ios_corelocation" | "android_fused";
	osReducedAccuracy: boolean;
}

export interface LocationSensorAdapter {
	/** True only when the native binary actually contains `expo-location` on iOS/Android. */
	isAvailable(): Promise<boolean>;
	/** Pure OS read — NEVER shows a dialog. Returns null when native sensor is absent. */
	checkForegroundPermission(): Promise<ForegroundPermissionSnapshot | null>;
	/** Shows the OS prompt at most once per caller-gated decision. */
	requestForegroundPermission(): Promise<ForegroundPermissionSnapshot | null>;
	/** Fresh one-shot fix with a bounded deadline. Throws on timeout/failure.
	 *  `minRecordedAtMs` rejects cached fixes older than broker's prompt created_at_ms
	 *  so a pre-prompt last-known position is never submitted into a guaranteed 409. */
	captureOnce(
		precision: LocationPrecision,
		timeoutMs: number,
		options?: { minRecordedAtMs?: number },
	): Promise<LocationFix>;
	openSystemSettings(): Promise<void>;
}

export type LocationCancelReason =
	| "declined"
	| "cancelled"
	| "os_denied"
	| "unsupported_capability"
	| "fix_failed";
