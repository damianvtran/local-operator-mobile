import { randomUUID } from "expo-crypto";
import { z } from "zod";
import {
	getStartupAuthorization,
	registerStartupAuthorizationCleanup,
} from "@/connection/startup-authorization";
import { promptImageSchema } from "@/contracts/schemas";
import {
	type DurableStartProof,
	durableStartLicence,
	gatedStart,
	liveDurableStartLicence,
} from "@/features/home/start-targets";
import {
	draftKey,
	hasOrdinarySessionDraft,
	reconcileOrdinarySessionDraft,
} from "@/features/session/device-storage";
import {
	discardRecoveryDraft,
	getDraftRecoveryAuthority,
	readRecoveryDraft,
	registerRetiringDraftCheckpoint,
	writeRecoveryDraft,
} from "@/features/session/draft-recovery";
import { envelopeStoreFor } from "@/features/session/envelope-store";
import { runPrivateWrite } from "@/features/session/scoped-storage";
import type { RelayEndpoints } from "@/relay/endpoints";
import { RelayError } from "@/relay/errors";
import { sendPersistedCommand } from "@/relay/send-command";
import {
	StartupCoordinator,
	type StartupDeps,
	StartupDispatchRetired,
	type StartupDraft,
	type StartupRecord,
	validRecord,
} from "./startup-coordinator";
import { startupDeviceStore } from "./startup-device-store";
import { waitForLiveSession } from "./startup-reopen";

/** Only the local pre-fetch fence can construct this. A decoded HTTP refusal
 * may carry the same code, but does not prove that no POST left the phone. */
class LocalStartVeto extends RelayError {
	constructor(readonly veto: "stale-proof" | "fenced") {
		super("rejected", "Start receipt support changed", {
			code: "create_capability_unconfirmed",
			envelope: "clear",
		});
	}
}

const LOCAL_ID = /^[0-9a-f-]{36}$/i;

export type StartupAuthorization = Readonly<{
	scope: string;
	revision: number;
}>;
const coordinators = new Map<string, StartupCoordinator>();
const opening = new Map<string, Promise<StartupCoordinator>>();
const recoveryEditors = new Map<string, string>();
// Provenance is part of encrypted ordinary records, never a generation-level
// ownership guess. Cached imports stay hidden until their sealed slot proves.
const recoveryOrigins = new Map<
	string,
	{
		authority: string | null;
		hidden: StartupDraft | null;
		pending: boolean;
		eligible: boolean;
		revision: number;
	}
>();
type ProvenanceRecord = StartupRecord & {
	draftRecoveryAuthority?: string;
	draftMirrorPending?: boolean;
	draftRecoveryEligible?: boolean;
};
const recoveryDraftSchema = z
	.object({ text: z.string(), images: z.array(promptImageSchema) })
	.strict();
const adoptedSessionKey = (scope: string, sessionId: string) =>
	JSON.stringify([scope, "adopted", sessionId]);
const sessionIndexKey = (scope: string, sessionId: string) =>
	JSON.stringify([scope, "session", sessionId]);

const current = (auth: StartupAuthorization) => {
	const admitted = getStartupAuthorization();
	return admitted?.scope === auth.scope && admitted.revision === auth.revision;
};
function checkpointEditor(
	key: string,
	draft: StartupDraft,
	scope: string,
): Promise<void> {
	return draft.text === "" && draft.images.length === 0
		? discardRecoveryDraft(key, scope)
		: writeRecoveryDraft(key, JSON.stringify(draft), scope);
}
async function recoveredEditor(
	sessionId: string | null,
	auth: StartupAuthorization,
): Promise<string | null> {
	if (sessionId === null)
		return readRecoveryDraft("startup:active", auth.scope);
	const draft = await readRecoveryDraft(
		`startup:session:${sessionId}`,
		auth.scope,
	);
	if (draft !== null) return draft;
	const text = await readRecoveryDraft(draftKey(sessionId), auth.scope);
	return text === null ? null : JSON.stringify({ text, images: [] });
}
/** A durable local intent wins over the vault, including an empty discard. The
 * acknowledgement is queued behind ordinary persistence and revision checked so
 * an older mirror cannot clear a newer edit's pending marker. */
