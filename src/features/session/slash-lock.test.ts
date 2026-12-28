/**
 * The composer can always be tapped, edited and cleared, including with a
 * stored `/word` draft and while a slash command is in flight.
 *
 * The report behind this file: a stored unsupported `/language` draft left the
 * composer unusable. The 2026-11-29 build (1dd51c43) had the Commands sheet's
 * visibility equal to the draft with a no-op `onClose`, which is the shape of
 * that lock; HEAD does not open any sheet for a restored draft, so the
 * cold-launch test here is the regression pin, and the in-flight tests below are
 * the half HEAD still got wrong: `clearUnsentDraft` refused while a slash send
 * was in flight, and a reply arriving after a clear would repaint the field.
 */
import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PromptImage } from "@/contracts";
import { outbox } from "@/features/session/outbox";
import {
	type ComposerState,
	useComposer,
} from "@/features/session/use-composer";
import { type RelayEndpoints, RelayError } from "@/relay";
import { type DomShim, installDomShim } from "@/testing/dom-shim";

const draftStore = vi.hoisted(() => ({ stored: "" }));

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

vi.mock("@/features/session/device-storage", () => ({
	readDraft: async () => draftStore.stored,
	writeDraft: async () => undefined,
	clearDraft: async () => {
		draftStore.stored = "";
	},
}));

type Pending = {
	body: Record<string, unknown>;
	resolve: (value: unknown) => void;
	reject: (error: unknown) => void;
};

function handClient() {
	const open: Pending[] = [];
	const client = {
		command(_sessionId: string, body: Record<string, unknown>) {
			return new Promise((resolve, reject) => {
				open.push({ body, resolve, reject });
			});
		},
	} as unknown as RelayEndpoints;
	return { client, open };
}

let SID = "s-slash-lock-0";
let dom: DomShim | null = null;
let root: ReturnType<typeof createRoot> | null = null;
let composer: ComposerState | null = null;

/** No adopted editor: the hook drives its own draft from storage, which is what
 *  a cold launch does. */
type Cmd = {
	name: string;
	aliases: string[];
	description: string;
	arguments: "none" | "optional" | "required";
};
const COMMANDS: Cmd[] = [
	{
		name: "help",
		aliases: ["h"],
		description: "Show help",
		arguments: "none",
	},
	{
		name: "language",
		aliases: ["lang"],
		description: "Set language",
		arguments: "optional",
	},
];

function Host({
	client,
	initial = "",
	commands = [],
	onOpenModel,
	cached,
	awaitingVisit,
}: {
	client: RelayEndpoints | null;
	initial?: string;
	commands?: Cmd[];
	onOpenModel?: () => void;
	cached?: boolean;
	awaitingVisit?: boolean;
}) {
	const [draft, setDraft] = useState(initial);
	const [images, setImages] = useState<PromptImage[]>([]);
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
		capabilities: null,
		commands,
		onOpenModel,
		cached,
		awaitingVisit,
		...(initial === ""
			? {}
			: { editor: { draft, images, setDraft, setImages } }),
	});
	return null;
}

const c = () => composer as ComposerState;

const settle = async () => {
	for (let i = 0; i < 5; i++)
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 5));
		});
};

beforeEach(() => {
	SID = `s-slash-lock-${Math.random().toString(36).slice(2)}`;
	draftStore.stored = "";
	composer = null;
	dom = installDomShim();
	root = createRoot(dom.container as Element);
});

afterEach(async () => {
	outbox.abandonAll();
	await act(async () => root?.unmount());
	root = null;
	dom?.dispose();
	dom = null;
});

describe("model commands without a catalogue", () => {
	it("opens the existing picker without a request", async () => {
		const { client, open } = handClient();
		const onOpenModel = vi.fn();
		await act(async () =>
			root?.render(
				createElement(Host, { client, initial: "/model", onOpenModel }),
			),
		);
		await settle();
		await act(async () => c().send());
		expect(onOpenModel).toHaveBeenCalledOnce();
		expect(open).toHaveLength(0);
		expect(c().draft).toBe("");
	});
	it("sends an explicit model as a slash request without a green success notice", async () => {
		const { client, open } = handClient();
		await act(async () =>
			root?.render(
				createElement(Host, { client, initial: "/model test/example" }),
			),
		);
		await settle();
		await act(async () => c().send());
		expect(open[0]?.body).toEqual({
			op: "slash_result",
			command: "model",
			args: "test/example",
		});
		await act(async () =>
			open[0]?.resolve({ ok: true, detail: "model: test/example" }),
		);
		expect(c().notice).toBeNull();
		expect(c().error).toBeNull();
	});
});

