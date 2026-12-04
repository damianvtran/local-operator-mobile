import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DiscoveredComputer } from "@/connection";
import type { SavedComputer } from "@/connection/saved-computers";
import { createConnectionStore } from "@/state/connection-store";
import { CONTROL, switcherRowIds } from "@/ui/a11y";

/**
 * THE SHEET, not the view model — and the distinction is the whole point of this
 * file (PR #122 round 1: review B1, design D1, QA Q1, UX U1).
 *
 * `computer-switcher-view.test.ts` asserts what a row says for a given probe
 * answer, and stayed green while the shipped sheet said "Checking…" forever: the
 * probe effect was keyed on an array rebuilt every render, so its cleanup threw
 * every answer away. Only a mounted sheet re-renders, so only a mounted sheet can
 * see that. This renders the REAL `ComputerSwitcherSheet` — its hooks, effects and
 * handlers — with null native adapters (the `pending-recovery.test.ts` pattern:
 * react-dom's client renderer over a stub container, no DOM package), a real
 * connection store, and a probe whose answers the test releases by hand AFTER
 * forcing several re-renders. It proves the effect lifecycle, not pixels: the
 * frames are the design and QA rounds' job.
 */
type Props = Record<string, unknown>;
const host = vi.hoisted(() => ({
	texts: [] as string[],
	/* Each rendered string's `ellipsizeMode`, so a test can tell an address title
	 *  (middle, port kept) from a name (tail). */
	ellipsis: new Map<string, unknown>(),
	presses: new Map<string, () => void>(),
	labels: new Map<string, string>(),
	probes: new Map<string, Array<(value: unknown) => void>>(),
	saved: [] as SavedComputer[],
	account: null as string | null,
	closed: 0,
	/* The props the stub Sheet last received, so a test can fire its close the way
	 *  the real modal does (R5-m1), and every `visible` it was given (R6-m2). */
	sheet: null as Props | null,
	sheetVisibles: [] as unknown[],
	pushed: [] as unknown[],
	pathname: "/settings",
	params: {} as Record<string, string>,
	readGate: null as Promise<void> | null,
	selectComputer: null as null | ((computer: unknown) => Promise<void>),
	discovering: false,
}));

/* Text is collected as rendered strings; a pressable is recorded by testID so the
 *  test can tap it the way the reader does. */
vi.mock("react-native", async () => {
	const React = await import("react");
	const flatten = (children: unknown): string =>
		Array.isArray(children)
			? children.map(flatten).join("")
			: typeof children === "string" || typeof children === "number"
				? String(children)
				: "";
	return {
		Platform: { OS: "web" },
		View: (props: Props) => (props.children ?? null) as React.ReactNode,
		Text: (props: Props) => {
			host.texts.push(flatten(props.children));
			host.ellipsis.set(flatten(props.children), props.ellipsizeMode);
			return null;
		},
		ActivityIndicator: () => null,
		Pressable: (props: Props) => {
			if (typeof props.testID === "string")
				host.presses.set(props.testID, props.onPress as () => void);
			if (typeof props.testID === "string")
				host.labels.set(props.testID, String(props.accessibilityLabel));
			const children = props.children as
				| React.ReactNode
				| ((state: { pressed: boolean }) => React.ReactNode);
			return (
				typeof children === "function" ? children({ pressed: false }) : children
			) as React.ReactNode;
		},
	};
});
vi.mock("lucide-react-native", () => ({
	Check: () => null,
	Laptop: () => null,
	Plus: () => null,
	Server: () => null,
}));
vi.mock("expo-web-browser", () => ({ openBrowserAsync: async () => ({}) }));
vi.mock("expo-router", () => ({
	useRouter: () => ({ push: (target: unknown) => host.pushed.push(target) }),
	usePathname: () => host.pathname,
	useGlobalSearchParams: () => host.params,
	/* Settings is opened as a top-level reset (#429); not ready here, so the
	 *  hook takes its cold fallback, which this suite records as a route. */
	router: { navigate: (target: unknown) => host.pushed.push(target) },
	useNavigationContainerRef: () => ({
		isReady: () => false,
		getRootState: () => undefined,
		dispatch: () => undefined,
	}),
}));
vi.mock("@/ui/appearance", () => ({ useTokenColor: () => "#000" }));
vi.mock("@/ui/components/button", () => ({
	Button: (props: Props) => {
		if (typeof props.testID === "string")
			host.presses.set(props.testID, props.onPress as () => void);
		return null;
	},
}));
/* The sheet's footer is a prop, so the stub renders it to reach its button. */
vi.mock("@/ui/components/section-header", () => ({
	SectionHeader: (props: Props) => {
		host.texts.push(String(props.label));
		return null;
	},
}));
vi.mock("@/ui/components/sheet", () => ({
	Sheet: (props: Props) => {
		host.sheet = props;
		host.sheetVisibles.push(props.visible);
		return (
			props.visible ? [props.children, props.footer] : null
		) as import("react").ReactNode;
	},
}));
/* The probe never answers on its own: the test releases each one after the
 *  re-renders that used to discard it. */
