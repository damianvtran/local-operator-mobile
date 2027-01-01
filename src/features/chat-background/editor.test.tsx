import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { installDomShim } from "@/testing/dom-shim";
import { themeEntry } from "@/ui/tokens.gen";
import Editor from "./editor";

// Press the real editor handlers and persist through the real preferences
// adapter. The fixture replaces the native host and file backend only.
type Control = {
	testID: string;
	disabled: boolean;
	"aria-checked"?: boolean;
	"aria-valuenow"?: number;
	"aria-valuetext"?: string;
	onPress: () => void;
	onChangeText: (s: string) => void;
	onChange: (s: string) => void;
	children?: ReactNode;
};
const host = vi.hoisted(() => {
	const fields = new Map<string, Control>();
	const record = (p: Control) => {
		fields.set(p.testID, p);
		return p.children ?? null;
	};
	return {
		fields,
		record,
		save: vi.fn(async (_key: string, _value: string) => {}),
	};
});
vi.mock("@/state/preferences", () => ({
	preferenceStore: { get: async () => null, set: host.save },
	subscribeAppActive: () => () => {},
}));
vi.mock("@/ui/appearance", () => ({
	useTheme: () => ({ active: themeEntry("matrix", "dark") }),
}));
vi.mock("@/ui/layout", () => ({ TOUCH_FLOOR: 48 }));
vi.mock("react-native", () => ({
	Platform: { OS: "android" },
	View: ({ children }: { children: ReactNode }) => children,
	Pressable: host.record,
	Text: (props: Control) => {
		if (props["aria-valuenow"] !== undefined)
			host.fields.set("background-percent", props);
		return null;
	},
}));
vi.mock("lucide-react-native", () => ({ Check: () => null }));
vi.mock("./background", () => ({ Surface: () => null }));
vi.mock("@/ui/components/sheet", () => ({
	Sheet: ({ children, footer }: { children: ReactNode; footer: ReactNode }) => (
		<>
			{children}
			{footer}
		</>
	),
}));
vi.mock("@/ui/components/input", () => ({ Input: host.record }));
vi.mock("@/ui/components/segmented", () => ({ Segmented: host.record }));
vi.mock("@/ui/components/button", () => ({ Button: host.record }));
vi.mock("@/ui/components/icon-button", () => ({ IconButton: host.record }));
it("edits independently, refuses malformed JSON and retries a failed write without losing the selection", async () => {
	const dom = installDomShim();
	const root = createRoot(dom.container as Element);
	const field = (name: string) => {
		const p = host.fields.get(`background-${name}`);
		if (!p) throw Error(name);
		return p;
	};
	const press = (name: string) => act(async () => field(name).onPress());
	try {
		await act(async () => root.render(<Editor onClose={() => {}} />));
		await act(async () => field("target").onChange("chat"));
		await press("custom");
		expect(field("custom")["aria-checked"]).toBe(true);
		expect(field("theme")["aria-checked"]).toBe(false);
		await act(async () =>
			field("schema").onChangeText('{"type":"stars","script":"x"}'),
		);
		expect(field("apply").disabled).toBe(true);
		expect(host.save).not.toHaveBeenCalled();
		await act(async () =>
			field("schema").onChangeText('{"type":"stars","speed":0}'),
		);
		await press("more");
		expect(field("percent")).toMatchObject({
			"aria-valuenow": 17,
			"aria-valuetext": "17%",
		});
		host.save.mockRejectedValueOnce(new Error("disk"));
		await press("apply");
		expect(field("apply").disabled).toBe(false);
		const expected = {
			source: "custom",
			effect: { type: "stars", speed: 0 },
			opacity: 17,
		};
		expect(JSON.parse(host.save.mock.calls[0]?.[1] ?? "{}")).toEqual({
			chat: expected,
		});
		await press("both");
		expect(field("both")["aria-checked"]).toBe(true);
		await press("apply");
		expect(JSON.parse(host.save.mock.calls[1]?.[1] ?? "{}")).toEqual({
			chat: expected,
			newChat: expected,
		});
	} finally {
		await act(async () => root.unmount());
		dom.dispose();
	}
});
