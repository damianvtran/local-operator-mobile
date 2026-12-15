/**
 * Mounted `ListRow` regression tests for Needs-you row markers (`D2`, `D4`):
 *
 *  - `D2`: resting `error`, `ask`, and `urgent` rows must NOT paint a spurious
 *    trailing green `<UnreadDot />` in Line 1 even when `unread` is true (only
 *    `pending` and `streaming` keep the independent trailing dot), while
 *    keeping `"new"` in `accessibilityLabel`.
 *  - `D4`: a remote row that is both `pending_queued` and `wedged` (`degraded`)
 *    keeps its warning `"question"` badge alongside `"not answering"`, matching
 *    local `askCount > 0`, while a non-wedged remote queued question does not
 *    duplicate `"question"` as plain text.
 */
import {
	act,
	createElement,
	Fragment,
	isValidElement,
	type ReactNode,
} from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetLocaleSource, setLocaleSource } from "@/i18n";
import { type DomShim, installDomShim } from "@/testing/dom-shim";
import { SURFACE } from "@/ui/a11y";

type RecordedNode = {
	testID?: string;
	className?: string;
	backgroundColor?: string;
	accessibilityLabel?: string;
	text?: string;
};

const host = vi.hoisted(() => ({
	nodes: [] as RecordedNode[],
	badges: [] as { label: string; tone?: string }[],
	spinners: 0,
	circleAlerts: 0,
}));

function strings(node: unknown): string[] {
	if (typeof node === "string") return [node];
	if (Array.isArray(node)) return node.flatMap(strings);
	return [];
}

function Recorder(props: Record<string, unknown>): ReactNode {
	const testID = typeof props.testID === "string" ? props.testID : undefined;
	const className =
		typeof props.className === "string" ? props.className : undefined;
	const accessibilityLabel =
		typeof props.accessibilityLabel === "string"
			? props.accessibilityLabel
			: undefined;
	const style =
		props.style !== null && typeof props.style === "object"
			? (props.style as { backgroundColor?: unknown })
			: undefined;
	const backgroundColor =
		typeof style?.backgroundColor === "string"
			? style.backgroundColor
			: undefined;
	const nested: ReactNode[] = [];
	for (const [name, value] of Object.entries(props)) {
		if (name === "children") continue;
		if (isValidElement(value)) nested.push(value);
	}
	const children =
		typeof props.children === "function"
			? (props.children as (state: { pressed: boolean }) => ReactNode)({
					pressed: false,
				})
			: (props.children as ReactNode);
	const text = strings(children).join("");
	host.nodes.push({
		testID,
		className,
		backgroundColor,
		accessibilityLabel,
		text: text !== "" ? text : undefined,
	});
	return createElement(Fragment, null, ...nested, children ?? null);
}

vi.mock("react-native", () => {
	class Value {
		constructor(public value: number) {}
		setValue(next: number): void {
			this.value = next;
		}
	}
	const animation = { start: () => undefined, stop: () => undefined };
	return {
		View: Recorder,
		Text: Recorder,
		Pressable: Recorder,
		ActivityIndicator: () => {
			host.spinners += 1;
			return null;
		},
		Animated: {
			View: Recorder,
			Value,
			loop: () => animation,
			sequence: () => animation,
			timing: () => animation,
		},
		Platform: { OS: "ios", select: (o: Record<string, unknown>) => o.ios },
		PixelRatio: { getFontScale: () => 1 },
		useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1 }),
	};
});
vi.mock("lucide-react-native", () => ({
	Check: () => null,
	CircleAlert: () => {
		host.circleAlerts += 1;
		return null;
	},
	Pin: () => null,
}));
vi.mock("react-native-svg", () => ({
	default: () => null,
	Rect: () => null,
}));
vi.mock("@/ui/appearance", () => ({
	// Return token names verbatim so the test can identify `<UnreadDot />` (`accent`).
	useTokenColor: (token: string) => token,
	useReducedMotion: () => true,
}));
vi.mock("@/ui/text-scale-provider", () => ({
	useTextScale: () => ({ effectiveScale: 1 }),
}));
vi.mock("@/ui/components/shimmer", () => ({ Shimmer: () => null }));
vi.mock("@/ui/components/badge", () => ({
	Badge: (props: { label: string; tone?: string }) => {
		host.badges.push({ label: props.label, tone: props.tone });
		return null;
	},
}));

let dom: DomShim;
let root: ReturnType<typeof createRoot>;
const { ListRow } = await import("@/ui/components/list-row");

