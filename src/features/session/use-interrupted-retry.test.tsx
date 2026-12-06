import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CompletionAttention, TranscriptEntry } from "@/contracts";
import { type DomShim, installDomShim } from "@/testing/dom-shim";
import { useInterruptedRetry } from "./use-interrupted-retry";

type Frame = NonNullable<Parameters<typeof useInterruptedRetry>[0]>;
const attention = (token: string): CompletionAttention => ({
	conversation_id: "session/retry-test",
	completion_token: token,
	anchor_id: `stop-${token}`,
	kind: "error",
	unseen: true,
	revision: [1, 0],
});
const row = (id: string, kind: TranscriptEntry["kind"] = "user") => ({
	id,
	kind,
});
const frame = (overrides: Partial<Frame> = {}): Frame => ({
	streaming: false,
	stop_reason: "aborted",
	attention: attention("first"),
	transcript: [row("user-1"), row("assistant-1", "assistant")],
	...overrides,
});

let dom: DomShim;
let root: ReturnType<typeof createRoot>;
let prompt: ReturnType<typeof useInterruptedRetry>;
function Probe({
	projection,
	ready,
	aborted,
}: {
	projection: Frame | null;
	ready: boolean;
	aborted: boolean;
}) {
	prompt = useInterruptedRetry(projection, ready, aborted);
	return null;
}
function draw(projection: Frame | null, ready = true, routeKey = "same-route") {
	act(() =>
		root.render(
			createElement(Probe, {
				key: routeKey,
				projection,
				ready,
				aborted: projection?.stop_reason === "aborted" && !projection.streaming,
			}),
		),
	);
	return prompt.visible;
}
const dismiss = () => act(() => prompt.dismiss());

beforeEach(() => {
	dom = installDomShim();
	root = createRoot(dom.container as Element);
});
afterEach(() => {
	act(() => root.unmount());
	dom.dispose();
});

describe("interrupted-turn retry prompt", () => {
	it("stays dismissed through stale authority, a reconnect and same-token replay", () => {
		expect(draw(frame(), false)).toBe(false);
		expect(draw(frame())).toBe(true);
		dismiss();
		expect(prompt.visible).toBe(false);
		expect(draw(null, false)).toBe(false);
		expect(draw(frame({ streaming: true }), false)).toBe(false);
		expect(draw(frame({ stop_reason: "completed" }), false)).toBe(false);
		expect(
			draw(
				frame({
					attention: { ...attention("first"), revision: [1, 1], unseen: false },
					transcript: [
						row("assistant-1", "assistant"),
						row("notice", "notice"),
					],
				}),
			),
		).toBe(false);
	});

	it("offers retry for a new completion token even if no running frame was seen", () => {
		draw(frame());
		dismiss();
		expect(draw(frame({ attention: attention("second") }))).toBe(true);
	});

	it("uses new transcript work as a fallback when the relay has no token", () => {
		const legacy = frame({ attention: {} });
		draw(legacy);
		dismiss();
		expect(draw({ ...legacy, transcript: [] })).toBe(false);
		// A partial frame can still contain the pinned opening instruction.
		expect(draw({ ...legacy, transcript: [row("user-1")] })).toBe(false);
		expect(draw(legacy)).toBe(false);
		expect(
			draw({ ...legacy, transcript: [...legacy.transcript, row("user-2")] }),
		).toBe(true);
	});

	it("does not treat the first token appearing for the same interruption as new", () => {
		draw(frame({ attention: {} }));
		dismiss();
		expect(draw(frame())).toBe(false);
		expect(draw(frame({ attention: {} }))).toBe(false);
		expect(draw(frame({ attention: attention("second") }))).toBe(true);
	});

	it("re-arms on a confirmed running turn even when no occurrence IDs exist", () => {
		const legacy = frame({ attention: {}, transcript: [] });
		draw(legacy);
		dismiss();
		expect(draw({ ...legacy, stop_reason: "" })).toBe(false);
		expect(draw(legacy)).toBe(false);
		expect(draw({ ...legacy, streaming: true })).toBe(false);
		expect(draw(legacy)).toBe(true);
	});

	it("starts fresh when the session ownership key changes", () => {
		draw(frame());
		dismiss();
		expect(draw(frame(), true, "connection:other-session:owner")).toBe(true);
	});
});
