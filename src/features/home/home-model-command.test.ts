import { describe, expect, it, vi } from "vitest";
import { RelayEndpoints, RelayHttpClient } from "@/relay";
import { routeHomeModel } from "./home-model-command";

const fixture = (text: string, sessionId: string | null = null) => {
	const events: string[] = [];
	let current = true;
	let currentDraft = true;
	let resolve!: (value: { ok: true; detail: string }) => void;
	const command = vi.fn(
		() =>
			new Promise<{ ok: true; detail: string }>((r) => {
				resolve = r;
			}),
	);
	const input = {
		text,
		sessionId,
		client: { command },
		hasImages: false,
		owns: () => current,
		ownsDraft: () => currentDraft,
		openPicker: () => events.push("picker"),
		setDraft: (value: string) => events.push(`draft:${value}`),
		setError: (value: string | null) => events.push(`error:${value}`),
		setNotice: (value: string | null) => events.push(`notice:${value}`),
		unavailable: "unavailable",
	};
	return {
		input,
		events,
		command,
		resolve: (detail: string) => resolve({ ok: true, detail }),
		leave: () => {
			current = false;
		},
		edit: () => {
			currentDraft = false;
		},
	};
};

describe("Home model dispatch", () => {
	it("opens the prospective picker without creating a session", () => {
		const f = fixture("/model");
		expect(routeHomeModel(f.input)).toBe(true);
		expect(f.events).toEqual(["notice:null", "draft:", "error:null", "picker"]);
		expect(f.command).not.toHaveBeenCalled();
	});
	it("refuses an explicit switch before a session and never sends it as a prompt", () => {
		const f = fixture("/model test/example");
		expect(routeHomeModel(f.input)).toBe(true);
		expect(f.events).toContain("error:unavailable");
		expect(f.command).not.toHaveBeenCalled();
	});
	it("sends an adopted session switch and reports its result", async () => {
		const f = fixture("/model test/example", "synthetic-a");
		expect(routeHomeModel(f.input)).toBe(true);
		expect(f.command).toHaveBeenCalledWith("synthetic-a", {
			op: "slash_result",
			command: "model",
			args: "test/example",
		});
		f.resolve("model: test/example");
		await Promise.resolve();
		expect(f.events).toContain("notice:model: test/example");
		expect(f.events).toContain("draft:");
	});
	it("does not clear or report into another chat or edited draft", async () => {
		for (const action of ["leave", "edit"] as const) {
			const f = fixture("/model test/example", "synthetic-a");
			routeHomeModel(f.input);
			f[action]();
			f.resolve("old result");
			await Promise.resolve();
			expect(f.events).not.toContain("notice:old result");
			expect(f.events).not.toContain("draft:");
		}
	});
	it("uses the real relay endpoint and wire schema with a synthetic transport", async () => {
		const f = fixture("/model test/example", "synthetic-a");
		const calls: { url: string; body: unknown }[] = [];
		const fetchImpl = (async (
			url: string | URL | Request,
			init?: RequestInit,
		) => {
			calls.push({ url: String(url), body: JSON.parse(String(init?.body)) });
			return new Response(
				JSON.stringify({ ok: true, detail: "model: test/example" }),
				{ status: 200, headers: { "content-type": "application/json" } },
			);
		}) as typeof fetch;
		const client = new RelayEndpoints(
			new RelayHttpClient({
				baseUrl: "https://relay.example.invalid",
				auth: () => ({ cookie: null, origin: null, credentials: "omit" }),
				fetchImpl,
			}),
		);
		expect(routeHomeModel({ ...f.input, client })).toBe(true);
		await vi.waitFor(() =>
			expect(f.events).toContain("notice:model: test/example"),
		);
		expect(calls).toEqual([
			{
				url: "https://relay.example.invalid/api/sessions/synthetic-a/command",
				body: { op: "slash_result", command: "model", args: "test/example" },
			},
		]);
	});
	it("keeps the draft and shows the relay's refusal", async () => {
		const f = fixture("/model bad", "synthetic-a");
		const client = {
			command: vi.fn(async () => ({
				ok: true as const,
				detail: "invalid model",
				refused: true,
			})),
		};
		expect(routeHomeModel({ ...f.input, client })).toBe(true);
		await vi.waitFor(() => expect(f.events).toContain("error:invalid model"));
		expect(f.events).not.toContain("draft:");
	});
	it("does not dispatch a stale press after switching chats", () => {
		const f = fixture("/model test/example", "synthetic-a");
		f.leave();
		expect(routeHomeModel(f.input)).toBe(true);
		expect(f.command).not.toHaveBeenCalled();
		expect(f.events).toEqual([]);
	});
	it("leaves unknown slash text alone and refuses model with an attachment", () => {
		const f = fixture("/unknown");
		expect(routeHomeModel(f.input)).toBe(false);
		f.input.text = "/model";
		f.input.hasImages = true;
		expect(routeHomeModel(f.input)).toBe(true);
		expect(f.events).toContain("error:unavailable");
		expect(f.command).not.toHaveBeenCalled();
	});
});
