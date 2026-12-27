import { describe, expect, it } from "vitest";
import type { AskQuestion } from "@/contracts";
import {
	approvalNoticeShown,
	cardMode,
	chipAnswer,
	copyableAnswer,
	draftHasContent,
	foldedQuestions,
	footerFit,
	phoneAnswerCanApprove,
	proofOutcomeNoticeKeys,
	questionDone,
	refusalFor,
	sendLabel,
	skippableQuestion,
	titleScrolledOff,
} from "@/features/session/ask-answer";
import { RelayError } from "@/relay";

const choice = (id: string, multi = false): AskQuestion =>
	({
		id,
		question: `Question ${id}?`,
		options: [{ label: "main" }, { label: "next" }],
		multi,
		secret: false,
	}) as unknown as AskQuestion;
const text = (id: string, secret = false): AskQuestion =>
	({
		id,
		question: `Question ${id}?`,
		options: [],
		multi: false,
		secret,
	}) as unknown as AskQuestion;

describe("cardMode: what a card is, by status and by a typed draft", () => {
	it("is an answer card while waiting, and a LATE card once timed out (the operator's ruling)", () => {
		expect(cardMode({ status: "open", hasDraft: false })).toBe("answer");
		expect(cardMode({ status: "timed_out", hasDraft: false })).toBe("late");
		expect(cardMode({ status: "timed_out", hasDraft: true })).toBe("late");
	});

	it("keeps a typed draft read-only on every other state the ask can be over in", () => {
		for (const status of [
			"withdrawn",
			"answered",
			"declined",
			"dismissed",
			"expired",
		]) {
			expect(cardMode({ status, hasDraft: true })).toBe("kept");
		}
	});

	it("never calls a draft kept once the late answer went: that is the receipt", () => {
		expect(cardMode({ status: "late", hasDraft: true })).toBe("receipt");
	});

	it("is a receipt, or the disabled questions when too old, with nothing typed", () => {
		expect(cardMode({ status: "answered", hasDraft: false })).toBe("receipt");
		expect(cardMode({ status: "withdrawn", hasDraft: false })).toBe("receipt");
		expect(cardMode({ status: "expired", hasDraft: false })).toBe("expired");
	});
});

describe("draftHasContent", () => {
	const empty = { answers: {}, others: {}, skipped: [] };
	it("is false for nothing, an empty cell and a door opened on blank text", () => {
		expect(draftHasContent(null)).toBe(false);
		expect(draftHasContent(empty)).toBe(false);
		expect(draftHasContent({ ...empty, answers: { q1: [] } })).toBe(false);
		expect(
			draftHasContent({ ...empty, others: { q1: { open: true, text: "  " } } }),
		).toBe(false);
	});
	it("is true for a tick, typed text or a skip", () => {
		expect(draftHasContent({ ...empty, answers: { q1: ["main"] } })).toBe(true);
		expect(
			draftHasContent({
				...empty,
				others: { q1: { open: false, text: "hi" } },
			}),
		).toBe(true);
		expect(draftHasContent({ ...empty, skipped: ["q2"] })).toBe(true);
	});
});

describe("sendLabel: Send says why it is grey", () => {
	it("names how many answers are missing on a multi-question ask", () => {
		expect(sendLabel({ mode: "answer", total: 3, unfilled: 1 })).toEqual({
			key: "send_more",
			count: 1,
		});
		expect(sendLabel({ mode: "late", total: 3, unfilled: 2 })).toEqual({
			key: "send_more",
			count: 2,
		});
	});
	it("keeps the plain verb for one question (the line under the bar says why) and when complete", () => {
		expect(sendLabel({ mode: "answer", total: 1, unfilled: 1 })).toEqual({
			key: "send_answer",
		});
		expect(sendLabel({ mode: "answer", total: 3, unfilled: 0 })).toEqual({
			key: "send_answers",
		});
	});
	it("reads Send late on a timed-out ask whenever it could go", () => {
		expect(sendLabel({ mode: "late", total: 1, unfilled: 0 })).toEqual({
			key: "send_late",
		});
		expect(sendLabel({ mode: "late", total: 1, unfilled: 1 })).toEqual({
			key: "send_late",
		});
	});
});

