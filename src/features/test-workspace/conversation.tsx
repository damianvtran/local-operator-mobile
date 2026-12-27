import { randomUUID } from "expo-crypto";
import { useCallback, useEffect, useRef, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import type {
	PromptImage,
	SessionProjection,
	SubagentDetail,
} from "@/contracts";
import { ReportResponse } from "@/features/safety/report-response";
import {
	readImageFrom,
	readPastedImages,
	readWebImageFile,
} from "@/features/session/attach";
import { Composer } from "@/features/session/components/composer";
import { PendingCard } from "@/features/session/components/pending-card";
import { TranscriptList } from "@/features/session/components/transcript-list";
import {
	chooseOp,
	composerControls,
	composerCopy,
} from "@/features/session/composer";
import { pendingView } from "@/features/session/pending";
import { projectedCommandIds } from "@/features/session/pending-echo";
import { streamingRowId } from "@/features/session/projection";
import { t } from "@/i18n";
import { type CommandBody, isRelayError, RelayError } from "@/relay";
import { CONTROL, SCREEN, SURFACE, subagentChipId } from "@/ui/a11y";
import { Alert } from "@/ui/components/alert";
import { BackButton } from "@/ui/components/back-button";
import { Button } from "@/ui/components/button";
import { Screen } from "@/ui/components/screen";
import { Sheet } from "@/ui/components/sheet";
import type { Workspace } from "./access";

type Instruction = Extract<CommandBody, { op: "prompt" | "steer" }>;

/** Use the actual relay projection and stock transcript, pending request and
 * composer. Never join the durable outbox or restore a draft written under a
 * different identity. New is local until the first explicit Send. */
export function Conversation({
	workspace,
	initialId,
	back,
}: {
	workspace: Workspace;
	initialId?: string;
	back: () => void;
}) {
	const { relay, models } = workspace;
	const [id, setId] = useState(initialId);
	const [projection, setProjection] = useState<SessionProjection | null>(null);
	const [retry, setRetry] = useState(0);
	const [offline, setOffline] = useState(false);
	const [draft, setDraft] = useState("");
	const [images, setImages] = useState<PromptImage[]>([]);
	const [busy, setBusy] = useState(false);
	const [attaching, setAttaching] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [modelOpen, setModelOpen] = useState(false);
	const [helper, setHelper] = useState<SubagentDetail | null>(null);
	const live = useRef(true);
	const sending = useRef(false);
	const revision = useRef(0);
	const draftRevision = revision.current;
	const instruction = useRef<Instruction | null>(null);
	const change = useCallback(() => {
		revision.current++;
		instruction.current = null;
		setError(null);
	}, []);
	const settle = useCallback(
		(sent: CommandBody) => {
			// Either the ack or the projection can arrive first. An edit (even
			// back to the same text) detaches the old receipt from this draft.
			if (instruction.current !== sent) return;
			change();
			setDraft("");
			setImages([]);
		},
		[change],
	);
	const streaming = projection?.streaming === true;
	const pending = projection?.pending;
	const model =
		projection?.model_label ||
		models.models[0]?.name ||
		models.default?.selector ||
		t("mobile.session.sheet_title.model");
	useEffect(() => {
		live.current = true;
		return () => {
			live.current = false;
		};
	}, []);
	useEffect(() => {
		if (!id) return;
		if (retry) setProjection(null);
		const stream = relay.sessionStream(id, {
			onFrame(frame) {
				if (frame.kind === "projection" && frame.data.session_id === id) {
					const sent = instruction.current;
					if (
						sent &&
						projectedCommandIds(frame.data.transcript).has(sent.command_id)
					)
						settle(sent);
					setProjection(frame.data);
					setOffline(false);
				} else if (
					frame.kind !== "ignorable" &&
					frame.kind !== "location_prompt"
				)
					setOffline(true);
			},
			onState({ state, lastEnd }) {
				if (
					state === "stalled" ||
					(state === "closed" && lastEnd !== "stopped")
				)
					setOffline(true);
			},
		});
		stream.connection.start();
		return () => stream.stop();
	}, [id, relay, retry, settle]);

	const dispatch = async (command: CommandBody) => {
		if (sending.current || offline || !live.current || !workspace.canMutate())
			return;
		sending.current = true;
		const sent = revision.current;
		setBusy(true);
		setError(null);
		let session = id;
		try {
			if (!session) {
				if (command.op !== "prompt") return;
				const created = await relay.startSession({});
				if (!live.current) return;
				session = created.session_id;
				setId(session);
				if (revision.current !== sent) return;
			}
			const ack = await relay.command(session, command);
			if (ack.refused) throw new RelayError("rejected", "Command refused");
			settle(command);
		} catch (cause) {
			// An edit or a projected receipt already superseded this attempt.
			if (revision.current !== sent) return;
			// Only a definitive refusal of this instruction releases its UUID.
			// Invalidate old Send callbacks, but keep the draft and attachments.
			if (
				session &&
				instruction.current === command &&
				isRelayError(cause) &&
				cause.envelope === "clear"
			)
				change();
			setError(composerCopy().continuationError);
		} finally {
			sending.current = false;
			setBusy(false);
		}
	};
	const attach = async (read: () => Promise<(PromptImage | null)[]>) => {
		if (attaching || busy) return;
		setAttaching(true);
		try {
			const added = (await read()).filter((p): p is PromptImage => !!p);
			if (!added.length) return;
			// The synthetic relay counts and discards at most four PNG/JPEG/GIF
			// images per prompt. Never silently discard a picked image on send.
			if (images.length + added.length > 4) {
				setError(t("mobile.team_bridge.attachment.limit", { count: 4 }));
				return;
			}
			if (
				added.some(
					(p) =>
						!["image/jpeg", "image/png", "image/gif"].includes(p.mime_type),
				)
			)
				throw new Error("Unsupported image");
			change();
			setImages((previous) => [...previous, ...added]);
		} catch {
			setError(composerCopy().attachError);
		} finally {
			setAttaching(false);
		}
	};
	const send = () => {
		if (
			pending ||
			attaching ||
			sending.current ||
			offline ||
			!workspace.canMutate() ||
			draftRevision !== revision.current ||
			(!draft.trim() && !images.length)
		)
			return;
		// While delivery is unknown, retry the entire original body and UUID
		// even if streaming ended. Only a fresh Send chooses the current op.
		const command: Instruction = instruction.current ?? {
			op: chooseOp(streaming),
			command_id: randomUUID(),
			text: draft.trim(),
			input_mode: "typed",
			...(images.length ? { images } : {}),
		};
		instruction.current = command;
		void dispatch(command);
	};
	const openHelper = async (job: string) => {
		if (!id) return;
		try {
			setHelper(await relay.agentDetail(id, job));
		} catch {
			setError(composerCopy().continuationError);
		}
	};
	const controls = composerControls({
		connected: !offline && (!id || !!projection),
		streaming,
		sending: busy,
		hasDraft: !!draft.trim(),
		hasImages: images.length > 0,
		ended: !!projection?.ended,
		envelopePending: false,
	});
	return (
		<Screen
			title={projection?.conversation_name || t("mobile.chrome.new_chat")}
			compact
			scroll={false}
			testID={SCREEN.session}
			headerLeading={<BackButton onPress={back} testID={CONTROL.sessionBack} />}
		>
			<View className="flex-1">
				{offline ? (
					<>
						<Alert severity="error">{composerCopy().continuationError}</Alert>
						<Button
							testID={CONTROL.testWorkspaceRetry}
							label={t("mobile.common.try_again")}
							onPress={() => setRetry((n) => n + 1)}
						/>
					</>
				) : null}
				{projection ? (
					<TranscriptList
						ephemeral
						testID={SURFACE.sessionTranscript}
						sessionId={projection.session_id}
						entries={projection.transcript}
						streamingRowId={streamingRowId(projection)}
						turnLive={streaming}
						onOpenAgent={openHelper}
					/>
				) : (
					<View className="flex-1 justify-center">
						<Text className="text-body text-center text-ink-muted">
							{id
								? t("mobile.common.loading")
								: t("mobile.chrome.home.greeting")}
						</Text>
					</View>
				)}
				{projection?.subagents.map((agent) => (
					<Button
						key={agent.job_id}
						variant="quiet"
						testID={subagentChipId(agent.job_id)}
						label={agent.label}
						onPress={() => void openHelper(agent.job_id)}
					/>
				))}
				{pending && projection ? (
					<ScrollView className="shrink" keyboardShouldPersistTaps="handled">
						<PendingCard
							key={pending.request_id}
							allowRemember={false}
							busy={busy || offline}
							error={error}
							view={pendingView({
								pending,
								sessionKind: projection.kind,
								ended: projection.ended,
								pendingCount: projection.pending_count,
								computerLabel: t("mobile.test_workspace.title"),
								cwd: projection.cwd,
							})}
							onApprove={() =>
								void dispatch({
									op: "approval_answer",
									request_id: pending.request_id,
									approved: true,
									remember: false,
								})
							}
							onDeny={() =>
								void dispatch({
									op: "approval_answer",
									request_id: pending.request_id,
									approved: false,
									remember: false,
								})
							}
							onAnswer={(value) =>
								void dispatch({
									op: "ask_answer",
									request_id: pending.request_id,
									value,
									question_index: pending.question_index,
								})
							}
						/>
					</ScrollView>
				) : (
					<Composer
						testID={SURFACE.sessionComposer}
						controls={controls}
						draft={draft}
						onDraftChange={(value) => {
							change();
							setDraft(value);
						}}
						images={images}
						onRemoveImage={(index) => {
							change();
							setImages((all) => all.filter((_, i) => i !== index));
						}}
						onAttach={(source) =>
							void attach(async () => [await readImageFrom(source)])
						}
						onPasteFile={(file) =>
							void attach(async () => [await readWebImageFile(file)])
						}
						onPasteImages={(uris) => void attach(() => readPastedImages(uris))}
						attaching={attaching}
						onSend={send}
						onRetry={send}
						onStop={() => void dispatch({ op: "abort" })}
						stopInert={busy}
						retainedMessage={null}
						notice={null}
						error={error}
						onDismissError={() => setError(null)}
						queuedCount={projection?.queued_count ?? 0}
						modelChip={{
							kind: "value",
							text: model,
							accessibilityLabel: t("mobile.session.chip.model_label", {
								model,
							}),
						}}
						onOpenRunSettings={() => setModelOpen(true)}
					/>
				)}
			</View>
			<Sheet
				visible={modelOpen}
				title={t("mobile.session.sheet_title.model")}
				onClose={() => setModelOpen(false)}
			>
				<Text className="text-body text-ink">{model}</Text>
			</Sheet>
			{helper && (
				<Sheet visible title={helper.label} onClose={() => setHelper(null)}>
					<Text className="text-body text-ink-muted">{helper.prompt}</Text>
					<Text className="text-body text-ink">{helper.result_text}</Text>
					<ReportResponse text={helper.result_text} rowId={helper.job_id} />
				</Sheet>
			)}
		</Screen>
	);
}
