import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Text, View } from "react-native";

import type { VoiceProfile, VoiceProfilesResponse } from "@/contracts";
import {
	useConnection,
	useConnectionState,
	useListState,
	useLocaleFrame,
} from "@/features/auth/connection-provider";
import { t } from "@/i18n";
import { isRelayError, type RelayEndpoints } from "@/relay";
import { createMeterStore, METER_SAMPLE_MS } from "@/stt/levels";
import {
	type ActiveRecording,
	canRecord,
	discardRecording,
	recordingUploadPart,
	requestMicPermission,
	startRecording,
	warmRecorder,
} from "@/stt/recorder";
import { CONTROL, REGION, ROLE, SURFACE } from "@/ui/a11y";
import { Alert } from "@/ui/components/alert";
import { Button } from "@/ui/components/button";
import { DictationMeter } from "@/ui/components/dictation-meter";
import { Divider } from "@/ui/components/divider";
import { SectionHeader } from "@/ui/components/section-header";
import { Sheet } from "@/ui/components/sheet";
import { useComposedDir } from "@/ui/direction";
import {
	applyUpdatedVoiceProfile,
	canAddPhoneSample,
	isSampleLimitReached,
	resolveActiveVoiceProfile,
	VOICE_LOCK_SAMPLE_MAX_MS,
	VOICE_LOCK_SAMPLE_MAX_SECONDS,
	type VoiceLockFailureKey,
	voiceLockLoadFailureKey,
	voiceLockModeKey,
	voiceLockSampleFailureKey,
	voiceProfilesSupported,
} from "./voice-lock-model";

type ReadState =
	| { kind: "loading" }
	| { kind: "error"; key: VoiceLockFailureKey }
	| { kind: "ready"; data: VoiceProfilesResponse };

type CapturePhase = "idle" | "starting" | "recording" | "uploading" | "error";

/**
 * Modal calibration sheet for adding this phone's microphone signature to an
 * enrolled Radient Voice Lock profile.
 *
 * Uses the phone's real native recorder (`startRecording` / AAC-M4A) so the
 * uploaded calibration clip carries this handset's actual near-field acoustics
 * and codec profile. Every stopped clip is discarded in `finally` regardless of
 * outcome so the phone never retains biometric audio on disk.
 */