describe("foldedQuestions: the keyboard-up fold", () => {
	const qs = [
		{ id: "q1", filled: true },
		{ id: "q2", filled: true },
		{ id: "q3", filled: false },
	];
	it("folds the done questions that are not being edited, only with the keyboard up", () => {
		expect([
			...foldedQuestions({ keyboardUp: true, editing: "q3", questions: qs }),
		]).toEqual(["q1", "q2"]);
		expect([
			...foldedQuestions({ keyboardUp: true, editing: "q2", questions: qs }),
		]).toEqual(["q1"]);
		expect(
			foldedQuestions({ keyboardUp: false, editing: "q3", questions: qs }).size,
		).toBe(0);
	});
	it("never folds a lone question", () => {
		expect(
			foldedQuestions({
				keyboardUp: true,
				editing: null,
				questions: [{ id: "q1", filled: true }],
			}).size,
		).toBe(0);
	});
});

describe("chipAnswer and questionDone", () => {
	it("stands for the ticked labels and typed text, cut to one short line", () => {
		expect(
			chipAnswer({
				question: choice("q1"),
				cell: ["main"],
				other: { open: false, text: "" },
				skipped: false,
			}),
		).toBe("main");
		const long = chipAnswer({
			question: choice("q1"),
			cell: [],
			other: {
				open: true,
				text: "a very long typed answer that goes on and on",
			},
			skipped: false,
		});
		expect(long?.endsWith("…")).toBe(true);
		expect(long?.length).toBeLessThanOrEqual(28);
	});
	it("is null for a skipped question and never shows a secret", () => {
		expect(
			chipAnswer({
				question: choice("q1"),
				cell: [],
				other: { open: false, text: "" },
				skipped: true,
			}),
		).toBeNull();
		expect(
			chipAnswer({
				question: text("k", true),
				cell: ["hunter2"],
				other: { open: false, text: "" },
				skipped: false,
			}),
		).toBe("••••");
	});
	it("counts a skip as done, and an open blank Other as not", () => {
		expect(
			questionDone({
				question: choice("q1"),
				cell: undefined,
				other: undefined,
				skipped: true,
			}),
		).toBe(true);
		expect(
			questionDone({
				question: choice("q1"),
				cell: ["main"],
				other: { open: true, text: "" },
				skipped: false,
			}),
		).toBe(false);
	});
});

describe("skippableQuestion: what the ⋯ menu's Skip applies to", () => {
	const questions = [choice("q1"), choice("q2"), text("q3")];
	const none = () => false;
	it("prefers the question being edited, else the first one still open", () => {
		expect(
			skippableQuestion({
				questions,
				editing: "q2",
				filled: none,
				skipped: none,
			})?.id,
		).toBe("q2");
		expect(
			skippableQuestion({
				questions,
				editing: null,
				filled: none,
				skipped: none,
			})?.id,
		).toBe("q1");
		expect(
			skippableQuestion({
				questions,
				editing: "q1",
				filled: (q) => q.id === "q1",
				skipped: none,
			})?.id,
		).toBe("q2");
	});
	it("offers nothing for a lone option question, which cannot be sent empty", () => {
		expect(
			skippableQuestion({
				questions: [choice("q1")],
				editing: null,
				filled: none,
				skipped: none,
			}),
		).toBeNull();
		expect(
			skippableQuestion({
				questions: [text("q1")],
				editing: null,
				filled: none,
				skipped: none,
			})?.id,
		).toBe("q1");
	});
});

describe("copyableAnswer", () => {
	it("copies each question with what was typed, and leaves a secret out", () => {
		const questions = [choice("q1"), text("k", true), text("q3")];
		const out = copyableAnswer({
			questions,
			draft: {
				answers: { q1: ["main"], k: ["hunter2"], q3: ["later"] },
				others: {},
				skipped: [],
			},
		});
		expect(out).toBe("Question q1?\nmain\n\nQuestion q3?\nlater");
		expect(out).not.toContain("hunter2");
	});
	it("is the bare answer for a single question", () => {
		expect(
			copyableAnswer({
				questions: [text("q1")],
				draft: { answers: { q1: ["yes"] }, others: {}, skipped: [] },
			}),
		).toBe("yes");
	});
});

