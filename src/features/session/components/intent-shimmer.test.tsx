import type React from "react";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type DomShim, installDomShim } from "@/testing/dom-shim";
import { THEMES } from "@/ui/tokens.gen";

const mockState = vi.hoisted(() => ({
	reduceMotion: false,
	isDark: true,
	isRtl: false,
}));

vi.mock("lucide-react-native", async () => {
	const React = await import("react");
	return {
		ChevronRight: (props: Record<string, unknown>) =>
			React.createElement("span", {
				"data-icon": "chevron-right",
				"data-size": String(props.size ?? ""),
			}),
	};
});

vi.mock("@/features/session/components/transcript-image", async () => {
	const React = await import("react");
	return {
		TranscriptImage: (props: {
			entryId: string;
			index: number;
			compact?: boolean;
			testID: string;
		}) =>
			React.createElement("div", {
				"data-testid": props.testID,
				"data-compact": props.compact ? "true" : "false",
				"data-image": `${props.entryId}:${props.index}`,
			}),
	};
});

vi.mock("react-native", async () => {
	const React = await import("react");
	const makeEl =
		(tag: string) =>
		({
			children,
			style,
			testID,
			accessibilityLabel,
			accessibilityState,
			accessibilityRole: _role,
			numberOfLines: _lines,
			ellipsizeMode: _ellipsize,
			pointerEvents: _pe,
			horizontal: _horiz,
			directionalLockEnabled: _dirLock,
			showsHorizontalScrollIndicator: _showInd,
			contentContainerClassName: _cccn,
			onPress,
			onPressIn,
			onPressOut,
			onHoverIn,
			onHoverOut,
			...rest
		}: Record<string, unknown>) =>
			React.createElement(
				tag,
				{
					"data-testid": testID,
					"aria-label": accessibilityLabel,
					"aria-expanded": (
						accessibilityState as { expanded?: boolean } | undefined
					)?.expanded,
					onClick: onPress,
					onMouseDown: onPressIn,
					onMouseUp: onPressOut,
					onMouseEnter: onHoverIn,
					onMouseLeave: onHoverOut,
					style: Array.isArray(style)
						? Object.assign({}, ...style.filter(Boolean))
						: style,
					...rest,
				},
				children as React.ReactNode,
			);
	return {
		Platform: { OS: "web" },
		View: makeEl("div"),
		ScrollView: makeEl("div"),
		Text: makeEl("span"),
		Pressable: makeEl("button"),
		StyleSheet: {
			create: (v: unknown) => v,
			flatten: (v: unknown) => v,
			absoluteFill: {
				position: "absolute",
				top: 0,
				right: 0,
				bottom: 0,
				left: 0,
			},
		},
		Animated: {
			View: makeEl("div"),
			Text: makeEl("span"),
			Value: class MockValue {
				v: number;
				constructor(n: number) {
					this.v = n;
				}
				setValue(n: number) {
					this.v = n;
				}
				interpolate() {
					return `${this.v}deg`;
				}
			},
			timing: (_val: unknown, _cfg: unknown) => ({
				start: () => {},
				stop: () => {},
			}),
			loop: () => ({ start: () => {}, stop: () => {} }),
			sequence: () => ({ start: () => {}, stop: () => {} }),
			multiply: () => 1,
		},
		Easing: {
			sin: (t: number) => t,
			cubic: (t: number) => t,
			inOut: (fn: (t: number) => number) => fn,
			out: (fn: (t: number) => number) => fn,
		},
	};
});

vi.mock("@/ui/appearance", () => ({
	useReducedMotion: () => mockState.reduceMotion,
	useTokenColor: () => (mockState.isDark ? "#8e949e" : "#6b7280"),
	useTheme: () => ({
		isDark: mockState.isDark,
		active: {
			colors: mockState.isDark
				? { ink: "#e8eaed", "ink-dim": "#8e949e" }
				: { ink: "#111827", "ink-dim": "#6b7280" },
		},
	}),
}));

vi.mock("@/ui/direction", () => ({
	useComposedDir: () => (mockState.isRtl ? { dir: "rtl" as const } : {}),
	useIsRTL: () => mockState.isRtl,
}));

