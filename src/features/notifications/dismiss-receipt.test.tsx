import { readFileSync } from "node:fs";

import { act, type ReactNode, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type DomShim, installDomShim } from "@/testing/dom-shim";

import type { ScopeToken } from "./conversation-dismiss";
import {
	type ConversationDismiss,
	useConversationDismiss,
} from "./use-conversation-dismiss";

/**
 * The inline dismiss receipt clears itself (#426).
 *
 * MOUNTED through the real `useConversationDismiss` and the real
 * `DismissReceipt`, so the receipt's phase is produced by the same writes the
 * screens make and `clear()` is the hook's own; only the leaf primitives (Node
 * has no React Native host), the relay client and the screen-reader signal are
 * stubbed. Timers are faked so "gone after 8 s" and "still there at 60 s" are
 * measured, not waited for.
 */
const host = vi.hoisted(() => ({
	screenReader: false,
	undo: null as null | (() => void),
}));
vi.mock("react-native", () => ({
	View: ({ children }: { children?: ReactNode }) => <>{children}</>,
}));
vi.mock("@/ui/components/alert", () => ({
	Alert: ({ children }: { children: string }) => <>{children}</>,
}));
vi.mock("@/ui/components/button", () => ({
	Button: (props: { label: string; onPress: () => void }) => {
		host.undo = props.onPress;
		return <>{`⟦btn:${props.label}⟧`}</>;
	},
}));
vi.mock("@/ui/use-screen-reader", () => ({
	useScreenReaderEnabled: () => host.screenReader,
}));

const { DismissReceipt } = await import("./dismiss-receipt");

type Answer = { changed: string[]; skipped: { id: string; reason: string }[] };
/** A relay that changes every id it is sent, except the ones named `refuse`. */
function relay(refuse: string[] = []) {
	return {
		patchNotifications: async (body: {
			ids: ScopeToken[];
		}): Promise<Answer> => ({
			changed: body.ids.map((t) => t.id).filter((id) => !refuse.includes(id)),
			skipped: body.ids
				.filter((t) => refuse.includes(t.id))
				.map((t) => ({ id: t.id, reason: "revision" })),
		}),
	};
}

const A: ScopeToken = { id: "n_a", revision: 1 };
const B: ScopeToken = { id: "n_b", revision: 1 };

let dom: DomShim;
let root: ReturnType<typeof createRoot>;
let dismiss: ConversationDismiss;

/** One screen's worth of wiring: the hook plus the receipt. `refetch` stands in
 *  for the screen re-reading the relay after a write (a parent re-render with
 *  new data, the same `dismissAll`). */
function Screen({
	client,
	refetch,
}: {
	client: ReturnType<typeof relay>;
	refetch: number;
}) {
	const dismissAll = useConversationDismiss(client as never, () => {});
	useEffect(() => {
		dismiss = dismissAll;
	});
	return (
		<>
			{`⟦refetch:${refetch}⟧`}
			<DismissReceipt dismissAll={dismissAll} />
		</>
	);
}

async function mount(client = relay(), refetch = 0) {
	await act(async () =>
		root.render(<Screen client={client} refetch={refetch} />),
	);
}

/** The receipt's text in the CURRENT frame, without the harness's markers. */
type Node = { nodeValue?: string | null; childNodes?: Node[] };
function receipt(): string {
	const out: string[] = [];
	const walk = (node: Node) => {
		if (typeof node.nodeValue === "string") out.push(node.nodeValue);
		for (const child of node.childNodes ?? []) walk(child);
	};
	walk(dom.container as unknown as Node);
	return out.filter((x) => !x.startsWith("⟦refetch:")).join("");
}

const advance = (ms: number) =>
	act(async () => {
		await vi.advanceTimersByTimeAsync(ms);
	});

beforeEach(() => {
	dom = installDomShim();
	root = createRoot(dom.container as Element);
	host.screenReader = false;
	host.undo = null;
	vi.useFakeTimers();
});
afterEach(async () => {
	await act(async () => root.unmount());
	dom.dispose();
	vi.useRealTimers();
});

describe("the dismiss receipt's lifetime (#426)", () => {
	it("clears a receipt with Undo after 8 s", async () => {
		const client = relay();
		await mount(client);
		await act(async () => void (await dismiss.dismissNow([A])));
		expect(receipt()).toContain("Undo");
		await advance(7_999);
		expect(receipt()).toContain("Undo");
		await advance(1);
		expect(receipt()).toBe("");
		expect(dismiss.phase.kind).toBe("idle");
	});

	it("is not extended by a re-render or a refetch at 7 s", async () => {
		const client = relay();
		await mount(client, 0);
		await act(async () => void (await dismiss.dismissNow([A])));
		await advance(7_000);
		await mount(client, 1);
		expect(receipt()).toContain("Undo");
		await advance(1_000);
		expect(receipt()).toBe("");
	});

	it("starts a fresh 4 s for the Undo's own receipt", async () => {
		await mount();
		await act(async () => void (await dismiss.dismissNow([A])));
		await advance(7_000);
		await act(async () => host.undo?.());
		expect(dismiss.phase.kind).toBe("undone");
		const restored = receipt();
		expect(restored).not.toBe("");
		await advance(3_999);
		expect(receipt()).toBe(restored);
		await advance(1);
		expect(receipt()).toBe("");
	});

	it("clears 'nothing to dismiss' after 4 s", async () => {
		await mount();
		await act(async () => dismiss.askTargets([]));
		expect(receipt()).not.toBe("");
		await advance(3_999);
		expect(receipt()).not.toBe("");
		await advance(1);
		expect(receipt()).toBe("");
	});

	it("keeps a failure until something replaces it", async () => {
		await mount();
		await act(async () => dismiss.reportCountFailed());
		const failed = receipt();
		expect(failed).not.toBe("");
		await advance(60_000);
		expect(receipt()).toBe(failed);
	});

	it("keeps a partial result, even one that offers Undo", async () => {
		await mount(relay([B.id]));
		await act(async () => void (await dismiss.dismissNow([A, B])));
		expect(dismiss.phase).toMatchObject({ kind: "done", complete: false });
		const partial = receipt();
		expect(partial).toContain("Undo");
		await advance(60_000);
		expect(receipt()).toBe(partial);
	});

	it("never times out while a screen reader is on", async () => {
		host.screenReader = true;
		await mount();
		await act(async () => void (await dismiss.dismissNow([A])));
		const done = receipt();
		expect(done).toContain("Undo");
		await advance(60_000);
		expect(receipt()).toBe(done);
	});
});

/**
 * Both doors draw the SAME receipt from the same hook, so the lifetime above is
 * the list's and the detail's alike — asserted where they are wired rather than
 * by mounting two whole screens, and so neither grows a second timer of its own.
 */
describe("both screens use the self-clearing receipt", () => {
	for (const file of ["./notifications.tsx", "./notification-detail.tsx"]) {
		it(file, () => {
			const source = readFileSync(new URL(file, import.meta.url), "utf8");
			expect(source).toContain("<DismissReceipt dismissAll={dismissAll} />");
			expect(source).not.toContain("dismissAll.clear(");
		});
	}
});