beforeEach(() => {
	host.nodes = [];
	host.badges = [];
	host.spinners = 0;
	host.circleAlerts = 0;
	dom = installDomShim();
	root = createRoot(dom.container as Element);
	setLocaleSource(() => "en");
});
afterEach(async () => {
	await act(async () => root.unmount());
	dom.dispose();
	resetLocaleSource();
});

async function mountRow(props: Partial<Parameters<typeof ListRow>[0]>) {
	await act(async () =>
		root.render(
			createElement(ListRow, {
				testID: "row-1",
				title: "Deploy check",
				onPress: () => undefined,
				...props,
			}),
		),
	);
}

/** Accent rounded-full dot nodes rendered by `<UnreadDot />`. */
const accentDots = () =>
	host.nodes.filter(
		(node) =>
			node.backgroundColor === "accent" &&
			node.className?.includes("rounded-full"),
	);

const rowLabel = () =>
	host.nodes.find((node) => node.testID === "row-1")?.accessibilityLabel ?? "";

describe("ListRow trailing UnreadDot guard (D2)", () => {
	it.each([
		[
			"resting urgent row",
			{ highPriorityNotice: true, unread: true, elevatedPin: true },
			["new", "urgent", "pinned"],
		],
		["resting ask row", { askCount: 2, unread: true }, ["new", "2 asks"]],
		[
			"resting error row",
			{ unreadError: true, unread: true },
			["new", "error"],
		],
	])(
		"omits trailing UnreadDot on %s while preserving spoken 'new'",
		async (_name, props, expectedWords) => {
			await mountRow(props);
			expect(accentDots()).toHaveLength(0);
			for (const word of expectedWords) {
				expect(rowLabel()).toContain(word);
			}
		},
	);

	it("keeps the trailing UnreadDot when streaming or pending owns the leading slot", async () => {
		await mountRow({ streaming: true, unread: true });
		expect(accentDots()).toHaveLength(1);
		expect(rowLabel()).toContain("new");

		host.nodes = [];
		await mountRow({ pending: true, unread: true });
		expect(accentDots()).toHaveLength(1);
		expect(rowLabel()).toContain("new");
	});

	it("keeps the leading UnreadDot on a plain unread row", async () => {
		await mountRow({ unread: true });
		expect(accentDots()).toHaveLength(1);
		expect(rowLabel()).toContain("new");
	});
});

describe("ListRow remote queuedQuestion + wedged parity (D4)", () => {
	it("renders both 'not answering' and the warning 'question' badge on a wedged remote row", async () => {
		await mountRow({
			degraded: true,
			remote: {
				device: "Studio mini",
				queuedQuestion: true,
				reachable: true,
				indicatorTestID: "remote-1",
			},
		});
		expect(
			host.nodes.find((node) => node.testID === SURFACE.sessionDegraded)?.text,
		).toBe("not answering");
		expect(host.badges).toEqual([{ label: "question", tone: "warning" }]);
		expect(rowLabel()).toContain("question, not a blocker");
		expect(rowLabel()).toContain("not answering");
	});

	it("renders only the warning 'question' badge (no duplicate status text) on a non-wedged remote row", async () => {
		await mountRow({
			degraded: false,
			remote: {
				device: "Studio mini",
				queuedQuestion: true,
				reachable: true,
				indicatorTestID: "remote-1",
			},
		});
		expect(host.badges).toEqual([{ label: "question", tone: "warning" }]);
		expect(host.nodes.filter((node) => node.text === "question")).toHaveLength(
			0,
		);
	});

	it("keeps blocking pending question as danger text with no queued warning badge", async () => {
		await mountRow({
			pending: true,
			attentionWord: "question",
			remote: {
				device: "Studio mini",
				queuedQuestion: true,
				reachable: true,
				indicatorTestID: "remote-1",
			},
		});
		expect(host.badges).toEqual([]);
		expect(host.nodes.filter((node) => node.text === "question")).toHaveLength(
			1,
		);
	});
});

describe("ListRow wedged row in Running or Pinned", () => {
	it("paints 'not answering' cleanly with no spinner, error icon, or spurious unread dot", async () => {
		await mountRow({
			degraded: true,
			streaming: false,
			pending: false,
			unread: false,
			unreadError: false,
		});
		expect(
			host.nodes.find((node) => node.testID === SURFACE.sessionDegraded)?.text,
		).toBe("not answering");
		expect(host.spinners).toBe(0);
		expect(host.circleAlerts).toBe(0);
		expect(accentDots()).toHaveLength(0);
		expect(host.badges).toEqual([]);
		expect(rowLabel()).toContain("not answering");
		expect(rowLabel()).not.toContain("working");
		expect(rowLabel()).not.toContain("error");
		expect(rowLabel()).not.toContain("new");
	});
});
