import { describe, expect, it } from "vitest";
import {
	CLOUD_TARGET_TIMING,
	type CloudTargetMachineState,
	canUseCloudNow,
	cloudTargetReducer,
	DEFAULT_CLOUD_TARGET_STATE,
	parsePersistedCloudPrefs,
} from "./cloud-target";

function initial(
	overrides: Partial<CloudTargetMachineState> = {},
): CloudTargetMachineState {
	return { ...DEFAULT_CLOUD_TARGET_STATE, ...overrides };
}

function draftOpened(
	state: CloudTargetMachineState,
	draftKey = "d1",
	at = 0,
	localConnected = false,
	hasUsableComputer = true,
	cloudAvailable = true,
) {
	return cloudTargetReducer(state, {
		type: "draft_opened",
		draftKey,
		at,
		hasUsableComputer,
		localConnected,
		cloudAvailable,
	});
}

describe("cloudTargetReducer — local unreachability proof", () => {
	it("requires 3 consecutive failed /healthz probes spanning >=12 s", () => {
		let s = initial();
		s = cloudTargetReducer(s, {
			type: "health_probe",
			at: 0,
			ok: false,
			transportFailure: true,
		});
		s = cloudTargetReducer(s, {
			type: "health_probe",
			at: 6_000,
			ok: false,
			transportFailure: true,
		});
		expect(s.localUnreachable).toBe(false);
		// 3 probes over only 8 s — still not unreachable.
		s = cloudTargetReducer(s, {
			type: "health_probe",
			at: 8_000,
			ok: false,
			status: 503,
		});
		expect(s.localUnreachable).toBe(false);
		// Fresh streak reaching >=12 s.
		s = initial();
		s = cloudTargetReducer(s, {
			type: "health_probe",
			at: 0,
			ok: false,
			transportFailure: true,
		});
		s = cloudTargetReducer(s, {
			type: "health_probe",
			at: 6_000,
			ok: false,
			transportFailure: true,
		});
		s = cloudTargetReducer(s, {
			type: "health_probe",
			at: 12_000,
			ok: false,
			transportFailure: true,
		});
		expect(s.localUnreachable).toBe(true);
		expect(s.consecutiveFailures).toBe(3);

		// A single healthy /healthz probe clears unreachability.
		s = cloudTargetReducer(s, { type: "health_probe", at: 13_000, ok: true });
		expect(s.localUnreachable).toBe(false);
		expect(s.consecutiveFailures).toBe(0);
		expect(s.localLiveSince).toBe(13_000);
	});

	it("ignores SSE 60 s lease closes and stream lifecycle events completely", () => {
		const s = initial({ consecutiveFailures: 1, failedProbeTimes: [0] });
		const afterLease = cloudTargetReducer(s, {
			type: "stream_lifecycle",
			origin: "local_home_sse",
			at: 60_000,
			reason: "lease_close",
		});
		expect(afterLease).toEqual(s);
		const afterRunnerClose = cloudTargetReducer(s, {
			type: "stream_lifecycle",
			origin: "cloud_route_sse",
			at: 1_200_000,
			reason: "stream_close",
		});
		expect(afterRunnerClose).toEqual(s);
		const afterDisconnect = cloudTargetReducer(s, {
			type: "stream_lifecycle",
			origin: "transport",
			at: 1_000,
			reason: "disconnect",
		});
		expect(afterDisconnect).toEqual(s);
	});

	it("never counts 401 auth or 402 billing refusals as local-down", () => {
		let s = initial();
		for (const status of [401, 402]) {
			s = cloudTargetReducer(s, { type: "http_response", status, at: 1_000 });
			s = cloudTargetReducer(s, {
				type: "health_probe",
				at: 1_000,
				ok: false,
				status,
			});
			s = cloudTargetReducer(s, {
				type: "health_probe",
				at: 13_000,
				ok: false,
				status,
			});
			s = cloudTargetReducer(s, {
				type: "health_probe",
				at: 25_000,
				ok: false,
				status,
			});
		}
		expect(s.localUnreachable).toBe(false);
		expect(s.consecutiveFailures).toBe(0);
	});
});

