import { useIsFocused, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import type { SubagentDetail } from "@/contracts";
import { useListState } from "@/features/auth/connection-provider";
import { backToParentLabel } from "@/features/session/back-label";
import { SubagentPane } from "@/features/session/components/subagent-pane";
import { middleTruncate } from "@/features/session/projection";
import { useSessionRuntime } from "@/features/session/use-session";
import { BridgeThreadTitle } from "@/features/team-bridge/thread-chrome";
import { t } from "@/i18n";
import { CONTROL, SCREEN } from "@/ui/a11y";
import { IconButton, Screen } from "@/ui/components";
import { BackIcon } from "@/ui/components/back-icon";
import { useCompactChrome } from "@/ui/layout";

/**
 * A subagent's own view (`docs/ux/flows.md` F-7), as a PUSHED ROUTE — the phone's
 * form. The body is `SubagentPane`, the one component the tablet split's detail
 * pane also mounts (`docs/SUBAGENT_COMPOSER.md` §6), so what the pane fetches,
 * draws and sends is documented there; this file owns only the route's chrome
 * and the child it names.
 *
 * **The header is the conversation header's size.** The child's label is the
 * title in `sessionHeaderTitle`'s style (via `BridgeThreadTitle`, the shared
 * drawing of it), with the crumb as its one muted line — the operator called the
 * 28 pt "Subagent" display title "way too large". The crumb names the parent and
 * the child's short job id because the reader arrived by tapping a row in the
 * parent's transcript: "Back" alone would leave them unsure which of several
 * children they are in, and a job id is the only stable name a child has.
 */
export default function Subagent() {
	const { id, jobId } = useLocalSearchParams<{ id: string; jobId: string }>();
	const sessionId = typeof id === "string" ? id : "";
	const routeChildId = typeof jobId === "string" ? jobId : "";
	const router = useRouter();
	const focused = useIsFocused();
	const runtime = useSessionRuntime(sessionId, focused);
	const compact = useCompactChrome();
	/* The relay's capability block, off the list frame (as the session screen
	 *  reads it): decides whether the child gets a composer at all. */
	const capabilities = useListState((state) => state.capabilities);

	/* THE CHILD THIS PAGE SHOWS. The route's id to begin with; a `resumed` ack
	 *  re-keys it to the new canonical id (`docs/SUBAGENT_COMPOSER.md` §3.5) so
	 *  the page, the draft slot and the SSE watch follow the live child without
	 *  a navigation. The ROUTE PARAM follows too (agent review round 1, m1 / design
	 *  D6): `setParams` rewrites the current entry in place — no push, no new
	 *  history row — so a reload, the web URL and a Back-then-forward land on the
	 *  live child instead of the cancelled one the old param named. The local
	 *  state is set as well so the remount does not wait a render on the param. */
	const [childId, setChildId] = useState(routeChildId);
	useEffect(() => {
		setChildId(routeChildId);
	}, [routeChildId]);
	const onReKey = useCallback(
		(next: string) => {
			setChildId(next);
			router.setParams({ jobId: next });
		},
		[router],
	);

	const openAgent = useCallback(
		(job: string) => {
			router.push(`/session/${sessionId}/agent/${job}`);
		},
		[router, sessionId],
	);

	/* The header names the child off the fetched DETAIL (the pane's read, handed
	 *  up), as it always did; the parent's roster row stands in until it lands. */
	const [detail, setDetail] = useState<SubagentDetail | null>(null);
	const row = runtime.projection?.subagents?.find(
		(candidate) => candidate.job_id === childId,
	);
	const label = detail?.label || row?.label || "";
	/** The parent's own name, from the projection this route shares with its parent. */
	const parentName =
		runtime.projection?.conversation_name ?? t("mobile.session.fallback_name");
	const title =
		label.length > 0 ? label : t("mobile.session.subagent.screen_title");
	/* The crumb: parent name, then the child's short id. Truncated in the
	   MIDDLE, so both ends survive at 200 % text — the two ends are what
	   distinguish one child from another. */
	const crumb = `${middleTruncate(parentName, 24)} › ${middleTruncate(childId, 12)}`;

	return (
		<Screen
			title={title}
			titleNode={<BridgeThreadTitle title={title} subtitle={crumb} />}
			compact={compact}
			testID={SCREEN.subagent}
			// The transcript owns its own scrolling, the same as the parent screen.
			scroll={false}
			headerLeading={
				<IconButton
					accessibilityLabel={backToParentLabel(
						runtime.projection?.conversation_name,
					)}
					testID={CONTROL.subagentBack}
					onPress={() => router.back()}
					icon={({ color, size }) => <BackIcon color={color} size={size} />}
				/>
			}
		>
			<SubagentPane
				/* Keyed on the child: a re-key is a NEW pane (fresh reader, fresh
				 *  composer slot), never one pane re-pointed with another child's
				 *  state still in its hooks. */
				key={`${sessionId}:${childId}`}
				sessionId={sessionId}
				jobId={childId}
				runtime={runtime}
				capabilities={capabilities}
				/* The screen's chrome decision, handed down so the child's composer
				 *  takes the compact form the session composer takes here (D2). */
				compact={compact}
				onOpenAgent={openAgent}
				onReKey={onReKey}
				onDetail={setDetail}
			/>
		</Screen>
	);
}
