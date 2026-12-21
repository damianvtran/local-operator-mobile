/**
 * The composer hook's refused presses and its ended-session send (#549),
 * through the REAL `useComposer`. The relay client is a hand-resolved fake and
 * the draft is driven through the hook's `editor` seam, as in
 * `use-composer-echo.test.ts`.
 */
import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PromptImage } from "@/contracts";
import type { VisitMode } from "@/features/session/composer";
import { healthCopy } from "@/features/session/health-copy";
import { outbox } from "@/features/session/outbox";
import {
	clearPendingEchoes,
	withdrawPendingEcho,
} from "@/features/session/pending-echo";
import {
	type ComposerState,
	useComposer,
} from "@/features/session/use-composer";
import { t } from "@/i18n";
import { type RelayEndpoints, RelayError, RetryEnvelopeStore } from "@/relay";
import { type DomShim, installDomShim } from "@/testing/dom-shim";

// Native UUID generation belongs to Expo; this Node hook host has no bridge.
vi.mock("expo-crypto", async () => ({
	randomUUID: (await import("node:crypto")).randomUUID,
}));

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
			if (store === undefined) {
				store = new relay.RetryEnvelopeStore({
					store: relay.memoryEnvelopeStore(),
				});
				stores.set(sessionId, store);
			}
			return store;
		},
	};
});

let SID = "s-queue-0";
let sessions = 0;

type Pending = {
	body: Record<string, unknown>;
	resolve: (value: unknown) => void;
	reject: (error: unknown) => void;
};

function handClient() {
	const open: Pending[] = [];
	const all: Array<Record<string, unknown>> = [];
	const gauge = { live: 0, max: 0 };
	const client = {
		command(_sessionId: string, body: Record<string, unknown>) {
			all.push(body);
			gauge.live += 1;
			gauge.max = Math.max(gauge.max, gauge.live);
			return new Promise((resolve, reject) => {
				open.push({
					body,
					resolve: (value) => {
						gauge.live -= 1;
						resolve(value);
					},
					reject: (error) => {
						gauge.live -= 1;
						reject(error);
					},
				});
			});
		},
	} as unknown as RelayEndpoints;
	return { client, open, all, gauge };
}

interface HostProps {
	client: RelayEndpoints | null;
	initial: string;
	streaming?: boolean;
	ended?: boolean;
	cached?: boolean;
	awaitingVisit?: boolean;
	canActOnVisit?: (mode?: VisitMode) => boolean;
}

let dom: DomShim | null = null;
let root: ReturnType<typeof createRoot> | null = null;
let composer: ComposerState | null = null;

function Host(props: HostProps) {
	const [draft, setDraft] = useState(props.initial);
	const [images, setImages] = useState<PromptImage[]>([]);
	composer = useComposer({
		sessionId: SID,
		source: {
			endpoints: props.client,
			baseUrl: null,
			fromOrigin: false,
			reason: "ok",
		},
		streaming: props.streaming ?? false,
		ended: props.ended ?? false,
		cached: props.cached,
		awaitingVisit: props.awaitingVisit,
		canActOnVisit: props.canActOnVisit,
		capabilities: null,
		editor: { draft, images, setDraft, setImages },
	});
	return null;
}

const mount = async (props: HostProps) =>
	act(async () => root?.render(createElement(Host, props)));

const settle = async () => {
	for (let i = 0; i < 5; i++)
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 5));
		});
};

const c = () => composer as ComposerState;

beforeEach(() => {
	sessions += 1;
	SID = `s-queue-${sessions}`;
	clearPendingEchoes();
	composer = null;
	dom = installDomShim();
	root = createRoot(dom.container as Element);
});

afterEach(async () => {
	outbox.abandonAll();
	vi.restoreAllMocks();
	await act(async () => root?.unmount());
	root = null;
	dom?.dispose();
	dom = null;
	clearPendingEchoes();
});

const RECONNECTING = () => healthCopy()["relay.health.reconnecting"];

/** A refused press whose controls already say why adds nothing: the success-
 *  styled `notice` would read as a win and repeat the reason line. */
const expectOnlyTheReasonLine = () => {
	expect(c().notice).toBeNull();
	expect(c().attachNotice).toBeNull();
	expect(c().error).toBeNull();
};

