import { useIsFocused } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { useConnection } from "@/features/auth/connection-provider";
import { type NoParamKey, t } from "@/i18n";
import { isRelayError } from "@/relay";
import {
	type AuthorityEvaluation,
	applyPairingStatus,
	evaluateAuthority,
	PairingMismatchError,
	type PairingRecord,
} from "./authority";
import { deviceIdFor, encodePoint, type uncompressedPoint } from "./crypto";
import {
	existingDevicePoint,
	type HardwareKeyAdapter,
	loadOrCreateDevicePoint,
	nativeHardwareKey,
} from "./hardware";
import { createPairingPoller, PAIRING_POLL_TIMEOUT_MS } from "./polling";
import { defaultPairingStorage, type PairingStorage } from "./storage";

export type PairingScreenState = {
	kind:
		| "hydrating"
		| "unpaired"
		| "unsupported"
		| "claiming"
		| "pending"
		| "ready"
		| "authority-not-ready";
	deviceId?: string;
	name?: string;
	deadline?: number;
};

type ErrorValue = { key: NoParamKey } | { detail: string };
type DeviceBytes = ReturnType<typeof uncompressedPoint>;

const initialState: PairingScreenState = { kind: "hydrating" };

/** Owns pairing hydration, claim recovery and foreground polling. Returning to
 * this screen only hydrates/checks pairing; it never answers an approval. */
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
	const [code, setCode] = useState("");
	const [name, setName] = useState("");
	const [error, setError] = useState<ErrorValue | null>(null);
	const [checking, setChecking] = useState(false);
	const recordRef = useRef<PairingRecord | null>(null);
	const operationRef = useRef(0);
	const statusInFlight = useRef(false);
	const storageRef = useRef<Promise<PairingStorage> | null>(null);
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
	const getHardware = useCallback(() => {
		hardwareRef.current ??= nativeHardwareKey();
		return hardwareRef.current;
	}, []);
	const commitRecord = useCallback((record: PairingRecord | null) => {
		recordRef.current = record;
	}, []);
	const showError = useCallback((failure: unknown, fallback: NoParamKey) => {
		setError(
			isRelayError(failure) && failure.displayableMessage
				? { detail: failure.displayableMessage }
				: { key: fallback },
		);
	}, []);
	const showEvaluation = useCallback(
		(record: PairingRecord, evaluation: AuthorityEvaluation) => {
			const kind = evaluation.kind === "invalid" ? "unpaired" : evaluation.kind;
			setState((current) =>
				current.kind === kind &&
				current.deviceId === record.deviceId &&
				current.deadline === record.deadline &&
				current.name === record.name
					? current
					: {
							kind,
							deviceId: record.deviceId,
							name: record.name,
							deadline: record.deadline,
						},
			);
		},
		[],
	);

	const refreshStatus = useCallback(
		async (manual: boolean): Promise<AuthorityEvaluation["kind"] | null> => {
			const current = recordRef.current;
			const client = relay();
			if (!current || !client || statusInFlight.current) return null;
			const operation = operationRef.current;
			statusInFlight.current = true;
			try {
				const status = await client.pairingStatus(current.deviceId);
				if (
					operation !== operationRef.current ||
					(!manual && !activeRef.current)
				)
					return null;
				if (!status.paired && current.pending) {
					showEvaluation(current, { kind: "pending" });
					if (manual) setError(null);
					return "pending";
				}

				const hardware = await getHardware();
				const point = await existingDevicePoint(hardware);
				if (
					operation !== operationRef.current ||
					(!manual && !activeRef.current)
				)
					return null;
				const next = applyPairingStatus(current, status, point);
				const storage = await getStorage();
				await storage.write(next);
				if (operation !== operationRef.current) return null;
				commitRecord(next);
				const evaluation = evaluateAuthority(next, point, Date.now());
				if (evaluation.kind === "invalid")
					throw new PairingMismatchError(
						"stored pairing failed its readiness fence",
					);
				showEvaluation(next, evaluation);
				if (manual || evaluation.kind === "ready") setError(null);
				return evaluation.kind;
			} catch (failure) {
				if (
					operation === operationRef.current &&
					(manual || activeRef.current)
				) {
					showError(failure, "mobile.operator_pairing.status_error");
					if (recordRef.current?.pending)
						showEvaluation(recordRef.current, { kind: "pending" });
				}
				return null;
			} finally {
				statusInFlight.current = false;
			}
		},
		[commitRecord, getHardware, getStorage, relay, showError, showEvaluation],
	);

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
				if (!stored) {
					commitRecord(null);
					setState({ kind: "unpaired" });
					return;
				}
				const point = await existingDevicePoint(hardware);
				if (!live || operation !== operationRef.current) return;
				commitRecord(stored);
				const evaluation = evaluateAuthority(stored, point, Date.now());
				showEvaluation(stored, evaluation);
				if (evaluation.kind === "invalid")
					setError({ key: "mobile.operator_pairing.key_error" });
				else if (stored.pending && Date.now() >= stored.deadline)
					setError({ key: "mobile.operator_pairing.deadline_error" });
			} catch (failure) {
				if (!live || operation !== operationRef.current) return;
				setState({ kind: "unpaired" });
				showError(failure, "mobile.operator_pairing.key_error");
			}
		})();
		return () => {
			live = false;
			operationRef.current += 1;
			pollerRef.current?.stop();
		};
	}, [commitRecord, getHardware, getStorage, showError, showEvaluation]);

	useEffect(() => {
		if (
			!active ||
			state.kind !== "pending" ||
			state.deviceId === undefined ||
			state.deadline === undefined
		)
			return;
		const poller = createPairingPoller({
			deadline: state.deadline,
			isActive: () => activeRef.current,
			onPoll: () => refreshStatus(false).then(() => undefined),
			onDeadline: () =>
				setError({ key: "mobile.operator_pairing.deadline_error" }),
		});
		pollerRef.current = poller;
		poller.start();
		return () => {
			poller.stop();
			if (pollerRef.current === poller) pollerRef.current = null;
		};
	}, [active, refreshStatus, state.deadline, state.deviceId, state.kind]);

	const claim = useCallback(async () => {
		const client = relay();
		if (!client) {
			setError({ key: "mobile.operator_pairing.no_relay_error" });
			return;
		}
		const operation = ++operationRef.current;
		pollerRef.current?.stop();
		setState({ kind: "claiming" });
		setError(null);
		let attempted: PairingRecord | null = null;
		let point: DeviceBytes | null = null;
		try {
			const hardware = await getHardware();
			if (!(await hardware.isHardwareBackedAvailable())) {
				setState({ kind: "unsupported" });
				return;
			}
			point = await loadOrCreateDevicePoint(hardware);
			const deviceId = deviceIdFor(point);
			attempted = {
				version: 1,
				deviceId,
				spki: encodePoint(point),
				pending: true,
				deadline: Date.now() + PAIRING_POLL_TIMEOUT_MS,
				name: name.trim() || t("mobile.operator_pairing.default_name"),
			};
			const storage = await getStorage();
			// Persist before POST: an ambiguous response can now be reconciled by
			// status rather than blindly claimed a second time.
			await storage.write(attempted);
			if (operation !== operationRef.current) return;
			commitRecord(attempted);
			const answer = await client.claimPairing({
				code: code.trim(),
				spki: attempted.spki,
				name: attempted.name ?? "",
			});
			if (answer.device_id.toLowerCase() !== deviceId)
				throw new PairingMismatchError("claim response names a different key");
			if (operation !== operationRef.current) return;
			showEvaluation(attempted, { kind: "pending" });
		} catch (failure) {
			if (operation !== operationRef.current) return;
			const definite =
				isRelayError(failure) &&
				failure.status !== undefined &&
				failure.status >= 400 &&
				failure.status < 500 &&
				failure.status !== 408 &&
				failure.status !== 429;
			if (attempted && point && definite) {
				try {
					await (await getStorage()).clear();
				} catch (cleanupFailure) {
					showEvaluation(attempted, { kind: "pending" });
					showError(cleanupFailure, "mobile.operator_pairing.status_error");
					return;
				}
				commitRecord(null);
				setState({ kind: "unpaired" });
				showError(failure, "mobile.operator_pairing.claim_error");
				return;
			}
			if (attempted && point) {
				commitRecord(attempted);
				showEvaluation(attempted, { kind: "pending" });
				const outcome = await refreshStatus(true);
				if (outcome === null || outcome === "pending")
					setError({ key: "mobile.operator_pairing.claim_unknown" });
			} else {
				setState({ kind: "unpaired" });
				showError(failure, "mobile.operator_pairing.claim_error");
			}
		}
	}, [
		code,
		commitRecord,
		getHardware,
		getStorage,
		name,
		relay,
		refreshStatus,
		showError,
		showEvaluation,
	]);

	const checkStatus = useCallback(async () => {
		setChecking(true);
		try {
			await refreshStatus(true);
		} finally {
			setChecking(false);
		}
	}, [refreshStatus]);

	return {
		state,
		code,
		setCode,
		name,
		setName,
		error: error === null ? null : "key" in error ? t(error.key) : error.detail,
		checking,
		claim,
		checkStatus,
	};
}