async function mirrorOrdinaryDraft(
	owner: StartupCoordinator,
	key: string,
	auth: StartupAuthorization,
): Promise<boolean> {
	const origin = recoveryOrigins.get(key);
	const authority = getDraftRecoveryAuthority();
	if (
		!origin ||
		authority === null ||
		!current(auth) ||
		(origin.authority !== null && origin.authority !== authority)
	)
		return false;
	const revision = origin.revision;
	const draft = origin.hidden ?? owner.snapshot().draft;
	const sid = owner.snapshot().sessionId;
	try {
		const writes: Promise<void>[] = [];
		if (sid !== null) {
			writes.push(
				checkpointEditor(`startup:session:${sid}`, draft, auth.scope),
			);
			writes.push(discardRecoveryDraft(draftKey(sid), auth.scope));
		}
		if (recoveryEditors.get(auth.scope) === key)
			writes.push(
				checkpointEditor(
					"startup:active",
					sid === null ? draft : { text: "", images: [] },
					auth.scope,
				),
			);
		await Promise.all(writes);
		if (
			!current(auth) ||
			getDraftRecoveryAuthority() !== authority ||
			origin.revision !== revision
		)
			return false;
		const saved = await owner.persistRecoveryMetadata(() => {
			if (
				current(auth) &&
				getDraftRecoveryAuthority() === authority &&
				origin.revision === revision
			)
				origin.pending = false;
		});
		if (!saved && origin.revision === revision) origin.pending = true;
		return (
			saved && !origin.pending && origin.revision === revision && current(auth)
		);
	} catch {
		return false;
	}
}
async function restoreOptionalDraft(
	owner: StartupCoordinator,
	key: string,
	auth: StartupAuthorization,
): Promise<void> {
	const authority = getDraftRecoveryAuthority();
	const origin = recoveryOrigins.get(key);
	if (
		authority === null ||
		!current(auth) ||
		(origin?.authority != null && origin.authority !== authority)
	)
		return;
	if (origin?.pending) {
		if (!(await mirrorOrdinaryDraft(owner, key, auth))) return;
		// A locally edited imported draft was deliberately hidden offline. Reveal
		// its current ordinary value only after matching fresh proof and handoff.
		if (origin.hidden !== null)
			await owner.restoreDraft(origin.hidden, () => {
				origin.hidden = null;
			});
		return;
	}
	if (origin && !origin.eligible && origin.authority === null) return;
	const raw = await recoveredEditor(owner.snapshot().sessionId, auth);
	if (raw !== null && current(auth))
		await owner.restoreDraft(recoveryDraftSchema.parse(JSON.parse(raw)), () => {
			if (origin) {
				origin.authority = authority;
				origin.hidden = null;
				origin.eligible = false;
			}
		});
}

/** Called only by the serialized auth retirement boundary, after withdrawal and
 * before ordinary purge. Process one encrypted record at a time; a failed stale
 * deletion propagates so the last ordinary copy and marker cannot be destroyed. */
export async function checkpointRetiringDrafts(
	generation: string,
	write: (key: string, value: string | null) => Promise<void>,
): Promise<void> {
	const belongs = (key: string): boolean => {
		try {
			const parts: unknown = JSON.parse(key);
			return (
				Array.isArray(parts) &&
				parts.length === 2 &&
				parts[0] === generation &&
				typeof parts[1] === "string" &&
				LOCAL_ID.test(parts[1])
			);
		} catch {
			return false;
		}
	};
	for (const [key, owner] of coordinators)
		if (belongs(key)) await owner.quiesce();
	const activeId = await startupDeviceStore.get(
		JSON.stringify([generation, "active"]),
	);
	// A pointer write can finish during withdrawal. Its durable selection wins
	// over any in-memory editor that was attached before the commit.
	const activeKey =
		activeId === null
			? (recoveryEditors.get(generation) ?? null)
			: JSON.stringify([generation, activeId]);
	const keys = new Set([
		...(await startupDeviceStore.keys()),
		...coordinators.keys(),
	]);
	for (const key of keys) {
		if (!belongs(key)) continue;
		const origin = recoveryOrigins.get(key);
		const owner = coordinators.get(key);
		const value = await startupDeviceStore.get(key);
		const saved =
			value === null ? null : (JSON.parse(value) as ProvenanceRecord);
		if (!(origin?.pending || saved?.draftMirrorPending === true)) continue;
		const draft = recoveryDraftSchema.parse(
			origin?.pending && owner
				? (origin.hidden ?? owner.snapshot().draft)
				: saved?.draft,
		);
		const sid = owner?.snapshot().sessionId ?? saved?.sessionId ?? null;
		const encoded =
			draft.text === "" && draft.images.length === 0
				? null
				: JSON.stringify(draft);
		if (sid !== null) {
			await write(`startup:session:${sid}`, encoded);
			await write(draftKey(sid), null);
		}
		if (key === activeKey)
			await write("startup:active", sid === null ? encoded : null);
	}
}
registerRetiringDraftCheckpoint(checkpointRetiringDrafts);

