import { useNavigation } from "expo-router";
import { useCallback, useLayoutEffect, useState } from "react";
import { AppState, type AppStateStatus } from "react-native";

import { slashQuery } from "@/features/session/slash";

type Intent = { sessionId: string; open: boolean };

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
		() => AppState.currentState === "active",
	);
	const [intent, setIntent] = useState<Intent | null>(null);
	const active = focused && foreground && enabled;
	const token = slashQuery(draft);
	const visit = active && intent?.sessionId === sessionId ? intent : null;

	// The render gate releases the modal on the departing commit. Clear at the
	// events too: a blur/focus or background/active pair can batch with no render
	// of the inactive state. In either case the next visit starts unarmed.
	useLayoutEffect(
		() => navigation.addListener("blur", () => setIntent(null)),
		[navigation],
	);
	useLayoutEffect(() => {
		const changed = (next: AppStateStatus) => {
			const active = next === "active";
			if (!active) setIntent(null);
			setForeground(active);
		};
		const subscription = AppState.addEventListener("change", changed);
		changed(AppState.currentState);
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
			if (
				next !== null &&
				next !== token &&
				active &&
				navigation.isFocused() &&
				AppState.currentState === "active"
			) {
				setIntent({ sessionId, open: true });
			}
			onEdit(text);
		},
	};
};
