import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { renderFor } from "@/i18n";

/**
 * Design review D2 (M2 expression literals): two keyed sentences START with a
 * Latin token in Urdu, so RN-web's `dir="auto"` gave them an LTR base on an RTL
 * page and they sat on the wrong edge, away from the same-card subtitle:
 *   - Settings account title  `Radient میں سائن ان نہیں ہے`
 *   - Add-a-computer result   `{name} سے منسلک ہو گیا۔`
 *
 * Node cannot import these screens' native styling stack, so — like the other
 * `*-wiring.test.ts` files — this pins the SOURCE: the title `Text` and the
 * subtitle `Text` of the same card must both spread `useComposedDir()`. The
 * mechanism's rendered behaviour (rtl → `dir="rtl"`, ltr → nothing) is covered
 * by `src/ui/direction.test.ts`; real-path QA owns the rendered frame.
 */
/** The first strong character `dir="auto"` resolves the base from. */
const STARTS_LATIN = /^[A-Za-z]/;
/** Any Arabic-script letter: the Urdu frame around a Latin name. */
const HAS_ARABIC_SCRIPT = /[\u0600-\u06FF]/;
/** A `style` prop on a JSX element. */
const STYLE_PROP = /\bstyle=/;

const read = (relative: string): string =>
	readFileSync(new URL(relative, import.meta.url), "utf8");

/** The element that opens just before `anchor`: back to the nearest `<Text`. */
const textOpeningBefore = (source: string, anchor: string): string => {
	const at = source.indexOf(anchor);
	expect(at, `anchor ${anchor} is in the source`).toBeGreaterThan(-1);
	const open = source.lastIndexOf("<Text", at);
	return source.slice(open, at);
};

describe("sentences that start with a Latin token state the page's base", () => {
	it("the Urdu strings really start with a Latin character (the premise)", () => {
		const title = renderFor("mobile.settings.account.not_signed_in", {}, "ur");
		const connected = renderFor(
			"mobile.computers.added.connected_to",
			{ name: "New Mini" },
			"ur",
		);
		expect(title).toMatch(STARTS_LATIN);
		expect(connected).toMatch(STARTS_LATIN);
	});

	/* The account card moved out of settings.tsx into account-card.tsx (PR #258
	 *  review R1, B1); its title is now one `{title}` derived from
	 *  `radientSignedIn`, and both its values (ur "Radient میں…" and
	 *  "Radient کے ساتھ…") still start with the Latin product name. The visible
	 *  sign-in label ("Radient کے ساتھ سائن ان کریں") does too. */
	it("Settings: the account title, its subtitle and the sign-in label all spread useComposedDir()", () => {
		const source = read("../../features/settings/account-card.tsx");
		expect(source).toContain("const composedDir = useComposedDir();");
		expect(textOpeningBefore(source, "{title}")).toContain("{...composedDir}");
		expect(textOpeningBefore(source, "{route\n")).toContain("{...composedDir}");
		expect(textOpeningBefore(source, '{t("mobile.signin.start")}\n')).toContain(
			"{...composedDir}",
		);
	});

	it("Add a computer: the connected sentence and its subtitle both spread useComposedDir()", () => {
		const source = read("../../features/auth/computers.tsx");
		expect(source).toContain("const composedDir = useComposedDir();");
		expect(
			textOpeningBefore(source, '{t("mobile.computers.added.connected_to"'),
		).toContain("{...composedDir}");
		expect(
			textOpeningBefore(source, '{t("mobile.computers.added.stays_listed")}'),
		).toContain("{...composedDir}");
	});
});

/* Wave 1 design review on PR #569 (D1): four `ar` strings lead with a Latin
 * token (`Local Operator`, `Team Bridge`, `macOS`) or a placeholder whose
 * argument is Latin (`<amount>`). On `<Text>` without `dir`, react-native-web's
 * `dir="auto"` resolves an LTR base from that first strong Latin letter, so the
 * Arabic sentence sits on the wrong edge and reorders under an LTR base. */
