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
import { CONTROL, REGION, SURFACE } from "@/ui/a11y";
import type { VoiceProfile, VoiceProfilesResponse } from "./voice-lock-model";

const host = vi.hoisted(() => ({
	conn: { phase: "live", route: { mode: "direct" } as object | null },
	stream: "live",
	list: { capabilities: { voice_profiles: 1 } as Record<string, unknown> },
	client: null as unknown,
	canRecord: true,
	permission: "granted" as
		| "granted"
		| "denied"
		| "undetermined"
		| "unsupported",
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
	sheetClose: null as (() => void) | null,
}));

vi.mock("react-native", () => ({
	Platform: { OS: "ios" },
	View: ({ children, testID }: { children?: ReactNode; testID?: string }) => (
		<>
			{testID ? `⟦id:${testID}⟧` : null}
			{children}
		</>
	),
	Text: ({ children, testID }: { children?: ReactNode; testID?: string }) => (
		<>
			{testID ? `⟦id:${testID}⟧` : null}
			{children}
		</>
	),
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
	requestMicPermission: async () => host.permission,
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
	}) => {
		if (props.testID && props.onPress && !props.disabled) {
			host.handlers[props.testID] = props.onPress;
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
	}: {
		visible: boolean;
		title: string;
		children?: ReactNode;
		footer?: ReactNode;
		testID?: string;
		onClose: () => void;
	}) => {
		if (!visible) return null;
		host.sheetClose = onClose;
		return (
			<>
				{testID ? `⟦id:${testID}⟧` : null}
				{title}
				{children}
				{footer}
			</>
		);
	},
}));

const { VoiceLockSection } = await import("./voice-lock-section");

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
		await Promise.resolve();
		await Promise.resolve();
	});
};

let dom: DomShim;
let root: ReturnType<typeof createRoot>;

async function mount() {
	host.handlers = {};
	host.sheetClose = null;
	await act(async () => root.render(<VoiceLockSection />));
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
	host.permission = "granted";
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
			403,
			"personal_auth_required",
			"mobile.settings.voice_lock.err_personal_auth",
		],
		[
			503,
			"isolation_unavailable",
			"mobile.settings.voice_lock.err_unavailable",
		],
	] as const)(
		"shows actionable inline coaching on HTTP %i (%s) and still discards the local recording",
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
			/* Sheet stays open for immediate retry with inline coaching. */
			expect(s.ids).toContain(SURFACE.voiceLockSheet);
			expect(s.ids).toContain(SURFACE.voiceLockSheetError);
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
