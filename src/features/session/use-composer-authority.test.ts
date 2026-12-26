// biome-ignore-all lint/style/noNonNullAssertion: mounted root and hook state are asserted present before each use.
import { randomUUID } from "node:crypto";
import { p256 } from "@noble/curves/nist.js";
import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	base64UrlEncode,
	deviceIdFor,
	hexToBytes,
	uncompressedPoint,
} from "@/features/operator-pairing/crypto";
import {
	completePairing,
	type PairingEndpoints,
} from "@/features/operator-pairing/pair-flow";
import {
	createPairingStorage,
	createPendingPairStorage,
} from "@/features/operator-pairing/storage";
import { outbox } from "@/features/session/outbox";
import { clearPendingEchoes } from "@/features/session/pending-echo";
import {
	type ComposerState,
	useComposer,
} from "@/features/session/use-composer";
import { t } from "@/i18n";
import { type RelayEndpoints, RelayError } from "@/relay";
import { type DomShim, installDomShim } from "@/testing/dom-shim";

/* Real `useComposer` + real `submitApprovalAnswer` / `signApprovalProof` /
 * `completePairing` / SecureStore JSON `parsePairingRecord` round-trip, with only
 * native SecureStore and the hardware module edge substituted in memory. */

const h = vi.hoisted(() => ({
	secure: new Map<string, string>(),
	key: {
		scalar: (() => {
			const b = new Uint8Array(32);
			b[31] = 2;
			return b;
		})(),
	},
}));

vi.mock("@/connection/storage", async (importOriginal) => {
	const original =
		await importOriginal<typeof import("@/connection/storage")>();
	const adapter = {
		async getItemAsync(key: string) {
			return h.secure.get(key) ?? null;
		},
		async setItemAsync(key: string, value: string) {
			h.secure.set(key, value);
		},
		async deleteItemAsync(key: string) {
			h.secure.delete(key);
		},
	};
	return {
		...original,
		expoSecureStore: async () => adapter,
		thisDeviceOnlyAccessibility: async () => "afterFirstUnlock",
	};
});

const hwAdapter = {
	async getPublicKey(_keyId: string) {
		const { p256 } = await import("@noble/curves/nist.js");
		return { publicKey: p256.getPublicKey(h.key.scalar, true) };
	},
	async generateKey(_keyId: string) {
		const { p256 } = await import("@noble/curves/nist.js");
		return { publicKey: p256.getPublicKey(h.key.scalar, true) };
	},
	async sign(_keyId: string, data: Parameters<typeof p256.sign>[0]) {
		return p256.sign(data, h.key.scalar, { format: "compact" });
	},
	async deleteKey(_keyId: string) {},
	async isHardwareBackedAvailable() {
		return true;
	},
};

vi.mock("@/features/operator-pairing/hardware", async (importOriginal) => {
	const original =
		await importOriginal<
			typeof import("@/features/operator-pairing/hardware")
		>();
	return {
		...original,
		nativeHardwareKey: async () => hwAdapter,
	};
});

vi.mock("expo-crypto", () => ({ randomUUID }));
vi.mock("@/features/session/envelope-store", async (importOriginal) => {
	const original =
		await importOriginal<typeof import("@/features/session/envelope-store")>();
	const relay = await import("@/relay");
	const stores = new Map<
		string,
		InstanceType<typeof relay.RetryEnvelopeStore>
	>();
	return {
		...original,
		envelopeStoreFor: (sessionId: string) => {
			let store = stores.get(sessionId);
			if (!store) {
				store = new relay.RetryEnvelopeStore({
					store: relay.memoryEnvelopeStore(),
				});
				stores.set(sessionId, store);
			}
			return store;
		},
	};
});

function certForCurrentKey() {
	const point65 = uncompressedPoint(p256.getPublicKey(h.key.scalar, true));
	const spki = base64UrlEncode(point65);
	const deviceId = deviceIdFor(point65);
	const nowS = Math.floor(Date.now() / 1000);
	const body = {
		v: 1,
		device_id: deviceId,
		label: "qa phone",
		issued_at: nowS - 30,
		not_after: nowS + 3600,
		spki,
	};
	const domain = new TextEncoder().encode("lop-operator-device-v1\u0000");
	const json = new TextEncoder().encode(JSON.stringify(body));
	const joined = new Uint8Array(domain.length + json.length);
	joined.set(domain, 0);
	joined.set(json, domain.length);
	return {
		deviceId,
		notAfter: body.not_after,
		certificate: `${base64UrlEncode(joined)}.c2ln`,
	};
}

const SID = "session-authority-focus";
const REQUEST_ID = "approval-focus-1";
let dom: DomShim | null = null;
let root: ReturnType<typeof createRoot> | null = null;
let composer: ComposerState | null = null;

function Host({
	client,
	focused,
}: {
	client: RelayEndpoints | null;
	focused: boolean;
}) {
	const [draft, setDraft] = useState("");
	const [images, setImages] = useState<import("@/contracts").PromptImage[]>([]);
	composer = useComposer({
		sessionId: SID,
		source: {
			endpoints: client,
			baseUrl: null,
			fromOrigin: false,
			reason: "ok",
		},
		streaming: false,
		ended: false,
		focused,
		capabilities: null,
		editor: { draft, images, setDraft, setImages },
	});
	return null;
}

const settle = async () => {
	for (let i = 0; i < 8; i++)
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 10));
		});
};

