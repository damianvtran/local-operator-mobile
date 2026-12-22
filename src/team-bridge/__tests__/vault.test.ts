import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetLocaleSource, setLocaleSource } from "@/i18n/locale";
import { createHubClient } from "@/team-bridge/client";
import { messageSchema } from "@/team-bridge/contract";
import { vaultScope } from "@/team-bridge/model";
import {
	vaultChipLabel,
	vaultChipView,
	vaultExpiryLabel,
	vaultItemConsoleUrl,
	vaultItemStatusSchema,
} from "@/team-bridge/vault";
import {
	conversation,
	message,
	OTHER_TENANT,
	SELF,
	TENANT,
	VAULT,
	vaultItemId,
} from "./fixtures";

const ITEM = vaultItemId(1);
const REF = { kind: "vault_item", vault_id: VAULT, item_id: ITEM } as const;
const NOW = Date.parse("2026-12-02T09:00:00Z");
const view = (status: Record<string, unknown>) =>
	vaultChipView(REF, { status: vaultItemStatusSchema.parse(status) }, NOW);

beforeEach(() => setLocaleSource(() => "en"));
afterEach(() => resetLocaleSource());

describe("references on the wire", () => {
	const items = (vault_items: unknown) =>
		messageSchema.parse({
			...message(1, SELF, "2026-12-02T09:00:00Z"),
			vault_items,
		}).vault_items;

	it("keeps valid references, drops malformed and repeated ones, never the message", () => {
		expect(
			items([
				REF,
				REF,
				{ ...REF, vault_id: "vlt_short" },
				{ ...REF, item_id: `${ITEM}/../../reveal` },
				{ ...REF, item_id: ITEM.toUpperCase() },
				{ ...REF, item_id: `${ITEM}\n` },
				{ ...REF, kind: "vault_value" },
				null,
			]),
		).toEqual([REF]);
		expect(items("vlt_")).toBeUndefined();
		expect(items(undefined)).toBeUndefined();
	});
	it("carries ids only, whatever else a row holds", () => {
		expect(items([{ ...REF, name: "x", value: "s", username: "u" }])).toEqual([
			REF,
		]);
	});
	it("never reads ids out of message text", () => {
		const parsed = messageSchema.parse({
			...message(1, SELF, "2026-12-02T09:00:00Z"),
			body: `${VAULT} ${ITEM}`,
		});
		expect(parsed.vault_items).toBeUndefined();
	});
});

describe("Console link", () => {
	it("is built from validated ids only", () => {
		expect(vaultItemConsoleUrl(VAULT, ITEM)).toBe(
			`https://console.radienthq.com/dashboard/vaults/${VAULT}/items/${ITEM}`,
		);
		expect(vaultItemConsoleUrl("vlt_x", ITEM)).toBeNull();
		expect(
			vaultItemConsoleUrl(VAULT, `${ITEM}?next=//evil.example`),
		).toBeNull();
		expect(
			vaultChipView({ vault_id: "vlt_x", item_id: ITEM }, undefined),
		).toMatchObject({ state: "not_found", href: null });
	});
});