describe("Arabic sentences that start with a Latin token state the page's base", () => {
	it("the Arabic strings really lead with Latin content inside Arabic copy (the premise)", () => {
		const blurb = renderFor("mobile.settings.about.blurb", {}, "ar");
		const title = renderFor("mobile.team_bridge.default_on.title", {}, "ar");
		const installNote = renderFor(
			"mobile.computers.own_tunnel.install_note",
			{},
			"ar",
		);
		for (const value of [blurb, title, installNote]) {
			expect(value).toMatch(STARTS_LATIN);
			expect(value).toMatch(HAS_ARABIC_SCRIPT);
		}
		/* `<` itself is a neutral bidi character (not matched by STARTS_LATIN), but
		 * UAX#9 first-strong skips it and lands on the Latin `a` of `<amount>`, so
		 * `dir="auto"` would still pick LTR without `composedDir`. */
		const amountNote = renderFor(
			"mobile.computers.setup.amount_note",
			{ amount: "<amount>", command: "lop tunnel create" },
			"ar",
		);
		expect(amountNote).toContain("<amount>");
		expect(amountNote).toMatch(HAS_ARABIC_SCRIPT);
	});

	it("all four Arabic leading-Latin Text surfaces spread composedDir and keep commands LTR", () => {
		const settings = read("../../features/settings/settings.tsx");
		expect(settings).toContain("const composedDir = useComposedDir();");
		expect(
			textOpeningBefore(settings, '{t("mobile.settings.about.blurb")}'),
		).toContain("{...composedDir}");

		const notice = read("../../features/team-bridge/default-on-notice.tsx");
		expect(notice).toContain("const composedDir = useComposedDir();");
		expect(
			textOpeningBefore(
				notice,
				'{copy("mobile.team_bridge.default_on.title")}',
			),
		).toContain("{...composedDir}");

		const setup = read("../../features/auth/setup-computer.tsx");
		expect(setup).toContain("const composedDir = useComposedDir();");
		expect(
			textOpeningBefore(setup, '{t("mobile.computers.setup.amount_note"'),
		).toContain("{...composedDir}");

		const commandBlock = read("../../ui/components/command-block.tsx");
		expect(commandBlock).toContain("const composedDir = useComposedDir();");
		/* `{note}` (unique JSX child expression) rather than `{note}</Text>`:
		 * Biome formats the Text child onto its own line. */
		expect(textOpeningBefore(commandBlock, "{note}")).toContain(
			"{...composedDir}",
		);
		expect(commandBlock).toContain("style={LTR_TEXT}");
	});
});

/* On-device slice (audit ondev-ur-5a0f53, A-ur-1/R-ur-1): the remote row's
 * device line composes the Urdu frame with a reader-chosen name, usually Latin
 * (`Studio Mac پر`). The shipped ur value is `{device} پر` (audit
 * d4-ur-bb86d96e-r1, ur-F1 dropped the leading ڈیوائس, which doubled the
 * "device" word of the localized fallbacks), so the line LEADS with the Latin
 * name and first-strong detection would set it LTR on an RTL page. The line
 * states the page's base so it never depends on which word the catalogue puts
 * first. */
describe("the remote row's device line states the page's base", () => {
	it("the Urdu line really starts with the Latin name (the premise)", () => {
		const line = renderFor(
			"mobile.sidebar.row.on_device",
			{ device: "Studio Mac" },
			"ur",
		);
		expect(line).toContain("Studio Mac");
		expect(line).toMatch(STARTS_LATIN);
		expect(line).toMatch(HAS_ARABIC_SCRIPT);
	});

	it("ListRow: the device-line Text spreads useComposedDir()", () => {
		const source = read("../../ui/components/list-row.tsx");
		expect(source).toContain("const composedDir = useComposedDir();");
		expect(
			textOpeningBefore(source, '{t("mobile.sidebar.row.on_device"'),
		).toContain("{...composedDir}");
	});
});

/* Move picker (PR #365 design round 1, D1): the "where it is now" line renders
 * either `cannot_reach` or `on_device` around the same device label, usually a
 * Latin name. Its fallbacks are localized catalogue keys
 * (`mobile.remote_sessions.device_label.*`), but the id tail inside one stays
 * Latin. The shipped ur `cannot_reach` LEADS with `{device}`, so without a
 * stated base first-strong detection sets the line LTR and the Urdu tail sits
 * on the wrong edge. One spread on the shared Text covers both branches. */