const VoiceLockCalibrationSheet = ({
	visible,
	client,
	profile,
	onClose,
	onSampleAdded,
	onRefreshNeeded,
}: {
	visible: boolean;
	client: RelayEndpoints;
	profile: VoiceProfile;
	onClose: () => void;
	onSampleAdded: (updated: VoiceProfile) => void;
	onRefreshNeeded: () => void;
}) => {
	const composedDir = useComposedDir();
	const [phase, setPhase] = useState<CapturePhase>("idle");
	const [seconds, setSeconds] = useState(0);
	const [errorKey, setErrorKey] = useState<VoiceLockFailureKey | null>(null);
	const meter = useMemo(() => createMeterStore(), []);

	const mountedRef = useRef(true);
	const runIdRef = useRef(0);
	const activeRef = useRef<ActiveRecording | null>(null);
	const abortRef = useRef<AbortController | null>(null);
	const tickRef = useRef<ReturnType<typeof setInterval> | null>(null);
	const meterTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
	const capRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	const clearTimers = useCallback(() => {
		if (tickRef.current !== null) {
			clearInterval(tickRef.current);
			tickRef.current = null;
		}
		if (meterTimerRef.current !== null) {
			clearInterval(meterTimerRef.current);
			meterTimerRef.current = null;
		}
		if (capRef.current !== null) {
			clearTimeout(capRef.current);
			capRef.current = null;
		}
	}, []);

	const cancelActiveWork = useCallback(() => {
		runIdRef.current += 1;
		clearTimers();
		if (abortRef.current !== null) {
			abortRef.current.abort();
			abortRef.current = null;
		}
		if (activeRef.current !== null) {
			const active = activeRef.current;
			activeRef.current = null;
			void active.cancel();
		}
		meter.set([]);
	}, [clearTimers, meter]);

	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
			cancelActiveWork();
		};
	}, [cancelActiveWork]);

	/* Reset transient capture state whenever the sheet opens cleanly. */
	useEffect(() => {
		if (!visible) return;
		setPhase("idle");
		setSeconds(0);
		setErrorKey(null);
		meter.set([]);
	}, [visible, meter]);

	const stopAndSave = useCallback(async () => {
		const active = activeRef.current;
		if (active === null) return;
		activeRef.current = null;
		clearTimers();
		const run = runIdRef.current;
		const isCurrent = () => mountedRef.current && runIdRef.current === run;
		setPhase("uploading");

		let recording = null;
		try {
			recording = await active.stop();
		} catch {
			recording = null;
		}
		if (recording === null) {
			if (isCurrent()) {
				setErrorKey("mobile.settings.voice_lock.err_mic_failed");
				setPhase("error");
			}
			return;
		}
		if (!isCurrent()) {
			await discardRecording(recording);
			return;
		}

		const abort = new AbortController();
		abortRef.current = abort;
		try {
			const part = await recordingUploadPart(recording);
			const result = await client.addVoiceProfileSample(
				profile.id,
				{ audio: part, filename: recording.name },
				{ signal: abort.signal },
			);
			if (!isCurrent()) return;
			if (result.ok) {
				setPhase("idle");
				setErrorKey(null);
				onSampleAdded(result.profile);
				return;
			}
			setErrorKey(voiceLockSampleFailureKey(result.code, result.status));
			setPhase("error");
			if (
				result.code === "sample_limit_reached" ||
				result.code === "voice_profile_not_found"
			) {
				onRefreshNeeded();
			}
		} catch (cause) {
			if (!isCurrent()) return;
			if (isRelayError(cause) && cause.kind === "relay-unauthorized") {
				/* 401 is handled once by the shared transport reload rule; close cleanly
				 * without mislabelling an expired session as a microphone failure. */
				setPhase("idle");
				onClose();
				return;
			}
			setErrorKey("mobile.settings.voice_lock.err_generic");
			setPhase("error");
		} finally {
			if (abortRef.current === abort) abortRef.current = null;
			/* Zero-retention invariant: delete the temporary clip on every exit path. */
			await discardRecording(recording);
		}
	}, [
		clearTimers,
		client,
		onClose,
		onRefreshNeeded,
		onSampleAdded,
		profile.id,
	]);

	const stopAndSaveRef = useRef(stopAndSave);
	stopAndSaveRef.current = stopAndSave;

	const startCapture = useCallback(async () => {
		cancelActiveWork();
		const run = runIdRef.current;
		const isCurrent = () => mountedRef.current && runIdRef.current === run;
		setErrorKey(null);
		setSeconds(0);
		setPhase("starting");

		const permission = await requestMicPermission(isCurrent);
		if (!isCurrent()) return;
		if (permission === "denied") {
			setErrorKey("mobile.settings.voice_lock.err_mic_denied");
			setPhase("error");
			return;
		}
		if (permission !== "granted") {
			setErrorKey("mobile.settings.voice_lock.err_mic_failed");
			setPhase("error");
			return;
		}

		const active = await startRecording({
			permission: "granted",
			isCurrent,
			maxDurationSeconds: VOICE_LOCK_SAMPLE_MAX_SECONDS,
		});
		if (!isCurrent()) {
			if (active !== null) void active.cancel();
			return;
		}
		if (active === null) {
			setErrorKey("mobile.settings.voice_lock.err_mic_failed");
			setPhase("error");
			return;
		}

		activeRef.current = active;
		setPhase("recording");
		const startedAt = Date.now();
		tickRef.current = setInterval(() => {
			if (!isCurrent()) return;
			const elapsed = Math.min(
				VOICE_LOCK_SAMPLE_MAX_SECONDS,
				Math.floor((Date.now() - startedAt) / 1000),
			);
			setSeconds(elapsed);
		}, 250);
		meterTimerRef.current = setInterval(() => {
			if (!isCurrent()) return;
			const level = active.level();
			if (level !== null) meter.push(level);
		}, METER_SAMPLE_MS);
		capRef.current = setTimeout(() => {
			void stopAndSaveRef.current();
		}, VOICE_LOCK_SAMPLE_MAX_MS);
	}, [cancelActiveWork, meter]);

	const handleClose = useCallback(() => {
		if (phase === "uploading") return;
		cancelActiveWork();
		setPhase("idle");
		setSeconds(0);
		setErrorKey(null);
		onClose();
	}, [cancelActiveWork, onClose, phase]);

	const isRecording = phase === "recording";
	const isUploading = phase === "uploading";
	const isStarting = phase === "starting";

	return (
		<Sheet
			visible={visible}
			onClose={handleClose}
			title={t("mobile.settings.voice_lock.sheet_title")}
			titleDir={composedDir}
			detent="full"
			titleLines={2}
			closeDisabled={isUploading}
			testID={SURFACE.voiceLockSheet}
			footer={
				<View className="gap-2">
					{isRecording || isStarting || isUploading ? (
						<Button
							testID={CONTROL.voiceLockStopAndSave}
							label={
								isUploading
									? t("mobile.settings.voice_lock.uploading_status")
									: t("mobile.settings.voice_lock.stop_and_save")
							}
							variant="primary"
							loading={isUploading}
							disabled={!isRecording}
							onPress={() => void stopAndSave()}
						/>
					) : (
						<Button
							testID={CONTROL.voiceLockStartRecording}
							label={
								phase === "error"
									? t("mobile.common.try_again")
									: t("mobile.settings.voice_lock.start_recording")
							}
							variant="primary"
							onPress={() => void startCapture()}
						/>
					)}
					{!isUploading ? (
						<Button
							testID={CONTROL.voiceLockCancel}
							label={t("mobile.common.cancel")}
							variant="quiet"
							onPress={handleClose}
						/>
					) : null}
				</View>
			}
		>
			<View className="gap-4 py-2">
				<Text className="text-body-sm text-ink-muted">
					{t("mobile.settings.voice_lock.sheet_intro")}
				</Text>

				<View
					className="gap-2 rounded-lg border border-hairline bg-sunken p-4"
					testID={SURFACE.voiceLockPhrase}
				>
					<Text className="text-meta text-ink-dim">
						{t("mobile.settings.voice_lock.phrase_label")}
					</Text>
					<Text className="text-heading text-ink">
						{t("mobile.settings.voice_lock.calibration_phrase")}
					</Text>
				</View>

				{isStarting || isRecording || isUploading ? (
					<View
						role={ROLE.status}
						accessibilityLiveRegion="polite"
						className="gap-3 rounded-lg border border-hairline bg-surface p-3"
					>
						<View className="flex-row items-center justify-between gap-2">
							<Text className="text-label text-ink">
								{isStarting
									? t("mobile.settings.voice_lock.starting_status")
									: isUploading
										? t("mobile.settings.voice_lock.uploading_status")
										: t("mobile.settings.voice_lock.recording_status")}
							</Text>
							{isRecording ? (
								<Text className="text-mono text-ink-muted">
									{t("mobile.settings.voice_lock.elapsed_seconds", {
										seconds,
										maxSeconds: VOICE_LOCK_SAMPLE_MAX_SECONDS,
									})}
								</Text>
							) : null}
						</View>
						{isRecording ? (
							<DictationMeter meter={meter} testID={SURFACE.voiceLockMeter} />
						) : null}
					</View>
				) : null}

				{errorKey !== null ? (
					<Alert
						severity="warning"
						testID={SURFACE.voiceLockSheetError}
						bodyDir={composedDir}
					>
						{t(errorKey)}
					</Alert>
				) : null}
			</View>
		</Sheet>
	);
};