describe("a model command's outcome is shown after the draft moved on", () => {
	const refused422 = new RelayError("rejected", "invalid model", {
		status: 422,
		serverError: "invalid model",
	});
	const settleWith: [string, (p: Pending | undefined) => void, string][] = [
		[
			"a refusal",
			(p) => p?.resolve({ ok: true, detail: "invalid model", refused: true }),
			"invalid model",
		],
		["a 422", (p) => p?.reject(refused422), "invalid model"],
		[
			"a network error",
			(p) => p?.reject(new RelayError("transport", "fetch failed")),
			"The relay could not be reached.",
		],
	];
	for (const [name, finish, sentence] of settleWith)
		for (const change of ["edited", "cleared and retyped"] as const)
			it(`shows ${name} once the draft was ${change}, and keeps the new draft`, async () => {
				const { client, open } = handClient();
				await act(async () =>
					root?.render(createElement(Host, { client, initial: "/model bad" })),
				);
				await settle();
				await act(async () => c().send());
				await settle();
				if (change === "cleared and retyped")
					await act(async () => c().clearUnsentDraft());
				await act(async () => c().setDraft("next message"));
				await act(async () => finish(open[0]));
				await settle();
				expect(c().error).toBe(sentence);
				expect(c().draft).toBe("next message");
				expect(c().sending).toBe(false);
			});

	/* Only `/model` reports late: any other command's stale result says nothing
	 * about the next draft (#510). */
	for (const [name, finish] of settleWith)
		for (const change of ["edited", "cleared and retyped"] as const)
			it(`keeps ${name} of another command silent once the draft was ${change}`, async () => {
				const { client, open } = handClient();
				await act(async () =>
					root?.render(
						createElement(Host, {
							client,
							initial: "/language bad",
							commands: COMMANDS,
						}),
					),
				);
				await settle();
				await act(async () => c().send());
				await settle();
				expect(open[0]?.body).toMatchObject({ command: "language" });
				if (change === "cleared and retyped")
					await act(async () => c().clearUnsentDraft());
				await act(async () => c().setDraft("next message"));
				await act(async () => finish(open[0]));
				await settle();
				expect(c().error).toBeNull();
				expect(c().draft).toBe("next message");
				expect(c().sending).toBe(false);
			});
});

describe("bare /model opens the local picker before any send gate", () => {
	const press = async (props: Partial<Parameters<typeof Host>[0]>) => {
		const { client, open } = handClient();
		const onOpenModel = vi.fn();
		await act(async () =>
			root?.render(
				createElement(Host, {
					client,
					initial: "/model",
					onOpenModel,
					...props,
				}),
			),
		);
		await settle();
		// The field and the button both refuse a disabled primary before `send`.
		expect(c().controls.primary.disabled).toBe(false);
		expect(c().controls.disabledReason).toBeNull();
		await act(async () => c().send());
		await settle();
		expect(onOpenModel).toHaveBeenCalledOnce();
		expect(open).toHaveLength(0);
		expect(c().draft).toBe("");
	};
	it("while the visit is reconnecting", () => press({ awaitingVisit: true }));
	it("over a cached frame", () => press({ cached: true }));
	it("with no route", () => press({ client: null }));
	it("while the first send is pending, without arming it", async () => {
		const { client, open } = handClient();
		const onOpenModel = vi.fn();
		await act(async () =>
			root?.render(
				createElement(Host, { client, initial: "first", onOpenModel }),
			),
		);
		await settle();
		await act(async () => c().send());
		await settle();
		expect(outbox.entryFor(SID)?.phase).toBe("sending");
		await act(async () => c().setDraft("/model"));
		expect(c().controls.primary.disabled).toBe(false);
		expect(c().controls.arm).toBe(false);
		await act(async () => c().send());
		await settle();
		expect(onOpenModel).toHaveBeenCalledOnce();
		expect(c().draft).toBe("");
		expect(c().controls.armed).toBe(false);
		await act(async () => open[0]?.resolve({ ok: true, detail: "admitted" }));
		await settle();
		expect(open).toHaveLength(1);
	});
	it("still gates an explicit switch and ordinary text", async () => {
		const { client, open } = handClient();
		const onOpenModel = vi.fn();
		await act(async () =>
			root?.render(
				createElement(Host, {
					client,
					initial: "/model test/example",
					onOpenModel,
					awaitingVisit: true,
				}),
			),
		);
		await settle();
		expect(c().controls.primary.disabled).toBe(true);
		await act(async () => c().send());
		await settle();
		expect(open).toHaveLength(0);
		expect(onOpenModel).not.toHaveBeenCalled();
		expect(c().draft).toBe("/model test/example");
	});
});

