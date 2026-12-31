import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { CloudError } from "@/connection/cloud-client";
import { computerEntry } from "@/features/auth/computer-entry";
import {
	sessionLocation,
	sessionTargetOf,
} from "@/features/sessions/session-navigation";
import {
	arrangeSidebar,
	DEFAULT_SIDEBAR_VIEW,
	isHiddenAsEnded,
} from "@/features/sessions/sidebar-view";
import {
	CATALOGUES,
	type CatalogueKey,
	ENGLISH_MESSAGES,
	renderFor,
	SHIPPED_LOCALES,
} from "@/i18n";
import {
	cloudMenuItems,
	executeCloudMenuItem,
	switchSleepingRowToFaster,
} from "./cloud-menu-model";
import { cloudRefusalCopy } from "./cloud-refusal";
import {
	cloudSummaryToSessionSummary,
	isCloudListRow,
} from "./cloud-row-model";

describe("cloud sidebar rows and canonical sections", () => {
	const now = Math.floor(Date.now() / 1000);

	it("merges into arrangeSidebar canonical sections and keeps SLEEPING rows visible", () => {
		const pinnedCloud = cloudSummaryToSessionSummary({
			session_id: "c-pinned",
			title: "Pinned cloud",
			compute_mode: "fast",
			status: "running",
			turn_running: true,
			pinned: true,
			last_activity_at: now,
			created_at: now - 60,
		} as never);
		const sleepingCloud = cloudSummaryToSessionSummary({
			session_id: "c-sleep",
			title: "Asleep cloud",
			compute_mode: "cheap",
			status: "hibernated",
			pinned: false,
			last_activity_at: now - 300,
			created_at: now - 600,
		} as never);
		expect(isCloudListRow(pinnedCloud)).toBe(true);
		// Hibernated cloud session must NOT be hidden by showEnded=false.
		expect(isHiddenAsEnded(sleepingCloud, DEFAULT_SIDEBAR_VIEW)).toBe(false);

		const groups = arrangeSidebar(
			[pinnedCloud, sleepingCloud],
			DEFAULT_SIDEBAR_VIEW,
			Date.now(),
			{ tagsAvailable: false },
		);
		const keys = groups.map((g) => g.key);
		expect(keys).toContain("pinned");
		// Cloud row with `?cloud=1` navigation metadata:
		expect(sessionTargetOf(pinnedCloud).params).toMatchObject({
			id: "c-pinned",
			cloud: "1",
		});
		const navParams = (sessionTargetOf(pinnedCloud).params ?? {}) as Record<
			string,
			unknown
		>;
		expect("remote" in navParams).toBe(false);
		expect(sessionLocation(pinnedCloud)).toBe("/session/c-pinned?cloud=1");
	});

	it("ComputerEntry gains kind:'cloud' arm labelled Radient Cloud", () => {
		const entry = computerEntry({
			computers: [],
			tunnelId: null,
			route: null,
			phase: "signed-out",
			surface: null,
			cloudSelected: true,
		});
		expect(entry.kind).toBe("cloud");
		if (entry.kind === "cloud") {
			expect(entry.label).toBe("Radient Cloud");
			expect(entry.accessibilityLabel).toContain("Radient Cloud");
		}
	});
});

