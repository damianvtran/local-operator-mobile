import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetLocaleSource, setLocaleSource, t } from "@/i18n";
import type {
	VoiceProfileSampleResult,
	VoiceProfilesResult,
} from "@/relay/endpoints";
import type { MeterStore } from "@/stt/levels";
import type { ActiveRecording, MicrophoneRecording } from "@/stt/recorder";
import { type DomShim, installDomShim } from "@/testing/dom-shim";
import { CONTROL, LIVE_REGION, REGION, ROLE, SURFACE } from "@/ui/a11y";
import { DirectionProvider, TEXT_END_CLASS } from "@/ui/direction";
import type { VoiceProfile, VoiceProfilesResponse } from "./voice-lock-model";

const host = vi.hoisted(() => ({
	conn: { phase: "live", route: { mode: "direct" } as object | null },
	stream: "live",
	list: { capabilities: { voice_profiles: 1 } as Record<string, unknown> },
	client: null as unknown,
	canRecord: true,
	textScale: 1,
	direction: "ltr" as "ltr" | "rtl",
	permission: "granted" as
		| "granted"
		| "denied"
		| "undetermined"
		| "unsupported",
	permissionGate: null as Promise<
		"granted" | "denied" | "undetermined" | "unsupported"
	> | null,
	recording: {
		uri: "file:///cache/phone-sample.m4a",
		mimeType: "audio/mp4",
		name: "phone-sample.m4a",
		durationMs: 4200,
	} as MicrophoneRecording,
	activeRecording: null as ActiveRecording | null,
	discarded: [] as MicrophoneRecording[],
	warmed: 0,
	startCalls: [] as Array<Record<string, unknown> | undefined>,
	meterValues: [] as number[],
	handlers: {} as Record<string, () => void>,
	buttonMeta: {} as Record<
		string,
		{ label: string; disabled?: boolean; loading?: boolean; variant?: string }
	>,
	sheetClose: null as (() => void) | null,
	sheetHidden: null as (() => void) | null,
	sheetReturnFocus: undefined as string | readonly string[] | undefined,
	sheetCloseDisabled: undefined as boolean | undefined,
}));

vi.mock("react-native", () => ({
	Platform: { OS: "ios" },
	View: ({
		children,
		testID,
		className,
		role,
		accessibilityLiveRegion,
	}: {
		children?: ReactNode;
		testID?: string;
		className?: string;
		role?: string;
		accessibilityLiveRegion?: string;
	}) => (
		<>
			{`⟦view:${className ?? ""}:${role ?? ""}:${accessibilityLiveRegion ?? ""}⟧`}
			{testID ? `⟦id:${testID}⟧` : null}
			{children}
			{"⟦/view⟧"}
		</>
	),
	Text: ({
		children,
		testID,
		className,
		role,
		accessibilityLiveRegion,
		dir,
		style,
	}: {
		children?: ReactNode;
		testID?: string;
		className?: string;
		role?: string;
		accessibilityLiveRegion?: string;
		dir?: string;
		style?: { writingDirection?: string };
	}) => (
		<>
			{`⟦text:${className ?? ""}:${role ?? ""}:${accessibilityLiveRegion ?? ""}:${dir ?? style?.writingDirection ?? ""}⟧`}
			{testID ? `⟦id:${testID}⟧` : null}
			{children}
			{"⟦/text⟧"}
		</>
	),
}));

vi.mock("@/ui/text-scale-provider", () => ({
	useTextScale: () => ({
		effectiveScale: host.textScale,
		platformScale: host.textScale,
		preference: null,
		setPreference: () => undefined,
	}),
}));

vi.mock("@/features/auth/connection-provider", () => ({
	useConnection: () => ({
		relay: () => host.client,
		streamHealth: host.stream,
	}),
	useConnectionState: <T,>(select: (s: typeof host.conn) => T) =>
		select(host.conn),
	useListState: <T,>(select: (s: typeof host.list) => T) => select(host.list),
	useLocaleFrame: () => null,
}));

vi.mock("@/stt/recorder", () => ({
	canRecord: () => host.canRecord,
	warmRecorder: () => {
		host.warmed += 1;
	},
	requestMicPermission: async () =>
		host.permissionGate !== null ? host.permissionGate : host.permission,
	startRecording: async (options?: Record<string, unknown>) => {
		host.startCalls.push(options);
		return host.activeRecording;
	},
	recordingUploadPart: async (rec: MicrophoneRecording) => ({
		name: rec.name,
		type: rec.mimeType,
		bytes: async () => new Uint8Array([1, 2, 3]),
	}),
	discardRecording: async (rec: MicrophoneRecording) => {
		host.discarded.push(rec);
	},
}));

