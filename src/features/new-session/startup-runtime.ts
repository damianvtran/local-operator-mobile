import { randomUUID } from "expo-crypto";
import { z } from "zod";
import {
	getStartupAuthorization,
	registerStartupAuthorizationCleanup,
} from "@/connection/startup-authorization";
import { promptImageSchema } from "@/contracts/schemas";
import {
	durableStartLicence,
	gatedStart,
	liveDurableStart,
} from "@/features/home/start-targets";
import {
	draftKey,
	hasOrdinaryDraftIntent,
	hasOrdinarySessionDraft,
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
import { sendPersistedCommand } from "@/relay/send-command";
import {
	StartupCoordinator,
	type StartupDeps,
	StartupDispatchVeto,
	type StartupDraft,
	type StartupRecord,
	validRecord,
} from "./startup-coordinator";
import { startupDeviceStore } from "./startup-device-store";
import { waitForLiveSession } from "./startup-reopen";

const LOCAL_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const activeKey = (scope: string) => JSON.stringify([scope, "active"]);
const indexKey = (scope: string, sid: string) =>
	JSON.stringify([scope, "session", sid]);
const adoptedKey = (scope: string, sid: string) =>
	JSON.stringify([scope, "adopted", sid]);

export type StartupAuthorization = Readonly<{
	scope: string;
	revision: number;
}>;
const coordinators = new Map<string, StartupCoordinator>();
const opening = new Map<string, Promise<StartupCoordinator>>();
const importing = new Map<string, Promise<StartupCoordinator | null>>();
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
	eligible: () => boolean,
): Promise<boolean> {
	const origin = recoveryOrigins.get(key);
	const authority = getDraftRecoveryAuthority();
	const sid = owner.snapshot().sessionId;
	const canMirror = () =>
		eligible() &&
		current(auth) &&
		(sid === null || !hasOrdinaryDraftIntent(sid, auth.scope));
	if (
		!origin ||
		authority === null ||
		!canMirror() ||
		(origin.authority !== null && origin.authority !== authority)
	)
		return false;
	const revision = origin.revision;
	const draft = origin.hidden ?? owner.snapshot().draft;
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
			!canMirror() ||
			getDraftRecoveryAuthority() !== authority ||
			origin.revision !== revision
		)
			return false;
		const saved = await owner.persistRecoveryMetadata(() => {
			if (
				canMirror() &&
				getDraftRecoveryAuthority() === authority &&
				origin.revision === revision
			)
				origin.pending = false;
		}, canMirror);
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
	eligible: () => boolean,
): Promise<void> {
	const authority = getDraftRecoveryAuthority();
	const origin = recoveryOrigins.get(key);
	if (
		authority === null ||
		!eligible() ||
		!current(auth) ||
		(origin?.authority != null && origin.authority !== authority)
	)
		return;
	if (origin?.pending) {
		if (!(await mirrorOrdinaryDraft(owner, key, auth, eligible))) return;
		// A locally edited imported draft was deliberately hidden offline. Reveal
		// its current ordinary value only after matching fresh proof and handoff.
		if (origin.hidden !== null)
			await owner.restoreDraft(
				origin.hidden,
				() => {
					origin.hidden = null;
				},
				eligible,
			);
		return;
	}
	if (origin && !origin.eligible && origin.authority === null) return;
	const raw = await recoveredEditor(owner.snapshot().sessionId, auth);
	if (raw !== null && current(auth) && eligible())
		await owner.restoreDraft(
			recoveryDraftSchema.parse(JSON.parse(raw)),
			() => {
				if (origin) {
					origin.authority = authority;
					origin.hidden = null;
					origin.eligible = false;
				}
			},
			eligible,
		);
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
	const activeKey =
		recoveryEditors.get(generation) ??
		(activeId === null ? null : JSON.stringify([generation, activeId]));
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
		if (sid !== null && !hasOrdinaryDraftIntent(sid, generation)) {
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
	eligible = () => false,
	rawRecord?: string,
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
	return {
		store: {
			load: async () => {
				const value = rawRecord ?? (await startupDeviceStore.get(key));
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
			locateAdoption: (sid) =>
				startupDeviceStore.set(adoptedKey(auth.scope, sid), key),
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
			if (owner) void mirrorOrdinaryDraft(owner, key, auth, eligible);
		},
		uuid: randomUUID,
		isCurrent: () => current(auth),
		/* Through the agent/team gate (`start-targets.ts` `gatedStart`): this is
		 *  also the path a RESTORED record replays by on `resume()`, before the
		 *  home has rendered, so the capability check must live here, not only
		 *  in the screen. A body naming no target is sent unchanged. */
		keyedStart: (signal) => durableStartLicence(client, signal),
		start: (request, active, proof) =>
			gatedStart(client, request, () => {
				assertDispatch(active);
				const licence = proof?.current() ? proof : liveDurableStart(client);
				if (
					!licence ||
					licence.keyed !== (request.create_request_id !== undefined)
				)
					throw new StartupDispatchVeto("licence");
			}),
		recover: async (sid, active, signal) => {
			const ack = await client.resumeSession(
				sid,
				() => assertDispatch(active),
				signal,
			);
			return (
				active() &&
				ack.session_id === sid &&
				ack.pid > 0 &&
				(await waitForLiveSession(client, sid, ack.pid, signal, active))
			);
		},
		send: async (sessionId, envelope, active) => {
			const beforeFetch = () => assertDispatch(active);
			beforeFetch();
			await sendPersistedCommand({
				// Keep the ordinary sender's envelope semantics, but also fence its
				// eventual fetch (including op reconciliation) after credentials.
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

function assertDispatch(active: () => boolean) {
	if (!active()) throw new StartupDispatchVeto("visit");
}

async function getOwner(
	key: string,
	auth: StartupAuthorization,
	client: RelayEndpoints,
	recoverDraft: boolean,
	raw?: string,
) {
	let owner = coordinators.get(key);
	if (!owner) {
		owner = new StartupCoordinator(
			key,
			dependencies(key, auth, client, recoverDraft, undefined, raw),
			false,
		);
		coordinators.set(key, owner);
	}
	await owner.ready;
	return owner;
}

/** Discovery/rotation own selection, not transport. Every operation starts
 * with the acknowledged pointer, even if a preceding New was refused. */
export async function openStartup(
	auth: StartupAuthorization,
	client: RelayEndpoints,
	fresh = false,
): Promise<StartupCoordinator> {
	const previous = opening.get(auth.scope);
	const ensureCurrent = () => {
		if (!current(auth)) throw new Error("authorization changed");
	};
	const operation = (async () => {
		if (previous) await previous.catch(() => undefined);
		ensureCurrent();
		const pointer = activeKey(auth.scope);
		const selected = await startupDeviceStore.get(pointer);
		ensureCurrent();
		if (selected !== null && !LOCAL_ID.test(selected))
			throw new Error("invalid provisional identity");
		const id = selected ?? randomUUID();
		const key = JSON.stringify([auth.scope, id]);
		const owner = await getOwner(key, auth, client, true);
		ensureCurrent();
		const { sessionId, queue, phase } = owner.snapshot();
		if (
			fresh &&
			(sessionId !== null ||
				queue.length !== 0 ||
				owner.hasPendingAdmission() ||
				phase === "unconfirmed" ||
				phase === "starting")
		) {
			if (sessionId !== null)
				await startupDeviceStore.set(indexKey(auth.scope, sessionId), key);
			ensureCurrent();
			const nextId = randomUUID();
			const nextKey = JSON.stringify([auth.scope, nextId]);
			const next = new StartupCoordinator(
				nextKey,
				dependencies(nextKey, auth, client, false),
				false,
			);
			try {
				if (!(await next.edit("", [])))
					throw new Error("new startup draft was not saved");
				ensureCurrent();
				await startupDeviceStore.set(pointer, nextId);
				ensureCurrent();
			} catch (failure) {
				recoveryOrigins.delete(nextKey);
				throw failure;
			}
			coordinators.set(nextKey, next);
			recoveryEditors.set(auth.scope, nextKey);
			return next;
		}
		if (selected === null) await startupDeviceStore.set(pointer, id);
		ensureCurrent();
		recoveryEditors.set(auth.scope, key);
		return owner;
	})();
	opening.set(auth.scope, operation);
	try {
		return await operation;
	} finally {
		if (opening.get(auth.scope) === operation) opening.delete(auth.scope);
	}
}

function exact(record: StartupRecord, sessionId: string) {
	return (
		record.sessionId === sessionId &&
		(record.phase === "ready" || record.phase === "blocked")
	);
}

async function openMappedSession(
	key: string | null,
	sessionId: string,
	auth: StartupAuthorization,
	client: RelayEndpoints,
	settledOnly = false,
): Promise<StartupCoordinator | null> {
	if (key === null || !current(auth)) return null;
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
		if (settledOnly) {
			// The active pointer named this owner. An in-progress edit cannot
			// erase its already-adopted SID or hide its FIFO during navigation.
			const warm = coordinators.get(key);
			const record = warm?.snapshot();
			if (
				record?.loaded &&
				exact(record, sessionId) &&
				validRecord(record, key)
			)
				return warm ?? null;
		}
		const raw = await startupDeviceStore.get(key, settledOnly);
		if (raw === null || !current(auth)) return null;
		const record = JSON.parse(raw) as StartupRecord;
		if (
			!validRecord(record, key) ||
			!exact(record, sessionId) ||
			!recoveryDraftSchema.safeParse(record.draft).success
		)
			return null;
		const owner = await getOwner(key, auth, client, false, raw);
		return exact(owner.snapshot(), sessionId) ? owner : null;
	} catch {
		return null; // a malformed/foreign locator cannot grant a visit
	}
}

/** Exact owning records only. The v1 active-only fallback is two settled reads,
 * never openStartup (which can wait on an unrelated owner's writes). */
export async function startupForSession(
	auth: StartupAuthorization,
	client: RelayEndpoints,
	sessionId: string,
): Promise<StartupCoordinator | null> {
	const eligible = () =>
		current(auth) && !hasOrdinaryDraftIntent(sessionId, auth.scope);
	if (
		!eligible() ||
		(await hasOrdinarySessionDraft(sessionId, auth.scope)) ||
		!eligible()
	)
		return null;
	const locator = await startupDeviceStore.get(
		adoptedKey(auth.scope, sessionId),
	);
	// This is the requested SID's own witness record. Let its commit settle so
	// a draft-only legacy index cannot steal the editor during that commit.
	let owner = await openMappedSession(locator, sessionId, auth, client);
	if (!owner) {
		const mapped = await startupDeviceStore.get(
			indexKey(auth.scope, sessionId),
		);
		owner = await openMappedSession(mapped, sessionId, auth, client);
	}
	if (!owner) {
		const id = await startupDeviceStore.get(activeKey(auth.scope), true);
		if (id !== null && LOCAL_ID.test(id))
			owner = await openMappedSession(
				JSON.stringify([auth.scope, id]),
				sessionId,
				auth,
				client,
				true,
			);
	}
	if (owner || locator !== null) return eligible() ? owner : null;
	const recovered = await recoveredEditor(sessionId, auth);
	if (recovered === null || !eligible()) return null;
	const index = indexKey(auth.scope, sessionId);
	const previous = importing.get(index);
	if (previous) return previous;
	// The optional vault can only stage an editor, never a receipt or FIFO.
	const operation = runPrivateWrite(async () => {
		if ((await hasOrdinarySessionDraft(sessionId, auth.scope)) || !eligible())
			return null;
		const existing = await startupDeviceStore.get(index);
		if (existing !== null)
			return openMappedSession(existing, sessionId, auth, client);
		if (!eligible()) return null;
		const key = JSON.stringify([auth.scope, randomUUID()]);
		const record: ProvenanceRecord = {
			version: 1,
			scope: key,
			phase: "ready",
			sessionId,
			selection: null,
			queue: [],
			draft: recoveryDraftSchema.parse(JSON.parse(recovered)),
			draftRecoveryAuthority: getDraftRecoveryAuthority() ?? undefined,
			draftMirrorPending: false,
			draftRecoveryEligible: false,
		};
		const raw = JSON.stringify(record);
		await startupDeviceStore.set(key, raw);
		if (!eligible()) return null;
		await startupDeviceStore.set(index, key);
		return eligible() ? getOwner(key, auth, client, false, raw) : null;
	});
	importing.set(index, operation);
	try {
		return await operation;
	} finally {
		if (importing.get(index) === operation) importing.delete(index);
	}
}

/** The only runtime binding seam. Discovery may have finished in an older
 * visit; check ordinary intent again here and all the way through pre-fetch. */
export function attachStartup(
	owner: StartupCoordinator,
	auth: StartupAuthorization,
	client: RelayEndpoints,
	visit: () => boolean,
	sessionId?: string,
) {
	let attached = true;
	const key = owner.snapshot().scope;
	const eligible = () =>
		attached &&
		visit() &&
		current(auth) &&
		(sessionId === undefined
			? recoveryEditors.get(auth.scope) === key
			: exact(owner.snapshot(), sessionId) &&
				!hasOrdinaryDraftIntent(sessionId, auth.scope));
	if (!eligible()) return null;
	const detach = owner.bind(
		dependencies(key, auth, client, sessionId === undefined, eligible),
		eligible,
	);
	return {
		eligible,
		reconcile: () => restoreOptionalDraft(owner, key, auth, eligible),
		release: () => {
			attached = false;
			detach();
		},
	};
}

export async function retireStartupCoordinators(): Promise<void> {
	const owners = [...coordinators.values()];
	for (const owner of owners) owner.revoke();
	/* `quiesce`, not `flush`: retirement is where a drain still sitting inside
	 * `deps.send` must be waited for, and only `quiesce` covers the flight. */
	await Promise.all(owners.map((owner) => owner.quiesce()));
	await Promise.allSettled([...opening.values(), ...importing.values()]);
	await startupDeviceStore.clear();
	coordinators.clear();
	opening.clear();
	importing.clear();
	recoveryEditors.clear();
	recoveryOrigins.clear();
}
registerStartupAuthorizationCleanup(retireStartupCoordinators);