vi.mock("@/features/auth/connector-wait", () => ({
	probeHealthAt: (origin: string) =>
		new Promise((resolve) => {
			const waiting = host.probes.get(origin) ?? [];
			waiting.push(resolve);
			host.probes.set(origin, waiting);
		}),
}));
vi.mock("@/features/auth/tunnel-storage", () => ({
	/* `readGate` holds the registry read so a test can look at the frame BEFORE it
	 *  lands; without it, async `act` lets the read finish inside the same render. */
	readSavedComputers: async () => {
		await host.readGate;
		return host.saved;
	},
	readStoredRadientAccount: async () => {
		await host.readGate;
		return host.account;
	},
	unhideRadientComputer: async () => {},
	unhideSavedComputer: async () => {},
}));
const store = vi.hoisted(() => ({
	api: null as null | ReturnType<
		typeof import("@/state/connection-store").createConnectionStore
	>,
}));
vi.mock("@/features/auth/connection-provider", async () => {
	const { useStore } = await import("zustand");
	return {
		get connectionStore() {
			return store.api;
		},
		useConnectionState: <T>(selector: (state: never) => T): T =>
			// biome-ignore lint/style/noNonNullAssertion: set in beforeEach.
			useStore(store.api!, selector as never),
		useConnection: () => ({
			selectComputer: (computer: unknown) =>
				host.selectComputer?.(computer) ?? Promise.resolve(),
			connectCustom: async () => {},
			signInWithRadient: async () => {},
			savedTunnel: null,
			refusal: null,
			discovering: host.discovering,
			signInState: { kind: "idle" },
		}),
	};
});

const { ComputerSwitcherProvider, ComputerSwitcherSheet, useComputerSwitcher } =
	await import("./computer-switcher-sheet");

/* Placeholder hosts only (AGENTS.md: never a real tunnel hostname). */
const HOST_AWAKE = "0123456789abcdef0123456789abcdef-lop.example.com";
const HOST_ASLEEP = "fedcba9876543210fedcba9876543210-lop.example.com";
const ASLEEP_WORD = /Asleep/;
const radient = (
	id: string,
	tunnelId: string,
	hostname: string,
	name: string,
	account: string | null = null,
): SavedComputer => ({
	id,
	transport: "radient",
	tunnelId,
	hostname,
	name,
	account,
	addedAt: 1,
	lastUsedAt: 0,
	hidden: false,
	identity: null,
});

/* A discovered row in the shape the provider stores (`DiscoveredComputer`). */
const listed = (
	tunnelId: string,
	hostname: string,
	name: string,
): DiscoveredComputer => ({
	tunnelId,
	name,
	deviceId: `device-${tunnelId}`,
	hostname,
	status: "ready",
	rawStatus: "active",
	supportsLocalOperator: true,
	billing: { eligible: true, message: null },
	updatedAt: 0,
});

let root: ReturnType<typeof createRoot> | null = null;
let visible = true;
async function render() {
	host.texts.length = 0;
	await act(async () =>
		root?.render(
			createElement(ComputerSwitcherSheet, {
				visible,
				onClose: () => {
					host.closed += 1;
				},
			}),
		),
	);
}
const flush = () =>
	act(async () => {
		await new Promise<void>((resolve) => setImmediate(resolve));
	});
