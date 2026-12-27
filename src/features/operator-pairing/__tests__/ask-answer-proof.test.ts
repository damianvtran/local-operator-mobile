import {
	createHash,
	createPublicKey,
	verify as opensslVerify,
} from "node:crypto";
import { p256 } from "@noble/curves/nist.js";
import { describe, expect, it, vi } from "vitest";
import type { Capabilities } from "@/contracts";
import { relayErrorFromResponse } from "@/relay/errors";
import { AuthorityNotReadyError } from "../approval";
import type {
	AskAnswerImage,
	AskAnswerMessageInput,
	AskAnswerReplyLike,
	AskProofFields,
	AskQuestionLike,
} from "../ask-answer-proof";
import {
	ASK_ANSWER_CHALLENGE_ACTION,
	ASK_ANSWER_DOMAIN,
	ASK_CHALLENGE_ATTEMPTS,
	ASK_CHALLENGE_RETRY_MS,
	answersDigest,
	askAnswerDigests,
	askAnswerMessageBytes,
	askProofForecast,
	askProofOutcomeKind,
	deliverAskAnswer,
	imagesDigest,
	questionsDigest,
	readAskPairingState,
	signAskAnswerProof,
} from "../ask-answer-proof";
import type { PairingRecord } from "../authority";
import {
	bytesToHex,
	DEVICE_KEY_ALIAS,
	hexToBytes,
	lengthPrefix,
	rawSignatureToDer,
} from "../crypto";
import type { HardwareKeyAdapter } from "../hardware";
import type { PairingStorage } from "../storage";
import vectorsJson from "./ask-answer-proof-vectors.json";
import {
	CHALLENGE,
	COMPRESSED_HEX,
	NOW_MS,
	OPERATOR_KEY_ID,
	point,
	readyRecord,
} from "./vectors";

/**
 * Golden vectors copied BYTE-IDENTICALLY (verified by `cmp`) from the core repo:
 *   local-operator/tests/fixtures/ask_answer_proof_vectors.json
 * at core commit fa22c10867e4c493f099413114e2a129df77927a (already byte-identical
 * on d520355164ecc8ef872a6306a45c0fd3b4c46c6f).
 * Core's producer is `local_operator/asks/answer_proof.py` (`message_for`) and
 * `local_operator/operator/verify.py` (`ask_answer_message`, `verify_signature`).
 */

interface GoldenVector {
	name: string;
	session_id: string;
	ask_id: string;
	act: "respond" | "revise" | "decline";
	challenge: string;
	questions: AskQuestionLike[];
	answers: Record<string, string[]> | null;
	images: AskAnswerImage[] | null;
	expected: {
		questions_sha256: string;
		answers_sha256: string;
		images_sha256: string;
		message_hex: string;
	};
	signature_der_hex: string;
}

const vectors = vectorsJson as unknown as {
	about: string;
	domain_utf8: string;
	public_point_hex: string;
	vectors: GoldenVector[];
};

/** P-256 SPKI DER prefix for a 65-byte uncompressed point (RFC 5480). */
const SPKI_DER_PREFIX = Buffer.from(
	"3059301306072a8648ce3d020106082a8648ce3d030107034200",
	"hex",
);
const opensslKey = createPublicKey({
	key: Buffer.concat([
		SPKI_DER_PREFIX,
		Buffer.from(vectors.public_point_hex, "hex"),
	]),
	format: "der",
	type: "spki",
});

const sha256HexNode = (bytes: Uint8Array): string =>
	createHash("sha256").update(bytes).digest("hex");

function relayFailure(status: number, body: unknown): Error {
	return relayErrorFromResponse({
		status,
		header: () => null,
		text: JSON.stringify(body),
		body,
	});
}

