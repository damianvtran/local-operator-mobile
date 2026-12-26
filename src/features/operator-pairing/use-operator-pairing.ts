import { useIsFocused } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Platform } from "react-native";
import { useConnection } from "@/features/auth/connection-provider";
import { type NoParamKey, t } from "@/i18n";
import { isRelayError } from "@/relay";
import {
	type AuthorityEvaluation,
	type AuthorityReason,
	applyPairingStatus,
	evaluateAuthority,
	type PairingRecord,
} from "./authority";
import {
	existingDevicePoint,
	type HardwareKeyAdapter,
	nativeHardwareKey,
} from "./hardware";
import {
	checkAvailability,
	completePairing,
	fileRequest,
	type PairingEndpoints,
	PairingRefusalError,
	pollRequest,
	STATUS_POLL_MS,
	sasFor,
	TERMINAL_REASONS,
	UNAVAILABLE_POLL_MS,
	withdrawRequest,
} from "./pair-flow";
import { createPairingPoller, PAIRING_POLL_TIMEOUT_MS } from "./polling";
import {
	defaultPairingStorage,
	defaultPendingPairStorage,
	type PairingStorage,
	type PendingPair,
	type PendingPairStorage,
} from "./storage";

export type PairingEndedReason = "denied" | "expired" | "withdrawn" | "strikes";

export type PairingScreenState =
	| { kind: "hydrating" }
	| { kind: "checking" }
	| { kind: "unpaired" }
	| { kind: "unavailable" }
	| { kind: "unsupported" }
	| { kind: "computer-unsupported" }
	| { kind: "filing" }
	| {
			kind: "waiting";
			pending: PendingPair;
			sas: string;
			reason: string;
			since: number;
	  }
	| { kind: "ended"; why: PairingEndedReason }
	| { kind: "ready"; deviceId: string; name?: string; deadline: number }
	| {
			kind: "authority-not-ready";
			deviceId: string;
			name?: string;
			deadline: number;
			reason?: AuthorityReason;
	  }
	| { kind: "busy-same"; requestId: string; resumable: boolean }
	| { kind: "busy-other" }
	| { kind: "rate-limited"; until: number | null }
	| { kind: "revoked" }
	| { kind: "error"; error: ErrorValue; code?: string };

type ErrorValue = { key: NoParamKey } | { detail: string };

const ENDED_BY_REASON: Record<string, PairingEndedReason> = {
	denied_by_user: "denied",
	expired: "expired",
	withdrawn: "withdrawn",
	strikes_exhausted: "strikes",
};

const initialState: PairingScreenState = { kind: "hydrating" };

export function stateForRecord(
	record: PairingRecord,
	evaluation: AuthorityEvaluation,
): PairingScreenState {
	if (evaluation.kind === "ready") {
		return {
			kind: "ready",
			deviceId: record.deviceId,
			deadline: record.deadline,
			...(record.name === undefined ? {} : { name: record.name }),
		};
	}
	if (evaluation.kind === "authority-not-ready") {
		return {
			kind: "authority-not-ready",
			deviceId: record.deviceId,
			deadline: record.deadline,
			...(evaluation.reason === undefined ? {} : { reason: evaluation.reason }),
			...(record.name === undefined ? {} : { name: record.name }),
		};
	}
	if (evaluation.kind === "pending") return { kind: "unpaired" };
	return { kind: "error", error: { key: "mobile.operator_pairing.key_error" } };
}

function errorFromFailure(
	failure: unknown,
): Extract<PairingScreenState, { kind: "error" }> {
	if (failure instanceof PairingRefusalError) {
		const code =
			failure.code ??
			(Number.isFinite(failure.status) ? String(failure.status) : undefined);
		return {
			kind: "error",
			error: { key: "mobile.operator_pairing.error_refused" },
			...(code === undefined ? {} : { code }),
		};
	}
	if (isRelayError(failure)) {
		if (failure.status === undefined)
			return {
				kind: "error",
				error: { key: "mobile.operator_pairing.network_error" },
			};
		const code = failure.code ?? String(failure.status);
		return {
			kind: "error",
			error: { key: "mobile.operator_pairing.error_refused" },
			code,
		};
	}
	return {
		kind: "error",
		error: { key: "mobile.operator_pairing.status_error" },
	};
}

function deviceName(): string {
	// Localized, plain and well under pair_op's 64-character display bound; a
	// hardcoded English "Phone" would put English on the computer's card in every
	// locale.
	return t("mobile.operator_pairing.default_name");
}

function devicePlatform(): "ios" | "android" | "web" {
	return Platform.OS === "android"
		? "android"
		: Platform.OS === "web"
			? "web"
			: "ios";
}