const words = () => host.texts.join(" | ");

beforeEach(() => {
	host.texts.length = 0;
	host.presses.clear();
	host.probes.clear();
	host.saved = [
		radient("r1", "t1", HOST_AWAKE, "Awake computer"),
		radient("r2", "t2", HOST_ASLEEP, "Asleep computer"),
	];
	host.account = null;
	host.closed = 0;
	host.sheet = null;
	host.sheetVisibles.length = 0;
	host.pushed.length = 0;
	host.pathname = "/settings";
	host.params = {};
	host.readGate = null;
	host.selectComputer = null;
	host.discovering = false;
	visible = true;
	store.api = createConnectionStore();
	const doc = {
		nodeType: 9,
		activeElement: null,
		addEventListener() {},
		removeEventListener() {},
	};
	vi.stubGlobal("window", {
		document: doc,
		HTMLIFrameElement: class {},
		HTMLElement: class {},
		addEventListener() {},
		removeEventListener() {},
	});
	vi.stubGlobal("document", doc);
	vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
	root = createRoot({
		nodeType: 1,
		nodeName: "DIV",
		tagName: "DIV",
		namespaceURI: "http://www.w3.org/1999/xhtml",
		ownerDocument: doc,
		addEventListener() {},
		removeEventListener() {},
	} as unknown as Element);
});
afterEach(async () => {
	await act(async () => root?.unmount());
	root = null;
	vi.unstubAllGlobals();
});

it("keeps Radient rows sign-in protected and never probes them without a grant", async () => {
	await render();
	await flush();
	await render();
	expect(words()).toContain("Sign-in protected");
	expect(host.probes.size).toBe(0);
	expect(host.texts).not.toContain("Asleep");
	expect(host.texts).not.toContain("Online");
});

describe("the switcher sheet's health words resolve (B1/D1/Q1/U1)", () => {
	// Own-address health is still probed; Radient health requires a minted grant.
	beforeEach(() => {
		host.saved = host.saved.map(
			(entry): SavedComputer => ({
				id: entry.id,
				name: entry.name,
				addedAt: entry.addedAt,
				lastUsedAt: entry.lastUsedAt,
				hidden: entry.hidden,
				identity: entry.identity,
				transport: "custom",
				allowInsecure: false,
				baseUrl: `https://${entry.transport === "radient" ? entry.hostname : "fixture.example"}`,
			}),
		);
	});

	it("shows Online and Asleep once the probes answer, after the sheet has re-rendered many times", async () => {
		await render();
		await flush();
		expect(words()).toContain("Awake computer");
		expect(words()).toContain("Checking…");
		/* Both probes went out once. */
		expect([...host.probes.keys()].sort()).toEqual(
			[`https://${HOST_AWAKE}`, `https://${HOST_ASLEEP}`].sort(),
		);
		/* The case that broke: re-render repeatedly while the probes are in flight —
		 *  each render rebuilt `sections`, and each re-run of the old effect retired
		 *  the run whose probes were still out. */
		for (let index = 0; index < 5; index += 1) {
			await act(async () => store.api?.getState().setComputers([]));
			await render();
		}
		/* No re-probe storm: still one request per origin this open. */
		for (const waiting of host.probes.values()) expect(waiting).toHaveLength(1);

		await act(async () => {
			host.probes.get(`https://${HOST_AWAKE}`)?.[0]?.({ ok: true });
			host.probes.get(`https://${HOST_ASLEEP}`)?.[0]?.(null);
		});
		await render();
		expect(words()).toContain("Online");
		expect(words()).toMatch(ASLEEP_WORD);
		expect(words()).not.toContain("Checking…");
	});

	it("drops an answer that arrives after the sheet closed, and probes again on the next open", async () => {
		await render();
		await flush();
		const first = host.probes.get(`https://${HOST_AWAKE}`)?.[0];
		visible = false;
		await render();
		await act(async () => first?.({ ok: true }));
		visible = true;
		await render();
		await flush();
		/* The closed open's answer did not land, and this open asked again. */
		expect(words()).not.toContain("Online");
		expect(host.probes.get(`https://${HOST_AWAKE}`)).toHaveLength(2);
		await act(async () =>
			host.probes.get(`https://${HOST_AWAKE}`)?.[1]?.({ ok: true }),
		);
		await render();
		expect(words()).toContain("Online");
	});
});