describe("ask-answer-proof golden vectors (pinned to core)", () => {
	it("carries all 12 core vectors and the exact domain tag", () => {
		expect(vectors.domain_utf8).toBe(ASK_ANSWER_DOMAIN);
		expect(ASK_ANSWER_DOMAIN).toBe("lop-ask-answer-v1\u0000");
		expect(ASK_ANSWER_CHALLENGE_ACTION).toBe("answer");
		expect(vectors.vectors).toHaveLength(12);
	});

	for (const vector of vectors.vectors) {
		it(`reproduces message and digests and verifies signature: ${vector.name}`, async () => {
			const input: AskAnswerMessageInput = {
				sessionId: vector.session_id,
				askId: vector.ask_id,
				act: vector.act,
				questions: vector.questions,
				answers: vector.answers,
				images: vector.images,
				challenge: vector.challenge,
			};
			const digests = askAnswerDigests(input);
			expect(digests.questions).toBe(vector.expected.questions_sha256);
			expect(digests.answers).toBe(vector.expected.answers_sha256);
			expect(digests.images).toBe(vector.expected.images_sha256);
			expect(questionsDigest(vector.questions)).toBe(
				vector.expected.questions_sha256,
			);

			const bytes = askAnswerMessageBytes(input);
			expect(bytesToHex(bytes)).toBe(vector.expected.message_hex);
			// Domain tag is 18 raw UTF-8 bytes (17 ASCII + NUL), never lp-prefixed;
			// immediately after it sits session_id's 4-byte BE length prefix.
			const domain = new TextEncoder().encode(ASK_ANSWER_DOMAIN);
			expect(domain).toHaveLength(18);
			expect(bytes.subarray(0, domain.length)).toEqual(domain);
			const afterDomain = bytes.subarray(domain.length, domain.length + 4);
			expect(Array.from(afterDomain)).toEqual([
				0,
				0,
				0,
				vector.session_id.length,
			]);

			const sigDer = hexToBytes(vector.signature_der_hex);
			// lowS: false because core's `verify_signature` (cryptography/OpenSSL
			// ECDSA) accepts high-S signatures (9/12 vectors are high-S) and phone
			// hardware keys do not normalize s to low-S. The phone only signs.
			expect(
				p256.verify(sigDer, bytes, hexToBytes(vectors.public_point_hex), {
					prehash: true,
					format: "der",
					lowS: false,
				}),
			).toBe(true);
			// Independent verifier cross-check: Node's OpenSSL EVP_DigestVerify.
			expect(
				opensslVerify(
					"sha256",
					Buffer.from(bytes),
					opensslKey,
					Buffer.from(sigDer),
				),
			).toBe(true);

			// Negative control: a one-byte tamper of the answer/message fails both.
			const tampered = Uint8Array.from(bytes);
			const last = tampered.length - 1;
			tampered[last] = (tampered[last] ?? 0) ^ 1;
			expect(
				p256.verify(sigDer, tampered, hexToBytes(vectors.public_point_hex), {
					prehash: true,
					format: "der",
					lowS: false,
				}),
			).toBe(false);
			expect(
				opensslVerify(
					"sha256",
					Buffer.from(tampered),
					opensslKey,
					Buffer.from(sigDer),
				),
			).toBe(false);
		});
	}
});