const {
	computeShimmerPhaseDelay,
	EXIT_FADE_MS,
	IntentShimmer,
	PROCESS_TITLE_MINIMUM_MS,
	SHIMMER_PERIOD_MS,
	shimmerBaseColor,
	shimmerPeakColor,
	THINKING_GAP_GRACE_MS,
} = await import("@/features/session/components/intent-shimmer");
const { TurnBar } = await import("@/features/session/components/turn-bar");

type NodeLike = {
	nodeType?: number;
	nodeValue?: unknown;
	textContent?: unknown;
	childNodes?: NodeLike[];
	getAttribute?: (name: string) => string | null;
	tagName?: string;
};

const textOf = (node: NodeLike | null | undefined): string => {
	if (!node) return "";
	if (node.nodeType === 3) return String(node.nodeValue ?? "");
	const kids = node.childNodes ?? [];
	if (kids.length === 0 && typeof node.textContent === "string") {
		return node.textContent;
	}
	return kids.map(textOf).join("");
};

const findAll = (
	node: NodeLike | null | undefined,
	pred: (n: NodeLike) => boolean,
): NodeLike[] => {
	if (!node) return [];
	const out: NodeLike[] = pred(node) ? [node] : [];
	for (const child of node.childNodes ?? []) out.push(...findAll(child, pred));
	return out;
};

let dom: DomShim | null = null;
let root: ReturnType<typeof createRoot> | null = null;

beforeEach(() => {
	vi.useFakeTimers();
	mockState.reduceMotion = false;
	mockState.isDark = true;
	mockState.isRtl = false;
	dom = installDomShim();
	// Augment the lightweight DOM shim with CSS custom property + attribute tracking
	// so React 19's `style.setProperty("--lo-shimmer-*")` and `data-run` work in Node.
	const doc = globalThis.document as unknown as {
		createElement: (tag: string) => Record<string, unknown>;
		head?: Record<string, unknown>;
		getElementById?: (id: string) => unknown;
	};
	const origCreate = doc.createElement.bind(doc);
	const byId = new Map<string, unknown>();
	const enhance = (el: Record<string, unknown>, tag: string) => {
		const attrs = new Map<string, string>();
		const styleStore: Record<string, string> = {};
		el.tagName = tag.toUpperCase();
		el.style = Object.assign(styleStore, {
			setProperty: (k: string, v: string) => {
				styleStore[k] = v;
			},
			removeProperty: (k: string) => {
				delete styleStore[k];
			},
		});
		el.setAttribute = (k: string, v: string) => {
			attrs.set(k, String(v));
			if (k === "id") byId.set(String(v), el);
		};
		el.removeAttribute = (k: string) => {
			if (k === "id") byId.delete(attrs.get("id") ?? "");
			attrs.delete(k);
		};
		el.getAttribute = (k: string) => attrs.get(k) ?? null;
		Object.defineProperty(el, "id", {
			get: () => attrs.get("id") ?? "",
			set: (v: string) => {
				attrs.set("id", String(v));
				byId.set(String(v), el);
			},
			configurable: true,
		});
		return el;
	};
	doc.createElement = (tag: string) => enhance(origCreate(tag), tag);
	doc.head = doc.createElement("head");
	doc.getElementById = (id: string) => byId.get(id) ?? null;
	root = createRoot(dom.container as Element);
});

afterEach(async () => {
	await act(async () => root?.unmount());
	root = null;
	dom?.dispose();
	dom = null;
	vi.useRealTimers();
});