describe("cloud row long-press menu (PATCH + /wake & copy rules)", () => {
	it("hibernated rows offer PATCH-only next wake; spot-full offers Try again + Switch to Faster (no Move/Tags)", () => {
		const capRow = cloudSummaryToSessionSummary({
			session_id: "c1",
			title: "Spot failed",
			compute_mode: "cheap",
			status: "capacity_unavailable",
			reason_code: "spot_unavailable",
			pinned: false,
		} as never);
		const items = cloudMenuItems(capRow);
		const keys = items.map((i) => i.key);
		expect(keys).toContain("try_again");
		expect(keys).toContain("switch_fast");
		// Spot-full items never hide an immediate paid wake under "next wake".
		expect(keys).not.toContain("next_wake_cheap");
		expect(keys).not.toContain("next_wake_fast");
		expect(keys).not.toContain("new_chat_cheap");
		expect(
			items.find((i) => i.key === "switch_fast")?.groupLabel,
		).toBeUndefined();
		expect(items.find((i) => i.key === "switch_fast")?.label).toBe(
			"Switch to Faster",
		);
		expect(items.find((i) => i.key === "try_again")?.label).toBe("Try again");
		expect(keys).not.toContain("move");
		expect(keys).not.toContain("tags");

		const hibRow = cloudSummaryToSessionSummary({
			session_id: "c-hib",
			title: "Asleep",
			compute_mode: "cheap",
			status: "hibernated",
			pinned: false,
		} as never);
		const hibItems = cloudMenuItems(hibRow).filter((i) =>
			i.key.startsWith("next_wake"),
		);
		expect(hibItems.map((i) => i.label)).toEqual(["Cheaper", "Faster"]);
		for (const item of hibItems) {
			expect(item.groupLabel).toBe("Compute speed on next wake");
		}
	});
	it("running rows offer Start new chat with {speed} (never mutating live session speed)", () => {
		const runRow = cloudSummaryToSessionSummary({
			session_id: "c2",
			title: "Running",
			compute_mode: "cheap",
			status: "running",
			turn_running: true,
			pinned: false,
		} as never);
		const items = cloudMenuItems(runRow);
		const labels = items.map((i) => i.label);
		expect(labels).toContain("Start new chat with Cheaper");
		expect(labels).toContain("Start new chat with Faster");
		expect(labels).not.toContain("Compute speed on next wake");
	});

	it("Switch to Faster runs PATCH then /wake; next_wake_fast and next_wake_cheap PATCH only (never wake)", async () => {
		const order: string[] = [];
		const client = {
			patchSession: vi.fn(
				async (
					id: string,
					patch: { compute_mode?: string; pinned?: boolean },
				) => {
					order.push(`patch:${patch.compute_mode ?? "pinned"}`);
					return { session_id: id, status: "hibernated" } as never;
				},
			),
			wake: vi.fn(async () => {
				order.push("wake");
				return { status: "provisioning" };
			}),
		};
		await switchSleepingRowToFaster(client as never, "c1");
		expect(order).toEqual(["patch:fast", "wake"]);

		order.length = 0;
		const out = await executeCloudMenuItem("c1", false, "next_wake_fast", {
			client: client as never,
			accountId: "acc1",
			refreshList: async () => undefined,
		});
		expect(out.kind).toBe("done");
		expect(order).toEqual(["patch:fast"]);

		order.length = 0;
		await executeCloudMenuItem("c1", false, "next_wake_cheap", {
			client: client as never,
			accountId: "acc1",
			refreshList: async () => undefined,
		});
		expect(order).toEqual(["patch:cheap"]);

		// Explicit Switch to Faster menu action performs PATCH then immediate /wake.
		order.length = 0;
		await executeCloudMenuItem("c1", false, "switch_fast", {
			client: client as never,
			accountId: "acc1",
			refreshList: async () => undefined,
		});
		expect(order).toEqual(["patch:fast", "wake"]);
	});

	it("Try again on capacity_unavailable calls /wake (never steer or createSession)", async () => {
		const wake = vi.fn(async () => ({ status: "provisioning" }));
		const steer = vi.fn();
		await executeCloudMenuItem("c1", false, "try_again", {
			client: { wake, steer } as never,
			accountId: "acc1",
			refreshList: async () => undefined,
		});
		expect(wake).toHaveBeenCalledWith("c1");
		expect(steer).not.toHaveBeenCalled();
	});

	it("409 session_running on PATCH refetches silently (no bare-fragment toast); session_deleting silent", async () => {
		const failingPatch = vi.fn(async () => {
			throw new CloudError({
				kind: "session_running",
				status: 409,
				code: "session_running",
			});
		});
		const refetch = vi.fn(async () => ({}));
		const out = await executeCloudMenuItem("c1", false, "next_wake_cheap", {
			client: { patchSession: failingPatch } as never,
			accountId: "acc1",
			refreshList: async () => undefined,
			onRefetchRow: refetch,
		});
		expect(refetch).toHaveBeenCalled();
		expect(out).toEqual({ kind: "done" });

		const out2 = await executeCloudMenuItem("c1", false, "next_wake_cheap", {
			client: {
				patchSession: vi.fn(async () => {
					throw new CloudError({
						kind: "session_deleting",
						status: 409,
						code: "session_deleting",
					});
				}),
			} as never,
			accountId: "acc1",
			refreshList: async () => undefined,
		});
		expect(out2).toEqual({ kind: "done" });
	});
});