vi.mock("@/ui/components/button", () => ({
	Button: (props: {
		testID?: string;
		label: string;
		onPress?: () => void;
		disabled?: boolean;
		loading?: boolean;
		variant?: string;
	}) => {
		if (props.testID) {
			host.buttonMeta[props.testID] = {
				label: props.label,
				disabled: props.disabled,
				loading: props.loading,
				variant: props.variant,
			};
			if (props.onPress && !props.disabled) {
				host.handlers[props.testID] = props.onPress;
			} else {
				delete host.handlers[props.testID];
			}
		}
		return <>{`⟦btn:${props.testID ?? ""}:${props.label}⟧`}</>;
	},
}));

vi.mock("@/ui/components/alert", () => ({
	Alert: ({
		children,
		testID,
		severity,
	}: {
		children: string;
		testID?: string;
		severity: string;
	}) => (
		<>
			{testID ? `⟦id:${testID}⟧` : null}
			{`⟦alert:${severity}:${children}⟧`}
		</>
	),
}));

vi.mock("@/ui/components/dictation-meter", () => ({
	DictationMeter: ({
		meter,
		testID,
	}: {
		meter: MeterStore;
		testID: string;
	}) => {
		host.meterValues = [...meter.get()];
		return <>{`⟦id:${testID}⟧`}</>;
	},
}));

vi.mock("@/ui/components/section-header", () => ({
	SectionHeader: ({ label }: { label: string }) => <>{label}</>,
}));

vi.mock("@/ui/components/divider", () => ({ Divider: () => null }));

vi.mock("@/ui/components/sheet", () => ({
	Sheet: ({
		visible,
		title,
		children,
		footer,
		testID,
		onClose,
		onHidden,
		returnFocusTestID,
		closeDisabled,
	}: {
		visible: boolean;
		title: string;
		children?: ReactNode;
		footer?: ReactNode;
		testID?: string;
		onClose: () => void;
		onHidden?: () => void;
		returnFocusTestID?: string | readonly string[];
		closeDisabled?: boolean;
	}) => {
		host.sheetReturnFocus = returnFocusTestID;
		host.sheetCloseDisabled = closeDisabled;
		host.sheetHidden = onHidden ?? null;
		if (!visible) return null;
		host.sheetClose = onClose;
		return (
			<>
				{testID ? `⟦id:${testID}⟧` : null}
				{title}
				{"⟦sheet-body⟧"}
				{children}
				{"⟦/sheet-body⟧"}
				{"⟦sheet-footer⟧"}
				{footer}
				{"⟦/sheet-footer⟧"}
			</>
		);
	},
}));

const { VoiceLockCalibrationSheet, VoiceLockSection } = await import(
	"./voice-lock-section"
);

const baseProfile = (overrides: Partial<VoiceProfile> = {}): VoiceProfile => ({
	id: "vp_user_1",
	label: "My Voice",
	sensitivity: "standard",
	is_default: true,
	vector_count: 2,
	...overrides,
});

const baseListing = (
	overrides: Partial<VoiceProfilesResponse> = {},
): VoiceProfilesResponse => ({
	profiles: [baseProfile()],
	voice_lock: {
		mode: "voiceprint",
		profile_id: "default",
		sensitivity: "standard",
	},
	max_samples_per_profile: 8,
	...overrides,
});

interface MockClientHandlers {
	voiceProfiles?: () => Promise<VoiceProfilesResult>;
	addVoiceProfileSample?: (
		profileId: string,
		upload: unknown,
		options?: unknown,
	) => Promise<VoiceProfileSampleResult>;
}

function installClient(handlers: MockClientHandlers) {
	const calls: Array<{ name: string; args: unknown[] }> = [];
	host.client = {
		voiceProfiles: async (...args: unknown[]) => {
			calls.push({ name: "voiceProfiles", args });
			if (!handlers.voiceProfiles) throw new Error("unscripted voiceProfiles");
			return handlers.voiceProfiles();
		},
		addVoiceProfileSample: async (
			profileId: string,
			upload: unknown,
			options?: unknown,
		) => {
			calls.push({
				name: "addVoiceProfileSample",
				args: [profileId, upload, options],
			});
			if (!handlers.addVoiceProfileSample) {
				throw new Error("unscripted addVoiceProfileSample");
			}
			return handlers.addVoiceProfileSample(profileId, upload, options);
		},
	};
	return calls;
}

type Node = { nodeValue?: string | null; childNodes?: Node[] };
const frameText = (): string[] => {
	const out: string[] = [];
	const walk = (node: Node) => {
		if (typeof node.nodeValue === "string" && node.nodeValue !== "") {
			out.push(node.nodeValue);
		}
		for (const child of node.childNodes ?? []) walk(child);
	};
	walk(dom.container as unknown as Node);
	return out;
};

