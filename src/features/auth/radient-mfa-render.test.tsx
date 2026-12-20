import { readFileSync } from "node:fs";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const platform = vi.hoisted(() => ({ OS: "ios" as "ios" | "android" | "web" }));

vi.mock("react-native", async (importOriginal) => {
	const rn = await importOriginal<typeof import("react-native")>();
	return {
		...rn,
		Platform: {
			...rn.Platform,
			get OS() {
				return platform.OS;
			},
		},
	};
});

vi.mock("expo-router", () => ({
	useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
}));
vi.mock("expo-web-browser", () => ({ openBrowserAsync: vi.fn() }));
vi.mock("@/ui/appearance", () => ({
	useTokenColor: () => "#000",
	useKeyboardAppearance: () => "default",
}));
vi.mock("@/ui/text-scale-provider", () => ({
	useTextScale: () => ({ effectiveScale: 1 }),
}));
vi.mock("@/ui/components/sheet", () => ({ Sheet: () => null }));
vi.mock("@/ui/components/shimmer", () => ({
	Shimmer: ({ children }: { children?: unknown }) => children ?? null,
}));
vi.mock("@/ui/components/command-block", () => ({ CommandBlock: () => null }));
vi.mock("lucide-react-native", () => ({
	AlertTriangle: () => null,
	ChevronDown: () => null,
	ChevronUp: () => null,
}));

const { RefusalSurface } = await import("@/ui/components/refusal-surface");
const { SignInPanel } = await import("@/features/auth/sign-in-panel");
const { refusalFromError } = await import("@/features/auth/refusal");
const { DirectionProvider } = await import("@/ui/direction");
const { CONTROL, REGION } = await import("@/ui/a11y");
const { resetLocaleSource, setLocaleSource } = await import("@/i18n");

afterEach(() => {
	platform.OS = "ios";
	resetLocaleSource();
});

describe("rendered mobile MFA refusal and access_denied cancel surfaces", () => {
	it.each(["ios", "android"] as const)(
		"renders exact RFC §8.4 enrollment copy and Sign in button on %s",
		(os) => {
			platform.OS = os;
			const refusal = refusalFromError({
				error: null,
				surface: "sign-in",
				detail: "Your Radient session expired.",
				retryAfterMs: null,
				subject: "Radient",
				mfaRequirement: {
					subtype: "mfa_enrollment_required",
					orgName: "Acme Corp",
				},
			});
			expect(refusal).not.toBeNull();
			if (!refusal) return;
			const html = renderToStaticMarkup(
				h(RefusalSurface, {
					kind: refusal.kind,
					subject: refusal.subject,
					detail: refusal.detail,
					remedy: refusal.remedy,
					copy: refusal.copy,
					onSignIn: () => undefined,
				}),
			);
			expect(html).toContain("Set up two-step verification");
			expect(html).toContain(
				"Acme Corp requires two-step verification. Sign in to Radient to set up an authenticator app and reconnect.",
			);
			expect(html).toContain("Sign in with Radient");
			expect(html).toContain(`data-testid="${CONTROL.refusalRetry}"`);
			expect(html).toContain(`data-testid="${REGION.connectionErrorSignIn}"`);
			expect(html).not.toContain("Your Radient session expired.");
		},
	);

	it("renders exact RFC §8.4 reauth copy and RTL direction in Urdu", () => {
		platform.OS = "web";
		setLocaleSource(() => "ur");
		const refusal = refusalFromError({
			error: null,
			surface: "sign-in",
			detail: null,
			retryAfterMs: null,
			subject: "Radient",
			mfaRequirement: {
				subtype: "mfa_reauth_required",
				orgName: "Acme Corp",
			},
		});
		expect(refusal).not.toBeNull();
		if (!refusal) return;
		const html = renderToStaticMarkup(
			<DirectionProvider direction="rtl" locale="ur">
				<RefusalSurface
					kind={refusal.kind}
					subject={refusal.subject}
					detail={refusal.detail}
					remedy={refusal.remedy}
					copy={refusal.copy}
					onSignIn={() => undefined}
				/>
			</DirectionProvider>,
		);
		expect(html).toContain("Acme Corp");
		expect(html).toContain('dir="rtl"');
	});

	it("renders truthful generic browser-cancel message in SignInPanel for ?error=access_denied", () => {
		const html = renderToStaticMarkup(
			h(SignInPanel, {
				state: { kind: "cancelled", reason: "access_denied" },
				onStart: () => undefined,
				onUseAddress: () => undefined,
			}),
		);
		expect(html).toContain(
			"Sign-in was canceled in your browser. Start again when you are ready.",
		);
		expect(html).toContain(`data-testid="${CONTROL.signInTryAgain}"`);
		expect(html).not.toContain("We could not finish signing in.");
	});

	it("wires Home inline SignInPanel recovery (D1) and SignIn polite rounded-md alert semantics (D4/D5)", () => {
		const home = readFileSync(
			new URL("../home/home.tsx", import.meta.url),
			"utf8",
		);
		expect(home).toContain(
			'const signInPending = signInState.kind !== "idle";',
		);
		expect(home).toContain("{signInPending && !connected ? (");
		expect(home).toContain("<SignInPanel");
		expect(home).toContain("signInPending,");

		const signIn = readFileSync(
			new URL("./sign-in.tsx", import.meta.url),
			"utf8",
		);
		expect(signIn).toContain(
			'className="gap-1.5 rounded-md border border-hairline bg-surface p-4"',
		);
		expect(signIn).toContain("accessibilityRole={ROLE.alert}");
		expect(signIn).toContain("accessibilityLiveRegion={LIVE_REGION.polite}");
		expect(signIn).toContain("mfaRequired: mfaRequirement !== null,");
	});
});