describe("a failed pick does not hold the sheet (M1/U2)", () => {
	it("closes the sheet when the pick ends refused, so the screen's reason is visible", async () => {
		host.selectComputer = async () => {
			/* What the provider does on a refused mint. */
			store.api?.getState().startRoute({
				mode: "radient",
				hostname: HOST_AWAKE,
				tunnelId: "t1",
			});
			store.api?.getState().noteFailure({
				surface: "console",
				displayableMessage: "Synthetic refusal",
			});
		};
		await render();
		await flush();
		const tap = host.presses.get(switcherRowIds("r1").row);
		expect(tap).toBeTypeOf("function");
		await act(async () => tap?.());
		await flush();
		expect(store.api?.getState().phase).toBe("refused");
		expect(host.closed).toBe(1);
	});
});

describe("saved Radient computers follow the account (M2)", () => {
	it("does not list account A's computers to account B", async () => {
		host.saved = [
			radient("r1", "t1", HOST_AWAKE, "Account A computer", "acct-A"),
			radient("r2", "t2", HOST_ASLEEP, "Account B computer", "acct-B"),
		];
		host.account = "acct-B";
		await render();
		await flush();
		await render();
		expect(words()).toContain("Account B computer");
		expect(words()).not.toContain("Account A computer");
		/* And nothing probes the other account's computer. */
		expect(host.probes.has(`https://${HOST_AWAKE}`)).toBe(false);
	});
});

describe("Add a computer reaches an add path from every screen (U6, U12)", () => {
	const ADD = { pathname: "/tunnels", params: { add: "1" } };

	it("closes over a Computers screen already showing the set-up paths", async () => {
		/* An empty account: the screen behind IS the set-up path (U6). */
		host.pathname = "/tunnels";
		await render();
		await flush();
		await act(async () => host.presses.get(CONTROL.switcherAddComputer)?.());
		expect(host.closed).toBe(1);
		expect(host.pushed).toEqual([]);
		/* The add mode itself: the same. */
		host.params = { add: "1" };
		await act(async () =>
			store.api
				?.getState()
				.setComputers([listed("t1", HOST_AWAKE, "Awake computer")]),
		);
		await render();
		await act(async () => host.presses.get(CONTROL.switcherAddComputer)?.());
		expect(host.pushed).toEqual([]);
	});

	it("lists Add a computer as a named row in the body, not a pinned footer", async () => {
		/* The pinned footer drew a hairline above an outlined full-width button
		 *  that outweighed the list (operator: "it looks ugly"); the action now sits
		 *  under the group. Its name is the whole accessible label. */
		await render();
		await flush();
		expect(host.sheet?.footer).toBeUndefined();
		expect(host.labels.get(CONTROL.switcherAddComputer)).toBe("Add a computer");
		/* The transport is a word on the row's second line ("Radient ● …"),
		 *  keyed for translation, not a boxed chip. */
		expect(words()).toContain("Radient");
	});

	it("opens the set-up paths over a POPULATED Computers list, and from Settings (U12)", async () => {
		host.pathname = "/tunnels";
		await act(async () =>
			store.api
				?.getState()
				.setComputers([listed("t1", HOST_AWAKE, "Awake computer")]),
		);
		await render();
		await flush();
		await act(async () => host.presses.get(CONTROL.switcherAddComputer)?.());
		expect(host.closed).toBe(1);
		expect(host.pushed).toEqual([ADD]);
		host.pathname = "/settings";
		await render();
		await act(async () => host.presses.get(CONTROL.switcherAddComputer)?.());
		expect(host.pushed).toEqual([ADD, ADD]);
	});

	it("pushes over an empty Computers list that is still loading, as that screen shows no add path (R3-n1)", async () => {
		/* No rows yet and discovery in flight: the screen behind is a skeleton, not
		 *  the set-up paths, so a bare close would leave the reader on it. */
		host.pathname = "/tunnels";
		host.discovering = true;
		await render();
		await flush();
		await act(async () => host.presses.get(CONTROL.switcherAddComputer)?.());
		expect(host.pushed).toEqual([ADD]);
		/* A failed discovery: a banner, still no add path. */
		host.discovering = false;
		await act(async () =>
			store.api?.getState().noteDiscoveryFailure("unreachable"),
		);
		await render();
		await act(async () => host.presses.get(CONTROL.switcherAddComputer)?.());
		expect(host.pushed).toEqual([ADD, ADD]);
	});
});