const snapshot = () => {
	const raw = frameText();
	const buttons = raw
		.filter((x) => x.startsWith("⟦btn:"))
		.map((x) => {
			const [, testID = "", ...rest] = x.slice(1, -1).split(":");
			return { testID, label: rest.join(":") };
		});
	const alerts = raw
		.filter((x) => x.startsWith("⟦alert:"))
		.map((x) => {
			const [, severity = "", ...rest] = x.slice(1, -1).split(":");
			return { severity, text: rest.join(":") };
		});
	return {
		raw,
		texts: raw.filter((x) => !x.startsWith("⟦")),
		buttons,
		alerts,
		ids: raw.filter((x) => x.startsWith("⟦id:")).map((x) => x.slice(4, -1)),
	};
};

const press = async (testID: string) => {
	const present = snapshot().buttons.some((b) => b.testID === testID);
	const handler = host.handlers[testID];
	if (!present || handler === undefined) throw new Error(`no button ${testID}`);
	await act(async () => {
		handler();
	});
	await settle();
};

const settle = async () => {
	await act(async () => {
		for (let i = 0; i < 6; i += 1) await Promise.resolve();
	});
};

let dom: DomShim;
let root: ReturnType<typeof createRoot>;

async function mount() {
	host.handlers = {};
	host.buttonMeta = {};
	host.sheetClose = null;
	host.sheetHidden = null;
	host.sheetReturnFocus = undefined;
	host.sheetCloseDisabled = undefined;
	await act(async () =>
		root.render(
			<DirectionProvider
				direction={host.direction}
				locale={host.direction === "rtl" ? "ur" : "en"}
			>
				<VoiceLockSection />
			</DirectionProvider>,
		),
	);
	await settle();
}

beforeEach(() => {
	dom = installDomShim();
	root = createRoot(dom.container as Element);
	setLocaleSource(() => "en");
	host.conn = { phase: "live", route: { mode: "direct" } };
	host.stream = "live";
	host.list = { capabilities: { voice_profiles: 1 } };
	host.canRecord = true;
	host.textScale = 1;
	host.direction = "ltr";
	host.permission = "granted";
	host.permissionGate = null;
	host.discarded = [];
	host.warmed = 0;
	host.startCalls = [];
	host.meterValues = [];
	host.activeRecording = {
		stop: vi.fn(async () => host.recording),
		cancel: vi.fn(async () => undefined),
		level: vi.fn(() => 0.6),
	};
});

afterEach(async () => {
	await act(async () => root.unmount());
	dom.dispose();
	resetLocaleSource();
	vi.useRealTimers();
});

describe("VoiceLockSection capability gate", () => {
	it("renders nothing and makes ZERO requests on an older relay without capabilities.voice_profiles", async () => {
		host.list = { capabilities: {} };
		const calls = installClient({});
		await mount();
		const s = snapshot();
		expect(s.texts).toEqual([]);
		expect(s.ids).toEqual([]);
		expect(calls).toEqual([]);
	});

	it("renders nothing and makes ZERO requests when disconnected or degraded", async () => {
		host.stream = "degraded";
		const calls = installClient({});
		await mount();
		expect(snapshot().ids).toEqual([]);
		expect(calls).toEqual([]);
	});
});

describe("VoiceLockSection summary states", () => {
	it("displays mode, active profile sample count, and the Add this phone's mic action", async () => {
		const calls = installClient({
			voiceProfiles: async () => ({
				ok: true,
				status: 200,
				data: baseListing(),
			}),
		});
		await mount();
		const s = snapshot();
		expect(calls.map((c) => c.name)).toEqual(["voiceProfiles"]);
		expect(s.ids).toContain(REGION.settingsVoiceLock);
		expect(s.ids).toContain(SURFACE.voiceLockProfile);
		expect(s.texts).toContain("Voice Lock");
		expect(s.texts).toContain("My voice only");
		expect(s.texts).toContain("My Voice · 2 of 8 device samples");
		expect(s.buttons).toContainEqual({
			testID: CONTROL.voiceLockAddMic,
			label: t("mobile.settings.voice_lock.add_mic"),
		});
		expect(host.warmed).toBeGreaterThan(0);
	});

	it("shows calm desktop-first setup note when no Voice Lock profile exists yet", async () => {
		installClient({
			voiceProfiles: async () => ({
				ok: true,
				status: 200,
				data: baseListing({
					profiles: [],
					voice_lock: {
						mode: "off",
						profile_id: "default",
						sensitivity: "standard",
					},
				}),
			}),
		});
		await mount();
		const s = snapshot();
		expect(s.texts).toContain("Off");
		expect(s.texts).toContain(
			t("mobile.settings.voice_lock.setup_desktop_first"),
		);
		expect(s.buttons.some((b) => b.testID === CONTROL.voiceLockAddMic)).toBe(
			false,
		);
	});

	it("hides the add button and shows limit note when sample slots are full", async () => {
		installClient({
			voiceProfiles: async () => ({
				ok: true,
				status: 200,
				data: baseListing({
					profiles: [baseProfile({ vector_count: 8 })],
				}),
			}),
		});
		await mount();
		const s = snapshot();
		expect(s.texts).toContain("My Voice · 8 of 8 device samples");
		expect(s.texts).toContain(
			t("mobile.settings.voice_lock.sample_limit_note", { maxSamples: 8 }),
		);
		expect(s.buttons.some((b) => b.testID === CONTROL.voiceLockAddMic)).toBe(
			false,
		);
	});

	it("shows calm guidance and retry on 403 personal_auth_required load refusal", async () => {
		installClient({
			voiceProfiles: async () => ({
				ok: false,
				status: 403,
				error: "Personal sign-in required",
				code: "personal_auth_required",
				text: "{}",
			}),
		});
		await mount();
		const s = snapshot();
		expect(s.texts).toContain(
			t("mobile.settings.voice_lock.err_personal_auth"),
		);
		expect(s.buttons.some((b) => b.testID === CONTROL.voiceLockRetry)).toBe(
			true,
		);
	});
});

