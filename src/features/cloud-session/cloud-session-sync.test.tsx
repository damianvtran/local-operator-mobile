import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	cloudSessionSummarySchema,
	createCloudClient,
} from "@/connection/cloud-client";
import { installDomShim } from "@/testing/dom-shim";
import { cloudSessionListStore as store } from "./cloud-session-list";
import { useCloudSessionSync } from "./use-cloud-session-sync";

const app = vi.hoisted(() => ({
	active: (_state: string) => {},
	account: "A",
	client: null as ReturnType<typeof createCloudClient> | null,
}));
vi.mock("react-native", () => ({
	AppState: {
		currentState: "active",
		addEventListener: (_: string, listen: typeof app.active) => {
			app.active = listen;
			return {
				remove() {
					app.active = () => {};
				},
			};
		},
	},
}));
vi.mock("@/features/auth/connection-provider", () => ({
	useConnection: () => ({
		radientSignedIn: !!app.account,
		radientAccountId: app.account || null,
		coldStartSettled: true,
	}),
}));
vi.mock("@/features/cloud-target/use-cloud-capacity", () => ({
	useCloudCapacity: () => ({
		cloudAvailable: !!app.account,
		client: app.client,
	}),
}));

const row = (id: string, title = id) =>
	cloudSessionSummarySchema.parse({ session_id: id, title, status: "running" });
const synthetic = (page: (cursor: string | null) => unknown) =>
	createCloudClient({
		accessToken: async () => "synthetic",
		fetchImpl: async (url) =>
			Response.json({
				result: await page(new URL(String(url)).searchParams.get("cursor")),
			}),
	});
const ids = () => store.getState().sessions.map((r) => r.session_id);
afterEach(() => {
	store.getState().reset();
	app.account = "A";
	vi.useRealTimers();
});

describe("account session sync", () => {
	it("pages older active sessions, handles boundary duplicates and removes absent rows only on completion", async () => {
		store.getState().setAccount("A");
		store.getState().upsertRow("A", row("cached"));
		const calls: string[] = [];
		await store.getState().refresh(
			synthetic((cursor) => {
				calls.push(cursor ?? "first");
				return !cursor
					? { sessions: [row("recent")], next_cursor: "opaque/2" }
					: {
							sessions: [row("recent", "stale"), row("older-active")],
							next_cursor: "",
						};
			}),
			"A",
		);
		expect(calls).toEqual(["first", "opaque/2"]);
		expect(ids()).toEqual(["recent", "older-active"]);
		expect(store.getState().sessions[0]?.title).toBe("recent");
		for (const fail of [false, true]) {
			await store.getState().refresh(
				synthetic((cursor) => {
					if (cursor && fail) throw new Error("radio");
					return { sessions: [row("new")], next_cursor: "repeat" };
				}),
				"A",
			);
			expect(ids()).toEqual(["new", "recent", "older-active"]);
			expect(store.getState().failed).toBe(true);
		}
		let pages = 0;
		await store.getState().refresh(
			synthetic(() => ({ sessions: [], next_cursor: String(++pages) })),
			"A",
		);
		expect(pages).toBe(5);
		expect(ids()).toContain("older-active");
	});
	it("does not rewind a live row, undo a delete, or publish across logout/relogin", async () => {
		store.getState().setAccount("A");
		store.getState().setRows("A", [row("old"), row("delete")]);
		await store.getState().refresh(
			synthetic(() => {
				store.getState().upsertRow("A", row("old", "live"));
				store.getState().removeRow("A", "delete");
				store.getState().upsertRow("A", row("created"));
				return { sessions: [row("delete"), row("old")] };
			}),
			"A",
		);
		expect(ids()).toEqual(["created", "old"]);
		expect(store.getState().sessions[1]?.title).toBe("live");
		await store.getState().refresh(
			synthetic(() => {
				store.getState().reset();
				store.getState().setAccount("A");
				return { sessions: [row("expired")] };
			}),
			"A",
		);
		expect(ids()).toEqual([]);
	});
	it("refreshes Home without a drawer, coalesces foreground and pauses in background", async () => {
		vi.useFakeTimers();
		const page = vi.fn(() => ({ sessions: [row("active")] }));
		app.client = synthetic(page);
		const dom = installDomShim();
		const root = createRoot(dom.container as Element);
		const Probe = () => {
			useCloudSessionSync();
			return null;
		};
		try {
			await act(async () => root.render(<Probe />));
			expect(ids()).toEqual(["active"]);
			app.active("background");
			await vi.advanceTimersByTimeAsync(40_000);
			expect(page).toHaveBeenCalledTimes(1);
			await act(async () => {
				app.active("active");
				app.active("active");
			});
			expect(page).toHaveBeenCalledTimes(2);
			app.account = "";
			await act(async () => root.render(<Probe />));
			expect(ids()).toEqual([]);
			await vi.advanceTimersByTimeAsync(20_000);
			expect(page).toHaveBeenCalledTimes(2);
		} finally {
			await act(async () => root.unmount());
			dom.dispose();
		}
	});
});
