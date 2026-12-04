import { useNavigation } from "expo-router";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { AppState, type AppStateStatus } from "react-native";

import { slashQuery } from "@/features/session/slash";

type Intent = { sessionId: string; open: boolean };

/* Only an affirmative background/inactive says the reader left. iOS answers
 * "unknown" for an application state outside RCTAppState's map and "extension"
 * in an extension, and `AppState.currentState` is the native constant captured
 * when the module initialised until a change event or the `getCurrentAppState`
 * reply replaces it (react-native `Libraries/AppState/AppState.js`). Requiring
 * exactly "active" let any of those silently refuse every opening (#433). */
const away = (state: string | null | undefined) =>
	state === "background" || state === "inactive";

const blocked = (reason: string) => {
	if (typeof __DEV__ !== "undefined" && __DEV__)
		console.info("[slash-picker] not opened:", reason);
};

/** Commands is an interaction of this visit, not a property of the saved draft. */
export const useSlashPicker = ({
	sessionId,
	focused,
	enabled,
	draft,
	onEdit,
}: {
	sessionId: string;
	focused: boolean;
	enabled: boolean;
	draft: string;
	onEdit: (text: string) => void;
}) => {
	const navigation = useNavigation();
	const [foreground, setForeground] = useState(
		() => !away(AppState.currentState),
	);
	const [intent, setIntent] = useState<Intent | null>(null);
	const active = focused && foreground && enabled;
	const token = slashQuery(draft);
	const visit = active && intent?.sessionId === sessionId ? intent : null;
	/* Set by the leave events, cleared by the next commit that is active again.
	 * `edit` reads `active` from the last render, so a keystroke that lands after
	 * a leave event but before its render would otherwise arm a visit that is
	 * already over. Events, not keystroke-time `isFocused()`/`AppState` reads,
	 * are the authority (#433). */
	const left = useRef(false);
	useLayoutEffect(() => {
		if (active) left.current = false;
	});

	// The render gate releases the modal on the departing commit. Clear at the
	// events too: a blur/focus or background/active pair can batch with no render
	// of the inactive state. In either case the next visit starts unarmed.
	useLayoutEffect(
		() =>
			navigation.addListener("blur", () => {
				left.current = true;
				setIntent(null);
			}),
		[navigation],
	);
	useLayoutEffect(() => {
		const changed = (next: AppStateStatus) => {
			if (next !== "active") {
				left.current = true;
				setIntent(null);
			}
			setForeground(!away(next));
		};
		const subscription = AppState.addEventListener("change", changed);
		setForeground(!away(AppState.currentState));
		// RN Web falls back to active and returns no subscription without Page Visibility.
		return () => subscription?.remove();
	}, []);

	const close = useCallback(() => {
		// Keep the web focus fallback for a close within this visit, not on leave.
		setIntent((current) =>
			current?.open ? { ...current, open: false } : current,
		);
	}, []);
	// Expo Router can reuse this screen on a deep link with a different id.
	// A normal send clears the draft; it must not leave the picker armed for a
	// later programmatic write. While open, a refused instant pick can still
	// replace the token and keep its retry row (the composer owns that request).
	if (intent !== null && visit === null) setIntent(null);
	else if (visit?.open && token === null) close();

	return {
		query: visit?.open ? token : null,
		returnFocus: visit !== null,
		close,
		edit: (text: string) => {
			const next = slashQuery(text);
			// A new command token is a lookup; editing only its arguments after
			// dismissing or restoring it must leave the composer unobstructed.
			if (next !== null && next !== token) {
				if (!focused) blocked("screen not focused");
				else if (!foreground) blocked("app not in the foreground");
				else if (!enabled) blocked("slash disabled or draft not read");
				else if (left.current) blocked("left the visit before this render");
				else setIntent({ sessionId, open: true });
			}
			onEdit(text);
		},
	};
};
