import { describe, expect, it, vi } from "vitest";
import { RelayError } from "@/relay/errors";
import { createLocationCaptureController } from "../capture-controller";
import { normalizeLocationPrompt } from "../location-store";
import type {
	ForegroundPermissionSnapshot,
	LocationFix,
	LocationSensorAdapter,
} from "../types";

const FIX: LocationFix = {
	lat: 43.653225,
	lng: -79.383186,
	accuracyM: 12.3,
	recordedAtMs: 1798000000123,
	source: "ios_corelocation",
	osReducedAccuracy: false,
};

function perm(
	overrides: Partial<ForegroundPermissionSnapshot> = {},
): ForegroundPermissionSnapshot {
	return {
		granted: true,
		status: "granted",
		canAskAgain: true,
		osReducedAccuracy: false,
		...overrides,
	};
}

function prompt(overrides: Record<string, unknown> = {}) {
	const raw = {
		version: 1,
		request_id: "req-1",
		nonce: "a1".repeat(32),
		session_id: "sess-1",
		kind: "fix",
		target_device_id: "install-phone-1",
		target_surface: "mobile",
		precision: "balanced",
		max_age_s: 45,
		created_at: 1798000000,
		expires_at: 1798000900,
		...overrides,
	};
	const n = normalizeLocationPrompt(raw);
	if (n === null) throw new Error("expected valid prompt in test");
	return n;
}

function harness(opts?: {
	perm?: ForegroundPermissionSnapshot | null;
	afterRequest?: ForegroundPermissionSnapshot | null;
	localIds?: string[];
	appActive?: boolean;
	nowMs?: number;
	captureImpl?: () => Promise<LocationFix>;
}) {
	let active = opts?.appActive ?? true;
	let clock = opts?.nowMs ?? 1798000000_000;
	const sensor: LocationSensorAdapter = {
		isAvailable: vi.fn(async () => true),
		checkForegroundPermission: vi.fn(async () =>
			opts?.perm === undefined ? perm() : opts.perm,
		),
		requestForegroundPermission: vi.fn(async () =>
			opts?.afterRequest === undefined ? perm() : opts.afterRequest,
		),
		captureOnce: vi.fn(opts?.captureImpl ?? (async () => FIX)),
		openSystemSettings: vi.fn(async () => {}),
	};
	const submitProvide = vi.fn(async (..._args: unknown[]) => ({ ok: true }));
	const sendCancel = vi.fn(async (..._args: unknown[]) => ({}));
	const statuses: string[] = [];
	const controller = createLocationCaptureController({
		sensor,
		isAppActive: () => active,
		getLocalDeviceIds: () => new Set(opts?.localIds ?? ["install-phone-1"]),
		submitProvide,
		sendCancel,
		onStatus: (s) => statuses.push(s.kind),
		now: () => clock,
	});
	return {
		controller,
		sensor,
		submitProvide,
		sendCancel,
		statuses,
		setActive: (next: boolean) => {
			active = next;
			controller.setAppActive(next);
		},
		setClock: (ms: number) => {
			clock = ms;
		},
	};
}

const flush = async () => {
	await new Promise((resolve) => setTimeout(resolve, 10));
};