describe("what the chip says", () => {
	it("shows an available item, and expires it by the clock without a new read", () => {
		const status = {
			state: "available",
			name: " Staging ",
			kind: "login",
			expires_at: "2026-12-02T10:00:00Z",
		};
		expect(view(status)).toMatchObject({
			state: "available",
			name: "Staging",
			kind: "login",
		});
		const late = vaultChipView(
			REF,
			{ status: vaultItemStatusSchema.parse(status) },
			NOW + 3_600_000,
		);
		expect(late.state).toBe("expired");
		expect(vaultChipLabel(late, ITEM)).toBe("Staging has expired");
	});
	it.each(["no_access", "frozen", "paused", "not_found"])(
		"discloses nothing for %s even if the server sent it",
		(state) => {
			expect(
				view({ state, name: "Leak", kind: "login", expires_at: null }),
			).toMatchObject({ state, name: null, kind: null, expiresAt: undefined });
		},
	);
	it("maps refusal codes, and calls anything else unreadable rather than gone", () => {
		const of = (errorCode: string | null) =>
			vaultChipView(REF, { errorCode }).state;
		expect(of("vault_no_access")).toBe("no_access");
		expect(of("vault_frozen")).toBe("frozen");
		expect(of("team_trial_ended")).toBe("paused");
		expect(of("conversation_vaults_disabled")).toBe("conversation_disabled");
		expect(of("vault_not_found")).toBe("not_found");
		expect(of(null)).toBe("unreadable");
		expect(of("vault_unavailable")).toBe("unreadable");
	});
	it("does not call a frozen or canceled card available", () => {
		const card = (card_status: string) =>
			view({
				state: "available",
				name: "Travel",
				kind: "payment_card",
				payment_card: { card_status, last4: "4242" },
			});
		expect(card("active").state).toBe("available");
		expect(card("frozen").state).toBe("card_frozen");
		expect(card("canceled").state).toBe("card_canceled");
		expect(card("active").href).toContain("/dashboard/vault-cards/");
	});
	it("tells unnamed items apart by the end of their id", () => {
		const unnamed = view({ state: "available", name: null, kind: "token" });
		expect(vaultChipLabel(unnamed, ITEM)).toBe("Vault credential");
		expect(vaultChipLabel(unnamed, ITEM, true)).toBe(
			"Vault credential · vit_…0001",
		);
	});
	it("states an expiry only when it knows one", () => {
		const at = (ms: number) => new Date(NOW + ms).toISOString();
		expect(vaultExpiryLabel(null, NOW)).toBe("Does not expire");
		expect(vaultExpiryLabel(at(30_000), NOW)).toBe("Expires in under a minute");
		expect(vaultExpiryLabel(at(3 * 86_400_000), NOW)).toBe("Expires in 3 days");
		expect(vaultExpiryLabel(undefined, NOW)).toBeNull();
		expect(vaultExpiryLabel(at(-1), NOW)).toBeNull();
		expect(
			view({ state: "available", kind: "login", expires_at: "soon" }).expiresAt,
		).toBeUndefined();
	});
});

describe("scope", () => {
	const row = conversation({ id: "bcv_1", kind: "channel" });
	it("is internal only for a loaded conversation of one organization", () => {
		expect(vaultScope(row, row.tenant_id)).toBe("internal");
		expect(vaultScope(undefined, TENANT)).toBe("unknown");
		expect(vaultScope({ ...row, external: true }, row.tenant_id)).toBe(
			"external",
		);
	});
	it("treats another organization on the row as external without the flag", () => {
		const other = { tenant_id: OTHER_TENANT };
		expect(
			vaultScope(
				{
					...row,
					connected_tenants: [
						{ ...other, tenant_name: "Other", role: "guest", status: "active" },
					],
				},
				row.tenant_id,
			),
		).toBe("external");
		expect(
			vaultScope(
				{
					...row,
					members: row.members.map((member) => ({ ...member, ...other })),
				},
				row.tenant_id,
			),
		).toBe("external");
	});
});

describe("the status read", () => {
	const clientFor = (answer: () => Response) => {
		const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) =>
			answer(),
		);
		return {
			fetchImpl,
			client: createHubClient({
				accessToken: async () => "token-a",
				fetchImpl: fetchImpl as unknown as typeof fetch,
			}),
		};
	};
	it("reads the un-enveloped answer from the metadata route and strips secrets", async () => {
		const { client, fetchImpl } = clientFor(() =>
			Response.json({
				state: "available",
				name: "Staging",
				kind: "login",
				expires_at: null,
				value: "hunter2",
				username: "root",
			}),
		);
		expect(await client.vaultItemStatus(VAULT, ITEM)).toEqual({
			state: "available",
			name: "Staging",
			kind: "login",
			expires_at: null,
		});
		expect(fetchImpl).toHaveBeenCalledTimes(1);
		const [url, init] = fetchImpl.mock.calls[0] ?? [];
		expect(new URL(String(url)).pathname).toBe(
			`/v1/vaults/${VAULT}/items/${ITEM}/status`,
		);
		expect(init?.method).toBe("GET");
	});
	it("sends nothing for a malformed id", async () => {
		const { client, fetchImpl } = clientFor(() => Response.json({}));
		await expect(
			client.vaultItemStatus(VAULT, "vit_../../reveal"),
		).rejects.toMatchObject({ kind: "malformed" });
		expect(fetchImpl).not.toHaveBeenCalled();
	});
	it("keeps the server's refusal code and does not retry it", async () => {
		const { client, fetchImpl } = clientFor(() =>
			Response.json(
				{ error: "Not available.", code: "vault_frozen" },
				{ status: 409 },
			),
		);
		await expect(client.vaultItemStatus(VAULT, ITEM)).rejects.toMatchObject({
			code: "vault_frozen",
		});
		expect(fetchImpl).toHaveBeenCalledTimes(1);
	});
});