describe("an ended session sends its waking prompt without the snapshot (#549)", () => {
	// What `use-session` answers: the visit is held, but an ended LIVE frame may
	// send a prompt. Everything else a held visit asks for is refused.
	const heldVisit = (mode?: VisitMode) => mode === "ended-prompt";

	it("ended + awaitingVisit + live: one `prompt` goes out", async () => {
		const { client, all } = handClient();
		await mount({
			client,
			initial: "hello again",
			ended: true,
			awaitingVisit: true,
			canActOnVisit: heldVisit,
		});
		expect(c().controls.primary.disabled).toBe(false);
		await act(async () => c().send());
		await settle();
		expect(all.map((body) => [body.op, body.text])).toEqual([
			["prompt", "hello again"],
		]);
	});

	it("ended + CACHED + awaitingVisit: nothing is sent, and the refusal is said", async () => {
		const { client, all } = handClient();
		await mount({
			client,
			initial: "hello again",
			ended: true,
			cached: true,
			awaitingVisit: true,
			canActOnVisit: heldVisit,
		});
		expect(c().controls.primary.disabled).toBe(true);
		expect(c().controls.disabledReason).toBe(RECONNECTING());
		await act(async () => c().send());
		await settle();
		expect(all).toEqual([]);
		expectOnlyTheReasonLine();
		expect(c().draft).toBe("hello again");
	});

	it("streaming + awaitingVisit: never, even for an 'ended' flag; the press says why", async () => {
		const { client, all } = handClient();
		await mount({
			client,
			initial: "steer this",
			streaming: true,
			ended: true,
			awaitingVisit: true,
			canActOnVisit: heldVisit,
		});
		expect(c().controls.disabledReason).toBe(RECONNECTING());
		await act(async () => c().send());
		await settle();
		expect(all).toEqual([]);
		expectOnlyTheReasonLine();
	});

	it("not ended + awaitingVisit: refused with the line, not silently", async () => {
		const { client, all } = handClient();
		await mount({
			client,
			initial: "hi",
			awaitingVisit: true,
			canActOnVisit: heldVisit,
		});
		expect(c().controls.disabledReason).toBe(RECONNECTING());
		await act(async () => c().send());
		await settle();
		expect(all).toEqual([]);
		expectOnlyTheReasonLine();
	});

	it("a screen that denies the ended-prompt visit (blurred, owner changed) still refuses, on the neutral line", async () => {
		const { client, all } = handClient();
		await mount({
			client,
			initial: "hi",
			ended: true,
			awaitingVisit: true,
			canActOnVisit: () => false,
		});
		// The controls were enabled (a race the fence caught): no reason line.
		expect(c().controls.disabledReason).toBeNull();
		await act(async () => c().send());
		await settle();
		expect(all).toEqual([]);
		// The info line, never the success-styled `notice`.
		expect(c().notice).toBeNull();
		expect(c().attachNotice).toBe(RECONNECTING());
		expect(c().error).toBeNull();
	});
});