describe("IntentShimmer: high-contrast colors, monotonic phase, dwell/grace/exit", () => {
	it("computes high-contrast dark & light shimmer base and peak colors", () => {
		expect(shimmerBaseColor("#8e949e", true)).toBe("rgba(142, 148, 158, 0.85)");
		expect(shimmerBaseColor("#6b7280", false)).toBe("rgb(107, 114, 128)");
		// Dark boosts toward white; light deepens toward black.
		expect(shimmerPeakColor("#c8ccd0", true)).toBe("rgb(228, 230, 232)");
		expect(shimmerPeakColor("#202428", false)).toBe("rgb(18, 20, 22)");
	});

	it("clears WCAG AA (>= 4.5:1) for shimmerBaseColor across all 59 palettes on canvas and row-hover (D1)", () => {
		const parseHex = (hex: string): [number, number, number] => [
			Number.parseInt(hex.slice(1, 3), 16),
			Number.parseInt(hex.slice(3, 5), 16),
			Number.parseInt(hex.slice(5, 7), 16),
		];
		const parseCssColor = (
			css: string,
		): { rgb: [number, number, number]; alpha: number } => {
			const nums = css.match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0, 1];
			return {
				rgb: [nums[0] ?? 0, nums[1] ?? 0, nums[2] ?? 0],
				alpha: nums[3] ?? 1,
			};
		};
		const compositeRgb = (
			fg: [number, number, number],
			alpha: number,
			bg: [number, number, number],
		): [number, number, number] => [
			Math.round(fg[0] * alpha + bg[0] * (1 - alpha)),
			Math.round(fg[1] * alpha + bg[1] * (1 - alpha)),
			Math.round(fg[2] * alpha + bg[2] * (1 - alpha)),
		];
		const lum = (rgb: [number, number, number]): number => {
			const [r, g, b] = rgb.map((v) => {
				const c = v / 255;
				return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
			});
			return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
		};
		const contrast = (
			a: [number, number, number],
			b: [number, number, number],
		): number => {
			const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
			return Math.round((((hi ?? 0) + 0.05) / ((lo ?? 0) + 0.05)) * 100) / 100;
		};

		expect(THEMES.length).toBeGreaterThanOrEqual(59);
		const failures: string[] = [];
		for (const theme of THEMES) {
			const isDark = theme.mode === "dark";
			const parsed = parseCssColor(
				shimmerBaseColor(theme.colors["ink-dim"], isDark),
			);
			for (const surface of ["canvas", "row-hover"] as const) {
				const bg = parseHex(theme.colors[surface]);
				const fg = compositeRgb(parsed.rgb, parsed.alpha, bg);
				const cr = contrast(fg, bg);
				if (cr < 4.5) {
					failures.push(`${theme.id} on ${surface}: ${cr}:1`);
				}
			}
		}
		expect(failures).toEqual([]);
	});

	it("anchors monotonic negative phase delay within [0, SHIMMER_PERIOD_MS)", () => {
		expect(computeShimmerPhaseDelay(0)).toBe("0ms");
		expect(computeShimmerPhaseDelay(450)).toBe("-450ms");
		expect(computeShimmerPhaseDelay(SHIMMER_PERIOD_MS + 300)).toBe("-300ms");
	});

	it("dwells rapid active intent swaps for 150ms so bursts do not strobe", async () => {
		const render = async (
			text: string,
			active: boolean,
			thinkingGap = false,
		) => {
			await act(async () => {
				root?.render(
					createElement(IntentShimmer, { text, active, thinkingGap }),
				);
			});
		};

		await render("Reading config", true);
		expect(textOf(dom?.container as NodeLike)).toBe("Reading config");

		// Rapid swap within 150ms holds prior title.
		await act(async () => {
			vi.advanceTimersByTime(50);
		});
		await render("Searching tests", true);
		expect(textOf(dom?.container as NodeLike)).toBe("Reading config");

		// After the remaining dwell elapses, updates cleanly.
		await act(async () => {
			vi.advanceTimersByTime(PROCESS_TITLE_MINIMUM_MS);
		});
		expect(textOf(dom?.container as NodeLike)).toBe("Searching tests");
	});

	it("holds the previous intent across a 400ms thinking gap before swapping to Thinking", async () => {
		const render = async (
			text: string,
			active: boolean,
			thinkingGap = false,
		) => {
			await act(async () => {
				root?.render(
					createElement(IntentShimmer, { text, active, thinkingGap }),
				);
			});
		};

		await render("Reading config", true, false);
		await act(async () => {
			vi.advanceTimersByTime(250);
		});
		await render("Thinking", true, true);
		// Still holding prior intent before 400ms grace completes.
		await act(async () => {
			vi.advanceTimersByTime(THINKING_GAP_GRACE_MS - 50);
		});
		expect(textOf(dom?.container as NodeLike)).toBe("Reading config");

		// Crosses 400ms grace -> updates to Thinking.
		await act(async () => {
			vi.advanceTimersByTime(100);
		});
		expect(textOf(dom?.container as NodeLike)).toBe("Thinking");
	});

	it("bypasses dwell immediately on settle and clears wave animation after 200ms exit cross-fade", async () => {
		const render = async (text: string, active: boolean) => {
			await act(async () => {
				root?.render(createElement(IntentShimmer, { text, active }));
			});
		};

		await render("Running tests", true);
		expect(
			findAll(
				dom?.container as NodeLike,
				(n) => n.getAttribute?.("data-run") === "true",
			),
		).toHaveLength(1);

		// Settle immediately switches text to past tense without flashing `-ing`.
		await render("Worked for 12s", false);
		expect(textOf(dom?.container as NodeLike)).toBe("Worked for 12s");
		// Wave stays alive during 200ms exit fade...
		expect(
			findAll(
				dom?.container as NodeLike,
				(n) => n.getAttribute?.("data-run") === "true",
			),
		).toHaveLength(1);
		// ...then unmounts completely for zero idle animation cost.
		await act(async () => {
			vi.advanceTimersByTime(EXIT_FADE_MS + 10);
		});
		expect(
			findAll(
				dom?.container as NodeLike,
				(n) => n.getAttribute?.("data-run") === "true",
			),
		).toHaveLength(0);
	});

	it("renders static legible text with zero shimmer wave under reduced motion", async () => {
		mockState.reduceMotion = true;
		await act(async () => {
			root?.render(
				createElement(IntentShimmer, { text: "Checking logs", active: true }),
			);
		});
		expect(textOf(dom?.container as NodeLike)).toBe("Checking logs");
		expect(
			findAll(
				dom?.container as NodeLike,
				(n) => n.getAttribute?.("data-run") === "true",
			),
		).toHaveLength(0);
	});
});