describe("reopening after an account switch shows and probes only the new account (review round 2, m1)", () => {
	it("never paints or probes account A's computer once B is signed in", async () => {
		host.saved = [
			radient("r1", "t1", HOST_AWAKE, "Account A computer", "acct-A"),
		];
		host.account = "acct-A";
		await render();
		await flush();
		await render();
		expect(words()).toContain("Account A computer");
		expect(host.probes.get(`https://${HOST_AWAKE}`)).toBeUndefined();

		/* Close, then "Sign in again" as B: the registry and the grant both move. */
		visible = false;
		await render();
		host.account = "acct-B";
		let landRead!: () => void;
		host.readGate = new Promise<void>((resolve) => {
			landRead = resolve;
		});
		visible = true;
		/* The reopen's frames BEFORE the registry read lands. */
		await render();
		await flush();
		await render();
		expect(words()).not.toContain("Account A computer");
		/* Nor a "No computers" answer the read has not given yet. */
		expect(words()).not.toContain("No computers on this phone yet.");
		expect(host.probes.get(`https://${HOST_AWAKE}`)).toBeUndefined();
		await act(async () => landRead());
		await flush();
		await render();
		expect(words()).not.toContain("Account A computer");
		/* Neither owner-scoped Radient record was probed without a grant. */
		expect(host.probes.get(`https://${HOST_AWAKE}`)).toBeUndefined();
	});
});

describe("the provider opens and closes the one sheet (review rounds 5–6)", () => {
	/* The web dismissal a close owes is recorded by the kit's `Sheet` in
	 *  `@/ui/modal-dismissal-ledger` (QA round 6, Q9; proved against the real Sheet in
	 *  `modal-dismissal-ledger.test.ts`), so the provider owns only up/down. What it
	 *  must still get right is that a close is a real true→false: the ledger keys a
	 *  debt on exactly that edge. */
	it("hands the Sheet its close, and a close fired while the sheet is down records no close (R6-m2)", async () => {
		let seen: ReturnType<typeof useComputerSwitcher> | null = null;
		const Probe = () => {
			seen = useComputerSwitcher();
			return null;
		};
		const isUp = () =>
			(seen as ReturnType<typeof useComputerSwitcher> | null)?.visible;
		/* Fires the close the provider handed the (stubbed) Sheet; a missing one throws,
		 *  which is the failure removing the wiring must produce. */
		const close = () => {
			const handler = host.sheet?.onClose;
			if (typeof handler !== "function")
				throw new Error("the provider passed the Sheet no onClose");
			handler();
		};
		/* Every true→false the Sheet was given: the edge a close is counted on. */
		const closes = () =>
			host.sheetVisibles.filter(
				(v, i) => i > 0 && host.sheetVisibles[i - 1] === true && v === false,
			).length;
		await act(async () =>
			root?.render(
				createElement(ComputerSwitcherProvider, null, createElement(Probe)),
			),
		);
		expect(isUp()).toBe(false);
		/* The failed-pick `.then(() => onClose())` can land after the reader already
		 *  closed the sheet: down, so nothing is closed and nothing becomes owed. */
		await act(async () => close());
		await act(async () => close());
		expect(isUp()).toBe(false);
		expect(closes()).toBe(0);
		await act(async () => (seen as unknown as { open: () => void }).open());
		expect(isUp()).toBe(true);
		await act(async () => close());
		expect(isUp()).toBe(false);
		expect(closes()).toBe(1);
		/* ...and a second close after it is still one. */
		await act(async () => close());
		expect(closes()).toBe(1);
	});
});