describe("the move picker's device line states the page's base", () => {
	it("the Urdu unreachable line really starts with the Latin name (the premise)", () => {
		const line = renderFor(
			"mobile.remote_sessions.move_pick.cannot_reach",
			{ device: "Studio Mac" },
			"ur",
		);
		expect(line).toMatch(STARTS_LATIN);
		expect(line).toMatch(HAS_ARABIC_SCRIPT);
	});

	it("PickBody: the device-line Text spreads useComposedDir()", () => {
		const source = read("../../features/sessions/move-sheet.tsx");
		expect(source).toContain("const composedDir = useComposedDir();");
		expect(
			textOpeningBefore(
				source,
				't("mobile.remote_sessions.move_pick.cannot_reach"',
			),
		).toContain("{...composedDir}");
	});
});

/* Team Bridge Crossing admin escalation (PR #519 design round 1, D2): all three
 * parameterized escalation strings lead with a Latin recipient or org name in
 * Urdu (`{recipient} کے لیے · {org}`, `{org} کے لیے`, `{orgs} کے منتظمین کی
 * منظوری کا انتظار ہے`). Without `useComposedDir()`, first-strong detection sets
 * them LTR on an RTL card. */
describe("Crossing admin-escalation lines state the page's base", () => {
	it("the Urdu admin-escalation lines really start with a Latin name (the premise)", () => {
		const adminFor = renderFor(
			"mobile.team_bridge.crossing.admin_review_for",
			{ recipient: "Alex Rivera", org: "Acme" },
			"ur",
		);
		const adminOrg = renderFor(
			"mobile.team_bridge.crossing.admin_review_org",
			{ org: "Acme" },
			"ur",
		);
		const waitingTitle = renderFor(
			"mobile.team_bridge.crossing.waiting_admin_title",
			{ orgs: "Acme, Globex" },
			"ur",
		);
		for (const line of [adminFor, adminOrg, waitingTitle]) {
			expect(line).toMatch(STARTS_LATIN);
			expect(line).toMatch(HAS_ARABIC_SCRIPT);
		}
	});

	it("ApprovalsContent: adminContextLine and waiting Alert both wire useComposedDir()", () => {
		const source = read("../../features/team-bridge/approvals-screen.tsx");
		expect(source).toContain("const composedDir = useComposedDir();");
		expect(textOpeningBefore(source, "{adminContextLine}")).toContain(
			"{...composedDir}",
		);
		const waitingAt = source.indexOf(
			'"mobile.team_bridge.crossing.waiting_admin_title"',
		);
		expect(waitingAt).toBeGreaterThan(-1);
		const alertOpen = source.lastIndexOf("<Alert", waitingAt);
		const alertClose = source.indexOf(">", waitingAt);
		const alertTag = source.slice(alertOpen, alertClose);
		expect(alertTag).toContain("titleDir={composedDir}");
		expect(alertTag).toContain("bodyDir={composedDir}");
	});
});

/* Voice Lock degraded-passthrough dictation notice (copy-reviewer C1, PR
 * #540): the Urdu `degraded_not_ready` and `degraded_unverified` strings start
 * with the Latin product name "Voice Lock", while the banner Text at
 * composer.tsx:2140 rendered with only dir="auto" on web. Spreading
 * useComposedDir() states the page's base so the Urdu line stays RTL. */
describe("Voice Lock degraded dictation notice states the page's base", () => {
	it("the Urdu not-ready and unverified notices really start with a Latin token (the premise)", () => {
		for (const key of [
			"mobile.composer_input.voice.degraded_not_ready",
			"mobile.composer_input.voice.degraded_unverified",
		] as const) {
			const line = renderFor(key, {}, "ur");
			expect(line).toMatch(STARTS_LATIN);
			expect(line).toMatch(HAS_ARABIC_SCRIPT);
		}
	});

	it("Composer: the dictation warning Text spreads useComposedDir()", () => {
		const source = read("../../features/session/components/composer.tsx");
		expect(source).toContain("const composedDir = useComposedDir();");
		expect(textOpeningBefore(source, "{dictationWarning}")).toContain(
			"{...composedDir}",
		);
	});
});