function dependencies(
	key: string,
	auth: StartupAuthorization,
	client: RelayEndpoints,
	recoverDraft = true,
): StartupDeps {
	let origin = recoveryOrigins.get(key);
	if (!origin) {
		origin = {
			authority: null,
			hidden: null,
			pending: false,
			eligible: true,
			revision: 0,
		};
		recoveryOrigins.set(key, origin);
	}
	const provenance = origin;
	const foregroundFence = (active: () => boolean) => () => {
		if (!active() || !current(auth)) throw new StartupDispatchRetired();
	};
	return {
		store: {
			load: async () => {
				const value = await startupDeviceStore.get(key);
				if (value !== null) {
					const saved = JSON.parse(value) as ProvenanceRecord;
					for (const field of [
						saved.draftMirrorPending,
						saved.draftRecoveryEligible,
					])
						if (field !== undefined && typeof field !== "boolean")
							throw new Error("invalid recovery reconciliation state");
					provenance.pending = saved.draftMirrorPending === true;
					// Older ordinary records are not evidence that a blank editor is new.
					provenance.eligible = saved.draftRecoveryEligible === true;
					if (saved.draftRecoveryAuthority !== undefined) {
						if (typeof saved.draftRecoveryAuthority !== "string")
							throw new Error("invalid recovery provenance");
						provenance.authority = saved.draftRecoveryAuthority;
						provenance.hidden = saved.draft;
						return { ...saved, draft: { text: "", images: [] } };
					}
					return saved;
				}
				if (!recoverDraft) return null;
				const recovered = await readRecoveryDraft("startup:active", auth.scope);
				if (recovered === null || !current(auth)) return null;
				provenance.authority = getDraftRecoveryAuthority();
				// A recovered editor is a fresh draft, never a recovered create or
				// outbox. No old session ID, selection or continuation can dispatch.
				return {
					version: 1,
					scope: key,
					phase: "draft",
					sessionId: null,
					selection: null,
					queue: [],
					draft: recoveryDraftSchema.parse(JSON.parse(recovered)),
				} as StartupRecord;
			},
			locateAdoption: (sessionId) =>
				startupDeviceStore.set(adoptedSessionKey(auth.scope, sessionId), key),
			save: async (value) =>
				startupDeviceStore.set(
					key,
					JSON.stringify({
						...value,
						draft: provenance.hidden ?? value.draft,
						draftRecoveryAuthority: provenance.authority ?? undefined,
						draftMirrorPending: provenance.pending,
						draftRecoveryEligible: provenance.eligible,
					}),
				),
		},
		checkpointDraft: (draft, _sessionId, changed) => {
			if (!current(auth)) return;
			// This intent must survive JS restart even when the proof-gated vault
			// correctly refuses a write/remove. A later proof reconciles outward.
			provenance.pending = true;
			provenance.eligible = false;
			provenance.revision++;
			if (changed && provenance.hidden !== null) {
				provenance.hidden = null;
				provenance.authority = null;
			}
			if (changed && draft.text === "" && draft.images.length === 0)
				provenance.authority = null;
			const owner = coordinators.get(key);
			if (owner) void mirrorOrdinaryDraft(owner, key, auth);
		},
		uuid: randomUUID,
		isCurrent: () => current(auth),
		/* Through the agent/team gate (`start-targets.ts` `gatedStart`): this is
		 *  also the path a RESTORED record replays by on `resume()`, before the
		 *  home has rendered, so the capability check must live here, not only
		 *  in the screen. A body naming no target is sent unchanged. */
		start: async (selection, proof, fence) => {
			const keyed = selection.create_request_id !== undefined;
			const dispatch = (
				candidate: DurableStartProof | undefined,
				allowed = fence.active,
			) =>
				gatedStart(client, selection, () => {
					// A disk write or credential renewal can outlive both owners.
					if (
						!current(auth) ||
						!allowed() ||
						!candidate ||
						candidate.keyed !== keyed
					)
						throw new LocalStartVeto("fenced");
					if (!candidate.isCurrent()) throw new LocalStartVeto("stale-proof");
				});
			const mayHandoff = () => fence.active() && fence.withinBudget();
			try {
				return await dispatch(proof);
			} catch (failure) {
				if (
					!(failure instanceof LocalStartVeto) ||
					failure.veto !== "stale-proof" ||
					!keyed ||
					!mayHandoff()
				)
					throw failure;
				const live = liveDurableStartLicence(client);
				if (live?.keyed !== true) throw failure;
				// Only an immutable keyed body can move to a fresh receipt authority.
				// A current legacy proof can license a first attempt, not a handoff.
				// Further churn holds without polling REST or changing the key.
				return dispatch(live, mayHandoff);
			}
		},
		keyedStart: () => durableStartLicence(client),
		resumeSession: (sessionId, active) =>
			client.resumeSession(sessionId, foregroundFence(active)),
		waitForLiveSession: (sessionId, pid, signal) =>
			waitForLiveSession(client, sessionId, pid, signal),
		send: async (sessionId, envelope, active) => {
			const beforeFetch = foregroundFence(active);
			beforeFetch();
			await sendPersistedCommand({
				// The sender stages its own envelope before HTTP credentials. Both
				// can outlive New; scope this veto to startup-owned requests only.
				client: {
					command: (sid, body, options) =>
						client.command(sid, body, { ...options, beforeFetch }),
				},
				sessionId,
				envelopes: envelopeStoreFor(sessionId, auth.scope),
				...envelope,
				envelope,
			});
		},
	};
}