describe("model ownership across chat switches", () => {
	it("abandons an old slash request and does not let its reply paint the new chat", async () => {
		const { client, open } = handClient();
		await act(async () =>
			root?.render(
				createElement(Host, { client, initial: "/model test/first" }),
			),
		);
		await settle();
		await act(async () => c().send());
		expect(open).toHaveLength(1);
		SID = `${SID}-next`;
		await act(async () =>
			root?.render(
				createElement(Host, { client, initial: "/model test/first" }),
			),
		);
		await settle();
		await act(async () => c().setDraft("new chat draft"));
		await act(async () => open[0]?.resolve({ ok: true, detail: "old result" }));
		expect(c().draft).toBe("new chat draft");
		expect(c().notice).not.toBe("old result");
		expect(c().sending).toBe(false);
	});
});

describe("a stored draft on cold launch", () => {
	it("restores an unsupported /language as editable text and clears it", async () => {
		draftStore.stored = "/language";
		const { client } = handClient();
		await act(async () => root?.render(createElement(Host, { client })));
		await settle();
		expect(c().draft).toBe("/language");
		expect(c().draftReady).toBe(true);
		expect(c().sending).toBe(false);
		expect(c().controls.sending).toBe(false);
		// Editable: a keystroke lands.
		await act(async () => c().setDraft("/language es"));
		expect(c().draft).toBe("/language es");
		// Clearable: the ✕ path empties the field.
		await act(async () => c().clearUnsentDraft());
		expect(c().draft).toBe("");
	});
});

describe("a slash command in flight never locks the composer", () => {
	it("clear works while the command is hung, and a late reply does not repaint", async () => {
		const { client, open } = handClient();
		await act(async () =>
			root?.render(
				createElement(Host, { client, initial: "/help", commands: COMMANDS }),
			),
		);
		await settle();
		await act(async () => c().send());
		await settle();
		expect(open).toHaveLength(1);
		expect(c().sending).toBe(true);
		// The reader gives up on the hung command and clears the field.
		await act(async () => c().clearUnsentDraft());
		expect(c().draft).toBe("");
		// They start the next message while the old request is still open.
		await act(async () => c().setDraft("next message"));
		expect(c().draft).toBe("next message");
		// The stale acknowledgement must not clear or repaint the new draft.
		await act(async () =>
			open[0]?.resolve({ ok: true, detail: "ran /help", refused: false }),
		);
		await settle();
		expect(c().draft).toBe("next message");
	});

	it("a clear while a hung slash send is in flight leaves nothing to repaint into", async () => {
		const { client } = handClient();
		await act(async () =>
			root?.render(
				createElement(Host, { client, initial: "/help", commands: COMMANDS }),
			),
		);
		await settle();
		await act(async () => c().send());
		await settle();
		await act(async () => c().clearUnsentDraft());
		expect(c().draft).toBe("");
		// Clearing abandons the hung command: the composer is not stuck in its
		// sending state until the transport's deadline.
		expect(c().sending).toBe(false);
		// The field is still editable after the clear.
		await act(async () => c().setDraft("typed again"));
		expect(c().draft).toBe("typed again");
	});

	it("sends the next message after clearing a hung slash command", async () => {
		const { client, open } = handClient();
		await act(async () =>
			root?.render(
				createElement(Host, { client, initial: "/help", commands: COMMANDS }),
			),
		);
		await settle();
		await act(async () => c().send());
		await settle();
		expect(open).toHaveLength(1);
		await act(async () => c().clearUnsentDraft());
		await act(async () => c().setDraft("next message"));
		await act(async () => c().send());
		await settle();
		// The new prompt is not blocked behind the abandoned slash request.
		expect(open).toHaveLength(2);
		expect(open[1]?.body).toMatchObject({ op: "prompt", text: "next message" });
		// A late acknowledgement of the abandoned command repaints nothing.
		await act(async () =>
			open[0]?.resolve({ ok: true, detail: "ran /help", refused: false }),
		);
		await settle();
		expect(c().draft).toBe("");
		await act(async () => open[1]?.resolve({ ok: true, detail: "queued" }));
		await settle();
	});
});

