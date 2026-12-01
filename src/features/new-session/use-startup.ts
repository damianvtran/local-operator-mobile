import { useFocusEffect } from "expo-router";
import {
	useCallback,
	useEffect,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { AppState } from "react-native";
import {
	getStartupAuthorization,
	subscribeStartupAuthorization,
} from "@/connection/startup-authorization";
import type { PromptImage } from "@/contracts";
import { useConnection } from "@/features/auth/connection-provider";
import {
	hasOrdinaryDraftIntent,
	reconcileOrdinarySessionDraft,
} from "@/features/session/device-storage";
import {
	getDraftRecoveryRevision,
	subscribeDraftRecovery,
} from "@/features/session/draft-recovery";
import type { StartSessionRequest } from "@/relay/endpoints";
import type {
	StartupCoordinator,
	StartupDraft,
	StartupSnapshot,
} from "./startup-coordinator";
import {
	attachStartup,
	openStartup,
	type StartupAuthorization,
	startupForSession,
} from "./startup-runtime";

const EMPTY: StartupSnapshot = {
	version: 1,
	scope: "",
	phase: "draft",
	sessionId: null,
	selection: null,
	draft: { text: "", images: [] },
	queue: [],
	error: null,
	loaded: false,
	delivered: [],
};
const noopSubscribe = () => () => undefined;
const emptySnapshot = () => EMPTY;
const OPEN_FAILED =
	"Could not open safe draft storage. You can keep editing; nothing will be sent.";

type Visit = {
	owner: StartupCoordinator | null;
	lease: ReturnType<typeof attachStartup>;
	afterWake: ((active: boolean) => void) | null;
	ownsFocus(): boolean;
	foreground(): boolean;
	open(): Promise<void>;
	release(): void;
};
// Home and exact routes can stay mounted together. The latest focus owns the
// single attach seam; an old lookup/cleanup cannot affect its successor.
let foregroundVisit: Visit | null = null;

/** The editor exists independently of backend/configuration readiness. Its
 * coordinator owns persistence and sends; navigation only attaches/detaches it.
 * Auth replacement hides the old snapshot synchronously, before an effect runs. */
export function useStartup(
	selection: StartSessionRequest | null,
	sessionId?: string,
) {
	const authorization = useSyncExternalStore(
		subscribeStartupAuthorization,
		getStartupAuthorization,
		getStartupAuthorization,
	);
	const recoveryRevision = useSyncExternalStore(
		subscribeDraftRecovery,
		getDraftRecoveryRevision,
		getDraftRecoveryRevision,
	);
	const { relay } = useConnection();
	const client = relay();
	const relayRef = useRef(relay);
	relayRef.current = relay;
	const exactRoute = useRef(sessionId);
	exactRoute.current = sessionId;
	const focused = useRef<Visit | null>(null);
	const rotations = useRef(0);
	const explicitReattach = useRef(false);
	const recoverySeen = useRef(recoveryRevision);
	const [owner, setOwner] = useState<{
		auth: StartupAuthorization;
		coordinator: StartupCoordinator;
		lease: NonNullable<Visit["lease"]>;
	} | null>(null);
	const [openingError, setOpeningError] = useState<string | null>(null);
	const [local, setLocal] = useState<StartupDraft>({ text: "", images: [] });
	const localRef = useRef(local);
	const typedLocally = useRef(false);
	const previousAuth = useRef(authorization);
	const active =
		owner !== null &&
		owner.auth.scope === authorization?.scope &&
		owner.auth.revision === authorization.revision &&
		(sessionId === undefined ||
			(owner.coordinator.snapshot().sessionId === sessionId &&
				!hasOrdinaryDraftIntent(sessionId, authorization.scope)));
	const coordinator = active ? owner.coordinator : null;
	const snapshot = useSyncExternalStore(
		coordinator?.subscribe ?? noopSubscribe,
		coordinator?.snapshot ?? emptySnapshot,
		emptySnapshot,
	);

	useEffect(() => {
		if (
			previousAuth.current !== null &&
			previousAuth.current !== authorization
		) {
			localRef.current = { text: "", images: [] };
			typedLocally.current = false;
			setLocal(localRef.current);
		}
		previousAuth.current = authorization;
	}, [authorization]);

	useFocusEffect(
		useCallback(() => {
			if (!authorization || !client) return;
			let active = AppState.currentState === "active";
			let read = 0;
			const eligible = () => visit.foreground() && rotations.current === 0;
			const visit: Visit = {
				owner: null,
				lease: null,
				afterWake: null,
				ownsFocus: () =>
					foregroundVisit === visit &&
					exactRoute.current === sessionId &&
					authorization === getStartupAuthorization() &&
					relayRef.current() === client,
				foreground: () => active && visit.ownsFocus(),
				release: () => {
					read++;
					visit.lease?.release();
					visit.lease = null;
				},
				open: async () => {
					if (!eligible()) return;
					const opening = ++read;
					const current = () => eligible() && read === opening;
					try {
						const next = await (sessionId === undefined
							? openStartup(authorization, client)
							: startupForSession(authorization, client, sessionId));
						if (!current()) return;
						visit.lease?.release();
						const lease =
							next &&
							attachStartup(next, authorization, client, current, sessionId);
						visit.lease = lease;
						visit.owner = lease ? next : null;
						setOpeningError(null);
						if (!next || !lease) {
							setOwner(null);
							if (sessionId !== undefined)
								await reconcileOrdinarySessionDraft(
									sessionId,
									authorization.scope,
									current,
								);
							return;
						}
						if (typedLocally.current) {
							void next.edit(localRef.current.text, localRef.current.images);
							typedLocally.current = false;
						}
						setOwner({ auth: authorization, coordinator: next, lease });
						if (sessionId === undefined && explicitReattach.current) {
							explicitReattach.current = false;
							next.holdAutomatic();
						}
						next.resume(sessionId !== undefined);
						void lease.reconcile().catch(() => {
							if (lease.eligible()) setOpeningError(OPEN_FAILED);
						});
					} catch {
						if (current()) setOpeningError(OPEN_FAILED);
					}
				},
			};
			foregroundVisit?.afterWake?.(false);
			foregroundVisit?.release();
			foregroundVisit = visit;
			focused.current = visit;
			const subscription = AppState.addEventListener("change", (state) => {
				if (active === (state === "active")) return;
				active = state === "active";
				if (active) {
					const deferred = visit.afterWake;
					visit.afterWake = null;
					if (deferred) deferred(true);
					else void visit.open();
				} else visit.release();
			});
			void visit.open();
			return () => {
				if (foregroundVisit === visit) foregroundVisit = null;
				if (focused.current === visit) focused.current = null;
				visit.afterWake?.(false);
				visit.afterWake = null;
				visit.release();
				subscription.remove();
			};
		}, [authorization, client, sessionId]),
	);

	useEffect(() => {
		if (recoverySeen.current === recoveryRevision) return;
		recoverySeen.current = recoveryRevision;
		const visit = focused.current;
		const lease = visit?.lease;
		if (lease?.eligible()) {
			void lease.reconcile().catch(() => {
				if (lease.eligible()) setOpeningError(OPEN_FAILED);
			});
		} else void visit?.open();
	}, [recoveryRevision]);
	const lease = owner?.lease;
	useEffect(() => {
		if (selection && coordinator && lease?.eligible())
			void coordinator.configure(selection);
	}, [coordinator, selection, lease]);
	const canAct = () => coordinator !== null && owner?.lease.eligible() === true;
	const configure = (next: StartSessionRequest) =>
		(canAct() && coordinator?.configure(next, true)) || Promise.resolve();

	const edit = (text: string, images: PromptImage[]) => {
		if (authorization !== getStartupAuthorization()) return;
		if (coordinator) void coordinator.edit(text, images);
		else {
			typedLocally.current = true;
			localRef.current = { text, images };
			setLocal(localRef.current);
		}
	};
	const draft = coordinator
		? snapshot.draft
		: previousAuth.current !== null && previousAuth.current !== authorization
			? EMPTY.draft
			: local;
	return {
		coordinator,
		snapshot: { ...snapshot, draft, error: openingError ?? snapshot.error },
		setText: (text: string) =>
			edit(
				text,
				coordinator?.snapshot().draft.images ?? localRef.current.images,
			),
		setImages: (
			images: PromptImage[] | ((current: PromptImage[]) => PromptImage[]),
		) => {
			const current = coordinator?.snapshot().draft ?? localRef.current;
			edit(
				current.text,
				typeof images === "function" ? images(current.images) : images,
			);
		},
		send: (onAccepted?: () => void) => {
			if (coordinator) {
				if (canAct()) void coordinator.enqueue(onAccepted);
			} else
				setOpeningError(
					"Waiting for a safe connection. Your draft is still here.",
				);
		},
		configure,
		retry: () => {
			if (canAct()) void coordinator?.retry();
		},
		/* UX U1 recovery: a queue that cannot drain is the reader's text, so it goes
		 * back to the editor (or is discarded) on their word, never silently. */
		/** Report the command ids the adopted transcript carries
		 *  (`StartupCoordinator.witness`). */
		witness: (ids: ReadonlySet<string>) => coordinator?.witness(ids),
		restoreQueueToDraft: () =>
			(canAct() && coordinator?.restoreQueueToDraft()) ||
			Promise.resolve(false),
		discardQueue: () =>
			(canAct() && coordinator?.discardQueue()) || Promise.resolve(false),
		newConversation: async () => {
			const visit = focused.current;
			if (
				!authorization ||
				!client ||
				sessionId !== undefined ||
				!visit?.ownsFocus()
			)
				return;
			visit.owner?.holdAutomatic();
			if (!visit.foreground()) {
				// Drawer dismissal can arrive during an iOS inactive transition.
				// Keep the latest intent for this visit, never reopen its old FIFO
				// automatically while the selection is waiting to be applied.
				visit.afterWake?.(false);
				const woke = await new Promise<boolean>((resolve) => {
					visit.afterWake = resolve;
				});
				if (!woke || !visit.foreground()) return;
			}
			rotations.current++;
			explicitReattach.current = true;
			visit.release();
			try {
				await openStartup(authorization, client, true);
			} finally {
				// Resolve against the durable pointer in the LATEST visit. It may
				// have refocused while storage was pending, or a preceding New may
				// already have committed. The retired owner stays explicit-only.
				if (--rotations.current === 0) await focused.current?.open();
			}
		},
	};
}