describe("canonical digests and message framing", () => {
	const q = (
		id: string,
		extra: Partial<AskQuestionLike> = {},
	): AskQuestionLike => ({
		id,
		question: `Q ${id}?`,
		options: [{ label: "A" }, { label: "B", description: null }],
		...extra,
	});

	it("decline zeroes answers and images but always signs questions", () => {
		const questions = [q("q1"), q("q2", { multi: true })];
		const base = {
			sessionId: "s1",
			askId: "a1",
			act: "decline" as const,
			questions,
			challenge: "a".repeat(64),
		};
		const clean = askAnswerMessageBytes(base);
		const noisy = askAnswerMessageBytes({
			...base,
			answers: { q1: ["x"] },
			images: [{ question_id: "q1", mime_type: "image/png", data_b64: "AAAA" }],
		});
		expect(bytesToHex(noisy)).toBe(bytesToHex(clean));
		// `answers_digest([], {})` is H("lop-ask-answers-v1", "0").
		expect(answersDigest([], {})).toBe(
			sha256HexNode(
				Buffer.concat([lengthPrefix("lop-ask-answers-v1"), lengthPrefix("0")]),
			),
		);
		expect(answersDigest([], {})).toBe(
			vectors.vectors.find((v) => v.name === "decline")?.expected
				.answers_sha256,
		);
		// Questions ARE still signed on a decline.
		const changedQ = askAnswerMessageBytes({
			...base,
			questions: [q("q1", { question: "Different?" }), q("q2")],
		});
		expect(bytesToHex(changedQ)).not.toBe(bytesToHex(clean));
	});

	it("iterates answers in the ASK's question order, not object key order", () => {
		const questions = [q("q1"), q("q2")];
		const a1 = answersDigest(questions, { q1: ["one"], q2: [] });
		const a2 = answersDigest(questions, { q2: [], q1: ["one"] });
		expect(a2).toBe(a1);
		const reversedQuestions = answersDigest([q("q2"), q("q1")], {
			q1: ["one"],
			q2: [],
		});
		expect(reversedQuestions).not.toBe(a1);
		expect(questionsDigest(questions)).not.toBe(
			questionsDigest([q("q2"), q("q1")]),
		);
	});

	it("treats absent optional fields as defaults and refuses coercions", () => {
		const minimal = questionsDigest([
			{ id: "q", question: "Hi?", options: [] },
		]);
		const explicitDefault = questionsDigest([
			{
				id: "q",
				question: "Hi?",
				options: [],
				command: "",
				multi: false,
				secret: false,
				persist: false,
				recommended: null,
				recommended_all: [],
			},
		]);
		expect(explicitDefault).toBe(minimal);

		expect(() =>
			questionsDigest([{ id: 5, question: "Hi?", options: [] }]),
		).toThrow();
		expect(() =>
			questionsDigest([{ id: "q", question: "Hi?", options: [{ label: 7 }] }]),
		).toThrow();
		expect(() =>
			questionsDigest([
				q("q", { recommended_all: [0, "1"] as unknown as number[] }),
			]),
		).toThrow();
		expect(() =>
			questionsDigest([
				q("q", { recommended_all: [true] as unknown as number[] }),
			]),
		).toThrow();
		// A string "true" must NOT coerce to truthy boolean silently on `id`.
		expect(() =>
			answersDigest([q("q1")], { q1: [5 as unknown as string] }),
		).toThrow();
	});

	it("refuses partial or extra answer maps (whole-map rule)", () => {
		const questions = [q("q1"), q("q2")];
		expect(() => answersDigest(questions, { q1: ["a"] })).toThrow();
		expect(() =>
			answersDigest(questions, { q1: ["a"], q2: [], q3: [] }),
		).toThrow();
		expect(() => answersDigest(questions, null)).toThrow();
		expect(() =>
			answersDigest(questions, [] as unknown as Record<string, string[]>),
		).toThrow();
	});

	it("validates base64 strictly in imagesDigest (length, alphabet, padding)", () => {
		const image = (data_b64: unknown): AskAnswerImage => ({
			question_id: "q1",
			mime_type: "image/png",
			data_b64,
		});
		for (const bad of [
			"", // empty bytes refused by answer_proof.py
			"AAA", // off-grid length
			"AA", // unpadded
			"A===",
			"====",
			"AA=A",
			"AA==\n",
			"AA-_", // base64url alphabet not allowed
			123,
			null,
		]) {
			expect(() => imagesDigest([image(bad)])).toThrow();
		}
		expect(() => imagesDigest({} as unknown as AskAnswerImage[])).toThrow();
		expect(() =>
			imagesDigest([
				{ question_id: 1, mime_type: "image/png", data_b64: "AA==" },
			]),
		).toThrow();

		// Canonical Python decode: `b64decode("AB==") == b"\\x00"`.
		const expected = imagesDigest([
			{ question_id: "q", mime_type: "image/png", data_b64: "AA==" },
		]);
		expect(
			imagesDigest([
				{ question_id: "q", mime_type: "image/png", data_b64: "AB==" },
			]),
		).toBe(expected);
	});

	it("rejects malformed challenges and non-string ids before framing", () => {
		const base = {
			sessionId: "s1",
			askId: "a1",
			act: "respond" as const,
			questions: [q("q1")],
			answers: { q1: ["A"] },
			images: null,
		};
		for (const challenge of ["", "abcd", "g".repeat(64), "a".repeat(63)]) {
			expect(() => askAnswerMessageBytes({ ...base, challenge })).toThrow();
		}
	});
});

function mutableStorage(record: PairingRecord | null): PairingStorage {
	return {
		async read() {
			return record;
		},
		async write() {},
		async clear() {},
	};
}

function hardwareMock(
	options: {
		getPublicKeyError?: unknown;
		signImpl?: HardwareKeyAdapter["sign"];
	} = {},
) {
	const raw = new Uint8Array(64);
	raw[0] = 0x80; // exercise DER integer leading-zero padding
	raw[31] = 1;
	raw[63] = 2;
	const sign = vi.fn(options.signImpl ?? (async () => Uint8Array.from(raw)));
	const getPublicKey = vi.fn(async () => {
		if (options.getPublicKeyError !== undefined)
			throw options.getPublicKeyError;
		return { publicKey: Uint8Array.from(hexToBytes(COMPRESSED_HEX)) };
	});
	const generateKey = vi.fn(async () => ({ publicKey: point() }));
	const hardware: HardwareKeyAdapter = {
		generateKey,
		getPublicKey,
		sign,
		isHardwareBackedAvailable: async () => true,
	};
	return { hardware, sign, getPublicKey, generateKey };
}