describe("cloud refusal copy mapping (RFC §7.4 L570) — never raw codes or server prose", () => {
	it("maps every machine code to verified refusal string + exact remedy label", () => {
		const m1 = cloudRefusalCopy(
			new CloudError({
				kind: "insufficient_credits",
				status: 402,
				code: "insufficient_credits",
			}),
		);
		expect(m1.message).toBe(
			"Your Radient balance is too low to start this session. Add credits, then try again. Nothing was started or charged.",
		);
		expect(m1.remedyLabel).toBe("Add credits");

		const m2 = cloudRefusalCopy(
			new CloudError({
				kind: "billing_inactive",
				status: 402,
				code: "billing_inactive",
			}),
		);
		expect(m2.remedyLabel).toBe("Open Radient billing");
		expect(m2.message).toContain(
			"Cloud compute is not available on this billing account",
		);

		const m3 = cloudRefusalCopy(
			new CloudError({ kind: "admission_unavailable", status: 503 }),
		);
		expect(m3.message).toBe(
			"Radient Cloud is busy right now. Try again in a few minutes.",
		);
		expect(m3.remedyLabel).toBe("Try again");

		const m4 = cloudRefusalCopy(
			new CloudError({ kind: "run_limit", limit: 3 }),
		);
		expect(m4.message).toContain("3");
		expect(m4.remedy).toBe("none");

		const m5 = cloudRefusalCopy(
			new CloudError({ kind: "invalid", code: "invalid_compute_mode" }),
		);
		expect(m5.message).toContain("Update Local Operator");

		const unknown = cloudRefusalCopy(
			new CloudError({ kind: "server", code: "weird_new_code" }),
		);
		expect(unknown.message).toBe(
			"We could not start your session on Radient Cloud. Try again in a moment.",
		);
		expect(unknown.message.includes("weird_new_code")).toBe(false);
	});
});

const BIDI_RE = /[\u202a-\u202e\u2066-\u2069]/;

