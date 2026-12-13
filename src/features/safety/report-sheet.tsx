import { lazy, Suspense, useState } from "react";
import { ActivityIndicator, Text, View } from "react-native";
import { t } from "@/i18n";
import { CONTROL, SURFACE } from "@/ui/a11y";
import { Button } from "@/ui/components/button";
import { Sheet } from "@/ui/components/sheet";

const Textarea = lazy(async () => ({
	default: (await import("@/ui/components/textarea")).Textarea,
}));

const SupportForm = lazy(() => import("./support-form"));

/** A report is neither a Community flag nor a message to a relay. Do not
 * persist drafts, pass context in a URL, or copy even one ID by default.
 * This component unmounts on dismissal or a change of viewer/target. */
export function ReportSheet({
	kind,
	details,
	onClose,
}: {
	kind: "person" | "message" | "assistant";
	details: string;
	onClose: () => void;
}) {
	const title = t(`mobile.safety.report.${kind}`);
	const [draft, setDraft] = useState(`${title}\n`);
	const [included, setIncluded] = useState(false);
	const [copyState, setCopyState] = useState<"idle" | "busy" | "failed">(
		"idle",
	);
	const [form, setForm] = useState(false);
	const copy = async () => {
		setCopyState("busy");
		try {
			const clipboard = await import("expo-clipboard");
			if (!(await clipboard.setStringAsync(draft)))
				throw new Error("Clipboard unavailable");
			setForm(true);
		} catch {
			setCopyState("failed");
		}
	};
	return (
		<Sheet
			visible
			title={form ? t("mobile.safety.report.form") : title}
			onClose={onClose}
			detent="full"
			testID={SURFACE.reportSheet}
		>
			{form ? (
				<View className="gap-3">
					<Text className="text-body-sm text-ink-muted">
						{t("mobile.safety.report.instructions")}
					</Text>
					<Suspense fallback={<ActivityIndicator />}>
						<SupportForm />
					</Suspense>
				</View>
			) : (
				<View className="gap-3">
					<Text className="text-body text-ink">
						{t("mobile.safety.report.review")}
					</Text>
					<Suspense fallback={<ActivityIndicator />}>
						<Textarea
							testID={CONTROL.reportDraft}
							label={t("mobile.safety.report.draft")}
							value={draft}
							onChangeText={setDraft}
							disabled={copyState === "busy"}
						/>
					</Suspense>
					{!included && !!details && (
						<Button
							testID={CONTROL.reportDetails}
							variant="outline"
							label={t("mobile.safety.report.include")}
							disabled={copyState === "busy"}
							onPress={() => {
								setDraft((text) => `${text}\n${details}`);
								setIncluded(true);
							}}
						/>
					)}
					<Text className="text-body-sm text-ink-muted">
						{t("mobile.safety.report.clipboard")}
					</Text>
					{copyState === "failed" && (
						<Text
							accessibilityRole="alert"
							className="text-body-sm text-danger"
						>
							{t("mobile.safety.report.copy_error")}
						</Text>
					)}
					<Button
						testID={CONTROL.reportCopy}
						label={t("mobile.safety.report.copy")}
						disabled={!draft.trim() || copyState === "busy"}
						loading={copyState === "busy"}
						onPress={() => void copy()}
					/>
					<Button
						testID={CONTROL.reportBlank}
						variant="quiet"
						label={t("mobile.safety.report.blank")}
						disabled={copyState === "busy"}
						onPress={() => setForm(true)}
					/>
				</View>
			)}
		</Sheet>
	);
}
