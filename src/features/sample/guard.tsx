import { useEffect, useState } from "react";
import { View } from "react-native";
import { createGuardController } from "@/features/guard/guard-controller";
import type { GuardOrg } from "@/features/guard/guard-model";
import { GuardText } from "@/features/guard/guard-text";
import {
	GuardConsentSheet,
	GuardOrgCard,
	GuardOutcomeAlert,
	GuardRevokeSheet,
} from "@/features/guard/guard-views";
import { useGuardState } from "@/features/guard/use-guard";
import { t } from "@/i18n";
import { organizationName, type SampleOrganization } from "./bridge";

export type TeamComputer = "laptop" | "desktop";
type Choice = "waiting" | "sharing" | "not_sharing";

/** One fictional host per selection, backed only by this workspace's choices.
 * Consent applies to one computer; Stop applies to every computer in that org.
 * Keep the real card read, disclosure, debounce and answer checks, but never
 * construct a relay client, account subscription, polling loop or trial URL. */
export function sampleGuard() {
	const choices: Record<SampleOrganization, Record<TeamComputer, Choice>> = {
		"sample-club": { laptop: "waiting", desktop: "not_sharing" },
		"sample-studio": { laptop: "sharing", desktop: "waiting" },
	};
	return (computer: TeamComputer, tenant: SampleOrganization) => {
		// The full-height consent sheet covers the workspace title. Qualify the
		// organization on the sheet itself, including the stop confirmation.
		const org = `${t("mobile.sample.label")} · ${organizationName(tenant)}`;
		const approval_id = `${tenant}-${computer}`;
		const asked_scopes = ["decisions", "task_time", "review_cycles"];
		const request = {
			approval_id,
			asked_scopes,
			reason: "new_org",
			widening: false,
		};
		const current = (): GuardOrg => {
			const state = choices[tenant][computer];
			return {
				tenant,
				org,
				role: "member",
				state,
				reason: "",
				since: null,
				answered_via: "",
				scopes_shared: state === "sharing" ? asked_scopes : [],
				prompt:
					state === "waiting"
						? { ...request, collection_rev: 1, grant_scopes: asked_scopes }
						: null,
				can_revoke: state === "sharing",
				can_share_again: state === "not_sharing",
			};
		};
		return createGuardController({
			guardStatus: async () => ({
				mode: "orgs",
				orgs: [current()],
				badge: "",
				reports: [],
				notices: [],
				insights: [],
				non_team: null,
				backup_days: null,
				this_computer: t(`mobile.sample.${computer}`),
				can_answer: true,
				team_url: "",
			}),
			guardNonTeamCard: async () => {
				throw new Error("Team sample only");
			},
			guardConsentCard: async () => ({
				...request,
				tenant,
				org,
				state: "requested",
				signable: true,
				request_digest: "sample-request",
				disclosure_digest: "sample-disclosure",
			}),
			acceptGuardConsent: async () => {
				choices[tenant][computer] = "sharing";
				return { approval_id, tenant, state: "granted" };
			},
			declineGuardConsent: async () => {
				choices[tenant][computer] = "not_sharing";
				return { approval_id, tenant, state: "denied" };
			},
			guardRevoke: async () => {
				choices[tenant] = { laptop: "not_sharing", desktop: "not_sharing" };
				return { tenant, status: "revoked", code: "", org: current() };
			},
			guardShareAgain: async () => {
				choices[tenant][computer] = "waiting";
				return { tenant, org: current() };
			},
		});
	};
}

/** Key this view by computer and org: neither modal can follow a switch. */
export function SampleGuard({
	guard,
	computer,
	tenant,
}: {
	guard: ReturnType<typeof sampleGuard>;
	computer: TeamComputer;
	tenant: SampleOrganization;
}) {
	const [controller] = useState(() => guard(computer, tenant));
	const [confirm, setConfirm] = useState(false);
	const { read, busy, outcome } = useGuardState(controller);
	useEffect(() => {
		void controller.activate();
		return controller.deactivate;
	}, [controller]);
	const org = read.kind === "ready" ? read.status.orgs[0] : null;
	if (!org) return null;
	return (
		<View className="gap-2">
			<GuardText className="text-body-sm text-ink-muted">
				{t("mobile.sample.guard", { computer: t(`mobile.sample.${computer}`) })}
			</GuardText>
			{/* Share again queues a fresh Review here immediately. The live outcome
			 * promises a future request in Notifications, not true of this sample. */}
			{outcome && outcome.kind !== "share_again" ? (
				<GuardOutcomeAlert outcome={outcome} />
			) : null}
			<GuardOrgCard
				org={org}
				busy={busy !== null}
				onReview={() => void controller.openConsent(tenant)}
				onStop={() => setConfirm(true)}
				onShareAgain={() => void controller.shareAgain(tenant)}
			/>
			<GuardConsentSheet controller={controller} />
			<GuardRevokeSheet
				org={confirm ? org : null}
				backupDays={null}
				busy={busy !== null}
				onCancel={() => setConfirm(false)}
				onConfirm={() => {
					setConfirm(false);
					void controller.revoke(tenant);
				}}
			/>
		</View>
	);
}