describe("phone-mic capture sheet", () => {
	it("records real audio, uploads sample, discards temp file, increments count, and confirms success", async () => {
		let count = 2;
		const calls = installClient({
			voiceProfiles: async () => ({
				ok: true,
				status: 200,
				data: baseListing({
					profiles: [baseProfile({ vector_count: count })],
				}),
			}),
			addVoiceProfileSample: async () => {
				count = 3;
				return {
					ok: true,
					status: 200,
					profile: baseProfile({ vector_count: 3 }),
				};
			},
		});

		await mount();
		await press(CONTROL.voiceLockAddMic);

		let s = snapshot();
		expect(s.ids).toContain(SURFACE.voiceLockSheet);
		expect(s.ids).toContain(SURFACE.voiceLockPhrase);
		expect(s.texts).toContain(
			t("mobile.settings.voice_lock.calibration_phrase"),
		);

		await press(CONTROL.voiceLockStartRecording);
		s = snapshot();
		expect(s.ids).toContain(SURFACE.voiceLockMeter);
		expect(s.texts).toContain(t("mobile.settings.voice_lock.recording_status"));
		expect(host.startCalls[0]).toMatchObject({
			permission: "granted",
			maxDurationSeconds: 10,
		});

		await press(CONTROL.voiceLockStopAndSave);
		s = snapshot();
		expect(
			calls.filter((c) => c.name === "addVoiceProfileSample"),
		).toHaveLength(1);
		expect(calls.find((c) => c.name === "addVoiceProfileSample")?.args[0]).toBe(
			"vp_user_1",
		);
		/* Zero-retention guarantee: local audio file is ALWAYS discarded. */
		expect(host.discarded).toEqual([host.recording]);
		/* Sheet closed, sample count refreshed, confirmation shown. */
		expect(s.ids).not.toContain(SURFACE.voiceLockSheet);
		expect(s.texts).toContain("My Voice · 3 of 8 device samples");
		expect(s.alerts).toContainEqual({
			severity: "success",
			text: t("mobile.settings.voice_lock.sample_added"),
		});
	});

	/* Asserts the disclosure is inside the scroll region and absent from the
	 * pinned footer, so the footer's 320x568 @ 200% height budget cannot grow. */
	const expectDisclosedInBody = () => {
		const disclosure = t("mobile.settings.voice_lock.sheet_disclosure");
		const s = snapshot();
		expect(s.ids).toContain(SURFACE.voiceLockSheet);
		const body = s.raw.slice(
			s.raw.indexOf("⟦sheet-body⟧") + 1,
			s.raw.indexOf("⟦/sheet-body⟧"),
		);
		const footer = s.raw.slice(
			s.raw.indexOf("⟦sheet-footer⟧") + 1,
			s.raw.indexOf("⟦/sheet-footer⟧"),
		);
		expect(body).toContain(disclosure);
		expect(footer).not.toContain(disclosure);
		return { s, body };
	};

	it("discloses where the sample goes before recording starts and keeps it in the scrolling body while idle, starting, recording, uploading and after a retryable refusal", async () => {
		const permDeferred = Promise.withResolvers<
			"granted" | "denied" | "undetermined" | "unsupported"
		>();
		host.permissionGate = permDeferred.promise;
		const uploadDeferred = Promise.withResolvers<VoiceProfileSampleResult>();
		installClient({
			voiceProfiles: async () => ({
				ok: true,
				status: 200,
				data: baseListing(),
			}),
			addVoiceProfileSample: () => uploadDeferred.promise,
		});

		/* The sentence is pinned verbatim on purpose: it is a privacy statement
		 * (phone -> the reader's computer -> Radient, voiceprint kept, audio not),
		 * so a reworded catalogue value must be a reviewed change here too. */
		const disclosure = t("mobile.settings.voice_lock.sheet_disclosure");
		expect(disclosure).toBe(
			"Your recording goes through your computer to Radient, which adds an encrypted voiceprint to your Voice Lock profile. The recording itself is not kept.",
		);
		const intro = t("mobile.settings.voice_lock.sheet_intro");

		await mount();
		/* Not on the settings row: it belongs to the sheet that records. */
		expect(snapshot().texts).not.toContain(disclosure);
		await press(CONTROL.voiceLockAddMic);

		/* Idle: Start recording is offered, nothing has touched the microphone,
		 * and the disclosure is already on screen. */
		const idle = expectDisclosedInBody();
		expect(idle.s.buttons).toContainEqual({
			testID: CONTROL.voiceLockStartRecording,
			label: t("mobile.settings.voice_lock.start_recording"),
		});
		expect(host.startCalls).toHaveLength(0);

		/* Directly under the intro, above the phrase card, as its own Text with
		 * the intro's muted body tokens and composed direction (no card, no new
		 * colour): the opening token of the two rows is identical. */
		const introIdx = idle.body.indexOf(intro);
		const disclosureIdx = idle.body.indexOf(disclosure);
		expect(introIdx).toBeGreaterThan(-1);
		expect(idle.body.slice(introIdx + 1, disclosureIdx)).toEqual([
			"⟦/text⟧",
			idle.body[introIdx - 1],
		]);
		expect(idle.body[disclosureIdx - 1]).toContain(
			"⟦text:text-body-sm text-ink-muted:",
		);
		expect(disclosureIdx).toBeLessThan(
			idle.body.indexOf(`⟦id:${SURFACE.voiceLockPhrase}⟧`),
		);

		/* Starting (OS permission prompt pending). */
		await press(CONTROL.voiceLockStartRecording);
		expect(host.buttonMeta[CONTROL.voiceLockStopAndSave]).toMatchObject({
			loading: true,
		});
		expectDisclosedInBody();

		/* Recording. */
		permDeferred.resolve("granted");
		await settle();
		const recording = expectDisclosedInBody();
		expect(recording.s.ids).toContain(SURFACE.voiceLockMeter);
		expect(recording.s.texts).toContain(
			t("mobile.settings.voice_lock.recording_status"),
		);

		/* Uploading. */
		await press(CONTROL.voiceLockStopAndSave);
		const uploading = expectDisclosedInBody();
		expect(uploading.s.texts).toContain(
			t("mobile.settings.voice_lock.uploading_status"),
		);

		/* Refused: the sheet stays open for a retry, so the line stays too. */
		uploadDeferred.resolve({
			ok: false,
			status: 400,
			error: "refused",
			code: "enrollment_too_short",
			text: JSON.stringify({ error: "refused", code: "enrollment_too_short" }),
		});
		await settle();
		const refused = expectDisclosedInBody();
		expect(refused.s.ids).toContain(SURFACE.voiceLockSheetError);
	});

	/* The three sheet states the walk above cannot reach in one run. Each leaves
	 * the sheet open on an error (the terminal refusal offers Close only), so the
	 * disclosure has to stay in the scrolling body there too. */
	it.each([
		{
			state: "the microphone permission is denied",
			permission: "denied",
			recorderStarts: true,
			save: false,
			errorKey: "mobile.settings.voice_lock.err_mic_denied",
		},
		{
			state: "the recorder fails to start",
			permission: "granted",
			recorderStarts: false,
			save: false,
			errorKey: "mobile.settings.voice_lock.err_mic_failed",
		},
		{
			state: "the computer refuses the sample terminally",
			permission: "granted",
			recorderStarts: true,
			save: true,
			errorKey: "mobile.settings.voice_lock.err_sample_limit",
		},
	] as const)(
		"keeps the disclosure in the scrolling body when $state",
		async ({ permission, recorderStarts, save, errorKey }) => {
			host.permission = permission;
			/* `startRecording` answers null when the native recorder cannot start. */
			if (!recorderStarts) host.activeRecording = null;
			installClient({
				voiceProfiles: async () => ({
					ok: true,
					status: 200,
					data: baseListing(),
				}),
				addVoiceProfileSample: async () => ({
					ok: false,
					status: 409,
					error: "refused",
					code: "sample_limit_reached",
					text: JSON.stringify({
						error: "refused",
						code: "sample_limit_reached",
					}),
				}),
			});

			await mount();
			await press(CONTROL.voiceLockAddMic);
			await press(CONTROL.voiceLockStartRecording);
			if (save) await press(CONTROL.voiceLockStopAndSave);

			const { s } = expectDisclosedInBody();
			expect(s.alerts).toContainEqual({
				severity: "warning",
				text: t(errorKey),
			});
		},
	);

	it("auto-stops safely at 10 seconds, uploads, and discards local file", async () => {
		vi.useFakeTimers();
		const calls = installClient({
			voiceProfiles: async () => ({
				ok: true,
				status: 200,
				data: baseListing(),
			}),
			addVoiceProfileSample: async () => ({
				ok: true,
				status: 200,
				profile: baseProfile({ vector_count: 3 }),
			}),
		});

		await mount();
		await press(CONTROL.voiceLockAddMic);
		await press(CONTROL.voiceLockStartRecording);

		await act(async () => {
			await vi.advanceTimersByTimeAsync(10_000);
		});
		await settle();

		expect(
			calls.filter((c) => c.name === "addVoiceProfileSample"),
		).toHaveLength(1);
		expect(host.discarded).toEqual([host.recording]);
		expect(snapshot().alerts).toContainEqual({
			severity: "success",
			text: t("mobile.settings.voice_lock.sample_added"),
		});
	});

	it("cancels live recording without uploading when Cancel is tapped", async () => {
		const calls = installClient({
			voiceProfiles: async () => ({
				ok: true,
				status: 200,
				data: baseListing(),
			}),
			addVoiceProfileSample: async () => {
				throw new Error("must not upload on cancel");
			},
		});

		await mount();
		await press(CONTROL.voiceLockAddMic);
		await press(CONTROL.voiceLockStartRecording);
		await press(CONTROL.voiceLockCancel);

		expect(host.activeRecording?.cancel).toHaveBeenCalledTimes(1);
		expect(
			calls.filter((c) => c.name === "addVoiceProfileSample"),
		).toHaveLength(0);
		expect(snapshot().ids).not.toContain(SURFACE.voiceLockSheet);
	});

	it.each([
		[400, "enrollment_too_short", "mobile.settings.voice_lock.err_too_short"],
		[400, "enrollment_low_snr", "mobile.settings.voice_lock.err_low_snr"],
		[400, "enrollment_clipped", "mobile.settings.voice_lock.err_clipped"],
		[
			400,
			"enrollment_multi_speaker_detected",
			"mobile.settings.voice_lock.err_multi_speaker",
		],
		[
			503,
			"isolation_unavailable",
			"mobile.settings.voice_lock.err_unavailable",
		],
	] as const)(
		"shows retryable inline coaching inside the pinned footer on HTTP %i (%s) and discards the local recording",
		async (status, code, expectedKey) => {
			installClient({
				voiceProfiles: async () => ({
					ok: true,
					status: 200,
					data: baseListing(),
				}),
				addVoiceProfileSample: async () => ({
					ok: false,
					status,
					error: "refused",
					code,
					text: JSON.stringify({ error: "refused", code }),
				}),
			});

			await mount();
			await press(CONTROL.voiceLockAddMic);
			await press(CONTROL.voiceLockStartRecording);
			await press(CONTROL.voiceLockStopAndSave);

			const s = snapshot();
			/* Sheet stays open for immediate retry with inline coaching pinned in footer. */
			expect(s.ids).toContain(SURFACE.voiceLockSheet);
			expect(s.ids).toContain(SURFACE.voiceLockSheetError);
			const footerStart = s.raw.indexOf("⟦sheet-footer⟧");
			const footerEnd = s.raw.indexOf("⟦/sheet-footer⟧");
			const alertIdx = s.raw.indexOf(`⟦id:${SURFACE.voiceLockSheetError}⟧`);
			expect(alertIdx).toBeGreaterThan(footerStart);
			expect(alertIdx).toBeLessThan(footerEnd);
			expect(s.alerts).toContainEqual({
				severity: "warning",
				text: t(expectedKey),
			});
			expect(s.buttons).toContainEqual({
				testID: CONTROL.voiceLockStartRecording,
				label: t("mobile.common.try_again"),
			});
			/* Local file is STILL discarded on refusal. */
			expect(host.discarded).toEqual([host.recording]);
		},
	);

	it.each([
		[
			409,
			"sample_limit_reached",
			"mobile.settings.voice_lock.err_sample_limit",
		],
		[
			404,
			"voice_profile_not_found",
			"mobile.settings.voice_lock.err_profile_not_found",
		],
		[
			409,
			"voice_profile_recalibration_required",
			"mobile.settings.voice_lock.err_recalibration_required",
		],
		[
			403,
			"personal_auth_required",
			"mobile.settings.voice_lock.err_personal_auth",
		],
	] as const)(
		"shows Close instead of Try again on terminal desktop-action error HTTP %i (%s)",
		async (status, code, expectedKey) => {
			let profiles: VoiceProfile[] = [baseProfile()];
			installClient({
				voiceProfiles: async () => ({
					ok: true,
					status: 200,
					data: baseListing({ profiles }),
				}),
				addVoiceProfileSample: async () => {
					if (code === "voice_profile_not_found") profiles = [];
					return {
						ok: false,
						status,
						error: "refused",
						code,
						text: JSON.stringify({ error: "refused", code }),
					};
				},
			});

			await mount();
			await press(CONTROL.voiceLockAddMic);
			await press(CONTROL.voiceLockStartRecording);
			await press(CONTROL.voiceLockStopAndSave);

			const s = snapshot();
			/* Even when voice_profile_not_found clears activeProfile on silent refresh,
			 * the sheet MUST stay open showing the refusal until the user taps Close. */
			expect(s.ids).toContain(SURFACE.voiceLockSheet);
			expect(s.alerts).toContainEqual({
				severity: "warning",
				text: t(expectedKey),
			});
			expect(
				s.buttons.some((b) => b.testID === CONTROL.voiceLockStartRecording),
			).toBe(false);
			expect(s.buttons).toContainEqual({
				testID: CONTROL.voiceLockCancel,
				label: t("mobile.common.close"),
			});
			expect(host.discarded).toEqual([host.recording]);

			await press(CONTROL.voiceLockCancel);
			expect(snapshot().ids).not.toContain(SURFACE.voiceLockSheet);
		},
	);

	it("keeps live status, DictationMeter (in flex-row), and phase-only live region pinned in footer", async () => {
		installClient({
			voiceProfiles: async () => ({
				ok: true,
				status: 200,
				data: baseListing(),
			}),
		});

		await mount();
		await press(CONTROL.voiceLockAddMic);
		expect(host.sheetReturnFocus).toBe(CONTROL.voiceLockAddMic);

		await press(CONTROL.voiceLockStartRecording);
		const s = snapshot();
		const footerTokens = s.raw.slice(
			s.raw.indexOf("⟦sheet-footer⟧") + 1,
			s.raw.indexOf("⟦/sheet-footer⟧"),
		);

		/* Live status & DictationMeter are inside the pinned footer. */
		expect(footerTokens).toContain(`⟦id:${SURFACE.voiceLockMeter}⟧`);
		expect(footerTokens).toContain(
			t("mobile.settings.voice_lock.recording_status"),
		);

		/* DictationMeter sits directly inside a flex-row View wrapper. */
		const meterIdx = footerTokens.indexOf(`⟦id:${SURFACE.voiceLockMeter}⟧`);
		expect(footerTokens[meterIdx - 1]).toContain("flex-row");

		/* Live region is scoped STRICTLY to the phase-label Text, never wrapping
		 * the 1 s ticking elapsed timer or its parent container. */
		const liveRegionTokens = footerTokens.filter(
			(tok) =>
				tok.includes(`:${ROLE.status}:`) ||
				tok.includes(`:${LIVE_REGION.polite}:`),
		);
		expect(liveRegionTokens).toHaveLength(1);
		const liveToken = liveRegionTokens[0] ?? "";
		expect(liveToken.startsWith("⟦text:")).toBe(true);
		const liveIdx = footerTokens.indexOf(liveToken);
		expect(footerTokens[liveIdx + 1]).toBe(
			t("mobile.settings.voice_lock.recording_status"),
		);
		const timerText = t("mobile.settings.voice_lock.elapsed_seconds", {
			seconds: 0,
			maxSeconds: 10,
		});
		const timerIdx = footerTokens.indexOf(timerText);
		expect(timerIdx).toBeGreaterThan(liveIdx + 1);
		const timerToken = footerTokens[timerIdx - 1] ?? "";
		expect(timerToken.startsWith("⟦text:")).toBe(true);
		expect(timerToken).not.toContain(ROLE.status);
		expect(timerToken).not.toContain(LIVE_REGION.polite);
		expect(timerToken).toContain(TEXT_END_CLASS);
		expect(timerToken).toContain("min-w-0");
		expect(timerToken).toContain("flex-1");
	});

	it("shows spinner during starting and keeps Cancel mounted & disabled during uploading", async () => {
		const permDeferred = Promise.withResolvers<
			"granted" | "denied" | "undetermined" | "unsupported"
		>();
		host.permissionGate = permDeferred.promise;
		const uploadDeferred = Promise.withResolvers<VoiceProfileSampleResult>();
		installClient({
			voiceProfiles: async () => ({
				ok: true,
				status: 200,
				data: baseListing(),
			}),
			addVoiceProfileSample: () => uploadDeferred.promise,
		});

		await mount();
		await press(CONTROL.voiceLockAddMic);
		await press(CONTROL.voiceLockStartRecording);

		/* During starting: primary shows spinner and is disabled; Cancel remains live. */
		expect(host.buttonMeta[CONTROL.voiceLockStopAndSave]).toMatchObject({
			loading: true,
			disabled: true,
		});
		expect(host.buttonMeta[CONTROL.voiceLockCancel]).toMatchObject({
			disabled: false,
		});

		permDeferred.resolve("granted");
		await settle();
		await press(CONTROL.voiceLockStopAndSave);

		/* During uploading: primary shows spinner; Cancel stays mounted (disabled)
		 * so the pinned footer height never jumps. */
		expect(host.buttonMeta[CONTROL.voiceLockStopAndSave]).toMatchObject({
			loading: true,
			disabled: true,
		});
		expect(
			snapshot().buttons.some((b) => b.testID === CONTROL.voiceLockCancel),
		).toBe(true);
		expect(host.buttonMeta[CONTROL.voiceLockCancel]).toMatchObject({
			disabled: true,
		});
		expect(host.sheetCloseDisabled).toBe(true);

		uploadDeferred.resolve({
			ok: true,
			status: 200,
			profile: baseProfile({ vector_count: 3 }),
		});
		await settle();
		expect(snapshot().ids).not.toContain(SURFACE.voiceLockSheet);
	});

	it("stacks Mode and status/timer rows at 200% text scale and spreads composedDir in RTL", async () => {
		host.textScale = 2;
		host.direction = "rtl";
		setLocaleSource(() => "ur");
		installClient({
			voiceProfiles: async () => ({
				ok: true,
				status: 200,
				data: baseListing(),
			}),
		});

		await mount();
		await press(CONTROL.voiceLockAddMic);
		await press(CONTROL.voiceLockStartRecording);

		const s = snapshot();
		/* Mode row stacks vertically (`items-start`, no `flex-row`). */
		const modeLabelIdx = s.raw.indexOf(
			t("mobile.settings.voice_lock.mode_label"),
		);
		expect(s.raw[modeLabelIdx - 2]).toContain("items-start");
		expect(s.raw[modeLabelIdx - 2]).not.toContain("flex-row");

		/* Status/timer row inside the footer also stacks at 200% text scale. */
		const recStatusIdx = s.raw.indexOf(
			t("mobile.settings.voice_lock.recording_status"),
		);
		expect(s.raw[recStatusIdx - 2]).toContain("items-start");
		expect(s.raw[recStatusIdx - 2]).not.toContain("flex-row");

		/* Profile summary carries composed RTL direction (`writingDirection: rtl`). */
		const profileIdIdx = s.raw.indexOf(`⟦id:${SURFACE.voiceLockProfile}⟧`);
		expect(s.raw[profileIdIdx - 1]).toContain(":rtl⟧");

		/* The sample disclosure spreads the same composed direction, and at 200%
		 * it is still in the scrolling body rather than the pinned footer. */
		const disclosureIdx = s.raw.indexOf(
			t("mobile.settings.voice_lock.sheet_disclosure"),
		);
		expect(disclosureIdx).toBeGreaterThan(s.raw.indexOf("⟦sheet-body⟧"));
		expect(disclosureIdx).toBeLessThan(s.raw.indexOf("⟦/sheet-body⟧"));
		expect(s.raw[disclosureIdx - 1]).toContain(":rtl⟧");
	});

	it("awaits pending native cancel before starting a rapid retry", async () => {
		const cancelDeferred = Promise.withResolvers<void>();
		host.activeRecording = {
			stop: vi.fn(async () => host.recording),
			cancel: vi.fn(() => cancelDeferred.promise),
			level: vi.fn(() => 0.5),
		};
		installClient({
			voiceProfiles: async () => ({
				ok: true,
				status: 200,
				data: baseListing(),
			}),
		});

		await mount();
		await press(CONTROL.voiceLockAddMic);
		await press(CONTROL.voiceLockStartRecording);
		expect(host.startCalls).toHaveLength(1);

		/* Close cancels the active recording, whose native teardown is still pending. */
		await press(CONTROL.voiceLockCancel);
		expect(host.activeRecording.cancel).toHaveBeenCalledTimes(1);

		/* Rapidly re-open and tap Start before the prior cancel settles. */
		await press(CONTROL.voiceLockAddMic);
		await press(CONTROL.voiceLockStartRecording);
		expect(host.startCalls).toHaveLength(1);

		cancelDeferred.resolve();
		await settle();
		expect(host.startCalls).toHaveLength(2);
	});

	it("cancels active recording when visible flips true to false externally", async () => {
		installClient({
			voiceProfiles: async () => ({
				ok: true,
				status: 200,
				data: baseListing(),
			}),
		});
		const client = host.client as never;
		const profile = baseProfile();
		const renderSheet = async (visible: boolean) => {
			await act(async () =>
				root.render(
					<DirectionProvider direction="ltr" locale="en">
						<VoiceLockCalibrationSheet
							visible={visible}
							client={client}
							profile={profile}
							onClose={() => undefined}
							onSampleAdded={() => undefined}
							onRefreshNeeded={() => undefined}
						/>
					</DirectionProvider>,
				),
			);
			await settle();
		};

		await renderSheet(true);
		await press(CONTROL.voiceLockStartRecording);
		expect(host.activeRecording?.cancel).toHaveBeenCalledTimes(0);

		await renderSheet(false);
		expect(host.activeRecording?.cancel).toHaveBeenCalledTimes(1);
	});

	it("shows clear microphone permission guidance when OS permission is denied", async () => {
		host.permission = "denied";
		installClient({
			voiceProfiles: async () => ({
				ok: true,
				status: 200,
				data: baseListing(),
			}),
		});

		await mount();
		await press(CONTROL.voiceLockAddMic);
		await press(CONTROL.voiceLockStartRecording);

		const s = snapshot();
		expect(s.alerts).toContainEqual({
			severity: "warning",
			text: t("mobile.settings.voice_lock.err_mic_denied"),
		});
		expect(host.startCalls).toHaveLength(0);
	});
});
