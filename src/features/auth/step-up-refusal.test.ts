/**
 * The mint's `stepup_required` on the refusal path: it must never read as a
 * sign-in (which revokes the grant the confirmation needs and loops), and its
 * copy and errors are built from the failure alone.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { TunnelSessionError, TunnelStepUpError } from "@/connection";
import { resetLocaleSource, setLocaleSource } from "@/i18n";
import {
	homeNamedRefusal,
	refusalFromError,
	stepUpFromRelayError,
	tunnelSessionRelayError,
} from "./refusal";
import { stepUpErrorSentence } from "./step-up-copy";

vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));

afterEach(() => resetLocaleSource());

const stepUpError = () =>
	new TunnelSessionError(
		"stepup",
		"the tunnel session code request needs a two-step confirmation",
		401,
		undefined,
		undefined,
		{ maxAgeSeconds: 900, methods: ["totp", "recovery_code"] },
	);

describe("the stepup refusal", () => {
	it("is not a sign-in surface, and names its own cause and action", () => {
		const error = tunnelSessionRelayError(stepUpError());
		expect(error.surface).toBe("diagnostic");
		expect(stepUpFromRelayError(error)).toEqual({
			maxAgeSeconds: 900,
			methods: ["totp", "recovery_code"],
		});
		const view = refusalFromError({
			error,
			surface: error.surface,
			subject: "Studio Mac",
			detail: null,
			retryAfterMs: null,
			radientRoute: true,
		});
		expect(view?.kind).not.toBe("sign-in");
		expect(view?.copy).toMatchObject({
			cause: "stepup-required",
			title: "Radient needs you to confirm it's you.",
			body: "Enter a code from your authenticator app to reconnect to Studio Mac.",
			actions: [{ id: "confirm-identity", label: "Confirm it's you" }],
		});
		/* No "Sign in" action anywhere on it. */
		expect(view?.copy?.actions.some((a) => a.id === "sign-in")).toBe(false);
		/* Home shows the named surface rather than its generic recovery. */
		expect(homeNamedRefusal("error", view ?? null)).toBe(view);
	});

	it("a plain oauth mint refusal keeps the sign-in surface", () => {
		const error = tunnelSessionRelayError(
			new TunnelSessionError("oauth", "sign in with Radient again", 401),
		);
		expect(error.surface).toBe("sign-in");
		expect(stepUpFromRelayError(error)).toBeNull();
	});

	it("renders in the active locale", () => {
		setLocaleSource(() => "fr");
		const error = tunnelSessionRelayError(stepUpError());
		const view = refusalFromError({
			error,
			surface: error.surface,
			subject: "Studio Mac",
			detail: null,
			retryAfterMs: null,
			radientRoute: true,
		});
		expect(view?.copy?.title).toBe(
			"Radient a besoin que vous confirmiez que c’est bien vous.",
		);
	});
});

describe("stepUpErrorSentence", () => {
	it("maps each failure to its sentence, using only the server's numbers", () => {
		expect(
			stepUpErrorSentence(
				new TunnelStepUpError("invalid-code", "x", { attemptsLeft: 3 }),
			),
		).toBe(
			"That code didn't work. You can try 3 more times before Radient signs you out.",
		);
		expect(
			stepUpErrorSentence(
				new TunnelStepUpError("invalid-code", "x", { attemptsLeft: 1 }),
			),
		).toBe(
			"That code didn't work. You can try 1 more time before Radient signs you out.",
		);
		/* 0 is not a count to show: the plain warning instead. */
		expect(
			stepUpErrorSentence(
				new TunnelStepUpError("invalid-code", "x", { attemptsLeft: 0 }),
			),
		).toBe(
			"That code didn't work. Too many wrong codes sign you out of Radient.",
		);
		expect(
			stepUpErrorSentence(new TunnelStepUpError("invalid-code", "x")),
		).toBe(
			"That code didn't work. Too many wrong codes sign you out of Radient.",
		);
		expect(
			stepUpErrorSentence(
				new TunnelStepUpError("invalid-code", "x", { replayed: true }),
			),
		).toBe(
			"That code was already used. Wait for the next code in your authenticator app.",
		);
		expect(
			stepUpErrorSentence(
				new TunnelStepUpError("locked", "x", { retryAfterMs: 90_000 }),
			),
		).toBe("Too many attempts. Try again in 2 minutes.");
		expect(stepUpErrorSentence(new TunnelStepUpError("locked", "x"))).toBe(
			"Too many attempts. Wait a few minutes, then try again.",
		);
		expect(stepUpErrorSentence(new TunnelStepUpError("network", "x"))).toBe(
			"Couldn't reach Radient. Check your connection, then try again.",
		);
		expect(stepUpErrorSentence(new TunnelStepUpError("unavailable", "x"))).toBe(
			"Radient isn't responding right now. Try again in a moment.",
		);
		expect(stepUpErrorSentence(new Error("server words"))).toBe(
			"Radient couldn't confirm that code. Try again.",
		);
	});
});