it("opens password re-entry from the in-use refused row, even when its health probe answers", async () => {
	const url = "https://relay.example.com";
	host.saved = [
		{
			id: "home",
			transport: "custom",
			baseUrl: url,
			allowInsecure: false,
			name: "Home relay",
			addedAt: 1,
			lastUsedAt: 1,
			hidden: false,
			identity: null,
		},
	];
	await act(async () => {
		store.api
			?.getState()
			.startRoute({ mode: "custom", baseUrl: url, allowInsecure: false });
		store.api?.getState().noteFailure({
			surface: "password",
			displayableMessage: "Synthetic password refusal",
		});
	});
	await render();
	await flush();
	await act(async () => {
		for (const resolve of host.probes.get(url) ?? []) resolve({ ok: true });
	});
	await flush();
	expect(host.labels.get(switcherRowIds("home").row)).toContain(
		"Not connected, in use",
	);
	expect(words()).toContain("Not connected");
	await act(async () => host.presses.get(switcherRowIds("home").row)?.());
	expect(host.closed).toBe(1);
	expect(host.pushed).toEqual([
		{ pathname: "/own-tunnel", params: { computer: "home" } },
	]);
});

it("reveals an existing Settings refusal instead of stacking the same screen", async () => {
	const url = "https://relay.example.com";
	host.pathname = "/settings";
	host.saved = [
		{
			id: "home",
			transport: "custom",
			baseUrl: url,
			allowInsecure: false,
			name: "Home relay",
			addedAt: 1,
			lastUsedAt: 1,
			hidden: false,
			identity: null,
		},
	];
	await act(async () => {
		store.api
			?.getState()
			.startRoute({ mode: "custom", baseUrl: url, allowInsecure: false });
		store.api?.getState().noteFailure({
			surface: "connection",
			displayableMessage: "Synthetic certificate refusal",
		});
	});
	await render();
	await flush();
	await act(async () => host.presses.get(switcherRowIds("home").row)?.());
	expect(host.closed).toBe(1);
	expect(host.pushed).toEqual([]);
});

it("names an address-titled row's transport instead of repeating its host, and keeps its port in view (design round 1, D1/D2)", async () => {
	const own = (id: string, baseUrl: string, name: string): SavedComputer => ({
		id,
		transport: "custom",
		baseUrl,
		allowInsecure: true,
		name,
		addedAt: 1,
		lastUsedAt: 0,
		hidden: false,
		identity: null,
	});
	/* Loopback addresses: the shape the add flow titles an unnamed address with. */
	host.saved = [
		own("bare", "http://127.0.0.1:18961", "127.0.0.1:18961"),
		own("named", "http://127.0.0.1:18962", "Home relay"),
	];
	await render();
	await flush();
	/* Unnamed: the address is the title (once per row render — `texts` collects
	 *  every render, so count against the named row's title), and line 2 says
	 *  how it is reached instead of repeating it. */
	const count = (value: string) =>
		host.texts.filter((text) => text === value).length;
	const renders = count("Home relay");
	expect(renders).toBeGreaterThan(0);
	expect(count("127.0.0.1:18961")).toBe(renders);
	expect(count("Your address")).toBe(renders);
	/* Middle truncation keeps the port, which is what tells two local addresses
	 *  apart; a real name keeps the default tail truncation. */
	expect(host.ellipsis.get("127.0.0.1:18961")).toBe("middle");
	expect(host.ellipsis.get("Home relay")).toBe("tail");
	/* Named: line 2 still shows the host. */
	expect(host.texts).toContain("127.0.0.1:18962");
	/* The spoken label keeps the host even where line 2 does not show it. */
	expect(host.labels.get(switcherRowIds("bare").row)).toContain(
		"Your address, 127.0.0.1:18961",
	);
	/* D2: no `·` beside the health dot — neither row is connecting. */
	expect(host.texts).not.toContain("·");
});
