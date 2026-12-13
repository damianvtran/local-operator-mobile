import { useCallback, useEffect, useRef, useState } from "react";
import { BackHandler, Text, View } from "react-native";
import { useStore } from "zustand";
import type { SessionSummary } from "@/contracts";
import { AsksSheet } from "@/features/session/components/asks-sheet";
import { composerCopy } from "@/features/session/composer";
import { SessionRow } from "@/features/sessions/session-row";
import { EmbeddedBridge } from "@/features/team-bridge/embedded";
import TeamBridgeListScreen from "@/features/team-bridge/list-screen";
import TeamBridgeReplyThreadScreen from "@/features/team-bridge/reply-thread-screen";
import TeamBridgeThreadScreen from "@/features/team-bridge/thread-screen";
import { t } from "@/i18n";
import { EmbeddedTeamBridgeProvider } from "@/team-bridge/provider";
import type { TeamBridgeDraft } from "@/team-bridge/thread-drafts";
import { CONTROL, SCREEN } from "@/ui/a11y";
import { Alert } from "@/ui/components/alert";
import { Button } from "@/ui/components/button";
import { Screen } from "@/ui/components/screen";
import type { Workspace } from "./access";
import { Conversation } from "./conversation";

type Page =
	| { kind: "sessions" }
	| { kind: "conversation"; sessionId?: string }
	| { kind: "directory" }
	| { kind: "thread" | "replies"; params: Record<string, string> };

/** Unlike a normal custom profile this scope cannot own the account router,
 * durable startup queue, push workers, warm cache or background refresh. All
 * screens share just this live generation. Its only navigation is local. */
export function LiveWorkspace({
	workspace,
	close,
}: {
	workspace: Workspace;
	close: () => void;
}) {
	const [pages, setPages] = useState<Page[]>([{ kind: "sessions" }]);
	const [drafts] = useState(() => new Map<string, TeamBridgeDraft>());
	const page = pages[pages.length - 1] ?? { kind: "sessions" };
	const push = (page: Page) => setPages((stack) => [...stack, page]);
	const back = useCallback(() => {
		if (pages.length === 1) close();
		else setPages((stack) => stack.slice(0, -1));
	}, [close, pages.length]);
	useEffect(() => {
		const subscription = BackHandler.addEventListener(
			"hardwareBackPress",
			() => {
				back();
				return true;
			},
		);
		return () => subscription.remove();
	}, [back]);
	if (page.kind === "sessions")
		return <Sessions workspace={workspace} push={push} />;
	if (page.kind === "conversation")
		return (
			<Conversation
				workspace={workspace}
				initialId={page.sessionId}
				back={back}
			/>
		);
	return (
		<EmbeddedTeamBridgeProvider value={workspace.bridge}>
			<EmbeddedBridge.Provider
				value={{
					drafts,
					back,
					// A blocked reply must skip its now-hidden parent conversation.
					directory: () =>
						setPages([{ kind: "sessions" }, { kind: "directory" }]),
					params: page.kind === "directory" ? {} : page.params,
					open(target) {
						const params =
							target.kind === "conversation"
								? { ...target }
								: { ...target, conversationId: "new" };
						push({ kind: "thread", params });
					},
					reply(target, compose) {
						// A first send in a DM changes its id from "new" to a real room.
						// Back from a reply must reopen that room, not create another DM.
						const { tenantId, conversationId } = target;
						setPages((stack) => [
							...stack.slice(0, -1),
							{ kind: "thread", params: { tenantId, conversationId } },
							{
								kind: "replies",
								params: { ...target, compose: compose ? "1" : "0" },
							},
						]);
					},
				}}
			>
				{page.kind === "directory" ? (
					<TeamBridgeListScreen />
				) : page.kind === "replies" ? (
					<TeamBridgeReplyThreadScreen />
				) : (
					<TeamBridgeThreadScreen key={JSON.stringify(page.params)} />
				)}
			</EmbeddedBridge.Provider>
		</EmbeddedTeamBridgeProvider>
	);
}

