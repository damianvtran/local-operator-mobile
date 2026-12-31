import { useEffect } from "react";
import { AppState } from "react-native";
import { useConnection } from "@/features/auth/connection-provider";
import { useCloudCapacity } from "@/features/cloud-target/use-cloud-capacity";
import { cloudSessionListStore } from "./cloud-session-list";

/** One refresh loop for Home, drawer and deep links. The drawer can be
 * unmounted for the whole time another device is steering a Cloud session. */
export function useCloudSessionSync() {
	const { radientAccountId, radientSignedIn, coldStartSettled } =
		useConnection();
	const { cloudAvailable, client } = useCloudCapacity();
	const account = radientSignedIn && radientAccountId ? radientAccountId : null;
	useEffect(() => {
		cloudSessionListStore.getState().setAccount(account);
		if (!account || !coldStartSettled || !cloudAvailable) return;
		const refresh = () => {
			const state = cloudSessionListStore.getState();
			if (state.accountId !== account || state.loading || state.authFailed)
				return;
			void state.refresh(client, account);
		};
		let active =
			AppState.currentState !== "background" &&
			AppState.currentState !== "inactive";
		const sub = AppState.addEventListener("change", (next) => {
			active = next === "active";
			if (active) refresh();
		});
		if (active) refresh();
		// Keep the existing sidebar poll interval; foreground bypasses the wait.
		const timer = setInterval(() => {
			if (active) refresh();
		}, 20_000);
		return () => {
			sub.remove();
			clearInterval(timer);
		};
	}, [account, cloudAvailable, coldStartSettled, client]);
}
