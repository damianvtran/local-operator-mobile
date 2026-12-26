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
		target_device_id: null,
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
			getLocalDeviceIds: () => new Set(["dev1"]),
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
			getLocalDeviceIds: () => new Set(["d"]),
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
