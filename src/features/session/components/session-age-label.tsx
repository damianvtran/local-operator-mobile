import { useEffect, useState } from "react";
import { Text } from "react-native";
import { renderFor } from "@/i18n";

/** Formats elapsed seconds using the existing short-duration English catalogue
 *  keys (`mobile.time.short.*`), matching `connection-view.ts`'s `agoLabel` so
 *  the relative age stays script-consistent inside C3 sentences without adding
 *  any new hardcoded copy. */
export function formatSessionAge(
	lastFrameAt: number,
	nowMs: number = Date.now(),
): string {
	const seconds = Math.min(
		Math.max(0, Math.round((nowMs - lastFrameAt) / 1000)),
		3600,
	);
	if (seconds < 60) {
		return renderFor("mobile.time.short.seconds", { count: seconds }, "en");
	}
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) {
		return renderFor("mobile.time.short.minutes", { count: minutes }, "en");
	}
	return renderFor(
		"mobile.time.short.hours",
		{ count: Math.floor(minutes / 60) },
		"en",
	);
}

export interface SessionAgeLabelProps {
	/** Wall-clock ms when the last projection frame (or warm cache save) landed. */
	lastFrameAt: number | null;
	className?: string;
	testID?: string;
	/** Optional injectable formatter used by the C3 banner to interpolate the
	 *  live age without lifting the 1 Hz interval into screen-wide state. */
	formatText?: (ageLabel: string) => string;
}

/**
 * Isolated 1 Hz relative-age leaf component.
 *
 * WHY THIS EXISTS. Previously `useSessionRuntime` ran a 1 Hz `setInterval`
 * writing `ageMs` into screen-wide React state, forcing the entire session
 * screen (transcript, composer, panels, chips, state markers) to re-render
 * every second while idle. Mounting the timer ONLY inside this leaf keeps
 * idle session screen re-renders at 0.
 */
export function SessionAgeLabel({
	lastFrameAt,
	className,
	testID,
	formatText,
}: SessionAgeLabelProps) {
	const [nowMs, setNowMs] = useState(() => Date.now());
	useEffect(() => {
		if (lastFrameAt === null) return;
		setNowMs(Date.now());
		const tick = setInterval(() => {
			setNowMs(Date.now());
		}, 1000);
		return () => clearInterval(tick);
	}, [lastFrameAt]);

	if (lastFrameAt === null) return null;
	const label = formatSessionAge(lastFrameAt, nowMs);
	return (
		<Text className={className} testID={testID}>
			{formatText ? formatText(label) : label}
		</Text>
	);
}