describe("capture-controller permission & dedup invariants", () => {
	it("already-granted OS permission skips OS prompt and captures + submits once", async () => {
		const h = harness();
		h.controller.updatePrompt(prompt());
		h.controller.updatePrompt(prompt());
		await flush();
		expect(h.sensor.requestForegroundPermission).toHaveBeenCalledTimes(0);
		expect(h.sensor.captureOnce).toHaveBeenCalledTimes(1);
		expect(h.submitProvide).toHaveBeenCalledTimes(1);
		expect(h.submitProvide.mock.calls[0]?.[0]).toMatchObject({
			requestId: "req-1",
			nonce: "a1".repeat(32),
		});
	});

	it("undetermined OS permission asks at most once per request_id even over re-renders", async () => {
		let grant = false;
		const sensor: LocationSensorAdapter = {
			isAvailable: async () => true,
			checkForegroundPermission: vi.fn(async () =>
				perm({ granted: grant, status: grant ? "granted" : "undetermined" }),
			),
			requestForegroundPermission: vi.fn(async () => {
				grant = true;
				return perm();
			}),
			captureOnce: vi.fn(async () => FIX),
			openSystemSettings: async () => {},
		};
		const submitProvide = vi.fn(async () => ({}));
		const controller = createLocationCaptureController({
			sensor,
			isAppActive: () => true,
			getLocalDeviceIds: () => new Set(["install-phone-1"]),
			submitProvide,
			sendCancel: vi.fn(),
			onStatus: () => {},
			now: () => 1798000000_000,
		});
		for (let i = 0; i < 3; i++) controller.updatePrompt(prompt());
		await flush();
		expect(sensor.requestForegroundPermission).toHaveBeenCalledTimes(1);
		expect(sensor.captureOnce).toHaveBeenCalledTimes(1);
		expect(submitProvide).toHaveBeenCalledTimes(1);
	});

	it("canAskAgain:false NEVER calls OS request and sends one os_denied cancel", async () => {
		const h = harness({
			perm: perm({ granted: false, status: "denied", canAskAgain: false }),
		});
		h.controller.updatePrompt(prompt());
		h.controller.updatePrompt(prompt());
		await flush();
		expect(h.sensor.requestForegroundPermission).toHaveBeenCalledTimes(0);
		expect(h.sensor.captureOnce).not.toHaveBeenCalled();
		expect(h.sendCancel).toHaveBeenCalledTimes(1);
		expect(h.sendCancel.mock.calls[0]?.[0]).toMatchObject({
			requestId: "req-1",
			reason: "os_denied",
			detail: "os_settings_required",
		});
		expect(h.statuses).toContain("os_denied");
	});

	it("propagates os_reduced_accuracy in submitted fix", async () => {
		const h = harness({ perm: perm({ osReducedAccuracy: true }) });
		h.controller.updatePrompt(prompt({ precision: "precise" }));
		await flush();
		expect(h.submitProvide).toHaveBeenCalledTimes(1);
		const firstCall = h.submitProvide.mock.calls[0];
		expect(firstCall).toBeDefined();
		const callArgs = firstCall as unknown[];
		const fix = (callArgs[0] as { fix: LocationFix }).fix;
		expect(fix.osReducedAccuracy).toBe(true);
	});
});

