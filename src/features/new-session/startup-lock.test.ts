import { act, createElement, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { installDomShim } from "@/testing/dom-shim";
import { StartupCoordinator } from "./startup-coordinator";
import { useStartup } from "./use-startup";

const auth = { scope: "test", revision: 1 };
const client = {};

const states = new Set<(state: string) => void>();
let currentState = "active";
function change(next: string) {
	currentState = next;
	for (const listener of states) listener(next);
}
vi.mock("react-native", () => ({
	AppState: {
		get currentState() {
			return currentState;
		},
		addEventListener: (_: string, listener: (state: string) => void) => {
			states.add(listener);
			return { remove: () => states.delete(listener) };
		},
	},
}));
vi.mock("expo-router", () => ({
	useFocusEffect: (watch: () => () => void) => useEffect(watch, [watch]),
}));
vi.mock("@/connection/startup-authorization", () => ({
	getStartupAuthorization: () => auth,
	subscribeStartupAuthorization: () => () => {},
}));
vi.mock("@/features/auth/connection-provider", () => ({
	useConnection: () => ({ relay: () => client }),
	useLocaleFrame: () => null,
}));
vi.mock("@/features/session/draft-recovery", () => ({
	getDraftRecoveryRevision: () => 1,
	subscribeDraftRecovery: () => () => {},
}));
let owner: StartupCoordinator;
vi.mock("./startup-runtime", () => ({
	openStartup: async () => owner,
	parkedStartups: async () => [],
}));

it.each(["lock", "leave", "early"])("send through %s", async (action) => {
	const dom = installDomShim();
	const root = createRoot(dom.container as Element);
	const start = Promise.withResolvers<{ session_id: string }>();
	const entered = Promise.withResolvers<void>();
	const sent: string[] = [];
	const accepted = vi.fn();
	owner = new StartupCoordinator(auth.scope, {
		store: { load: async () => null, save: async () => {} },
		uuid: () => "00000000-0000-4000-8000-000000000001",
		isCurrent: () => true,
		start: () => {
			entered.resolve();
			return start.promise;
		},
		send: async (_id, message) => {
			sent.push(message.text);
		},
	});
	let view!: ReturnType<typeof useStartup>;
	const folder = { cwd: "/fixture" };
	function Home() {
		view = useStartup(folder);
		return null;
	}
	try {
		await act(async () => root.render(createElement(Home)));
		await act(async () => {
			view.setText("test message");
			view.send(accepted);
			if (action !== "early") await entered.promise;
			if (action === "lock") {
				change("inactive");
				change("background");
			} else root.unmount();
			start.resolve({ session_id: "exact" });
			await owner.settled();
		});
		expect(sent).toEqual(["test message"]);
		expect(accepted).toHaveBeenCalledTimes(action === "early" ? 0 : 1);
		await act(async () => {
			change("active");
			await owner.settled();
		});
		expect(sent).toHaveLength(1);
	} finally {
		await act(async () => root.unmount());
		dom.dispose();
	}
});
