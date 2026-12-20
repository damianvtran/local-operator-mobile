import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { conversation as makeConversation } from "@/team-bridge/__tests__/fixtures";
import { HubError } from "@/team-bridge/client";
import type { Conversation } from "@/team-bridge/contract";
import { type DomShim, installDomShim } from "@/testing/dom-shim";
import {
	CONTROL,
	LIVE_REGION,
	ROLE,
	teamBridgeConversationId,
} from "@/ui/a11y";

type OrderedEvent =
	| { kind: "section"; label: string }
	| {
			kind: "row";
			testID: string;
			accessibilityLabel?: string;
			selected?: boolean;
			ariaCurrent?: string;
	  };

const host = vi.hoisted(() => ({
	platformOs: "ios" as "ios" | "android" | "web",
	pathname: "/team-bridge",
	conversations: [] as Conversation[],
	conversationsState: "ready" as "idle" | "loading" | "ready" | "error",
	conversationsError: null as HubError | null,
	peopleState: "ready" as "idle" | "loading" | "ready" | "error",
	peopleError: null as HubError | null,
	crossingPendingCount: 0,
	order: [] as OrderedEvent[],
	texts: [] as string[],
	badges: [] as string[],
	views: [] as Array<{
		className?: string;
		accessibilityRole?: string;
		accessibilityLiveRegion?: string;
	}>,
	presses: new Map<string, () => void>(),
	openTarget: vi.fn(),
	routerPush: vi.fn(),
	signInWithRadient: vi.fn(async () => undefined),
	recordMfaRequirement: vi.fn(),
	actions: {
		loadOrganization: vi.fn(async () => undefined),
		watchMessages: () => () => undefined,
	},
}));

vi.mock("expo-router", async () => {
	const { useEffect } = await import("react");
	return {
		useFocusEffect: (effect: () => () => void) => {
			useEffect(effect, [effect]);
		},
		useGlobalSearchParams: () => ({}),
		usePathname: () => host.pathname,
		useRouter: () => ({
			push: host.routerPush,
			replace: vi.fn(),
			back: vi.fn(),
			canGoBack: () => false,
		}),
	};
});

vi.mock("lucide-react-native", () => ({
	AtSign: () => null,
	BellOff: () => null,
	ChevronRight: () => null,
	ChevronsUpDown: () => null,
	Globe: () => null,
	Hash: () => null,
	Lock: () => null,
	ShieldAlert: () => null,
	Users: () => null,
}));

vi.mock("react-native", () => ({
	AppState: {
		currentState: "active",
		addEventListener: () => ({ remove: () => undefined }),
	},
	Platform: {
		get OS() {
			return host.platformOs;
		},
	},
	RefreshControl: () => null,
	ScrollView: ({ children }: { children?: ReactNode }) => children ?? null,
	View: ({
		children,
		className,
		accessibilityRole,
		accessibilityLiveRegion,
	}: {
		children?: ReactNode;
		className?: string;
		accessibilityRole?: string;
		accessibilityLiveRegion?: string;
	}) => {
		if (accessibilityRole || accessibilityLiveRegion) {
			host.views.push({
				className,
				accessibilityRole,
				accessibilityLiveRegion,
			});
		}
		return children ?? null;
	},
	Text: ({ children }: { children?: ReactNode }) => {
		if (typeof children === "string") host.texts.push(children);
		return children ?? null;
	},
	Pressable: ({
		children,
		testID,
		accessibilityLabel,
		accessibilityState,
		"aria-current": ariaCurrent,
		onPress,
	}: {
		children?: ReactNode | ((state: { pressed: boolean }) => ReactNode);
		testID?: string;
		accessibilityLabel?: string;
		accessibilityState?: { selected?: boolean };
		"aria-current"?: string;
		onPress?: () => void;
	}) => {
		if (testID?.startsWith("team-bridge-conversation-")) {
			host.order.push({
				kind: "row",
				testID,
				accessibilityLabel,
				selected: accessibilityState?.selected,
				ariaCurrent,
			});
		}
		if (testID && onPress) host.presses.set(testID, onPress);
		return typeof children === "function"
			? children({ pressed: false })
			: (children ?? null);
	},
}));

