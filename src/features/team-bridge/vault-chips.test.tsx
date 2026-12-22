/**
 * The Vault chip and its sheet, mounted for real behind stubbed native edges
 * (icons, the modal, the system browser). Pins what the pure model cannot: when
 * a lookup is made, for whom, and what the sheet can open.
 */
import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const rec = vi.hoisted(() => ({
	os: "ios",
	presses: new Map<string, Record<string, unknown>>(),
	texts: [] as string[],
	sheetOpen: false,
	opened: [] as string[],
	browserFails: false,
	direction: {} as { dir?: "rtl" },
	/** The last `dir` each drawn text was given. */
	dirs: new Map<string, string | undefined>(),
}));
vi.mock("react-native", async () => {
	const { createElement } = await import("react");
	return {
		Platform: {
			get OS() {
				return rec.os;
			},
		},
		View: ({ children }: { children?: ReactNode }) =>
			createElement("div", null, children),
		Text: ({ children, dir }: { children?: ReactNode; dir?: string }) => {
			rec.texts.push(String(children));
			rec.dirs.set(String(children), dir);
			return createElement("span", null, children);
		},
		Pressable: (props: { testID: string; children?: ReactNode }) => {
			rec.presses.set(props.testID, props);
			return createElement("div", null, props.children);
		},
	};
});
vi.mock("lucide-react-native", () => {
	const none = () => null;
	return {
		Ban: none,
		CreditCard: none,
		FileText: none,
		KeyRound: none,
		Lock: none,
	};
});
vi.mock("expo-web-browser", () => ({
	openBrowserAsync: async (url: string) => {
		if (rec.browserFails) throw new Error("no browser");
		rec.opened.push(url);
	},
}));
vi.mock("@/ui/appearance", () => ({ useTokenColor: () => "#137742" }));
vi.mock("@/ui/layout", () => ({ TOUCH_FLOOR: 44 }));
vi.mock("@/ui/direction", () => ({ useComposedDir: () => rec.direction }));
vi.mock("@/ui/components/button", () => ({
	Button: (props: { testID: string }) => {
		rec.presses.set(props.testID, props);
		return null;
	},
}));
vi.mock("@/ui/components/sheet", () => ({
	Sheet: (props: { visible: boolean; children: ReactNode }) => {
		rec.sheetOpen = props.visible;
		return props.visible ? props.children : null;
	},
}));

const { installDomShim } = await import("@/testing/dom-shim");
const { resetLocaleSource, setLocaleSource } = await import("@/i18n/locale");
const { HubError } = await import("@/team-bridge/client");
const { CONTROL, teamBridgeVaultChipId } = await import("@/ui/a11y");
const { VAULT, vaultItemId } = await import("@/team-bridge/__tests__/fixtures");
const { VaultChips } = await import("./vault-chips");
type Props = Parameters<typeof VaultChips>[0];

const ITEM = {
	kind: "vault_item",
	vault_id: VAULT,
	item_id: vaultItemId(1),
} as const;
const CHIP = teamBridgeVaultChipId("bcm_1", ITEM.item_id);
const AVAILABLE = {
	state: "available",
	name: "Staging login",
	kind: "login",
	expires_at: null,
};

let dom: ReturnType<typeof installDomShim>;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
	rec.os = "ios";
	rec.opened.length = 0;
	rec.browserFails = false;
	rec.direction = {};
	rec.dirs.clear();
	setLocaleSource(() => "en");
	dom = installDomShim();
	root = createRoot(dom.container as Element);
});
afterEach(async () => {
	await act(async () => root.unmount());
	dom.dispose();
	resetLocaleSource();
});

const hubWith = (read: () => Promise<unknown>) => {
	const vaultItemStatus = vi.fn(read);
	return {
		hub: { vaultItemStatus } as unknown as Props["hub"],
		vaultItemStatus,
	};
};
const render = (props: Partial<Props> & Pick<Props, "hub">, key = "a") => {
	rec.presses.clear();
	rec.texts.length = 0;
	return act(async () =>
		root.render(
			createElement(VaultChips, {
				key,
				messageId: "bcm_1",
				items: [ITEM],
				scope: "internal",
				viewerId: "acct_a",
				...props,
			}),
		),
	);
};
const press = async (id: string) => {
	const onPress = rec.presses.get(id)?.onPress as () => void;
	rec.presses.clear();
	rec.texts.length = 0;
	await act(async () => onPress());
};