const baseMessage = (overrides: Partial<AskAnswerMessageInput> = {}) => ({
	sessionId: "session-1",
	askId: "a-1234",
	act: "respond" as const,
	questions: [
		{
			id: "q1",
			question: "Delete build?",
			options: [{ label: "Yes" }, { label: "No" }],
		},
	],
	answers: { q1: ["Yes"] },
	images: null,
	challenge: CHALLENGE,
	...overrides,
});

describe("signAskAnswerProof", () => {
	it("signs the unhashed framed bytes with DEVICE_KEY_ALIAS and returns DER hex proof", async () => {
		const { hardware, sign, generateKey } = hardwareMock();
		const proof = await signAskAnswerProof({
			...baseMessage(),
			storage: mutableStorage(readyRecord()),
			hardware,
			now: () => NOW_MS,
		});
		expect(sign).toHaveBeenCalledOnce();
		expect(generateKey).not.toHaveBeenCalled();
		const [keyId, data] = sign.mock.calls[0]!;
		expect(keyId).toBe(DEVICE_KEY_ALIAS);
		expect(bytesToHex(data)).toBe(
			bytesToHex(askAnswerMessageBytes(baseMessage())),
		);
		const expectedDer = bytesToHex(
			rawSignatureToDer(
				Uint8Array.from({ length: 64 }, (_, i) => {
					const b = new Uint8Array(64);
					b[0] = 0x80;
					b[31] = 1;
					b[63] = 2;
					return b[i]!;
				}),
			),
		);
		expect(proof).toEqual({
			operator_sig: expectedDer,
			operator_key_id: OPERATOR_KEY_ID,
			operator_cert: readyRecord().certificate,
		});
	});

	it("never mints a key or signs when unpaired, key-lost, or not ready", async () => {
		// No pairing record at all.
		const none = hardwareMock();
		await expect(
			signAskAnswerProof({
				...baseMessage(),
				storage: mutableStorage(null),
				hardware: none.hardware,
				now: () => NOW_MS,
			}),
		).rejects.toBeInstanceOf(AuthorityNotReadyError);
		expect(none.sign).not.toHaveBeenCalled();
		expect(none.generateKey).not.toHaveBeenCalled();

		// Hardware key evicted while certificate still stored.
		const evicted = hardwareMock({
			getPublicKeyError: Object.assign(new Error("gone"), {
				code: "KEY_NOT_FOUND",
			}),
		});
		await expect(
			signAskAnswerProof({
				...baseMessage(),
				storage: mutableStorage(readyRecord()),
				hardware: evicted.hardware,
				now: () => NOW_MS,
			}),
		).rejects.toMatchObject({
			name: "AuthorityNotReadyError",
			reason: "key-unavailable",
		});
		expect(evicted.sign).not.toHaveBeenCalled();
		expect(evicted.generateKey).not.toHaveBeenCalled();

		// Key evicted between getPublicKey and sign.
		const evictedAtSign = hardwareMock({
			signImpl: async () => {
				throw Object.assign(new Error("invalidated"), {
					code: "KEY_INVALIDATED",
				});
			},
		});
		await expect(
			signAskAnswerProof({
				...baseMessage(),
				storage: mutableStorage(readyRecord()),
				hardware: evictedAtSign.hardware,
				now: () => NOW_MS,
			}),
		).rejects.toMatchObject({
			name: "AuthorityNotReadyError",
			reason: "key-unavailable",
		});
		expect(evictedAtSign.generateKey).not.toHaveBeenCalled();

		// Expired certificate, or malformed challenge, never reaches hardware.sign.
		const expired = hardwareMock();
		await expect(
			signAskAnswerProof({
				...baseMessage(),
				storage: mutableStorage(readyRecord()),
				hardware: expired.hardware,
				now: () => 1_800_000_700_000,
			}),
		).rejects.toBeInstanceOf(AuthorityNotReadyError);
		expect(expired.sign).not.toHaveBeenCalled();
	});

	it("refuses a challenge not 64 hex chars without signing", async () => {
		const { hardware, sign } = hardwareMock();
		await expect(
			signAskAnswerProof({
				...baseMessage({ challenge: "not-hex" }),
				storage: mutableStorage(readyRecord()),
				hardware,
			}),
		).rejects.toThrow();
		expect(sign).not.toHaveBeenCalled();
	});
});

