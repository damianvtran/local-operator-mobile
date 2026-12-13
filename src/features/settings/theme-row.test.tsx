import { Children, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { activeDirection, resetLocaleSource, setLocaleSource, t } from "@/i18n";
import { CONTROL } from "@/ui/a11y";
import { themeEntry } from "@/ui/tokens.gen";
import { ThemeRow } from "./theme-row";

const push = vi.fn();
let active = themeEntry(null, "light");
vi.mock("expo-router", () => ({ useRouter: () => ({ push }) }));
vi.mock("@/ui/appearance", () => ({
	useTheme: () => ({ active }),
	useTokenColor: () => active.colors["ink-dim"],
}));
vi.mock("@/ui/direction", () => ({
	useIsRTL: () => activeDirection() === "rtl",
}));
vi.mock("lucide-react-native", () => ({
	ChevronLeft: () => <span data-chevron="backward" />,
	ChevronRight: () => <span data-chevron="forward" />,
}));

afterEach(() => {
	resetLocaleSource();
	push.mockClear();
});

// Node has no Yoga layout. Check the flex items themselves: even the broken
// one-letter column had the right visible strings and accessible name.
type Box = ReactElement<{
	className: string;
	children: ReactNode;
	numberOfLines?: number;
}>;
const children = (box: Box) => Children.toArray(box.props.children) as Box[];

it("wraps the whole value before squeezing the title and lets long names reflow", () => {
	const row = ThemeRow();
	expect(row.props.className.split(" ")).toContain("flex-wrap");
	const items = children(row);
	expect(items).toHaveLength(2);
	const [title, value] = items;
	expect(title?.props.children).toBe(t("mobile.settings.theme.title"));
	for (const item of items) {
		expect(item.props.className.split(" ")).not.toContain("flex-1");
		expect(item.props.numberOfLines).toBeUndefined();
	}
	expect(value?.props.className.split(" ")).toContain("flex-row");
	const group = children(value as Box);
	expect(group).toHaveLength(3);
	const [swatch, name, chevron] = group;
	expect(swatch?.props).toMatchObject({
		style: { backgroundColor: active.colors.canvas },
		children: { props: { style: { backgroundColor: active.colors.accent } } },
	});
	expect(name?.props.children).toBe(active.name);
	expect(name?.props.className.split(" ")).toContain("shrink");
	expect(name?.props.numberOfLines).toBeUndefined();
	expect(chevron?.props.className.split(" ")).toContain("shrink-0");
});

it.each([
	["en", "light", "forward"],
	["vi", "dark", "forward"],
	["ur", "light", "backward"],
] as const)(
	"keeps one full-row theme button in %s",
	(locale, mode, direction) => {
		setLocaleSource(() => locale);
		active = themeEntry(null, mode);
		const row = ThemeRow();
		const html = renderToStaticMarkup(row);
		expect(html.match(/role="button"/g)).toHaveLength(1);
		expect(html).toContain(`data-testid="${CONTROL.settingsThemeRow}"`);
		expect(html).toContain(
			`aria-label="${t("mobile.settings.theme.row_label", { name: active.name })}"`,
		);
		expect(html).toContain(`>${t("mobile.settings.theme.title")}<`);
		expect(html).toContain(`>${active.name}<`);
		expect(html).toContain(`data-chevron="${direction}"`);
		expect(row.props.style.minHeight).toBeGreaterThanOrEqual(44);
		row.props.onPress();
		expect(push).toHaveBeenCalledExactlyOnceWith("/theme");
	},
);