/** The active pointer selects a LOCAL provisional ID, not a server identity.
 * Repeated mounts share one owner; an explicit New after SID adoption creates
 * another local ID. Older records remain private and are not silently discarded. */
export async function openStartup(
	auth: StartupAuthorization,
	client: RelayEndpoints,
	fresh = false,
	canRestore?: (owner: StartupCoordinator) => boolean,
): Promise<StartupCoordinator> {
	if (!current(auth)) throw new Error("authorization changed");
	const previous = opening.get(auth.scope);
	if (previous && !fresh) {
		const owner = await previous;
		const key = recoveryEditors.get(auth.scope);
		if (key) await restoreOptionalDraft(owner, key, auth);
		if (!current(auth)) throw new Error("authorization changed");
		return owner;
	}
	const operation = (async () => {
		// A later explicit New can retry a refused predecessor, starting from
		// whichever pointer actually committed.
		if (previous) await previous.catch(() => undefined);
		if (!current(auth)) throw new Error("authorization changed");
		const pointerKey = JSON.stringify([auth.scope, "active"]);
		const selectedId = await startupDeviceStore.get(pointerKey);
		if (!current(auth)) throw new Error("authorization changed");
		if (selectedId !== null && !LOCAL_ID.test(selectedId))
			throw new Error("invalid provisional identity");
		const localId = selectedId ?? randomUUID();
		const key = JSON.stringify([auth.scope, localId]);
		recoveryEditors.set(auth.scope, key);
		let coordinator = coordinators.get(key);
		if (!coordinator) {
			coordinator = new StartupCoordinator(
				key,
				dependencies(key, auth, client),
			);
			coordinators.set(key, coordinator);
		}
		await coordinator.ready;
		/* An explicit New must open a FRESH editor without destroying what the old one
		 * holds. `sessionId !== null` is not the only state worth keeping: an
		 * unconfirmed create (no session id, queued messages) has no automatic
		 * recovery, and reusing its coordinator made New a no-op — the trap UX U1
		 * found, where only sign-out escaped. Rotating leaves the old record under its
		 * own key (nothing is deleted or overwritten, no id is invented) while the
		 * active pointer moves to a new local identity. */
		const previousSnapshot = coordinator.snapshot();
		const holdsPrivateWork =
			previousSnapshot.sessionId !== null ||
			previousSnapshot.queue.length > 0 ||
			previousSnapshot.phase === "unconfirmed" ||
			previousSnapshot.phase === "starting" ||
			previousSnapshot.phase === "recover";
		if (fresh && holdsPrivateWork) {
			if (!current(auth)) throw new Error("authorization changed");
			const pause = coordinator.pause();
			const nextId = randomUUID();
			const nextKey = JSON.stringify([auth.scope, nextId]);
			let staged: StartupCoordinator;
			try {
				if (previousSnapshot.sessionId !== null) {
					// Retain the exact index for owners saved by older releases.
					await startupDeviceStore.set(
						sessionIndexKey(auth.scope, previousSnapshot.sessionId),
						key,
					);
				}
				if (!current(auth)) throw new Error("authorization changed");
				staged = new StartupCoordinator(
					nextKey,
					dependencies(nextKey, auth, client, false),
				);
				await staged.ready;
				// Not registered or selected yet: this blank cannot mirror over the
				// old active draft, and draining the write tail is not a save receipt.
				if (!(await staged.edit("", [])))
					throw new Error("new startup draft was not saved");
				if (!current(auth)) throw new Error("authorization changed");
				await startupDeviceStore.set(pointerKey, nextId);
			} catch (failure) {
				recoveryOrigins.delete(nextKey);
				if (
					current(auth) &&
					recoveryEditors.get(auth.scope) === key &&
					canRestore?.(coordinator)
				)
					coordinator.restoreExplicitAfterPause(pause);
				throw failure;
			}
			// The acknowledged pointer is the commit, even if the route or auth
			// changed during I/O. Never reopen the old owner as part of this New.
			if (!current(auth)) {
				recoveryOrigins.delete(nextKey);
				throw new Error("authorization changed");
			}
			recoveryEditors.set(auth.scope, nextKey);
			coordinators.set(nextKey, staged);
			void mirrorOrdinaryDraft(staged, nextKey, auth);
			return staged;
		}
		// A rotation must not queue behind the old outbox to reconcile the old
		// optional draft. Only the path keeping this editor needs that work.
		await restoreOptionalDraft(coordinator, key, auth);
		if (!current(auth)) {
			coordinator.pause();
			throw new Error("authorization changed");
		}
		if (selectedId === null || !fresh)
			await startupDeviceStore.set(pointerKey, localId);
		if (!current(auth)) throw new Error("authorization changed");
		if (!fresh) coordinator.bind(dependencies(key, auth, client));
		return coordinator;
	})();
	opening.set(auth.scope, operation);
	try {
		return await operation;
	} finally {
		if (opening.get(auth.scope) === operation) opening.delete(auth.scope);
	}
}

