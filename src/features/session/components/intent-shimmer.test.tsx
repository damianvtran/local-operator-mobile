import type React from "react";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type DomShim, installDomShim } from "@/testing/dom-shim";

const mockState = vi.hoisted(() => ({
	reduceMotion: false,
	isDark: true,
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
	useComposedDir: () => ({}),
	useIsRTL: () => false,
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
		expect(shimmerBaseColor("#8e949e", true)).toBe("rgba(142, 148, 158, 0.5)");
		expect(shimmerBaseColor("#6b7280", false)).toBe(
			"rgba(107, 114, 128, 0.46)",
		);
		// Dark boosts toward white; light deepens toward black.
		expect(shimmerPeakColor("#c8ccd0", true)).toBe("rgb(228, 230, 232)");
		expect(shimmerPeakColor("#202428", false)).toBe("rgb(18, 20, 22)");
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
});