describe("VaultChips", () => {
	it("names the item, opens the sheet, and opens only the Console item page", async () => {
		const { hub, vaultItemStatus } = hubWith(async () => AVAILABLE);
		await render({ hub });
		expect(rec.presses.get(CHIP)).toMatchObject({
			accessibilityRole: "button",
			accessibilityLabel: "Vault credential: Staging login",
			style: { minHeight: 44, minWidth: 44 },
		});
		expect(rec.sheetOpen).toBe(false);
		await press(CHIP);
		expect(rec.sheetOpen).toBe(true);
		for (const text of [
			"Staging login",
			"Login",
			"Does not expire",
			"Available",
		])
			expect(rec.texts).toContain(text);
		// The mount read and the one re-read on opening; nothing else.
		expect(vaultItemStatus).toHaveBeenCalledTimes(2);
		await press(CONTROL.teamBridgeVaultConsole);
		expect(rec.opened).toEqual([
			`https://console.radienthq.com/dashboard/vaults/${VAULT}/items/${ITEM.item_id}`,
		]);
	});

	it.each(["external", "unknown"] as const)(
		"looks nothing up and offers nothing to press when the scope is %s",
		async (scope) => {
			const { hub, vaultItemStatus } = hubWith(async () => AVAILABLE);
			await render({ hub, scope });
			expect(vaultItemStatus).not.toHaveBeenCalled();
			expect(rec.presses.size).toBe(0);
			expect(rec.texts).toEqual([
				scope === "external"
					? "This item is no longer available"
					: "Vault credential",
			]);
		},
	);
	it("looks nothing up without a known viewer", async () => {
		const { hub, vaultItemStatus } = hubWith(async () => AVAILABLE);
		await render({ hub, viewerId: null });
		expect(vaultItemStatus).not.toHaveBeenCalled();
	});

	it("shows a failed read neutrally, never repeats it on scroll, and re-reads when opened", async () => {
		let online = false;
		const { hub, vaultItemStatus } = hubWith(async () => {
			if (online) return AVAILABLE;
			throw new HubError({ kind: "unreachable", message: "offline" });
		});
		await render({ hub });
		expect(rec.texts).toContain("Couldn't check this vault item");
		// A virtualised row leaving and returning is a remount.
		await render({ hub }, "b");
		await render({ hub }, "c");
		expect(vaultItemStatus).toHaveBeenCalledTimes(1);
		online = true;
		await press(CHIP);
		expect(vaultItemStatus).toHaveBeenCalledTimes(2);
		expect(rec.texts).toContain("Staging login");
	});

	it("drops metadata it held when the re-read says access is gone", async () => {
		let allowed = true;
		const { hub } = hubWith(async () =>
			allowed ? AVAILABLE : { state: "no_access" },
		);
		await render({ hub });
		allowed = false;
		await press(CHIP);
		rec.texts.length = 0;
		await render({ hub });
		expect(rec.texts).toContain("You don't have access to this item");
		expect(rec.texts).not.toContain("Staging login");
	});

	it("does not say the generic name twice for an item without one", async () => {
		const { hub } = hubWith(async () => ({ ...AVAILABLE, name: null }));
		await render({ hub });
		expect(rec.presses.get(CHIP)).toMatchObject({
			accessibilityLabel: "Vault credential",
		});
	});

	it("starts a different viewer with nothing", async () => {
		const answers = [AVAILABLE, { state: "no_access" }];
		const { hub, vaultItemStatus } = hubWith(async () => answers.shift());
		await render({ hub });
		await render({ hub, viewerId: "acct_b" });
		expect(vaultItemStatus).toHaveBeenCalledTimes(2);
		expect(rec.texts).not.toContain("Staging login");
	});

	it.each([
		["paused", "ios", false],
		["paused", "android", false],
		["paused", "web", true],
		["frozen", "ios", false],
		["frozen", "android", false],
		["frozen", "web", true],
	] as const)(
		"offers no Console link to a plan page in the store builds: %s on %s",
		async (state, os, linked) => {
			rec.os = os;
			const { hub } = hubWith(async () => ({ state }));
			await render({ hub });
			await press(CHIP);
			expect(rec.sheetOpen).toBe(true);
			expect(rec.presses.has(CONTROL.teamBridgeVaultConsole)).toBe(linked);
		},
	);

	it("lays catalogue text out with the page, and a person's own item name by itself", async () => {
		rec.direction = { dir: "rtl" };
		rec.browserFails = true;
		const named = hubWith(async () => AVAILABLE);
		await render({ hub: named.hub });
		expect(rec.dirs.get("Staging login")).toBeUndefined();
		await press(CHIP);
		await press(CONTROL.teamBridgeVaultConsole);
		expect(rec.dirs.get("Could not open the Radient Console.")).toBe("rtl");

		const unnamed = hubWith(async () => ({ ...AVAILABLE, name: null }));
		await render({ hub: unnamed.hub }, "unnamed");
		expect(rec.dirs.get("Vault credential")).toBe("rtl");
		rec.dirs.clear();
		await render({ hub: unnamed.hub, scope: "unknown" }, "loading");
		expect(rec.dirs.get("Vault credential")).toBe("rtl");
	});

	it("says so when the browser cannot open", async () => {
		rec.browserFails = true;
		const { hub } = hubWith(async () => AVAILABLE);
		await render({ hub });
		await press(CHIP);
		await press(CONTROL.teamBridgeVaultConsole);
		expect(rec.texts).toContain("Could not open the Radient Console.");
	});
});