describe("a second message is armed while the first is in flight (#549)", () => {
	const ACK = { ok: true, detail: "prompt admitted" };

	/** Holds the NEXT send before its envelope is held: the outbox entry exists
	 *  (phase `sending`) but `onHeld` has not published its command id, so the
	 *  entry's id is null. The composer normally hands the outbox a pre-minted
	 *  envelope (id known at once), so the spy drops it to reach the window the
	 *  outbox itself can have; rejects with `failure` when given. Restored by
	 *  `vi.restoreAllMocks` in `afterEach`. */
	const holdTheFirstEnvelope = (failure?: Error) => {
		const deliver = outbox.deliver.bind(outbox);
		vi.spyOn(outbox, "deliver").mockImplementation((input) =>
			deliver({ ...input, envelope: undefined }),
		);
		let release = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const original = RetryEnvelopeStore.prototype.holdNew;
		vi.spyOn(RetryEnvelopeStore.prototype, "holdNew").mockImplementation(
			async function (this: RetryEnvelopeStore, ...args) {
				await gate;
				if (failure) throw failure;
				return original.apply(this, args);
			},
		);
		return release;
	};

	/** Sends "first" and leaves its request open, then types the second. */
	const firstInFlight = async (props: Partial<HostProps> = {}) => {
		const hand = handClient();
		await mount({ client: hand.client, initial: "first", ...props });
		await act(async () => c().send());
		await settle();
		expect(hand.open).toHaveLength(1);
		await act(async () => c().setDraft("second"));
		return hand;
	};

	it("offers the arrow with content, arms on press without a request or an id, and keeps the words", async () => {
		const { open, all } = await firstInFlight();
		expect(c().controls.arm).toBe(true);
		expect(c().controls.primary.disabled).toBe(false);
		expect(c().controls.disabledReason).toBeNull();
		await act(async () => c().send());
		await settle();
		expect(all).toHaveLength(1);
		expect(c().controls.armed).toBe(true);
		expect(c().controls.disabledReason).toBe(
			t("mobile.session.outbox.composer_armed"),
		);
		expect(c().draft).toBe("second");
		await act(async () => open[0]?.resolve(ACK));
		await act(async () => open[1]?.resolve(ACK));
		await settle();
	});

	it("sends it as a NORMAL send after the first is acknowledged: a distinct id, never overlapping", async () => {
		const { open, all, gauge } = await firstInFlight();
		await act(async () => c().send());
		await act(async () => open[0]?.resolve(ACK));
		await settle();
		expect(all.map((body) => body.text)).toEqual(["first", "second"]);
		expect(all[1]?.command_id).not.toBe(all[0]?.command_id);
		expect(all[1]?.op).toBe("prompt");
		expect(gauge.max).toBe(1);
		await act(async () => open[1]?.resolve(ACK));
		await settle();
		expect(c().controls.armed).toBe(false);
		expect(all).toHaveLength(2);
	});

	it("never sends the second after the first is REFUSED; the text stays, no line", async () => {
		const { open, all } = await firstInFlight();
		await act(async () => c().send());
		await act(async () =>
			open[0]?.reject(
				new RelayError("rejected", "prompt text is empty", {
					status: 422,
					serverError: "prompt text is empty",
				}),
			),
		);
		await settle();
		expect(all).toHaveLength(1);
		expect(c().controls.armed).toBe(false);
		expect(c().controls.disabledReason).toBeNull();
		expect(c().draft).toBe("second");
	});

	/** What the session screen's `useEchoes` does once the stream carries the
	 *  command's own user row: the relay journals it at ADMISSION, seconds before
	 *  the acknowledgement reaches the phone, and the pending row is withdrawn. */
	const projectTheFirstRow = async (all: Array<Record<string, unknown>>) => {
		const firstId = all[0]?.command_id;
		expect(typeof firstId).toBe("string");
		await act(async () => withdrawPendingEcho(SID, firstId as string));
	};

	it("sends the second even when the stream projected the first row BEFORE its acknowledgement", async () => {
		const { open, all, gauge } = await firstInFlight();
		await act(async () => c().send());
		expect(c().controls.armed).toBe(true);
		await projectTheFirstRow(all);
		// Withdrawing the row is not an acknowledgement and is not a disarm.
		expect(c().controls.armed).toBe(true);
		expect(all).toHaveLength(1);
		await act(async () => open[0]?.resolve(ACK));
		await settle();
		expect(all.map((body) => body.text)).toEqual(["first", "second"]);
		expect(all[1]?.command_id).not.toBe(all[0]?.command_id);
		expect(gauge.max).toBe(1);
		await act(async () => open[1]?.resolve(ACK));
		await settle();
		expect(all).toHaveLength(2);
		expect(c().controls.armed).toBe(false);
	});

	it("does not send the second when the first is REFUSED after its row was projected", async () => {
		const { open, all } = await firstInFlight();
		await act(async () => c().send());
		await projectTheFirstRow(all);
		await act(async () =>
			open[0]?.reject(
				new RelayError("rejected", "prompt text is empty", {
					status: 422,
					serverError: "prompt text is empty",
				}),
			),
		);
		await settle();
		expect(all).toHaveLength(1);
		expect(c().controls.armed).toBe(false);
		expect(c().draft).toBe("second");
	});

	it("sends the second when the first went to the background with its row projected and then LANDED", async () => {
		const { open, all, gauge } = await firstInFlight();
		await act(async () => c().send());
		await projectTheFirstRow(all);
		await act(async () =>
			open[0]?.reject(new RelayError("transport", "lost ack")),
		);
		await settle();
		expect(outbox.entryFor(SID)?.phase).toBe("waiting");
		// Still held: the second is not released by a first that has not landed.
		expect(all).toHaveLength(1);
		expect(c().controls.armed).toBe(true);
		await act(async () => outbox.retryNow(SID));
		await settle();
		expect(all).toHaveLength(2);
		expect(all[1]?.command_id).toBe(all[0]?.command_id);
		await act(async () => open[1]?.resolve(ACK));
		await settle();
		expect(all.map((body) => body.text)).toEqual(["first", "first", "second"]);
		expect(all[2]?.command_id).not.toBe(all[0]?.command_id);
		expect(gauge.max).toBe(1);
		await act(async () => open[2]?.resolve(ACK));
		await settle();
		expect(c().controls.armed).toBe(false);
	});

	it("does not send the second when the backgrounded first is REFUSED on its retry", async () => {
		const { open, all } = await firstInFlight();
		await act(async () => c().send());
		await projectTheFirstRow(all);
		await act(async () =>
			open[0]?.reject(new RelayError("transport", "lost ack")),
		);
		await settle();
		await act(async () => outbox.retryNow(SID));
		await settle();
		await act(async () =>
			open[1]?.reject(
				new RelayError("rejected", "prompt text is empty", {
					status: 422,
					serverError: "prompt text is empty",
				}),
			),
		);
		await settle();
		expect(all).toHaveLength(2);
		expect(c().controls.armed).toBe(false);
		expect(c().draft).toBe("second");
	});

	it("does not send the second when the backgrounded first is DISCARDED", async () => {
		const { open, all } = await firstInFlight();
		await act(async () => c().send());
		await projectTheFirstRow(all);
		await act(async () =>
			open[0]?.reject(new RelayError("transport", "lost ack")),
		);
		await settle();
		await act(async () => {
			await outbox.discard(SID);
		});
		await settle();
		expect(all).toHaveLength(1);
		expect(outbox.entryFor(SID)).toBeNull();
		expect(c().controls.armed).toBe(false);
		expect(c().draft).toBe("second");
	});

	it("pressing again disarms: nothing is sent when the first lands", async () => {
		const { open, all } = await firstInFlight();
		await act(async () => c().send());
		expect(c().controls.armed).toBe(true);
		await act(async () => c().send());
		expect(c().controls.armed).toBe(false);
		await act(async () => open[0]?.resolve(ACK));
		await settle();
		expect(all).toHaveLength(1);
		expect(c().draft).toBe("second");
	});

	it("editing the text disarms: the edited words are not sent behind the reader's back", async () => {
		const { open, all } = await firstInFlight();
		await act(async () => c().send());
		await act(async () => c().setDraft("second, edited"));
		expect(c().controls.armed).toBe(false);
		await act(async () => open[0]?.resolve(ACK));
		await settle();
		expect(all).toHaveLength(1);
		expect(c().draft).toBe("second, edited");
	});

	it("an ENDED session arms and drains the same way (a waking prompt)", async () => {
		const { open, all } = await firstInFlight({ ended: true });
		await act(async () => c().send());
		expect(c().controls.armed).toBe(true);
		await act(async () => open[0]?.resolve(ACK));
		await settle();
		expect(all.map((body) => [body.op, body.text])).toEqual([
			["prompt", "first"],
			["prompt", "second"],
		]);
		await act(async () => open[1]?.resolve(ACK));
		await settle();
	});

	it("an empty box is not offered the arrow while the first is in flight", async () => {
		const { client, open } = handClient();
		await mount({ client, initial: "first" });
		await act(async () => c().send());
		await settle();
		expect(open).toHaveLength(1);
		expect(c().controls.arm).toBe(false);
		expect(c().controls.primary.disabled).toBe(true);
		// Land the request inside act, so teardown does not repaint outside it.
		await act(async () => open[0]?.resolve(ACK));
		await settle();
	});

	it("is not offered while the first send's id is not yet published (before onHeld): pressing does nothing", async () => {
		const { client, open, all } = handClient();
		await mount({ client, initial: "first" });
		const release = holdTheFirstEnvelope();
		await act(async () => c().send());
		await settle();
		await act(async () => c().setDraft("second"));
		expect(c().controls.arm).toBe(false);
		await act(async () => c().send());
		await settle();
		expect(c().controls.armed).toBe(false);
		expect(all).toHaveLength(0);
		await act(async () => release());
		await settle();
		expect(all.map((body) => body.text)).toEqual(["first"]);
		expect(c().draft).toBe("second");
		await act(async () => open[0]?.resolve(ACK));
		await settle();
	});

	it("a first send refused before onHeld never releases the armed draft on an EARLIER message's acknowledgement", async () => {
		const { client, open, all } = handClient();
		await mount({ client, initial: "zero" });
		await act(async () => c().send());
		await settle();
		await act(async () => open[0]?.resolve(ACK));
		await settle();
		await act(async () => c().setDraft("first"));
		const release = holdTheFirstEnvelope(new Error("storage unavailable"));
		await act(async () => c().send());
		await settle();
		await act(async () => c().setDraft("second"));
		await act(async () => c().send());
		await settle();
		await act(async () => release());
		await settle();
		expect(all.map((body) => body.text)).toEqual(["zero"]);
		expect(c().controls.armed).toBe(false);
		expect(c().draft).toBe("second");
	});
});
