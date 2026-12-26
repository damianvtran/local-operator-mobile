import { useLocalSearchParams } from "expo-router";
import OperatorPairScreen from "@/features/operator-pairing/pair-screen";

/** Pair this phone's non-exportable hardware key with the connected computer. */
export default function PairRoute() {
	const { origin } = useLocalSearchParams<{ origin?: string }>();
	return (
		<OperatorPairScreen
			origin={origin === "approval" ? "approval" : undefined}
		/>
	);
}