describe("cloudTargetReducer — Send wait, 2 s Use Now, 8 s cap & policies", () => {
	it("bounds initial wait to 8 s and enables Use Radient Cloud now after 2 s", () => {
		let s = draftOpened(initial({ cloudReady: true }), "d1", 0, false);
		expect(s.draftTarget?.kind).toBe("computer");

		s = cloudTargetReducer(s, {
			type: "send_requested",
			draftKey: "d1",
			at: 1_000,
			computerName: "Mac mini",
			localConnected: false,
			cloudAvailable: true,
		});
		expect(s.fallbackPrompt?.phase).toBe("waiting");
		const startedAt = s.fallbackPrompt?.startedAt ?? 0;

		// Before 2 s: Use Now disabled and reducer refuses the event.
		expect(canUseCloudNow(s.fallbackPrompt, startedAt + 1_999)).toBe(false);
		const early = cloudTargetReducer(s, {
			type: "use_cloud_now",
			at: startedAt + 1_999,
		});
		expect(early.draftTarget?.kind).toBe("computer");

		// After 2 s: Use Now enabled and switches draft to cloud Faster.
		expect(canUseCloudNow(s.fallbackPrompt, startedAt + 2_000)).toBe(true);
		const usedNow = cloudTargetReducer(s, {
			type: "use_cloud_now",
			at: startedAt + 2_000,
		});
		expect(usedNow.draftTarget).toEqual({ kind: "cloud", computeMode: "fast" });
		expect(usedNow.fallbackPrompt?.phase).toBe("fallback_active");

		// Two probes before Send aren't proof yet. The third crosses the
		// required 12s span before the 8s cap, so Faster is now authorized.
		for (const at of [4_000, 9_000])
			s = cloudTargetReducer(s, {
				type: "health_probe",
				at,
				ok: false,
				transportFailure: true,
			});
		s = cloudTargetReducer(s, {
			type: "send_requested",
			draftKey: "d1",
			at: 10_000,
			localConnected: false,
			cloudAvailable: true,
		});
		s = cloudTargetReducer(s, {
			type: "health_probe",
			at: 17_000,
			ok: false,
			transportFailure: true,
		});
		s = cloudTargetReducer(s, { type: "send_tick", at: 17_999 });
		expect(s.fallbackPrompt?.phase).toBe("waiting");
		s = cloudTargetReducer(s, { type: "send_tick", at: 18_000 });
		expect(s.draftTarget).toEqual({ kind: "cloud", computeMode: "fast" });
		expect(s.fallbackPrompt?.phase).toBe("fallback_active");
	});

	it("never auto-falls back into an offline cloud API", () => {
		let s = initial({ cloudReady: false, localUnreachable: true });
		s = draftOpened(s, "d1", 0, false, true, true);
		s = cloudTargetReducer(s, {
			type: "send_requested",
			draftKey: "d1",
			at: 1_000,
			localConnected: false,
			cloudAvailable: true,
		});
		s = cloudTargetReducer(s, { type: "send_tick", at: 20_000 });
		expect(s.draftTarget?.kind).not.toBe("cloud");
		expect(s.fallbackPrompt?.phase).not.toBe("fallback_active");
	});

	it("honours Ask me first and Keep waiting policies", () => {
		// Ask me first: never auto-switches at 8 s; shows ask prompt.
		let ask = initial({
			policy: "ask",
			cloudReady: true,
			localUnreachable: true,
		});
		ask = cloudTargetReducer(ask, {
			type: "send_requested",
			draftKey: "d1",
			at: 0,
			localConnected: false,
			cloudAvailable: true,
		});
		expect(ask.fallbackPrompt?.phase).toBe("asking");
		// Keep waiting from ask: stays on computer target.
		ask = cloudTargetReducer(ask, { type: "keep_waiting_local", at: 500 });
		expect(ask.fallbackPrompt?.phase).toBe("keep_waiting");
		expect(ask.draftTarget?.kind).toBe("computer");
		// Use now from ask: switches to cloud.
		const ask2 = initial({
			policy: "ask",
			cloudReady: true,
			localUnreachable: true,
		});
		const asked = cloudTargetReducer(ask2, {
			type: "send_requested",
			draftKey: "d1",
			at: 0,
			localConnected: false,
			cloudAvailable: true,
		});
		const confirmed = cloudTargetReducer(asked, {
			type: "use_cloud_now",
			at: 100,
		});
		expect(confirmed.draftTarget?.kind).toBe("cloud");

		// Keep waiting policy: never switches at 8 s.
		let wait = initial({
			policy: "wait",
			cloudReady: true,
			localUnreachable: true,
		});
		wait = cloudTargetReducer(wait, {
			type: "send_requested",
			draftKey: "d1",
			at: 0,
			localConnected: false,
			cloudAvailable: true,
		});
		expect(wait.fallbackPrompt?.phase).toBe("keep_waiting");
		const later = cloudTargetReducer(wait, { type: "send_tick", at: 9_000 });
		expect(later.draftTarget?.kind).not.toBe("cloud");
	});

	it("policy_auto default is Automatic", () => {
		expect(DEFAULT_CLOUD_TARGET_STATE.policy).toBe("auto");
		expect(DEFAULT_CLOUD_TARGET_STATE.computeDefault).toBe("fast");
		expect(CLOUD_TARGET_TIMING.sendWaitMaxMs).toBe(8_000);
		expect(CLOUD_TARGET_TIMING.useNowEnabledAfterMs).toBe(2_000);
	});
});