describe("capture-controller target, AppState and reconciliation", () => {
	it("ignores target_surface web and mismatched target_device_id", async () => {
		const web = harness();
		web.controller.updatePrompt(prompt({ target_surface: "web" }));
		await flush();
		expect(web.sensor.captureOnce).not.toHaveBeenCalled();
		expect(web.submitProvide).not.toHaveBeenCalled();

		const other = harness({ localIds: ["mine"] });
		other.controller.updatePrompt(
			prompt({ target_device_id: "someone-elses-phone" }),
		);
		await flush();
		expect(other.sensor.captureOnce).not.toHaveBeenCalled();

		const mine = harness({ localIds: ["my-install-id"] });
		mine.controller.updatePrompt(prompt({ target_device_id: "my-install-id" }));
		await flush();
		expect(mine.submitProvide).toHaveBeenCalledTimes(1);
	});

	it("defers while backgrounded, captures on active before expiry, skips when expired", async () => {
		const h = harness({ appActive: false, nowMs: 1798000000_000 });
		h.controller.updatePrompt(prompt());
		await flush();
		expect(h.sensor.captureOnce).not.toHaveBeenCalled();
		expect(h.statuses).toContain("backgrounded");

		h.setActive(true);
		await flush();
		expect(h.sensor.captureOnce).toHaveBeenCalledTimes(1);
		expect(h.submitProvide).toHaveBeenCalledTimes(1);

		// Second prompt expired while backgrounded → never captures on resume.
		const h2 = harness({ appActive: false, nowMs: 1798000000_000 });
		h2.controller.updatePrompt(
			prompt({ request_id: "req-2", expires_at_ms: 1798000000_000 + 5000 }),
		);
		h2.setClock(1798000000_000 + 6000);
		h2.setActive(true);
		await flush();
		expect(h2.sensor.captureOnce).not.toHaveBeenCalled();
		expect(h2.submitProvide).not.toHaveBeenCalled();
	});

	it("server clearing location_prompt mid-GPS prevents late submitLocationProvide", async () => {
		let releaseGps: ((fix: LocationFix) => void) | null = null;
		const gate = new Promise<LocationFix>((resolve) => {
			releaseGps = resolve;
		});
		const h = harness({ captureImpl: () => gate });
		h.controller.updatePrompt(prompt());
		await flush();
		expect(h.sensor.captureOnce).toHaveBeenCalledTimes(1);

		// Server clears prompt (settled elsewhere) while GPS still in flight.
		h.controller.updatePrompt(null);
		expect(h.controller.status().kind).toBe("idle");
		(releaseGps as unknown as (fix: LocationFix) => void)(FIX);
		await flush();
		expect(h.submitProvide).not.toHaveBeenCalled();
	});

	it("kind:'consent' prompt shows consent_wait without touching OS permission", async () => {
		const h = harness();
		h.controller.updatePrompt(prompt({ kind: "consent" }));
		await flush();
		expect(h.sensor.checkForegroundPermission).not.toHaveBeenCalled();
		expect(h.sensor.captureOnce).not.toHaveBeenCalled();
		expect(h.statuses).toContain("consent_wait");
	});

	it("user Cancel sends location_cancel cancelled and suppresses in-flight submit", async () => {
		let releaseGps: ((fix: LocationFix) => void) | null = null;
		const h = harness({
			captureImpl: () =>
				new Promise<LocationFix>((r) => {
					releaseGps = r;
				}),
		});
		h.controller.updatePrompt(prompt());
		await flush();
		await h.controller.cancelByUser();
		(releaseGps as unknown as (fix: LocationFix) => void)(FIX);
		await flush();
		expect(h.sendCancel).toHaveBeenCalledWith(
			expect.objectContaining({ requestId: "req-1", reason: "cancelled" }),
		);
		expect(h.submitProvide).not.toHaveBeenCalled();
	});

	it("submit failure with operator_authority_required surfaces authority_required", async () => {
		const submitProvide = vi.fn(async () => {
			throw new RelayError("rejected", "authority required", {
				status: 422,
				code: "operator_authority_required",
			});
		});
		const sensor: LocationSensorAdapter = {
			isAvailable: async () => true,
			checkForegroundPermission: async () => perm(),
			requestForegroundPermission: async () => perm(),
			captureOnce: async () => FIX,
			openSystemSettings: async () => {},
		};
		const statuses: string[] = [];
		const c = createLocationCaptureController({
			sensor,
			isAppActive: () => true,
			getLocalDeviceIds: () => new Set(["install-phone-1"]),
			submitProvide,
			sendCancel: vi.fn(),
			onStatus: (s) => statuses.push(s.kind),
			now: () => 1798000000_000,
		});
		c.updatePrompt(prompt());
		await flush();
		expect(statuses.at(-1)).toBe("authority_required");
	});
});