/* Org-enforced MFA mobile copy (RFC S4c): the Urdu org-scoped bodies start
 * with `{org_name}`, usually a Latin organization name (`Acme کو دو مرحلوں…`).
 * Without `useComposedDir()`, first-strong detection sets them LTR on an RTL
 * screen across SignIn, Team Bridge list/gate, and RefusalSurface. */
describe("Org MFA mobile prompts state the page's base", () => {
	it("the Urdu org-scoped MFA lines really start with the Latin org name (the premise)", () => {
		for (const key of [
			"mobile.signin.mfa.enrollment_body",
			"mobile.signin.mfa.reauth_body",
		] as const) {
			const line = renderFor(key, { org_name: "Acme Corp" }, "ur");
			expect(line).toMatch(STARTS_LATIN);
			expect(line).toMatch(HAS_ARABIC_SCRIPT);
		}
	});

	it("SignIn, Team Bridge list, BridgeGate, and TeamBridgeDrawerPane spread useComposedDir() on MFA text", () => {
		const signIn = read("../../features/auth/sign-in.tsx");
		expect(textOpeningBefore(signIn, "{mfaCopy.title}")).toContain(
			"{...composedDir}",
		);
		expect(textOpeningBefore(signIn, "{mfaCopy.body}")).toContain(
			"{...composedDir}",
		);

		const list = read("../../features/team-bridge/list-screen.tsx");
		expect(textOpeningBefore(list, "{orgMfaCopy.title}")).toContain(
			"{...composedDir}",
		);
		expect(textOpeningBefore(list, "{orgMfaCopy.body}")).toContain(
			"{...composedDir}",
		);

		const gate = read("../../features/team-bridge/gate.tsx");
		expect(textOpeningBefore(gate, "{title}")).toContain("{...composedDir}");
		expect(textOpeningBefore(gate, "{mfaCopy")).toContain("{...composedDir}");

		const drawer = read("../../features/team-bridge/drawer-adapter.tsx");
		expect(
			textOpeningBefore(drawer, "{mfaCopy ? mfaCopy.title : gateTitle(gate)}"),
		).toContain("{...composedDir}");
		expect(
			textOpeningBefore(
				drawer,
				"{mfaCopy ? mfaCopy.body : gateHelp(gate, blockLoadFailed)}",
			),
		).toContain("{...composedDir}");
	});
});

describe("a composedDir spread never shares its element with a style prop", () => {
	/* #257 design round 1, D1: on native the helper's answer is a `style`
	 * (`writingDirection`), because iOS takes the paragraph base only from that
	 * style. A spread onto an element that also passes `style=` would either be
	 * clobbered by it (spread first: the Urdu base silently lost) or clobber it
	 * (spread last: the caller's styling lost). Every bare spread site must stay
	 * style-free; components that own a style (`Input`) take the value through a
	 * named prop and decide themselves. */
	const SRC = new URL("../../", import.meta.url);
	const SPREAD = "{...composedDir}";
	/** The JSX element around `at`: from its `<` to the first `>` that is not an
	 *  arrow's `=>`. */
	const elementAround = (source: string, at: number): string => {
		const open = source.lastIndexOf("<", at);
		let close = at;
		do {
			close = source.indexOf(">", close + 1);
		} while (close > 0 && source[close - 1] === "=");
		return source.slice(open, close);
	};

	it("holds for every spread site under src/", () => {
		const files = (
			readdirSync(SRC, { recursive: true, encoding: "utf8" }) as string[]
		).filter((f) => f.endsWith(".tsx"));
		let sites = 0;
		for (const file of files) {
			const source = readFileSync(new URL(file, SRC), "utf8");
			for (let at = source.indexOf(SPREAD); at >= 0; ) {
				sites += 1;
				expect(elementAround(source, at), `${file}`).not.toMatch(STYLE_PROP);
				at = source.indexOf(SPREAD, at + SPREAD.length);
			}
		}
		/* Not vacuous: the scan really found the spread sites. */
		expect(sites).toBeGreaterThan(10);
	});
});