/** Owns pairing hydration, the terminal-free request flow and its foreground
 * status polling. Returning to this screen only hydrates/checks pairing; it
 * never answers an approval. */
export function useOperatorPairing() {
	const { relay } = useConnection();
	const focused = useIsFocused();
	const [foreground, setForeground] = useState(
		AppState.currentState === "active",
	);
	const active = focused && foreground;
	const activeRef = useRef(active);
	activeRef.current = active;
	const [state, setState] = useState<PairingScreenState>(initialState);
	const [cancelNote, setCancelNote] = useState<string | null>(null);
	const [checking, setChecking] = useState(false);
	const operationRef = useRef(0);
	const storageRef = useRef<Promise<PairingStorage> | null>(null);
	const pendingStorageRef = useRef<Promise<PendingPairStorage> | null>(null);
	const hardwareRef = useRef<Promise<HardwareKeyAdapter> | null>(null);
	const pollerRef = useRef<ReturnType<typeof createPairingPoller> | null>(null);

	useEffect(() => {
		const subscription = AppState.addEventListener("change", (value) =>
			setForeground(value === "active"),
		);
		return () => subscription.remove();
	}, []);

	const getStorage = useCallback(() => {
		storageRef.current ??= defaultPairingStorage();
		return storageRef.current;
	}, []);
	const getPendingStorage = useCallback(() => {
		pendingStorageRef.current ??= defaultPendingPairStorage();
		return pendingStorageRef.current;
	}, []);
	const getHardware = useCallback(() => {
		hardwareRef.current ??= nativeHardwareKey();
		return hardwareRef.current;
	}, []);

	const settle = useCallback(
		async (
			pending: PendingPair,
			reason: string,
			endpoints: PairingEndpoints | null,
		) => {
			const operation = operationRef.current;
			if (reason === "paired") {
				const client = endpoints ?? relay();
				if (!client) {
					setState({
						kind: "error",
						error: { key: "mobile.operator_pairing.no_relay_error" },
					});
					return;
				}
				try {
					const done = await completePairing({
						endpoints: client,
						hardware: await getHardware(),
						storage: await getStorage(),
						pendingStorage: await getPendingStorage(),
						pending,
					});
					if (operation !== operationRef.current) return;
					setState(stateForRecord(done.record, done.evaluation));
				} catch (failure) {
					if (operation !== operationRef.current) return;
					setState(errorFromFailure(failure));
				}
				return;
			}
			try {
				await (await getPendingStorage()).clear();
			} catch {
				/* Nothing useful to show; the status is already settled. */
			}
			if (operation !== operationRef.current) return;
			setState({
				kind: "ended",
				why: ENDED_BY_REASON[reason] ?? "expired",
			});
		},
		[getHardware, getPendingStorage, getStorage, relay],
	);

	const resume = useCallback(
		async (
			saved: PendingPair,
			reportFailure: boolean,
			knownOperation?: number,
		) => {
			const endpoints = relay();
			const operation = knownOperation ?? ++operationRef.current;
			pollerRef.current?.stop();
			if (!endpoints) {
				if (reportFailure) {
					setState({
						kind: "error",
						error: { key: "mobile.operator_pairing.no_relay_error" },
					});
					return;
				}
				const hardware = await getHardware();
				const sas = await sasFor(saved, hardware);
				if (operation !== operationRef.current) return;
				setState({
					kind: "waiting",
					pending: saved,
					sas,
					reason: "waiting",
					since: Date.now(),
				});
				return;
			}
			try {
				const status = await pollRequest(endpoints, saved.requestId);
				if (operation !== operationRef.current) return;
				if (TERMINAL_REASONS.has(status.reason)) {
					await settle(saved, status.reason, endpoints);
					return;
				}
				const hardware = await getHardware();
				const sas = await sasFor(saved, hardware);
				if (operation !== operationRef.current) return;
				setState({
					kind: "waiting",
					pending: saved,
					sas,
					reason: status.reason,
					since: Date.now(),
				});
			} catch (failure) {
				if (operation !== operationRef.current) return;
				if (reportFailure) {
					setState(errorFromFailure(failure));
					return;
				}
				/* An unreadable request is not worth a scary error on open: drop it
				 * and let the person start again from the intro. */
				try {
					await (await getPendingStorage()).clear();
				} catch {
					/* Best effort; the corrupted record will fail parsing again. */
				}
				if (operation === operationRef.current) setState({ kind: "unpaired" });
			}
		},
		[getHardware, getPendingStorage, relay, settle],
	);

	const file = useCallback(
		async (endpoints: PairingEndpoints, operation: number) => {
			setCancelNote(null);
			setState({ kind: "filing" });
			try {
				const hardware = await getHardware();
				const outcome = await fileRequest({
					endpoints,
					name: deviceName(),
					platform: devicePlatform(),
					pendingStorage: await getPendingStorage(),
					storage: await getStorage(),
					hardware,
				});
				if (operation !== operationRef.current) return;
				switch (outcome.kind) {
					case "filed": {
						const sas = await sasFor(outcome.pending, hardware);
						if (operation !== operationRef.current) return;
						setState({
							kind: "waiting",
							pending: outcome.pending,
							sas,
							reason: "waiting",
							since: Date.now(),
						});
						return;
					}
					case "busy_same": {
						const saved = await (await getPendingStorage()).read();
						if (operation !== operationRef.current) return;
						setState({
							kind: "busy-same",
							requestId: outcome.requestId,
							resumable: saved?.requestId === outcome.requestId,
						});
						return;
					}
					case "busy_other":
						setState({ kind: "busy-other" });
						return;
					case "rate_limited":
						setState({
							kind: "rate-limited",
							until:
								outcome.retryAfterS === null
									? null
									: Date.now() + outcome.retryAfterS * 1000,
						});
						return;
					case "revoked":
						setState({ kind: "revoked" });
						return;
					case "unavailable":
						setState({ kind: "unavailable" });
						return;
				}
			} catch (failure) {
				if (operation !== operationRef.current) return;
				setState(errorFromFailure(failure));
			}
		},
		[getHardware, getPendingStorage, getStorage],
	);

	const start = useCallback(async () => {
		const endpoints = relay();
		if (!endpoints) {
			setState({
				kind: "error",
				error: { key: "mobile.operator_pairing.no_relay_error" },
			});
			return;
		}
		const operation = ++operationRef.current;
		pollerRef.current?.stop();
		setCancelNote(null);
		setState({ kind: "checking" });
		try {
			const availability = await checkAvailability(endpoints);
			if (operation !== operationRef.current) return;
			if (availability === "unsupported") {
				setState({ kind: "computer-unsupported" });
				return;
			}
			if (availability === "unavailable") {
				setState({ kind: "unavailable" });
				return;
			}
			await file(endpoints, operation);
		} catch (failure) {
			if (operation !== operationRef.current) return;
			setState(errorFromFailure(failure));
		}
	}, [file, relay]);

	const retry = useCallback(async () => {
		/* A `key_error` retry follows a missing or mismatched hardware key: any
		 * saved pending request belonged to the old key and its SAS cannot be
		 * resumed, so start a fresh filing for the current hardware key. */
		if (
			state.kind === "error" &&
			"key" in state.error &&
			state.error.key === "mobile.operator_pairing.key_error"
		) {
			await (await getPendingStorage()).clear();
			await start();
			return;
		}
		const saved = await (await getPendingStorage()).read();
		if (saved) await resume(saved, true);
		else await start();
	}, [getPendingStorage, resume, start, state]);

	const continueSaved = useCallback(async () => {
		const saved = await (await getPendingStorage()).read();
		if (saved) await resume(saved, true);
		else await start();
	}, [getPendingStorage, resume, start]);

	const cancel = useCallback(
		async (requestId: string, thenFile: boolean) => {
			const endpoints = relay();
			setCancelNote(null);
			if (!endpoints) {
				setCancelNote(t("mobile.operator_pairing.no_relay_error"));
				return;
			}
			const operation = operationRef.current;
			try {
				const outcome = await withdrawRequest({
					endpoints,
					hardware: await getHardware(),
					pendingStorage: await getPendingStorage(),
					requestId,
				});
				if (operation !== operationRef.current) return;
				if (outcome === "in_progress") {
					setCancelNote(t("mobile.operator_pairing.withdraw_in_progress"));
					return;
				}
				if (thenFile) await file(endpoints, operation);
				else setState({ kind: "ended", why: "withdrawn" });
			} catch {
				if (operation !== operationRef.current) return;
				setCancelNote(t("mobile.operator_pairing.withdraw_failed"));
			}
		},
		[file, getHardware, getPendingStorage, relay],
	);

	const cancelEarlier = useCallback(
		(requestId: string) => cancel(requestId, true),
		[cancel],
	);

	const checkStatus = useCallback(async () => {
		const endpoints = relay();
		if (!endpoints) {
			setState({
				kind: "error",
				error: { key: "mobile.operator_pairing.no_relay_error" },
			});
			return;
		}
		setChecking(true);
		try {
			const storage = await getStorage();
			const current = await storage.read();
			if (!current) {
				setState({ kind: "unpaired" });
				return;
			}
			const status = await endpoints.pairingStatus(current.deviceId);
			const point = await existingDevicePoint(await getHardware());
			const next = applyPairingStatus(current, status, point);
			await storage.write(next);
			setState(
				stateForRecord(next, evaluateAuthority(next, point, Date.now())),
			);
		} catch (failure) {
			setState(errorFromFailure(failure));
		} finally {
			setChecking(false);
		}
	}, [getHardware, getStorage, relay]);

	useEffect(() => {
		let live = true;
		const operation = ++operationRef.current;
		void (async () => {
			setState(initialState);
			try {
				const hardware = await getHardware();
				if (!(await hardware.isHardwareBackedAvailable())) {
					if (live) setState({ kind: "unsupported" });
					return;
				}
				const storage = await getStorage();
				const stored = await storage.read();
				if (!live || operation !== operationRef.current) return;
				if (stored) {
					const point = await existingDevicePoint(hardware);
					if (!live || operation !== operationRef.current) return;
					const evaluation = evaluateAuthority(stored, point, Date.now());
					setState(stateForRecord(stored, evaluation));
					return;
				}
				const pendingStorage = await getPendingStorage();
				const pending = await pendingStorage.read();
				if (!live || operation !== operationRef.current) return;
				if (pending) {
					await resume(pending, false, operation);
					return;
				}
				const endpoints = relay();
				if (!endpoints) {
					setState({
						kind: "error",
						error: { key: "mobile.operator_pairing.no_relay_error" },
					});
					return;
				}
				const availability = await checkAvailability(endpoints);
				if (!live || operation !== operationRef.current) return;
				if (availability === "unsupported")
					setState({ kind: "computer-unsupported" });
				else if (availability === "unavailable")
					setState({ kind: "unavailable" });
				else setState({ kind: "unpaired" });
			} catch (failure) {
				if (!live || operation !== operationRef.current) return;
				setState(errorFromFailure(failure));
			}
		})();
		return () => {
			live = false;
			operationRef.current += 1;
			pollerRef.current?.stop();
		};
	}, [getHardware, getPendingStorage, getStorage, relay, resume]);

	/* Unavailable means the computer's Phone access toggle is off right now. While
	 * the screen stays visible, re-read availability every 5 s and advance once
	 * when it turns on, so returning from the computer continues on its own. */
	useEffect(() => {
		if (!active || state.kind !== "unavailable") return;
		let stopped = false;
		let inFlight = false;
		let advancing = false;
		const timer = setInterval(() => {
			if (stopped || inFlight || advancing) return;
			const endpoints = relay();
			if (!endpoints) return;
			inFlight = true;
			void checkAvailability(endpoints)
				.then((availability) => {
					if (stopped || advancing || availability !== "available") return;
					advancing = true;
					void start();
				})
				.catch(() => {
					/* Transient reachability blip: try again on the next tick. */
				})
				.finally(() => {
					inFlight = false;
				});
		}, UNAVAILABLE_POLL_MS);
		return () => {
			stopped = true;
			clearInterval(timer);
		};
	}, [active, relay, state.kind, start]);

	const waitingPending = state.kind === "waiting" ? state.pending : null;
	useEffect(() => {
		if (!active || waitingPending === null) return;
		const deadline =
			waitingPending.expiresAt > 0
				? waitingPending.expiresAt * 1000
				: Date.now() + PAIRING_POLL_TIMEOUT_MS;
		const poller = createPairingPoller({
			deadline,
			intervalMs: STATUS_POLL_MS,
			isActive: () => activeRef.current,
			onPoll: async () => {
				const endpoints = relay();
				if (!endpoints) return;
				try {
					const status = await pollRequest(endpoints, waitingPending.requestId);
					if (!activeRef.current) return;
					if (TERMINAL_REASONS.has(status.reason)) {
						await settle(waitingPending, status.reason, endpoints);
						return;
					}
					setState((previous) =>
						previous.kind === "waiting" &&
						previous.pending.requestId === waitingPending.requestId
							? { ...previous, reason: status.reason }
							: previous,
					);
				} catch {
					/* Transient: the next tick asks again. */
				}
			},
			onDeadline: () => {
				void (async () => {
					const operation = operationRef.current;
					try {
						await (await getPendingStorage()).clear();
					} catch {
						/* Best effort; the expired request cannot be approved. */
					}
					if (operation === operationRef.current)
						setState({ kind: "ended", why: "expired" });
				})();
			},
		});
		pollerRef.current = poller;
		poller.start();
		return () => {
			poller.stop();
			if (pollerRef.current === poller) pollerRef.current = null;
		};
	}, [active, getPendingStorage, relay, settle, waitingPending]);

	return {
		state,
		cancelNote,
		checking,
		start,
		retry,
		continueSaved,
		cancel,
		cancelEarlier,
		checkStatus,
	};
}
