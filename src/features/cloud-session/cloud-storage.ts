import { Platform } from "react-native";
import { nativePrivateStore } from "@/features/session/native-private-store";
import { memoryEnvelopeStore } from "@/relay/retry-envelope";

// Web OAuth is intentionally memory-only. On device, use the same protected
// installation as ordinary drafts, but never its relay recovery/index keys.
const web = memoryEnvelopeStore();
const native = nativePrivateStore("cloud");
export const pending = new Set<Promise<unknown>>();

export const cloudStorage = () => (Platform.OS === "web" ? web : native);

/** Called after synchronous withdrawal, ahead of credential/key erasure. */
export async function clearCloudDelivery() {
	while (pending.size) await Promise.allSettled([...pending]);
	if (Platform.OS === "web") {
		for (const key of await web.keys()) await web.remove(key);
	} else await native.clear();
}
