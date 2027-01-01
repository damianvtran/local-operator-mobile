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

const CARD_A = "approval-card-A";
const CARD_B = "approval-card-B";
const NOT_READY_COPY = () => t("mobile.operator_pairing.approval_not_ready");

function scriptedAuthorityClient(
	behavior: {
		unconfiguredFor?: readonly string[];
		signedRefusedFor?: readonly string[];
	} = {},
) {
	const trace: string[] = [];
	const unconfigured = new Set(behavior.unconfiguredFor ?? []);
	const signedRefused = new Set(behavior.signedRefusedFor ?? []);
	const client = {
		async command(
			_sessionId: string,
			body: {
				op?: string;
				approved?: boolean;
				operator_sig?: string;
				request_id?: string;
			},
		) {
			if (body.op === "ask_answer") {
				trace.push("ask_answer");
				throw new Error("network down");
			}
			if (body.approved === false) {
				trace.push("deny-plain");
				return { ok: true };
			}
			const req = body.request_id ?? "";
			if (typeof body.operator_sig === "string") {
				if (signedRefused.has(req)) {
					trace.push(`approve-signed-refused:${req}`);
					throw new RelayError("rejected", "operator authority required", {
						status: 422,
						code: "operator_authority_required",
					});
				}
				trace.push(`approve-signed:${req}`);
				return { ok: true, detail: "approved" };
			}
			if (unconfigured.has(req)) {
				trace.push(`approve-plain-unconfigured:${req}`);
				throw new RelayError(
					"rejected",
					"operator authority is not installed on this computer",
					{ status: 422, code: "operator_authority_unconfigured" },
				);
			}
			trace.push(`approve-plain:${req}`);
			throw new RelayError("rejected", "operator authority required", {
				status: 422,
				code: "operator_authority_required",
			});
		},
		async operatorChallenge(
			sessionId: string,
			input: { action: "approve"; request_id: string },
		) {
			trace.push(`challenge:${input.request_id}`);
			return {
				challenge: "cd".repeat(32),
				expires_s: 60,
				session_id: sessionId,
				action: "approve" as const,
				request_id: input.request_id,
			};
		},
	} as unknown as RelayEndpoints;
	return { client, trace };
}

async function pairScreenCompletePairing() {
	const cert = certForCurrentKey();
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
	return { cert, storage, adapter, pairEndpoints };
}

async function renderFocused(client: RelayEndpoints, focused: boolean) {
	await act(async () => root!.render(createElement(Host, { client, focused })));
	await settle();
}

it("approves on the first tap with an existing phone key after local certificate loss", async () => {
	const { cert, storage, pairEndpoints } = await pairScreenCompletePairing();
	await storage.clear();
	const { client, trace } = scriptedAuthorityClient();
	client.pairingStatus = vi.fn(async (id: string) => ({
		...(await pairEndpoints.pairingStatus(id)),
	}));
	await renderFocused(client, true);
	expect(trace).toEqual([]);
	await act(async () => composer!.answerApproval(CARD_A, true, false));
	await settle();
	expect(composer!.error).toBeNull();
	expect(composer!.authorityRequestId).toBeNull();
	expect(client.pairingStatus).toHaveBeenCalledWith(cert.deviceId);
	expect(trace).toEqual([
		`approve-plain:${CARD_A}`,
		`challenge:${CARD_A}`,
		`approve-signed:${CARD_A}`,
	]);
	expect((await storage.read())?.certificate).toBe(cert.certificate);
	await act(async () => composer!.answerApproval(CARD_B, true, false));
	await settle();
	expect(trace.at(-1)).toBe(`approve-signed:${CARD_B}`);
	expect(client.pairingStatus).toHaveBeenCalledTimes(1);
});

