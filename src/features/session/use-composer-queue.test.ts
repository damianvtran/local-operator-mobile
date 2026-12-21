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
import { clearPendingEchoes } from "@/features/session/pending-echo";
import {
	type ComposerState,
	useComposer,
} from "@/features/session/use-composer";
import type { RelayEndpoints } from "@/relay";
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
	const client = {
		command(_sessionId: string, body: Record<string, unknown>) {
			all.push(body);
			return new Promise((resolve, reject) => {
				open.push({ body, resolve, reject });
			});
		},
	} as unknown as RelayEndpoints;
	return { client, open, all };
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
		await act(async () => c().send());
		await settle();
		expect(all).toEqual([]);
		expect(c().notice).toBe(RECONNECTING());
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
		await act(async () => c().send());
		await settle();
		expect(all).toEqual([]);
		expect(c().notice).toBe(RECONNECTING());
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
		expect(c().notice).toBe(RECONNECTING());
	});

	it("a screen that denies the ended-prompt visit (blurred, owner changed) still refuses", async () => {
		const { client, all } = handClient();
		await mount({
			client,
			initial: "hi",
			ended: true,
			awaitingVisit: true,
			canActOnVisit: () => false,
		});
		await act(async () => c().send());
		await settle();
		expect(all).toEqual([]);
		expect(c().notice).toBe(RECONNECTING());
	});
});