const VoiceLockEditor = ({ client }: { client: RelayEndpoints }) => {
	const composedDir = useComposedDir();
	const [read, setRead] = useState<ReadState>({ kind: "loading" });
	const [sheetOpen, setSheetOpen] = useState(false);
	const [addedConfirmation, setAddedConfirmation] = useState(false);
	const abortRef = useRef<AbortController | null>(null);
	const requestSeqRef = useRef(0);

	const load = useCallback(
		async (options?: { silent?: boolean }) => {
			requestSeqRef.current += 1;
			const seq = requestSeqRef.current;
			abortRef.current?.abort();
			const abort = new AbortController();
			abortRef.current = abort;
			if (!options?.silent) setRead({ kind: "loading" });
			try {
				const result = await client.voiceProfiles({ signal: abort.signal });
				if (requestSeqRef.current !== seq) return;
				if (result.ok) {
					setRead({ kind: "ready", data: result.data });
					return;
				}
				if (!options?.silent) {
					setRead({
						kind: "error",
						key: voiceLockLoadFailureKey(result.code, result.status),
					});
				}
			} catch (cause) {
				if (requestSeqRef.current !== seq) return;
				if (isRelayError(cause) && cause.kind === "relay-unauthorized") {
					/* Shared 401 reload rule owns session expiry; keep calm state. */
					return;
				}
				if (!options?.silent) {
					setRead({
						kind: "error",
						key: "mobile.settings.voice_lock.load_error",
					});
				}
			}
		},
		[client],
	);

	/* Re-read whenever the selected computer's client changes, clearing prior
	 * computer state synchronously on effect entry. */
	useEffect(() => {
		setSheetOpen(false);
		setAddedConfirmation(false);
		void load();
		return () => {
			requestSeqRef.current += 1;
			abortRef.current?.abort();
			abortRef.current = null;
		};
	}, [load]);

	const recorderAvailable = canRecord();
	const readyData = read.kind === "ready" ? read.data : null;
	const activeProfile =
		readyData !== null ? resolveActiveVoiceProfile(readyData) : null;
	const showAddButton =
		readyData !== null &&
		canAddPhoneSample(
			activeProfile,
			readyData.max_samples_per_profile,
			recorderAvailable,
		);

	/* Warm the native audio module while the Add button is visible so tapping
	 * Start recording avoids a cold dynamic import lag. */
	useEffect(() => {
		if (showAddButton) warmRecorder();
	}, [showAddButton]);

	const handleSampleAdded = useCallback(
		(updated: VoiceProfile) => {
			setSheetOpen(false);
			setAddedConfirmation(true);
			setRead((prev) =>
				prev.kind === "ready"
					? {
							kind: "ready",
							data: applyUpdatedVoiceProfile(prev.data, updated),
						}
					: prev,
			);
			void load({ silent: true });
		},
		[load],
	);

	return (
		<>
			<View className="gap-3" testID={REGION.settingsVoiceLock}>
				<SectionHeader
					label={t("mobile.settings.voice_lock.section_title")}
					labelDir={composedDir}
				/>
				{read.kind === "loading" ? (
					<Text className="text-body-sm text-ink-muted">
						{t("mobile.settings.voice_lock.loading")}
					</Text>
				) : read.kind === "error" ? (
					<View className="gap-2">
						<Text className="text-body-sm text-ink-muted">{t(read.key)}</Text>
						<Button
							testID={CONTROL.voiceLockRetry}
							label={t("mobile.common.try_again")}
							variant="outline"
							size="sm"
							onPress={() => void load()}
						/>
					</View>
				) : (
					<View className="gap-3">
						<View className="flex-row items-center justify-between gap-2">
							<Text className="text-body-sm text-ink-muted">
								{t("mobile.settings.voice_lock.mode_label")}
							</Text>
							<Text className="text-body-sm text-ink">
								{t(voiceLockModeKey(read.data.voice_lock.mode))}
							</Text>
						</View>

						{addedConfirmation ? (
							<Alert
								severity="success"
								testID={SURFACE.voiceLockSuccess}
								bodyDir={composedDir}
							>
								{t("mobile.settings.voice_lock.sample_added")}
							</Alert>
						) : null}

						{activeProfile === null ? (
							<Text className="text-body-sm text-ink-muted">
								{t("mobile.settings.voice_lock.setup_desktop_first")}
							</Text>
						) : (
							<View className="gap-2">
								<Text
									className="text-body-sm text-ink"
									testID={SURFACE.voiceLockProfile}
								>
									{t("mobile.settings.voice_lock.profile_summary", {
										label:
											activeProfile.label.trim() !== ""
												? activeProfile.label.trim()
												: t("mobile.settings.voice_lock.default_profile_label"),
										samples: activeProfile.vector_count,
										maxSamples: read.data.max_samples_per_profile,
									})}
								</Text>
								{isSampleLimitReached(
									activeProfile,
									read.data.max_samples_per_profile,
								) ? (
									<Text className="text-body-sm text-ink-muted">
										{t("mobile.settings.voice_lock.sample_limit_note", {
											maxSamples: read.data.max_samples_per_profile,
										})}
									</Text>
								) : showAddButton ? (
									<Button
										testID={CONTROL.voiceLockAddMic}
										label={t("mobile.settings.voice_lock.add_mic")}
										variant="outline"
										size="sm"
										onPress={() => {
											setAddedConfirmation(false);
											setSheetOpen(true);
										}}
									/>
								) : (
									<Text className="text-body-sm text-ink-muted">
										{t("mobile.settings.voice_lock.recorder_unavailable")}
									</Text>
								)}
							</View>
						)}

						{activeProfile !== null ? (
							<VoiceLockCalibrationSheet
								visible={sheetOpen}
								client={client}
								profile={activeProfile}
								onClose={() => setSheetOpen(false)}
								onSampleAdded={handleSampleAdded}
								onRefreshNeeded={() => void load({ silent: true })}
							/>
						) : null}
					</View>
				)}
			</View>
			<Divider />
		</>
	);
};

/**
 * Settings → Voice Lock.
 *
 * Calm-state capability gate matching `GuardSection`: when disconnected,
 * degraded, or connected to an older relay that does not advertise
 * `capabilities.voice_profiles`, renders nothing (no header, no divider) and
 * issues ZERO `/api/voice-profiles` requests.
 */
export const VoiceLockSection = () => {
	/* Subscription only: repaint keyed strings when a language frame arrives. */
	useLocaleFrame();
	const { relay, streamHealth } = useConnection();
	const phase = useConnectionState((state) => state.phase);
	const route = useConnectionState((state) => state.route);
	const capabilities = useListState((state) => state.capabilities);

	const connected =
		phase === "live" && route !== null && streamHealth === "live";
	if (!connected || !voiceProfilesSupported(capabilities)) return null;
	const client = relay();
	if (client === null) return null;

	return <VoiceLockEditor client={client} />;
};
