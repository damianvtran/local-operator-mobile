// Local visual fixture only: Expo Router never imports this entry. It uses the
// production chart components, tokens and providers without signing in or
// navigating the full app; the mock-relay scenario covers that wire separately.
import "../../src/ui/theme.css";
import { registerRootComponent } from "expo";
import { useEffect, useState } from "react";
import { ScrollView, View } from "react-native";
import {
	InlineUiPreview,
	inlineUiData,
} from "../../src/features/session/components/inline-ui-preview";
import type { Timeline } from "../../src/features/session/inline-ui-parts";
import { setLocaleSource } from "../../src/i18n";
import { useUiStore } from "../../src/state/ui-store";
import { ThemeProvider } from "../../src/ui/appearance";
import { DirectionProvider, DirectionView } from "../../src/ui/direction";
import { TextScaleProvider } from "../../src/ui/text-scale-provider";
import { inlineChartExamples } from "../mock-relay/inline-charts";
import {
	inlineTimelineExamples,
	timelineArabic,
	timelinePlain,
	timelineStress,
	timelineWorkersRights,
} from "./inline-timeline-examples";

function timelineCases(requested: string): readonly Timeline[] | null {
	switch (requested) {
		case "timeline":
			return inlineTimelineExamples;
		case "timeline-ar":
		case "timeline-arabic":
			return [timelineArabic];
		case "timeline-stress":
			return [timelineStress];
		case "timeline-plain":
			return [timelinePlain];
		case "timeline-workers":
			return [timelineWorkersRights];
		case "timeline-all":
			return [
				timelineWorkersRights,
				timelinePlain,
				timelineArabic,
				timelineStress,
			];
		default:
			return null;
	}
}

function InlineChartsFixture() {
	const params = new URLSearchParams(globalThis.location?.search);
	const size = Number(params.get("width"));
	const width = size > 0 ? size : 390;
	const mode = params.get("theme") === "dark" ? "dark" : "light";
	const requested = params.get("case") ?? "";
	const timelineSet = timelineCases(requested);
	const direction = params.get("dir") === "rtl" ? "rtl" : "ltr";
	const locale = params.get("locale") ?? (direction === "rtl" ? "ar" : "en");
	const scalePct = Number(params.get("scale")) || 100;
	useState(() => {
		setLocaleSource(() => locale);
		return true;
	});
	const examples = timelineSet
		? []
		: params.get("case")
			? inlineChartExamples.filter(
					(chart) =>
						(chart.type === "series" ? chart.mode : chart.type) === requested,
				)
			: inlineChartExamples;
	const hydrated = useUiStore((state) => state.themeHydrated);
	useEffect(() => {
		if (hydrated) useUiStore.getState().setThemeMode(mode);
	}, [hydrated, mode]);
	const [, bump] = useState(0);
	useEffect(() => {
		if (scalePct === 100) return;
		if (typeof document !== "undefined" && document.documentElement) {
			document.documentElement.style.fontSize = `${(16 * scalePct) / 100}px`;
			globalThis.dispatchEvent(new Event("resize"));
			const id = setTimeout(() => bump((n) => n + 1), 50);
			return () => clearTimeout(id);
		}
	}, [scalePct]);
	return (
		<ThemeProvider>
			<TextScaleProvider>
				<DirectionProvider direction={direction} locale={locale}>
					<DirectionView>
						{timelineSet ? (
							// Plain View (no ScrollView) so document scrollWidth is an honest
							// sideways-scroll oracle and full-page screenshots capture all rows.
							<View className="bg-canvas p-3" style={{ width }}>
								{timelineSet.map((timeline, index) => (
									<View
										key={timeline.title}
										className={index === 0 ? "" : "mt-3"}
									>
										<InlineUiPreview data={inlineUiData(timeline)} />
									</View>
								))}
							</View>
						) : (
							<ScrollView className="bg-canvas" style={{ maxWidth: width }}>
								<View className="gap-3 p-3">
									{examples.map((chart) => (
										<InlineUiPreview
											key={chart.title}
											data={inlineUiData(chart)}
										/>
									))}
								</View>
							</ScrollView>
						)}
					</DirectionView>
				</DirectionProvider>
			</TextScaleProvider>
		</ThemeProvider>
	);
}

registerRootComponent(InlineChartsFixture);
