import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RadientMfaRequirement } from "@/connection/radient-oauth";
import type { SignInState } from "@/features/auth/radient-sign-in";
import { t } from "@/i18n";
import type { TeamBridgeState } from "@/team-bridge/store";
import { type DomShim, installDomShim } from "@/testing/dom-shim";
import { CONTROL } from "@/ui/a11y";

const host = vi.hoisted(() => ({
	gate: "signed_out" as TeamBridgeState["gate"],
	mfaRequirement: null as RadientMfaRequirement | null,
	signInState: { kind: "idle" } as SignInState,
	busy: false,
	signInWithRadient: vi.fn(async () => undefined),
	texts: [] as string[],
	buttons: new Map<
		string,
		{ label: string; loading?: boolean; onPress?: () => void }
	>(),
}));

vi.mock("expo-router", () => ({
	useRouter: () => ({
		push: vi.fn(),
		replace: vi.fn(),
		back: vi.fn(),
		canGoBack: () => false,
	}),
}));
vi.mock("expo-web-browser", () => ({ openBrowserAsync: vi.fn() }));
vi.mock("react-native", () => ({
	Platform: { OS: "ios" },
	View: ({ children }: { children?: ReactNode }) => children ?? null,
	Text: ({ children }: { children?: ReactNode }) => {
		if (typeof children === "string") host.texts.push(children);
		return children ?? null;
	},
}));
vi.mock("@/features/auth/connection-provider", () => ({
	useConnection: () => ({
		mfaRequirement: host.mfaRequirement,
		signInState: host.signInState,
		signInDiagnostics: [],
		busy: host.busy,
		signInWithRadient: host.signInWithRadient,
	}),
	useLocaleFrame: () => null,
}));
vi.mock("@/features/community/no-plan-card", () => ({
	CommunityNoPlanCard: () => null,
}));
vi.mock("@/team-bridge/provider", () => ({
	useTeamBridge: () => ({ actions: { checkStatus: vi.fn() } }),
	useTeamBridgeState: <T,>(
		selector: (state: {
			gate: TeamBridgeState["gate"];
			blockLoadFailed: boolean;
			crossingPendingCount: number;
		}) => T,
	) =>
		selector({
			gate: host.gate,
			blockLoadFailed: false,
			crossingPendingCount: 0,
		}),
}));
vi.mock("@/ui/components/back-button", () => ({ BackButton: () => null }));
vi.mock("@/ui/components/screen", () => ({
	Screen: ({ children }: { children?: ReactNode }) => children ?? null,
}));
vi.mock("@/ui/components/skeleton", () => ({ Skeleton: () => null }));
vi.mock("@/ui/components/shimmer", () => ({
	Shimmer: ({ children }: { children?: ReactNode }) => children ?? null,
}));
vi.mock("@/ui/components/button", () => ({
	Button: (props: {
		testID?: string;
		label: string;
		loading?: boolean;
		onPress?: () => void;
	}) => {
		host.texts.push(props.label);
		if (props.testID) {
			host.buttons.set(props.testID, {
				label: props.label,
				loading: props.loading,
				onPress: props.onPress,
			});
		}
		return null;
	},
}));
vi.mock("./embedded", () => ({ useEmbeddedBridge: () => null }));
vi.mock("./thread-chrome", () => ({ BridgeThreadTitle: () => null }));

const { BridgeGate } = await import("./gate");

let dom: DomShim;
let root: ReturnType<typeof createRoot>;

async function mountGate() {
	host.texts.length = 0;
	host.buttons.clear();
	await act(async () => {
		root.render(<BridgeGate>admitted</BridgeGate>);
	});
}

beforeEach(() => {
	vi.clearAllMocks();
	host.gate = "signed_out";
	host.mfaRequirement = null;
	host.signInState = { kind: "idle" };
	host.busy = false;
	dom = installDomShim();
	root = createRoot(dom.container as Element);
});

afterEach(async () => {
	await act(async () => root.unmount());
	dom.dispose();
});

describe("BridgeGate MFA sign-in handoff and CTA (D3/D6)", () => {
	it("uses 'Sign in with Radient' when mfaRequirement is active and keeps 'Sign in' otherwise (D6)", async () => {
		await mountGate();
		expect(host.buttons.get(CONTROL.teamBridgeSignIn)?.label).toBe(
			t("mobile.team_bridge.gate.sign_in"),
		);

		host.mfaRequirement = {
			subtype: "mfa_enrollment_required",
			orgName: "Acme Corp",
		};
		await mountGate();
		expect(host.texts).toContain("Set up two-step verification");
		expect(host.texts).toContain(
			"Acme Corp requires two-step verification. Sign in to Radient to set up an authenticator app and reconnect.",
		);
		expect(host.buttons.get(CONTROL.teamBridgeSignIn)?.label).toBe(
			t("mobile.signin.start"),
		);
	});

	it("renders SignInPanel progress and ?error=access_denied cancel copy beside preserved MFA copy (D3)", async () => {
		host.mfaRequirement = {
			subtype: "mfa_reauth_required",
			orgName: "Acme Corp",
		};
		host.signInState = { kind: "waiting-for-browser" };
		host.busy = true;
		await mountGate();
		expect(host.texts).toContain("Sign in with two-step verification");
		expect(host.texts).toContain(t("mobile.signin.panel.waiting"));
		expect(host.buttons.has(CONTROL.teamBridgeSignIn)).toBe(false);

		host.signInState = { kind: "cancelled", reason: "access_denied" };
		host.busy = false;
		await mountGate();
		expect(host.texts).toContain("Sign in with two-step verification");
		expect(host.texts).toContain(
			"Acme Corp requires a sign-in verified with two-step verification. Sign in again with your authenticator code to reconnect.",
		);
		expect(host.texts).toContain(t("mobile.signin.panel.browser_cancelled"));
		expect(host.buttons.get(CONTROL.signInTryAgain)?.label).toBe(
			t("mobile.signin.retry"),
		);
		await act(async () => {
			host.buttons.get(CONTROL.signInTryAgain)?.onPress?.();
		});
		expect(host.signInWithRadient).toHaveBeenCalledTimes(1);
	});
});