beforeEach(async () => {
	/* Pre-warm lazy dynamic imports (`expo-secure-store`, `expo-hardware-key`)
	 * so Vite SSR module resolution/transform completes BEFORE the timed
	 * `answerApproval` round-trips rather than inside their wait window. */
	const { defaultPairingStorage } = await import(
		"@/features/operator-pairing/storage"
	);
	await defaultPairingStorage();
	h.secure.clear();
	composer = null;
	clearPendingEchoes();
	dom = installDomShim();
	root = createRoot(dom.container as Element);
});

afterEach(async () => {
	outbox.abandonAll();
	await act(async () => root?.unmount());
	root = null;
	dom?.dispose();
	dom = null;
	clearPendingEchoes();
});

describe("useComposer approval authority remedy across /pair navigation (D1)", () => {
	it("clears the stale Pair refusal on focus return and approves with a signed retry, leaving unrelated errors intact", async () => {
		const cert = certForCurrentKey();
		const trace: string[] = [];
		const client = {
			async command(
				_sessionId: string,
				body: { op?: string; approved?: boolean; operator_sig?: string },
			) {
				if (body.op === "ask_answer") {
					trace.push("ask_answer");
					throw new Error("network down");
				}
				if (body.approved === false) {
					trace.push("deny-plain");
					return { ok: true };
				}
				if (typeof body.operator_sig === "string") {
					trace.push("approve-signed");
					return { ok: true, detail: "approved" };
				}
				trace.push("approve-plain");
				throw new RelayError("rejected", "operator authority required", {
					status: 422,
					code: "operator_authority_required",
				});
			},
			async operatorChallenge(
				sessionId: string,
				input: { action: "approve"; request_id: string },
			) {
				trace.push("challenge");
				return {
					challenge: "cd".repeat(32),
					expires_s: 60,
					session_id: sessionId,
					action: "approve" as const,
					request_id: input.request_id,
				};
			},
		} as unknown as RelayEndpoints;

		await act(async () =>
			root!.render(createElement(Host, { client, focused: true })),
		);
		await settle();

		// 1. Unpaired Approve fails -> Pair remedy on card (stays on while focused).
		await act(async () => {
			composer!.answerApproval(REQUEST_ID, true, false);
		});
		await settle();
		expect(
			composer!.error,
			`trace=${JSON.stringify(trace)} sending=${composer!.sending}`,
		).toBe(t("mobile.operator_pairing.approval_not_ready"));
		expect(composer!.authorityRequestId).toBe(REQUEST_ID);
		expect(trace).toEqual(["approve-plain", "challenge"]);

		// 2. Push /pair: session route blurs without unmounting.
		await act(async () =>
			root!.render(createElement(Host, { client, focused: false })),
		);
		await settle();
		expect(composer!.authorityRequestId).toBe(REQUEST_ID);

		// 3. Pairing completes on /pair through real completePairing -> SecureStore.
		const adapter = await (
			await import("@/connection/storage")
		).expoSecureStore();
		const storage = createPairingStorage(adapter);
		const pendingStorage = createPendingPairStorage(adapter);
		const computerPoint = p256.getPublicKey(
			hexToBytes(`${"0".repeat(63)}2`),
			false,
		);
		const pending = {
			version: 1 as const,
			requestId: "req_aaaaaaaaaaaaa",
			deviceId: cert.deviceId,
			approvalId: "appr_1",
			np: base64UrlEncode(new Uint8Array(32).fill(7)),
			nd: base64UrlEncode(new Uint8Array(32).fill(8)),
			computerPub: base64UrlEncode(computerPoint),
			mode: "confirm" as const,
			expiresAt: Date.now() / 1000 + 300.456,
		};
		await pendingStorage.write(pending);
		const pairEndpoints = {
			async pairingStatus(deviceId: string) {
				return {
					paired: true,
					device_id: deviceId,
					certificate: cert.certificate,
					operator_key_id: "ab".repeat(16),
					scope: ["approve"],
					exp: cert.notAfter,
					authority_ready: true,
				};
			},
		} as unknown as PairingEndpoints;
		const done = await completePairing({
			endpoints: pairEndpoints,
			hardware: hwAdapter,
			storage,
			pendingStorage,
			pending,
		});
		expect(done.evaluation.kind).toBe("ready");
		expect(await storage.read()).not.toBeNull();

		// 4. Return to session: stale not-ready refusal and Pair id are gone.
		await act(async () =>
			root!.render(createElement(Host, { client, focused: true })),
		);
		await settle();
		expect(composer!.error).toBeNull();
		expect(composer!.authorityRequestId).toBeNull();

		// 5. User taps Approve again -> signed retry runs and settles.
		trace.length = 0;
		await act(async () => {
			composer!.answerApproval(REQUEST_ID, true, false);
		});
		await settle();
		expect(trace).toEqual(["approve-plain", "challenge", "approve-signed"]);
		expect(composer!.error).toBeNull();
		expect(composer!.authorityRequestId).toBeNull();

		// 6. Negative control: an unrelated non-authority error is NOT wiped on blur+focus.
		await act(async () => {
			composer!.answerAsk("ask-1", "yes", 0);
		});
		await settle();
		const unrelatedError = composer!.error;
		expect(unrelatedError).toBeTruthy();
		expect(composer!.authorityRequestId).toBeNull();
		await act(async () =>
			root!.render(createElement(Host, { client, focused: false })),
		);
		await act(async () =>
			root!.render(createElement(Host, { client, focused: true })),
		);
		await settle();
		expect(composer!.error).toBe(unrelatedError);
	});
});
