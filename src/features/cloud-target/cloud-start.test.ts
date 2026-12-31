import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { create } from "zustand";
import {
	resolveUnsentHomeSend,
	startCloudSessionFromPrompt,
} from "./cloud-start";
import {
	type CloudTargetEvent,
	cloudTargetReducer,
	DEFAULT_CLOUD_TARGET_STATE,
	cloudTargetReducer as reducer,
} from "./cloud-target";

void cloudTargetReducer;

function makeStore(initialOverrides = {}) {
	return create<{
		machine: typeof DEFAULT_CLOUD_TARGET_STATE;
		dispatch: (e: CloudTargetEvent) => void;
	}>((set) => ({
		machine: { ...DEFAULT_CLOUD_TARGET_STATE, ...initialOverrides },
		dispatch: (event) => set((s) => ({ machine: reducer(s.machine, event) })),
	}));
}

describe("startCloudSessionFromPrompt", () => {
	it("sends Idempotency-Key client_request_id UUID, explicit compute_mode and prompt", async () => {
		const createSession = vi.fn().mockResolvedValue({
			session_id: "cs_123",
			status: "provisioning",
			compute_mode: "fast",
		});
		const res = await startCloudSessionFromPrompt({
			client: { createSession },
			text: "Build a hello world app",
			computeMode: "fast",
			idleTimeoutSeconds: 1800,
		});
		expect(res).toEqual({
			sessionId: "cs_123",
			status: "provisioning",
			computeMode: "fast",
		});
		expect(createSession).toHaveBeenCalledTimes(1);
		const body = createSession.mock.calls[0]?.[0];
		expect(body).toMatchObject({
			prompt: "Build a hello world app",
			compute_mode: "fast",
			idle_timeout_seconds: 1800,
		});
		expect(typeof body.client_request_id).toBe("string");
		expect(body.client_request_id).toMatch(
			/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
		);
	});

	it("passes explicit cheap compute_mode and model when requested", async () => {
		const createSession = vi.fn().mockResolvedValue({
			session_id: "cs_2",
			status: "provisioning",
			compute_mode: "cheap",
		});
		await startCloudSessionFromPrompt({
			client: { createSession },
			text: "Summarize this repo",
			computeMode: "cheap",
			idleTimeoutSeconds: 600,
			model: "anthropic/claude-sonnet-4",
		});
		expect(createSession.mock.calls[0]?.[0]).toMatchObject({
			compute_mode: "cheap",
			model: "anthropic/claude-sonnet-4",
			idle_timeout_seconds: 600,
		});
	});
});

describe("resolveUnsentHomeSend", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(10_000);
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it("sends locally when local is connected and draft targets computer", async () => {
		const store = makeStore({ draftTarget: { kind: "computer", route: null } });
		const decision = await resolveUnsentHomeSend({
			draftKey: "d1",
			computerName: "Mac",
			localConnected: true,
			cloudAvailable: true,
			store,
		});
		expect(decision).toEqual({ kind: "local" });
	});

	it("auto-switches to cloud Faster at 8 s cap and never dispatches local", async () => {
		const store = makeStore({
			cloudReady: true,
			policy: "auto",
			localUnreachable: true,
			preferredNewChatTarget: { kind: "computer", route: null },
			draftTarget: { kind: "computer", route: null },
		});
		const promise = resolveUnsentHomeSend({
			draftKey: "d1",
			computerName: "Mac",
			localConnected: false,
			cloudAvailable: true,
			store,
		});
		// Already unreachable + auto + cloudReady: reducer switches immediately on send_requested.
		const decision = await promise;
		expect(decision).toEqual({ kind: "cloud", computeMode: "fast" });
		expect(store.getState().machine.draftTarget?.kind).toBe("cloud");
	});

	it.each([0, 1, 3])(
		"at the deadline needs sustained health evidence, not elapsed time (%i failures)",
		async (failures) => {
			const store = makeStore({
				cloudReady: true,
				policy: "auto",
				localUnreachable: false,
				preferredNewChatTarget: { kind: "computer", route: null },
				draftTarget: { kind: "computer", route: null },
			});
			const fail = (at: number) =>
				store.getState().dispatch({
					type: "health_probe",
					ok: false,
					transportFailure: true,
					at,
				});
			if (failures === 3) {
				fail(4_000);
				fail(9_000);
			}
			let resolved: unknown = null;
			const promise = resolveUnsentHomeSend({
				draftKey: "d1",
				computerName: "Mac",
				localConnected: false,
				cloudAvailable: true,
				store,
			}).then((d) => {
				resolved = d;
				return d;
			});

			await vi.advanceTimersByTimeAsync(7_900);
			expect(resolved).toBeNull();

			if (failures > 0) fail(17_900);
			// Drive machine tick at the 8 s cap (as the React timer driver does).
			vi.setSystemTime(18_000);
			store.getState().dispatch({ type: "send_tick", at: 18_000 });
			await vi.advanceTimersByTimeAsync(10);
			const decision = await promise;
			expect(decision).toEqual(
				failures === 3
					? { kind: "cloud", computeMode: "fast" }
					: { kind: "ask" },
			);
		},
	);

	it("resolves cloud immediately when Use Radient Cloud now is pressed after 2 s", async () => {
		const store = makeStore({
			cloudReady: true,
			policy: "auto",
			preferredNewChatTarget: { kind: "computer", route: null },
			draftTarget: { kind: "computer", route: null },
		});
		const promise = resolveUnsentHomeSend({
			draftKey: "d1",
			computerName: "Mac",
			localConnected: false,
			cloudAvailable: true,
			store,
		});
		// Tap before 2 s has no effect.
		vi.setSystemTime(11_000);
		store.getState().dispatch({ type: "use_cloud_now", at: 11_000 });
		expect(store.getState().machine.fallbackPrompt?.phase).toBe("waiting");

		// Tap after 2 s resolves cloud.
		vi.setSystemTime(12_500);
		store.getState().dispatch({ type: "use_cloud_now", at: 12_500 });
		const decision = await promise;
		expect(decision).toEqual({ kind: "cloud", computeMode: "fast" });
	});

	it("resolves keep_waiting on Keep waiting and NEVER sends to unreachable local", async () => {
		const store = makeStore({
			cloudReady: true,
			policy: "auto",
			preferredNewChatTarget: { kind: "computer", route: null },
			draftTarget: { kind: "computer", route: null },
		});
		const promise = resolveUnsentHomeSend({
			draftKey: "d1",
			computerName: "Mac",
			localConnected: false,
			cloudAvailable: true,
			store,
		});
		vi.setSystemTime(12_500);
		store.getState().dispatch({ type: "keep_waiting_local", at: 12_500 });
		const decision = await promise;
		expect(decision).toEqual({ kind: "keep_waiting" });
		expect(store.getState().machine.draftTarget?.kind).toBe("computer");
	});

	it("resolves ask under Ask me first policy without auto-switching", async () => {
		const store = makeStore({
			cloudReady: true,
			policy: "ask",
			localUnreachable: true,
			preferredNewChatTarget: { kind: "computer", route: null },
			draftTarget: { kind: "computer", route: null },
		});
		const decision = await resolveUnsentHomeSend({
			draftKey: "d1",
			computerName: "Mac",
			localConnected: false,
			cloudAvailable: true,
			store,
		});
		expect(decision).toEqual({ kind: "ask" });
		expect(store.getState().machine.draftTarget?.kind).toBe("computer");
	});
});
