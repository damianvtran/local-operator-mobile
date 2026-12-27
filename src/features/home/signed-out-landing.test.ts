import { describe, expect, it } from "vitest";
import {
	type SignedOutLandingInput,
	signedOutLanding,
} from "./signed-out-landing";

const settledSignedOut: SignedOutLandingInput = {
	focused: true,
	coldStartSettled: true,
	busy: false,
	routed: false,
	refusal: null,
	savedTunnel: null,
	phase: "signed-out",
	restoredAccount: false,
};

describe("signedOutLanding", () => {
	it("sends a settled, route-less cold start on Home to welcome or tunnels", () => {
		expect(signedOutLanding(settledSignedOut)).toBe("/welcome");
		expect(
			signedOutLanding({ ...settledSignedOut, restoredAccount: true }),
		).toBe("/tunnels");
	});

	/* QA F2 (PR #304): a cold Team Bridge tap pushes the thread over Home before
	 * the cold start settles; the redirect from beneath replaced that thread. */
	it("never replaces a Team Bridge thread pushed over Home by a cold tap", () => {
		expect(
			signedOutLanding({
				...settledSignedOut,
				focused: false,
			}),
		).toBeNull();
		expect(
			signedOutLanding({
				...settledSignedOut,
				restoredAccount: true,
				focused: false,
			}),
		).toBeNull();
	});

	it("keeps every existing stay case", () => {
		expect(
			signedOutLanding({ ...settledSignedOut, coldStartSettled: false }),
		).toBeNull();
		expect(signedOutLanding({ ...settledSignedOut, busy: true })).toBeNull();
		expect(signedOutLanding({ ...settledSignedOut, routed: true })).toBeNull();
		expect(
			signedOutLanding({ ...settledSignedOut, refusal: "revoked" }),
		).toBeNull();
		expect(
			signedOutLanding({ ...settledSignedOut, savedTunnel: {} }),
		).toBeNull();
		expect(signedOutLanding({ ...settledSignedOut, phase: "live" })).toBeNull();
		/* D1: keep Home mounted while an inline Radient sign-in handoff is active
		 * or holding a `?error=access_denied` / failure panel. */
		expect(
			signedOutLanding({ ...settledSignedOut, signInPending: true }),
		).toBeNull();
		expect(
			signedOutLanding({
				...settledSignedOut,
				restoredAccount: true,
				signInPending: true,
			}),
		).toBeNull();
	});
});

describe("signedOutLanding cloudAvailable (P8, RFC §7.3 L453)", () => {
	it("stays on Home (null) for a restored Radient account with cloudAvailable even when funded is false", () => {
		expect(
			signedOutLanding({
				...settledSignedOut,
				restoredAccount: true,
				cloudAvailable: true,
			}),
		).toBeNull();
		// Without cloudAvailable, preserved `/tunnels` behaviour.
		expect(
			signedOutLanding({
				...settledSignedOut,
				restoredAccount: true,
				cloudAvailable: false,
			}),
		).toBe("/tunnels");
		// Non-restored account on phase signed-out still goes to /welcome (guards preserved).
		expect(
			signedOutLanding({
				...settledSignedOut,
				restoredAccount: false,
				cloudAvailable: true,
			}),
		).toBe("/welcome");
	});

	it("preserves focused/signInPending/coldStartSettled/busy/refusal/savedTunnel guards with cloudAvailable", () => {
		const base = {
			...settledSignedOut,
			restoredAccount: true,
			cloudAvailable: true,
		};
		expect(signedOutLanding({ ...base, focused: false })).toBeNull();
		expect(signedOutLanding({ ...base, signInPending: true })).toBeNull();
		expect(signedOutLanding({ ...base, coldStartSettled: false })).toBeNull();
		expect(signedOutLanding({ ...base, busy: true })).toBeNull();
		expect(
			signedOutLanding({ ...base, refusal: { kind: "sign-in" } }),
		).toBeNull();
		expect(
			signedOutLanding({ ...base, savedTunnel: { hostname: "x" } }),
		).toBeNull();
	});
});