describe("TurnBar: live >= 10s elapsed timer & glyph-free collapsed surface", () => {
	it("stays hidden below 10s, reveals at 10s, ticks at 1Hz, and clears immediately on settle", async () => {
		const startMs = Date.now();
		const renderBar = async (segmentActive: boolean, turnActive: boolean) => {
			await act(async () => {
				root?.render(
					createElement(TurnBar, {
						turnKey: "u1",
						headline: "Check build",
						open: false,
						onToggle: () => {},
						segmentActive,
						turnActive,
						activeStartedAtMs: startMs,
						facts: {
							steps: 3,
							durationS: 12,
							failed: 2,
							intents: ["Running test suite"],
							activeTool: segmentActive
								? { intent: "Running test suite" }
								: null,
						},
					}),
				);
			});
		};

		await renderBar(true, true);
		const initial = textOf(dom?.container as NodeLike);
		expect(initial).toContain("Running test suite");
		// Zero status glyphs and zero failure tally on collapsed bar.
		expect(initial).not.toMatch(/[✓✗⟳]/);
		expect(initial).not.toContain("2");
		// Hidden below 10s.
		await act(async () => {
			vi.advanceTimersByTime(9000);
		});
		expect(textOf(dom?.container as NodeLike)).not.toContain("9s");

		// Appears cleanly at 10s and ticks at 1Hz.
		await act(async () => {
			vi.advanceTimersByTime(1000);
		});
		expect(textOf(dom?.container as NodeLike)).toContain("10s");
		await act(async () => {
			vi.advanceTimersByTime(59_000);
		});
		expect(textOf(dom?.container as NodeLike)).toContain("1m 9s");

		// Settling switches to past tense and hides live timer cleanly.
		await renderBar(false, false);
		const settled = textOf(dom?.container as NodeLike);
		expect(settled).toBe("Worked for 12s");
		expect(settled).not.toContain("1m 9s");
		expect(settled).not.toContain("Running test suite");
	});

	it("shows elapsed immediately when rejoining an active segment past 10s", async () => {
		const already14sAgo = Date.now() - 14_000;
		await act(async () => {
			root?.render(
				createElement(TurnBar, {
					turnKey: "u1",
					headline: "Deploy",
					open: false,
					onToggle: () => {},
					segmentActive: true,
					turnActive: true,
					activeStartedAtMs: already14sAgo,
					facts: {
						steps: 2,
						durationS: 14,
						intents: ["Building bundle"],
						activeTool: { intent: "Building bundle" },
					},
				}),
			);
		});
		expect(textOf(dom?.container as NodeLike)).toContain("Building bundle");
		expect(textOf(dom?.container as NodeLike)).toContain("14s");
	});

	it("renders compact read-image thumbnail previews while collapsed and hides them when expanded", async () => {
		const loadImage = async () => "blob:thumb";
		const facts = {
			steps: 2,
			durationS: 3,
			images: [
				{ entryId: "t1", index: 0, mimeType: "image/png" },
				{ entryId: "t2", index: 1, mimeType: "image/jpeg" },
			],
		};

		// Collapsed: compact thumbnail collage strip mounts below the bar.
		await act(async () => {
			root?.render(
				createElement(TurnBar, {
					turnKey: "u1",
					headline: "Inspect screenshots",
					open: false,
					onToggle: () => {},
					loadImage,
					facts,
				}),
			);
		});
		const thumbsCollapsed = findAll(
			dom?.container as NodeLike,
			(n) => n.getAttribute?.("data-compact") === "true",
		);
		expect(thumbsCollapsed.map((n) => n.getAttribute?.("data-image"))).toEqual([
			"t1:0",
			"t2:1",
		]);

		// Expanded: collapsed thumbnail strip unmounts so full images render under expanded Read calls.
		await act(async () => {
			root?.render(
				createElement(TurnBar, {
					turnKey: "u1",
					headline: "Inspect screenshots",
					open: true,
					onToggle: () => {},
					loadImage,
					facts,
				}),
			);
		});
		const thumbsExpanded = findAll(
			dom?.container as NodeLike,
			(n) => n.getAttribute?.("data-compact") === "true",
		);
		expect(thumbsExpanded).toHaveLength(0);
	});

	it("keeps dir=auto on model-authored intents in RTL and applies kit focus-visible classes (D4, D5)", async () => {
		mockState.isRtl = true;

		// Active model-authored intent in RTL: must use dir="auto", NOT forced dir="rtl".
		await act(async () => {
			root?.render(
				createElement(TurnBar, {
					turnKey: "u1",
					headline: "Audit",
					open: false,
					onToggle: () => {},
					segmentActive: true,
					turnActive: true,
					facts: {
						steps: 1,
						durationS: 0,
						intents: ["Verifying contrast across all 59 palettes"],
						activeTool: {
							intent: "Verifying contrast across all 59 palettes",
						},
					},
				}),
			);
		});
		const activeButton = findAll(
			dom?.container as NodeLike,
			(n) => n.getAttribute?.("data-testid") === "turn-bar-u1",
		)[0];
		const buttonClass = activeButton?.getAttribute?.("class") ?? "";
		expect(buttonClass).toContain("web:focus-visible:outline-accent");
		expect(buttonClass).toContain("web:focus-visible:outline-2");

		const activeShimmer = findAll(
			dom?.container as NodeLike,
			(n) =>
				(n.getAttribute?.("class") ?? "").includes("lo-intent-shimmer") &&
				n.getAttribute?.("data-active") === "true",
		)[0];
		expect(activeShimmer?.getAttribute?.("dir")).toBe("auto");

		// Settled localized summary in RTL: applies composedDir (`dir="rtl"`).
		await act(async () => {
			root?.render(
				createElement(TurnBar, {
					turnKey: "u2",
					headline: "Audit",
					open: false,
					onToggle: () => {},
					segmentActive: false,
					turnActive: false,
					facts: { steps: 2, durationS: 12 },
				}),
			);
		});
		const settledDirNodes = findAll(
			dom?.container as NodeLike,
			(n) => n.getAttribute?.("dir") === "rtl",
		);
		expect(settledDirNodes.length).toBeGreaterThan(0);
	});
});
