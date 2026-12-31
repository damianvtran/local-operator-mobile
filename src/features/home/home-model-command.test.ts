import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { RelayEndpoints, RelayHttpClient } from "@/relay";
import { homeSendDisabled, routeHomeModel } from "./home-model-command";

// A Cloud flight blocks the whole primary. Once idle, the held queue still
// permits only bare /model, with the same connectivity and image guards.
const HOME_PRIMARY_RULE =
	/disabled:\s*cloudStarting\s*\|\|\s*homeSendDisabled\(\{\s*unconfirmed,\s*heldQueue,\s*draft,\s*imageCount: images\.length,\s*connected: connected && !authBlocked && !offline,\s*canCloudStart,\s*\}\),/;
const MODEL_BEFORE_START =
	/if \(\s*cloudStarting\s*\|\|\s*cloudFlight\.current\s*\|\|\s*activeScope\.current !== sendScope\s*\)\s*return;\s*if \(modelSwitch\.send\(images\.length > 0\)\) return;[\s\S]*?startup\.send\(/;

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
		expect(f.events).toEqual(["draft:", "error:null", "picker"]);
		expect(f.command).not.toHaveBeenCalled();
	});
	it("refuses an explicit switch before a session and never sends it as a prompt", () => {
		const f = fixture("/model test/example");
		expect(routeHomeModel(f.input)).toBe(true);
		expect(f.events).toContain("error:unavailable");
		expect(f.command).not.toHaveBeenCalled();
	});
	it("sends an adopted session switch without painting a success notice", async () => {
		const f = fixture("/model test/example", "synthetic-a");
		expect(routeHomeModel(f.input)).toBe(true);
		expect(f.command).toHaveBeenCalledWith("synthetic-a", {
			op: "slash_result",
			command: "model",
			args: "test/example",
		});
		f.resolve("model: test/example");
		await vi.waitFor(() => expect(f.events).toContain("draft:"));
		expect(f.events).toEqual(["error:null", "draft:"]);
	});
	it("stays silent after editing without clearing the new draft", async () => {
		const f = fixture("/model test/example", "synthetic-a");
		routeHomeModel(f.input);
		f.edit();
		f.resolve("model switched");
		await Promise.resolve();
		await Promise.resolve();
		expect(f.events).toEqual(["error:null"]);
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
		await vi.waitFor(() => expect(f.events).toContain("draft:"));
		expect(f.events).toEqual(["error:null", "draft:"]);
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

describe("Home's send while a start is unconfirmed over a held queue", () => {
	const held = { unconfirmed: true, heldQueue: true, imageCount: 0 };

	it("lets a bare /model through, and that press opens the picker only", () => {
		for (const draft of ["/model", " /model ", "/MODEL"]) {
			expect(homeSendDisabled({ ...held, draft })).toBe(false);
			const f = fixture(draft);
			expect(routeHomeModel(f.input)).toBe(true);
			expect(f.events).toContain("picker");
			expect(f.command).not.toHaveBeenCalled();
		}
	});
	it.each([
		["an explicit switch", "/model provider/id", 0],
		["/model with an image", "/model", 1],
		["normal text", "hello", 0],
		["normal text with an image", "hello", 1],
		["an image alone", "", 1],
		["another command", "/help", 0],
		["a longer word", "/models", 0],
		["a multi-line draft", "/model\nhello", 0],
		["an empty draft", "", 0],
	])("keeps %s blocked", (_name, draft, imageCount) => {
		expect(homeSendDisabled({ ...held, draft, imageCount })).toBe(true);
	});
	it("leaves every other state to the empty-draft rule", () => {
		for (const state of [
			{ unconfirmed: false, heldQueue: true },
			{ unconfirmed: true, heldQueue: false },
			{ unconfirmed: false, heldQueue: false },
		]) {
			const disabled = (draft: string, imageCount: number) =>
				homeSendDisabled({ ...state, draft, imageCount });
			expect(disabled("hello", 0)).toBe(false);
			expect(disabled("/model provider/id", 0)).toBe(false);
			expect(disabled("", 1)).toBe(false);
			expect(disabled("  ", 0)).toBe(true);
		}
	});
	it("is the rule Home's primary uses, and /model is routed before the start queue", () => {
		// `home.tsx` renders no box in Node, so its wiring is read as source.
		const home = readFileSync(new URL("./home.tsx", import.meta.url), "utf8");
		expect(home).toMatch(HOME_PRIMARY_RULE);
		expect(home).toMatch(MODEL_BEFORE_START);
	});
});

describe("homeSendDisabled connected / canCloudStart matrix (P8, RFC §7.3 MAJOR-6)", () => {
	const base = {
		unconfirmed: false,
		heldQueue: false,
		draft: "hello cloud",
		imageCount: 0,
	};

	it("keeps omitted-connected callers on legacy behaviour", () => {
		expect(homeSendDisabled(base)).toBe(false);
	});

	it("blocks connected:false only when canCloudStart is false", () => {
		expect(
			homeSendDisabled({ ...base, connected: false, canCloudStart: false }),
		).toBe(true);
		expect(
			homeSendDisabled({ ...base, connected: false, canCloudStart: true }),
		).toBe(false);
		expect(
			homeSendDisabled({ ...base, connected: true, canCloudStart: false }),
		).toBe(false);
	});

	it("empty draft or whitespace-only draft stays disabled even when canCloudStart is true", () => {
		expect(
			homeSendDisabled({
				...base,
				draft: "",
				imageCount: 0,
				connected: true,
				canCloudStart: true,
			}),
		).toBe(true);
		expect(
			homeSendDisabled({
				...base,
				draft: "   ",
				imageCount: 0,
				connected: true,
				canCloudStart: true,
			}),
		).toBe(true);
		// An image-only draft has non-empty content gate, but canCloudStart=false (cloud v1 text-only) blocks when disconnected.
		expect(
			homeSendDisabled({
				...base,
				draft: "",
				imageCount: 1,
				connected: false,
				canCloudStart: false,
			}),
		).toBe(true);
	});

	it("unconfirmed && heldQueue non-bare command stays blocked even with canCloudStart", () => {
		const heldState = {
			unconfirmed: true,
			heldQueue: true,
			connected: true,
			canCloudStart: true,
		};
		expect(
			homeSendDisabled({ ...heldState, draft: "fix tests", imageCount: 0 }),
		).toBe(true);
		// Bare `/model` exception survives when unconfirmed && heldQueue.
		expect(
			homeSendDisabled({ ...heldState, draft: "/model", imageCount: 0 }),
		).toBe(false);
		// authBlocked/offline caller computes connected:false into input.
		expect(
			homeSendDisabled({
				...base,
				connected: false,
				canCloudStart: false,
			}),
		).toBe(true);
	});
});
