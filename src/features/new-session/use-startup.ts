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
	openStartup,
	parkedStartups,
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

/** The editor exists independently of backend/configuration readiness. Its
 * coordinator owns persistence and sends; navigation only attaches/detaches it.
 * Auth replacement hides the old snapshot synchronously, before an effect runs. */
export function useStartup(
	selection: StartSessionRequest | null,
	sessionId?: string,
	cloudSession = false,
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
	const { relay, radientAccountId, cloudGrant } = useConnection();
	const client = cloudSession ? null : relay();
	// The unpaired editor never acquires a relay authorization. Its owner
	// still changes on logout, a new grant or a different Radient account.
	const account = cloudGrant?.generation ?? radientAccountId ?? null;
	const editorOwner = useRef(account);
	const editorChanged = editorOwner.current !== account;
	const latestOwner = useRef(account);
	latestOwner.current = account;
	const revision = useRef(0);
	type Visit = { owner: StartupCoordinator | null };
	const [owner, setOwner] = useState<{
		visit: Visit;
		auth: StartupAuthorization;
		coordinator: StartupCoordinator;
	} | null>(null);
	const [parked, setParked] = useState<{
		auth: StartupAuthorization;
		owners: StartupCoordinator[];
	} | null>(null);
	const [openingError, setOpeningError] = useState<string | null>(null);
	const [local, setLocal] = useState<StartupDraft>({ text: "", images: [] });
	const localRef = useRef(local);
	const typedLocally = useRef(false);
	const previousAuth = useRef(authorization);
	// A stale opener or callback must not detach, send or dismiss the keyboard
	// in a later visit, even when both share one provisional identity.
	const visit = useRef<Visit | null>(null);
	const active =
		!cloudSession &&
		owner !== null &&
		owner.auth.scope === authorization?.scope &&
		owner.auth.revision === authorization.revision &&
		(sessionId === undefined ||
			owner.coordinator.snapshot().sessionId === sessionId);
	const coordinator = active ? owner.coordinator : null;
	const snapshot = useSyncExternalStore(
		coordinator?.subscribe ?? noopSubscribe,
		coordinator?.snapshot ?? emptySnapshot,
		emptySnapshot,
	);

	useEffect(() => {
		if (
			editorChanged ||
			(previousAuth.current !== null && previousAuth.current !== authorization)
		) {
			localRef.current = { text: "", images: [] };
			typedLocally.current = false;
			setLocal(localRef.current);
			owner?.coordinator.pause();
		}
		previousAuth.current = authorization;
		editorOwner.current = account;
	}, [account, editorChanged, authorization, owner]);

	useFocusEffect(
		useCallback(() => {
			// A separate readiness notification rechecks an untouched editor without
			// replacing its ordinary auth generation or resetting in-flight typing.
			void recoveryRevision;
			let live = true;
			const currentVisit: Visit = {
				owner: null,
			};
			visit.current = currentVisit;
			const subscription = AppState.addEventListener("change", (state) => {
				// A lock may arrive between local admission and the start reply.
				// Inactivity alone must not revoke an explicit Send.
				currentVisit.owner?.setForeground(state === "active");
			});
			if (authorization && client) {
				void (
					sessionId === undefined
						? openStartup(authorization, client)
						: startupForSession(authorization, client, sessionId)
				)
					.then((next) => {
						if (next === null) {
							if (live) setOwner(null);
							return;
						}
						if (
							!live ||
							latestOwner.current !== account ||
							getStartupAuthorization() !== authorization
						)
							return;
						currentVisit.owner = next;
						if (typedLocally.current) {
							next.edit(localRef.current.text, localRef.current.images);
							typedLocally.current = false;
						}
						setOpeningError(null);
						setOwner({
							auth: authorization,
							coordinator: next,
							visit: currentVisit,
						});
						next.resume(AppState.currentState === "active");
					})
					.catch(() => {
						if (live)
							setOpeningError(
								"Could not open safe draft storage. You can keep editing; nothing will be sent.",
							);
					});
			}
			return () => {
				live = false;
				subscription.remove();
				currentVisit.owner?.detach();
				visit.current = null;
			};
		}, [account, authorization, client, sessionId, recoveryRevision]),
	);

	useEffect(() => {
		if (coordinator && selection) void coordinator.configure(selection);
	}, [coordinator, selection]);
	useEffect(() => {
		if (sessionId !== undefined || !coordinator || !authorization || !client)
			return;
		let live = true;
		void parkedStartups(authorization, client, coordinator)
			.then((owners) => {
				if (live && authorization === getStartupAuthorization())
					setParked({ auth: authorization, owners });
			})
			.catch(() => {
				if (live) setParked(null);
			});
		return () => {
			live = false;
		};
	}, [sessionId, coordinator, authorization, client]);
	const ownsVisit = () =>
		owner?.visit === visit.current &&
		visit.current?.owner === coordinator &&
		getStartupAuthorization() === authorization;
	const configure = (next: StartSessionRequest, picked = false) =>
		ownsVisit() && coordinator
			? coordinator.configure(next, picked || "sync")
			: Promise.resolve();

	const edit = (text: string, images: PromptImage[]) => {
		if (
			latestOwner.current !== account ||
			authorization !== getStartupAuthorization()
		)
			return;
		revision.current++;
		if (coordinator) coordinator.edit(text, images);
		else {
			typedLocally.current = true;
			localRef.current = { text, images };
			setLocal(localRef.current);
		}
	};
	const draft = coordinator
		? snapshot.draft
		: editorChanged ||
				(previousAuth.current !== null &&
					previousAuth.current !== authorization)
			? EMPTY.draft
			: local;
	return {
		coordinator,
		snapshot: { ...snapshot, draft, error: openingError ?? snapshot.error },
		// Capture at press, before any async fallback decision. Equal text is
		// still a new edit; never clear a different revision on acknowledgement.
		captureDraft: () => {
			const submitted = revision.current;
			const value = coordinator?.snapshot().draft ?? localRef.current;
			return () => {
				if (
					latestOwner.current !== account ||
					cloudGrant?.current() === false ||
					authorization !== getStartupAuthorization() ||
					submitted !== revision.current ||
					value !== (coordinator?.snapshot().draft ?? localRef.current)
				)
					return false;
				edit("", []);
				return true;
			};
		},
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
				if (ownsVisit())
					void coordinator.enqueue(() => {
						if (ownsVisit()) onAccepted?.();
					});
			} else
				setOpeningError(
					"Waiting for a safe connection. Your draft is still here.",
				);
		},
		configure,
		retry: () => {
			if (coordinator && ownsVisit()) void coordinator.retry();
		},
		sendInNewChat: () => {
			if (coordinator && ownsVisit()) void coordinator.retry(true);
		},
		/* UX U1 recovery: a queue that cannot drain is the reader's text, so it goes
		 * back to the editor (or is discarded) on their word, never silently. */
		/** Report the command ids the adopted transcript carries
		 *  (`StartupCoordinator.witness`). */
		witness: (ids: ReadonlySet<string>) => coordinator?.witness(ids),
		restoreQueueToDraft: () =>
			coordinator?.restoreQueueToDraft() ?? Promise.resolve(false),
		discardQueue: () => coordinator?.discardQueue() ?? Promise.resolve(false),
		parked:
			coordinator && parked?.auth === authorization && parked
				? parked.owners.filter((p) => p !== coordinator)
				: [],
		newConversation: async (requested?: StartupCoordinator) => {
			const currentVisit = visit.current;
			if (!currentVisit || !authorization || !client) return;
			if (requested && !ownsVisit()) return;
			const next = await openStartup(authorization, client, requested ?? true);
			if (
				visit.current !== currentVisit ||
				getStartupAuthorization() !== authorization
			)
				return;
			currentVisit.owner = next;
			setOwner({ auth: authorization, coordinator: next, visit: currentVisit });
			next.resume(AppState.currentState === "active");
			return () =>
				visit.current === currentVisit &&
				currentVisit.owner === next &&
				getStartupAuthorization() === authorization;
		},
	};
}