describe("readAskPairingState", () => {
	it("returns paired only for ready local authority, never mints keys", async () => {
		const hw = hardwareMock();
		expect(
			await readAskPairingState({
				storage: mutableStorage(readyRecord()),
				hardware: hw.hardware,
				now: () => NOW_MS,
			}),
		).toBe("paired");
		expect(hw.generateKey).not.toHaveBeenCalled();
		expect(hw.sign).not.toHaveBeenCalled();
	});

	it("distinguishes unpaired from key_lost when a stored certificate lost its key", async () => {
		expect(
			await readAskPairingState({
				storage: mutableStorage(null),
				hardware: hardwareMock().hardware,
			}),
		).toBe("unpaired");
		for (const code of ["KEY_NOT_FOUND", "KEY_INVALIDATED"]) {
			const hw = hardwareMock({
				getPublicKeyError: Object.assign(new Error(code), { code }),
			});
			expect(
				await readAskPairingState({
					storage: mutableStorage(readyRecord()),
					hardware: hw.hardware,
					now: () => NOW_MS,
				}),
			).toBe("key_lost");
			expect(hw.generateKey).not.toHaveBeenCalled();
		}
		// Expired certificate with intact key is not ready to sign -> unpaired.
		expect(
			await readAskPairingState({
				storage: mutableStorage(readyRecord()),
				hardware: hardwareMock().hardware,
				now: () => 1_800_000_700_000,
			}),
		).toBe("unpaired");
		// Storage failure is fail-safe unpaired, never throws.
		expect(
			await readAskPairingState({
				storage: {
					...mutableStorage(null),
					read: async () => {
						throw new Error("secure store unavailable");
					},
				},
			}),
		).toBe("unpaired");
	});
});

describe("askProofForecast and outcome kinds", () => {
	const caps = (block: unknown): Capabilities =>
		({
			ask_answer_proof: block,
		}) as Capabilities;

	it("mirrors web's forecast precedence", () => {
		const okBlock = { counts: true, reason: "ok" };
		expect(
			askProofForecast({
				capabilities: undefined,
				askProof: okBlock,
				pairing: "paired",
			}),
		).toEqual({ counts: false, reason: "relay_unsupported" });
		expect(
			askProofForecast({
				capabilities: caps({ available: true, version: 2 }),
				askProof: okBlock,
				pairing: "paired",
			}),
		).toEqual({ counts: false, reason: "relay_unsupported" });
		expect(
			askProofForecast({
				capabilities: caps({ available: false, version: 1 }),
				askProof: okBlock,
				pairing: "paired",
			}),
		).toEqual({ counts: false, reason: "relay_unsupported" });

		const liveCaps = caps({ available: true, version: 1 });
		for (const missing of [undefined, null]) {
			expect(
				askProofForecast({
					capabilities: liveCaps,
					askProof: missing,
					pairing: "paired",
				}),
			).toEqual({ counts: false, reason: "runtime_unsupported" });
		}
		expect(
			askProofForecast({
				capabilities: liveCaps,
				askProof: { counts: false, reason: "operator_key_file_only" },
				pairing: "paired",
			}),
		).toEqual({ counts: false, reason: "operator_key_file_only" });
		expect(
			askProofForecast({
				capabilities: liveCaps,
				askProof: { counts: false },
				pairing: "paired",
			}),
		).toEqual({ counts: false, reason: "not_counted" });
		expect(
			askProofForecast({
				capabilities: liveCaps,
				askProof: okBlock,
				pairing: "unpaired",
			}),
		).toEqual({ counts: false, reason: "unpaired" });
		expect(
			askProofForecast({
				capabilities: liveCaps,
				askProof: okBlock,
				pairing: "key_lost",
			}),
		).toEqual({ counts: false, reason: "key_lost" });
		expect(
			askProofForecast({
				capabilities: liveCaps,
				askProof: okBlock,
				pairing: "paired",
			}),
		).toEqual({ counts: true, reason: "ok" });

		expect(askProofOutcomeKind("unpaired")).toBe("pair_remedy");
		expect(askProofOutcomeKind("key_lost")).toBe("pair_remedy");
		expect(askProofOutcomeKind("operator_key_file_only")).toBe("not_counted");
		expect(askProofOutcomeKind("unsigned")).toBe("not_counted");
	});
});

const PROOF: AskProofFields = {
	operator_sig: "3006020101020102",
	operator_key_id: OPERATOR_KEY_ID,
	operator_cert: "cert.payload",
};