describe("refusalFor: a refused answer in the shared words", () => {
	const rejected = new RelayError("rejected", "already answered by remote.", {
		status: 409,
	});
	const now = 1_000_000;
	it("names where it was answered when the computer says no and the ask now reads answered elsewhere", () => {
		const refusal = refusalFor({
			failure: rejected,
			row: {
				status: "answered",
				delivered: true,
				answered_by: { surface: "desktop" },
			},
			now,
		});
		expect(refusal).toMatchObject({
			kind: "state",
			reading: { state: "answered_desktop" },
		});
	});
	it("reads withdrawn and expired by what is true now", () => {
		expect(
			refusalFor({ failure: rejected, row: { status: "withdrawn" }, now }),
		).toMatchObject({ reading: { state: "withdrawn" } });
		expect(
			refusalFor({ failure: rejected, row: { status: "expired" }, now }),
		).toMatchObject({ reading: { state: "expired" } });
	});
	it("is `open` while the ask still reads waiting or late-answerable (the app cannot name a reason)", () => {
		expect(
			refusalFor({ failure: rejected, row: { status: "open" }, now }),
		).toEqual({ kind: "open" });
		expect(
			refusalFor({ failure: rejected, row: { status: "timed_out" }, now }),
		).toEqual({ kind: "open" });
		expect(refusalFor({ failure: rejected, row: null, now })).toEqual({
			kind: "open",
		});
	});
	it("is NOT SENT for anything that is not a definitive no (offline, a dropped request, an unknown delivery)", () => {
		for (const failure of [
			new Error("boom"),
			new RelayError("transport", "down"),
			new RelayError("ambiguous-delivery", "gateway", { status: 504 }),
		]) {
			expect(
				refusalFor({ failure, row: { status: "open" }, now }),
			).toMatchObject({
				kind: "offline",
				reading: { state: "not_sent", tone: "red" },
			});
		}
	});
});

describe("draftHasContent: a secret is not kept", () => {
	const secret = new Set(["k"]);
	it("ignores a secret's value and skip, counts everything else", () => {
		expect(
			draftHasContent(
				{ answers: { k: ["swordfish-1"] }, others: {}, skipped: [] },
				secret,
			),
		).toBe(false);
		expect(
			draftHasContent({ answers: {}, others: {}, skipped: ["k"] }, secret),
		).toBe(false);
		expect(
			draftHasContent(
				{ answers: { k: ["x"], q1: ["a"] }, others: {}, skipped: [] },
				secret,
			),
		).toBe(true);
	});
});

describe("titleScrolledOff: the pinned title shows only once the body's is gone", () => {
	it("is false while the question's own title is still in view", () => {
		expect(titleScrolledOff({ scrollY: 0, blockTop: 300 })).toBe(false);
		expect(titleScrolledOff({ scrollY: 320, blockTop: 300 })).toBe(false);
	});
	it("is true once the block has scrolled past its title line", () => {
		expect(titleScrolledOff({ scrollY: 400, blockTop: 300 })).toBe(true);
	});
});

describe("what an answer from this phone can approve", () => {
	const QUESTION = { secret: false };
	const SECRET = { secret: true };

	it("counts as approval only when the proof forecast affirmatively can approve (null is not approval)", () => {
		expect(phoneAnswerCanApprove({ canApprove: false })).toBe(false);
		expect(phoneAnswerCanApprove({ canApprove: null })).toBe(false);
		expect(phoneAnswerCanApprove({ canApprove: true })).toBe(true);
	});

	it("never claims 'won't count' while canApprove is still unknown (null)", () => {
		for (const mode of [
			"answer",
			"late",
			"kept",
			"expired",
			"receipt",
			null,
		] as const) {
			expect(
				approvalNoticeShown({
					mode,
					questions: [QUESTION, SECRET],
					canApprove: null,
				}),
			).toBe(false);
		}
	});

	it("is said wherever an answer can be sent without counting proof, whatever the question asks", () => {
		for (const mode of ["answer", "late"] as const) {
			expect(
				approvalNoticeShown({
					mode,
					questions: [QUESTION],
					canApprove: false,
				}),
			).toBe(true);
			expect(
				approvalNoticeShown({
					mode,
					questions: [SECRET, QUESTION],
					canApprove: false,
				}),
			).toBe(true);
		}
	});

	it("is hidden when the phone's proof counts as approval", () => {
		for (const mode of ["answer", "late"] as const) {
			expect(
				approvalNoticeShown({
					mode,
					questions: [QUESTION],
					canApprove: true,
				}),
			).toBe(false);
			expect(
				approvalNoticeShown({
					mode,
					questions: [SECRET, QUESTION],
					canApprove: true,
				}),
			).toBe(false);
		}
	});

	it("is not said where nothing can be sent, or where only a secret is handed over", () => {
		for (const mode of ["kept", "expired", "receipt", null] as const) {
			for (const canApprove of [false, true, null])
				expect(
					approvalNoticeShown({ mode, questions: [QUESTION], canApprove }),
				).toBe(false);
		}
		for (const canApprove of [false, true, null]) {
			expect(
				approvalNoticeShown({
					mode: "answer",
					questions: [SECRET],
					canApprove,
				}),
			).toBe(false);
			expect(
				approvalNoticeShown({
					mode: "answer",
					questions: [],
					canApprove,
				}),
			).toBe(false);
		}
	});
});