/** Exact locally recorded SID mapping only; never a listing/title inference. */
export async function startupForSession(
	auth: StartupAuthorization,
	client: RelayEndpoints,
	sessionId: string,
): Promise<StartupCoordinator | null> {
	if (!current(auth)) return null;
	// A legacy ordinary editor (including its durable empty discard) is already
	// authoritative for this generation; do not replace it with a vault import.
	const ordinary = await hasOrdinarySessionDraft(sessionId, auth.scope);
	if (!current(auth)) return null;
	if (ordinary) {
		await reconcileOrdinarySessionDraft(sessionId, auth.scope).catch(
			() => undefined,
		);
		return null;
	}
	// Discovery joins at most this SID's locator and its exact record. The
	// adopted outbox wins over a draft-only import of the same SID; an incomplete
	// locator is not permission to bind or to take a different record's queue.
	const adopted = await startupDeviceStore.get(
		adoptedSessionKey(auth.scope, sessionId),
	);
	if (!current(auth)) return null;
	if (adopted !== null) {
		const owner = await openMappedSession(adopted, sessionId, auth, client);
		if (!current(auth)) return null;
		if (owner) return owner;
	}
	const mapped = await startupDeviceStore.get(
		sessionIndexKey(auth.scope, sessionId),
	);
	if (!current(auth)) return null;
	if (mapped !== null && mapped !== adopted)
		return openMappedSession(mapped, sessionId, auth, client);
	// An incomplete adoption must not fall through to an import of its editor.
	if (adopted !== null) return null;
	const recovered = await recoveredEditor(sessionId, auth);
	if (recovered !== null && current(auth)) {
		// This new owner is not in the coordinator map yet. Register the WHOLE
		// import so retirement drains it before purge, including its second write.
		return runPrivateWrite(async () => {
			if (!current(auth)) return null;
			// The requested SID comes from the current authenticated conversation, not
			// from recovery bytes. Rebuild ONLY its editor with an empty fresh outbox.
			const key = JSON.stringify([auth.scope, randomUUID()]);
			const record: StartupRecord = {
				version: 1,
				scope: key,
				phase: "ready",
				sessionId,
				selection: null,
				queue: [],
				draft: recoveryDraftSchema.parse(JSON.parse(recovered)),
			};
			await startupDeviceStore.set(
				key,
				JSON.stringify({
					...record,
					draftRecoveryAuthority: getDraftRecoveryAuthority(),
					draftMirrorPending: false,
					draftRecoveryEligible: false,
				}),
			);
			if (!current(auth)) return null;
			await startupDeviceStore.set(sessionIndexKey(auth.scope, sessionId), key);
			if (!current(auth)) return null;
			const owner = new StartupCoordinator(
				key,
				dependencies(key, auth, client, false),
			);
			await owner.ready;
			if (!current(auth)) {
				owner.revoke();
				return null;
			}
			coordinators.set(key, owner);
			await restoreOptionalDraft(owner, key, auth);
			const ordinary = await hasOrdinarySessionDraft(sessionId, auth.scope);
			if (!current(auth) || ordinary) {
				// Keep the committed record/SID pointer: the mapped branch can reopen a fresh owner.
				owner.pause();
				coordinators.delete(key);
				recoveryOrigins.delete(key);
				return null;
			}
			return owner;
		});
	}
	return null;
}

