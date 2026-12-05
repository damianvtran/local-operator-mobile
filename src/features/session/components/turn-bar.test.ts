import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

/* `TurnBar`'s inline trailing chevron comes from `lucide-react-native` and its
 * collapsed read-image strip uses `TranscriptImage` (`expo-image`); stub both
 * native modules for SSR markup checks in Node. */
vi.mock("lucide-react-native", () => ({
	ChevronRight: () => null,
}));
vi.mock("@/features/session/components/transcript-image", () => ({
	TranscriptImage: () => null,
}));
vi.mock("@/ui/appearance", () => ({
	useReducedMotion: () => false,
	useTokenColor: () => "#8e949e",
	useTheme: () => ({
		isDark: true,
		active: { colors: { ink: "#e8eaed", "ink-dim": "#8e949e" } },
	}),
}));

/**
 * Pins the unified single-tier tool-group bar's geometry and glyph-free
 * contract at the SOURCE (U-42 on-scale spacing, full-row touch/hover target,
 * zero leading status glyphs or failure tallies on collapsed headers, inline
 * trailing chevron, and proportional tabular-nums timer).
 */
const source = readFileSync(new URL("./turn-bar.tsx", import.meta.url), "utf8");
const foldSource = readFileSync(
	new URL("./fold-bar.tsx", import.meta.url),
	"utf8",
);

describe("turn-bar.tsx geometry and glyph-free contract", () => {
	it("uses on-scale spacing only (U-42)", () => {
		const code = source
			.replace(/\/\*[\s\S]*?\*\//g, "")
			.replace(/\/\/.*$/gm, "");
		expect(code).not.toMatch(/\b(?:px|py|gap)-\d+\.5\b/);
	});

	it("renders full-row touch/hover target with inline trailing ChevronRight and no status glyphs or failure tallies", () => {
		const code = source
			.replace(/\/\*[\s\S]*?\*\//g, "")
			.replace(/\/\/.*$/gm, "");
		expect(code).toContain("w-full");
		expect(code).toContain("minHeight: TOUCH_FLOOR");
		expect(code).toContain("bg-row-hover");
		expect(code).toContain("ChevronRight");
		expect(code).toContain("IntentShimmer");
		expect(code).not.toContain("✓");
		expect(code).not.toContain("✗");
		expect(code).not.toContain("failedCount");
	});

	it("paints the >=10s live timer proportional with tabular digits — never mono", () => {
		expect(source).toContain("text-meta text-ink-dim tabular-nums");
		expect(source).not.toContain("font-mono");
	});

	it("delegates FoldBar to the unified TurnBar surface", () => {
		expect(foldSource).toContain("<TurnBar");
		expect(foldSource).not.toContain("LiveGlyph");
		expect(foldSource).not.toContain("failedCount}");
	});
});

/**
 * Q2-1 (PR 223 round 2): composed duration copy can begin with a Latin digit/unit,
 * so RN-web's default `dir="auto"` laid the bar's words out LTR inside an Urdu page.
 * The composed `Text` inside `IntentShimmer` must state the page's base direction.
 */
describe("TurnBar: composed summary states the page direction (Q2-1)", async () => {
	const { createElement: h } = await import("react");
	const { renderToStaticMarkup } = await import("react-dom/server");
	const { DirectionProvider } = await import("@/ui/direction");
	const { TurnBar } = await import("./turn-bar");
	const markup = (direction: "ltr" | "rtl") =>
		renderToStaticMarkup(
			h(DirectionProvider, {
				direction,
				locale: direction === "rtl" ? "ur" : "en",
				children: h(TurnBar, {
					turnKey: "u1",
					facts: { steps: 8, durationS: 9 },
					headline: "do the thing",
					open: false,
					onToggle: () => {},
				}),
			}),
		);

	it("rtl: the summary Text carries an explicit dir=rtl", () => {
		expect(markup("rtl")).toContain('dir="rtl"');
	});

	it("ltr: no dir is stated, so en/fr/hi markup is unchanged", () => {
		expect(markup("ltr")).not.toContain('dir="rtl"');
	});
});

/**
 * `LiveTurnBar` is the startup transcript's bar for a turn with no row of its own
 * yet. It must be the SAME bar as the real one (shimmering label, live clock,
 * geometry) so the hand-over moves nothing — and must not offer a disclosure
 * there is nothing behind.
 */
describe("LiveTurnBar: the same bar, with nothing to open", async () => {
	const { createElement: h } = await import("react");
	const { renderToStaticMarkup } = await import("react-dom/server");
	const { LiveTurnBar, TurnBar } = await import("./turn-bar");

	it("renders the catalogued Thinking label, shimmering, as a progressbar and no button", () => {
		const markup = renderToStaticMarkup(h(LiveTurnBar, { testID: "live" }));
		expect(markup).toContain('data-testid="live"');
		expect(markup).toContain("Thinking");
		expect(markup).toContain('data-active="true"');
		expect(markup).toContain('role="progressbar"');
		expect(markup).not.toContain('role="button"');
		expect(markup).not.toContain("aria-expanded");
	});

	it("takes the optimistic label override and shares the real bar's geometry", () => {
		const live = renderToStaticMarkup(
			h(LiveTurnBar, { label: "Starting with Lopdev…" }),
		);
		expect(live).toContain("Starting with Lopdev…");
		const real = renderToStaticMarkup(
			h(TurnBar, {
				turnKey: "u1",
				facts: { steps: 1, durationS: 0 },
				headline: "",
				open: false,
				onToggle: () => {},
				segmentActive: true,
			}),
		);
		// Same box (one shared class constant) and the same 44/48 pt floor, so the
		// hand-over to the real bar moves nothing; only the chevron wrapper differs.
		expect(source).toContain("className={BAR_SURFACE}");
		expect(source).toContain("BAR_SURFACE,");
		for (const markup of [live, real])
			expect(markup).toContain("min-height:48px");
		expect(live).not.toContain("transform:rotate");
		expect(real).toContain("transform:rotate");
		expect(real).toContain('role="button"');
	});
});