describe("useComposer D1 focus-return refusal clearing boundaries", () => {
	it("keeps the refusal explanation and Pair shortcut when backing out of /pair without pairing", async () => {
		const { client } = scriptedAuthorityClient();
		await renderFocused(client, true);

		await act(async () => {
			composer!.answerApproval(CARD_A, true, false);
		});
		await settle();
		expect(composer!.error).toBe(NOT_READY_COPY());
		expect(composer!.authorityRequestId).toBe(CARD_A);

		// Push /pair: route blurs without unmounting; card's Pair stays available.
		await renderFocused(client, false);
		expect(composer!.authorityRequestId).toBe(CARD_A);

		// User taps Pair on /pair (a pending request is filed) but backs out before
		// the computer confirms: pairing certificate record is still absent.
		const adapter = await (
			await import("@/connection/storage")
		).expoSecureStore();
		const pendingStorage = createPendingPairStorage(adapter);
		await pendingStorage.write({
			version: 1,
			requestId: "req_aaaaaaaaaaaaa",
			deviceId: certForCurrentKey().deviceId,
			approvalId: "appr_unfinished",
			np: base64UrlEncode(new Uint8Array(32).fill(1)),
			nd: base64UrlEncode(new Uint8Array(32).fill(2)),
			computerPub: base64UrlEncode(
				p256.getPublicKey(hexToBytes(`${"0".repeat(63)}2`), false),
			),
			mode: "confirm",
			expiresAt: Date.now() / 1000 + 300,
		});
		const storage = createPairingStorage(adapter);
		expect(await storage.read()).toBeNull();

		// Back on the session route: refusal AND Pair remedy must still be there.
		await renderFocused(client, true);
		expect(await storage.read()).toBeNull();
		expect(composer!.error).toBe(NOT_READY_COPY());
		expect(composer!.authorityRequestId).toBe(CARD_A);
		const pairButtonWouldRender =
			composer!.error !== null && composer!.authorityRequestId === CARD_A;
		expect(pairButtonWouldRender).toBe(true);
	});

	it("keeps an unrelated non-pair error and never holds a mismatched authorityRequestId", async () => {
		// Variant 1: card B's unconfigured failure replaces card A's refusal while focused.
		const { client } = scriptedAuthorityClient({
			unconfiguredFor: [CARD_B],
		});
		await renderFocused(client, true);
		await act(async () => {
			composer!.answerApproval(CARD_A, true, false);
		});
		await settle();
		expect(composer!.authorityRequestId).toBe(CARD_A);

		await act(async () => {
			composer!.answerApproval(CARD_B, true, false);
		});
		await settle();
		const cardBError = composer!.error;
		expect(cardBError).toBeTruthy();
		expect(cardBError).not.toBe(NOT_READY_COPY());
		// State is coherent: card B's non-pair error never carries card A's remedy.
		expect(composer!.authorityRequestId).toBeNull();

		await renderFocused(client, false);
		await renderFocused(client, true);
		expect(composer!.error).toBe(cardBError);
		expect(composer!.authorityRequestId).toBeNull();
	});

	it("keeps an unrelated error that arrives while blurred with a stale Pair id", async () => {
		const { client } = scriptedAuthorityClient({
			unconfiguredFor: [CARD_B],
		});
		await renderFocused(client, true);
		await act(async () => {
			composer!.answerApproval(CARD_A, true, false);
		});
		await settle();
		expect(composer!.authorityRequestId).toBe(CARD_A);

		// Leave for /pair while card A's refusal is on screen, then an unrelated
		// failure lands while blurred, and separately an ask failure after a refusal.
		await renderFocused(client, false);
		await act(async () => {
			composer!.answerApproval(CARD_B, true, false);
		});
		await settle();
		const blurredUnrelated = composer!.error;
		expect(blurredUnrelated).toBeTruthy();
		expect(blurredUnrelated).not.toBe(NOT_READY_COPY());
		await renderFocused(client, true);
		expect(composer!.error).toBe(blurredUnrelated);
		expect(composer!.authorityRequestId).toBeNull();

		// answerAsk failure after a fresh card A refusal also replaces coherently.
		await act(async () => {
			composer!.answerApproval(CARD_A, true, false);
		});
		await settle();
		expect(composer!.authorityRequestId).toBe(CARD_A);
		await act(async () => {
			composer!.answerAsk("ask-9", "yes", 0);
		});
		await settle();
		const askError = composer!.error;
		expect(askError).toBeTruthy();
		expect(composer!.authorityRequestId).toBeNull();
		await renderFocused(client, false);
		await renderFocused(client, true);
		expect(composer!.error).toBe(askError);
	});

	it("keeps a different card's fresh refusal that arrived while blurred on /pair", async () => {
		const { client } = scriptedAuthorityClient();
		await renderFocused(client, true);
		await act(async () => {
			composer!.answerApproval(CARD_A, true, false);
		});
		await settle();
		expect(composer!.authorityRequestId).toBe(CARD_A);

		await renderFocused(client, false);
		// Fresh refusal for card B arrives DURING the blurred visit.
		await act(async () => {
			composer!.answerApproval(CARD_B, true, false);
		});
		await settle();
		expect(composer!.authorityRequestId).toBe(CARD_B);
		const freshCardBError = composer!.error;
		expect(freshCardBError).toBe(NOT_READY_COPY());

		await renderFocused(client, true);
		expect(composer!.authorityRequestId).toBe(CARD_B);
		expect(composer!.error).toBe(freshCardBError);
		expect(
			composer!.error !== null && composer!.authorityRequestId === CARD_B,
		).toBe(true);
	});

	it("keeps a blurred card B refusal even when pairing completed after it arrived", async () => {
		const { client } = scriptedAuthorityClient();
		await renderFocused(client, true);
		await act(async () => {
			composer!.answerApproval(CARD_A, true, false);
		});
		await settle();
		expect(composer!.authorityRequestId).toBe(CARD_A);

		await renderFocused(client, false);
		// Card B's refusal arrives first while blurred; user THEN completes
		// pairing during the same visit. On focus, `improved` is true, so only
		// matching the captured requestId protects card B's newer refusal.
		await act(async () => {
			composer!.answerApproval(CARD_B, true, false);
		});
		await settle();
		expect(composer!.authorityRequestId).toBe(CARD_B);
		const cardBRefusal = composer!.error;
		await pairScreenCompletePairing();

		await renderFocused(client, true);
		expect(composer!.authorityRequestId).toBe(CARD_B);
		expect(composer!.error).toBe(cardBRefusal);
		const pairButtonForB =
			composer!.error !== null && composer!.authorityRequestId === CARD_B;
		expect(pairButtonForB).toBe(true);
	});
});