describe("cloudTargetReducer — draft undo, anti-flap hysteresis & zero-device", () => {
	it("switches an UNSENT draft back to local with Switch to {computer} without touching route", () => {
		const routeRef = {
			kind: "custom" as const,
			baseUrl: "http://127.0.0.1:4097",
			model: "custom" as never,
		};
		void routeRef;
		let s = initial({
			preferredNewChatTarget: { kind: "computer", route: null },
			draftTarget: { kind: "cloud", computeMode: "fast" },
			fallbackPrompt: {
				computerName: "Mac mini",
				draftKey: "d1",
				phase: "fallback_active",
				startedAt: 0,
				autoAtDeadline: false,
				fallbackComputeMode: "fast",
			},
		});
		s = cloudTargetReducer(s, { type: "switch_draft_to_local", at: 5_000 });
		expect(s.draftTarget).toEqual({ kind: "computer", route: null });
		expect(s.fallbackPrompt).toBeNull();
	});

	it("returns new drafts to local only after local stays live continuously for 60 s", () => {
		// Simulate fallback at t=10_000.
		let s = initial({
			policy: "auto",
			cloudReady: true,
			localUnreachable: true,
		});
		s = cloudTargetReducer(s, {
			type: "send_requested",
			draftKey: "d1",
			at: 10_000,
			localConnected: false,
			cloudAvailable: true,
		});
		expect(s.lastFallbackAt).not.toBeNull();

		// Local comes back at t=20_000 (healthy probe).
		s = cloudTargetReducer(s, { type: "health_probe", at: 20_000, ok: true });
		expect(s.localLiveSince).toBe(20_000);

		// A new draft at t=79_999 (<60 s continuous local health) stays on cloud.
		const earlyDraft = draftOpened(s, "d2", 79_999, true, true, true);
		expect(earlyDraft.draftTarget?.kind).toBe("cloud");
		// And the already-open fallback draft is never auto-switched either:
		expect(s.draftTarget?.kind).toBe("cloud");

		// At t=80_000 (>=60 s continuous live + localConnected), new draft defaults local.
		const stableDraft = draftOpened(s, "d3", 80_000, true, true, true);
		expect(stableDraft.draftTarget?.kind).toBe("computer");
		expect(stableDraft.lastFallbackAt).toBeNull();

		// Flap resets the 60 s clock: a failed probe clears localLiveSince.
		const flapped = cloudTargetReducer(s, {
			type: "health_probe",
			at: 50_000,
			ok: false,
			transportFailure: true,
		});
		expect(flapped.localLiveSince).toBeNull();
	});

	it("reconciles a proven outage without overriding explicit choices or Ask/wait", () => {
		const offline = initial({ cloudReady: true, localUnreachable: true });
		const draft = draftOpened(offline);
		expect(draft.draftTarget).toEqual({ kind: "cloud", computeMode: "fast" });
		expect(draft.fallbackPrompt).toBeNull();
		for (const policy of ["ask", "wait"] as const) {
			expect(draftOpened({ ...offline, policy }).draftTarget?.kind).toBe(
				"computer",
			);
		}
		const undo = cloudTargetReducer(draft, {
			type: "switch_draft_to_local",
			at: 1,
		});
		expect(draftOpened(undo).draftTarget?.kind).toBe("computer");
		const retry = cloudTargetReducer(undo, {
			type: "send_requested",
			draftKey: "d1",
			localConnected: false,
			cloudAvailable: true,
			at: 2,
		});
		expect(retry.fallbackPrompt?.phase).toBe("keep_waiting");
		expect(retry.draftTarget?.kind).toBe("computer");
		const pick = cloudTargetReducer(draft, {
			type: "preferred_target_selected",
			at: 2,
			target: { kind: "cloud", computeMode: "cheap" },
		});
		expect(draftOpened(pick, "d2", 3, false, false, true).draftTarget).toEqual({
			kind: "cloud",
			computeMode: "cheap",
		});
		expect(
			draftOpened(cloudTargetReducer(offline, { type: "route_changed" }))
				.draftTarget?.kind,
		).toBe("computer");
	});

	it("defaults zero-device Home straight to Radient Cloud Faster when cloudAvailable", () => {
		const s = draftOpened(initial(), "z1", 0, false, false, true);
		expect(s.draftTarget).toEqual({ kind: "cloud", computeMode: "fast" });

		// A user WITH paired computers keeps local default (not forced to cloud on sign-in).
		const paired = draftOpened(initial(), "p1", 0, false, true, true);
		expect(paired.draftTarget?.kind).toBe("computer");
	});

	it("live_conversation_started clears per-draft fallback state so later chats do not inherit undo", () => {
		let s = initial({
			draftTarget: { kind: "cloud", computeMode: "fast" },
			fallbackPrompt: {
				computerName: "Mac",
				draftKey: "d1",
				phase: "fallback_active",
				startedAt: 0,
				autoAtDeadline: false,
				fallbackComputeMode: "fast",
			},
		});
		s = cloudTargetReducer(s, {
			type: "live_conversation_started",
			target: { kind: "cloud", computeMode: "fast" },
			at: 1_000,
		});
		expect(s.draftTarget).toBeNull();
		expect(s.fallbackPrompt).toBeNull();
		// The created conversation is NOT stored on machine state at all — never auto-switched.
		expect("activeConversation" in s).toBe(false);
	});

	it("parses persisted preferences safely with validated allowlists", () => {
		const prefs = parsePersistedCloudPrefs({
			"cloud.preferredNewChatTarget": JSON.stringify({
				kind: "cloud",
				computeMode: "cheap",
			}),
			"cloud.computeDefault": "cheap",
			"cloud.fallbackPolicy": "ask",
			"cloud.idleTimeoutSeconds": "600",
			"cloud.spotFallback": "1",
		});
		expect(prefs).toMatchObject({
			preferredTargetKind: "cloud",
			preferredComputeMode: "cheap",
			computeDefault: "cheap",
			policy: "ask",
			idleTimeoutSeconds: 600,
			spotFallback: true,
		});
		// Invalid values fall back to defaults (never crash or store invalid policy).
		const bad = parsePersistedCloudPrefs({
			"cloud.fallbackPolicy": "sometimes",
			"cloud.idleTimeoutSeconds": "1234",
			"cloud.computeDefault": "turbo",
		});
		expect(bad.policy).toBe("auto");
		expect(bad.idleTimeoutSeconds).toBe(1800);
		expect(bad.computeDefault).toBe("fast");
	});
});