describe("mobile i18n copy deck 7.4 integrity across all 12 locales", () => {
	const enCs = JSON.parse(
		readFileSync(
			new URL(
				"../../i18n/catalogues/en/mobile.cloud_session.json",
				import.meta.url,
			),
			"utf8",
		),
	) as Record<string, string>;

	it("contains all mobile.cloud_session keys (72 RFC §7.4 + reviewer-mandated keys) with unique English values and copy-safe", () => {
		const entries = Object.entries(enCs);
		// 72 original keys + 6 exact strings mandated by round-1 review / RFC §7.4 mirrors:
		// C1 refusal.sign_in (45) & refusal.unreachable (74), C5/RFC §7.4 spot.fallback_prompt
		// (92) & spot.switch_fast (16), C12 switcher.ready_subtitle (15), and RFC §7.4 3e
		// sleeping.label (52, Designer M3).
		expect(entries.length).toBe(Object.keys(enCs).length);
		// The pre-existing 81 keys plus three status-only decision messages.
		expect(entries.length).toBe(84);
		expect(enCs["mobile.cloud_session.wait.approval"]).toBe(
			"Waiting for approval",
		);
		expect(enCs["mobile.cloud_session.wait.response"]).toBe(
			"Response requested",
		);
		expect(enCs["mobile.cloud_session.wait.unsupported"]).toBe(
			"You can’t respond to this Cloud request here.",
		);
		expect(enCs["mobile.cloud_session.refusal.sign_in"]).toBe(
			"Sign in with Radient to run on Radient Cloud.",
		);
		expect(enCs["mobile.cloud_session.refusal.unreachable"]).toBe(
			"Radient Cloud could not be reached. Check your connection, then try again.",
		);
		expect(enCs["mobile.cloud_session.sleeping.label"]).toBe(
			"Asleep. Sending a message wakes it on Radient Cloud.",
		);
		expect(enCs["mobile.cloud_session.spot.fallback_prompt"]).toBe(
			"Spot capacity is unavailable right now. Switch to Faster at {rate} per hour to continue now.",
		);
		expect(enCs["mobile.cloud_session.spot.switch_fast"]).toBe(
			"Switch to Faster",
		);
		expect(enCs["mobile.cloud_session.switcher.ready_subtitle"]).toBe(
			"Ready · {speed}",
		);
		const values = entries.map(([, v]) => v);
		expect(new Set(values).size).toBe(values.length);
		for (const [k, v] of entries) {
			expect(k.startsWith("mobile.cloud_session.")).toBe(true);
			expect(v).not.toContain("!");
			expect(v).not.toContain("—");
			expect(v).not.toContain("...");
			expect(v).not.toContain("Radiant");
		}
		expect(enCs["mobile.cloud_session.name"]).toBe("Radient Cloud");
		expect(enCs["mobile.cloud_session.fallback.switch"]).toBe(
			"Switch to {computer}",
		);
		expect(enCs["mobile.cloud_session.compute.next_wake"]).toBe(
			"Compute speed on next wake",
		);
	});

	it("leaves mobile.home.json, connect_disabled_reason and no_route_* untouched, and updates ONLY the 3 in-place keys", () => {
		const home = readFileSync(
			new URL("../../i18n/catalogues/en/mobile.home.json", import.meta.url),
			"utf8",
		);
		const homeObj = JSON.parse(home) as Record<string, string>;
		expect(homeObj["mobile.home.connect_disabled_reason"]).toBe(
			"Connect a computer to send.",
		);
		const sb = JSON.parse(
			readFileSync(
				new URL(
					"../../i18n/catalogues/en/mobile.sidebar.json",
					import.meta.url,
				),
				"utf8",
			),
		) as Record<string, string>;
		expect(sb["mobile.sidebar.empty.no_route_headline"]).toBe(
			"No computer is connected yet.",
		);
		expect(sb["mobile.sidebar.empty.no_route_next"]).toBe(
			"This app drives the sessions on your own computer, so it needs one first.",
		);
		expect(sb["mobile.sidebar.empty.no_route_cloud_headline"]).toBe(
			"Your chats are on Radient Cloud",
		);
		expect(sb["mobile.sidebar.empty.no_route_cloud_next"]).toBe(
			"Start a chat below, or connect a computer to run on your own machine.",
		);
		expect(sb["mobile.sidebar.empty.none_next"]).toBe(
			"A session is one conversation. Start one and it will appear here.",
		);
		const sg = JSON.parse(
			readFileSync(
				new URL("../../i18n/catalogues/en/mobile.signin.json", import.meta.url),
				"utf8",
			),
		) as Record<string, string>;
		expect(sg["mobile.signin.welcome.headline"]).toBe(
			"Your agent on your computer, or in Radient Cloud",
		);
		expect(sg["mobile.signin.welcome.body"]).toBe(
			"Run on your own computer and your code stays there, or sign in with Radient to run on Radient Cloud.",
		);
	});

	it("renders new keys across all 12 shipped locales with placeholder parity and no bidi controls", () => {
		const sampleParams = {
			computer: "Mac mini",
			mode: "Faster",
			rate: "$0.04",
			limit: 3,
			date: "2026-12-01",
			hours: 2,
			minutes: 10,
			seconds: 12,
			speed: "Faster",
		};
		for (const loc of SHIPPED_LOCALES) {
			const catalogue = CATALOGUES[loc] as Record<string, string>;
			expect(catalogue).toBeDefined();
			for (const k of Object.keys(enCs)) {
				const key = k as CatalogueKey;
				const val =
					loc === "en"
						? (ENGLISH_MESSAGES as unknown as Record<string, string>)[k]
						: catalogue[k];
				expect(val).toBeTruthy();
				expect(val ?? "").not.toMatch(BIDI_RE);
				const rendered = renderFor(key, sampleParams as never, loc);
				expect(rendered).not.toContain("{computer}");
				expect(rendered).not.toContain("{rate}");
				expect(rendered).not.toContain("{limit}");
				expect(rendered).not.toContain("undefined");
			}
		}
		expect(SHIPPED_LOCALES.length).toBeGreaterThan(0);
	});
});