function senderHarness(
	overrides: {
		challenge?: (
			sessionId: string,
			input: { action: "answer"; request_id: string },
		) => Promise<{ challenge: string }>;
		sign?: (input: AskAnswerMessageInput) => Promise<AskProofFields>;
		plainReply?: AskAnswerReplyLike;
		signedReply?: AskAnswerReplyLike;
		delay?: (ms: number) => Promise<void>;
	} = {},
) {
	const requestChallenge = vi.fn(
		overrides.challenge ?? (async () => ({ challenge: CHALLENGE })),
	);
	const sign = vi.fn(
		overrides.sign ?? (async (_input: AskAnswerMessageInput) => ({ ...PROOF })),
	);
	const sendPlain = vi.fn(
		async (_sid: string, _body: Record<string, unknown>) =>
			overrides.plainReply ?? {
				ok: true,
				answer_proof: { counted: false, surface: "remote", reason: "unsigned" },
			},
	);
	const sendWithProof = vi.fn(
		async (_sid: string, _body: Record<string, unknown> & AskProofFields) =>
			overrides.signedReply ?? {
				ok: true,
				answer_proof: { counted: true, surface: "phone", reason: "ok" },
			},
	);
	const delay = vi.fn(overrides.delay ?? (async (_ms: number) => undefined));
	return {
		senders: { requestChallenge, sign, sendPlain, sendWithProof, delay },
		requestChallenge,
		sign,
		sendPlain,
		sendWithProof,
		delay,
	};
}

