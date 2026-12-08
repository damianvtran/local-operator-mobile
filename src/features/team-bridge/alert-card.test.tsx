import { type ElementType, createElement as h, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetLocaleSource, setLocaleSource } from "@/i18n/locale";
import type { AlertMeta } from "@/team-bridge/contract";
import { DirectionProvider } from "@/ui/direction";
import { AlertCard } from "./alert-card";
import { bridgeAlertCard } from "./alert-model";

vi.mock("react-native", async (importOriginal) => {
	const rn = await importOriginal<typeof import("react-native")>();
	// Node has RN Web but not Uniwind's transform. Carry the exact classes the
	// card supplies through to HTML without replacing RN Web's Text or anchor.
	const withClasses =
		(Component: ElementType) =>
		({ className, ...props }: { className?: string }) =>
			h(Component, { ...props, dataSet: { classes: className } });
	return { ...rn, Text: withClasses(rn.Text), View: withClasses(rn.View) };
});
vi.mock("@/features/session/components/selectable-message", () => ({
	SelectableMessage: ({ children }: { children: ReactNode }) => children,
	useTextSelection: () => ({ accessibility: {} }),
}));
vi.mock("@/ui/text-scale-provider", () => ({
	useTextScale: () => ({ scale: 1 }),
}));

const BADGE =
	/<div[^>]+data-classes="([^"]+)"[^>]*><(?:div|span)[^>]+data-classes="([^"]+)"[^>]*>([^<]+)<\/(?:div|span)><\/div>/g;
const ANCHOR = /<a\b[^>]*>[\s\S]*?<\/a>/;

const hasFill = (classes: string) =>
	classes.split(" ").some((className) => className.startsWith("bg-"));

afterEach(resetLocaleSource);

const render = (alert_meta: AlertMeta, locale: "en" | "ur" = "en") => {
	setLocaleSource(() => locale);
	const card = bridgeAlertCard({
		origin: "integration",
		thread_root_id: undefined,
		body: "Queue alert",
		alert_meta,
	});
	if (!card) throw new Error("fixture must project as an alert card");
	return renderToStaticMarkup(
		<DirectionProvider
			direction={locale === "ur" ? "rtl" : "ltr"}
			locale={locale}
		>
			<AlertCard card={card} locale={locale} />
		</DirectionProvider>,
	);
};

const badgeClassesFor = (html: string, label: string) => {
	const badges = html.matchAll(BADGE);
	const [, shell, ink] = [...badges].find((match) => match[3] === label) ?? [];
	if (!shell || !ink) throw new Error(`No badge rendered for ${label}`);
	return { shell, ink };
};

describe("alert status, severity and Test stay distinct", () => {
	it.each([
		{ severity: "sev4", severityLabel: "SEV4" },
		{ severity: undefined, severityLabel: "Severity unknown" },
	])(
		"does not paint firing $severityLabel like recovery",
		({ severity, severityLabel }) => {
			const firing = render({ severity, status: "firing" });
			const resolved = render({
				severity: "sev1",
				status: "resolved",
				is_test: true,
			});
			const status = badgeClassesFor(firing, "Firing");
			expect(status.shell).toContain("border-hairline");
			expect(hasFill(status.shell)).toBe(false);
			expect(status.ink.split(" ")).toContain("text-ink");
			const recovered = badgeClassesFor(resolved, "Resolved");
			expect(recovered.shell).toContain("bg-success-wash");
			expect(recovered.ink).toContain("text-success");
			for (const metadata of [
				badgeClassesFor(firing, severityLabel),
				badgeClassesFor(resolved, "SEV1"),
				badgeClassesFor(resolved, "Test"),
			]) {
				expect(metadata.shell).toContain("border-hairline");
				expect(hasFill(metadata.shell)).toBe(false);
				expect(metadata.ink).toContain("text-ink-muted");
			}
		},
	);

	it("pairs SEV3's info wash with info ink, not brand ink", () => {
		const severity = badgeClassesFor(
			render({ severity: "sev3", status: "firing" }),
			"SEV3",
		);
		expect(severity.shell).toContain("bg-info-wash");
		expect(severity.ink).toContain("text-info");
		expect(severity.ink).not.toContain("text-accent");
	});
});

it("states Urdu direction on the visible link without changing its verified destination or accessible name", () => {
	const url = "https://alerts.example.com:8443/monitors/queue";
	const host = "alerts.example.com:8443";
	const html = render(
		{
			status: "firing",
			links: [{ url, host: "alerts.example.com", label: "Vendor (EU)" }],
		},
		"ur",
	);
	const link = ANCHOR.exec(html)?.[0];
	expect(link).toContain(`href="${url}"`);
	expect(link).toContain('target="_blank"');
	expect(link).toContain('rel="noopener noreferrer"');
	expect(link).toContain("min-height:48px");
	expect(link).toContain(`aria-label="${host} پر Vendor (EU)"`);
	expect(link).toContain('dir="rtl"');
	expect(link).toContain(`>\u2066${host}\u2069 پر \u2068Vendor (EU)\u2069<`);
	expect(link).toContain("overflow-wrap:anywhere");
});
