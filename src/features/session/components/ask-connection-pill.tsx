import { useEffect, useState } from "react";
import {
	AccessibilityInfo,
	Platform,
	Pressable,
	Text,
	View,
} from "react-native";

import {
	ASK_BAR_STALE_GRACE_MS,
	useAskBarStale,
} from "@/features/session/ask-bar-stale";
import type { PillKind } from "@/features/session/ask-live";
import { useAskPillReading } from "@/features/session/ask-watch-live";
import { t } from "@/i18n";
import { SURFACE } from "@/ui/a11y";
import { TOUCH_FLOOR } from "@/ui/layout";

/** "just now", "3 min ago", "2 h ago", "1 d ago" - the catalogue's own relative
 *  ages (`mobile.time.relative.*`), so the pill's age is in the reader's
 *  language and the sentence around it is too. */
export const pillAge = (updatedAt: number, now: number): string => {
	const seconds = Math.max(0, Math.floor((now - updatedAt) / 1000));
	if (seconds < 60) return t("mobile.time.relative.just_now");
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60)
		return t("mobile.time.relative.minutes_ago", { count: minutes });
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return t("mobile.time.relative.hours_ago", { count: hours });
	return t("mobile.time.relative.days_ago", { count: Math.floor(hours / 24) });
};

/** The pill's sentence, and the screen-reader name that does NOT carry the age:
 *  the age moves every minute and a name that changed with it would be read
 *  again each time (spec §6, "not repeated per tick"). */
export const pillText = (
	kind: Exclude<PillKind, "none">,
	updatedAt: number | null,
	now: number,
): { text: string; label: string } => {
	if (kind === "reconnecting") {
		const text = t("mobile.asks.pill.reconnecting");
		return { text, label: text };
	}
	return {
		text:
			updatedAt === null
				? t("mobile.asks.pill.not_live_unknown")
				: t("mobile.asks.pill.not_live", { ago: pillAge(updatedAt, now) }),
		label: t("mobile.asks.pill.not_live_label"),
	};
};

/**
 * The connection pill under the conversation's header (spec §6): "Not live -
 * updated 3 min ago - Tap to refresh" while the stream is down, "Reconnecting…"
 * while it comes back. A tap reads the asks now; the pill clears when a read
 * lands (the host judges it, `ask-arrival-host.tsx`).
 *
 * QUIET BY RULE. It waits `ASK_BAR_STALE_GRACE_MS` before it claims anything, the
 * same grace as the bar's "may be out of date" mark, so a cold mount or a one-
 * second reconnect says nothing. It has no animation (nothing for Reduce Motion
 * to turn off), is one 44 pt target that wraps at large text, and sits in a
 * polite live region that is always mounted: Android reads the stable label when
 * the pill appears, iOS gets one announcement per kind (never per tick).
 */
export const AskConnectionPill = ({
	onRefresh,
}: {
	onRefresh: () => Promise<void> | void;
}) => {
	const reading = useAskPillReading();
	const shown = useAskBarStale(reading.kind !== "none", ASK_BAR_STALE_GRACE_MS);
	const kind = reading.kind === "none" || !shown ? null : reading.kind;
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		if (kind === null) return;
		setNow(Date.now());
		const timer = setInterval(() => setNow(Date.now()), 30_000);
		return () => clearInterval(timer);
	}, [kind]);
	const [busy, setBusy] = useState(false);
	const refresh = () => {
		if (busy) return;
		/* A tap that seems to do nothing gets tapped again: say the read is under
		 * way until it settles (the pill itself clears only when a read LANDS). */
		setBusy(true);
		void Promise.resolve(onRefresh()).finally(() => setBusy(false));
	};
	const view = kind === null ? null : pillText(kind, reading.updatedAt, now);
	const label = view?.label ?? null;
	useEffect(() => {
		if (label === null || Platform.OS !== "ios") return;
		AccessibilityInfo.announceForAccessibilityWithOptions?.(label, {
			queue: true,
		});
	}, [label]);

	return (
		<View accessibilityLiveRegion="polite" testID={SURFACE.askConnectionPill}>
			{view === null ? null : (
				<Pressable
					accessibilityRole="button"
					accessibilityLabel={view.label}
					accessibilityState={{ busy }}
					onPress={refresh}
					className="justify-center"
					style={{ minHeight: TOUCH_FLOOR }}
				>
					{({ pressed }) => (
						<View
							className={`mx-3 mt-1 justify-center rounded-md border border-warning-border px-3 py-1.5 ${pressed ? "bg-warning-border" : "bg-warning-wash"}`}
						>
							<Text className="text-body-sm text-ink">
								{busy ? t("mobile.asks.loading") : view.text}
							</Text>
						</View>
					)}
				</Pressable>
			)}
		</View>
	);
};