async function openMappedSession(
	key: string,
	sessionId: string,
	auth: StartupAuthorization,
	client: RelayEndpoints,
): Promise<StartupCoordinator | null> {
	const exact = (record: StartupRecord) =>
		record.sessionId === sessionId &&
		(record.phase === "ready" || record.phase === "blocked");
	try {
		const identity: unknown = JSON.parse(key);
		if (
			!Array.isArray(identity) ||
			identity.length !== 2 ||
			identity[0] !== auth.scope ||
			typeof identity[1] !== "string" ||
			!LOCAL_ID.test(identity[1])
		)
			return null;

		let candidate: StartupCoordinator | undefined;
		if (coordinators.has(key)) {
			// Validate the exact durable record even for an in-memory owner, but
			// do not overwrite that owner's live draft reconciliation metadata.
			const raw = await startupDeviceStore.get(key);
			if (!current(auth) || raw === null) return null;
			const record = JSON.parse(raw) as StartupRecord | null;
			if (!record || !exact(record) || !validRecord(record, key)) return null;
		} else {
			candidate = new StartupCoordinator(
				key,
				dependencies(key, auth, client, false),
			);
			await candidate.ready;
			if (!current(auth) || !exact(candidate.snapshot())) return null;
		}
		// Reuse an owner opened concurrently, not a second writer for this key.
		const owner = coordinators.get(key) ?? candidate;
		if (!owner || !exact(owner.snapshot())) return null;
		coordinators.set(key, owner);
		if (owner !== candidate) owner.bind(dependencies(key, auth, client, false));
		await restoreOptionalDraft(owner, key, auth);
		return current(auth) ? owner : null;
	} catch {
		// This exact record is unreadable; never translate it into a different
		// editor (or bind an in-memory one without its durable authority).
		return null;
	}
}

export async function retireStartupCoordinators(): Promise<void> {
	const owners = [...coordinators.values()];
	for (const owner of owners) owner.revoke();
	/* `quiesce`, not `flush`: retirement is where a drain still sitting inside
	 * `deps.send` must be waited for, and only `quiesce` covers the flight. */
	await Promise.all(owners.map((owner) => owner.quiesce()));
	await Promise.allSettled([...opening.values()]);
	await startupDeviceStore.clear();
	coordinators.clear();
	opening.clear();
	recoveryEditors.clear();
	recoveryOrigins.clear();
}
registerStartupAuthorizationCleanup(retireStartupCoordinators);