describe("deliverAskAnswer: proof decides label, never delivery, never twice", () => {
	const command = {
		op: "ask_respond",
		ask_id: "a-1234",
		answers: { q1: ["Yes"] },
	};
	const inputFor = (
		h: ReturnType<typeof senderHarness>,
		mode = { counts: true, reason: "ok" },
		extra: Partial<Parameters<typeof deliverAskAnswer>[0]> = {},
	) => ({
		sessionId: "session-1",
		askId: "a-1234",
		act: "respond" as const,
		command,
		questions: baseMessage().questions,
		answers: { q1: ["Yes"] },
		images: null,
		mode,
		senders: h.senders,
		...extra,
	});

	it("not countable -> plain once, zero challenge or sign calls", async () => {
		const h = senderHarness();
		const out = await deliverAskAnswer(
			inputFor(h, { counts: false, reason: "operator_key_file_only" }),
		);
		expect(h.requestChallenge).not.toHaveBeenCalled();
		expect(h.sign).not.toHaveBeenCalled();
		expect(h.sendPlain).toHaveBeenCalledOnce();
		expect(h.sendPlain).toHaveBeenCalledWith("session-1", command);
		expect(h.sendWithProof).not.toHaveBeenCalled();
		expect(out).toEqual({
			reply: expect.objectContaining({ ok: true }),
			counted: false,
			reason: "operator_key_file_only",
			signed: false,
		});
	});

	it("countable -> 1 challenge (action answer), signs, 1 signed send", async () => {
		const h = senderHarness();
		const out = await deliverAskAnswer(inputFor(h));
		expect(h.requestChallenge).toHaveBeenCalledOnce();
		expect(h.requestChallenge).toHaveBeenCalledWith("session-1", {
			action: "answer",
			request_id: "a-1234",
		});
		expect(h.sign).toHaveBeenCalledOnce();
		expect(h.sign.mock.calls[0]![0]).toMatchObject({
			sessionId: "session-1",
			askId: "a-1234",
			act: "respond",
			challenge: CHALLENGE,
			answers: { q1: ["Yes"] },
		});
		expect(h.sendPlain).not.toHaveBeenCalled();
		expect(h.sendWithProof).toHaveBeenCalledOnce();
		expect(h.sendWithProof.mock.calls[0]![1]).toEqual({ ...command, ...PROOF });
		expect(out).toMatchObject({ counted: true, reason: "ok", signed: true });
	});

	it("decline can sign (act decline, null answers/images)", async () => {
		const h = senderHarness();
		await deliverAskAnswer(
			inputFor(
				h,
				{ counts: true, reason: "ok" },
				{
					act: "decline",
					command: { op: "ask_decline", ask_id: "a-1234" },
					answers: null,
				},
			),
		);
		expect(h.sign.mock.calls[0]![0]).toMatchObject({
			act: "decline",
			answers: null,
			images: null,
		});
		expect(h.sendWithProof.mock.calls[0]![1]).toEqual({
			op: "ask_decline",
			ask_id: "a-1234",
			...PROOF,
		});
	});

	it("retries ONLY retryable 503 session_not_running with exponential backoff on the challenge alone", async () => {
		let calls = 0;
		const h = senderHarness({
			challenge: async () => {
				calls += 1;
				if (calls <= 2) {
					throw relayFailure(503, {
						error: "this conversation could not be woken to sign the answer",
						code: "session_not_running",
						retryable: true,
					});
				}
				return { challenge: CHALLENGE };
			},
		});
		const onWaking = vi.fn();
		const out = await deliverAskAnswer(
			inputFor(h, { counts: true, reason: "ok" }, { onWaking }),
		);
		expect(h.requestChallenge).toHaveBeenCalledTimes(3);
		expect(h.delay.mock.calls.map((c) => c[0])).toEqual([2000, 4000]);
		expect(onWaking).toHaveBeenCalledTimes(2);
		expect(h.sign).toHaveBeenCalledOnce();
		expect(h.sendWithProof).toHaveBeenCalledOnce();
		expect(h.sendPlain).not.toHaveBeenCalled();
		expect(out.counted).toBe(true);

		// Exhausting the default 5 attempts spans 2+4+8+16 = 30 s then sends plain ONCE.
		const alwaysLate = senderHarness({
			challenge: async () => {
				throw relayFailure(503, {
					error: "could not wake",
					code: "session_not_running",
					retryable: true,
				});
			},
		});
		const exhausted = await deliverAskAnswer(inputFor(alwaysLate));
		expect(ASK_CHALLENGE_ATTEMPTS).toBe(5);
		expect(ASK_CHALLENGE_RETRY_MS).toBe(2000);
		expect(alwaysLate.requestChallenge).toHaveBeenCalledTimes(5);
		expect(alwaysLate.delay.mock.calls.map((c) => c[0])).toEqual([
			2000, 4000, 8000, 16000,
		]);
		expect(
			alwaysLate.delay.mock.calls.reduce((sum, c) => sum + (c[0] as number), 0),
		).toBe(30_000);
		expect(alwaysLate.sign).not.toHaveBeenCalled();
		expect(alwaysLate.sendPlain).toHaveBeenCalledOnce();
		expect(alwaysLate.sendWithProof).not.toHaveBeenCalled();
		expect(exhausted).toMatchObject({
			counted: false,
			reason: "session_not_running",
			signed: false,
		});
	});

	it("does not retry non-retryable 503 or a 503 without retryable:true", async () => {
		for (const body of [
			{ error: "no wake", code: "session_not_running", retryable: false },
			{ error: "no wake", code: "session_not_running" },
			{ error: "other 503" },
		]) {
			const h = senderHarness({
				challenge: async () => {
					throw relayFailure(503, body);
				},
			});
			const out = await deliverAskAnswer(inputFor(h));
			expect(h.requestChallenge).toHaveBeenCalledOnce();
			expect(h.sendPlain).toHaveBeenCalledOnce();
			expect(h.sendWithProof).not.toHaveBeenCalled();
			expect(out.signed).toBe(false);
		}
	});

	it("plain 409 (session not connected, no code) and network failure on challenge -> one plain send", async () => {
		for (const failure of [
			relayFailure(409, { error: "session not connected" }),
			new Error("network down"),
			relayFailure(504, { error: "session did not answer" }),
		]) {
			const h = senderHarness({
				challenge: async () => {
					throw failure;
				},
			});
			const out = await deliverAskAnswer(inputFor(h));
			expect(h.requestChallenge).toHaveBeenCalledOnce();
			expect(h.sign).not.toHaveBeenCalled();
			expect(h.sendPlain).toHaveBeenCalledOnce();
			expect(h.sendWithProof).not.toHaveBeenCalled();
			expect(out).toMatchObject({ counted: false, signed: false });
		}
	});

	it("409 ask_not_answerable on challenge RETHROWS with ZERO command sends", async () => {
		const refusal = relayFailure(409, {
			error: "the ask was already answered",
			code: "ask_not_answerable",
		});
		const h = senderHarness({
			challenge: async () => {
				throw refusal;
			},
		});
		await expect(deliverAskAnswer(inputFor(h))).rejects.toBe(refusal);
		expect(h.requestChallenge).toHaveBeenCalledOnce();
		expect(h.sign).not.toHaveBeenCalled();
		expect(h.sendPlain).not.toHaveBeenCalled();
		expect(h.sendWithProof).not.toHaveBeenCalled();
	});

	it("sign failure -> ONE plain send with local fallback reason", async () => {
		for (const [error, expectedReason] of [
			[new Error("biometric lockout"), "proof_unavailable"],
			[new AuthorityNotReadyError("incomplete"), "unpaired"],
			[new AuthorityNotReadyError("key-unavailable"), "key_lost"],
		] as const) {
			const h = senderHarness({
				sign: async () => {
					throw error;
				},
			});
			const out = await deliverAskAnswer(inputFor(h));
			expect(h.sendPlain).toHaveBeenCalledOnce();
			expect(h.sendPlain.mock.calls[0]![1]).toEqual(command);
			expect(h.sendWithProof).not.toHaveBeenCalled();
			expect(out).toMatchObject({
				counted: false,
				reason: expectedReason,
				signed: false,
			});
		}
	});

	it("NEVER re-sends or retries after the answer command POST is dispatched", async () => {
		// Signed send ambiguous network error: NO plain fallback, NO retry.
		const networkBoom = new Error("socket closed mid-response");
		const h1 = senderHarness({
			signedReply: undefined,
		});
		h1.sendWithProof.mockImplementation(async () => {
			throw networkBoom;
		});
		await expect(deliverAskAnswer(inputFor(h1))).rejects.toBe(networkBoom);
		expect(h1.sendWithProof).toHaveBeenCalledOnce();
		expect(h1.sendPlain).not.toHaveBeenCalled();

		// Signed send 504 ambiguous: still no second send.
		const ambiguous = relayFailure(504, { error: "timeout" });
		const h2 = senderHarness();
		h2.sendWithProof.mockImplementation(async () => {
			throw ambiguous;
		});
		await expect(deliverAskAnswer(inputFor(h2))).rejects.toBe(ambiguous);
		expect(h2.sendWithProof).toHaveBeenCalledOnce();
		expect(h2.sendPlain).not.toHaveBeenCalled();

		// Plain send failure propagates, sent once.
		const h3 = senderHarness();
		h3.sendPlain.mockImplementation(async () => {
			throw networkBoom;
		});
		await expect(
			deliverAskAnswer(inputFor(h3, { counts: false, reason: "unpaired" })),
		).rejects.toBe(networkBoom);
		expect(h3.sendPlain).toHaveBeenCalledOnce();
		expect(h3.sendWithProof).not.toHaveBeenCalled();
	});

	it("finish maps reply answer_proof identically to web", async () => {
		// Signed write stamped phone but recorded remote -> counted false, wire reason kept.
		const otherWrite = senderHarness({
			signedReply: {
				ok: true,
				answer_proof: {
					counted: false,
					surface: "remote",
					reason: "other_write_unproven",
				},
			},
		});
		expect(await deliverAskAnswer(inputFor(otherWrite))).toMatchObject({
			counted: false,
			reason: "other_write_unproven",
			signed: true,
		});

		// Signed send reply only says `unsigned` -> wire `unsigned` reported.
		const wireUnsigned = senderHarness({
			signedReply: {
				ok: true,
				answer_proof: { counted: false, surface: "remote", reason: "unsigned" },
			},
		});
		expect(await deliverAskAnswer(inputFor(wireUnsigned))).toMatchObject({
			counted: false,
			reason: "unsigned",
			signed: true,
		});

		// Missing answer_proof block: local non-ok reason wins, else runtime_unsupported.
		const noBlockPlain = senderHarness({ plainReply: { ok: true } });
		expect(
			await deliverAskAnswer(
				inputFor(noBlockPlain, { counts: false, reason: "unpaired" }),
			),
		).toMatchObject({ counted: false, reason: "unpaired" });
		const noBlockChalFail = senderHarness({
			plainReply: { ok: true },
			challenge: async () => {
				throw new Error("offline");
			},
		});
		expect(await deliverAskAnswer(inputFor(noBlockChalFail))).toMatchObject({
			counted: false,
			reason: "proof_unavailable",
		});
		const noBlockLocalOk = senderHarness({ plainReply: { ok: true } });
		// Fallback path where local reason is `ok` and reply carries no block.
		const out = await deliverAskAnswer({
			...inputFor(noBlockLocalOk, { counts: false, reason: "ok" }),
			senders: {
				...noBlockLocalOk.senders,
				sendPlain: async () => ({ ok: true }),
			},
		});
		expect(out).toMatchObject({
			counted: false,
			reason: "runtime_unsupported",
		});
	});

	it("decline plain path on uncountable mode never calls challenge", async () => {
		const h = senderHarness();
		const out = await deliverAskAnswer(
			inputFor(
				h,
				{ counts: false, reason: "session_on_other_device" },
				{ act: "decline", command: { op: "ask_decline", ask_id: "a-1234" } },
			),
		);
		expect(h.requestChallenge).not.toHaveBeenCalled();
		expect(h.sendPlain).toHaveBeenCalledOnce();
		expect(out.reason).toBe("session_on_other_device");
	});
});