describe("capture-controller fail-closed S-3, M2 broker settle and D2 outcomes", () => {
	it("S-3: fails closed on null/unknown kind, null target_surface, null target_device_id or bad nonce", async () => {
		for (const bad of [
			{ kind: null },
			{ kind: "unknown" },
			{ kind: "consent_required" },
			{ target_surface: null },
			{ target_device_id: null },
			{ nonce: "" },
			{ nonce: "xyz" },
			{ nonce: "A1".repeat(32) },
			{ nonce: "ab".repeat(32).slice(0, 62) },
		]) {
			const h = harness();
			h.controller.updatePrompt(prompt(bad));
			await flush();
			expect(
				h.sensor.checkForegroundPermission,
				JSON.stringify(bad),
			).not.toHaveBeenCalled();
			expect(h.sensor.requestForegroundPermission).not.toHaveBeenCalled();
			expect(h.sensor.captureOnce).not.toHaveBeenCalled();
			expect(h.submitProvide).not.toHaveBeenCalled();
			expect(h.sendCancel).not.toHaveBeenCalled();
		}
	});

	it("S-3: malformed prompt never cancels an existing in-flight capture for another request", async () => {
		let releaseGps: ((fix: LocationFix) => void) | null = null;
		const h = harness({
			captureImpl: () =>
				new Promise<LocationFix>((r) => {
					releaseGps = r;
				}),
		});
		h.controller.updatePrompt(prompt());
		await flush();
		h.controller.updatePrompt(
			prompt({ request_id: "req-foreign", target_device_id: "other-phone" }),
		);
		(releaseGps as unknown as (fix: LocationFix) => void)(FIX);
		await flush();
		expect(h.submitProvide).toHaveBeenCalledTimes(1);
		expect(h.sendCancel).not.toHaveBeenCalled();
	});

	it("M2: pre-prompt stale local fix is dropped and cancelled (never POSTed to broker)", async () => {
		const h = harness({
			captureImpl: async () => ({
				...FIX,
				recordedAtMs: 1798000000_000 - 5_000,
			}),
		});
		h.controller.updatePrompt(prompt());
		await flush();
		expect(h.submitProvide).not.toHaveBeenCalled();
		expect(h.sendCancel).toHaveBeenCalledTimes(1);
		expect(h.sendCancel.mock.calls[0]?.[0]).toMatchObject({
			requestId: "req-1",
			reason: "fix_failed",
		});
		expect(h.statuses.at(-1)).toBe("capture_failed");
	});

	it("M2: sensor capture timeout/failure cancels broker promptly and shows capture_failed without Retry", async () => {
		const h = harness({
			captureImpl: async () => {
				throw new Error("timeout");
			},
		});
		h.controller.updatePrompt(prompt());
		await flush();
		expect(h.submitProvide).not.toHaveBeenCalled();
		expect(h.sendCancel).toHaveBeenCalledTimes(1);
		expect(h.sendCancel.mock.calls[0]?.[0]).toMatchObject({
			reason: "fix_failed",
		});
		expect(h.controller.status().kind).toBe("capture_failed");
	});

	it("M2: terminal HTTP 409 submit failure cancels broker and never emits retryable error", async () => {
		const submitProvide = vi.fn(async () => {
			throw new RelayError("rejected", "stale_fix", {
				status: 409,
				code: "stale_fix",
			});
		});
		const sendCancel = vi.fn(async () => ({}));
		const h = harness();
		const controller = createLocationCaptureController({
			sensor: h.sensor,
			isAppActive: () => true,
			getLocalDeviceIds: () => new Set(["install-phone-1"]),
			submitProvide,
			sendCancel,
			onStatus: (s) => {
				h.statuses.push(s.kind);
			},
			now: () => 1798000000_000,
		});
		controller.updatePrompt(prompt());
		await flush();
		expect(submitProvide).toHaveBeenCalledTimes(1);
		expect(sendCancel).toHaveBeenCalledTimes(1);
		expect(
			(sendCancel.mock.calls as unknown as Array<[unknown]>)[0]?.[0],
		).toMatchObject({ reason: "fix_failed" });
		expect(controller.status().kind).toBe("capture_failed");
	});

	it("D2: network submit error offers retry only while prompt is still live and unexpired", async () => {
		let live = true;
		let fail = true;
		const submitProvide = vi.fn(async () => {
			if (fail) throw new Error("network timeout");
			return { ok: true };
		});
		const sendCancel = vi.fn(async () => ({}));
		const h = harness();
		const controller = createLocationCaptureController({
			sensor: h.sensor,
			isAppActive: () => true,
			getLocalDeviceIds: () => new Set(["install-phone-1"]),
			submitProvide,
			sendCancel,
			isPromptLive: () => live,
			onStatus: (s) => {
				h.statuses.push(s.kind);
			},
			now: () => 1798000000_000,
		});
		controller.updatePrompt(prompt());
		await flush();
		expect(controller.status().kind).toBe("error");
		expect(sendCancel).not.toHaveBeenCalled();
		fail = false;
		controller.resumeOrRetry();
		await flush();
		expect(submitProvide).toHaveBeenCalledTimes(2);
		live = false;
		controller.updatePrompt(null);
		expect(controller.status().kind).toBe("idle");
	});

	it("D2: resumeOrRetry on error clears status instead of re-posting when prompt already cleared", async () => {
		const submitProvide = vi.fn(async () => {
			throw new Error("network timeout");
		});
		const h = harness();
		const controller = createLocationCaptureController({
			sensor: h.sensor,
			isAppActive: () => true,
			getLocalDeviceIds: () => new Set(["install-phone-1"]),
			submitProvide,
			sendCancel: vi.fn(async () => ({})),
			isPromptLive: () => false,
			onStatus: () => {},
			now: () => 1798000000_000,
		});
		controller.updatePrompt(prompt());
		await flush();
		expect(controller.status().kind).toBe("error");
		controller.resumeOrRetry();
		await flush();
		expect(submitProvide).toHaveBeenCalledTimes(1);
		expect(controller.status().kind).toBe("idle");
	});
});
