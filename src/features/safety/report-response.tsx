import { Flag } from "lucide-react-native";
import { lazy, Suspense, useState } from "react";
import { View } from "react-native";
import { t } from "@/i18n";
import { transcriptReportId } from "@/ui/a11y";
import { Button } from "@/ui/components/button";

const ReportSheet = lazy(async () => ({
	default: (await import("./report-sheet")).ReportSheet,
}));

/** Only the selected answer's plain text is available for optional review.
 * No prompt, session identifier, attachment bytes or relay details. */
export function ReportResponse({
	text,
	rowId,
}: {
	text: string;
	rowId: string;
}) {
	const [open, setOpen] = useState(false);
	return (
		<View className="self-start">
			<Button
				variant="quiet"
				size="sm"
				testID={transcriptReportId(rowId)}
				label={t("mobile.safety.report.assistant")}
				leadingIcon={({ color, size }) => <Flag color={color} size={size} />}
				onPress={() => setOpen(true)}
			/>
			{open && (
				<Suspense>
					<ReportSheet
						kind="assistant"
						details={text}
						onClose={() => setOpen(false)}
					/>
				</Suspense>
			)}
		</View>
	);
}