describe("a refusal keeps the draft and the composer usable", () => {
	it("422 keeps the draft, shows the sentence and releases the latches", async () => {
		const { client, open } = handClient();
		await act(async () =>
			root?.render(
				createElement(Host, {
					client,
					initial: "/language",
					commands: COMMANDS,
				}),
			),
		);
		await settle();
		await act(async () => c().send());
		await settle();
		expect(open).toHaveLength(1);
		expect(open[0]?.body.op).toBe("slash_result");
		await act(async () =>
			open[0]?.reject(
				new RelayError("rejected", "/language is not available here", {
					status: 422,
					serverError: "/language is not available here",
					envelope: "keep",
					retry: "never",
				}),
			),
		);
		await settle();
		expect(c().draft).toBe("/language");
		expect(c().error).not.toBeNull();
		expect(c().sending).toBe(false);
		// The next send is not latched out.
		await act(async () => c().send());
		await settle();
		expect(open).toHaveLength(2);
	});
});

describe("send routing is decided by the held catalogue", () => {
	it("runs a known command as slash_result, keeps no command text in a message", async () => {
		const { client, open } = handClient();
		await act(async () =>
			root?.render(
				createElement(Host, { client, initial: "/help", commands: COMMANDS }),
			),
		);
		await settle();
		await act(async () => c().send());
		await settle();
		expect(open).toHaveLength(1);
		expect(open[0]?.body).toEqual({
			op: "slash_result",
			command: "help",
			args: "",
		});
		await act(async () => open[0]?.resolve({ ok: true, detail: "ran /help" }));
		await settle();
		// The command text never becomes a prompt, and the draft clears.
		expect(open).toHaveLength(1);
		expect(c().draft).toBe("");
	});

	it("routes a known alias to the command it names", async () => {
		const { client, open } = handClient();
		await act(async () =>
			root?.render(
				createElement(Host, { client, initial: "/h", commands: COMMANDS }),
			),
		);
		await settle();
		await act(async () => c().send());
		await settle();
		expect(open[0]?.body).toEqual({
			op: "slash_result",
			command: "h",
			args: "",
		});
	});

	it("sends a lone unknown /language as an ordinary prompt", async () => {
		const { client, open } = handClient();
		await act(async () =>
			root?.render(
				createElement(Host, {
					client,
					initial: "/language",
					commands: [COMMANDS[0] as Cmd],
				}),
			),
		);
		await settle();
		await act(async () => c().send());
		await settle();
		expect(open).toHaveLength(1);
		expect(open[0]?.body).toMatchObject({
			op: "prompt",
			text: "/language",
		});
	});

	it("sends an unknown /word with arguments as a prompt too", async () => {
		const { client, open } = handClient();
		await act(async () =>
			root?.render(
				createElement(Host, {
					client,
					initial: "/notes is this a path",
					commands: COMMANDS,
				}),
			),
		);
		await settle();
		await act(async () => c().send());
		await settle();
		expect(open[0]?.body).toMatchObject({
			op: "prompt",
			text: "/notes is this a path",
		});
	});

	it("treats a /word as text while the catalogue is not loaded yet", async () => {
		const { client, open } = handClient();
		await act(async () =>
			root?.render(createElement(Host, { client, initial: "/help" })),
		);
		await settle();
		await act(async () => c().send());
		await settle();
		expect(open[0]?.body).toMatchObject({ op: "prompt", text: "/help" });
	});

	it("keeps a known command with an attached image as a prompt caption", async () => {
		const { client, open } = handClient();
		await act(async () =>
			root?.render(
				createElement(Host, { client, initial: "/help", commands: COMMANDS }),
			),
		);
		await settle();
		await act(async () =>
			c().addImage({ mime_type: "image/png", data_b64: "iVBORw0KGgo=" }),
		);
		await act(async () => c().send());
		await settle();
		expect(open[0]?.body).toMatchObject({ op: "prompt", text: "/help" });
	});

	it("keeps the draft when the routed command answers refused:true", async () => {
		const { client, open } = handClient();
		await act(async () =>
			root?.render(
				createElement(Host, { client, initial: "/help", commands: COMMANDS }),
			),
		);
		await settle();
		await act(async () => c().send());
		await settle();
		await act(async () =>
			open[0]?.resolve({
				ok: true,
				detail: "usage: /help [topic]",
				tone: "neutral",
				refused: true,
			}),
		);
		await settle();
		expect(c().draft).toBe("/help");
		expect(c().error).toBe("usage: /help [topic]");
		expect(c().sending).toBe(false);
	});
});
