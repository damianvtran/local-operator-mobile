import { describe, expect, it } from "vitest";
import { homeCloudSendGates } from "./home-cloud-gates";

describe("homeCloudSendGates canonical matrix (RFC §7.3 item 4, L448–L450)", () => {
	const base = {
		cloudTargetIsCloud: false,
		cloudAvailable: false,
		connected: true,
		offline: false,
		refusalKind: null,
		imageCount: 0,
	};

	it("local connected default enables Send and suppresses neither local recovery nor images", () => {
		const g = homeCloudSendGates(base);
		expect(g).toEqual({
			cloudTargetReadyLocal: false,
			localFallbackAtSend: false,
			authBlocked: false,
			imagesAllowedForTarget: true,
			canCloudStart: false,
		});
	});

	it("cloudTargetReadyLocal requires BOTH cloudTargetIsCloud and cloudAvailable", () => {
		expect(
			homeCloudSendGates({
				...base,
				cloudTargetIsCloud: true,
				cloudAvailable: true,
				connected: false,
			}).cloudTargetReadyLocal,
		).toBe(true);
		expect(
			homeCloudSendGates({
				...base,
				cloudTargetIsCloud: true,
				cloudAvailable: false,
				connected: false,
			}).cloudTargetReadyLocal,
		).toBe(false);
		expect(
			homeCloudSendGates({
				...base,
				cloudTargetIsCloud: false,
				cloudAvailable: true,
				connected: false,
			}).cloudTargetReadyLocal,
		).toBe(false);
	});

	it("localFallbackAtSend requires !cloudTargetIsCloud, !connected, !offline, refusalKind === null and cloudAvailable", () => {
		const ready = { ...base, connected: false, cloudAvailable: true };
		expect(homeCloudSendGates(ready).localFallbackAtSend).toBe(true);
		// refusals block fallback at send (authBlocked separate, non-auth refusal blocks localFallbackAtSend).
		expect(
			homeCloudSendGates({ ...ready, refusalKind: "sign-in" })
				.localFallbackAtSend,
		).toBe(false);
		expect(
			homeCloudSendGates({ ...ready, refusalKind: "account-mismatch" })
				.localFallbackAtSend,
		).toBe(false);
		expect(
			homeCloudSendGates({ ...ready, refusalKind: "rate-limited" })
				.localFallbackAtSend,
		).toBe(false);
		// connected local → no fallback needed.
		expect(
			homeCloudSendGates({ ...ready, connected: true }).localFallbackAtSend,
		).toBe(false);
		// offline device → never canCloudStart.
		expect(
			homeCloudSendGates({ ...ready, offline: true }).localFallbackAtSend,
		).toBe(false);
		expect(homeCloudSendGates({ ...ready, offline: true }).canCloudStart).toBe(
			false,
		);
	});

	it("canCloudStart is blocked on authBlocked, offline and disallowed images", () => {
		const cloudDraft = {
			...base,
			cloudTargetIsCloud: true,
			cloudAvailable: true,
			connected: false,
		};
		expect(homeCloudSendGates(cloudDraft).canCloudStart).toBe(true);
		expect(
			homeCloudSendGates({ ...cloudDraft, refusalKind: "sign-in" })
				.canCloudStart,
		).toBe(false);
		expect(
			homeCloudSendGates({ ...cloudDraft, refusalKind: "account-mismatch" })
				.canCloudStart,
		).toBe(false);
		// A non-auth refusal does NOT set authBlocked but blocks localFallbackAtSend; cloudTargetReadyLocal still true if cloudAvailable.
		expect(
			homeCloudSendGates({ ...cloudDraft, refusalKind: "rate-limited" })
				.authBlocked,
		).toBe(false);
		expect(
			homeCloudSendGates({ ...cloudDraft, refusalKind: "rate-limited" })
				.canCloudStart,
		).toBe(true);

		// Images on v1 cloud target (or local fallback at send): imagesAllowedForTarget false and canCloudStart false.
		const withImage = homeCloudSendGates({ ...cloudDraft, imageCount: 1 });
		expect(withImage.imagesAllowedForTarget).toBe(false);
		expect(withImage.canCloudStart).toBe(false);
		const fallbackImage = homeCloudSendGates({
			...base,
			connected: false,
			cloudAvailable: true,
			imageCount: 1,
		});
		expect(fallbackImage.localFallbackAtSend).toBe(true);
		expect(fallbackImage.imagesAllowedForTarget).toBe(false);
		expect(fallbackImage.canCloudStart).toBe(false);
		// Images on a connected local target are fine.
		expect(
			homeCloudSendGates({ ...base, imageCount: 2 }).imagesAllowedForTarget,
		).toBe(true);
	});
});
