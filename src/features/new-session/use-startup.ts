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
	retrying: false,
};
const noopSubscribe = () => () => undefined;
const emptySnapshot = () => EMPTY;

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
	const [owner, setOwner] = useState<{
		auth: StartupAuthorization;
		coordinator: StartupCoordinator;
	} | null>(null);
	const [openingError, setOpeningError] = useState<string | null>(null);
	const [local, setLocal] = useState<StartupDraft>({ text: "", images: [] });
	const localRef = useRef(local);
	const typedLocally = useRef(false);
	const previousAuth = useRef(authorization);
	const focusedVisit = useRef<{
		owner: StartupCoordinator | null;
		active: boolean;
		backgrounds: number;
		rotation: object | null;
	} | null>(null);
	const active =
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
			previousAuth.current !== null &&
			previousAuth.current !== authorization
		) {
			localRef.current = { text: "", images: [] };
			typedLocally.current = false;
			setLocal(localRef.current);
			owner?.coordinator.pause();
		}
		previousAuth.current = authorization;
	}, [authorization, owner]);

	useFocusEffect(
		useCallback(() => {
			// A separate readiness notification rechecks an untouched editor without
			// replacing its ordinary auth generation or resetting in-flight typing.
			void recoveryRevision;
			if (!authorization || !client) return;
			const visit: NonNullable<typeof focusedVisit.current> = {
				owner: null,
				active: AppState.currentState === "active",
				backgrounds: 0,
				rotation: null,
			};
			focusedVisit.current = visit;
			const subscription = AppState.addEventListener("change", (state) => {
				visit.active = state === "active";
				if (!visit.active) {
					visit.backgrounds++;
					visit.owner?.pause();
				} else if (
					!visit.rotation &&
					authorization === getStartupAuthorization()
				)
					visit.owner?.resume();
			});
			void (
				sessionId === undefined
					? openStartup(authorization, client)
					: startupForSession(authorization, client, sessionId)
			)
				.then((next) => {
					if (
						focusedVisit.current !== visit ||
						authorization !== getStartupAuthorization()
					)
						return;
					visit.owner = next;
					if (next === null) {
						setOwner(null);
						return;
					}
					if (typedLocally.current) {
						void next.edit(localRef.current.text, localRef.current.images);
						typedLocally.current = false;
					}
					setOpeningError(null);
					setOwner({ auth: authorization, coordinator: next });
					if (visit.active && !visit.rotation) next.resume();
					else next.pause();
				})
				.catch(() => {
					if (focusedVisit.current === visit)
						setOpeningError(
							"Could not open safe draft storage. You can keep editing; nothing will be sent.",
						);
				});
			return () => {
				focusedVisit.current = null;
				visit.owner?.pause();
				subscription.remove();
			};
		}, [authorization, client, sessionId, recoveryRevision]),
	);

	useEffect(() => {
		if (coordinator && selection) void coordinator.configure(selection);
	}, [coordinator, selection]);
	const configure = (next: StartSessionRequest) =>
		coordinator?.configure(next, true) ?? Promise.resolve();
	const canAct = () => {
		const visit = focusedVisit.current;
		return (
			visit?.active &&
			!visit.rotation &&
			visit.owner === coordinator &&
			authorization === getStartupAuthorization()
		);
	};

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
		resumeHeld: () => {
			if (canAct()) void coordinator?.resumeHeld();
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
			const visit = focusedVisit.current;
			if (
				!visit?.active ||
				!authorization ||
				!client ||
				authorization !== getStartupAuthorization()
			)
				return;
			const original = visit.owner;
			const backgrounds = visit.backgrounds;
			const intent = {};
			visit.rotation = intent;
			const sameVisit = () =>
				focusedVisit.current === visit &&
				authorization === getStartupAuthorization();
			const latest = () => visit.rotation === intent;
			try {
				const next = await openStartup(
					authorization,
					client,
					true,
					(paused) =>
						sameVisit() &&
						latest() &&
						visit.active &&
						visit.backgrounds === backgrounds &&
						paused === original &&
						paused === visit.owner,
				);
				if (!sameVisit()) return;
				// An overlapping New is serialized behind this pointer commit. It
				// may replace this editor, but a failure must not select the old one.
				visit.owner = next;
				setOwner({ auth: authorization, coordinator: next });
				if (latest() && visit.active) next.resume();
				else next.pause();
			} finally {
				if (latest()) visit.rotation = null;
			}
		},
	};
}
