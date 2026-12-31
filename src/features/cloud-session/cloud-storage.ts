import { Platform } from "react-native";
import {
	eraseNativePrivateInstallation,
	nativePrivateStore,
} from "@/features/session/native-private-store";
import { clearPendingEchoes } from "@/features/session/pending-echo";
import { memoryEnvelopeStore } from "@/relay/retry-envelope";

// Web OAuth is intentionally memory-only. On device, the same sealed-store
// implementation uses a separate installation so changing relays cannot erase it.
const web = memoryEnvelopeStore();
const native = nativePrivateStore("cloud");
export const pending = new Set<Promise<unknown>>();

export const cloudStorage = () => (Platform.OS === "web" ? web : native);

/** Called after synchronous withdrawal, ahead of credential/key erasure. */
export async function clearCloudDelivery() {
	while (pending.size) await Promise.allSettled([...pending]);
	clearPendingEchoes("cloud");
	if (Platform.OS === "web") {
		for (const key of await web.keys()) await web.remove(key);
	} else await eraseNativePrivateInstallation("cloud");
}