vi.mock("@/community/flag", () => ({
	communityEnabled: () => false,
}));
vi.mock("@/features/community/opening", () => ({
	CommunityOpening: () => null,
}));
vi.mock("@/features/team-bridge/avatar-viewport-context", () => ({
	AvatarViewportProvider: ({ children }: { children?: ReactNode }) =>
		children ?? null,
}));
vi.mock("@/team-bridge/last-target", () => ({
	directoryMark: (openRoute: unknown) => ({
		route: openRoute,
		current: Boolean(openRoute),
	}),
	recallTeamBridgeTarget: () => null,
}));
vi.mock("@/team-bridge/provider", () => ({
	useTeamBridge: () => ({
		hub: {},
		actions: host.actions,
		signInWithRadient: host.signInWithRadient,
		recordMfaRequirement: host.recordMfaRequirement,
	}),
	useTeamBridgeState: <T,>(selector: (state: Record<string, unknown>) => T) =>
		selector({
			gate: "open",
			selfAccountId: "acct_me",
			selectedTenantId: "tnt_a",
			crossingPendingCount: host.crossingPendingCount,
			organizations: [
				{ tenantId: "tnt_a", name: "Acme", readOnly: false, unread: 0 },
			],
			orgs: {
				tnt_a: {
					conversations: host.conversations,
					conversationsState: host.conversationsState,
					conversationsError: host.conversationsError,
					people: [],
					peopleState: host.peopleState,
					peopleError: host.peopleError,
				},
			},
			blocked: new Map(),
		}),
}));
vi.mock("@/ui/appearance", () => ({
	useTokenColor: () => "#000000",
}));
vi.mock("@/ui/components/avatar", () => ({
	initialsOf: (value: string) => value.slice(0, 2).toUpperCase(),
}));
vi.mock("@/ui/components/badge", () => ({
	Badge: ({ label }: { label: string }) => {
		host.badges.push(label);
		host.texts.push(label);
		return label;
	},
}));
vi.mock("@/ui/components/button", () => ({
	Button: ({
		label,
		testID,
		onPress,
	}: {
		label: string;
		testID?: string;
		onPress?: () => void;
	}) => {
		host.texts.push(label);
		if (testID && onPress) host.presses.set(testID, onPress);
		return null;
	},
}));
vi.mock("@/ui/components/screen", () => ({
	Screen: ({ children }: { children?: ReactNode }) => children ?? null,
}));
vi.mock("@/ui/components/section-header", () => ({
	SectionHeader: ({ label }: { label: string }) => {
		host.order.push({ kind: "section", label });
		host.texts.push(label);
		return label;
	},
}));
vi.mock("@/ui/components/skeleton", () => ({
	Skeleton: () => null,
}));
vi.mock("@/ui/direction", () => ({
	TEXT_END_CLASS: "text-right",
	useComposedDir: () => ({}),
}));
vi.mock("@/ui/layout", () => ({
	TOUCH_FLOOR: 44,
}));
vi.mock("./block-controls", () => ({
	ManageBlocks: () => null,
}));
vi.mock("./default-on-notice-banner", () => ({
	DefaultOnNoticeBanner: () => null,
}));
vi.mock("./embedded", () => ({
	useEmbeddedBridge: () => null,
}));
vi.mock("./gate", () => ({
	BridgeBack: () => null,
	BridgeGate: ({ children }: { children?: ReactNode }) => children ?? null,
}));
vi.mock("./last-target-hooks", () => ({
	useRestoreLastTarget: () => undefined,
}));
vi.mock("./org-switcher-sheet", () => ({
	OrgSwitcherSheet: () => null,
}));
vi.mock("./profile-card", () => ({
	PersonAvatar: () => null,
	ProfileAvatarButton: () => null,
	ProfileSheet: () => null,
	useOpenTarget: () => host.openTarget,
}));
vi.mock("./thread-chrome", () => ({
	BridgeThreadTitle: () => null,
}));

const { BridgeDirectory } = await import("./list-screen");

const internalHumans = makeConversation({
	id: "bcv_humans",
	tenant_id: "tnt_a",
	name: "humans",
	builtin: "humans",
});
const internalDesign = makeConversation({
	id: "bcv_design",
	tenant_id: "tnt_a",
	name: "design",
});
const externalLaunch = makeConversation({
	id: "bcv_ext_launch",
	tenant_id: "tnt_a",
	name: "partner-launch",
	external: true,
	unread_count: 3,
	tenant_access_state: "active",
	tenant_can_post: true,
	connected_tenants: [
		{
			tenant_id: "tnt_a",
			tenant_name: "Acme",
			role: "host",
			status: "active",
			is_self: true,
		},
		{
			tenant_id: "tnt_b",
			tenant_name: "Partner Co",
			role: "member",
			status: "active",
			is_self: false,
		},
	],
});
const externalStrictLock = makeConversation({
	id: "bcv_ext_locked",
	tenant_id: "tnt_a",
	name: "vendor-ops",
	external: true,
	tenant_access_state: "inactive_plan_required",
	tenant_can_post: false,
	connected_tenants: [
		{
			tenant_id: "tnt_a",
			tenant_name: "Acme",
			role: "member",
			status: "inactive",
			is_self: true,
		},
		{
			tenant_id: "tnt_c",
			tenant_name: "Vendor Corp",
			role: "host",
			status: "active",
			is_self: false,
		},
	],
});
const groupLaunch = makeConversation({
	id: "bcv_grp_1",
	tenant_id: "tnt_a",
	kind: "group",
	name: "launch-crew",
});

