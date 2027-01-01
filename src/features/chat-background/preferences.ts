import { useEffect } from "react";
import { create } from "zustand";
import { hydrateWhenAvailable } from "@/state/hydrate-when-available";
import { preferenceStore, subscribeAppActive } from "@/state/preferences";
import { type Backgrounds, parseBackgrounds } from "./model";

const KEY = "lo-mobile-chat-backgrounds";
// A missing read is not a request to paint the default. In particular a
// returning reader who chose None must never see a frame of the welcome art.
const settings = create<{ saved: Backgrounds | null }>(() => ({ saved: null }));
// The snow crest and the full scene mount together. Share one in-flight
// read without holding stale data after an unreadable (locked) launch.
let pending: Promise<string | null> | undefined;
function read() {
	pending ??= preferenceStore.get(KEY).finally(() => {
		pending = undefined;
	});
	return pending;
}
export function useBackgrounds() {
	const saved = settings((s) => s.saved);
	useEffect(() => {
		if (saved) return;
		return hydrateWhenAvailable({
			read,
			subscribeActive: subscribeAppActive,
			onValue: (raw) => {
				if (!settings.getState().saved)
					settings.setState({ saved: parseBackgrounds(raw) });
			},
		});
	}, [saved]);
	return saved;
}
export async function saveBackgrounds(saved: Backgrounds) {
	await preferenceStore.set(KEY, JSON.stringify(saved));
	settings.setState({ saved });
}
