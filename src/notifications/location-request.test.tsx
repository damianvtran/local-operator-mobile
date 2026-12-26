const __DEV_HOIST__ = 0;
void __DEV_HOIST__;

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	clearPendingDestination,
	peekPendingDestination,
	takePendingDestination,
} from "@/features/deep-links/pending";
import { type DomShim, installDomShim } from "@/testing/dom-shim";
import {
	foregroundConversationPushFromResponse,
	locationRequestFromData,
	locationRequestFromResponse,
} from "./payload";

const host = vi.hoisted(() => ({
	tapCallbacks: null as null | {
		onPush: (push: unknown) => void;
		onLocationRequest?: (req: {
			sessionId: string;
			requestId: string | null;
		}) => void;
	},
}));
vi.mock("@/notifications/native", () => ({
	ensureAndroidSoundChannels: async () => {},
	subscribeConversationPushesReceived: async () => () => {},
	subscribeNotificationTaps: async (
		onPush: (push: unknown) => void,
		onLocationRequest?: (req: {
			sessionId: string;
			requestId: string | null;
		}) => void,
	) => {
		host.tapCallbacks = { onPush, onLocationRequest };
		return () => {};
	},
}));
vi.mock("@/state/warm-sync", () => ({
	warmSync: { received: vi.fn() },
}));
vi.mock("./use-custom-sound-prefetch", () => ({
	useCustomSoundPrefetch: () => {},
}));
vi.mock("./use-notification-categories", () => ({
	useNotificationCategories: () => {},
}));
vi.mock("./use-session-notification-sync", () => ({
	useSessionNotificationSync: () => {},
}));
vi.mock("./use-session-push-registration", () => ({
	useSessionPushRegistration: () => {},
}));

import { useNotificationTapRouting } from "./use-notification-taps";

describe("location_request push payload parsing", () => {
	const wrap = (data: Record<string, unknown>) => ({
		notification: { request: { content: { data } } },
	});

	it("parses data.kind === 'location_request' with session_id and optional request_id", () => {
		expect(
			locationRequestFromData({
				kind: "location_request",
				session_id: "sess-42",
				request_id: "req-7",
			}),
		).toEqual({
			kind: "location_request",
			sessionId: "sess-42",
			requestId: "req-7",
		});
		expect(
			locationRequestFromResponse(
				wrap({ kind: "location_request", session_id: "sess-42" }),
			),
		).toEqual({
			kind: "location_request",
			sessionId: "sess-42",
			requestId: null,
		});
	});

	it("rejects other kinds, missing session_id and null data without throwing", () => {
		expect(
			locationRequestFromData({ kind: "message", session_id: "s" }),
		).toBeNull();
		expect(locationRequestFromData({ kind: "location_request" })).toBeNull();
		expect(locationRequestFromData(null)).toBeNull();
		expect(
			locationRequestFromResponse({
				notification: { request: { content: {} } },
			}),
		).toBeNull();
	});
});

describe("useNotificationTapRouting location_request deep link", () => {
	let dom: DomShim;
	let root: ReturnType<typeof createRoot>;

	beforeEach(() => {
		dom = installDomShim();
		root = createRoot(dom.container as unknown as HTMLElement);
		clearPendingDestination();
		host.tapCallbacks = null;
	});

	afterEach(async () => {
		await act(async () => root.unmount());
		dom.dispose();
		clearPendingDestination();
	});

	it("records a push-rank session destination on location_request tap, never a chat push or GPS", async () => {
		const Probe = () => {
			useNotificationTapRouting();
			return null;
		};
		await act(async () => root.render(<Probe />));
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 10));
		});
		expect(host.tapCallbacks).not.toBeNull();

		act(() => {
			host.tapCallbacks?.onLocationRequest?.({
				sessionId: "sess-location-9",
				requestId: "req-1",
			});
		});
		const held = peekPendingDestination();
		expect(held).toMatchObject({
			kind: "session",
			sessionId: "sess-location-9",
			rank: 2,
		});
		expect(held).not.toHaveProperty("handle");
		// Consumed exactly once by the deep-link resolver (openTopLevel(sessionTarget)).
		expect(takePendingDestination()?.id).toBe(held?.id);
		expect(takePendingDestination()).toBeNull();

		// Ordinary push still routes through noteConversationPush.
		act(() => {
			host.tapCallbacks?.onPush({
				conversation: "conv-handle-1",
				computer: null,
				askId: null,
			});
		});
		expect(peekPendingDestination()).toMatchObject({
			kind: "conversation",
			handle: "conv-handle-1",
		});
	});

	it("foreground location_request receipts are not misclassified as completion pushes", () => {
		const locPush = {
			request: {
				content: {
					data: {
						kind: "location_request",
						session_id: "sess-location-9",
						request_id: "req-1",
						conversation: "conv-handle-1",
					},
				},
			},
		};
		expect(
			foregroundConversationPushFromResponse({ notification: locPush }),
		).toBeNull();
		expect(
			foregroundConversationPushFromResponse({
				notification: {
					request: {
						content: {
							data: { kind: "completion", conversation: "conv-handle-1" },
						},
					},
				},
			})?.conversation,
		).toBe("conv-handle-1");
	});
});