let dom: DomShim;
let root: ReturnType<typeof createRoot>;

async function mountDirectory(onBeforeOpen?: () => void) {
	host.order.length = 0;
	host.texts.length = 0;
	host.badges.length = 0;
	host.views.length = 0;
	host.presses.clear();
	await act(async () => {
		root.render(<BridgeDirectory onBeforeOpen={onBeforeOpen} />);
	});
}

beforeEach(() => {
	vi.clearAllMocks();
	host.platformOs = "ios";
	host.pathname = "/team-bridge";
	host.conversations = [];
	host.conversationsState = "ready";
	host.conversationsError = null;
	host.peopleState = "ready";
	host.peopleError = null;
	host.crossingPendingCount = 0;
	dom = installDomShim();
	root = createRoot(dom.container as Element);
});

afterEach(async () => {
	await act(async () => root.unmount());
	dom.dispose();
});

describe("BridgeDirectory External channels section", () => {
	it("renders a dedicated External channels section directly below Channels with badges, partner detail, unread counts, and selection", async () => {
		const onBeforeOpen = vi.fn();
		host.pathname = "/team-bridge/tnt_a/bcv_ext_launch";
		host.crossingPendingCount = 2;
		host.conversations = [
			externalLaunch,
			internalDesign,
			internalHumans,
			externalStrictLock,
			groupLaunch,
		];

		await mountDirectory(onBeforeOpen);

		// Visual order: Channels -> internal channels -> External channels -> external channels -> Groups -> group.
		const sequence = host.order.map((entry) =>
			entry.kind === "section" ? `SECTION:${entry.label}` : entry.testID,
		);
		expect(sequence).toEqual([
			"SECTION:Channels",
			teamBridgeConversationId("bcv_humans"),
			teamBridgeConversationId("bcv_design"),
			"SECTION:External channels",
			teamBridgeConversationId("bcv_ext_launch"),
			teamBridgeConversationId("bcv_ext_locked"),
			"SECTION:Groups",
			teamBridgeConversationId("bcv_grp_1"),
			"SECTION:People",
			"SECTION:Chiefs of staff",
		]);

		// Selected external row carries selection state, External badge, Connected with partner detail, and unread count.
		const extRow = host.order.find(
			(entry) =>
				entry.kind === "row" &&
				entry.testID === teamBridgeConversationId("bcv_ext_launch"),
		);
		expect(extRow).toMatchObject({
			kind: "row",
			selected: true,
			ariaCurrent: "page",
		});
		if (extRow?.kind === "row") {
			expect(extRow.accessibilityLabel).toContain("partner-launch");
			expect(extRow.accessibilityLabel).toContain("External");
			expect(extRow.accessibilityLabel).toContain("Connected with Partner Co");
			expect(extRow.accessibilityLabel).toContain("3 unread");
		}
		expect(host.texts).toContain("Connected with Partner Co");
		expect(host.texts).toContain("3");
		expect(host.badges).toContain("External");

		// Native iOS Strict Lock row stays store-safe ("Inactive", no Subscribe/billing copy).
		expect(host.texts).toContain("Inactive");
		expect(host.texts).not.toContain("Inactive — Subscribe in Radient Console");

		// Pending approvals banner uses updated External channels copy.
		expect(host.texts).toContain("2 pending external channel approvals");
		expect(host.presses.has(CONTROL.teamBridgeApprovalsBanner)).toBe(true);

		// Tapping an external row calls onBeforeOpen before routing.
		await act(async () => {
			host.presses.get(teamBridgeConversationId("bcv_ext_launch"))?.();
		});
		expect(onBeforeOpen).toHaveBeenCalledTimes(1);
		expect(host.openTarget).toHaveBeenCalledWith({
			kind: "conversation",
			tenantId: "tnt_a",
			conversationId: "bcv_ext_launch",
		});
	});

	it("omits the External channels section when no active external channels exist", async () => {
		host.conversations = [
			internalHumans,
			internalDesign,
			makeConversation({
				...externalLaunch,
				id: "bcv_ext_archived",
				status: "archived",
			}),
			groupLaunch,
		];

		await mountDirectory();

		const sectionLabels = host.order
			.filter((entry) => entry.kind === "section")
			.map((entry) => entry.label);
		expect(sectionLabels).toEqual([
			"Channels",
			"Groups",
			"People",
			"Chiefs of staff",
		]);
		expect(sectionLabels).not.toContain("External channels");
	});

	it("keeps Channels empty state above External channels when only external channels exist", async () => {
		host.conversations = [externalLaunch];
		await mountDirectory();

		const sequence = host.order.map((entry) =>
			entry.kind === "section" ? `SECTION:${entry.label}` : entry.testID,
		);
		expect(sequence.slice(0, 4)).toEqual([
			"SECTION:Channels",
			"SECTION:External channels",
			teamBridgeConversationId("bcv_ext_launch"),
			"SECTION:Groups",
		]);
		expect(host.texts).toContain("No channels yet.");
	});

	it("renders a single RFC §8.4 two-step verification card, suppresses empty section headers and duplicate people alert, and dismisses drawer before /sign-in handoff (D2/D3/D4/D5)", async () => {
		const mfa = {
			subtype: "mfa_enrollment_required" as const,
			orgName: "Acme",
		};
		const mfaError = new HubError({
			kind: "refused",
			status: 403,
			code: "org_mfa_enrollment_required",
			message:
				"Acme requires two-step verification. Sign in to Radient to set up an authenticator app and reconnect.",
			mfa,
		});
		const events: string[] = [];
		const onBeforeOpen = vi.fn(() => events.push("dismiss"));
		host.recordMfaRequirement.mockImplementation(() => events.push("record"));
		host.routerPush.mockImplementation((path: string) =>
			events.push(`push:${path}`),
		);
		host.conversations = [];
		host.conversationsState = "error";
		host.conversationsError = mfaError;
		host.peopleState = "error";
		host.peopleError = mfaError;
		await mountDirectory(onBeforeOpen);
		expect(host.texts).toContain("Set up two-step verification");
		expect(host.texts).toContain(
			"Acme requires two-step verification. Sign in to Radient to set up an authenticator app and reconnect.",
		);
		expect(host.texts).toContain("Sign in with Radient");
		expect(host.texts).not.toContain("Could not load people.");
		expect(host.presses.has(CONTROL.teamBridgePeopleRetry)).toBe(false);
		expect(host.presses.has(CONTROL.teamBridgeConversationsRetry)).toBe(false);
		/* D2: 0 empty Channels / Groups / People / Chiefs section headers on cold org-MFA load;
		 * org switcher stays interactive so hybrid users can switch orgs. */
		expect(host.order).toEqual([]);
		expect(host.presses.has(CONTROL.teamBridgeOrgSwitcher)).toBe(true);
		/* D4 + D5: MFA wrapper carries alert role, polite live region, and gap-3 px-4 py-4. */
		expect(host.views).toContainEqual({
			className: "gap-3 px-4 py-4",
			accessibilityRole: ROLE.alert,
			accessibilityLiveRegion: LIVE_REGION.polite,
		});
		/* D3: dismiss drawer -> record MFA context -> push /sign-in without wiping a live grant. */
		await act(async () => {
			host.presses.get(CONTROL.teamBridgeSignIn)?.();
		});
		expect(events).toEqual(["dismiss", "record", "push:/sign-in"]);
		expect(host.recordMfaRequirement).toHaveBeenCalledWith(mfa);
		expect(host.signInWithRadient).not.toHaveBeenCalled();
	});

	it("renders the RFC §8.4 MFA prompt with 0 empty section headers on peopleError-only MFA refusal and keeps cached conversations when present (D2/D3)", async () => {
		const mfa = { subtype: "mfa_reauth_required" as const, orgName: "Acme" };
		host.conversations = [];
		host.conversationsState = "ready";
		host.conversationsError = null;
		host.peopleState = "error";
		host.peopleError = new HubError({
			kind: "refused",
			status: 403,
			code: "org_mfa_reauth_required",
			message:
				"Acme requires a sign-in verified with two-step verification. Sign in again with your authenticator code to reconnect.",
			mfa,
		});
		await mountDirectory();
		expect(host.texts).toContain("Sign in with two-step verification");
		expect(host.texts).toContain(
			"Acme requires a sign-in verified with two-step verification. Sign in again with your authenticator code to reconnect.",
		);
		expect(host.texts).toContain("Sign in with Radient");
		expect(host.texts).not.toContain("Could not load people.");
		expect(host.presses.has(CONTROL.teamBridgePeopleRetry)).toBe(false);
		expect(host.order).toEqual([]);
		await act(async () => {
			host.presses.get(CONTROL.teamBridgeSignIn)?.();
		});
		expect(host.recordMfaRequirement).toHaveBeenCalledWith(mfa);
		expect(host.routerPush).toHaveBeenCalledWith("/sign-in");

		/* Warm cache: cached conversations remain visible below the org-MFA card,
		 * while empty people/chiefs sections stay suppressed. */
		host.conversations = [internalHumans];
		await mountDirectory();
		expect(
			host.order
				.filter((entry) => entry.kind === "section")
				.map((entry) => entry.label),
		).toEqual(["Channels", "Groups"]);
	});
});