describe("proofOutcomeNoticeKeys: one budgeted footer outcome", () => {
	it("always exposes the full mobile.asks.proof.* sentence as its spoken/accessibility text", () => {
		for (const kind of ["pair_remedy", "not_counted"] as const) {
			for (const bucket of ["full", "short", "brief", null] as const) {
				for (const withPairAction of [false, true]) {
					const keys = proofOutcomeNoticeKeys({
						kind,
						bucket,
						withPairAction,
					});
					expect(keys.text).toBe(
						kind === "pair_remedy"
							? "mobile.asks.proof.pair_remedy"
							: "mobile.asks.proof.not_counted",
					);
				}
			}
		}
	});

	it("uses budgeted complete sentences that never exceed the footerFit notice bucket", () => {
		for (const kind of ["pair_remedy", "not_counted"] as const) {
			for (const withPairAction of [false, true]) {
				expect(
					proofOutcomeNoticeKeys({ kind, bucket: "short", withPairAction })
						.shown,
				).toBe("mobile.asks.approval_notice_short");
				expect(
					proofOutcomeNoticeKeys({ kind, bucket: "brief", withPairAction })
						.shown,
				).toBe("mobile.asks.approval_notice_brief");
				expect(
					proofOutcomeNoticeKeys({ kind, bucket: null, withPairAction }).shown,
				).toBe("mobile.asks.approval_notice_brief");
			}
			// `full` only draws the longer proof.not_counted when no Pair button is
			// added beneath it (with a button, `_short` keeps the Pair button inside
			// the pre-send notice+Send row budget in all 12 locales).
			expect(
				proofOutcomeNoticeKeys({
					kind: "not_counted",
					bucket: "full",
					withPairAction: false,
				}).shown,
			).toBe("mobile.asks.proof.not_counted");
			expect(
				proofOutcomeNoticeKeys({
					kind,
					bucket: "full",
					withPairAction: kind === "not_counted",
				}).shown,
			).toBe("mobile.asks.approval_notice_short");
		}
		expect(
			proofOutcomeNoticeKeys({
				kind: "pair_remedy",
				bucket: "full",
				withPairAction: false,
			}).shown,
		).toBe("mobile.asks.approval_notice_short");
	});
});

describe("footerFit: fewer words only where the footer is short of room", () => {
	const at = (
		windowHeight: number,
		keyboardOverlap: number,
		textScale: number,
		open: { menuOpen?: boolean; canSend?: boolean } = {},
	) =>
		footerFit({
			windowHeight,
			keyboardOverlap,
			textScale,
			menuOpen: false,
			canSend: false,
			...open,
		});
	/* Every state measured on the web render: the two screens, at 100 % and 200 %,
	 *  with the keyboard down and up. */
	const STATES = [568, 844].flatMap((height) =>
		[1, 2].flatMap((scale) =>
			[0, height === 568 ? 253 : 336].map(
				(overlap) => [height, overlap, scale] as const,
			),
		),
	);

	it("keeps the full words at normal text, keyboard up or down", () => {
		expect(at(568, 0, 1).notice).toBe("full");
		expect(at(568, 253, 1).notice).toBe("full");
		expect(at(844, 336, 1).notice).toBe("full");
		expect(at(844, 0, 2).notice).toBe("full");
	});

	it("shortens at 200 % on a small screen, and over the keyboard on a tall one", () => {
		expect(at(568, 0, 2)).toEqual({ notice: "short", hint: true });
		expect(at(844, 336, 2)).toEqual({ notice: "short", hint: true });
	});

	it("is briefest at 200 % over the keyboard on a small screen, without the line under Send", () => {
		expect(at(568, 253, 2)).toEqual({ notice: "brief", hint: false });
	});

	it("never lets the menu change the line under Send, which would move Send and ⋯", () => {
		for (const [height, overlap, scale] of STATES)
			for (const canSend of [false, true])
				expect(
					at(height, overlap, scale, { menuOpen: true, canSend }).hint,
				).toBe(at(height, overlap, scale, { canSend }).hint);
	});

	it("gives the open menu the notice's room, and never hides it from a live Send", () => {
		const menuOpen = true;
		expect(at(568, 0, 1, { menuOpen }).notice).toBe("full");
		expect(at(568, 253, 1, { menuOpen }).notice).toBe("brief");
		expect(at(568, 0, 2, { menuOpen }).notice).toBeNull();
		for (const [height, overlap, scale] of STATES) {
			expect(at(height, overlap, scale).notice).not.toBeNull();
			expect(
				at(height, overlap, scale, { menuOpen, canSend: true }).notice,
			).not.toBeNull();
		}
	});
});
