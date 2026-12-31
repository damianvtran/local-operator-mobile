import {
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { Platform } from "react-native";
import {
	getStartupAuthorization,
	subscribeStartupAuthorization,
} from "@/connection/startup-authorization";

import type { Capabilities, PromptImage, SlashCommand } from "@/contracts";
import type { CloudDelivery } from "@/features/cloud-session/cloud-delivery";
import {
	planApprovalFailure,
	readLocalApprovalAuthority,
	submitApprovalAnswer,
} from "@/features/operator-pairing/approval";
import {
	readImagesFrom,
	readPastedImages,
	readWebImageFile,
} from "@/features/session/attach";
import { createAttachLatch } from "@/features/session/attach-latch";
import type { AttachSource, PasteVia } from "@/features/session/attach-rule";
import {
	acknowledgedCurrentDraft,
	ambiguousMessage,
	attachFailureLine,
	chooseOp,
	composerControls,
	composerCopy,
	endedPromptSendable,
	pasteNothingLine,
	receiptForError,
	type VisitMode,
} from "@/features/session/composer";
import {
	clearDraft,
	readDraft,
	writeDraft,
} from "@/features/session/device-storage";
import { envelopeStoreFor } from "@/features/session/envelope-store";
import { healthCopy } from "@/features/session/health-copy";
import type {
	InlineReplies,
	ReplyEditor,
} from "@/features/session/inline-replies";
import {
	outbox as relayOutbox,
	useOutboxEntry,
} from "@/features/session/outbox";
import {
	type EchoDraft,
	earlierNotSentMessage,
	earlierWentThroughNotice,
	markPendingEchoAccepted,
	type PaintedEcho,
	paintPendingEcho,
	putBackPendingEcho,
	unpaintPendingEcho,
	withdrawPendingEcho,
} from "@/features/session/pending-echo";
import type { SessionRelaySource } from "@/features/session/relay-source";
import { afterPhotoPaint } from "@/features/session/send-paint";
import { sendSlashCommand } from "@/features/session/send-slash";
import {
	skippedSkillsNotice,
	wantsSkillExpansion,
} from "@/features/session/skills/skill-send";
import {
	isBareModelCommand,
	parseKnownSlashDraft,
} from "@/features/session/slash";
import { stopTurn, useTurnStopping } from "@/features/session/turn-stop";
import { useCameraVisit } from "@/features/session/use-camera-visit";
import {
	type DictationState,
	useDictation,
} from "@/features/session/use-dictation";
import { isStoredSettingsRefusal } from "@/features/session/use-stored-model";
import { t } from "@/i18n";
import { haptic } from "@/lib/haptics";
import {
	type ContinuationEnvelope,
	isRelayError,
	RelayError,
	type SendResult,
} from "@/relay";
import {
	type ChildDelivery,
	type ChildTarget,
	composerSlot,
} from "@/relay/retry-envelope";
import {
	annotationForSend,
	applyEdit,
	computeEdit,
	type DictationProvenance,
	emptyProvenance,
	joinDraft,
	noteDictation,
	resetOnEmptyDraft,
	resetOnSessionSwitch,
} from "@/stt/dictation";
import { TRANSCRIBE_ERROR_TTL_MS } from "@/stt/dictation-machine";

/* Stable empty fallback: a new array per render would invalidate `runSend`. */
const EMPTY_COMMANDS: readonly SlashCommand[] = [];

/**
 * The composer's state, and the one rule it exists to keep: **a typed instruction
 * whose delivery is unknown is never silently dropped.**
 *
 * `holdNew` before the request and `settle` after it is the whole design. The
 * envelope store mints the UUID once — the identity of those exact bytes — and
 * every later attempt replays them under that same id, so the runtime's durable
 * ledger de-duplicates a retry that a lost acknowledgement made necessary. Minting
 * a fresh id on a retry is the duplicate this exists to prevent
 * (`docs/relay/contract.md` § 5.1).
 *
 * The draft is a separate thing from the envelope on purpose, and the difference is
 * what `C5` turns on: a `401` clears every envelope (the identity that owned them is
 * gone) and clears NO draft (the reader's unfinished sentence is theirs, and
 * deleting it on an auth blip is the failure the shipped client's rule names).
 */
export interface ComposerState {
	draft: string;
	/** Whether the persisted draft for THIS session has been read yet. The restore
	 *  below is asynchronous, so `draft === ""` is true both for "nothing was
	 *  written" and for "not read yet"; a caller that needs to know the draft is
	 *  EMPTY (the asks sheet's auto-open must not open over a restored draft) has
	 *  to ask this first. It is `false` from the render in which the session id
	 *  changes until that session's read lands. */
	draftReady: boolean;
	setDraft: (text: string) => void;
	images: PromptImage[];
	addImage: (image: PromptImage) => void;
	removeImage: (index: number) => void;
	clearImages: () => void;
	/** Explicit editor-only actions: never discard a retained instruction or queue. */
	clearUnsentDraft: () => void;
	/** Puts back a draft and its attachments that Clear just took (the Undo). */
	restoreDraft: (text: string, images: PromptImage[]) => void;
	dismissError: () => void;
	/** Hides the photo-limit line only (`attachNotice`); never an error. */
	dismissAttachNotice: () => void;
	/** Opens the chosen attach source and adds the picked image. A cancel adds
	 *  nothing and says nothing; a failed read says so on the composer's error
	 *  line; a paste that found no image reports the outcome there too. */
	attach: (source: AttachSource, via?: PasteVia) => void;
	/** A web paste event's image file, read and attached. The composer's listener
	 *  hands the raw file here so the read and its failure copy live beside the
	 *  pickers' own. */
	pasteFile: (file: File) => void;
	/** Images pasted into the message field on a phone (`paste-image-field.tsx`). */
	pasteImages: (uris: string[]) => void;
	/** A picker is open or an image is being read. */
	attaching: boolean;
	/** Attach was pressed: a pick still in flight is not on screen, so it stops
	 *  holding the composer (`createAttachLatch().abandon`, native only). */
	abandonAttach: () => void;
	/** The instruction retained under an unknown outcome, or `null`. */
	retained: ContinuationEnvelope | null;
	sending: boolean;
	/** True when the × clear must stay disabled: an attachment read or a durable
	 *  prompt/retry in flight. A slash command in flight does not block it. */
	clearBlocked: boolean;
	/** Counts ACCEPTED sends (a prompt, or a typed slash op). The transcript snaps
	 *  to the end on a change of this, not of `sending`: that flag is also true
	 *  while Approve/Deny, an ask answer, a retry or a slash TAP is in flight, and
	 *  none of those is a message leaving this composer (code review round 1, R2). */
	sendMark: number;
	/** The approval whose typed authority refusal needs this phone's pairing.
	 * Keyed by request id so a new card never inherits the previous card's remedy. */
	authorityRequestId: string | null;
	/** `null` when nothing is wrong; a sentence otherwise. */
	error: string | null;
	/** A photo-limit line from a library pick that was trimmed or refused. Not a
	 *  failure: the photos that fit ARE attached, so it never shares `error`'s
	 *  channel (danger ink, assertive live region). */
	attachNotice: string | null;
	/** A definitive acknowledgement of an EDITED draft: a success, not an error. */
	notice: string | null;
	controls: ReturnType<typeof composerControls>;
	send: () => void;
	/** Replays the retained instruction under its own UUID. */
	retry: () => void;
	/** A pending row kept as `not sent` returns to its own editor. Ordinary
	 * instructions go ahead of the draft; literal replies never merge into it. */
	putBack: (commandId: string) => void;
	/** The turn interrupt. Resolves whether the request reached the relay — see
	 *  the implementation; callers that ignore the value are unaffected. */
	stop: () => Promise<boolean>;
	/** Withdraws a QUEUED steer by its command id before the turn consumes it
	 *  (`recall_steer`; `child_recall` for a child, `docs/SUBAGENT_COMPOSER.md`
	 *  §3.3). Resolves whether the relay took the recall; a refusal is stated on
	 *  the composer's error line. No row offers it yet — the parent's composer
	 *  never had one either — so it is the hook's affordance for the row that will. */
	recall: (commandId: string) => Promise<boolean>;
	/** A stop is pending for this session's turn (`turn-stop.ts`): every Stop
	 *  control on the screen dims on it, and a repeat tap on any is a no-op. */
	stopping: boolean;
	answerApproval: (
		requestId: string,
		approved: boolean,
		remember: boolean,
	) => void;
	answerAsk: (requestId: string, value: string, questionIndex: number) => void;
	/** The voice mic, if this relay and build can record (see `stt/capability.ts`). */
	voice: DictationState;
	/** Whether the current unsent draft window contains dictated speech
	 *  (derived from sticky dictation provenance, preserved across Clear → Undo
	 *  and composer remounts). */
	hasDictatedText: boolean;
}

/**
 * The CHILD a composer addresses, when it is a subagent's composer
 * (`docs/SUBAGENT_COMPOSER.md` §3.1, §6). Read off the parent's SSE row by
 * `useSubagentRuntime`, never guessed: `live` decides whether Stop is a pause
 * and whether a send carries `resume` — the EXPLICIT wake of a settled child,
 * which a stale snapshot must not set on its own (§8 risk).
 */
export interface ComposerChild {
	jobId: string;
	/** Running or queued and accepting input without a resume. */
	live: boolean;
	/** Settled or paused: a send relaunches it (`resume: true`). */
	resumable: boolean;
	/** The busy-delivery channel the send/steer control chose. */
	delivery: ChildDelivery;
	/** `provider/model_id` a RESUME should relaunch under, when the reader picked
	 *  one on a settled child (live children take `child_set_model` instead). */
	resumeModel?: string | null;
	/** A `resumed` outcome minted a NEW job id: the page re-keys itself, the
	 *  draft and the watch to it (§3.5). */
	onResumed?: (jobId: string, resumedFrom: string | null) => void;
}

/**
 * Whether a child send's receipt relaunched the child under a NEW id (§3.5):
 * `outcome: "resumed"` AND a job id other than the one pressed. A `resume: true`
 * on a child that was live after all answers `injected` under the same id, and
 * is an ordinary send. Exported for the hook's tests; the two call sites (send
 * and retry) share it so the re-key and the echo rule cannot drift apart.
 */
export const resumedToNewChild = (
	result: SendResult,
	pressedJobId: string | undefined,
): result is SendResult & { child: NonNullable<SendResult["child"]> } =>
	result.child !== undefined &&
	result.child.outcome === "resumed" &&
	result.child.jobId !== pressedJobId;

export const useComposer = (input: {
	sessionId: string;
	/** Set for a SUBAGENT's composer: every per-session store below keys on the
	 *  compound slot `${sessionId}#${jobId}` (`composerSlot`), so a child's draft,
	 *  envelope, pending echo and stop latch never cross-wire with the parent's or
	 *  a sibling's; the parent's slot stays its bare session id, so every stored
	 *  draft keeps its identity. Sends travel as `child_input` on the parent's
	 *  route (`send-command.ts`). */
	child?: ComposerChild | null;
	source: SessionRelaySource;
	cloud?: { slot: string; delivery: CloudDelivery | null; starting: boolean };
	streaming: boolean;
	ended: boolean;
	/** The screen shows the warm-cache frame (`runtime.hydrated`). Every send
	 *  path refuses while it is true, not just the primary's paint: a cached
	 *  frame must never be sendable (PR #246 R1/Q1-1). Optional so hosts that
	 *  never hydrate (the provisional editor) need not pass it. */
	cached?: boolean;
	/** Retained rows on Back aren't authority to start a new prompt or steer.
	 *  The editor and an already admitted, immutable Retry keep their own leases. */
	awaitingVisit?: boolean;
	/** Whether this route currently holds screen focus. Defaults to true for
	 * hosts that never navigate away without unmounting (e.g. inline editors). */
	focused?: boolean;
	/** Focused route visit; a retained but blurred route passes null. */
	attachmentVisit?: object | null;
	/** A captured press must still belong to this visit. Cold prompt/slash may
	 *  run without a projection; a steer or turn control cannot. */
	canActOnVisit?: (mode?: VisitMode) => boolean;
	/** Apply a stored conversation's model intent before admitting any message.
	 * A failure leaves the editor and envelope untouched; this runs inside the
	 * existing in-flight guard, so double taps cannot duplicate the reopen. */
	beforeSend?: (ready?: Promise<boolean>) => Promise<void>;
	/** Every failed send or retry, with what it threw (including `beforeSend`'s
	 *  own failure), BEFORE the composer words it. `useStoredModel.sendFailed`
	 *  reads it to disarm the reopen hand-off when the waking prompt was refused
	 *  outright (PR #466 MAJOR-1); the composer itself does not act on it. */
	onSendFailed?: (failure: unknown) => void;
	/** The relay's capability block, off the list frame. Decides whether a mic
	 *  exists at all (`capabilities.stt`, absence = unavailable). */
	capabilities: Capabilities | null | undefined;
	/** Bumped by the screen when a pending card needs the draft left alone. */
	onSent?: () => void;
	/** Non-null when this conversation cannot run slash commands from here (a
	 *  remote relay that does not forward `slash`, PR #271 R1-1/U2): a typed
	 *  `/command` is refused with this sentence and NOTHING is sent, instead of
	 *  a guaranteed `409 remote_unsupported`. The draft is kept. */
	slashRefusal?: null | string;
	/** The relay licenses `$skill` expansion for THIS conversation
	 *  (`capabilities.skill_invocation` and a local conversation). Off, no send
	 *  ever carries `expand_skills`. */
	expandSkills?: boolean;
	/** The relay's slash-command catalogue the phone holds (`GET /api/commands`).
	 *  Only a leading `/word` naming a command here (or an alias) runs as a
	 *  command; anything else is ordinary prose. Empty until the read lands, so
	 *  an unloaded `/word` sends as text rather than being held. */
	commands?: readonly SlashCommand[];
	/** Open this conversation's existing model picker. */
	onOpenModel?: () => void;
	/** Optional overlay; never replaces or persists over the ordinary editor. */
	reply?: ReplyEditor | null;
	/** A refused or discarded reply stays literal, even after a relaunch. */
	restoreReply?: InlineReplies["restore"];
	/** An adopted provisional editor keeps its identity while this host adds the
	 * normal session actions, dictation and slash controls around it. */
	editor?: {
		draft: string;
		images: PromptImage[];
		setDraft(text: string): void;
		setImages(
			value: PromptImage[] | ((current: PromptImage[]) => PromptImage[]),
		): void;
	};
}): ComposerState => {
	// `onSent` is destructured rather than kept as `input`: an object prop in a
	// dependency array is a new identity every render, which makes every
	// `useCallback` below it pointless.
	const { sessionId, source, streaming, ended, capabilities, onSent } = input;
	const child = input.child ?? null;
	const jobId = child?.jobId ?? null;
	/* THE ONE KEY every per-session store takes (§8 risk: a single missed
	 * `sessionId` key silently cross-wires parent and child drafts). Wire calls
	 * keep `sessionId`; storage and latches take `slot`. */
	const cloud = input.cloud;
	const slot = cloud?.slot ?? composerSlot(sessionId, jobId);
	const delivery = cloud?.delivery;
	const starting = cloud?.starting === true;
	const outbox = delivery?.queue ?? relayOutbox;
	/* A child's snapshot facts, as refs: the send reads them at PRESS time, and
	 * the resume decision must be the frame the reader saw when they pressed, not
	 * one a repaint landed between admission and acknowledgement. */
	const childRef = useRef(child);
	childRef.current = child;
	/* A child composer has no slash commands: the relay's slash route is the
	 * PARENT's, and a `/model` typed at a child must reach the child's model
	 * sheet, not run on the root. Typed slash text goes to the child verbatim. */
	const slashRefusal = jobId !== null ? null : (input.slashRefusal ?? null);
	const expandSkills = input.expandSkills === true;
	const commands = input.commands ?? EMPTY_COMMANDS;
	const onOpenModel = input.onOpenModel;
	const cached = input.cached === true;
	const awaitingVisit = input.awaitingVisit === true;
	const canActOnVisit = input.canActOnVisit;
	const beforeSend = input.beforeSend;
	const onSendFailed = input.onSendFailed;
	const endpoints = cloud && !delivery ? null : source.endpoints;
	// No Cloud decision endpoint or signing challenge is implemented. Even a
	// stale or programmatic callback must not start a local authority flow.
	const decisionEndpoints = cloud ? null : endpoints;
	const authorization = useSyncExternalStore(
		subscribeStartupAuthorization,
		getStartupAuthorization,
		getStartupAuthorization,
	);
	const scope = cloud ? null : (authorization?.scope ?? null);
	const storageIdentity = JSON.stringify([scope, slot]);
	const currentStorage = useRef(storageIdentity);
	currentStorage.current = storageIdentity;
	const slashVisit = useRef({ identity: storageIdentity, token: {} });
	if (slashVisit.current.identity !== storageIdentity)
		slashVisit.current = { identity: storageIdentity, token: {} };
	const slashVisitToken = slashVisit.current.token;
	const editor = input.editor;
	const reply = input.reply ?? null;
	const replyRef = useRef({
		identity: reply?.identity,
		revision: reply?.revision,
	});
	const matchesReply = useCallback(
		(snapshot: ReplyEditor | null) =>
			snapshot?.identity === replyRef.current.identity &&
			snapshot?.revision === replyRef.current.revision,
		[],
	);
	// A live attempt can identify the exact card for an ack or a put-back.
	// After remount the envelope proves only that the text must stay literal.
	const replyAttempt = useRef<{ id: string; editor: ReplyEditor } | null>(null);
	useLayoutEffect(() => {
		replyRef.current = { identity: reply?.identity, revision: reply?.revision };
		return () => {
			replyRef.current = { identity: undefined, revision: undefined };
		};
	}, [reply]);
	useLayoutEffect(
		() => () => {
			replyAttempt.current = null;
		},
		[],
	);

	/* ONE store per session, shared process-wide: two instances on one session
	 * would each mint an id for the same typed instruction, which is the duplicate
	 * POST the retry envelope exists to prevent. See `envelope-store.ts`. */
	const envelopeStore = delivery?.envelopes ?? envelopeStoreFor(slot, scope);

	const [privateDraft, setPrivateDraft] = useState("");
	// Mask the submitted editor immediately, without persisting an empty
	// replacement before the retry envelope is held. Edits during that gap
	// belong to the next message, even if they repeat the previous caption.
	const [preparing, setPreparing] = useState<string | null>(null);
	const masked = preparing === storageIdentity;
	const draft = masked ? "" : (editor?.draft ?? privateDraft);
	/* Keyed by the session it was read for, not a bare boolean: a session switch
	 * re-points this hook without remounting it, and a boolean left `true` from the
	 * previous session would read the NEW session's still-unread draft as known.
	 * Comparing ids makes the re-arm structural for the render in which the id
	 * changes (before any effect has run); the restore effect below ALSO clears it
	 * beside the draft, so a hook re-pointed A -> B -> A while B's read is still
	 * pending cannot find the key still equal to `A` and report an unread draft as
	 * known (agent review round 1, R4). That sequence is unreachable in this app -
	 * every cross-conversation navigation mounts a fresh screen - which is why the
	 * clear is a one-line belt, not a repair of a seen defect. */
	const [draftReadFor, setDraftReadFor] = useState<string | null>(null);
	const [privateImages, setPrivateImages] = useState<PromptImage[]>([]);
	const images = masked ? [] : (editor?.images ?? privateImages);
	/* Both writers stay STABLE while targeting whichever surface currently owns the
	 * bytes. A plain `editor?.setter ?? setState` changes identity on every render,
	 * which both invalidates the memoized callbacks below and can write through a
	 * stale editor after adoption — the one handoff that must not lose a keystroke. */
	const editorRef = useRef(editor);
	editorRef.current = editor;
	const imagesRefForWrite = useRef(images);
	imagesRefForWrite.current = images;
	const maskRef = useRef(masked);
	maskRef.current = masked;
	const setDraftState = useCallback((text: string) => {
		const owner = editorRef.current;
		if (maskRef.current) {
			maskRef.current = false;
			setPreparing(null);
			if (owner) owner.setImages([]);
			else setPrivateImages([]);
		}
		if (owner === undefined) setPrivateDraft(text);
		else owner.setDraft(text);
	}, []);
	const setImages = useCallback(
		(next: PromptImage[] | ((current: PromptImage[]) => PromptImage[])) => {
			const current = maskRef.current
				? []
				: (editorRef.current?.images ?? imagesRefForWrite.current);
			if (maskRef.current) setDraftState("");
			const value = typeof next === "function" ? next(current) : next;
			const owner = editorRef.current;
			if (owner === undefined) setPrivateImages(value);
			else owner.setImages(value);
		},
		[setDraftState],
	);
	/* `error` and `authorityRequestId` live in ONE state value so the Pair remedy
	 * can never point at a different card's older refusal than the message on
	 * screen (round 2 D1: independent states let card B's error inherit card A's
	 * `authorityRequestId`). `setError` keeps the same signature as before; a
	 * changed non-null message clears the remedy, and a functional update that
	 * returns the unchanged message keeps it. */
	const [errorState, setErrorState] = useState<{
		message: string;
		authorityRequestId: string | null;
	} | null>(null);
	const error = errorState?.message ?? null;
	const authorityRequestId = errorState?.authorityRequestId ?? null;
	const setError = useCallback(
		(next: string | null | ((current: string | null) => string | null)) => {
			setErrorState((current) => {
				const currentMessage = current?.message ?? null;
				const message =
					typeof next === "function" ? next(currentMessage) : next;
				if (message === null) return null;
				if (message === currentMessage) return current;
				return { message, authorityRequestId: null };
			});
		},
		[],
	);
	const errorStateRef = useRef(errorState);
	errorStateRef.current = errorState;
	const composerFocused = input.focused ?? true;
	const wasComposerFocusedRef = useRef(composerFocused);
	const pairVisitRef = useRef<{
		refusal: { requestId: string; message: string } | null;
		before: ReturnType<typeof readLocalApprovalAuthority>;
	} | null>(null);
	const [retained, setRetained] = useState<ContinuationEnvelope | null>(null);
	/* The outbox's send for this session, if it owns one. While it does, the
	 * primary stays disabled (one unresolved instruction per session, as for a
	 * retained envelope) and the row — not the composer — carries the state. */
	const outboxEntry = useOutboxEntry(slot, outbox);
	const outboxOwns = outboxEntry !== null;
	useEffect(() => {
		/* The host resumed a held envelope after this composer read it on mount:
		 * drop the stale retained-retry card, the outbox is the retry now. */
		if (!outboxOwns) return;
		setRetained(null);
		setError((current) =>
			current === composerCopy().retainedError ? null : current,
		);
	}, [outboxOwns, setError]);
	const [sending, setSending] = useState(false);
	/* ONE armed draft (#549): a second message the reader pressed send on while
	 * the first was still in its healthy first attempt. It writes nothing and
	 * mints no id — the text simply stays in the field (so it is also the
	 * persisted draft: an app kill or a session switch loses nothing) and goes
	 * out as an ordinary send once the first is acknowledged. The outbox keeps
	 * its ONE-send-per-conversation rule; there is no queue here. A child's
	 * composer and a reply editor never arm. */
	const queueable = child === null && !reply;
	/* The id of the first send the RELAY acknowledged, recorded where the outbox
	 * says so (`delivered`, or `onBackgroundAccepted` for a send that waited and
	 * then landed) and nowhere else. The pending row is NOT evidence of it: the
	 * transcript projects the command's own row at admission, seconds before the
	 * acknowledgement reaches the phone, and that withdraws the row. */
	const [ackedFirstId, setAckedFirstId] = useState<string | null>(null);
	const [armedDraft, setArmedDraft] = useState<{
		slot: string;
		text: string;
		images: PromptImage[];
		/* The in-flight send's command id, captured when the reader armed: the
		 * drain reads THIS send's echo, never an earlier message's. */
		firstId: string;
	} | null>(null);
	/* Derived, so editing, switching or discarding disarms in the same render the
	 * words change: no stale armed state can ever send different text. */
	const armed =
		queueable &&
		armedDraft !== null &&
		armedDraft.slot === slot &&
		acknowledgedCurrentDraft(armedDraft, { text: draft, images });
	/* Bumped where a send is ADMITTED and nowhere else — see the prop's doc. */
	const [sendMark, setSendMark] = useState(0);
	// A captured Send is spent at admission, including the gap before React
	// commits the acknowledgement and retires the editor.
	const admitted = useRef(0);
	/* The same guard as `sending`, but synchronous. React state is what DISABLES the
	 * controls; it is not visible to a second event in the same frame, and a double
	 * tap on a slash row arrives exactly there — measured: two taps in one tick put
	 * two commands on the wire while every control rendered as disabled. A ref is
	 * read and written within the tick, so the second tap is refused rather than
	 * deduplicated afterwards. (The envelope path has the relay's `already admitted`
	 * for the same hazard; a slash command carries no id to deduplicate on, so here
	 * it must not be sent twice at all.) */
	const inFlight = useRef(false);
	/* True while the in-flight send is a slash command. The reader may clear the
	 * field while a slash command is hung: nothing durable is at stake (no id to
	 * replay) and refusing the clear left the composer untappable behind a dead
	 * request for up to the transport's deadline. */
	const slashInFlight = useRef(false);
	/* Ownership token for the current send. A clear during a hung slash command
	 * abandons that send by bumping this, so its late reply or finally cannot
	 * release or repaint the next message's state. */
	const sendToken = useRef(0);
	const [slashSending, setSlashSending] = useState(false);
	const priorSlashVisit = useRef(slashVisit.current.token);
	useLayoutEffect(() => {
		if (priorSlashVisit.current === slashVisitToken) return;
		priorSlashVisit.current = slashVisitToken;
		if (slashInFlight.current) {
			sendToken.current += 1;
			slashInFlight.current = false;
			inFlight.current = false;
			setSlashSending(false);
			setSending(false);
		}
	}, [slashVisitToken]);
	const [notice, setNotice] = useState<string | null>(null);
	const [attachNotice, setAttachNotice] = useState<string | null>(null);
	/* Whether the notice painted is the skipped-skill receipt. It describes the
	 * message just SENT, so the first keystroke of the next draft clears it —
	 * left up, it would read as a statement about the new draft. A ref: it gates a
	 * clear and never renders. */
	const skipNotice = useRef(false);
	const [attaching, setAttaching] = useState(false);
	/* Busy from a pick's start until it settles; only a pick the attach
	 *  handoff's fallback launched can be released early (`attach-latch.ts`). */
	const attachLatch = useRef(createAttachLatch(setAttaching)).current;

	/* The draft window's provenance (design §2.1): sticky per window, reset by an
	 * empty draft. `hasDictatedText` mirrors `sawDictation` for the Long Transcript
	 * Card so composer remounts and Clear → Undo preserve dictation provenance. */
	const provenanceRef = useRef<DictationProvenance>(emptyProvenance());
	const clearedProvenanceRef = useRef<DictationProvenance | null>(null);
	const [hasDictatedText, setHasDictatedText] = useState(false);

	/* Mirrors of the two values an in-flight send has to compare AFTER it returns:
	 * the reader may have edited the draft while the request was out, and the
	 * comparison decides whether the acknowledgement clears it. */
	const draftRef = useRef(draft);
	draftRef.current = draft;
	/* The line under the field as last painted (`controls` is computed below
	 * `send`, so the press reads it through a ref). */
	const disabledReasonRef = useRef<string | null>(null);
	const imagesRef = useRef(images);
	imagesRef.current = images;

	/* The draft is loaded per session and written through on every keystroke. A
	 * write per keystroke is the price of surviving an app kill, and it is a single
	 * small string: the envelope path — the one that can be megabytes — is the one
	 * that writes once per send instead. */
	useEffect(() => {
		let cancelled = false;
		setPrivateDraft("");
		setDraftReadFor(null);
		setPrivateImages([]);
		setError(null);
		pairVisitRef.current = null;
		setNotice(null);
		setAttachNotice(null);
		/* The draft window RESTARTS here too. The route carries no `getId`/`key` on
		 * `id`, so this hook instance can see a new `sessionId` — a deep-link from A to
		 * B — and provenance is per conversation, not per hook. Left uncleared, A's
		 * spans/`lastPath` would annotate a TYPED message in B as `mixed`/`dictated`
		 * with A's `input_path`: immutable identity written onto a durable row (agent
		 * review round 1, M1). It resets with the rest of the per-session state. */
		provenanceRef.current = resetOnSessionSwitch();
		clearedProvenanceRef.current = null;
		setHasDictatedText(false);
		replyAttempt.current = null;
		(delivery
			? delivery.readDraft(slot).catch(() => "")
			: readDraft(slot, scope)
		).then((stored) => {
			if (cancelled) return;
			setPrivateDraft(stored);
			setDraftReadFor(storageIdentity);
		});
		// The retained envelope is re-read from storage rather than kept in memory:
		// that is the point of it being durable, and it is how a retry survives a
		// reload, a reconnect or a navigation away and back.
		envelopeStore.peek(slot).then((held) => {
			if (cancelled) return;
			/* A held envelope the outbox owns is being delivered, and its row says
			 * so; the "retry the earlier instruction" card would be a second,
			 * contradictory state for the same message. */
			if (outbox.owns(slot)) {
				setRetained(null);
				return;
			}
			setRetained(held);
			if (held !== null) setError(composerCopy().retainedError);
		});
		return () => {
			cancelled = true;
		};
	}, [slot, delivery, outbox, envelopeStore, scope, storageIdentity, setError]);

	/* Pushing `/pair` blurs this route without unmounting it, so the session-reset
	 * effect above does not run on return. Capture the displayed authority refusal
	 * and the local pairing state WHEN leaving, and clear on focus return ONLY if
	 * pairing/authority actually became ready (or a new pairing record was written)
	 * during the visit AND the exact same refusal is still displayed. Backing out
	 * without pairing keeps the refusal and its Pair shortcut; an unrelated error
	 * or a refusal that arrived during the visit never matches the snapshot. */
	useEffect(() => {
		const hadFocus = wasComposerFocusedRef.current;
		wasComposerFocusedRef.current = composerFocused;
		if (hadFocus && !composerFocused) {
			const current = errorStateRef.current;
			pairVisitRef.current = {
				refusal:
					current !== null && current.authorityRequestId !== null
						? {
								requestId: current.authorityRequestId,
								message: current.message,
							}
						: null,
				before: readLocalApprovalAuthority(),
			};
			return;
		}
		if (hadFocus || !composerFocused) return;
		const visit = pairVisitRef.current;
		pairVisitRef.current = null;
		if (visit === null || visit.refusal === null) return;
		const refusal = visit.refusal;
		let cancelled = false;
		void (async () => {
			const [before, after] = await Promise.all([
				visit.before,
				readLocalApprovalAuthority(),
			]);
			if (cancelled) return;
			const improved =
				after.ready &&
				(!before.ready || after.fingerprint !== before.fingerprint);
			if (!improved) return;
			/* Atomic compare-and-clear on live state: if a newer refusal or another
			 * error landed while storage was read, it does not match and stays. */
			setErrorState((current) =>
				current !== null &&
				current.authorityRequestId === refusal.requestId &&
				current.message === refusal.message
					? null
					: current,
			);
		})();
		return () => {
			cancelled = true;
		};
	}, [composerFocused]);

	/** Writes the draft and its persistence WITHOUT touching provenance. Used by the
	 *  dictation append, whose edit is a dictation, not typing — routing it through
	 *  `setDraft` would mark `sawTyping` and turn a pure dictation into `mixed`. */
	const commitDraft = useCallback(
		(text: string) => {
			setDraftState(text);
			if (editor === undefined && (delivery || scope !== null))
				void (
					delivery
						? delivery.writeDraft(slot, text)
						: writeDraft(slot, text, scope)
				).catch(() => setError("Could not save the draft on this device."));
		},
		[slot, delivery, scope, editor, setDraftState, setError],
	);

	/** Classifies one USER-driven draft change (typing, a slash fill, an ack clear):
	 *  sticky `sawTyping`, spans trimmed, and the window reset when it empties. */
	const setDraft = useCallback(
		(text: string) => {
			const previous = draftRef.current;
			if (text.trim() === "") {
				provenanceRef.current = resetOnEmptyDraft(provenanceRef.current, text);
				setHasDictatedText(false);
			} else {
				clearedProvenanceRef.current = null;
				const edit = computeEdit(previous, text);
				if (edit !== null)
					provenanceRef.current = applyEdit(provenanceRef.current, edit);
			}
			commitDraft(text);
		},
		[commitDraft],
	);

	/* ------------------------------------------------------- the pending echo */

	/** The composer as `pending-echo.ts`'s paint/unpaint helpers see it: the send
	 *  moves the draft into the transcript's pending row, and a failure gives it
	 *  back. Refs, so a read after the await sees what the reader typed since. */
	const echoDraft = useMemo<EchoDraft>(
		() => ({
			read: () => ({
				text: draftRef.current.trim(),
				imageCount: imagesRef.current.length,
			}),
			clear: () => {
				setDraft("");
				setImages([]);
			},
			restore: (text, restored) => {
				setDraft(text);
				setImages(restored);
			},
			/* Reads the refs at call time: a put-back lands while the reader may be
			 * mid-sentence, and their text must survive whole, after the restored
			 * one. A newline, not a space, so the two messages stay legible as two. */
			prepend: (text, restored) => {
				const current = draftRef.current;
				setDraft(current.trim() === "" ? text : `${text}\n${current}`);
				setImages([...restored, ...imagesRef.current]);
			},
		}),
		[setDraft, setImages],
	);

	/* The failed-transcription line's clearing timer, held so an unmount (or the
	 * next error) cancels it instead of setting state on a gone composer. */
	const errorTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
	useEffect(
		() => () => {
			if (errorTimer.current !== null) clearTimeout(errorTimer.current);
		},
		[],
	);

	/* The voice mic. The transcript is APPENDED (never a clobber), the returned
	 * `path` is recorded as the dictated span's provenance, and the field is
	 * deliberately NOT focused — a programmatic focus pops the iOS keyboard over
	 * wherever the reader moved on to (design §2.5/U1).
	 *
	 * `sending` is passed so the machine can state that it deliberately does NOT gate
	 * the mic on it (defect 4: dictating the follow-up while the last message is on
	 * the wire is a normal flow, not a blocked one). The three outcome lines the
	 * design names (U2/U3/D2) are the machine's, not this hook's — see
	 * `stt/dictation-machine.ts`. */
	/* ↑ (send now): the joined draft the effect below sends once the render that
	 * carries it has landed. `runSend` reads `draftRef`, which is written during
	 * render, so calling it right after `commitDraft` would send the OLD draft. */
	const pendingSend = useRef<string | null>(null);
	const [pendingSendTick, setPendingSendTick] = useState(0);
	const voice = useDictation({
		endpoints,
		capabilities,
		sessionId,
		sending,
		/* A staged reply card has its own review step; ↑ is not offered there. */
		sendsOnTranscript: !reply,
		onTranscript: (text, path, intent) => {
			const previous = reply?.draft ?? draftRef.current;
			const joined = joinDraft(previous, text);
			const cleaned = text.trim();
			if (cleaned === "" || joined === previous) {
				/* Chunked session finish-and-send: prior chunks already landed the words
				 * in the draft and `/complete` had no trailing delta. Send the draft now. */
				if (intent === "send" && !reply && previous.trim() !== "") {
					pendingSend.current = previous;
					setPendingSendTick((n) => n + 1);
				}
				return;
			}
			if (reply) {
				replyRef.current.revision = undefined;
				reply.edit(joined, path);
				return;
			}
			provenanceRef.current = noteDictation(provenanceRef.current, {
				start: joined.length - cleaned.length,
				end: joined.length,
				path,
			});
			clearedProvenanceRef.current = null;
			setHasDictatedText(true);
			draftRef.current = joined;
			commitDraft(joined);
			if (intent === "send") pendingSend.current = joined;
		},
		onError: (sentence) => {
			setError(sentence);
			/* A failed transcription says its one line and takes it away: cleared
			 * only if it is still THIS sentence, so a later error or notice the
			 * reader has not read is never wiped by an old timer. */
			if (errorTimer.current !== null) clearTimeout(errorTimer.current);
			errorTimer.current = setTimeout(
				() => setError((current) => (current === sentence ? null : current)),
				TRANSCRIBE_ERROR_TTL_MS,
			);
		},
		onUnauthorized: (cause) => {
			if (isRelayError(cause)) setError(receiptForError(cause).message);
		},
	});
	const isDictating = voice.isLive;
	const restoreReply = input.restoreReply;
	const putBack = useCallback(
		(commandId: string) =>
			putBackPendingEcho(
				slot,
				commandId,
				echoDraft,
				inFlight.current || isDictating() || !restoreReply
					? undefined
					: (id, text, path) => {
							const attempt = replyAttempt.current;
							return restoreReply(
								id,
								text,
								path,
								attempt?.id === id ? attempt.editor : undefined,
							);
						},
			),
		[slot, echoDraft, isDictating, restoreReply],
	);
	const acceptReply = useCallback(
		(commandId: string) => {
			const attempt = replyAttempt.current;
			if (attempt?.id !== commandId) return;
			replyAttempt.current = null;
			// Accepting closes the editor. A newer take already owns it, even
			// before its transcript has changed the progress revision.
			if (
				attempt.editor.identity === replyRef.current.identity &&
				isDictating()
			)
				return;
			attempt.editor.accepted();
		},
		[isDictating],
	);
	const cancelDictationForSend = voice.cancelForSend;
	const clearDictationOutcome = voice.clearOutcome;
	// Card taps are locked during a take. A forced switch (an arriving Ask,
	// corrected row or route change) must also invalidate a late transcript.
	const voiceOwner = reply?.identity ?? storageIdentity;
	const priorOwner = useRef(voiceOwner);
	useLayoutEffect(() => {
		if (priorOwner.current === voiceOwner) return;
		priorOwner.current = voiceOwner;
		voice.cancel();
		clearDictationOutcome();
	}, [voiceOwner, voice.cancel, clearDictationOutcome]);

	/** The FIELD's change handler (what the screen hands the TextInput): the
	 *  reader's own edit also ends a resting dictation line (issue #323). Kept off
	 *  the internal `setDraft`, which echo restores and acks also call, and off
	 *  `commitDraft`, the transcript append that `added` announces. */
	const editDraft = useCallback(
		(text: string) => {
			/* The reader's own edit withdraws a send-now still waiting for its render. */
			pendingSend.current = null;
			clearDictationOutcome();
			if (skipNotice.current) {
				skipNotice.current = false;
				setNotice(null);
			}
			if (reply) {
				if (text !== reply.draft) replyRef.current.revision = undefined;
				reply.edit(text);
			} else setDraft(text);
		},
		[clearDictationOutcome, setDraft, reply],
	);

	/* --------------------------------------------------------------- the send */

	const runSend = useCallback(
		async (op: "prompt" | "steer") => {
			if (!matchesReply(reply) || inFlight.current) return;
			if (
				reply &&
				(admitted.current !== sendMark ||
					sending ||
					isDictating() ||
					retained ||
					outbox.owns(slot) ||
					attaching)
			)
				return;
			if (reply?.review) {
				reply.review();
				return;
			}
			const original = reply?.draft ?? draftRef.current;
			const trimmed = original.trim();
			const draftImages = reply ? [] : imagesRef.current;
			if (endpoints === null || (!trimmed && draftImages.length === 0)) return;
			if (
				!reply &&
				jobId === null &&
				draftImages.length > 0 &&
				parseKnownSlashDraft(trimmed, commands)?.command === "model"
			) {
				setError(composerCopy().continuationError);
				return;
			}
			/* Refused BEFORE the haptic and the dictation discard: nothing leaves,
			 * so nothing is felt or dropped (same parse as the slash branch below). */
			if (
				!reply &&
				slashRefusal !== null &&
				draftImages.length === 0 &&
				parseKnownSlashDraft(trimmed, commands) !== null
			) {
				setNotice(null);
				setError(slashRefusal);
				return;
			}
			/* The send is felt (perf audit P16): one light tick as the message
			 * leaves the composer — after the guard, so a refused or duplicate
			 * press stays silent. */
			haptic("light");
			// A photo-limit line describes the draft that is leaving.
			setAttachNotice(null);
			/* U2/defect 4: a send takes the composer, so any dictation still in flight
			 * is aborted and discarded — a transcript landing after the message left
			 * belongs to the NEXT message, and appending it here would be a clobber by
			 * another name. The drop is SAID ("Voice input discarded." in the status
			 * row) because speech the reader just gave must not vanish silently. An
			 * explicit cancel is the reader's own discard and says nothing. */
			cancelDictationForSend();
			inFlight.current = true;
			const generation = ++sendToken.current;
			const owns = () => sendToken.current === generation;
			// A staged reply is literal text even after editing. Its parked
			// counterpart keeps the media, slash and skill expansion paths.
			let painted: PaintedEcho | null = null;
			const payloadImages =
				draftImages.length > 0
					? draftImages.map((image) => ({ ...image }))
					: undefined;
			/* A slash draft is a command ONLY when the held catalogue names its first
			 * word (or alias), and only when there is no attachment: a `/foo` caption
			 * with an image is a prompt with a slash in it. Never for a child (see
			 * `slashRefusal` above): its text is its text. An unrecognised `/word` is
			 * plain text and sends as a prompt. */
			const parsed =
				!reply && payloadImages === undefined && jobId === null
					? parseKnownSlashDraft(trimmed, commands)
					: null;
			/* The child target, from the press-time snapshot (§3.1): `resume` ONLY
			 * when the frame the reader pressed on showed the child settled or
			 * paused — the composer paints "Sending will resume this subagent" in that
			 * state — so a child that settled between paint and press answers
			 * `409 child_not_live (resumable)` instead of spending a relaunch. */
			const pressed = childRef.current;
			const childTarget: ChildTarget | undefined =
				pressed === null
					? undefined
					: {
							job_id: pressed.jobId,
							delivery: pressed.delivery,
							...(pressed.resumable && !pressed.live ? { resume: true } : {}),
							...(pressed.resumable && !pressed.live && pressed.resumeModel
								? { model: pressed.resumeModel }
								: {}),
						};

			setSending(true);
			setSendMark(++admitted.current);
			setError(null);
			setNotice(null);
			skipNotice.current = false;
			let held = false;
			let withdrawn = false;
			const provenance = reply
				? {
						...emptyProvenance(),
						sawTyping: true,
						sawDictation: !!reply.path,
						lastPath: reply.path ?? "",
					}
				: provenanceRef.current;
			// A slow save or settings call can outlive its route. A late callback
			// must never paint, clear or restore bytes into the replacement editor.
			const current = () =>
				currentStorage.current === storageIdentity &&
				(delivery
					? delivery.grant.current()
					: getStartupAuthorization() === authorization);
			try {
				if (parsed !== null) {
					const visit = slashVisit.current.token;
					const ownsSlashVisit = () =>
						slashVisit.current.token === visit && current();
					slashInFlight.current = true;
					setSlashSending(true);
					try {
						await beforeSend?.();
						if (!ownsSlashVisit() || !owns()) return;
						/* No envelope: a slash command carries no durable identity to replay,
						 * so there is nothing whose outcome could be ambiguous. The send itself
						 * is `sendSlashCommand` — the SAME call the tap path makes, so typing
						 * `/help` and tapping `/help` cannot diverge in state, disable or error
						 * handling. */
						await sendSlashCommand({
							client: endpoints,
							sessionId,
							request: parsed,
							effects: {
								setSending: (sending) => {
									if (owns() && ownsSlashVisit()) setSending(sending);
								},
								setError: (message) => {
									/* `/model` skips `owns()`: a clear gives up the draft,
									 * not the answer to a switch already sent. */
									if (
										ownsSlashVisit() &&
										(owns() || parsed.command === "model")
									)
										setError(message);
								},
								setDraft,
								stillOwnsDraft: () =>
									owns() &&
									ownsSlashVisit() &&
									draftRef.current.trim() === trimmed,
							},
						});
					} finally {
						if (owns()) {
							slashInFlight.current = false;
							setSlashSending(false);
						}
					}
					return;
				}
				// Reserve a single UUID for tap → hold → replay → transcript. The
				// existing envelope path refuses to displace another unresolved id.
				const envelope: ContinuationEnvelope = {
					command_id: envelopeStore.reserveId(),
					op,
					text: trimmed,
					...(reply ? { literalReply: true } : {}),
					...(payloadImages ? { images: payloadImages } : {}),
					...(childTarget ? { child: childTarget } : {}),
					...(wantsSkillExpansion({
						available: !reply && expandSkills && jobId === null,
						text: trimmed,
						slash: false,
					})
						? { expand_skills: true }
						: {}),
					...annotationForSend(provenance),
				};
				painted = paintPendingEcho(
					slot,
					envelope,
					{ text: trimmed, images: payloadImages },
					reply
						? null
						: {
								...echoDraft,
								clear: () => {
									maskRef.current = true;
									setPreparing(storageIdentity);
									provenanceRef.current = emptyProvenance();
									clearedProvenanceRef.current = null;
									setHasDictatedText(false);
								},
							},
				);
				// Take the settings lease on the press, while this visit still owns it.
				// Painting a photo delays serialization, never admission to that lease.
				if (!current()) return;
				if (payloadImages)
					await Promise.all([beforeSend?.(), afterPhotoPaint()]);
				else await beforeSend?.();
				if (!current()) return;
				// An Ask or an authoritative correction can withdraw this reply
				// while session settings are being applied.
				const replyRevoked = () =>
					!current() ||
					!matchesReply(reply) ||
					isDictating() ||
					canActOnVisit?.(op === "steer") === false;
				if (reply && replyRevoked()) {
					withdrawPendingEcho(slot, painted.commandId);
					return;
				}
				const outcome = await outbox.deliver({
					client: endpoints,
					envelopes: envelopeStore,
					sessionId: slot,
					...envelope,
					envelope,
					onBackgroundAccepted: (commandId) => {
						setAckedFirstId(commandId);
						if (reply) acceptReply(commandId);
					},
					// Check again after the durable write and transport auth. Only this
					// fresh UUID can be withdrawn; a dispatched retry is immutable.
					beforeFirstDispatch: reply
						? () => {
								if (!replyRevoked()) return;
								withdrawn = true;
								throw new RelayError(
									"rejected",
									"reply withdrawn before dispatch",
									{
										envelope: "clear",
										retry: "never",
										surface: "diagnostic",
									},
								);
							}
						: undefined,
					onHeld: () => {
						held = true;
						if (!current()) return;
						if (reply)
							replyAttempt.current = {
								id: envelope.command_id,
								editor: reply,
							};
						else if (maskRef.current) setDraft("");
					},
				});
				if (!current()) return;
				if (outcome.kind === "background") {
					// The outbox owns delivery, not a receipt for the card.
					setRetained(null);
					onSent?.();
					return;
				}
				const result = outcome.result;
				setAckedFirstId(result.commandId);
				if (reply) acceptReply(result.commandId);
				/* The receipt is the session's admission: the row stops saying it is
				 * still going out. A no-op when the transcript already answered it.
				 * `result.op` is the op the command was finally DELIVERED as, so a
				 * prompt reconciled into a steer takes the steer's box and caption
				 * (review round 1, R2). */
				setRetained(null);
				/* A `resumed` outcome relaunched the child under a NEW id (§3.5): the
				 * page re-keys page, draft and watch to it; this slot's work is done.
				 * The echo is WITHDRAWN rather than marked accepted (round 1, m2): the
				 * relaunched child's first row is `subagent-launch:<new>` (kind `user`),
				 * never this command id, so an accepted echo on the retired slot would
				 * never resolve and a revisit of the cancelled page would show a stale
				 * sent row forever. */
				if (resumedToNewChild(result, pressed?.jobId)) {
					withdrawPendingEcho(slot, result.commandId);
					childRef.current?.onResumed?.(
						result.child.jobId,
						result.child.resumedFrom,
					);
				} else markPendingEchoAccepted(slot, result.commandId, result.op);
				// The submitted draft moved at tap time; an acknowledgement must
				// never clear a newer draft, even an identical one.
				const skippedNotice = skippedSkillsNotice(result.skills);
				if (skippedNotice !== null) {
					skipNotice.current = true;
					setNotice(skippedNotice);
				}
				onSent?.();
			} catch (failure) {
				if (withdrawn && painted) {
					if (replyAttempt.current?.id === painted.commandId)
						replyAttempt.current = null;
					withdrawPendingEcho(slot, painted.commandId);
					return;
				}
				if (!current()) return;
				onSendFailed?.(failure);
				/* The op this send carried, so a failed steer is never worded as a
				 *  failed "continue this conversation" (TestFlight 578). */
				const receipt = isRelayError(failure)
					? receiptForError(failure, op)
					: null;
				if (!held && maskRef.current && painted) {
					// The underlying draft never moved. Reveal it without rewriting
					// storage or losing whitespace and dictation provenance.
					withdrawPendingEcho(slot, painted.commandId);
					painted = null;
					maskRef.current = false;
					setPreparing(null);
					provenanceRef.current = provenance;
					setHasDictatedText(provenance.sawDictation);
				}
				const echoed = unpaintPendingEcho(
					slot,
					painted,
					{ text: original, images: draftImages },
					reply ? (matchesReply(reply) ? null : "detached-reply") : echoDraft,
					!held || (receipt !== null && receipt.kind !== "ambiguous")
						? "refused"
						: "unconfirmed",
				);
				/* The envelope's disposition is already settled by `sendPersistedCommand`,
				 * which reads the relay error layer's own `envelope` directive — so this
				 * handler presents and does not decide. Settling again here would be a second
				 * reading of one failure, which is how one failure acquires two rules. */
				if (isStoredSettingsRefusal(failure)) {
					/* `beforeSend` got the session reachable (it resumed, or was already
					 * live) and THEN a model/effort change was refused, so nothing was
					 * sent and the draft is untouched. The ended-session sentence below
					 * would claim the reopen failed and send the reader to an Ended
					 * control the now-Live/Idle header no longer shows (PR #350 D2/U1);
					 * `ended` is this attempt's captured value, stale by now. An earlier
					 * held envelope, if any, is unchanged by this attempt: read it back
					 * rather than guess. */
					setRetained(await envelopeStore.peek(slot));
					setError(composerCopy().settingsNotApplied);
				} else if (receipt !== null) {
					setRetained(
						receipt.kind === "ambiguous" || receipt.kind === "not-sent"
							? await envelopeStore.peek(slot)
							: null,
					);
					/* On an ENDED session the generic "try again" is not the whole story:
					 * a send is resume-then-send (the daemon wakes a host for a prompt with
					 * no live entry), so a failure here means that WAKE failed, and the
					 * honest remedies are send again or Resume from the status sheet.
					 * A refused message kept as its row names the EARLIER message: the
					 * text under the line is the reader's next one, not what failed. */
					setError(
						ended &&
							receipt.kind !== "not-sent" &&
							!(isRelayError(failure) && failure.code === "image_too_large")
							? composerCopy().endedSendFailed
							: echoed === "kept" && receipt.kind !== "ambiguous"
								? earlierNotSentMessage(receipt.message)
								: receipt.message,
					);
				} else {
					setRetained(await envelopeStore.peek(slot));
					setError(
						ended
							? composerCopy().endedSendFailed
							: ambiguousMessage(op === "steer"),
					);
				}
			} finally {
				if (!current()) {
					if (painted && !held) withdrawPendingEcho(slot, painted.commandId);
					setPreparing(null);
				}
				if (owns()) {
					inFlight.current = false;
					setSending(false);
				}
			}
		},
		// `streaming` is deliberately NOT read in here any more: the op is chosen
		// once by the caller (`send`) and every failure sentence is keyed on that
		// op, so a repaint landing mid-request cannot reword a failed steer as
		// "couldn't continue this conversation" (TestFlight 578). `ended` selects
		// the reopen-failure sentence.
		[
			endpoints,
			slot,
			delivery,
			outbox,
			envelopeStore,
			storageIdentity,
			authorization,
			setDraft,
			onSent,
			ended,
			cancelDictationForSend,
			echoDraft,
			slashRefusal,
			reply,
			matchesReply,
			acceptReply,
			sendMark,
			sending,
			isDictating,
			canActOnVisit,
			attaching,
			retained,
			beforeSend,
			onSendFailed,
			expandSkills,
			commands,
			jobId,
			sessionId,
			setError,
		],
	);

	const send = useCallback(() => {
		/* Before every gate below, as a tap on the `/model` row is: the picker is
		 * local, so a held visit or a pending first send has nothing to refuse, and
		 * arming `/model` behind that send would only delay it. */
		if (
			onOpenModel !== undefined &&
			!replyRef.current.identity &&
			jobId === null &&
			imagesRef.current.length === 0 &&
			isBareModelCommand(draftRef.current)
		) {
			setDraft("");
			setError(null);
			setNotice(null);
			onOpenModel();
			return;
		}
		/* A keyboard submit must honor the same gate as the primary. In particular
		 * an old steer handler cannot choose the op for a different focus visit. */
		/* The press-time twin of `composerControls`' `visitFenced`: an ended, live
		 * (not cached), non-streaming screen sends a waking `prompt` without the
		 * snapshot (`endedPromptSendable`); every other held visit still refuses.
		 * A refused press must not read as a success: `notice` renders in the
		 * success roles. When the controls already show why (the line under the
		 * field) it says nothing more; only a press the fence refused while the
		 * controls were still enabled (a race) gets a line, on the neutral info
		 * channel (`attachNotice`: Info icon, its own dismiss). */
		const endedPrompt = endedPromptSendable({ ended, streaming, cached });
		if (
			cached ||
			(awaitingVisit && !endedPrompt) ||
			canActOnVisit?.(
				awaitingVisit && endedPrompt ? "ended-prompt" : streaming,
			) === false
		) {
			if (disabledReasonRef.current === null) {
				setAttachNotice(healthCopy()["relay.health.reconnecting"]);
			}
			return;
		}
		/* The first send is in its healthy in-flight attempt: this press arms (or
		 * disarms) the draft rather than starting a second, differently keyed send
		 * (outbox.ts: one send per conversation). `composerControls.arm` is the
		 * same condition. */
		if (
			queueable &&
			outboxEntry?.phase === "sending" &&
			endpoints !== null &&
			(draftRef.current.trim().length > 0 || imagesRef.current.length > 0)
		) {
			/* Until `onHeld` publishes the first send's id there is nothing to bind
			 * the armed draft to, and a refusal in that window would be
			 * indistinguishable from an earlier acknowledgement: do nothing (the
			 * arrow is not offered either, `inflightKnown`). */
			const firstId = outboxEntry.commandId;
			if (firstId === null) return;
			setArmedDraft(
				armed
					? null
					: {
							slot,
							text: draftRef.current,
							images: imagesRef.current,
							firstId,
						},
			);
			return;
		}
		/* A child's op never reaches the wire (`child_input` does); it picks the
		 * pending row's box and caption: a live child is always mid-turn, so the
		 * message is a steer; a settled one is being resumed, which is a prompt. */
		const pressed = childRef.current;
		void runSend(
			pressed === null
				? chooseOp(streaming)
				: pressed.live
					? "steer"
					: "prompt",
		);
	}, [
		runSend,
		onOpenModel,
		jobId,
		setDraft,
		streaming,
		ended,
		cached,
		awaitingVisit,
		canActOnVisit,
		queueable,
		outboxEntry,
		endpoints,
		armed,
		slot,
		setError,
	]);

	/* The drain is keyed on STATE, not on a promise: the outbox's entry is gone,
	 * no envelope is retained, the first send is not mid-flight in this hook, and
	 * the draft is still exactly what was armed. Only an ACKNOWLEDGED first send
	 * releases it (`ackedFirstId`, set by the outbox's own acknowledgement, never
	 * read off the withdrawable pending row); a refused, failed or discarded
	 * one disarms and leaves the text in the field, because sending after a
	 * refusal would repeat the failure. Fresh command id, op re-chosen from the
	 * current streaming state — it is a normal send. */
	useEffect(() => {
		if (armedDraft === null) return;
		if (!armed) {
			setArmedDraft(null);
			return;
		}
		if (outboxEntry !== null || sending || retained !== null) return;
		const acknowledged = ackedFirstId === armedDraft.firstId;
		setArmedDraft(null);
		if (acknowledged) send();
	}, [armedDraft, armed, ackedFirstId, outboxEntry, sending, retained, send]);

	/* Send-now (↑): fires once, on the render whose draft IS the joined text the
	 * take produced. If the send is refused (offline, held visit, a reply card) the
	 * words are already in the draft, which is the contract: nothing is lost. */
	useEffect(() => {
		if (pendingSendTick < 0) return;
		const joined = pendingSend.current;
		if (joined === null || draft !== joined) return;
		pendingSend.current = null;
		send();
	}, [draft, pendingSendTick, send]);

	const retry = useCallback(() => {
		void (async () => {
			if (inFlight.current || (replyRef.current.identity && isDictating()))
				return;
			/* A retry is a send: it takes the composer exactly as the primary does, so an
			 * in-flight dictation is cancelled and its loss is said. The web client's own
			 * retry goes through its `send()` for this reason (design §2.5/U2). */
			cancelDictationForSend();
			/* The outbox already owns this session's send: Retry is "try now", not
			 * a second, parallel delivery of the same envelope. */
			if (outbox.owns(slot)) {
				outbox.retryNow(slot);
				return;
			}
			inFlight.current = true;
			const current = () =>
				currentStorage.current === storageIdentity &&
				(delivery
					? delivery.grant.current()
					: getStartupAuthorization() === authorization);
			const pending = envelopeStore.peek(slot);
			const ready = pending.then(
				(item) =>
					!!item &&
					current() &&
					(!retained || item.command_id === retained.command_id),
			);
			// Claim the original settings owner before unmount, but don't wake
			// anything unless the held envelope is still the one being retried.
			const prepared =
				endpoints && !cached && current() ? beforeSend?.(ready) : undefined;
			const held = await pending;
			if (held === null || endpoints === null || cached || !(await ready)) {
				await prepared?.catch(() => {});
				/* Nothing to replay (the envelope was evicted, or its 24 h TTL expired) or
				 * no route: the retry does not happen, so it must not HOLD the composer.
				 * The guard is set above the `await` on purpose — a second retry could
				 * otherwise start inside it — so releasing it is this arm's job; an early
				 * return that left it set made every later send and retry a silent no-op
				 * until remount (agent review round 1). */
				inFlight.current = false;
				return;
			}
			setSending(true);
			setError(null);
			const retryImages = imagesRef.current;
			const retryReply = held.literalReply;
			const originalEditor =
				replyAttempt.current?.id === held.command_id
					? replyAttempt.current.editor
					: null;
			let painted: PaintedEcho | null = null;
			try {
				await prepared;
				if (!current()) return;
				// Reuse the exact retained UUID, bytes and local provenance. No
				// editor lease is needed to replay an already dispatched message.
				const outcome = await outbox.deliver({
					client: endpoints,
					envelopes: envelopeStore,
					sessionId: slot,
					op: held.op,
					text: held.text,
					images: held.images,
					input_mode: held.input_mode,
					input_path: held.input_path,
					expand_skills: held.expand_skills,
					child: held.child,
					envelope: held,
					onBackgroundAccepted: (commandId) => {
						setAckedFirstId(commandId);
						if (retryReply) acceptReply(commandId);
					},
					/* A retry paints its row too, under the SAME id — the replayed
					 * envelope's — and moves the draft only when the visible draft is
					 * that envelope's body (the failed send handed it back untouched). */
					onHeld: (envelope) => {
						painted = paintPendingEcho(
							slot,
							envelope,
							{ text: draftRef.current.trim(), images: retryImages },
							retryReply ? null : echoDraft,
						);
					},
				});
				setRetained(null);
				/* The outbox owns the replay now; its row carries the state. */
				if (outcome.kind === "background") return;
				const result = outcome.result;
				setAckedFirstId(result.commandId);
				// Same echo rule as the send path (m2): a relaunch's echo is withdrawn.
				if (resumedToNewChild(result, held.child?.job_id)) {
					withdrawPendingEcho(slot, result.commandId);
					childRef.current?.onResumed?.(
						result.child.jobId,
						result.child.resumedFrom,
					);
				} else markPendingEchoAccepted(slot, result.commandId, result.op);
				if (retryReply) {
					acceptReply(result.commandId);
					return;
				}
				/* The replayed instruction is the ENVELOPE's. When the visible draft is
				 * BYTE-IDENTICAL to it, the draft IS what was just delivered — the
				 * failed send left the text in the box and the reader pressed Retry
				 * without touching it. Leaving it there under "your edited draft is
				 * ready to send" invited a duplicate send of a delivered message (UX
				 * round 1, U7). Same comparison the send's acknowledgement uses; an
				 * edited draft still stays, as the next command. */
				if (
					(draftRef.current.trim() === "" && imagesRef.current.length === 0) ||
					acknowledgedCurrentDraft(
						{
							text: held.text,
							...(held.images ? { images: held.images } : {}),
						},
						{
							text: draftRef.current.trim(),
							images: imagesRef.current,
						},
					)
				) {
					setDraft("");
					setImages([]);
				} else {
					setNotice(earlierWentThroughNotice());
				}
				const skippedNotice = skippedSkillsNotice(result.skills);
				if (skippedNotice !== null) {
					skipNotice.current = true;
					setNotice(skippedNotice);
				}
			} catch (failure) {
				onSendFailed?.(failure);
				const receipt = isRelayError(failure)
					? receiptForError(failure, held.op)
					: null;
				/* The ENVELOPE's body and images are what failed — the composer's own
				 * images belong to whatever the reader is typing now. */
				const echoed = unpaintPendingEcho(
					slot,
					painted,
					{ text: held.text, images: held.images ?? [] },
					retryReply
						? originalEditor && matchesReply(originalEditor)
							? null
							: "detached-reply"
						: echoDraft,
					receipt !== null && receipt.kind !== "ambiguous"
						? "refused"
						: "unconfirmed",
				);
				if (isStoredSettingsRefusal(failure)) {
					/* Same as `runSend`: the resume landed and a model/effort change was
					 * refused, so the held envelope was never replayed and stays the
					 * retry target. Not the ended "couldn't be reopened" sentence
					 * (PR #350 D2/U1). */
					setRetained(await envelopeStore.peek(slot));
					setError(composerCopy().settingsNotApplied);
				} else if (receipt !== null) {
					setRetained(
						receipt.kind === "ambiguous" || receipt.kind === "not-sent"
							? await envelopeStore.peek(slot)
							: null,
					);
					setError(
						// Certainty belongs to the original command: a retry that never
						// dispatched cannot resolve its earlier lost acknowledgement.
						receipt.kind === "not-sent"
							? composerCopy().retryPreparationFailed
							: ended
								? composerCopy().endedSendFailed
								: echoed === "kept" && receipt.kind !== "ambiguous"
									? earlierNotSentMessage(receipt.message)
									: receipt.message,
					);
				} else {
					setRetained(await envelopeStore.peek(slot));
					setError(
						ended
							? composerCopy().endedSendFailed
							: ambiguousMessage(held.op === "steer"),
					);
				}
			} finally {
				inFlight.current = false;
				setSending(false);
			}
		})();
	}, [
		endpoints,
		envelopeStore,
		delivery,
		outbox,
		retained,
		storageIdentity,
		authorization,
		slot,
		cancelDictationForSend,
		acceptReply,
		isDictating,
		matchesReply,
		setDraft,
		setImages,
		ended,
		echoDraft,
		cached,
		beforeSend,
		onSendFailed,
		setError,
	]);

	/**
	 * The turn interrupt — the stop button's action, and the whole cancel
	 * mechanism this app has (contract.md, "the stop button": `{op: "abort"}`).
	 *
	 * Returns whether the request REACHED the relay: `false` when nothing was
	 * sent — no route, or the command failed, in which case the failure is
	 * stated on the composer's own error line. Beside the composer, the
	 * image-gen card reads exactly this answer to drop a "Cancelling…" overlay
	 * it must not latch over a request that never went out (review round 1, F2);
	 * the returned promise therefore never rejects, and a caller that ignores
	 * the value is unaffected.
	 */
	const stop = useCallback((): Promise<boolean> => {
		// Abort names a session, not a turn. Refuse before touching the latch:
		// a retained Stop can otherwise interrupt a different desktop turn.
		if (endpoints === null || canActOnVisit?.() === false)
			return Promise.resolve(false);
		// One latch for every Stop surface: repeat taps join the abort already out.
		return stopTurn(slot, async (): Promise<boolean> => {
			/* The attempt clears the line it is about to replace, exactly as `send`
			 * and `answerApproval` do: a stale "the relay could not be reached." must
			 * not outlive the retry that worked (QA round 2's NIT). */
			setError(null);
			try {
				/* Stop on a child is a PAUSE (§3.1, §9: resumable, "stop then
				 * continue"), on the parent's route with the child's id; the parent's
				 * own turn is never touched from a child's composer. */
				if (jobId !== null) {
					const ack = await endpoints.command(sessionId, {
						op: "child_pause",
						job_id: jobId,
					});
					/* The real ack is `{ok, detail: "paused", job_id, outcome: "paused"}`
					 * (agent review round 1, B1). `outcome` is the runtime's pause
					 * receipt forwarded verbatim, and `failed` is the one word that means
					 * the pause did NOT land (`comms.py pause`: the job stopped first, no
					 * job manager) — still a 200, still `detail: "paused"`, so the word is
					 * the only place the refusal shows. Painted as a stop failure, like a
					 * thrown one, so the reader is not told the child paused when it did
					 * not. Any other word (and none) is the pause that happened. */
					if (ack.outcome === "failed") {
						setError(composerCopy().steerError);
						return false;
					}
				} else if (starting && delivery) {
					await delivery.cancelStart(sessionId);
				} else await endpoints.command(sessionId, { op: "abort" });
				return true;
			} catch (failure) {
				setError(
					isRelayError(failure)
						? (failure.displayableMessage ?? composerCopy().steerError)
						: composerCopy().steerError,
				);
				return false;
			}
		});
	}, [
		endpoints,
		sessionId,
		slot,
		jobId,
		canActOnVisit,
		setError,
		starting,
		delivery,
	]);
	const recall = useCallback(
		async (commandId: string): Promise<boolean> => {
			if (endpoints === null || canActOnVisit?.() === false) return false;
			setError(null);
			try {
				if (jobId !== null)
					await endpoints.command(sessionId, {
						op: "child_recall",
						job_id: jobId,
						command_id: commandId,
					});
				else
					await endpoints.command(sessionId, {
						op: "recall_steer",
						command_id: commandId,
					});
				return true;
			} catch (failure) {
				setError(
					isRelayError(failure)
						? (failure.displayableMessage ?? composerCopy().steerError)
						: composerCopy().steerError,
				);
				return false;
			}
		},
		[endpoints, sessionId, jobId, canActOnVisit, setError],
	);
	// A retained or cached frame cannot tell us that the stopped turn ended.
	const stopping = useTurnStopping(
		slot,
		awaitingVisit || cached ? null : streaming || starting,
		canActOnVisit,
	);

	/* ------------------------------------------------------------- the answers */

	const answerApproval = useCallback(
		(requestId: string, approved: boolean, remember: boolean) => {
			void (async () => {
				if (decisionEndpoints === null || canActOnVisit?.() === false) return;
				setSending(true);
				setError(null);
				try {
					await submitApprovalAnswer({
						endpoints: decisionEndpoints,
						sessionId,
						requestId,
						approved,
						remember,
					});
					setErrorState((current) =>
						current?.authorityRequestId === requestId ? null : current,
					);
				} catch (failure) {
					const plan = approved
						? planApprovalFailure(failure)
						: { pairRemedy: false };
					const message =
						plan.copyKey !== undefined
							? t(plan.copyKey)
							: isRelayError(failure)
								? (failure.displayableMessage ??
									composerCopy().continuationError)
								: composerCopy().continuationError;
					setErrorState({
						message,
						authorityRequestId: approved && plan.pairRemedy ? requestId : null,
					});
				} finally {
					setSending(false);
				}
			})();
		},
		[decisionEndpoints, sessionId, canActOnVisit, setError],
	);

	const answerAsk = useCallback(
		(requestId: string, value: string, questionIndex: number) => {
			void (async () => {
				if (decisionEndpoints === null || canActOnVisit?.() === false) return;
				setSending(true);
				setError(null);
				try {
					await decisionEndpoints.command(sessionId, {
						op: "ask_answer",
						request_id: requestId,
						value,
						question_index: questionIndex,
					});
				} catch (failure) {
					setError(
						isRelayError(failure)
							? (failure.displayableMessage ?? composerCopy().continuationError)
							: composerCopy().continuationError,
					);
				} finally {
					setSending(false);
				}
			})();
		},
		[decisionEndpoints, sessionId, canActOnVisit, setError],
	);

	// setImages targets the latest editor via a ref. A late camera result must
	// belong to this route visit, auth generation and parent/child draft slot.
	const ownsCamera = useCameraVisit(
		input.attachmentVisit !== null,
		input.attachmentVisit,
		storageIdentity,
	);
	const attach = useCallback(
		(source: AttachSource, via: PasteVia = "sheet") => {
			const stale = () =>
				source === "camera" &&
				(!ownsCamera() || authorization !== getStartupAuthorization());
			if (stale()) return;
			void (async () => {
				const endAttach = attachLatch.begin();
				/* A new attach supersedes the last failure the way `home.tsx`'s copies of
				 * this handler already do (`setComposerError(null)`): without it, "No image
				 * was pasted…" stayed up after a later SUCCESSFUL attach, so the error line
				 * described a state the composer was no longer in (agent review round 1,
				 * R3). */
				setError(null);
				setAttachNotice(null);
				try {
					/* The latest images, by ref: a closure over this render could miss a
					 * photo added since, and the library's limit is "what is in the draft". */
					const { images: added, notice } = await readImagesFrom(
						source,
						() => imagesRef.current,
					);
					/* Abandoned by an Attach press, or superseded by a newer pick
					 *  (`attach-latch.ts`, R1): the reader has moved on. */
					if (!endAttach.current() || stale()) return;
					if (added.length > 0) {
						setImages((current) => [...current, ...added]);
						if (notice !== null) setAttachNotice(notice);
					} else if (notice !== null) {
						setAttachNotice(notice);
					} else if (source === "paste") {
						/* The one arm that is not a cancel: the reader pressed Paste and no
						 *  image came back. Told, because a press with no outcome reads as a
						 *  broken control — the same rule `attachError` follows. */
						setError(pasteNothingLine(via, Platform.OS));
					}
				} catch (failure) {
					if (!endAttach.current() || stale()) return;
					setError(attachFailureLine(source, failure));
				} finally {
					endAttach();
				}
			})();
		},
		[attachLatch, authorization, ownsCamera, setImages, setError],
	);

	/** Images pasted INTO the message field on a phone: the same latch, strip and
	 *  failure copy as `attach`, from `file://` copies the field's wrapper wrote. */
	const pasteImages = useCallback(
		(uris: string[]) => {
			void (async () => {
				const endAttach = attachLatch.begin();
				setError(null);
				try {
					const pasted = await readPastedImages(uris);
					if (!endAttach.current()) return;
					setImages((current) => [...current, ...pasted]);
				} catch {
					if (!endAttach.current()) return;
					setError(composerCopy().attachError);
				} finally {
					endAttach();
				}
			})();
		},
		[attachLatch, setImages, setError],
	);

	/** The web paste EVENT's file. Same failure copy as the pickers, same strip
	 *  as its destination: the event and the sheet's Paste row are two doors into
	 *  one attachment path. */
	const pasteFile = useCallback(
		(file: File) => {
			void (async () => {
				setAttaching(true);
				/* Same clear as `attach` above, for the same reason: this is the session
				 * view's copy of home's handler and the two must not disagree. */
				setError(null);
				try {
					const image = await readWebImageFile(file);
					setImages((current) => [...current, image]);
				} catch {
					setError(composerCopy().attachError);
				} finally {
					setAttaching(false);
				}
			})();
		},
		[setImages, setError],
	);

	/** Bare `/model` in an ordinary draft: local, so it is neither sent nor gated. */
	const localModel =
		onOpenModel !== undefined &&
		!reply &&
		jobId === null &&
		images.length === 0 &&
		isBareModelCommand(draft);
	const controls = useMemo(
		() =>
			composerControls({
				localCommand: localModel,
				connected: endpoints !== null,
				cached,
				awaitingVisit,
				// Keep the composer in its running layout while a retained busy frame
				// waits for authority. The press-time visit check still fences dispatch.
				streaming: streaming || starting,
				hasDraft:
					(reply?.draft ?? draft).trim().length > 0 &&
					(!reply || voice.phase === "idle"),
				hasImages: !reply && images.length > 0,
				sending,
				clearBlocked: attaching || (sending && !slashSending),
				envelopePending: retained !== null,
				outboxPhase: outboxEntry?.phase ?? null,
				queueable,
				inflightKnown: (outboxEntry?.commandId ?? null) !== null,
				armed,
				ended,
			}),
		[
			localModel,
			streaming,
			starting,
			draft,
			reply,
			voice.phase,
			images.length,
			sending,
			slashSending,
			attaching,
			retained,
			outboxEntry,
			queueable,
			armed,
			ended,
			endpoints,
			cached,
			awaitingVisit,
		],
	);

	disabledReasonRef.current = controls.disabledReason;

	return {
		draft:
			reply?.draft ??
			(editor !== undefined || draftReadFor === storageIdentity ? draft : ""),
		draftReady: editor !== undefined || draftReadFor === storageIdentity,
		setDraft: editDraft,
		images:
			!reply && (editor !== undefined || draftReadFor === storageIdentity)
				? images
				: [],
		addImage: (image) => setImages((current) => [...current, image]),
		removeImage: (index) => {
			setImages((current) => current.filter((_, at) => at !== index));
			// The line counted photos the reader has just changed.
			setAttachNotice(null);
		},
		clearImages: () => {
			setImages([]);
			setAttachNotice(null);
		},
		clearUnsentDraft: () => {
			// A prompt/retry owns a snapshot while in flight: never race its completion
			// or turn a presentation reset into retirement of an uncertain instruction.
			// A slash command owns no durable instruction, so the reader's own clear
			// always works and the late reply is told the draft moved (stillOwnsDraft).
			if ((inFlight.current && !slashInFlight.current) || attaching) return;
			if (reply) {
				editDraft("");
				return;
			}
			/* A clear while a slash command is hung abandons it: the reader gets the
			 * composer back now rather than after the transport's deadline, and the
			 * abandoned send no longer owns the composer's state (`sendToken`), so its
			 * late reply cannot clear or repaint the next message. Only a `/model`
			 * outcome is still shown. */
			if (slashInFlight.current) {
				sendToken.current += 1;
				slashInFlight.current = false;
				inFlight.current = false;
				setSlashSending(false);
				setSending(false);
			}
			clearedProvenanceRef.current = provenanceRef.current;
			setDraft("");
			setImages([]);
			setError(null);
			setNotice(null);
			setAttachNotice(null);
			/* The × is the reader's own deletion, so a resting dictation line ends
			 * with the draft it sat under (issue #323; round 1, D1/Q1). */
			clearDictationOutcome();
		},
		restoreDraft: (text, restored) => {
			if (reply) {
				editDraft(text);
				return;
			}
			const savedProvenance = clearedProvenanceRef.current;
			clearedProvenanceRef.current = null;
			if (savedProvenance !== null && text.trim() !== "") {
				provenanceRef.current = savedProvenance;
				setHasDictatedText(savedProvenance.sawDictation);
				commitDraft(text);
			} else {
				setDraft(text);
			}
			setImages(restored);
		},
		dismissError: () => setError(null),
		dismissAttachNotice: () => setAttachNotice(null),
		attach,
		pasteFile,
		pasteImages,
		attaching,
		abandonAttach: attachLatch.abandon,
		retained,
		sending,
		/* A send owns the draft snapshot only for the durable prompt/retry path; a
		 * slash command in flight never blocks the × clear. */
		clearBlocked: attaching || (sending && !slashSending),
		sendMark,
		error,
		attachNotice,
		authorityRequestId,
		notice,
		controls,
		send,
		retry,
		putBack,
		stop,
		recall,
		stopping,
		answerApproval,
		answerAsk,
		voice,
		hasDictatedText: reply ? Boolean(reply.path) : hasDictatedText,
	};
};

/** Discards a session's draft AND its envelope. The only caller is an explicit
 *  sign-out or an identity change: never a `401`. `jobId` names a CHILD's
 *  composer, whose draft lives under the compound slot (§8 risk: a bare
 *  session id here would discard the parent's draft and leave the child's). */
export const discardSessionDraft = async (
	sessionId: string,
	jobId?: string | null,
): Promise<void> => {
	await clearDraft(composerSlot(sessionId, jobId));
};