function Sessions({
	workspace,
	push,
}: {
	workspace: Workspace;
	push: (page: Page) => void;
}) {
	const { bridge, relay } = workspace;
	const unread = useStore(bridge.store, (state) => state.totalUnread);
	const [sessions, setSessions] = useState(workspace.list.sessions);
	const [questions, setQuestions] = useState(false);
	const [failed, setFailed] = useState(false);
	const [retry, setRetry] = useState(0);
	const [resuming, setResuming] = useState(false);
	const [resumeFailed, setResumeFailed] = useState(false);
	const current = useRef(true);
	useEffect(() => {
		current.current = true;
		if (retry) setFailed(false);
		void bridge.actions.refreshUnread();
		const stream = relay.sessionsStream({
			onFrame(frame) {
				if (frame.kind === "sessions") {
					setSessions(frame.data.sessions);
					setFailed(false);
				} else if (frame.kind === "malformed") setFailed(true);
			},
			onState({ state, lastEnd }) {
				if (
					state === "stalled" ||
					(state === "closed" && lastEnd !== "stopped")
				)
					setFailed(true);
			},
		});
		stream.connection.start();
		return () => {
			current.current = false;
			stream.stop();
		};
	}, [bridge, relay, retry]);
	const open = async (row: SessionSummary) => {
		if (resuming || failed) return;
		setResumeFailed(false);
		try {
			if (row.ended) {
				setResuming(true);
				const answer = await relay.resumeSession(row.session_id);
				if (answer.session_id !== row.session_id)
					throw new Error("Mismatched session");
			}
			if (current.current)
				push({ kind: "conversation", sessionId: row.session_id });
		} catch {
			setResumeFailed(true);
		} finally {
			setResuming(false);
		}
	};
	return (
		<Screen title={t("mobile.chrome.drawer.agents")} testID={SCREEN.sessions}>
			<View className="gap-3 pt-2">
				<Button
					testID={CONTROL.testWorkspaceNew}
					label={t("mobile.chrome.new_chat")}
					onPress={() => push({ kind: "conversation" })}
					disabled={resuming}
				/>
				<Button
					testID={CONTROL.teamBridgeNavigation}
					label={t("mobile.team_bridge.navigation.entry", { count: unread })}
					onPress={() => push({ kind: "directory" })}
					variant="outline"
					disabled={resuming}
				/>
				<Button
					testID={CONTROL.testWorkspaceQuestions}
					label={t("mobile.asks.title_fallback")}
					onPress={() => setQuestions(true)}
					variant="quiet"
					disabled={resuming}
				/>
				{failed && (
					<>
						<Alert severity="error">{composerCopy().continuationError}</Alert>
						<Button
							testID={CONTROL.testWorkspaceRetry}
							label={t("mobile.common.try_again")}
							onPress={() => setRetry((n) => n + 1)}
						/>
					</>
				)}
				{resumeFailed && (
					<Alert severity="error">
						{t("mobile.session_health.resume_refused")}
					</Alert>
				)}
				{resuming && (
					<Text className="text-body text-ink-muted">
						{t("mobile.common.loading")}
					</Text>
				)}
				{sessions.map((row) => (
					<SessionRow
						ephemeral
						key={row.session_id}
						session={row}
						section={row.section}
						now={Date.now()}
						selected={false}
						tagsAssignable={false}
						reserveLeading={false}
						onActivate={open}
					/>
				))}
			</View>
			<AsksSheet
				ephemeral
				canSettle={workspace.canMutate}
				visible={questions}
				onClose={() => setQuestions(false)}
				sessions={sessions}
				client={relay}
				onOpenConversation={(sessionId) => {
					setQuestions(false);
					const row = sessions.find((row) => row.session_id === sessionId);
					if (row) void open(row);
				}}
			/>
		</Screen>
	);
}
